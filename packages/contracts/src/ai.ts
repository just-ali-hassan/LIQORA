import { z } from 'zod';
import {
  ExplanationModeSchema,
  SetupGradeSchema,
  SignalDirectionSchema,
  SignalEvidenceSchema,
} from './analysis.js';
import { DecimalStringSchema, TimeframeSchema, UlidSchema, UtcMsSchema } from './common.js';
import { DataProvenanceSchema } from './provenance.js';
import { AiStatusSchema } from './safety.js';

/**
 * Versioned prompt identifier for deterministic setup explanation (`INTEGRATIONS.md §7.3`).
 */
export const AI_EXPLAIN_PROMPT_VERSION = 'setup-explain-v1' as const;

/**
 * Mandatory non-collapsible risk/caveat statement (`DESIGN.md §9`).
 */
export const MANDATORY_AI_CAVEAT =
  'Analysis only — not financial advice. No outcome is guaranteed. Verify independently before acting.' as const;

/**
 * Provenance of an AI explanation response (`gemini`, `ollama`, or `deterministic-only`).
 */
export const AiProvenanceProviderSchema = z.enum(['gemini', 'ollama', 'deterministic-only']);
export type AiProvenanceProvider = z.infer<typeof AiProvenanceProviderSchema>;

/**
 * Categorical model confidence explicitly tied to deterministic evidence (`DESIGN.md §9`).
 */
export const AiConfidenceLevelSchema = z.enum(['LOW', 'MODERATE', 'HIGH']);
export type AiConfidenceLevel = z.infer<typeof AiConfidenceLevelSchema>;

/**
 * Per-provider circuit breaker states (`INTEGRATIONS.md §7.3`, `ARCHITECTURE.md §9`).
 */
export const AiCircuitStateSchema = z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']);
export type AiCircuitState = z.infer<typeof AiCircuitStateSchema>;

export const AiQualifiedConfidenceSchema = z.object({
  level: AiConfidenceLevelSchema,
  evidenceBasis: z.string().trim().min(10).max(500),
});
export type AiQualifiedConfidence = z.infer<typeof AiQualifiedConfidenceSchema>;

/**
 * Deterministic price & grade snapshot echoed by LLM output so drift/fabrication is rejected.
 */
export const AiGroundedLevelsSchema = z.object({
  direction: SignalDirectionSchema,
  grade: SetupGradeSchema,
  entryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tp1Price: DecimalStringSchema,
  tp2Price: DecimalStringSchema.nullable(),
  invalidationPrice: DecimalStringSchema,
  rrRatio: z.number().nonnegative(),
});
export type AiGroundedLevels = z.infer<typeof AiGroundedLevelsSchema>;

/**
 * Strict structured explanation output (`ARCHITECTURE.md §9`, `DESIGN.md §9`).
 */
export const AiStructuredExplanationSchema = z.object({
  rationale: z.string().trim().min(20).max(2000),
  invalidationSummary: z.string().trim().min(10).max(800),
  riskRewardSummary: z.string().trim().min(10).max(800),
  qualifiedConfidence: AiQualifiedConfidenceSchema,
  evidenceChecklist: z.array(z.string().trim().min(3).max(400)).min(1).max(12),
  caveat: z.string().trim().min(15).max(500),
  groundedLevels: AiGroundedLevelsSchema,
});
export type AiStructuredExplanation = z.infer<typeof AiStructuredExplanationSchema>;

/**
 * Pre-computed deterministic Phase 3 signal snapshot supplied to `packages/ai-layer`.
 */
export const ExplainSignalInputSchema = z.object({
  signalId: UlidSchema,
  symbol: z.string().trim().min(1).max(32),
  tf: TimeframeSchema,
  provenance: DataProvenanceSchema,
  strategyName: z.string().trim().min(1).max(120),
  strategyVersionId: UlidSchema,
  direction: SignalDirectionSchema,
  grade: SetupGradeSchema,
  entryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tp1Price: DecimalStringSchema,
  tp2Price: DecimalStringSchema.nullable(),
  invalidationPrice: DecimalStringSchema,
  rrRatio: z.number().nonnegative(),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  candleOpenUtcMs: UtcMsSchema,
  evidence: SignalEvidenceSchema,
});
export type ExplainSignalInput = z.infer<typeof ExplainSignalInputSchema>;

/**
 * Request body contract for `POST /api/v1/signals/:id/explain` (`API.md §5.3`).
 */
export const ExplainSignalRequestSchema = z.object({
  promptVersion: z.string().trim().min(1).max(64).default(AI_EXPLAIN_PROMPT_VERSION),
  forceRefresh: z.boolean().default(false),
});
export type ExplainSignalRequest = z.infer<typeof ExplainSignalRequestSchema>;

export const AiTokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
});
export type AiTokenUsage = z.infer<typeof AiTokenUsageSchema>;

/**
 * Response payload contract for signal explanation (`API.md §5.3`, `ARCHITECTURE.md §9`).
 */
export const AiExplanationResultSchema = z.object({
  signalId: UlidSchema,
  promptVersion: z.string().trim().min(1).max(64),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  explanationMode: ExplanationModeSchema,
  provider: AiProvenanceProviderSchema,
  model: z.string().trim().min(1).max(120),
  cached: z.boolean(),
  generatedUtcMs: UtcMsSchema,
  latencyMs: z.number().int().nonnegative(),
  degradedReason: z.string().trim().min(1).nullable(),
  explanation: AiStructuredExplanationSchema,
  tokenUsage: AiTokenUsageSchema.optional(),
});
export type AiExplanationResult = z.infer<typeof AiExplanationResultSchema>;

export const AiProviderHealthSchema = z.object({
  provider: z.enum(['gemini', 'ollama']),
  configured: z.boolean(),
  circuitState: AiCircuitStateSchema,
  recentFailureCount: z.number().int().nonnegative(),
  openedAtUtcMs: UtcMsSchema.nullable(),
  cooldownUntilUtcMs: UtcMsSchema.nullable(),
});
export type AiProviderHealth = z.infer<typeof AiProviderHealthSchema>;

export const AiServiceStatusSchema = z.object({
  status: AiStatusSchema,
  dailyCallsUsed: z.number().int().nonnegative(),
  dailyCallCap: z.number().int().nonnegative(),
  gemini: AiProviderHealthSchema,
  ollama: AiProviderHealthSchema,
});
export type AiServiceStatus = z.infer<typeof AiServiceStatusSchema>;
