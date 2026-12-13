import { formatStrategyAstSummary, validateStrategyAst } from '@liqora/analysis-engine';
import {
  AI_RULE_TRANSLATE_PROMPT_VERSION,
  AiRawStrategyDraftSchema,
  MANDATORY_AI_CAVEAT,
  StrategyMechanicalParamsSchema,
  TranslateStrategyRequestSchema,
  TranslateStrategyResultSchema,
  scanRawAstSafety,
  type AstValidationIssue,
  type Clock,
  type StrategyDslDocument,
  type StrategyMechanicalParams,
  type TranslateStrategyRequest,
  type TranslateStrategyResult,
} from '@liqora/contracts';
import type { CircuitBreaker, CircuitBreakerOptions } from './circuit-breaker.js';
import { buildTranslateStrategyPrompt } from './prompt-builder.js';
import { sanitizeAiErrorMessage } from './redaction.js';
import type { AiNarrativeProvider, AiTelemetryEvent } from './types.js';

export type StrategyDraftValidationOutcome =
  | {
      readonly ok: true;
      readonly draftName: string | null;
      readonly draftDescription: string | null;
      readonly draftParams: StrategyMechanicalParams;
      readonly draftRuleAst: StrategyDslDocument;
      readonly strategyHash: string;
      readonly reverseTranslationPlainEnglish: string;
      readonly assumptions: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly issues: readonly AstValidationIssue[];
    };

/**
 * Hard Validation Gate for NL-to-AST LLM outputs (`FEATURE_DEVELOPMENT.md §5.2`, `AUTHENTICATION_AND_SECURITY.md §9`).
 * Rejects malformed JSON, prototype-pollution keys, disallowed operators/predicates, out-of-range
 * mechanical parameters, or excessive AST depth/node count — never returning unvalidated ASTs.
 */
export function validateTranslatedStrategyDraft(
  rawText: string,
  baseParams: Record<string, unknown> = {},
): StrategyDraftValidationOutcome {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      reason: 'Empty AI provider response',
      issues: [
        { path: '$', code: 'EMPTY_RESPONSE', message: 'AI provider returned empty output.' },
      ],
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      reason: 'Malformed non-JSON AI provider response',
      issues: [
        { path: '$', code: 'MALFORMED_JSON', message: 'AI provider output is not valid JSON.' },
      ],
    };
  }

  const envelopeSafety = scanRawAstSafety(parsedJson);
  if (!envelopeSafety.safe) {
    return {
      ok: false,
      reason: envelopeSafety.reason ?? 'Unsafe JSON payload structure',
      issues: [
        {
          path: envelopeSafety.path,
          code: 'UNSAFE_AST_STRUCTURE',
          message: envelopeSafety.reason ?? 'Unsafe JSON payload structure.',
        },
      ],
    };
  }

  const draftParsed = AiRawStrategyDraftSchema.safeParse(parsedJson);
  if (!draftParsed.success) {
    const issues: AstValidationIssue[] = draftParsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.map((p) => String(p)).join('.') : '$',
      code: issue.code,
      message: issue.message,
    }));
    const first = issues[0];
    return {
      ok: false,
      reason: `AI draft envelope failed Zod validation (${first ? `${first.path}: ${first.message}` : 'invalid shape'})`,
      issues,
    };
  }

  const draft = draftParsed.data;
  const mergedParamsInput: Record<string, unknown> = {
    ...baseParams,
    ...draft.draftParams,
  };
  const paramsParsed = StrategyMechanicalParamsSchema.safeParse(mergedParamsInput);
  if (!paramsParsed.success) {
    const issues: AstValidationIssue[] = paramsParsed.error.issues.map((issue) => ({
      path:
        issue.path.length > 0
          ? `draftParams.${issue.path.map((p) => String(p)).join('.')}`
          : 'draftParams',
      code: issue.code,
      message: issue.message,
    }));
    const first = issues[0];
    return {
      ok: false,
      reason: `AI draftParams failed validation (${first ? `${first.path}: ${first.message}` : 'invalid params'})`,
      issues,
    };
  }

  const resolvedParams = paramsParsed.data;
  const astValidation = validateStrategyAst(draft.draftRuleAst, resolvedParams);
  if (!astValidation.valid || !astValidation.document || !astValidation.strategyHash) {
    const issues: AstValidationIssue[] = astValidation.issues.map((issue) => ({
      path: issue.path.startsWith('$')
        ? `draftRuleAst${issue.path.slice(1)}`
        : `draftRuleAst.${issue.path}`,
      code: issue.code,
      message: issue.message,
    }));
    const first = issues[0];
    return {
      ok: false,
      reason: `AI draftRuleAst failed closed-world AST validation (${first ? `${first.path}: ${first.message}` : 'invalid AST'})`,
      issues,
    };
  }

  const reverseTranslationPlainEnglish = formatStrategyAstSummary(astValidation.document);

  return {
    ok: true,
    draftName: draft.draftName ?? null,
    draftDescription: draft.draftDescription ?? null,
    draftParams: resolvedParams,
    draftRuleAst: astValidation.document,
    strategyHash: astValidation.strategyHash,
    reverseTranslationPlainEnglish,
    assumptions: draft.assumptions,
  };
}

export interface TranslateStrategyExecutionContext {
  readonly clock: Clock;
  readonly geminiProvider: AiNarrativeProvider | undefined;
  readonly ollamaProvider: AiNarrativeProvider | undefined;
  readonly geminiBreaker: CircuitBreaker;
  readonly ollamaBreaker: CircuitBreaker;
  readonly requestTimeoutMs: number;
  readonly tryConsumeDailyCall: () => boolean;
  readonly emitTelemetry: (event: Omit<AiTelemetryEvent, 'timestampUtcMs'>) => void;
}

export interface TranslateStrategyOptions {
  readonly promptVersion?: string;
}

type ProviderAttemptOutcome =
  | { readonly ok: true; readonly result: TranslateStrategyResult }
  | {
      readonly ok: false;
      readonly kind: 'REJECTED' | 'UNAVAILABLE';
      readonly provider: 'gemini' | 'ollama';
      readonly model: string;
      readonly reason: string;
      readonly issues: readonly AstValidationIssue[];
      readonly latencyMs: number;
    };

async function tryTranslateWithProvider(
  ctx: TranslateStrategyExecutionContext,
  provider: AiNarrativeProvider,
  breaker: CircuitBreaker,
  input: TranslateStrategyRequest,
  promptVersion: string,
  systemPrompt: string,
  userPrompt: string,
): Promise<ProviderAttemptOutcome> {
  if (!provider.isConfigured()) {
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      provider: provider.kind,
      model: provider.model,
      reason: `${provider.kind} not configured`,
      issues: [],
      latencyMs: 0,
    };
  }

  const stateBefore = breaker.getState();
  if (!breaker.canAttempt()) {
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      provider: provider.kind,
      model: provider.model,
      reason: `${provider.kind} circuit breaker OPEN`,
      issues: [],
      latencyMs: 0,
    };
  }
  if (stateBefore === 'HALF_OPEN') {
    ctx.emitTelemetry({
      type: 'ai.circuit_half_open',
      provider: provider.kind,
      signalId: 'strategy-translate',
      promptVersion,
    });
  }

  if (!ctx.tryConsumeDailyCall()) {
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      provider: provider.kind,
      model: provider.model,
      reason: 'AI_DAILY_CALL_CAP_REACHED',
      issues: [],
      latencyMs: 0,
    };
  }

  const attemptStartedUtcMs = ctx.clock.nowUtcMs();
  ctx.emitTelemetry({
    type: 'ai.attempt',
    provider: provider.kind,
    signalId: 'strategy-translate',
    promptVersion,
  });

  try {
    const response = await provider.generateExplanation({
      promptVersion,
      systemPrompt,
      userPrompt,
      timeoutMs: ctx.requestTimeoutMs,
      responseJsonSchema: null,
      maxOutputTokens: 2048,
    });

    const validation = validateTranslatedStrategyDraft(response.rawText, input.baseParams);
    if (!validation.ok) {
      const failure = breaker.recordFailure();
      ctx.emitTelemetry({
        type: 'ai.failure',
        provider: provider.kind,
        signalId: 'strategy-translate',
        promptVersion,
        latencyMs: response.latencyMs,
        reason: validation.reason,
      });
      if (failure.transitionedToOpen) {
        ctx.emitTelemetry({
          type: 'ai.circuit_opened',
          provider: provider.kind,
          signalId: 'strategy-translate',
          promptVersion,
          reason: validation.reason,
        });
      }
      return {
        ok: false,
        kind: 'REJECTED',
        provider: provider.kind,
        model: response.model,
        reason: validation.reason,
        issues: validation.issues,
        latencyMs: response.latencyMs,
      };
    }

    const recovery = breaker.recordSuccess();
    if (recovery.previousState === 'HALF_OPEN') {
      ctx.emitTelemetry({
        type: 'ai.circuit_closed',
        provider: provider.kind,
        signalId: 'strategy-translate',
        promptVersion,
      });
    }

    ctx.emitTelemetry({
      type: 'ai.success',
      provider: provider.kind,
      signalId: 'strategy-translate',
      promptVersion,
      latencyMs: response.latencyMs,
    });

    return {
      ok: true,
      result: TranslateStrategyResultSchema.parse({
        status: 'VALID',
        promptVersion,
        provider: provider.kind,
        model: response.model,
        generatedUtcMs: ctx.clock.nowUtcMs(),
        latencyMs: response.latencyMs,
        degradedReason: null,
        draftName: validation.draftName,
        draftDescription: validation.draftDescription,
        draftParams: validation.draftParams,
        draftRuleAst: validation.draftRuleAst,
        strategyHash: validation.strategyHash,
        reverseTranslationPlainEnglish: validation.reverseTranslationPlainEnglish,
        validationIssues: [],
        assumptions: [...validation.assumptions],
        ...(response.tokenUsage ? { tokenUsage: response.tokenUsage } : {}),
        caveat: MANDATORY_AI_CAVEAT,
      }),
    };
  } catch (error) {
    const reason = sanitizeAiErrorMessage(error);
    const latencyMs = Math.max(0, ctx.clock.nowUtcMs() - attemptStartedUtcMs);
    const failure = breaker.recordFailure();
    ctx.emitTelemetry({
      type: 'ai.failure',
      provider: provider.kind,
      signalId: 'strategy-translate',
      promptVersion,
      latencyMs,
      reason,
    });
    if (failure.transitionedToOpen) {
      ctx.emitTelemetry({
        type: 'ai.circuit_opened',
        provider: provider.kind,
        signalId: 'strategy-translate',
        promptVersion,
        reason,
      });
    }
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      provider: provider.kind,
      model: provider.model,
      reason,
      issues: [],
      latencyMs,
    };
  }
}

export async function executeStrategyTranslation(
  ctx: TranslateStrategyExecutionContext,
  rawInput: TranslateStrategyRequest,
  options: TranslateStrategyOptions = {},
): Promise<TranslateStrategyResult> {
  const input = TranslateStrategyRequestSchema.parse(rawInput);
  const promptVersion = options.promptVersion ?? AI_RULE_TRANSLATE_PROMPT_VERSION;
  const builtPrompt = buildTranslateStrategyPrompt(input, promptVersion);
  const startedAtUtcMs = ctx.clock.nowUtcMs();

  const failureReasons: string[] = [];
  let lastRejected: Extract<ProviderAttemptOutcome, { ok: false }> | null = null;

  if (ctx.geminiProvider) {
    const geminiOutcome = await tryTranslateWithProvider(
      ctx,
      ctx.geminiProvider,
      ctx.geminiBreaker,
      input,
      builtPrompt.promptVersion,
      builtPrompt.systemPrompt,
      builtPrompt.userPrompt,
    );
    if (geminiOutcome.ok) {
      return geminiOutcome.result;
    }
    failureReasons.push(geminiOutcome.reason);
    if (geminiOutcome.kind === 'REJECTED') {
      lastRejected = geminiOutcome;
    }
  } else {
    failureReasons.push('gemini not configured');
  }

  if (ctx.ollamaProvider) {
    const ollamaOutcome = await tryTranslateWithProvider(
      ctx,
      ctx.ollamaProvider,
      ctx.ollamaBreaker,
      input,
      builtPrompt.promptVersion,
      builtPrompt.systemPrompt,
      builtPrompt.userPrompt,
    );
    if (ollamaOutcome.ok) {
      return ollamaOutcome.result;
    }
    failureReasons.push(ollamaOutcome.reason);
    if (ollamaOutcome.kind === 'REJECTED') {
      lastRejected = ollamaOutcome;
    }
  } else {
    failureReasons.push('ollama not configured');
  }

  const degradedReason = sanitizeAiErrorMessage(failureReasons.join('; '));
  const latencyMs = Math.max(0, ctx.clock.nowUtcMs() - startedAtUtcMs);

  ctx.emitTelemetry({
    type: 'ai.fallback_deterministic',
    provider: lastRejected ? lastRejected.provider : 'deterministic-only',
    signalId: 'strategy-translate',
    promptVersion: builtPrompt.promptVersion,
    latencyMs,
    reason: degradedReason,
  });

  if (lastRejected) {
    return TranslateStrategyResultSchema.parse({
      status: 'REJECTED',
      promptVersion: builtPrompt.promptVersion,
      provider: lastRejected.provider,
      model: lastRejected.model,
      generatedUtcMs: ctx.clock.nowUtcMs(),
      latencyMs,
      degradedReason,
      draftName: null,
      draftDescription: null,
      draftParams: null,
      draftRuleAst: null,
      strategyHash: null,
      reverseTranslationPlainEnglish: null,
      validationIssues: [...lastRejected.issues],
      assumptions: [],
      caveat: MANDATORY_AI_CAVEAT,
    });
  }

  return TranslateStrategyResultSchema.parse({
    status: 'UNAVAILABLE',
    promptVersion: builtPrompt.promptVersion,
    provider: 'deterministic-only',
    model: 'deterministic-engine',
    generatedUtcMs: ctx.clock.nowUtcMs(),
    latencyMs,
    degradedReason,
    draftName: null,
    draftDescription: null,
    draftParams: null,
    draftRuleAst: null,
    strategyHash: null,
    reverseTranslationPlainEnglish: null,
    validationIssues: [],
    assumptions: [],
    caveat: MANDATORY_AI_CAVEAT,
  });
}

export interface StrategyTranslationServiceOptions {
  readonly clock: Clock;
  readonly geminiProvider?: AiNarrativeProvider;
  readonly ollamaProvider?: AiNarrativeProvider;
  readonly requestTimeoutMs?: number;
  readonly dailyCallCap?: number;
  readonly circuitBreaker?: Omit<CircuitBreakerOptions, 'clock'>;
  readonly onTelemetry?: (event: AiTelemetryEvent) => void;
}
