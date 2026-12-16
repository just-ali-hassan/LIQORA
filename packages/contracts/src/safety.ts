import { z } from 'zod';
import { DecimalStringSchema, UtcMsSchema } from './common.js';
import { BackupSummarySchema, SqliteWalStatusSchema } from './ops-auth.js';
import { DataProvenanceSchema } from './provenance.js';

/**
 * Operating mode state machine (`ARCHITECTURE.md §11.1`).
 */
export const OperatingModeSchema = z.enum(['SIGNAL', 'APPROVAL', 'TURBO']);
export type OperatingMode = z.infer<typeof OperatingModeSchema>;

/**
 * Physically isolated risk scopes (`DATABASE.md §6.7`).
 */
export const RiskScopeSchema = z.enum(['PAPER', 'LIVE']);
export type RiskScope = z.infer<typeof RiskScopeSchema>;

/**
 * System health watchdog aggregate states (`ARCHITECTURE.md §12`).
 */
export const WatchdogStatusSchema = z.enum(['OK', 'DEGRADED', 'CRITICAL']);
export type WatchdogStatus = z.infer<typeof WatchdogStatusSchema>;

/**
 * AI provider chain availability states (`ARCHITECTURE.md §9`).
 */
export const AiStatusSchema = z.enum(['GEMINI_READY', 'OLLAMA_FALLBACK', 'DETERMINISTIC_ONLY']);
export type AiStatus = z.infer<typeof AiStatusSchema>;

/**
 * Per-provider circuit breaker states (`INTEGRATIONS.md §7.3`, `ARCHITECTURE.md §9`).
 */
export const AiCircuitStateSchema = z.enum(['CLOSED', 'OPEN', 'HALF_OPEN']);
export type AiCircuitState = z.infer<typeof AiCircuitStateSchema>;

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

/**
 * Persisted safety & risk window state (`risk_state` table, `DATABASE.md §6.7`).
 */
export const RiskStateSchema = z.object({
  scope: RiskScopeSchema,
  emergencyStopEngaged: z.boolean(),
  emergencyStopReason: z.string().nullable(),
  emergencyStopAtUtcMs: UtcMsSchema.nullable(),
  closeOpenPositionsOnStop: z.boolean(),
  dailyRealizedPnl: DecimalStringSchema,
  dailyLossPct: z.number(),
  dailyTradeCount: z.number().int().nonnegative(),
  dailyWindowDateUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weeklyRealizedPnl: DecimalStringSchema,
  weeklyLossPct: z.number(),
  weeklyWindowStartUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  consecutiveLosses: z.number().int().nonnegative(),
  tiltLocked: z.boolean(),
  tiltLockReason: z.string().nullable(),
  tiltCooldownUntilUtcMs: UtcMsSchema.nullable(),
  updatedUtcMs: UtcMsSchema,
});
export type RiskState = z.infer<typeof RiskStateSchema>;

/**
 * Authoritative bootstrap safety payload (`GET /api/v1/system/status`, `API.md §6.1`).
 */
export const SystemStatusSchema = z.object({
  mode: OperatingModeSchema,
  liveTradingEnabled: z.boolean(),
  autoTradingGate: z.boolean(),
  emergencyStop: z.object({
    engaged: z.boolean(),
    closeOpenPositionsOnStop: z.boolean(),
  }),
  watchdog: z.object({
    status: WatchdogStatusSchema,
    storageIntegrity: z.enum(['OK', 'CRITICAL']),
    aiStatus: AiStatusSchema,
  }),
  feeds: z.record(z.string(), DataProvenanceSchema),
  lanModeEnabled: z.boolean(),
});
export type SystemStatus = z.infer<typeof SystemStatusSchema>;

export const CandleCacheDiagnosticsSchema = z.object({
  totalVerifiedCandles: z.number().int().nonnegative(),
  lastIngestedUtcMs: UtcMsSchema.nullable(),
  bySymbol: z.record(z.string(), z.number().int().nonnegative()),
});
export type CandleCacheDiagnostics = z.infer<typeof CandleCacheDiagnosticsSchema>;

export const BinanceThrottlerDiagnosticsSchema = z.object({
  enabled: z.boolean(),
  connected: z.boolean(),
  usedWeight1m: z.number().int().nonnegative(),
  weightLimit1m: z.number().int().positive(),
  utilizationPct: z.number().min(0).max(100),
  headroomPct: z.number().min(0).max(100),
  backgroundPaused: z.boolean(),
  retryAfterUntilUtcMs: UtcMsSchema.nullable(),
  queuedBackgroundCount: z.number().int().nonnegative(),
  lastBackfillUtcMs: UtcMsSchema.nullable(),
});
export type BinanceThrottlerDiagnostics = z.infer<typeof BinanceThrottlerDiagnosticsSchema>;

/**
 * Detailed health diagnostics (`GET /api/v1/system/health`).
 */
export const SystemHealthSchema = z.object({
  status: WatchdogStatusSchema,
  sqliteQuickCheck: z.string(),
  auditChainValid: z.boolean(),
  auditCheckedRows: z.number().int().nonnegative(),
  auditLastSeq: z.number().int().nonnegative(),
  ringBufferKeys: z.number().int().nonnegative(),
  uptimeSec: z.number().nonnegative(),
  candleCache: CandleCacheDiagnosticsSchema.optional(),
  binanceThrottler: BinanceThrottlerDiagnosticsSchema.optional(),
  ai: AiServiceStatusSchema.optional(),
  schemaVersion: z.number().int().nonnegative().optional(),
  walStatus: SqliteWalStatusSchema.optional(),
  backupSummary: BackupSummarySchema.optional(),
});
export type SystemHealth = z.infer<typeof SystemHealthSchema>;

/**
 * Server-enforced asymmetric disarm confirmation (`POST /api/v1/safety/emergency-stop/disarm`).
 */
export const DisarmEmergencyStopRequestSchema = z.object({
  confirmationPhrase: z.literal('DISARM'),
  reason: z.string().trim().min(3).max(500),
});
export type DisarmEmergencyStopRequest = z.infer<typeof DisarmEmergencyStopRequestSchema>;

/**
 * Operating mode change request (`POST /api/v1/safety/mode`).
 */
export const ModeChangeRequestSchema = z.object({
  targetMode: OperatingModeSchema,
  confirmationPhrase: z.enum(['ENABLE', 'TURBO']).optional(),
});
export type ModeChangeRequest = z.infer<typeof ModeChangeRequestSchema>;

/**
 * Tilt override request (`POST /api/v1/safety/tilt/override`).
 */
export const TiltOverrideRequestSchema = z.object({
  scope: RiskScopeSchema,
  confirmationPhrase: z.literal('OVERRIDE_TILT'),
  reason: z.string().trim().min(10).max(500),
});
export type TiltOverrideRequest = z.infer<typeof TiltOverrideRequestSchema>;

/**
 * Optional payload for 1-click Emergency Stop engagement (`POST /api/v1/safety/emergency-stop`).
 */
export const EngageEmergencyStopRequestSchema = z.object({
  scope: z.enum(['PAPER', 'LIVE', 'ALL']).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  closeOpenPositionsOnStop: z.boolean().optional(),
});
export type EngageEmergencyStopRequest = z.infer<typeof EngageEmergencyStopRequestSchema>;

/**
 * Safety state response (`GET /api/v1/safety/state`).
 */
export const SafetyStateResponseSchema = z.object({
  mode: OperatingModeSchema,
  liveTradingEnabled: z.boolean(),
  autoTradingGate: z.boolean(),
  paper: RiskStateSchema,
  live: RiskStateSchema,
});
export type SafetyStateResponse = z.infer<typeof SafetyStateResponseSchema>;
