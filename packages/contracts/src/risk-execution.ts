import { z } from 'zod';
import { ClientOrderIdSchema, DecimalStringSchema, UlidSchema, UtcMsSchema } from './common.js';
import { FeedStateSchema } from './provenance.js';
import type { OperatingMode } from './safety.js';

/**
 * Deterministic Risk Engine hard-veto reason codes (Phase 8 Slice 8A).
 */
export const RiskVetoCodeSchema = z.enum([
  'E_STOP_ACTIVE',
  'LIVE_LOCKED',
  'DAILY_LOSS_CAP',
  'MAX_DRAWDOWN',
  'MAX_OPEN_POSITIONS',
  'MAX_SYMBOL_EXPOSURE',
  'MAX_RISK_PER_TRADE',
  'MIN_RR_VIOLATION',
  'TILT_LOCKOUT',
  'STALE_MARKET_DATA',
  'INVALID_SL_TP',
  'DUPLICATE_IDEMPOTENCY_KEY',
]);
export type RiskVetoCode = z.infer<typeof RiskVetoCodeSchema>;

export const ExecutionTargetSchema = z.enum(['testnet', 'live']);
export type ExecutionTarget = z.infer<typeof ExecutionTargetSchema>;

export const ExecutionOrderSideSchema = z.enum(['BUY', 'SELL']);
export type ExecutionOrderSide = z.infer<typeof ExecutionOrderSideSchema>;

export const ExecutionOrderTypeSchema = z.enum(['MARKET', 'LIMIT', 'STOP']);
export type ExecutionOrderType = z.infer<typeof ExecutionOrderTypeSchema>;

/**
 * Pure deterministic Risk Engine configuration (`PRD §6`, `ARCHITECTURE.md §10`, `API.md §5.5`).
 */
export const RiskEngineConfigSchema = z
  .object({
    maxRiskPerTradePct: z.number().finite().positive().max(5).default(1.0),
    maxConcurrentOpenRiskPct: z.number().finite().positive().max(15).default(2.5),
    maxSymbolExposurePct: z.number().finite().positive().max(100).default(100.0),
    maxDailyLossPct: z.number().finite().positive().max(20).default(3.0),
    maxWeeklyLossPct: z.number().finite().positive().max(40).default(6.0),
    maxDrawdownPct: z.number().finite().positive().max(50).default(10.0),
    maxConcurrentOpenPositions: z.number().int().min(1).max(20).default(3),
    minRiskRewardRatio: z.number().finite().min(1).max(20).default(2.0),
    maxDailyTrades: z.number().int().min(1).max(100).default(5),
    tiltConsecutiveLosses: z.number().int().min(1).max(20).default(3),
    maxFeedStalenessMs: z.number().int().min(1000).max(300_000).default(15_000),
    maxClockDriftMs: z.number().int().min(100).max(60_000).default(1_500),
    approvalTtlMs: z.number().int().min(1000).max(300_000).default(30_000),
    tokenTtlMs: z.number().int().min(1000).max(30_000).default(30_000),
    spreadBps: z.number().finite().min(0).max(1000).default(2),
    commissionBps: z.number().finite().min(0).max(1000).default(4),
    slippageBps: z.number().finite().min(0).max(1000).default(1),
    liveTradingEnabled: z.boolean().default(false),
    autoTradingGate: z.boolean().default(false),
    testnetTradingEnabled: z.boolean().default(true),
    unknownOrderLockActive: z.boolean().default(false),
    requireWhitelistedSymbol: z.boolean().default(false),
    allowedSymbols: z.array(z.string().trim().min(1).max(32)).default([]),
  })
  .strict();
export type RiskEngineConfig = z.infer<typeof RiskEngineConfigSchema>;

export const DEFAULT_RISK_ENGINE_CONFIG: RiskEngineConfig = RiskEngineConfigSchema.parse({});

export const RiskRuleCheckSchema = z.object({
  rule: z.string().min(1),
  passed: z.boolean(),
  vetoCode: RiskVetoCodeSchema.nullable(),
  actual: z.string(),
  limit: z.string(),
});
export type RiskRuleCheck = z.infer<typeof RiskRuleCheckSchema>;

export const RiskOrderIntentSchema = z
  .object({
    idempotencyKey: ClientOrderIdSchema.optional(),
    signalId: z.string().trim().min(1).nullable().default(null),
    strategyId: z.string().trim().min(1),
    symbol: z.string().trim().min(1).max(32),
    side: ExecutionOrderSideSchema,
    orderType: ExecutionOrderTypeSchema,
    entryPrice: DecimalStringSchema,
    stopLoss: DecimalStringSchema,
    takeProfit: DecimalStringSchema,
    requestedQty: DecimalStringSchema.optional(),
    requestedRiskPct: z.number().finite().positive().max(100).optional(),
    executionTarget: ExecutionTargetSchema,
    priceScale: z.number().int().min(0).max(12).default(2),
    qtyScale: z.number().int().min(0).max(12).default(4),
    moneyScale: z.number().int().min(0).max(8).default(2),
  })
  .strict();
export type RiskOrderIntent = z.infer<typeof RiskOrderIntentSchema>;

export const RiskAccountSnapshotSchema = z
  .object({
    equity: DecimalStringSchema,
    balance: DecimalStringSchema,
    freeMargin: DecimalStringSchema,
    peakEquity: DecimalStringSchema,
    openPositionsCount: z.number().int().nonnegative(),
    openRiskAmount: DecimalStringSchema,
    openRiskPct: z.number().finite().nonnegative(),
    symbolNotionalExposureBySymbol: z.record(z.string(), DecimalStringSchema).default({}),
    dailyLossPct: z.number().finite().nonnegative(),
    weeklyLossPct: z.number().finite().nonnegative().default(0),
    dailyTradeCount: z.number().int().nonnegative(),
    consecutiveLosses: z.number().int().nonnegative(),
    tiltLocked: z.boolean(),
    tiltCooldownUntilUtcMs: UtcMsSchema.nullable().default(null),
  })
  .strict();
export type RiskAccountSnapshot = z.infer<typeof RiskAccountSnapshotSchema>;

export const RiskMarketSnapshotSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
    feedState: FeedStateSchema,
    lastFeedUpdateUtcMs: UtcMsSchema,
    markPrice: DecimalStringSchema,
    clockDriftMs: z.number().finite().nonnegative().default(0),
  })
  .strict();
export type RiskMarketSnapshot = z.infer<typeof RiskMarketSnapshotSchema>;

export const ApprovalRiskSnapshotSchema = z
  .object({
    equity: DecimalStringSchema,
    openRiskPercent: z.number().finite().nonnegative(),
    dailyLossPercent: z.number().finite().nonnegative(),
    drawdownPercent: z.number().finite().nonnegative(),
    openPositionsCount: z.number().int().nonnegative(),
    symbolExposurePercent: z.number().finite().nonnegative(),
    worstCaseLossAmount: DecimalStringSchema,
    notionalExposure: DecimalStringSchema,
    rrRatio: z.number().finite().nonnegative(),
    feedState: FeedStateSchema,
    evaluatedAtUtc: UtcMsSchema,
  })
  .strict();
export type ApprovalRiskSnapshot = z.infer<typeof ApprovalRiskSnapshotSchema>;

export const RiskVerdictKindSchema = z.enum(['ALLOWED', 'VETOED']);
export type RiskVerdictKind = z.infer<typeof RiskVerdictKindSchema>;

export const RiskEvaluationVerdictSchema = z
  .object({
    verdict: RiskVerdictKindSchema,
    vetoReasons: z.array(RiskVetoCodeSchema),
    recommendedQty: DecimalStringSchema,
    notionalExposure: DecimalStringSchema,
    worstCaseLossAmount: DecimalStringSchema,
    riskAmount: DecimalStringSchema,
    riskPercent: z.number().finite().nonnegative(),
    projectedOpenRiskPercent: z.number().finite().nonnegative(),
    projectedSymbolExposurePercent: z.number().finite().nonnegative(),
    rrRatio: z.number().finite().nonnegative(),
    checks: z.array(RiskRuleCheckSchema),
    evaluatedAtUtc: UtcMsSchema,
    riskSnapshot: ApprovalRiskSnapshotSchema,
  })
  .strict();
export type RiskEvaluationVerdict = z.infer<typeof RiskEvaluationVerdictSchema>;

/**
 * Human-in-the-loop Approval Ticket lifecycle (`PENDING -> APPROVED -> DISPATCHED -> FILLED / PARTIAL / REJECTED / EXPIRED / CANCELLED`).
 */
export const ApprovalTicketStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'DISPATCHED',
  'FILLED',
  'PARTIAL',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
]);
export type ApprovalTicketStatus = z.infer<typeof ApprovalTicketStatusSchema>;

export const ApprovalTicketSchema = z
  .object({
    id: UlidSchema,
    idempotencyKey: ClientOrderIdSchema,
    signalId: z.string().min(1).nullable(),
    strategyId: z.string().min(1),
    symbol: z.string().trim().min(1).max(32),
    side: ExecutionOrderSideSchema,
    orderType: ExecutionOrderTypeSchema,
    entryPrice: DecimalStringSchema,
    stopLoss: DecimalStringSchema,
    takeProfit: DecimalStringSchema,
    quantity: DecimalStringSchema,
    riskAmount: DecimalStringSchema,
    riskPercent: z.number().finite().nonnegative(),
    executionTarget: ExecutionTargetSchema,
    status: ApprovalTicketStatusSchema,
    createdAtUtc: UtcMsSchema,
    expiresAtUtc: UtcMsSchema,
    approvedAtUtc: UtcMsSchema.nullable(),
    dispatchedAtUtc: UtcMsSchema.nullable().default(null),
    terminalAtUtc: UtcMsSchema.nullable().default(null),
    decisionReason: z.string().nullable().default(null),
    filledQuantity: DecimalStringSchema.default('0'),
    brokerOrderId: z.string().min(1).nullable().default(null),
    riskSnapshot: ApprovalRiskSnapshotSchema,
    approvalHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type ApprovalTicket = z.infer<typeof ApprovalTicketSchema>;

/**
 * Explicit Emergency Stop (E-Stop) state & kill-switch transition contracts (`ARCHITECTURE.md §11.2`, `API.md §5.5`).
 */
export const EmergencyStopStatusSchema = z.enum(['DISARMED', 'ENGAGED']);
export type EmergencyStopStatus = z.infer<typeof EmergencyStopStatusSchema>;

export const EmergencyStopSourceSchema = z.enum([
  'OWNER_UI',
  'WATCHDOG_CRITICAL',
  'API_KILL_SWITCH',
  'SYSTEM_BOOT',
]);
export type EmergencyStopSource = z.infer<typeof EmergencyStopSourceSchema>;

export const EmergencyStopStateSchema = z
  .object({
    status: EmergencyStopStatusSchema,
    engaged: z.boolean(),
    reason: z.string().nullable(),
    source: EmergencyStopSourceSchema.nullable(),
    engagedAtUtc: UtcMsSchema.nullable(),
    disarmedAtUtc: UtcMsSchema.nullable(),
    closeOpenPositionsOnStop: z.boolean(),
    sequence: z.number().int().nonnegative(),
  })
  .strict();
export type EmergencyStopState = z.infer<typeof EmergencyStopStateSchema>;

export const EngageEmergencyStopCommandSchema = z
  .object({
    action: z.literal('ENGAGE'),
    reason: z.string().trim().min(1).max(500),
    source: EmergencyStopSourceSchema,
    occurredAtUtc: UtcMsSchema,
    closeOpenPositionsOnStop: z.boolean().optional(),
  })
  .strict();
export type EngageEmergencyStopCommand = z.infer<typeof EngageEmergencyStopCommandSchema>;

export const DisarmEmergencyStopCommandSchema = z
  .object({
    action: z.literal('DISARM'),
    confirmationPhrase: z.literal('DISARM'),
    reason: z.string().trim().min(3).max(500),
    source: EmergencyStopSourceSchema,
    occurredAtUtc: UtcMsSchema,
  })
  .strict();
export type DisarmEmergencyStopCommand = z.infer<typeof DisarmEmergencyStopCommandSchema>;

export const EmergencyStopTransitionEventSchema = z
  .object({
    action: z.enum(['ENGAGE', 'DISARM']),
    fromStatus: EmergencyStopStatusSchema,
    toStatus: EmergencyStopStatusSchema,
    reason: z.string().min(1),
    source: EmergencyStopSourceSchema,
    occurredAtUtc: UtcMsSchema,
    closeOpenPositionsOnStop: z.boolean(),
    sequence: z.number().int().positive(),
  })
  .strict();
export type EmergencyStopTransitionEvent = z.infer<typeof EmergencyStopTransitionEventSchema>;

/**
 * 30s HMAC-SHA256 Approval Token claims schema (`ARCHITECTURE.md §10`).
 */
export const ApprovalTokenClaimsSchema = z
  .object({
    tokenId: z.string().min(1),
    clientOrderId: ClientOrderIdSchema,
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    mode: z.enum(['APPROVAL', 'TURBO']) as z.ZodType<Exclude<OperatingMode, 'SIGNAL'>>,
    issuedAtUtc: UtcMsSchema,
    expiresAtUtc: UtcMsSchema,
  })
  .strict();
export type ApprovalTokenClaimsRecord = z.infer<typeof ApprovalTokenClaimsSchema>;
