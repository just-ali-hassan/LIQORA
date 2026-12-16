import { z } from 'zod';
import { UlidSchema, UtcMsSchema } from './common.js';

/**
 * Discriminated event types flowing through the internal Event Bus & audit log
 * (`ARCHITECTURE.md §5`, `DATABASE.md §6.7`, `AUTHENTICATION_AND_SECURITY.md §3.3`).
 */
export const AuditEventTypeSchema = z.enum([
  'CandleUpdated',
  'CandleClosed',
  'FeedHealthChanged',
  'OverlaysComputed',
  'SetupDetected',
  'SetupGraded',
  'AiExplanationReady',
  'AiDegraded',
  'OrderIntentCreated',
  'RiskEvaluated',
  'OrderAwaitingApproval',
  'OrderUserApproved',
  'OrderUserRejected',
  'OrderApprovalExpired',
  'OrderApprovalCancelled',
  'OrderRequested',
  'OrderAcknowledged',
  'OrderFilled',
  'OrderCancelled',
  'OrderRejectedByBroker',
  'OrderStateUnknown',
  'PositionClosed',
  'TiltLockEngaged',
  'TiltOverrideUsed',
  'EmergencyStopEngaged',
  'EmergencyStopReleased',
  'ModeChanged',
  'LiveGateChanged',
  'WatchdogStatusChanged',
  'AlertDispatched',
  'SettingsUpdated',
  'StrategyCreated',
  'StrategyVersionCreated',
  'StrategyUpdated',
  'StrategyActivated',
  'StrategyDeactivated',
  'StrategyArchived',
  'StrategyTranslated',
  'BacktestRunCompleted',
  'ReplaySessionCreated',
  'ReplaySessionStepped',
  'PaperAccountReset',
  'PaperOrderCancelled',
  'JournalEntryCreated',
  'JournalEntryUpdated',
  'JournalEntryDeleted',
  'JournalAttachmentUploaded',
  'JournalAttachmentDeleted',
  'JournalAiReviewReady',
  'JournalAiReviewDegraded',
  'AlertRuleCreated',
  'AlertRuleUpdated',
  'AlertRuleDeleted',
  'AlertDeliveryFailed',
  'SessionCreated',
  'AllSessionsRevoked',
  'AuthLockoutTriggered',
  'TurboPolicyUpdated',
  'TurboArmRequested',
  'TurboArmed',
  'TurboArmRejected',
  'TurboDisarmed',
  'TurboAutoDisarmed',
  'TurboEvaluationBlocked',
  'TurboDispatchAttempted',
  'BackupCreated',
  'SystemError',
]);
export type AuditEventType = z.infer<typeof AuditEventTypeSchema>;

/**
 * Typed internal Event Bus envelope (`ARCHITECTURE.md §5`).
 */
export const LiqoraEventEnvelopeSchema = z.object({
  eventId: UlidSchema,
  type: AuditEventTypeSchema,
  seq: z.number().int().positive(),
  occurredAtUtc: UtcMsSchema,
  source: z.string().min(1),
  correlationId: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
});
export type LiqoraEventEnvelope = z.infer<typeof LiqoraEventEnvelopeSchema>;

/**
 * Persisted row from `audit_events` (`DATABASE.md §6.7`).
 */
export const AuditEventRecordSchema = z.object({
  seq: z.number().int().positive(),
  eventId: UlidSchema,
  eventType: AuditEventTypeSchema,
  occurredUtcMs: UtcMsSchema,
  source: z.string().min(1),
  correlationId: z.string().nullable(),
  payloadJson: z.string(),
  prevHash: z.string().min(1),
  eventHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type AuditEventRecord = z.infer<typeof AuditEventRecordSchema>;

/**
 * Result of full SHA-256 hash-chain verification (`API.md §5.10`, `MCP_CONNECTION.md §6`).
 */
export const AuditVerifyResultSchema = z.object({
  valid: z.boolean(),
  checkedRows: z.number().int().nonnegative(),
  lastSeq: z.number().int().nonnegative(),
  brokenAtSeq: z.number().int().positive().nullable(),
  brokenAtEventId: z.string().nullable().optional(),
  reason: z.string().nullable(),
});
export type AuditVerifyResult = z.infer<typeof AuditVerifyResultSchema>;

/**
 * Query parameters for read-only audit log pagination (`GET /api/v1/audit`).
 */
export const AuditListQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  eventType: AuditEventTypeSchema.optional(),
  correlationId: z.string().trim().min(1).optional(),
});
export type AuditListQuery = z.infer<typeof AuditListQuerySchema>;
