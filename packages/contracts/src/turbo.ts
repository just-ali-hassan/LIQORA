import { z } from 'zod';
import { ClientOrderIdSchema, TimeframeSchema, UtcMsSchema } from './common.js';
import { SetupGradeSchema } from './analysis.js';
import {
  ExecutionTargetSchema,
  RiskEvaluationVerdictSchema,
  RiskVetoCodeSchema,
} from './risk-execution.js';

/**
 * 64-character lowercase SHA-256 hex digest.
 */
export const Sha256HexSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'Expected 64-character lowercase SHA-256 hex digest');
export type Sha256Hex = z.infer<typeof Sha256HexSchema>;

/**
 * Minimum soak-gate requirements (`PROJECT_IMPLEMENTATION.md §7.2`).
 */
export const MIN_TURBO_SOAK_DAYS = 14;
export const MIN_TURBO_SOAK_APPROVAL_TRADES = 20;

/**
 * Eligible setup grades for automated Turbo dispatch (`SKIP` is never eligible).
 */
export const TurboMinGradeSchema = z.enum(['A+', 'A', 'B']);
export type TurboMinGrade = z.infer<typeof TurboMinGradeSchema>;

/**
 * Turbo Arming State Machine states (`DISARMED -> ARMED -> AUTO_DISARMED`).
 */
export const TurboArmingStatusSchema = z.enum(['DISARMED', 'ARMED', 'AUTO_DISARMED']);
export type TurboArmingStatus = z.infer<typeof TurboArmingStatusSchema>;

/**
 * Deterministic Turbo disarm reason codes.
 */
export const TurboDisarmReasonSchema = z.enum([
  'MANUAL_DISARM',
  'E_STOP_ACTIVE',
  'LIVE_LOCKED',
  'STRATEGY_HASH_DRIFT',
  'FEED_DEGRADED',
  'UNKNOWN_ORDER_LOCK',
  'DAILY_ORDER_CAP',
  'DAILY_LOSS_CAP',
  'CONSECUTIVE_LOSS_BREAKER',
  'SOAK_GATE_UNMET',
  'TTL_EXPIRED',
]);
export type TurboDisarmReason = z.infer<typeof TurboDisarmReasonSchema>;

/**
 * Non-disarming + auto-disarming Turbo evaluation block reason codes.
 */
export const TurboBlockReasonSchema = z.enum([
  'E_STOP_ACTIVE',
  'LIVE_LOCKED',
  'STRATEGY_HASH_DRIFT',
  'FEED_DEGRADED',
  'UNKNOWN_ORDER_LOCK',
  'DAILY_ORDER_CAP',
  'DAILY_LOSS_CAP',
  'CONSECUTIVE_LOSS_BREAKER',
  'SOAK_GATE_UNMET',
  'TTL_EXPIRED',
  'TURBO_NOT_ARMED',
  'SYMBOL_NOT_ALLOWED',
  'TIMEFRAME_NOT_ALLOWED',
  'GRADE_BELOW_MIN',
  'SYMBOL_COOLDOWN_ACTIVE',
  'RISK_ENGINE_VETO',
  'INVALID_INPUT',
]);
export type TurboBlockReason = z.infer<typeof TurboBlockReasonSchema>;

/**
 * Explicit Phase 8 -> Phase 9 Soak-Gate & owner attestation snapshot (`PROJECT_IMPLEMENTATION.md §7.2`).
 */
export const TurboSoakGateAttestationSchema = z
  .object({
    soakDaysCompleted: z.number().finite().nonnegative(),
    completedApprovalTrades: z.number().int().nonnegative(),
    unrecoveredUnknownOrders: z.number().int().nonnegative(),
    riskLimitBypasses: z.number().int().nonnegative(),
    auditChainFailures: z.number().int().nonnegative(),
    eStopInterruptionPassed: z.boolean(),
    tiltAuditVerified: z.boolean(),
    ownerAttestedAtUtc: UtcMsSchema.nullable().default(null),
  })
  .strict();
export type TurboSoakGateAttestation = z.infer<typeof TurboSoakGateAttestationSchema>;

/**
 * Arming attestation recorded on the Turbo Policy configuration.
 */
export const TurboArmingAttestationSchema = z
  .object({
    confirmationPhrase: z.enum(['TURBO']).nullable().default(null),
    attestedByOwner: z.boolean().default(false),
    attestedAtUtc: UtcMsSchema.nullable().default(null),
  })
  .strict();
export type TurboArmingAttestation = z.infer<typeof TurboArmingAttestationSchema>;

/**
 * Bounded Turbo Policy configuration (`API.md §5.5`, `FEATURE_DEVELOPMENT.md §8`,
 * `AUTHENTICATION_AND_SECURITY.md §1`).
 */
export const TurboPolicyConfigSchema = z
  .object({
    allowedSymbols: z.array(z.string().trim().min(1).max(32)).min(1).max(20),
    allowedTimeframes: z.array(TimeframeSchema).min(1).max(4),
    minGrade: TurboMinGradeSchema.default('A'),
    pinnedStrategyId: z.string().trim().min(1).max(128),
    pinnedStrategyVersion: z.number().int().min(1),
    pinnedStrategyHash: Sha256HexSchema,
    maxOrdersPerDay: z.number().int().min(1).max(20).default(3),
    maxConsecutiveLosses: z.number().int().min(1).max(10).default(2),
    cooldownMinutes: z.number().int().min(0).max(1440).default(30),
    maxRiskPerTradePct: z.number().finite().positive().max(5).default(0.5),
    maxDailyLossPct: z.number().finite().positive().max(20).default(2.0),
    executionTarget: ExecutionTargetSchema.default('testnet'),
    armTtlMs: z.number().int().min(60_000).max(604_800_000).default(14_400_000),
    soakGate: TurboSoakGateAttestationSchema,
    armingAttestation: TurboArmingAttestationSchema.default({
      confirmationPhrase: null,
      attestedByOwner: false,
      attestedAtUtc: null,
    }),
  })
  .strict();
export type TurboPolicyConfig = z.infer<typeof TurboPolicyConfigSchema>;

/**
 * Persisted / runtime Turbo Arming state machine snapshot.
 */
export const TurboArmingStateSchema = z
  .object({
    status: TurboArmingStatusSchema,
    armedAtUtc: UtcMsSchema.nullable(),
    expiresAtUtc: UtcMsSchema.nullable(),
    disarmedAtUtc: UtcMsSchema.nullable(),
    disarmReason: TurboDisarmReasonSchema.nullable(),
    pinnedPolicyHash: Sha256HexSchema.nullable(),
    dailyWindowDateUtc: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    ordersDispatchedToday: z.number().int().nonnegative(),
    lastOrderAtUtcBySymbol: z.record(z.string(), UtcMsSchema),
    lastDispatchedClientOrderId: ClientOrderIdSchema.nullable(),
    sequence: z.number().int().nonnegative(),
  })
  .strict();
export type TurboArmingState = z.infer<typeof TurboArmingStateSchema>;

/**
 * Command to arm Turbo mode (`DISARMED | AUTO_DISARMED -> ARMED`).
 * Requires exact `confirmationPhrase: 'TURBO'`.
 */
export const ArmTurboPolicyCommandSchema = z
  .object({
    action: z.literal('ARM'),
    confirmationPhrase: z.literal('TURBO'),
    policy: TurboPolicyConfigSchema,
    nowUtcMs: UtcMsSchema,
  })
  .strict();
export type ArmTurboPolicyCommand = z.infer<typeof ArmTurboPolicyCommandSchema>;

/**
 * Command to manually disarm Turbo mode (`ARMED | AUTO_DISARMED -> DISARMED`).
 */
export const DisarmTurboPolicyCommandSchema = z
  .object({
    action: z.literal('DISARM'),
    reason: z.string().trim().min(1).max(500).default('Owner manual disarm'),
    nowUtcMs: UtcMsSchema,
  })
  .strict();
export type DisarmTurboPolicyCommand = z.infer<typeof DisarmTurboPolicyCommandSchema>;

/**
 * Active strategy snapshot at evaluation/arming time (used to detect strategy hash drift).
 */
export const TurboActiveStrategySnapshotSchema = z
  .object({
    strategyId: z.string().trim().min(1).max(128),
    strategyVersion: z.number().int().min(1),
    strategyHash: Sha256HexSchema,
    isEnabled: z.boolean(),
  })
  .strict();
export type TurboActiveStrategySnapshot = z.infer<typeof TurboActiveStrategySnapshotSchema>;

/**
 * Signal context submitted for Turbo evaluation.
 */
export const TurboSignalContextSchema = z
  .object({
    signalId: z.string().trim().min(1).max(128),
    strategyId: z.string().trim().min(1).max(128),
    strategyVersion: z.number().int().min(1),
    strategyHash: Sha256HexSchema,
    symbol: z.string().trim().min(1).max(32),
    timeframe: TimeframeSchema,
    grade: SetupGradeSchema,
    confirmedAtUtc: UtcMsSchema,
  })
  .strict();
export type TurboSignalContext = z.infer<typeof TurboSignalContextSchema>;

/**
 * Market provenance snapshot for feed integrity / mock-feed mismatch enforcement.
 */
export const TurboMarketProvenanceSchema = z
  .object({
    source: z.string().trim().min(1),
    isMock: z.boolean(),
    allowMockForTestnet: z.boolean().default(false),
  })
  .strict();
export type TurboMarketProvenance = z.infer<typeof TurboMarketProvenanceSchema>;

export const TurboPolicyCheckSchema = z
  .object({
    rule: z.string().min(1),
    passed: z.boolean(),
    reasonCode: TurboBlockReasonSchema.nullable(),
    autoDisarm: z.boolean(),
    actual: z.string(),
    limit: z.string(),
  })
  .strict();
export type TurboPolicyCheck = z.infer<typeof TurboPolicyCheckSchema>;

export const TurboVerdictKindSchema = z.enum(['ALLOW_AUTO_DISPATCH', 'BLOCK']);
export type TurboVerdictKind = z.infer<typeof TurboVerdictKindSchema>;

/**
 * Deterministic Turbo Policy evaluation verdict.
 */
export const TurboEvaluationVerdictSchema = z
  .object({
    verdict: TurboVerdictKindSchema,
    autoDisarm: z.boolean(),
    disarmReason: TurboDisarmReasonSchema.nullable(),
    blockReasons: z.array(TurboBlockReasonSchema),
    riskVetoes: z.array(RiskVetoCodeSchema),
    policyHash: Sha256HexSchema,
    clientOrderId: ClientOrderIdSchema.nullable(),
    checks: z.array(TurboPolicyCheckSchema),
    riskVerdict: RiskEvaluationVerdictSchema.nullable(),
    nextArmingState: TurboArmingStateSchema,
    evaluatedAtUtc: UtcMsSchema,
  })
  .strict();
export type TurboEvaluationVerdict = z.infer<typeof TurboEvaluationVerdictSchema>;
