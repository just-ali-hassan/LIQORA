import {
  AI_EXPLAIN_PROMPT_VERSION,
  AiExplanationResultSchema,
  AiServiceStatusSchema,
  ExplainSignalInputSchema,
  type AiExplanationResult,
  type AiServiceStatus,
  type AiStatus,
  type Clock,
  type ExplainSignalInput,
  type JournalAiReviewResult,
  type ReviewJournalEntryInput,
  type TranslateStrategyRequest,
  type TranslateStrategyResult,
} from '@liqora/contracts';
import { CircuitBreaker, type CircuitBreakerOptions } from './circuit-breaker.js';
import {
  buildDeterministicFallbackExplanation,
  validateGroundedExplanation,
} from './grounding-validator.js';
import {
  executeJournalReview,
  type JournalReviewServiceOptions,
  type ReviewJournalOptions,
} from './journal-review.js';
import { buildExplainSignalPrompt } from './prompt-builder.js';
import { sanitizeAiErrorMessage } from './redaction.js';
import {
  executeStrategyTranslation,
  type StrategyTranslationServiceOptions,
  type TranslateStrategyOptions,
} from './strategy-translator.js';
import type { AiNarrativeProvider, AiTelemetryEvent } from './types.js';

export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_AI_DAILY_CALL_CAP = 200;

export interface AiExplanationServiceOptions {
  readonly clock: Clock;
  readonly geminiProvider?: AiNarrativeProvider;
  readonly ollamaProvider?: AiNarrativeProvider;
  readonly requestTimeoutMs?: number;
  readonly dailyCallCap?: number;
  readonly circuitBreaker?: Omit<CircuitBreakerOptions, 'clock'>;
  readonly onTelemetry?: (event: AiTelemetryEvent) => void;
}

export interface ExplainSignalOptions {
  readonly promptVersion?: string;
}

function utcDateKey(utcMs: number): string {
  return new Date(utcMs).toISOString().slice(0, 10);
}

/**
 * Fault-isolated AI narrative coordinator (`ARCHITECTURE.md §9`, `INTEGRATIONS.md §7`).
 * Failover chain: Gemini (primary) -> Ollama (local fallback) -> `DETERMINISTIC_ONLY`.
 */
export class AiExplanationService {
  readonly #clock: Clock;
  readonly #geminiProvider: AiNarrativeProvider | undefined;
  readonly #ollamaProvider: AiNarrativeProvider | undefined;
  readonly #requestTimeoutMs: number;
  readonly #dailyCallCap: number;
  readonly #geminiBreaker: CircuitBreaker;
  readonly #ollamaBreaker: CircuitBreaker;
  readonly #onTelemetry: ((event: AiTelemetryEvent) => void) | undefined;

  #currentBudgetDateUtc: string;
  #dailyCallsUsed = 0;

  constructor(options: AiExplanationServiceOptions) {
    this.#clock = options.clock;
    this.#geminiProvider = options.geminiProvider;
    this.#ollamaProvider = options.ollamaProvider;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_AI_REQUEST_TIMEOUT_MS;
    this.#dailyCallCap = options.dailyCallCap ?? DEFAULT_AI_DAILY_CALL_CAP;
    this.#onTelemetry = options.onTelemetry;

    if (this.#requestTimeoutMs <= 0) {
      throw new Error('AiExplanationService requestTimeoutMs must be positive.');
    }
    if (this.#dailyCallCap < 0 || !Number.isInteger(this.#dailyCallCap)) {
      throw new Error('AiExplanationService dailyCallCap must be a non-negative integer.');
    }

    this.#geminiBreaker = new CircuitBreaker({
      clock: this.#clock,
      ...options.circuitBreaker,
    });
    this.#ollamaBreaker = new CircuitBreaker({
      clock: this.#clock,
      ...options.circuitBreaker,
    });
    this.#currentBudgetDateUtc = utcDateKey(this.#clock.nowUtcMs());
  }

  #syncDailyBudget(): void {
    const today = utcDateKey(this.#clock.nowUtcMs());
    if (today !== this.#currentBudgetDateUtc) {
      this.#currentBudgetDateUtc = today;
      this.#dailyCallsUsed = 0;
    }
  }

  #emit(event: Omit<AiTelemetryEvent, 'timestampUtcMs'>): void {
    if (!this.#onTelemetry) {
      return;
    }
    this.#onTelemetry({
      ...event,
      ...(event.reason !== undefined ? { reason: sanitizeAiErrorMessage(event.reason) } : {}),
      timestampUtcMs: this.#clock.nowUtcMs(),
    });
  }

  getStatus(): AiServiceStatus {
    this.#syncDailyBudget();
    const geminiConfigured = Boolean(this.#geminiProvider?.isConfigured());
    const ollamaConfigured = Boolean(this.#ollamaProvider?.isConfigured());
    const geminiSnap = this.#geminiBreaker.getSnapshot();
    const ollamaSnap = this.#ollamaBreaker.getSnapshot();

    let status: AiStatus = 'DETERMINISTIC_ONLY';
    if (this.#dailyCallsUsed < this.#dailyCallCap) {
      if (geminiConfigured && geminiSnap.state !== 'OPEN') {
        status = 'GEMINI_READY';
      } else if (ollamaConfigured && ollamaSnap.state !== 'OPEN') {
        status = 'OLLAMA_FALLBACK';
      }
    }

    return AiServiceStatusSchema.parse({
      status,
      dailyCallsUsed: this.#dailyCallsUsed,
      dailyCallCap: this.#dailyCallCap,
      gemini: {
        provider: 'gemini',
        configured: geminiConfigured,
        circuitState: geminiSnap.state,
        recentFailureCount: geminiSnap.recentFailureCount,
        openedAtUtcMs: geminiSnap.openedAtUtcMs,
        cooldownUntilUtcMs: geminiSnap.cooldownUntilUtcMs,
      },
      ollama: {
        provider: 'ollama',
        configured: ollamaConfigured,
        circuitState: ollamaSnap.state,
        recentFailureCount: ollamaSnap.recentFailureCount,
        openedAtUtcMs: ollamaSnap.openedAtUtcMs,
        cooldownUntilUtcMs: ollamaSnap.cooldownUntilUtcMs,
      },
    });
  }

  async #tryProvider(
    provider: AiNarrativeProvider,
    breaker: CircuitBreaker,
    input: ExplainSignalInput,
    promptVersion: string,
    systemPrompt: string,
    userPrompt: string,
  ): Promise<{ ok: true; result: AiExplanationResult } | { ok: false; reason: string }> {
    if (!provider.isConfigured()) {
      return { ok: false, reason: `${provider.kind} not configured` };
    }

    const stateBefore = breaker.getState();
    if (!breaker.canAttempt()) {
      return { ok: false, reason: `${provider.kind} circuit breaker OPEN` };
    }
    if (stateBefore === 'HALF_OPEN') {
      this.#emit({
        type: 'ai.circuit_half_open',
        provider: provider.kind,
        signalId: input.signalId,
        promptVersion,
      });
    }

    this.#syncDailyBudget();
    if (this.#dailyCallsUsed >= this.#dailyCallCap) {
      return { ok: false, reason: 'AI_DAILY_CALL_CAP_REACHED' };
    }

    this.#dailyCallsUsed += 1;
    const attemptStartedUtcMs = this.#clock.nowUtcMs();
    this.#emit({
      type: 'ai.attempt',
      provider: provider.kind,
      signalId: input.signalId,
      promptVersion,
    });

    try {
      const response = await provider.generateExplanation({
        signal: input,
        promptVersion,
        systemPrompt,
        userPrompt,
        timeoutMs: this.#requestTimeoutMs,
      });

      const validation = validateGroundedExplanation(response.rawText, input);
      if (!validation.ok) {
        const failure = breaker.recordFailure();
        this.#emit({
          type: 'ai.failure',
          provider: provider.kind,
          signalId: input.signalId,
          promptVersion,
          latencyMs: response.latencyMs,
          reason: validation.reason,
        });
        if (failure.transitionedToOpen) {
          this.#emit({
            type: 'ai.circuit_opened',
            provider: provider.kind,
            signalId: input.signalId,
            promptVersion,
            reason: validation.reason,
          });
        }
        return { ok: false, reason: validation.reason };
      }

      const recovery = breaker.recordSuccess();
      if (recovery.previousState === 'HALF_OPEN') {
        this.#emit({
          type: 'ai.circuit_closed',
          provider: provider.kind,
          signalId: input.signalId,
          promptVersion,
        });
      }

      this.#emit({
        type: 'ai.success',
        provider: provider.kind,
        signalId: input.signalId,
        promptVersion,
        latencyMs: response.latencyMs,
      });

      return {
        ok: true,
        result: AiExplanationResultSchema.parse({
          signalId: input.signalId,
          promptVersion,
          inputHash: input.inputHash,
          explanationMode: 'AI_ENRICHED',
          provider: provider.kind,
          model: response.model,
          cached: false,
          generatedUtcMs: this.#clock.nowUtcMs(),
          latencyMs: response.latencyMs,
          degradedReason: null,
          explanation: validation.explanation,
          ...(response.tokenUsage ? { tokenUsage: response.tokenUsage } : {}),
        }),
      };
    } catch (error) {
      const reason = sanitizeAiErrorMessage(error);
      const latencyMs = Math.max(0, this.#clock.nowUtcMs() - attemptStartedUtcMs);
      const failure = breaker.recordFailure();
      this.#emit({
        type: 'ai.failure',
        provider: provider.kind,
        signalId: input.signalId,
        promptVersion,
        latencyMs,
        reason,
      });
      if (failure.transitionedToOpen) {
        this.#emit({
          type: 'ai.circuit_opened',
          provider: provider.kind,
          signalId: input.signalId,
          promptVersion,
          reason,
        });
      }
      return { ok: false, reason };
    }
  }

  /**
   * Generates a grounded structured explanation for a deterministic Phase 3 signal snapshot.
   * Never throws on provider failure or malformed LLM output; degrades cleanly to `DETERMINISTIC_ONLY`.
   */
  async explainSignal(
    rawInput: ExplainSignalInput,
    options: ExplainSignalOptions = {},
  ): Promise<AiExplanationResult> {
    const input = ExplainSignalInputSchema.parse(rawInput);
    const promptVersion = options.promptVersion ?? AI_EXPLAIN_PROMPT_VERSION;
    const builtPrompt = buildExplainSignalPrompt(input, promptVersion);
    const startedAtUtcMs = this.#clock.nowUtcMs();

    const failureReasons: string[] = [];

    if (this.#geminiProvider) {
      const geminiOutcome = await this.#tryProvider(
        this.#geminiProvider,
        this.#geminiBreaker,
        input,
        builtPrompt.promptVersion,
        builtPrompt.systemPrompt,
        builtPrompt.userPrompt,
      );
      if (geminiOutcome.ok) {
        return geminiOutcome.result;
      }
      failureReasons.push(geminiOutcome.reason);
    } else {
      failureReasons.push('gemini not configured');
    }

    if (this.#ollamaProvider) {
      const ollamaOutcome = await this.#tryProvider(
        this.#ollamaProvider,
        this.#ollamaBreaker,
        input,
        builtPrompt.promptVersion,
        builtPrompt.systemPrompt,
        builtPrompt.userPrompt,
      );
      if (ollamaOutcome.ok) {
        return ollamaOutcome.result;
      }
      failureReasons.push(ollamaOutcome.reason);
    } else {
      failureReasons.push('ollama not configured');
    }

    const degradedReason = sanitizeAiErrorMessage(failureReasons.join('; '));
    const fallbackExplanation = buildDeterministicFallbackExplanation(input);
    const latencyMs = Math.max(0, this.#clock.nowUtcMs() - startedAtUtcMs);

    this.#emit({
      type: 'ai.fallback_deterministic',
      provider: 'deterministic-only',
      signalId: input.signalId,
      promptVersion: builtPrompt.promptVersion,
      latencyMs,
      reason: degradedReason,
    });

    return AiExplanationResultSchema.parse({
      signalId: input.signalId,
      promptVersion: builtPrompt.promptVersion,
      inputHash: input.inputHash,
      explanationMode: 'DETERMINISTIC_ONLY',
      provider: 'deterministic-only',
      model: 'deterministic-engine',
      cached: false,
      generatedUtcMs: this.#clock.nowUtcMs(),
      latencyMs,
      degradedReason,
      explanation: fallbackExplanation,
    });
  }

  /**
   * Translates a plain-language strategy description into a strictly bounded, Zod + AST validated
   * `StrategyDslDocument` draft + deterministic plain-English reverse-translation.
   * Never executes or returns unvalidated ASTs.
   */
  async translateStrategy(
    rawInput: TranslateStrategyRequest,
    options: TranslateStrategyOptions = {},
  ): Promise<TranslateStrategyResult> {
    return executeStrategyTranslation(
      {
        clock: this.#clock,
        geminiProvider: this.#geminiProvider,
        ollamaProvider: this.#ollamaProvider,
        geminiBreaker: this.#geminiBreaker,
        ollamaBreaker: this.#ollamaBreaker,
        requestTimeoutMs: this.#requestTimeoutMs,
        tryConsumeDailyCall: () => {
          this.#syncDailyBudget();
          if (this.#dailyCallsUsed >= this.#dailyCallCap) {
            return false;
          }
          this.#dailyCallsUsed += 1;
          return true;
        },
        emitTelemetry: (event) => this.#emit(event),
      },
      rawInput,
      options,
    );
  }

  /**
   * Generates a grounded post-trade journal review with Gemini -> Ollama failover and
   * deterministic fallback (`INTEGRATIONS.md §7`).
   */
  async reviewJournalEntry(
    rawInput: ReviewJournalEntryInput,
    options: ReviewJournalOptions = {},
  ): Promise<JournalAiReviewResult> {
    return executeJournalReview(
      {
        clock: this.#clock,
        geminiProvider: this.#geminiProvider,
        ollamaProvider: this.#ollamaProvider,
        geminiBreaker: this.#geminiBreaker,
        ollamaBreaker: this.#ollamaBreaker,
        requestTimeoutMs: this.#requestTimeoutMs,
        tryConsumeDailyCall: () => {
          this.#syncDailyBudget();
          if (this.#dailyCallsUsed >= this.#dailyCallCap) {
            return false;
          }
          this.#dailyCallsUsed += 1;
          return true;
        },
        emitTelemetry: (event) => this.#emit(event),
      },
      rawInput,
      options,
    );
  }
}

/**
 * Standalone AI post-trade journal review coordinator sharing the same failover,
 * circuit-breaker, daily budget, and grounding validation as `AiExplanationService`.
 */
export class JournalReviewService {
  readonly #delegate: AiExplanationService;

  constructor(options: JournalReviewServiceOptions) {
    this.#delegate = new AiExplanationService(options);
  }

  getStatus(): AiServiceStatus {
    return this.#delegate.getStatus();
  }

  reviewJournalEntry(
    rawInput: ReviewJournalEntryInput,
    options: ReviewJournalOptions = {},
  ): Promise<JournalAiReviewResult> {
    return this.#delegate.reviewJournalEntry(rawInput, options);
  }
}

/**
 * Standalone NL-to-AST Strategy Translation coordinator sharing the same failover,
 * circuit-breaker, daily budget, and strict Hard Validation Gate as `AiExplanationService`.
 */
export class StrategyTranslationService {
  readonly #delegate: AiExplanationService;

  constructor(options: StrategyTranslationServiceOptions) {
    this.#delegate = new AiExplanationService(options);
  }

  getStatus(): AiServiceStatus {
    return this.#delegate.getStatus();
  }

  translateStrategy(
    rawInput: TranslateStrategyRequest,
    options: TranslateStrategyOptions = {},
  ): Promise<TranslateStrategyResult> {
    return this.#delegate.translateStrategy(rawInput, options);
  }
}
