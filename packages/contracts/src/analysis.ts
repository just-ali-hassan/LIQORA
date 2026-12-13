import { z } from 'zod';
import {
  ChartOverlayStatusSchema,
  DecimalStringSchema,
  TimeframeSchema,
  UlidSchema,
  UtcMsSchema,
} from './common.js';
import { DataProvenanceSchema } from './provenance.js';

/**
 * Directional market structure bias (`FEATURE_DEVELOPMENT.md §2–4`).
 */
export const TrendBiasSchema = z.enum(['BULLISH', 'BEARISH', 'NEUTRAL']);
export type TrendBias = z.infer<typeof TrendBiasSchema>;

/**
 * Setup / signal direction (`DATABASE.md §6.2`).
 */
export const SignalDirectionSchema = z.enum(['LONG', 'SHORT', 'NO_SETUP']);
export type SignalDirection = z.infer<typeof SignalDirectionSchema>;

export const SetupDirectionSchema = z.enum(['LONG', 'SHORT']);
export type SetupDirection = z.infer<typeof SetupDirectionSchema>;

/**
 * Deterministic Setup Grade (`FEATURE_DEVELOPMENT.md §4.2`).
 */
export const SetupGradeSchema = z.enum(['A+', 'A', 'B', 'SKIP']);
export type SetupGrade = z.infer<typeof SetupGradeSchema>;

/**
 * Setup lifecycle state machine (`FEATURE_DEVELOPMENT.md §4.3`).
 */
export const SetupLifecycleStatusSchema = z.enum([
  'PENDING_ENTRY',
  'ACTIVE',
  'INVALIDATED',
  'EXPIRED',
  'COMPLETED',
]);
export type SetupLifecycleStatus = z.infer<typeof SetupLifecycleStatusSchema>;

export const SetupOutcomeSchema = z
  .enum(['TP1_HIT', 'TP2_HIT', 'SL_HIT', 'INVALIDATED', 'EXPIRED'])
  .nullable();
export type SetupOutcome = z.infer<typeof SetupOutcomeSchema>;

/**
 * Six-rule deterministic grading checklist keys (`FEATURE_DEVELOPMENT.md §4.1`).
 */
export const GradingRuleKeySchema = z.enum([
  'HTF_BIAS_ALIGNED',
  'LIQUIDITY_SWEEP',
  'DISPLACEMENT_STRUCTURE',
  'UNMITIGATED_POI',
  'ACTIVE_KILLZONE',
  'MIN_RR_SATISFIED',
]);
export type GradingRuleKey = z.infer<typeof GradingRuleKeySchema>;

export const GradingGateTypeSchema = z.enum(['MANDATORY', 'CONFLUENCE']);
export type GradingGateType = z.infer<typeof GradingGateTypeSchema>;

/**
 * Honest explanation mode stamp (`DETERMINISTIC_ONLY` in Phase 3; Phase 4 owns LLM narratives).
 */
export const ExplanationModeSchema = z.enum(['DETERMINISTIC_ONLY', 'AI_ENRICHED']);
export type ExplanationMode = z.infer<typeof ExplanationModeSchema>;

export const ChecklistItemSchema = z.object({
  ruleKey: GradingRuleKeySchema,
  gateType: GradingGateTypeSchema,
  passed: z.boolean(),
  reason: z.string().min(1),
  evidenceRefIds: z.array(z.string().min(1)),
  chochOverride: z.boolean().optional(),
});
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const HtfTimeframeSchema = z.enum(['1D', '4h', '1h']);
export type HtfTimeframe = z.infer<typeof HtfTimeframeSchema>;

export const HtfBiasSummarySchema = z.object({
  overallBias: TrendBiasSchema,
  byTimeframe: z.object({
    '1D': TrendBiasSchema,
    '4h': TrendBiasSchema,
    '1h': TrendBiasSchema,
  }),
  confirmedCount: z.number().int().nonnegative(),
});
export type HtfBiasSummaryContract = z.infer<typeof HtfBiasSummarySchema>;

export const MtfAlignmentSchema = z.enum([
  'ALIGNED_BULLISH',
  'ALIGNED_BEARISH',
  'CONFLICT',
  'NEUTRAL',
]);
export type MtfAlignment = z.infer<typeof MtfAlignmentSchema>;

export const MtfConfluenceSchema = z.object({
  htfBias: HtfBiasSummarySchema,
  ltfBias: TrendBiasSchema,
  alignment: MtfAlignmentSchema,
  alignedTimeframes: z.array(HtfTimeframeSchema),
  conflictingTimeframes: z.array(HtfTimeframeSchema),
  htfStructureCount: z.number().int().nonnegative(),
  htfPoiCount: z.number().int().nonnegative(),
  confluenceScore: z.number().int().min(0).max(100),
});
export type MtfConfluence = z.infer<typeof MtfConfluenceSchema>;

/**
 * Auditable deterministic setup evidence persisted in `signals.evidence_json`.
 */
export const SignalEvidenceSchema = z.object({
  poiId: z.string().min(1),
  poiKind: z.enum(['OB', 'FVG', 'NONE']),
  poiHighPrice: DecimalStringSchema.nullable(),
  poiLowPrice: DecimalStringSchema.nullable(),
  checklist: z.array(ChecklistItemSchema).length(6),
  passedRulesCount: z.number().int().min(0).max(6),
  mandatoryPassed: z.boolean(),
  mtfConfluence: MtfConfluenceSchema,
  invalidationRule: z.string().min(1),
  explanationMode: ExplanationModeSchema,
  status: SetupLifecycleStatusSchema,
  outcome: SetupOutcomeSchema,
  anchorTimeUtc: UtcMsSchema,
  confirmedAtUtc: UtcMsSchema,
  activatedAtUtc: UtcMsSchema.nullable(),
  completedAtUtc: UtcMsSchema.nullable(),
  invalidatedAtUtc: UtcMsSchema.nullable(),
  expiredAtUtc: UtcMsSchema.nullable(),
  activeKillzones: z.array(z.string()),
  strategyAstTrace: z
    .object({
      strategyHash: z.string().regex(/^[0-9a-f]{64}$/),
      rootPassed: z.boolean(),
      passedConfluenceCount: z.number().int().nonnegative(),
      totalConfluenceCount: z.number().int().nonnegative(),
      rootReason: z.string().min(1),
      confluenceResults: z.array(
        z.object({
          key: z.string().min(1),
          label: z.string().min(1),
          passed: z.boolean(),
          reason: z.string().min(1),
        }),
      ),
    })
    .optional(),
});
export type SignalEvidence = z.infer<typeof SignalEvidenceSchema>;

/**
 * Deterministic graded setup / signal record (`GET /api/v1/signals`, `GET /api/v1/signals/:id`).
 */
export const SignalRecordSchema = z.object({
  id: UlidSchema,
  provider: z.string().min(1),
  provenance: DataProvenanceSchema,
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  candleOpenUtcMs: UtcMsSchema,
  strategyVersionId: UlidSchema,
  direction: SignalDirectionSchema,
  grade: SetupGradeSchema,
  evidence: SignalEvidenceSchema,
  invalidationPrice: DecimalStringSchema,
  entryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tp1Price: DecimalStringSchema,
  tp2Price: DecimalStringSchema.nullable(),
  rrRatio: z.number().nonnegative(),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  explanationMode: ExplanationModeSchema,
  aiRationale: z.unknown().nullable(),
  aiProvider: z.enum(['gemini', 'ollama']).nullable(),
  aiGeneratedUtcMs: UtcMsSchema.nullable(),
  createdUtcMs: UtcMsSchema,
});
export type SignalRecord = z.infer<typeof SignalRecordSchema>;

/**
 * Query parameters for `GET /api/v1/signals` (`API.md §2.3, §5.3`).
 */
export const SignalsListQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  symbol: z.string().trim().min(1).optional(),
  tf: TimeframeSchema.optional(),
  grade: SetupGradeSchema.optional(),
  strategyVersionId: UlidSchema.optional(),
  includeSkip: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type SignalsListQuery = z.infer<typeof SignalsListQuerySchema>;

export const SignalIdParamsSchema = z.object({
  id: UlidSchema,
});
export type SignalIdParams = z.infer<typeof SignalIdParamsSchema>;

export const SignalsListResponseSchema = z.object({
  items: z.array(SignalRecordSchema),
  provenance: DataProvenanceSchema.nullable(),
});
export type SignalsListResponse = z.infer<typeof SignalsListResponseSchema>;

/**
 * Persisted immutable strategy version metadata (`DATABASE.md §6.2`, `API.md §5.4`).
 */
export const StrategyVersionRecordSchema = z.object({
  id: UlidSchema,
  strategyId: UlidSchema,
  versionNumber: z.number().int().min(1),
  params: z.record(z.string(), z.unknown()),
  ruleAst: z.record(z.string(), z.unknown()),
  paramsHash: z.string().regex(/^[0-9a-f]{64}$/),
  strategyHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  engineSchemaVersion: z.number().int().min(1),
  createdUtcMs: UtcMsSchema,
});
export type StrategyVersionRecord = z.infer<typeof StrategyVersionRecordSchema>;

export const StrategySummarySchema = z.object({
  id: UlidSchema,
  slug: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  isDefault: z.boolean(),
  isEnabled: z.boolean(),
  isArchived: z.boolean().default(false),
  archivedUtcMs: UtcMsSchema.nullable().default(null),
  activeVersionId: UlidSchema.nullable(),
  activeVersion: StrategyVersionRecordSchema.nullable(),
  createdUtcMs: UtcMsSchema,
  updatedUtcMs: UtcMsSchema,
});
export type StrategySummary = z.infer<typeof StrategySummarySchema>;

export const AnalysisLatestQuerySchema = z.object({
  symbol: z.string().trim().min(1),
  tf: TimeframeSchema,
});
export type AnalysisLatestQuery = z.infer<typeof AnalysisLatestQuerySchema>;

export const AnalysisReferenceLevelSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['PDH', 'PDL', 'PWH', 'PWL', 'ASIAN_HIGH', 'ASIAN_LOW']),
  price: DecimalStringSchema,
  periodKey: z.string().min(1),
  anchorTimeUtc: UtcMsSchema,
  confirmedAtUtc: UtcMsSchema,
});
export type AnalysisReferenceLevel = z.infer<typeof AnalysisReferenceLevelSchema>;

export const AnalysisOverlaySchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['OB', 'FVG', 'LIQUIDITY', 'BOS', 'CHOCH', 'POI', 'ENTRY_SL_TP', 'KILLZONE']),
  label: z.string().min(1),
  isPlaceholder: z.boolean(),
  status: ChartOverlayStatusSchema.optional(),
  startUtcMs: UtcMsSchema,
  endUtcMs: UtcMsSchema.optional(),
  highPrice: DecimalStringSchema.optional(),
  lowPrice: DecimalStringSchema.optional(),
  price: DecimalStringSchema.optional(),
});

/**
 * Deterministic analysis snapshot response (`GET /api/v1/analysis/latest`) and persistence payload.
 */
export const AnalysisSnapshotPayloadSchema = z.object({
  id: UlidSchema.optional(),
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  provenance: DataProvenanceSchema,
  strategyVersionId: UlidSchema,
  evaluationNowUtc: UtcMsSchema,
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  explanationMode: z.literal('DETERMINISTIC_ONLY'),
  atrLatest: DecimalStringSchema.nullable(),
  ltfBias: TrendBiasSchema,
  mtfConfluence: MtfConfluenceSchema,
  overlays: z.array(AnalysisOverlaySchema),
  activeSignal: SignalRecordSchema.nullable(),
  grades: z.array(SetupGradeSchema),
  referenceLevels: z.array(AnalysisReferenceLevelSchema),
});
export type AnalysisSnapshotPayload = z.infer<typeof AnalysisSnapshotPayloadSchema>;

/**
 * `/ws` delta payloads for `overlays:<symbol>:<tf>` and `signals` (`API.md §7.2`).
 */
export const WsOverlaysDeltaSchema = z.object({
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  provenance: DataProvenanceSchema,
  evaluationNowUtc: UtcMsSchema,
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  explanationMode: z.literal('DETERMINISTIC_ONLY'),
  ltfBias: TrendBiasSchema,
  mtfConfluence: MtfConfluenceSchema,
  overlays: z.array(AnalysisOverlaySchema),
  activeSignal: SignalRecordSchema.nullable(),
});
export type WsOverlaysDelta = z.infer<typeof WsOverlaysDeltaSchema>;

export const WsSignalsDeltaSchema = z.object({
  eventType: z.enum(['SetupDetected', 'SetupGraded', 'AiExplanationReady']),
  provenance: DataProvenanceSchema,
  signal: SignalRecordSchema,
});
export type WsSignalsDelta = z.infer<typeof WsSignalsDeltaSchema>;
