import crypto from 'node:crypto';
import {
  AI_JOURNAL_REVIEW_PROMPT_VERSION,
  JournalAiReviewResultSchema,
  JournalPostTradeReviewStructuredSchema,
  MANDATORY_AI_CAVEAT,
  ReviewJournalEntryInputSchema,
  type Clock,
  type JournalAiReviewResult,
  type JournalPostTradeReviewStructured,
  type JournalReviewAdherence,
  type ReviewJournalEntryInput,
} from '@liqora/contracts';
import type { CircuitBreaker, CircuitBreakerOptions } from './circuit-breaker.js';
import { canonicalDecimalEquals } from './grounding-validator.js';
import {
  AI_JOURNAL_REVIEW_RESPONSE_JSON_SCHEMA,
  buildJournalReviewPrompt,
} from './prompt-builder.js';
import { sanitizeAiErrorMessage } from './redaction.js';
import type { AiNarrativeProvider, AiTelemetryEvent } from './types.js';

export type GroundedJournalReviewValidationResult =
  | { readonly ok: true; readonly review: JournalPostTradeReviewStructured }
  | { readonly ok: false; readonly reason: string };

const FORBIDDEN_REVIEW_CLAIM_REGEX =
  /\b(execute\s+(?:this\s+)?(?:buy|sell|long|short|trade|order)|place\s+(?:a\s+)?(?:market|limit)\s+order|submit\s+(?:the\s+)?order|auto[- ]?execute|override\s+risk|guaranteed\s+profit|100%\s+(?:win|sure|certain|profitable)|sure[- ]?shot|risk[- ]?free\s+trade)\b/i;

function canonicalSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalSortValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const prop = (value as Record<string, unknown>)[key];
      if (prop !== undefined) {
        sorted[key] = canonicalSortValue(prop);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 input hash for `(journalEntryId, promptVersion)` cache validation.
 */
export function computeJournalReviewInputHash(rawInput: ReviewJournalEntryInput): string {
  const input = ReviewJournalEntryInputSchema.parse(rawInput);
  const canonical = JSON.stringify(canonicalSortValue(input));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/**
 * Strictly validates raw LLM JSON for post-trade review grounding, non-fabrication, and advisory safety.
 */
export function validateGroundedJournalReview(
  rawText: string,
  input: ReviewJournalEntryInput,
): GroundedJournalReviewValidationResult {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: 'Empty AI provider response' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: 'Malformed non-JSON AI provider response' };
  }

  const parsed = JournalPostTradeReviewStructuredSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const path = firstIssue ? firstIssue.path.join('.') : 'root';
    const msg = firstIssue ? firstIssue.message : 'Schema validation failed';
    return { ok: false, reason: `AI review output failed Zod validation (${path}: ${msg})` };
  }

  const review = parsed.data;
  const gm = review.groundedMetrics;

  if (gm.environment !== input.environment) {
    return {
      ok: false,
      reason: `groundedMetrics.environment mismatch (${gm.environment} !== ${input.environment})`,
    };
  }
  if (gm.symbol !== input.symbol) {
    return {
      ok: false,
      reason: `groundedMetrics.symbol mismatch (${gm.symbol} !== ${input.symbol})`,
    };
  }
  if (gm.tf !== input.tf) {
    return {
      ok: false,
      reason: `groundedMetrics.tf mismatch (${gm.tf} !== ${input.tf})`,
    };
  }
  if (gm.setupGrade !== input.setupGrade) {
    return {
      ok: false,
      reason: `groundedMetrics.setupGrade mismatch (${String(gm.setupGrade)} !== ${String(input.setupGrade)})`,
    };
  }

  if (input.actual.pnl === null) {
    if (gm.realizedPnl !== null) {
      return {
        ok: false,
        reason: `groundedMetrics.realizedPnl drift (${gm.realizedPnl} !== null)`,
      };
    }
  } else if (gm.realizedPnl === null || !canonicalDecimalEquals(gm.realizedPnl, input.actual.pnl)) {
    return {
      ok: false,
      reason: `groundedMetrics.realizedPnl drift (${String(gm.realizedPnl)} !== ${input.actual.pnl})`,
    };
  }

  if (input.actual.realizedRr === null) {
    if (gm.realizedRr !== null) {
      return {
        ok: false,
        reason: `groundedMetrics.realizedRr drift (${String(gm.realizedRr)} !== null)`,
      };
    }
  } else if (gm.realizedRr === null || Math.abs(gm.realizedRr - input.actual.realizedRr) > 1e-6) {
    return {
      ok: false,
      reason: `groundedMetrics.realizedRr drift (${String(gm.realizedRr)} !== ${String(input.actual.realizedRr)})`,
    };
  }

  const narrativeFields = [
    review.summary,
    ...review.strengths,
    ...review.mistakes,
    ...review.actionableTakeaways,
  ];
  for (const field of narrativeFields) {
    const match = FORBIDDEN_REVIEW_CLAIM_REGEX.exec(field);
    if (match) {
      return {
        ok: false,
        reason: `Forbidden execution or certainty claim detected ("${match[0]}")`,
      };
    }
  }

  return { ok: true, review };
}

/**
 * Pure deterministic fallback post-trade review used when both providers are unavailable or tripped.
 */
export function buildDeterministicFallbackJournalReview(
  input: ReviewJournalEntryInput,
): JournalPostTradeReviewStructured {
  const gradeLabel = input.setupGrade ?? 'UNGRADED';
  const passedCount = input.ruleContext.passedRulesCount;
  const adherence: JournalReviewAdherence =
    input.setupGrade === 'A+' || input.setupGrade === 'A'
      ? 'ALIGNED'
      : input.setupGrade === 'B'
        ? 'PARTIAL'
        : input.setupGrade === 'SKIP'
          ? 'DEVIATED'
          : 'UNRATED';

  const confidence =
    input.setupGrade === 'A+' ? 'HIGH' : input.setupGrade === 'A' ? 'MODERATE' : 'LOW';

  const pnlPart =
    input.actual.pnl !== null ? `Realized PnL ${input.actual.pnl}` : 'Realized PnL pending';
  const rrPart =
    input.actual.realizedRr !== null
      ? `Realized R:R ${input.actual.realizedRr.toFixed(2)}`
      : 'Realized R:R unrecorded';

  const strengths: string[] = [];
  const mistakes: string[] = [];

  if (passedCount !== null && passedCount >= 4) {
    strengths.push(`Setup met ${passedCount}/6 deterministic checklist rules (${gradeLabel}).`);
  }
  if (input.planned.slPrice !== null && input.planned.invalidationPrice !== null) {
    strengths.push(
      `Defined SL (${input.planned.slPrice}) and invalidation (${input.planned.invalidationPrice}) prior to entry.`,
    );
  }
  if (strengths.length === 0) {
    strengths.push(
      `Trade logged in ${input.environment} journal for ${input.symbol} ${input.tf} post-trade review.`,
    );
  }

  if (input.setupGrade === 'SKIP') {
    mistakes.push('Entered setup graded SKIP against deterministic checklist gates.');
  }
  if (input.ownerNotes.trim().length === 0) {
    mistakes.push(
      'Owner execution notes are empty; document entry trigger and management decisions.',
    );
  }

  const actionableTakeaways: string[] = [
    `Review ${input.symbol} ${input.tf} plan-vs-actual adherence (${pnlPart}, ${rrPart}) against rule checklist.`,
    'Ensure emotion and execution tags remain consistent across future setups.',
  ];

  const summary = `${input.environment} journal review for ${input.symbol} (${input.tf}, grade ${gradeLabel}): ${pnlPart}, ${rrPart}. Deterministic summary only — AI post-trade narrative unavailable.`;

  return JournalPostTradeReviewStructuredSchema.parse({
    summary,
    executionAdherence: adherence,
    confidence,
    strengths,
    mistakes,
    actionableTakeaways,
    groundedMetrics: {
      environment: input.environment,
      symbol: input.symbol,
      tf: input.tf,
      setupGrade: input.setupGrade,
      realizedPnl: input.actual.pnl,
      realizedRr: input.actual.realizedRr,
    },
    caveat: MANDATORY_AI_CAVEAT,
  });
}

export interface JournalReviewExecutionContext {
  readonly clock: Clock;
  readonly geminiProvider: AiNarrativeProvider | undefined;
  readonly ollamaProvider: AiNarrativeProvider | undefined;
  readonly geminiBreaker: CircuitBreaker;
  readonly ollamaBreaker: CircuitBreaker;
  readonly requestTimeoutMs: number;
  readonly tryConsumeDailyCall: () => boolean;
  readonly emitTelemetry: (event: Omit<AiTelemetryEvent, 'timestampUtcMs'>) => void;
}

export interface ReviewJournalOptions {
  readonly promptVersion?: string;
}

export interface JournalReviewServiceOptions {
  readonly clock: Clock;
  readonly geminiProvider?: AiNarrativeProvider;
  readonly ollamaProvider?: AiNarrativeProvider;
  readonly requestTimeoutMs?: number;
  readonly dailyCallCap?: number;
  readonly circuitBreaker?: Omit<CircuitBreakerOptions, 'clock'>;
  readonly onTelemetry?: (event: AiTelemetryEvent) => void;
}

async function tryReviewWithProvider(
  ctx: JournalReviewExecutionContext,
  provider: AiNarrativeProvider,
  breaker: CircuitBreaker,
  input: ReviewJournalEntryInput,
  inputHash: string,
  promptVersion: string,
  systemPrompt: string,
  userPrompt: string,
): Promise<{ ok: true; result: JournalAiReviewResult } | { ok: false; reason: string }> {
  if (!provider.isConfigured()) {
    return { ok: false, reason: `${provider.kind} not configured` };
  }

  const stateBefore = breaker.getState();
  if (!breaker.canAttempt()) {
    return { ok: false, reason: `${provider.kind} circuit breaker OPEN` };
  }
  if (stateBefore === 'HALF_OPEN') {
    ctx.emitTelemetry({
      type: 'ai.circuit_half_open',
      provider: provider.kind,
      signalId: input.journalEntryId,
      promptVersion,
    });
  }

  if (!ctx.tryConsumeDailyCall()) {
    return { ok: false, reason: 'AI_DAILY_CALL_CAP_REACHED' };
  }

  const attemptStartedUtcMs = ctx.clock.nowUtcMs();
  ctx.emitTelemetry({
    type: 'ai.attempt',
    provider: provider.kind,
    signalId: input.journalEntryId,
    promptVersion,
  });

  try {
    const response = await provider.generateExplanation({
      promptVersion,
      systemPrompt,
      userPrompt,
      timeoutMs: ctx.requestTimeoutMs,
      responseJsonSchema: AI_JOURNAL_REVIEW_RESPONSE_JSON_SCHEMA,
      maxOutputTokens: 1536,
    });

    const validation = validateGroundedJournalReview(response.rawText, input);
    if (!validation.ok) {
      const failure = breaker.recordFailure();
      ctx.emitTelemetry({
        type: 'ai.failure',
        provider: provider.kind,
        signalId: input.journalEntryId,
        promptVersion,
        latencyMs: response.latencyMs,
        reason: validation.reason,
      });
      if (failure.transitionedToOpen) {
        ctx.emitTelemetry({
          type: 'ai.circuit_opened',
          provider: provider.kind,
          signalId: input.journalEntryId,
          promptVersion,
          reason: validation.reason,
        });
      }
      return { ok: false, reason: validation.reason };
    }

    const recovery = breaker.recordSuccess();
    if (recovery.previousState === 'HALF_OPEN') {
      ctx.emitTelemetry({
        type: 'ai.circuit_closed',
        provider: provider.kind,
        signalId: input.journalEntryId,
        promptVersion,
      });
    }

    ctx.emitTelemetry({
      type: 'ai.success',
      provider: provider.kind,
      signalId: input.journalEntryId,
      promptVersion,
      latencyMs: response.latencyMs,
    });

    return {
      ok: true,
      result: JournalAiReviewResultSchema.parse({
        journalEntryId: input.journalEntryId,
        promptVersion,
        inputHash,
        reviewMode: 'AI_ENRICHED',
        provider: provider.kind,
        model: response.model,
        cached: false,
        generatedUtcMs: ctx.clock.nowUtcMs(),
        latencyMs: response.latencyMs,
        degradedReason: null,
        review: validation.review,
        ...(response.tokenUsage ? { tokenUsage: response.tokenUsage } : {}),
      }),
    };
  } catch (error) {
    const reason = sanitizeAiErrorMessage(error);
    const latencyMs = Math.max(0, ctx.clock.nowUtcMs() - attemptStartedUtcMs);
    const failure = breaker.recordFailure();
    ctx.emitTelemetry({
      type: 'ai.failure',
      provider: provider.kind,
      signalId: input.journalEntryId,
      promptVersion,
      latencyMs,
      reason,
    });
    if (failure.transitionedToOpen) {
      ctx.emitTelemetry({
        type: 'ai.circuit_opened',
        provider: provider.kind,
        signalId: input.journalEntryId,
        promptVersion,
        reason,
      });
    }
    return { ok: false, reason };
  }
}

export async function executeJournalReview(
  ctx: JournalReviewExecutionContext,
  rawInput: ReviewJournalEntryInput,
  options: ReviewJournalOptions = {},
): Promise<JournalAiReviewResult> {
  const input = ReviewJournalEntryInputSchema.parse(rawInput);
  const promptVersion = options.promptVersion ?? AI_JOURNAL_REVIEW_PROMPT_VERSION;
  const inputHash = computeJournalReviewInputHash(input);
  const builtPrompt = buildJournalReviewPrompt(input, promptVersion);
  const startedAtUtcMs = ctx.clock.nowUtcMs();

  const failureReasons: string[] = [];

  if (ctx.geminiProvider) {
    const geminiOutcome = await tryReviewWithProvider(
      ctx,
      ctx.geminiProvider,
      ctx.geminiBreaker,
      input,
      inputHash,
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

  if (ctx.ollamaProvider) {
    const ollamaOutcome = await tryReviewWithProvider(
      ctx,
      ctx.ollamaProvider,
      ctx.ollamaBreaker,
      input,
      inputHash,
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
  const fallbackReview = buildDeterministicFallbackJournalReview(input);
  const latencyMs = Math.max(0, ctx.clock.nowUtcMs() - startedAtUtcMs);

  ctx.emitTelemetry({
    type: 'ai.fallback_deterministic',
    provider: 'deterministic-only',
    signalId: input.journalEntryId,
    promptVersion: builtPrompt.promptVersion,
    latencyMs,
    reason: degradedReason,
  });

  return JournalAiReviewResultSchema.parse({
    journalEntryId: input.journalEntryId,
    promptVersion: builtPrompt.promptVersion,
    inputHash,
    reviewMode: 'DETERMINISTIC_ONLY',
    provider: 'deterministic-only',
    model: 'deterministic-engine',
    cached: false,
    generatedUtcMs: ctx.clock.nowUtcMs(),
    latencyMs,
    degradedReason,
    review: fallbackReview,
  });
}
