import { z } from 'zod';
import { AiConfidenceLevelSchema, AiProvenanceProviderSchema, AiTokenUsageSchema } from './ai.js';
import { ExplanationModeSchema, SetupDirectionSchema, SetupGradeSchema } from './analysis.js';
import { DecimalStringSchema, TimeframeSchema, UlidSchema, UtcMsSchema } from './common.js';

/**
 * Versioned prompt identifier for AI post-trade journal review (`INTEGRATIONS.md §7.3`).
 */
export const AI_JOURNAL_REVIEW_PROMPT_VERSION = 'journal-review-v1' as const;

/**
 * Hard 10 MB attachment size cap (`API.md §3.1`, `DATABASE.md §6.6`).
 */
export const MAX_JOURNAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export const JournalEnvironmentSchema = z.enum(['MANUAL', 'PAPER', 'BACKTEST', 'LIVE']);
export type JournalEnvironment = z.infer<typeof JournalEnvironmentSchema>;

export const JournalAttachmentMimeSchema = z.enum(['image/png', 'image/webp']);
export type JournalAttachmentMime = z.infer<typeof JournalAttachmentMimeSchema>;

export const JournalTagSchema = z.string().trim().min(1).max(40);
export type JournalTag = z.infer<typeof JournalTagSchema>;

export const JournalPlannedSnapshotSchema = z.object({
  entryPrice: DecimalStringSchema.nullable().default(null),
  slPrice: DecimalStringSchema.nullable().default(null),
  tp1Price: DecimalStringSchema.nullable().default(null),
  tp2Price: DecimalStringSchema.nullable().default(null),
  invalidationPrice: DecimalStringSchema.nullable().default(null),
  rrRatio: z.number().finite().nonnegative().nullable().default(null),
});
export type JournalPlannedSnapshot = z.infer<typeof JournalPlannedSnapshotSchema>;

export const JournalActualSnapshotSchema = z.object({
  entryPrice: DecimalStringSchema.nullable().default(null),
  exitPrice: DecimalStringSchema.nullable().default(null),
  qty: DecimalStringSchema.nullable().default(null),
  pnl: DecimalStringSchema.nullable().default(null),
  realizedRr: z.number().finite().nullable().default(null),
  closeReason: z.string().trim().min(1).max(64).nullable().default(null),
});
export type JournalActualSnapshot = z.infer<typeof JournalActualSnapshotSchema>;

export const JournalRuleChecklistSnapshotSchema = z.object({
  ruleKey: z.string().trim().min(1).max(64),
  passed: z.boolean(),
  reason: z.string().trim().min(1).max(400),
});
export type JournalRuleChecklistSnapshot = z.infer<typeof JournalRuleChecklistSnapshotSchema>;

export const JournalRuleContextSchema = z.object({
  strategyName: z.string().trim().min(1).max(120).nullable().default(null),
  passedRulesCount: z.number().int().min(0).max(6).nullable().default(null),
  checklist: z.array(JournalRuleChecklistSnapshotSchema).max(12).default([]),
  notes: z.string().trim().max(1000).nullable().default(null),
});
export type JournalRuleContext = z.infer<typeof JournalRuleContextSchema>;

export const JournalAttachmentDescriptorSchema = z.object({
  id: UlidSchema,
  journalEntryId: UlidSchema,
  relPath: z
    .string()
    .regex(
      /^attachments\/\d{4}\/\d{2}\/[0-9A-HJKMNP-TV-Z]{26}\.(png|webp)$/,
      'Expected attachments/YYYY/MM/<ULID>.(png|webp)',
    ),
  mimeType: JournalAttachmentMimeSchema,
  byteSize: z.number().int().positive().max(MAX_JOURNAL_ATTACHMENT_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  caption: z.string().max(300),
  createdUtcMs: UtcMsSchema,
});
export type JournalAttachmentDescriptor = z.infer<typeof JournalAttachmentDescriptorSchema>;

export const JournalReviewAdherenceSchema = z.enum(['ALIGNED', 'PARTIAL', 'DEVIATED', 'UNRATED']);
export type JournalReviewAdherence = z.infer<typeof JournalReviewAdherenceSchema>;

export const JournalReviewGroundedMetricsSchema = z.object({
  environment: JournalEnvironmentSchema,
  symbol: z.string().trim().min(1).max(32),
  tf: TimeframeSchema,
  setupGrade: SetupGradeSchema.nullable(),
  realizedPnl: DecimalStringSchema.nullable(),
  realizedRr: z.number().finite().nullable(),
});
export type JournalReviewGroundedMetrics = z.infer<typeof JournalReviewGroundedMetricsSchema>;

/**
 * Strict structured AI post-trade review output (`API.md §5.9`, `FEATURE_DEVELOPMENT.md`).
 */
export const JournalPostTradeReviewStructuredSchema = z.object({
  summary: z.string().trim().min(20).max(2000),
  executionAdherence: JournalReviewAdherenceSchema,
  confidence: AiConfidenceLevelSchema,
  strengths: z.array(z.string().trim().min(3).max(400)).min(1).max(8),
  mistakes: z.array(z.string().trim().min(3).max(400)).max(8),
  actionableTakeaways: z.array(z.string().trim().min(3).max(400)).min(1).max(8),
  groundedMetrics: JournalReviewGroundedMetricsSchema,
  caveat: z.string().trim().min(15).max(500),
});
export type JournalPostTradeReviewStructured = z.infer<
  typeof JournalPostTradeReviewStructuredSchema
>;

/**
 * Versioned AI post-trade review envelope cached by `(journalEntryId, promptVersion)`.
 */
export const JournalAiReviewResultSchema = z.object({
  journalEntryId: UlidSchema,
  promptVersion: z.string().trim().min(1).max(64),
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  reviewMode: ExplanationModeSchema,
  provider: AiProvenanceProviderSchema,
  model: z.string().trim().min(1).max(120),
  cached: z.boolean(),
  generatedUtcMs: UtcMsSchema,
  latencyMs: z.number().int().nonnegative(),
  degradedReason: z.string().trim().min(1).nullable(),
  review: JournalPostTradeReviewStructuredSchema,
  tokenUsage: AiTokenUsageSchema.optional(),
});
export type JournalAiReviewResult = z.infer<typeof JournalAiReviewResultSchema>;

/**
 * Pre-computed journal snapshot passed to `@liqora/ai-layer` (zero storage coupling).
 */
export const ReviewJournalEntryInputSchema = z.object({
  journalEntryId: UlidSchema,
  environment: JournalEnvironmentSchema,
  symbol: z.string().trim().min(1).max(32),
  tf: TimeframeSchema,
  side: SetupDirectionSchema.nullable(),
  setupGrade: SetupGradeSchema.nullable(),
  planned: JournalPlannedSnapshotSchema,
  actual: JournalActualSnapshotSchema,
  ruleContext: JournalRuleContextSchema,
  tags: z.array(JournalTagSchema).max(20),
  emotionNotes: z.string().max(4000),
  ownerNotes: z.string().max(8000),
  openedUtcMs: UtcMsSchema,
  closedUtcMs: UtcMsSchema.nullable(),
});
export type ReviewJournalEntryInput = z.infer<typeof ReviewJournalEntryInputSchema>;

export const ReviewJournalEntryRequestSchema = z.object({
  promptVersion: z.string().trim().min(1).max(64).default(AI_JOURNAL_REVIEW_PROMPT_VERSION),
  forceRefresh: z.boolean().default(false),
});
export type ReviewJournalEntryRequest = z.infer<typeof ReviewJournalEntryRequestSchema>;

export const JournalEntrySchema = z.object({
  id: UlidSchema,
  environment: JournalEnvironmentSchema,
  signalId: UlidSchema.nullable(),
  paperPositionId: UlidSchema.nullable(),
  backtestTradeId: UlidSchema.nullable(),
  livePositionId: UlidSchema.nullable(),
  strategyVersionId: UlidSchema.nullable(),
  symbol: z.string().trim().min(1).max(32),
  tf: TimeframeSchema,
  side: SetupDirectionSchema.nullable(),
  setupGrade: SetupGradeSchema.nullable(),
  planned: JournalPlannedSnapshotSchema,
  actual: JournalActualSnapshotSchema,
  ruleContext: JournalRuleContextSchema,
  tags: z.array(JournalTagSchema).max(20),
  emotionNotes: z.string().max(4000),
  ownerNotes: z.string().max(8000),
  aiReview: JournalAiReviewResultSchema.nullable(),
  attachments: z.array(JournalAttachmentDescriptorSchema).default([]),
  openedUtcMs: UtcMsSchema,
  closedUtcMs: UtcMsSchema.nullable(),
  createdUtcMs: UtcMsSchema,
  updatedUtcMs: UtcMsSchema,
});
export type JournalEntry = z.infer<typeof JournalEntrySchema>;

export const CreateJournalEntryRequestSchema = z
  .object({
    environment: JournalEnvironmentSchema,
    signalId: UlidSchema.nullable().default(null),
    paperPositionId: UlidSchema.nullable().default(null),
    backtestTradeId: UlidSchema.nullable().default(null),
    livePositionId: UlidSchema.nullable().default(null),
    strategyVersionId: UlidSchema.nullable().default(null),
    symbol: z.string().trim().min(1).max(32),
    tf: TimeframeSchema,
    side: SetupDirectionSchema.nullable().default(null),
    setupGrade: SetupGradeSchema.nullable().default(null),
    planned: JournalPlannedSnapshotSchema.default({
      entryPrice: null,
      slPrice: null,
      tp1Price: null,
      tp2Price: null,
      invalidationPrice: null,
      rrRatio: null,
    }),
    actual: JournalActualSnapshotSchema.default({
      entryPrice: null,
      exitPrice: null,
      qty: null,
      pnl: null,
      realizedRr: null,
      closeReason: null,
    }),
    ruleContext: JournalRuleContextSchema.default({
      strategyName: null,
      passedRulesCount: null,
      checklist: [],
      notes: null,
    }),
    tags: z.array(JournalTagSchema).max(20).default([]),
    emotionNotes: z.string().max(4000).default(''),
    ownerNotes: z.string().max(8000).default(''),
    openedUtcMs: UtcMsSchema.optional(),
    closedUtcMs: UtcMsSchema.nullable().default(null),
  })
  .refine(
    (entry) => {
      const linkCount =
        (entry.paperPositionId !== null ? 1 : 0) +
        (entry.backtestTradeId !== null ? 1 : 0) +
        (entry.livePositionId !== null ? 1 : 0);
      return linkCount <= 1;
    },
    {
      message: 'A journal entry may link to at most one paper, backtest, or live trade record.',
      path: ['paperPositionId'],
    },
  );
export type CreateJournalEntryRequest = z.infer<typeof CreateJournalEntryRequestSchema>;

export const UpdateJournalEntryRequestSchema = z
  .object({
    setupGrade: SetupGradeSchema.nullable().optional(),
    side: SetupDirectionSchema.nullable().optional(),
    actual: JournalActualSnapshotSchema.optional(),
    tags: z.array(JournalTagSchema).max(20).optional(),
    emotionNotes: z.string().max(4000).optional(),
    ownerNotes: z.string().max(8000).optional(),
    closedUtcMs: UtcMsSchema.nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'At least one journal field must be provided for update.',
  });
export type UpdateJournalEntryRequest = z.infer<typeof UpdateJournalEntryRequestSchema>;

export const JournalOutcomeSchema = z.enum(['WIN', 'LOSS', 'BREAKEVEN', 'OPEN']);
export type JournalOutcome = z.infer<typeof JournalOutcomeSchema>;

export const JournalEntryIdParamsSchema = z.object({
  id: UlidSchema,
});
export type JournalEntryIdParams = z.infer<typeof JournalEntryIdParamsSchema>;

export const JournalAttachmentUploadParamsSchema = z.object({
  entryId: UlidSchema,
});
export type JournalAttachmentUploadParams = z.infer<typeof JournalAttachmentUploadParamsSchema>;

export const AttachmentIdParamsSchema = z.object({
  id: UlidSchema,
});
export type AttachmentIdParams = z.infer<typeof AttachmentIdParamsSchema>;

export const JournalListQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  symbol: z.string().trim().min(1).max(32).optional(),
  environment: JournalEnvironmentSchema.optional(),
  grade: SetupGradeSchema.optional(),
  tag: JournalTagSchema.optional(),
  strategyVersionId: UlidSchema.optional(),
  outcome: JournalOutcomeSchema.optional(),
  fromUtcMs: z.coerce.number().int().nonnegative().optional(),
  toUtcMs: z.coerce.number().int().nonnegative().optional(),
});
export type JournalListQuery = z.infer<typeof JournalListQuerySchema>;

export const JournalListResponseSchema = z.object({
  items: z.array(JournalEntrySchema),
});
export type JournalListResponse = z.infer<typeof JournalListResponseSchema>;

export const DeleteJournalEntryResponseSchema = z.object({
  id: UlidSchema,
  deleted: z.boolean(),
  removedAttachments: z.number().int().nonnegative(),
});
export type DeleteJournalEntryResponse = z.infer<typeof DeleteJournalEntryResponseSchema>;

export const DeleteAttachmentResponseSchema = z.object({
  attachment: JournalAttachmentDescriptorSchema,
  deleted: z.boolean(),
});
export type DeleteAttachmentResponse = z.infer<typeof DeleteAttachmentResponseSchema>;

// ============================================================================
// Phase 7 Alerts & Outbound Telegram Delivery Schemas (`INTEGRATIONS.md §8`)
// ============================================================================

export const AlertEventTypeSchema = z.enum([
  'SETUP_DETECTED',
  'APPROVAL_WAITING',
  'ORDER_FILLED',
  'ORDER_REJECTED',
  'FEED_STALE',
  'WATCHDOG_CRITICAL',
  'EMERGENCY_STOP_ENGAGED',
  'TILT_LOCK_ENGAGED',
]);
export type AlertEventType = z.infer<typeof AlertEventTypeSchema>;

export const AlertSeveritySchema = z.enum(['INFO', 'WARNING', 'CRITICAL']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertChannelSchema = z.enum([
  'IN_APP_TOAST',
  'AUDIO_CHIME',
  'BROWSER_NOTIFICATION',
  'TELEGRAM',
]);
export type AlertChannel = z.infer<typeof AlertChannelSchema>;

export const AlertChannelConfigSchema = z.object({
  inAppToast: z.boolean().default(true),
  audioChime: z.boolean().default(true),
  browserNotification: z.boolean().default(false),
  telegram: z.boolean().default(false),
});
export type AlertChannelConfig = z.infer<typeof AlertChannelConfigSchema>;

export const AlertMinGradeSchema = z.enum(['A+', 'A', 'B']);
export type AlertMinGrade = z.infer<typeof AlertMinGradeSchema>;

export const AlertRuleSchema = z.object({
  id: UlidSchema,
  name: z.string().trim().min(1).max(120),
  eventType: AlertEventTypeSchema,
  isEnabled: z.boolean(),
  minGrade: AlertMinGradeSchema.nullable(),
  symbols: z.array(z.string().trim().min(1).max(32)).max(32),
  channels: AlertChannelConfigSchema,
  cooldownMs: z.number().int().min(0).max(86_400_000),
  createdUtcMs: UtcMsSchema,
  updatedUtcMs: UtcMsSchema,
});
export type AlertRule = z.infer<typeof AlertRuleSchema>;

export const CreateAlertRuleRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  eventType: AlertEventTypeSchema,
  isEnabled: z.boolean().default(true),
  minGrade: AlertMinGradeSchema.nullable().default(null),
  symbols: z.array(z.string().trim().min(1).max(32)).max(32).default([]),
  channels: AlertChannelConfigSchema.default({
    inAppToast: true,
    audioChime: true,
    browserNotification: false,
    telegram: false,
  }),
  cooldownMs: z.number().int().min(0).max(86_400_000).default(60_000),
});
export type CreateAlertRuleRequest = z.infer<typeof CreateAlertRuleRequestSchema>;

export const UpdateAlertRuleRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    isEnabled: z.boolean().optional(),
    minGrade: AlertMinGradeSchema.nullable().optional(),
    symbols: z.array(z.string().trim().min(1).max(32)).max(32).optional(),
    channels: AlertChannelConfigSchema.optional(),
    cooldownMs: z.number().int().min(0).max(86_400_000).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'At least one alert rule field must be provided for update.',
  });
export type UpdateAlertRuleRequest = z.infer<typeof UpdateAlertRuleRequestSchema>;

export const AlertDeliveryStatusSchema = z.enum([
  'SENT',
  'FAILED',
  'SUPPRESSED_COOLDOWN',
  'SKIPPED_DISABLED',
  'SKIPPED_UNCONFIGURED',
]);
export type AlertDeliveryStatus = z.infer<typeof AlertDeliveryStatusSchema>;

export const AlertDeliveryRecordSchema = z.object({
  id: UlidSchema,
  alertEventId: UlidSchema,
  channel: AlertChannelSchema,
  status: AlertDeliveryStatusSchema,
  attemptCount: z.number().int().nonnegative(),
  providerMessageId: z.string().trim().min(1).nullable(),
  errorMessage: z.string().trim().min(1).nullable(),
  suppressedReason: z.string().trim().min(1).nullable(),
  dispatchedUtcMs: UtcMsSchema,
  createdUtcMs: UtcMsSchema,
});
export type AlertDeliveryRecord = z.infer<typeof AlertDeliveryRecordSchema>;

export const AlertEventSchema = z.object({
  id: UlidSchema,
  ruleId: UlidSchema.nullable(),
  eventType: AlertEventTypeSchema,
  severity: AlertSeveritySchema,
  symbol: z.string().trim().min(1).max(32).nullable(),
  tf: TimeframeSchema.nullable(),
  dedupKey: z.string().trim().min(1).max(160).nullable(),
  title: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(1000),
  screenRef: z.string().trim().min(1).max(120).nullable(),
  payload: z.record(z.string(), z.unknown()),
  acknowledged: z.boolean(),
  acknowledgedUtcMs: UtcMsSchema.nullable(),
  occurredUtcMs: UtcMsSchema,
  createdUtcMs: UtcMsSchema,
  deliveries: z.array(AlertDeliveryRecordSchema).optional(),
});
export type AlertEvent = z.infer<typeof AlertEventSchema>;

export const AlertDispatchInputSchema = z.object({
  eventType: AlertEventTypeSchema,
  severity: AlertSeveritySchema,
  symbol: z.string().trim().min(1).max(32).nullable().default(null),
  tf: TimeframeSchema.nullable().default(null),
  dedupKey: z.string().trim().min(1).max(160).nullable().default(null),
  grade: SetupGradeSchema.nullable().default(null),
  direction: SetupDirectionSchema.nullable().default(null),
  title: z.string().trim().min(1).max(200),
  message: z.string().trim().min(1).max(1000),
  screenRef: z.string().trim().min(1).max(120).nullable().default(null),
  payload: z.record(z.string(), z.unknown()).default({}),
  occurredUtcMs: UtcMsSchema.optional(),
});
export type AlertDispatchInput = z.infer<typeof AlertDispatchInputSchema>;

const BooleanQueryParamSchema = z.union([
  z.boolean(),
  z.enum(['true', 'false', '1', '0']).transform((val) => val === 'true' || val === '1'),
]);

export const AlertIdParamsSchema = z.object({
  id: UlidSchema,
});
export type AlertIdParams = z.infer<typeof AlertIdParamsSchema>;

export const AlertRuleIdParamsSchema = z.object({
  id: UlidSchema,
});
export type AlertRuleIdParams = z.infer<typeof AlertRuleIdParamsSchema>;

export const AlertListQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  eventType: AlertEventTypeSchema.optional(),
  severity: AlertSeveritySchema.optional(),
  acknowledged: BooleanQueryParamSchema.optional(),
});
export type AlertListQuery = z.infer<typeof AlertListQuerySchema>;

export const AlertRuleListQuerySchema = z.object({
  enabledOnly: BooleanQueryParamSchema.optional(),
  eventType: AlertEventTypeSchema.optional(),
});
export type AlertRuleListQuery = z.infer<typeof AlertRuleListQuerySchema>;

export const AlertListResponseSchema = z.object({
  items: z.array(AlertEventSchema),
});
export type AlertListResponse = z.infer<typeof AlertListResponseSchema>;

export const AlertRuleListResponseSchema = z.object({
  items: z.array(AlertRuleSchema),
});
export type AlertRuleListResponse = z.infer<typeof AlertRuleListResponseSchema>;

export const DeleteAlertRuleResponseSchema = z.object({
  id: UlidSchema,
  deleted: z.boolean(),
});
export type DeleteAlertRuleResponse = z.infer<typeof DeleteAlertRuleResponseSchema>;

export const DismissAlertResponseSchema = z.object({
  id: UlidSchema,
  dismissed: z.boolean(),
});
export type DismissAlertResponse = z.infer<typeof DismissAlertResponseSchema>;

export const TelegramStatusResponseSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  chatIdConfigured: z.boolean(),
  permissionScope: z.literal('outbound-only-phase7'),
  cooldownDefaultMs: z.number().int().nonnegative(),
  rateLimit: z.object({
    maxPerWindow: z.number().int().positive(),
    windowMs: z.number().int().positive(),
  }),
});
export type TelegramStatusResponse = z.infer<typeof TelegramStatusResponseSchema>;

export const TestAlertRequestSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  message: z.string().trim().min(1).max(1000).optional(),
  symbol: z.string().trim().min(1).max(32).nullable().optional(),
  tf: TimeframeSchema.nullable().optional(),
  severity: AlertSeveritySchema.default('INFO'),
});
export type TestAlertRequest = z.infer<typeof TestAlertRequestSchema>;

export const TestAlertResponseSchema = z.object({
  dispatched: z.boolean(),
  alert: AlertEventSchema.nullable(),
  telegramDelivery: AlertDeliveryRecordSchema.nullable(),
  skipReason: z.string().nullable(),
});
export type TestAlertResponse = z.infer<typeof TestAlertResponseSchema>;

export const WsAlertsDeltaSchema = z.object({
  alert: AlertEventSchema,
});
export type WsAlertsDelta = z.infer<typeof WsAlertsDeltaSchema>;

// ============================================================================
// Phase 7 Read-Only stdio MCP Tool Input Schemas (`MCP_CONNECTION.md §5–6`)
// ============================================================================

export const McpEmptyInputSchema = z.object({}).strict();

export const McpAnalysisLatestInputSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
    tf: TimeframeSchema.default('15m'),
  })
  .strict();

export const McpListSignalsInputSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32).optional(),
    tf: TimeframeSchema.optional(),
    grade: SetupGradeSchema.optional(),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().trim().min(1).optional(),
  })
  .strict();

export const McpSignalEvidenceInputSchema = z
  .object({
    signalId: UlidSchema,
  })
  .strict();

export const McpListStrategiesInputSchema = z
  .object({
    includeArchived: z.boolean().default(false),
    limit: z.number().int().min(1).max(50).default(20),
  })
  .strict();

export const McpBacktestReportInputSchema = z
  .object({
    backtestRunId: UlidSchema.optional(),
    limit: z.number().int().min(1).max(10).default(5),
  })
  .strict();

export const McpPaperLedgerInputSchema = z
  .object({
    includeClosedPositions: z.boolean().default(false),
    ordersLimit: z.number().int().min(1).max(50).default(20),
  })
  .strict();

export const McpJournalQueryInputSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32).optional(),
    environment: JournalEnvironmentSchema.optional(),
    grade: SetupGradeSchema.optional(),
    tag: JournalTagSchema.optional(),
    strategyVersionId: UlidSchema.optional(),
    outcome: JournalOutcomeSchema.optional(),
    fromUtcMs: UtcMsSchema.optional(),
    toUtcMs: UtcMsSchema.optional(),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().trim().min(1).optional(),
  })
  .strict();

export const McpListAlertsInputSchema = z
  .object({
    eventType: AlertEventTypeSchema.optional(),
    severity: AlertSeveritySchema.optional(),
    acknowledged: z.boolean().optional(),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().trim().min(1).optional(),
  })
  .strict();
