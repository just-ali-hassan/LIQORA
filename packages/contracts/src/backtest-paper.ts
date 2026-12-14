import { z } from 'zod';
import {
  AnalysisOverlaySchema,
  HtfBiasSummarySchema,
  MtfConfluenceSchema,
  SetupDirectionSchema,
  SetupGradeSchema,
  TrendBiasSchema,
} from './analysis.js';
import {
  ClientOrderIdSchema,
  DecimalStringSchema,
  TimeframeSchema,
  UlidSchema,
  UtcMsSchema,
} from './common.js';
import { CandleSchema } from './market.js';
import { DataProvenanceSchema } from './provenance.js';
import { RiskScopeSchema } from './safety.js';
import { AstSetupEvaluationSchema } from './strategy-dsl.js';

export const BACKTEST_ENGINE_VERSION = '1.0.0' as const;

/**
 * Isolated simulation mode stamp (`PAPER_SIMULATED` only; never live execution).
 */
export const PaperTradingModeSchema = z.literal('PAPER_SIMULATED');
export type PaperTradingMode = z.infer<typeof PaperTradingModeSchema>;

export const PaperOrderSideSchema = z.enum(['BUY', 'SELL']);
export type PaperOrderSide = z.infer<typeof PaperOrderSideSchema>;

export const PaperOrderTypeSchema = z.enum(['MARKET', 'LIMIT', 'STOP']);
export type PaperOrderType = z.infer<typeof PaperOrderTypeSchema>;

export const PaperOrderStatusSchema = z.enum([
  'PENDING',
  'FILLED',
  'PARTIALLY_FILLED',
  'CANCELLED',
  'REJECTED',
]);
export type PaperOrderStatus = z.infer<typeof PaperOrderStatusSchema>;

export const PaperSourceContextSchema = z.enum(['PAPER', 'REPLAY']);
export type PaperSourceContext = z.infer<typeof PaperSourceContextSchema>;

export const PaperPositionSideSchema = z.enum(['LONG', 'SHORT']);
export type PaperPositionSide = z.infer<typeof PaperPositionSideSchema>;

export const PaperPositionStatusSchema = z.enum(['OPEN', 'CLOSED']);
export type PaperPositionStatus = z.infer<typeof PaperPositionStatusSchema>;

export const PaperCloseReasonSchema = z.enum([
  'TP',
  'SL',
  'INVALIDATION',
  'MANUAL',
  'LIQUIDATION',
  'END_OF_DATA',
]);
export type PaperCloseReason = z.infer<typeof PaperCloseReasonSchema>;

/**
 * Deterministic cost model applied to every simulated backtest, replay, and paper fill
 * (`FEATURE_DEVELOPMENT.md §6.3`).
 */
export const BacktestCostModelSchema = z
  .object({
    spreadBps: z.number().finite().min(0).max(1000).default(2),
    commissionBps: z.number().finite().min(0).max(1000).default(4),
    slippageBps: z.number().finite().min(0).max(1000).default(1),
  })
  .strict();
export type BacktestCostModel = z.infer<typeof BacktestCostModelSchema>;

export const BacktestMinGradeSchema = z.enum(['A+', 'A', 'B']);
export type BacktestMinGrade = z.infer<typeof BacktestMinGradeSchema>;

export const BacktestRunStatusSchema = z.enum(['RUNNING', 'COMPLETED', 'FAILED']);
export type BacktestRunStatus = z.infer<typeof BacktestRunStatusSchema>;

export const BacktestExitReasonSchema = z.enum(['TP', 'SL', 'INVALIDATION', 'END_OF_DATA']);
export type BacktestExitReason = z.infer<typeof BacktestExitReasonSchema>;

/**
 * Pure simulation & API backtest configuration (`API.md §5.6`, `DATABASE.md §6.3`).
 */
export const BacktestConfigSchema = z
  .object({
    strategyVersionId: z.string().trim().min(1),
    symbol: z.string().trim().min(1).max(32),
    tf: TimeframeSchema,
    startUtcMs: UtcMsSchema,
    endUtcMs: UtcMsSchema,
    initialBalance: DecimalStringSchema.default('10000.00'),
    riskPerTradePct: z.number().finite().min(0.1).max(5).default(1.0),
    maxConcurrentPositions: z.number().int().min(1).max(10).default(1),
    minGrade: BacktestMinGradeSchema.default('B'),
    maxSetupAgeBars: z.number().int().min(4).max(64).optional(),
    priceScale: z.number().int().min(0).max(12).optional(),
    qtyScale: z.number().int().min(0).max(12).default(4),
    moneyScale: z.number().int().min(2).max(8).default(2),
    leverage: z.number().finite().min(1).max(20).default(1),
    closeOpenAtEnd: z.boolean().default(true),
    respectTiltLock: z.boolean().default(false),
    maxDailyLossPct: z.number().finite().positive().max(20).default(3.0),
    tiltConsecutiveLosses: z.number().int().min(1).max(10).default(3),
    costModel: BacktestCostModelSchema.default({
      spreadBps: 2,
      commissionBps: 4,
      slippageBps: 1,
    }),
  })
  .strict()
  .refine((cfg) => cfg.endUtcMs > cfg.startUtcMs, {
    path: ['endUtcMs'],
    message: 'endUtcMs must be strictly greater than startUtcMs.',
  });
export type BacktestConfig = z.infer<typeof BacktestConfigSchema>;

export const CreateBacktestRequestSchema = z
  .object({
    strategyVersionId: UlidSchema,
    symbol: z.string().trim().min(1).max(32),
    tf: TimeframeSchema,
    startUtcMs: UtcMsSchema,
    endUtcMs: UtcMsSchema,
    initialBalance: DecimalStringSchema.default('10000.00'),
    riskPerTradePct: z.number().finite().min(0.1).max(5).default(1.0),
    maxConcurrentPositions: z.number().int().min(1).max(10).default(1),
    minGrade: BacktestMinGradeSchema.default('B'),
    costModel: BacktestCostModelSchema.default({
      spreadBps: 2,
      commissionBps: 4,
      slippageBps: 1,
    }),
  })
  .strict()
  .refine((req) => req.endUtcMs > req.startUtcMs, {
    path: ['endUtcMs'],
    message: 'endUtcMs must be strictly greater than startUtcMs.',
  });
export type CreateBacktestRequest = z.infer<typeof CreateBacktestRequestSchema>;

export const BacktestIdParamsSchema = z.object({
  id: UlidSchema,
});
export type BacktestIdParams = z.infer<typeof BacktestIdParamsSchema>;

export const BacktestRunsListQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  symbol: z.string().trim().min(1).optional(),
  tf: TimeframeSchema.optional(),
  strategyVersionId: UlidSchema.optional(),
});
export type BacktestRunsListQuery = z.infer<typeof BacktestRunsListQuerySchema>;

export const BacktestTradesQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  grade: SetupGradeSchema.optional(),
});
export type BacktestTradesQuery = z.infer<typeof BacktestTradesQuerySchema>;

/**
 * Grade-segmented backtest performance bucket (`FEATURE_DEVELOPMENT.md §6.4`).
 */
export const BacktestGradeMetricsSchema = z.object({
  grade: BacktestMinGradeSchema,
  tradeCount: z.number().int().nonnegative(),
  winCount: z.number().int().nonnegative(),
  lossCount: z.number().int().nonnegative(),
  netPnl: DecimalStringSchema,
  netPnlPct: z.number().finite(),
  winRate: z.number().finite().min(0).max(100),
  profitFactor: z.number().finite().nonnegative(),
  avgWin: DecimalStringSchema,
  avgLoss: DecimalStringSchema,
  avgRealizedRr: z.number().finite(),
  expectancy: DecimalStringSchema,
});
export type BacktestGradeMetrics = z.infer<typeof BacktestGradeMetricsSchema>;

export const BacktestGradeBreakdownSchema = z.object({
  'A+': BacktestGradeMetricsSchema,
  A: BacktestGradeMetricsSchema,
  B: BacktestGradeMetricsSchema,
});
export type BacktestGradeBreakdown = z.infer<typeof BacktestGradeBreakdownSchema>;

export const BacktestMetricsSchema = z.object({
  tradeCount: z.number().int().nonnegative(),
  winCount: z.number().int().nonnegative(),
  lossCount: z.number().int().nonnegative(),
  netPnl: DecimalStringSchema,
  netPnlPct: z.number().finite(),
  finalBalance: DecimalStringSchema,
  winRate: z.number().finite().min(0).max(100),
  profitFactor: z.number().finite().nonnegative(),
  expectancy: DecimalStringSchema,
  netR: z.number().finite(),
  avgWin: DecimalStringSchema,
  avgLoss: DecimalStringSchema,
  avgRealizedRr: z.number().finite(),
  maxDrawdownAbs: DecimalStringSchema,
  maxDrawdownPct: z.number().finite().min(0).max(100),
  sharpeRatio: z.number().finite(),
  sortinoRatio: z.number().finite(),
  totalFees: DecimalStringSchema,
  totalSlippage: DecimalStringSchema,
  gradeBreakdown: BacktestGradeBreakdownSchema,
});
export type BacktestMetrics = z.infer<typeof BacktestMetricsSchema>;

export const BacktestEquityPointSchema = z.object({
  barIndex: z.number().int().nonnegative(),
  timeUtcMs: UtcMsSchema,
  balance: DecimalStringSchema,
  equity: DecimalStringSchema,
  unrealizedPnl: DecimalStringSchema,
  drawdownAbs: DecimalStringSchema,
  drawdownPct: z.number().finite().min(0).max(100),
  openPositions: z.number().int().nonnegative(),
});
export type BacktestEquityPoint = z.infer<typeof BacktestEquityPointSchema>;

export const BacktestTradeEvidenceSchema = z.object({
  setupId: z.string().min(1),
  poiId: z.string().min(1),
  poiKind: z.enum(['OB', 'FVG', 'NONE']),
  direction: SetupDirectionSchema,
  strategyHash: z.string().regex(/^[0-9a-f]{64}$/),
  signalInputHash: z.string().regex(/^[0-9a-f]{64}$/),
  invalidationRule: z.string().min(1),
  invalidationPrice: DecimalStringSchema,
  plannedRrRatio: z.number().finite().nonnegative(),
  rootReason: z.string().min(1),
  passedConfluenceCount: z.number().int().nonnegative(),
  totalConfluenceCount: z.number().int().nonnegative(),
  confluenceResults: z.array(
    z.object({
      key: z.string().min(1),
      label: z.string().min(1),
      passed: z.boolean(),
    }),
  ),
});
export type BacktestTradeEvidence = z.infer<typeof BacktestTradeEvidenceSchema>;

export const BacktestTradeRecordSchema = z.object({
  id: z.string().min(1),
  tradeNumber: z.number().int().positive(),
  backtestRunId: z.string().min(1).optional(),
  side: PaperOrderSideSchema,
  grade: SetupGradeSchema,
  signalConfirmedAtUtc: UtcMsSchema,
  entryUtcMs: UtcMsSchema,
  exitUtcMs: UtcMsSchema,
  entryPrice: DecimalStringSchema,
  effectiveEntryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tpPrice: DecimalStringSchema,
  exitPrice: DecimalStringSchema,
  effectiveExitPrice: DecimalStringSchema,
  qty: DecimalStringSchema,
  riskAmount: DecimalStringSchema,
  fees: DecimalStringSchema,
  slippage: DecimalStringSchema,
  grossPnl: DecimalStringSchema,
  pnl: DecimalStringSchema,
  realizedRr: z.number().finite(),
  exitReason: BacktestExitReasonSchema,
  evidence: BacktestTradeEvidenceSchema,
});
export type BacktestTradeRecord = z.infer<typeof BacktestTradeRecordSchema>;

export const BacktestResultSchema = z.object({
  engineVersion: z.string().min(1),
  strategyVersionId: z.string().min(1),
  strategyHash: z.string().regex(/^[0-9a-f]{64}$/),
  datasetHash: z.string().regex(/^[0-9a-f]{64}$/),
  runHash: z.string().regex(/^[0-9a-f]{64}$/),
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  startUtcMs: UtcMsSchema,
  endUtcMs: UtcMsSchema,
  initialBalance: DecimalStringSchema,
  costModel: BacktestCostModelSchema,
  barsEvaluated: z.number().int().nonnegative(),
  status: z.literal('COMPLETED'),
  metrics: BacktestMetricsSchema,
  equityCurve: z.array(BacktestEquityPointSchema),
  trades: z.array(BacktestTradeRecordSchema),
});
export type BacktestResult = z.infer<typeof BacktestResultSchema>;

export const BacktestRunSummarySchema = z.object({
  id: UlidSchema,
  mode: PaperTradingModeSchema,
  strategyId: UlidSchema,
  strategyVersionId: UlidSchema,
  strategyVersion: z.number().int().min(1),
  strategyHash: z.string().regex(/^[0-9a-f]{64}$/),
  provider: z.string().min(1),
  isMock: z.boolean(),
  provenance: DataProvenanceSchema,
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  startUtcMs: UtcMsSchema,
  endUtcMs: UtcMsSchema,
  datasetHash: z.string().regex(/^[0-9a-f]{64}$/),
  runHash: z.string().regex(/^[0-9a-f]{64}$/),
  costModel: BacktestCostModelSchema,
  initialBalance: DecimalStringSchema,
  engineVersion: z.string().min(1),
  tradeCount: z.number().int().nonnegative(),
  netPnl: DecimalStringSchema,
  netPnlPct: z.number().finite(),
  winRate: z.number().finite().min(0).max(100),
  profitFactor: z.number().finite().nonnegative(),
  maxDrawdownPct: z.number().finite().min(0).max(100),
  avgWin: DecimalStringSchema,
  avgLoss: DecimalStringSchema,
  avgRr: z.number().finite(),
  gradeBreakdown: BacktestGradeBreakdownSchema,
  status: BacktestRunStatusSchema,
  createdUtcMs: UtcMsSchema,
  completedUtcMs: UtcMsSchema.nullable(),
});
export type BacktestRunSummary = z.infer<typeof BacktestRunSummarySchema>;

export const BacktestRunDetailSchema = BacktestRunSummarySchema.extend({
  config: BacktestConfigSchema,
  metrics: BacktestMetricsSchema,
  equityCurve: z.array(BacktestEquityPointSchema),
  trades: z.array(BacktestTradeRecordSchema),
});
export type BacktestRunDetail = z.infer<typeof BacktestRunDetailSchema>;

export const BacktestRunsListResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  items: z.array(BacktestRunSummarySchema),
});
export type BacktestRunsListResponse = z.infer<typeof BacktestRunsListResponseSchema>;

export const BacktestTradesListResponseSchema = z.object({
  mode: PaperTradingModeSchema,
  backtestRunId: UlidSchema,
  items: z.array(BacktestTradeRecordSchema),
});
export type BacktestTradesListResponse = z.infer<typeof BacktestTradesListResponseSchema>;

/**
 * Isolated Paper Trading schemas (`PAPER_SIMULATED` mode, `API.md §5.7`, `DATABASE.md §6.4`).
 */
export const PaperAccountSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  mode: PaperTradingModeSchema,
  baseCurrency: z.string().min(1),
  initialBalance: DecimalStringSchema,
  currentBalance: DecimalStringSchema,
  equity: DecimalStringSchema,
  unrealizedPnl: DecimalStringSchema,
  realizedPnl: DecimalStringSchema,
  usedMargin: DecimalStringSchema,
  freeMargin: DecimalStringSchema,
  openRiskAmount: DecimalStringSchema,
  openRiskPct: z.number().finite().nonnegative(),
  consecutiveLosses: z.number().int().nonnegative(),
  dailyRealizedPnl: DecimalStringSchema,
  dailyLossPct: z.number().finite(),
  dailyTradeCount: z.number().int().nonnegative(),
  dailyWindowDateUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  tiltLocked: z.boolean(),
  tiltLockReason: z.string().nullable(),
  isReplay: z.boolean(),
  createdUtcMs: UtcMsSchema,
  updatedUtcMs: UtcMsSchema,
});
export type PaperAccount = z.infer<typeof PaperAccountSchema>;

export const PaperOrderSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  clientOrderId: ClientOrderIdSchema,
  signalId: z.string().min(1).nullable(),
  strategyVersionId: z.string().min(1),
  symbol: z.string().min(1),
  side: PaperOrderSideSchema,
  orderType: PaperOrderTypeSchema,
  qty: DecimalStringSchema,
  entryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tpPrice: DecimalStringSchema,
  invalidationPrice: DecimalStringSchema.nullable(),
  status: PaperOrderStatusSchema,
  sourceContext: PaperSourceContextSchema,
  filledQty: DecimalStringSchema,
  avgFillPrice: DecimalStringSchema.nullable(),
  rejectReason: z.string().nullable(),
  createdUtcMs: UtcMsSchema,
  updatedUtcMs: UtcMsSchema,
});
export type PaperOrder = z.infer<typeof PaperOrderSchema>;

export const PaperPositionSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  entryOrderId: z.string().min(1),
  symbol: z.string().min(1),
  side: PaperPositionSideSchema,
  qty: DecimalStringSchema,
  avgEntryPrice: DecimalStringSchema,
  slPrice: DecimalStringSchema,
  tpPrice: DecimalStringSchema,
  invalidationPrice: DecimalStringSchema.nullable(),
  riskAmount: DecimalStringSchema,
  riskPct: z.number().finite().nonnegative(),
  marginUsed: DecimalStringSchema,
  unrealizedPnl: DecimalStringSchema,
  realizedPnl: DecimalStringSchema,
  feesPaid: DecimalStringSchema,
  slippagePaid: DecimalStringSchema,
  status: PaperPositionStatusSchema,
  closeReason: PaperCloseReasonSchema.nullable(),
  exitPrice: DecimalStringSchema.nullable(),
  realizedRr: z.number().finite().nullable(),
  openedUtcMs: UtcMsSchema,
  closedUtcMs: UtcMsSchema.nullable(),
});
export type PaperPosition = z.infer<typeof PaperPositionSchema>;

export const PaperFillSchema = z.object({
  id: z.string().min(1),
  orderId: z.string().min(1),
  positionId: z.string().min(1),
  symbol: z.string().min(1),
  side: PaperOrderSideSchema,
  price: DecimalStringSchema,
  qty: DecimalStringSchema,
  fee: DecimalStringSchema,
  slippage: DecimalStringSchema,
  isExit: z.boolean(),
  filledUtcMs: UtcMsSchema,
});
export type PaperFill = z.infer<typeof PaperFillSchema>;

export const PlacePaperOrderRequestSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
    side: PaperOrderSideSchema,
    orderType: PaperOrderTypeSchema,
    qty: DecimalStringSchema.optional(),
    riskPct: z.number().finite().min(0.1).max(5).optional(),
    entryPrice: DecimalStringSchema,
    slPrice: DecimalStringSchema,
    tpPrice: DecimalStringSchema,
    invalidationPrice: DecimalStringSchema.optional(),
    signalId: UlidSchema.optional(),
    strategyVersionId: UlidSchema,
    sourceContext: PaperSourceContextSchema.default('PAPER'),
  })
  .strict()
  .refine((req) => req.qty !== undefined || req.riskPct !== undefined, {
    message: 'Either qty or riskPct must be specified.',
  });
export type PlacePaperOrderRequest = z.infer<typeof PlacePaperOrderRequestSchema>;

export const PaperAccountResetRecordSchema = z.object({
  id: UlidSchema,
  accountId: UlidSchema,
  mode: PaperTradingModeSchema,
  previousBalance: DecimalStringSchema,
  previousEquity: DecimalStringSchema,
  newInitialBalance: DecimalStringSchema,
  reason: z.string().min(1),
  resetUtcMs: UtcMsSchema,
});
export type PaperAccountResetRecord = z.infer<typeof PaperAccountResetRecordSchema>;

export const PaperAccountDetailSchema = PaperAccountSchema.extend({
  resetHistory: z.array(PaperAccountResetRecordSchema),
});
export type PaperAccountDetail = z.infer<typeof PaperAccountDetailSchema>;

export const PaperAccountResetRequestSchema = z
  .object({
    initialBalance: DecimalStringSchema.default('10000.00'),
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type PaperAccountResetRequest = z.infer<typeof PaperAccountResetRequestSchema>;

export const ClosePaperPositionRequestSchema = z
  .object({
    exitPrice: DecimalStringSchema.optional(),
    reason: z.enum(['MANUAL', 'INVALIDATION']).default('MANUAL'),
  })
  .strict();
export type ClosePaperPositionRequest = z.infer<typeof ClosePaperPositionRequestSchema>;

export const PaperOrdersQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: PaperOrderStatusSchema.optional(),
  symbol: z.string().trim().min(1).optional(),
});
export type PaperOrdersQuery = z.infer<typeof PaperOrdersQuerySchema>;

export const PaperPositionsQuerySchema = z.object({
  status: PaperPositionStatusSchema.optional(),
  symbol: z.string().trim().min(1).optional(),
});
export type PaperPositionsQuery = z.infer<typeof PaperPositionsQuerySchema>;

export const PaperOrderIdParamsSchema = z.object({
  id: UlidSchema,
});
export type PaperOrderIdParams = z.infer<typeof PaperOrderIdParamsSchema>;

export const PaperPositionIdParamsSchema = z.object({
  id: UlidSchema,
});
export type PaperPositionIdParams = z.infer<typeof PaperPositionIdParamsSchema>;

export const PaperFillsQuerySchema = z.object({
  cursor: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  symbol: z.string().trim().min(1).optional(),
  orderId: UlidSchema.optional(),
});
export type PaperFillsQuery = z.infer<typeof PaperFillsQuerySchema>;

export const PaperLedgerWsDeltaSchema = z.object({
  mode: PaperTradingModeSchema,
  account: PaperAccountSchema,
  openOrders: z.array(PaperOrderSchema),
  openPositions: z.array(PaperPositionSchema),
  recentFills: z.array(PaperFillSchema).optional(),
  asOfUtcMs: UtcMsSchema,
});
export type PaperLedgerWsDelta = z.infer<typeof PaperLedgerWsDeltaSchema>;

export const RiskPreviewRequestSchema = z
  .object({
    scope: RiskScopeSchema.default('PAPER'),
    symbol: z.string().trim().min(1).max(32),
    side: PaperOrderSideSchema,
    orderType: PaperOrderTypeSchema,
    qty: DecimalStringSchema.optional(),
    riskPct: z.number().finite().min(0.1).max(5).optional(),
    entryPrice: DecimalStringSchema,
    slPrice: DecimalStringSchema,
    tpPrice: DecimalStringSchema,
  })
  .strict();
export type RiskPreviewRequest = z.infer<typeof RiskPreviewRequestSchema>;

export const RiskPreviewCheckSchema = z.object({
  rule: z.string().min(1),
  passed: z.boolean(),
  actual: z.string(),
  limit: z.string(),
});
export type RiskPreviewCheck = z.infer<typeof RiskPreviewCheckSchema>;

export const RiskPreviewResponseSchema = z.object({
  scope: RiskScopeSchema,
  mode: PaperTradingModeSchema,
  decision: z.enum(['APPROVED', 'REJECTED']),
  recommendedQty: DecimalStringSchema,
  riskAmount: DecimalStringSchema,
  riskPct: z.number().finite(),
  projectedOpenRiskPct: z.number().finite(),
  rrRatio: z.number().finite(),
  checks: z.array(RiskPreviewCheckSchema),
});
export type RiskPreviewResponse = z.infer<typeof RiskPreviewResponseSchema>;

/**
 * Bar-by-Bar Replay Session contracts (`API.md §5.6`, `FEATURE_DEVELOPMENT.md §6.5`).
 */
export const ReplaySessionStatusSchema = z.enum(['ACTIVE', 'PAUSED', 'COMPLETED']);
export type ReplaySessionStatus = z.infer<typeof ReplaySessionStatusSchema>;

export const CreateReplaySessionRequestSchema = z
  .object({
    strategyVersionId: UlidSchema,
    symbol: z.string().trim().min(1).max(32),
    tf: TimeframeSchema,
    startUtcMs: UtcMsSchema,
    endUtcMs: UtcMsSchema,
    initialBalance: DecimalStringSchema.default('10000.00'),
    riskPerTradePct: z.number().finite().min(0.1).max(5).default(1.0),
    maxConcurrentPositions: z.number().int().min(1).max(10).default(1),
    minGrade: BacktestMinGradeSchema.default('B'),
    costModel: BacktestCostModelSchema.default({
      spreadBps: 2,
      commissionBps: 4,
      slippageBps: 1,
    }),
  })
  .strict()
  .refine((req) => req.endUtcMs > req.startUtcMs, {
    path: ['endUtcMs'],
    message: 'endUtcMs must be strictly greater than startUtcMs.',
  });
export type CreateReplaySessionRequest = z.infer<typeof CreateReplaySessionRequestSchema>;

export const ReplayStepRequestSchema = z
  .object({
    steps: z.number().int().min(1).max(500).default(1),
  })
  .strict();
export type ReplayStepRequest = z.infer<typeof ReplayStepRequestSchema>;

export const ReplaySessionIdParamsSchema = z.object({
  id: UlidSchema,
});
export type ReplaySessionIdParams = z.infer<typeof ReplaySessionIdParamsSchema>;

export const ReplayStepSnapshotSchema = z.object({
  sessionId: z.string().min(1).optional(),
  mode: PaperTradingModeSchema.optional(),
  provenance: DataProvenanceSchema.optional(),
  barIndex: z.number().int().nonnegative(),
  totalBars: z.number().int().positive(),
  candle: CandleSchema,
  evaluationNowUtc: UtcMsSchema,
  inputHash: z.string().regex(/^[0-9a-f]{64}$/),
  strategyHash: z.string().regex(/^[0-9a-f]{64}$/),
  ltfBias: TrendBiasSchema,
  htfBias: HtfBiasSummarySchema,
  mtfConfluence: MtfConfluenceSchema,
  overlays: z.array(AnalysisOverlaySchema),
  matchedSetups: z.array(AstSetupEvaluationSchema),
  paperAccount: PaperAccountSchema,
  openOrders: z.array(PaperOrderSchema),
  openPositions: z.array(PaperPositionSchema),
  closedPositionsDelta: z.array(PaperPositionSchema),
  fillsDelta: z.array(PaperFillSchema),
  runHash: z.string().regex(/^[0-9a-f]{64}$/),
  completed: z.boolean(),
});
export type ReplayStepSnapshot = z.infer<typeof ReplayStepSnapshotSchema>;

export const ReplaySessionStateSchema = z.object({
  id: z.string().min(1),
  mode: PaperTradingModeSchema.optional(),
  provenance: DataProvenanceSchema.optional(),
  paperAccountId: z.string().min(1),
  symbol: z.string().min(1),
  tf: TimeframeSchema,
  strategyVersionId: z.string().min(1),
  startUtcMs: UtcMsSchema,
  endUtcMs: UtcMsSchema,
  currentBarIndex: z.number().int().min(-1),
  totalBars: z.number().int().nonnegative(),
  currentUtcMs: UtcMsSchema.nullable(),
  status: ReplaySessionStatusSchema,
  lastSnapshot: ReplayStepSnapshotSchema.nullable(),
  runHash: z.string().regex(/^[0-9a-f]{64}$/),
});
export type ReplaySessionState = z.infer<typeof ReplaySessionStateSchema>;
