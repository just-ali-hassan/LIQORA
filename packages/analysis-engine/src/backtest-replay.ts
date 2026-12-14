import {
  BACKTEST_ENGINE_VERSION,
  BacktestConfigSchema,
  type AstSetupEvaluation,
  type BacktestConfig,
  type BacktestEquityPoint,
  type BacktestExitReason,
  type BacktestGradeBreakdown,
  type BacktestGradeMetrics,
  type BacktestMetrics,
  type BacktestMinGrade,
  type BacktestResult,
  type BacktestTradeEvidence,
  type BacktestTradeRecord,
  type Candle,
  type ChartOverlay,
  type DecimalString,
  type HtfBiasSummaryContract,
  type MtfConfluence,
  type PaperFill,
  type PaperOrderSide,
  type PaperPosition,
  type ReplaySessionState,
  type ReplayStepSnapshot,
  type SetupGrade,
  type TrendBias,
} from '@liqora/contracts';
import { onCandleClosed } from './engine.js';
import {
  INTERNAL_PRICE_SCALE,
  computeAnalysisInputHash,
  formatScaledBigInt,
  maxBigInt,
  parseDecimalToScaledBigInt,
} from './math.js';
import {
  cancelPaperOrder,
  closePaperPosition,
  computeRiskBasedPositionSize,
  createPaperLedgerState,
  formatDeterministicUlid,
  placePaperOrder,
  processCandleOnPaperLedger,
  quantizeScaled,
  serializePaperAccount,
  serializePaperLedgerView,
  type PaperLedgerState,
} from './paper-engine.js';
import { evaluateStrategyAstOnAnalysis } from './strategy-evaluator.js';
import { SMC_ICT_BASELINE_RULE_AST } from './strategy-preset.js';
import { validateStrategyAst } from './strategy-validator.js';
import type { ConfirmedHtfStructure, StrategyVersionSpec } from './types.js';

export type BacktestStrategySpec = StrategyVersionSpec & {
  readonly ruleAst?: unknown;
};

export interface BacktestSimulationInput {
  readonly candles: readonly Candle[];
  readonly htfStructures?: readonly ConfirmedHtfStructure[];
  readonly strategyVersion: BacktestStrategySpec;
  readonly config: BacktestConfig;
  readonly subBarsByParentOpenUtcMs?: ReadonlyMap<number, readonly Candle[]>;
  readonly maxAnalysisWindowBars?: number;
}

export interface ReplaySessionCreateInput extends BacktestSimulationInput {
  readonly sessionId?: string;
  readonly paperAccountId?: string;
}

interface PendingSetupMeta {
  readonly orderId: string;
  readonly setup: AstSetupEvaluation;
  readonly signalInputHash: string;
  readonly strategyHash: string;
  readonly confirmBarIndex: number;
  readonly dedupKey: string;
}

interface TradeTrackingMeta {
  readonly setup: AstSetupEvaluation;
  readonly signalInputHash: string;
  readonly strategyHash: string;
  readonly side: PaperOrderSide;
  readonly rawEntryPrice: DecimalString;
  readonly slPrice: DecimalString;
  readonly tpPrice: DecimalString;
  readonly riskAmount: DecimalString;
}

interface InternalBacktestTrade {
  readonly record: BacktestTradeRecord;
  readonly pnlScaled: bigint;
  readonly feesScaled: bigint;
  readonly slippageScaled: bigint;
}

export interface ReplaySessionEngine {
  readonly sessionId: string;
  readonly paperAccountId: string;
  readonly config: BacktestConfig;
  readonly strategyVersion: StrategyVersionSpec;
  readonly strategyHash: string;
  readonly datasetHash: string;
  readonly ruleAst: unknown;
  readonly candles: readonly Candle[];
  readonly htfStructures: readonly ConfirmedHtfStructure[];
  readonly subBarsByParentOpenUtcMs: ReadonlyMap<number, readonly Candle[]> | undefined;
  readonly maxAnalysisWindowBars: number;
  readonly maxSetupAgeBars: number;
  readonly currentBarIndex: number;
  readonly ledger: PaperLedgerState;
  readonly peakEquityScaled: bigint;
  readonly maxDrawdownAbsScaled: bigint;
  readonly maxDrawdownPct: number;
  readonly seenSetupKeys: ReadonlySet<string>;
  readonly pendingSetupOrders: ReadonlyMap<string, PendingSetupMeta>;
  readonly tradeMetaByOrderId: ReadonlyMap<string, TradeTrackingMeta>;
  readonly trades: readonly InternalBacktestTrade[];
  readonly equityCurve: readonly BacktestEquityPoint[];
  readonly lastSnapshot: ReplayStepSnapshot | null;
  readonly runHash: string;
}

const GRADE_RANK: Record<SetupGrade, number> = {
  'A+': 3,
  A: 2,
  B: 1,
  SKIP: 0,
};

function meetsMinGrade(grade: SetupGrade, minGrade: BacktestMinGrade): boolean {
  return GRADE_RANK[grade] >= GRADE_RANK[minGrade];
}

function mapPaperCloseReasonToBacktest(reason: PaperPosition['closeReason']): BacktestExitReason {
  switch (reason) {
    case 'TP':
      return 'TP';
    case 'INVALIDATION':
      return 'INVALIDATION';
    case 'END_OF_DATA':
      return 'END_OF_DATA';
    case 'SL':
    case 'LIQUIDATION':
    case 'MANUAL':
    case null:
    default:
      return 'SL';
  }
}

function prepareBacktestCandles(
  candles: readonly Candle[],
  startUtcMs: number,
  endUtcMs: number,
): Candle[] {
  const sorted = candles
    .filter((c) => c.isClosed && c.openTimeUtcMs >= startUtcMs && c.closeTimeUtcMs <= endUtcMs)
    .slice()
    .sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs || a.closeTimeUtcMs - b.closeTimeUtcMs);

  const deduped: Candle[] = [];
  let prevOpen = -1;
  for (const c of sorted) {
    if (c.openTimeUtcMs === prevOpen) {
      continue;
    }
    deduped.push(c);
    prevOpen = c.openTimeUtcMs;
  }
  return deduped;
}

function inferPriceScaleFromCandles(candles: readonly Candle[], explicitScale?: number): number {
  if (explicitScale !== undefined) {
    return Math.max(0, Math.min(12, Math.trunc(explicitScale)));
  }
  let maxDecimals = 2;
  for (const c of candles) {
    for (const field of [c.open, c.high, c.low, c.close]) {
      const dot = field.indexOf('.');
      if (dot !== -1) {
        maxDecimals = Math.max(maxDecimals, field.length - dot - 1);
      }
    }
  }
  return Math.min(12, maxDecimals);
}

function computeGradeBucketMetrics(input: {
  readonly grade: BacktestMinGrade;
  readonly trades: readonly InternalBacktestTrade[];
  readonly initialBalanceScaled: bigint;
  readonly moneyScale: number;
}): BacktestGradeMetrics {
  const subset = input.trades.filter((t) => t.record.grade === input.grade);
  const tradeCount = subset.length;
  if (tradeCount === 0) {
    const zero = formatScaledBigInt(0n, input.moneyScale);
    return {
      grade: input.grade,
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      netPnl: zero,
      netPnlPct: 0,
      winRate: 0,
      profitFactor: 0,
      avgWin: zero,
      avgLoss: zero,
      avgRealizedRr: 0,
      expectancy: zero,
    };
  }

  let winCount = 0;
  let lossCount = 0;
  let netPnlScaled = 0n;
  let grossProfitScaled = 0n;
  let grossLossScaled = 0n;
  let totalRr = 0;

  for (const t of subset) {
    netPnlScaled += t.pnlScaled;
    totalRr += t.record.realizedRr;
    if (t.pnlScaled > 0n) {
      winCount += 1;
      grossProfitScaled += t.pnlScaled;
    } else if (t.pnlScaled < 0n) {
      lossCount += 1;
      grossLossScaled += -t.pnlScaled;
    }
  }

  const winRate = Math.round((winCount / tradeCount) * 10_000) / 100;
  const netPnlPct =
    input.initialBalanceScaled > 0n
      ? Number((netPnlScaled * 10_000n) / input.initialBalanceScaled) / 100
      : 0;
  const profitFactor =
    grossLossScaled === 0n
      ? grossProfitScaled > 0n
        ? 999.99
        : 0
      : Number((grossProfitScaled * 10_000n) / grossLossScaled) / 10_000;
  const avgWinScaled =
    winCount > 0 ? quantizeScaled(grossProfitScaled / BigInt(winCount), input.moneyScale) : 0n;
  const avgLossScaled =
    lossCount > 0 ? quantizeScaled(grossLossScaled / BigInt(lossCount), input.moneyScale) : 0n;
  const expectancyScaled = quantizeScaled(netPnlScaled / BigInt(tradeCount), input.moneyScale);
  const avgRealizedRr = Math.round((totalRr / tradeCount) * 10_000) / 10_000;

  return {
    grade: input.grade,
    tradeCount,
    winCount,
    lossCount,
    netPnl: formatScaledBigInt(netPnlScaled, input.moneyScale),
    netPnlPct,
    winRate,
    profitFactor,
    avgWin: formatScaledBigInt(avgWinScaled, input.moneyScale),
    avgLoss: formatScaledBigInt(avgLossScaled, input.moneyScale),
    avgRealizedRr,
    expectancy: formatScaledBigInt(expectancyScaled, input.moneyScale),
  };
}

function computeSharpeAndSortino(
  trades: readonly InternalBacktestTrade[],
  initialBalanceScaled: bigint,
): { readonly sharpeRatio: number; readonly sortinoRatio: number } {
  if (trades.length < 2 || initialBalanceScaled <= 0n) {
    return { sharpeRatio: 0, sortinoRatio: 0 };
  }

  const initFloat = Number(initialBalanceScaled);
  if (!Number.isFinite(initFloat) || initFloat <= 0) {
    return { sharpeRatio: 0, sortinoRatio: 0 };
  }

  const returns = trades.map((t) => Number(t.pnlScaled) / initFloat);
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length;

  let sumSq = 0;
  let sumDownSq = 0;
  for (const r of returns) {
    const diff = r - mean;
    sumSq += diff * diff;
    if (r < 0) {
      sumDownSq += r * r;
    }
  }

  const stdDev = Math.sqrt(sumSq / (returns.length - 1));
  const downsideDev = Math.sqrt(sumDownSq / returns.length);

  const rawSharpe = stdDev > 1e-12 ? mean / stdDev : 0;
  const rawSortino = downsideDev > 1e-12 ? mean / downsideDev : mean > 0 ? 99.99 : 0;

  return {
    sharpeRatio: Math.round(rawSharpe * 10_000) / 10_000,
    sortinoRatio: Math.round(rawSortino * 10_000) / 10_000,
  };
}

export function computeBacktestMetrics(input: {
  readonly trades: readonly InternalBacktestTrade[];
  readonly initialBalanceScaled: bigint;
  readonly finalBalanceScaled: bigint;
  readonly maxDrawdownAbsScaled: bigint;
  readonly maxDrawdownPct: number;
  readonly moneyScale: number;
}): BacktestMetrics {
  const tradeCount = input.trades.length;
  let winCount = 0;
  let lossCount = 0;
  let netPnlScaled = 0n;
  let grossProfitScaled = 0n;
  let grossLossScaled = 0n;
  let totalFeesScaled = 0n;
  let totalSlippageScaled = 0n;
  let netR = 0;

  for (const t of input.trades) {
    netPnlScaled += t.pnlScaled;
    totalFeesScaled += t.feesScaled;
    totalSlippageScaled += t.slippageScaled;
    netR += t.record.realizedRr;
    if (t.pnlScaled > 0n) {
      winCount += 1;
      grossProfitScaled += t.pnlScaled;
    } else if (t.pnlScaled < 0n) {
      lossCount += 1;
      grossLossScaled += -t.pnlScaled;
    }
  }

  const winRate = tradeCount > 0 ? Math.round((winCount / tradeCount) * 10_000) / 100 : 0;
  const netPnlPct =
    input.initialBalanceScaled > 0n
      ? Number((netPnlScaled * 10_000n) / input.initialBalanceScaled) / 100
      : 0;
  const profitFactor =
    grossLossScaled === 0n
      ? grossProfitScaled > 0n
        ? 999.99
        : 0
      : Number((grossProfitScaled * 10_000n) / grossLossScaled) / 10_000;
  const avgWinScaled =
    winCount > 0 ? quantizeScaled(grossProfitScaled / BigInt(winCount), input.moneyScale) : 0n;
  const avgLossScaled =
    lossCount > 0 ? quantizeScaled(grossLossScaled / BigInt(lossCount), input.moneyScale) : 0n;
  const expectancyScaled =
    tradeCount > 0 ? quantizeScaled(netPnlScaled / BigInt(tradeCount), input.moneyScale) : 0n;
  const avgRealizedRr = tradeCount > 0 ? Math.round((netR / tradeCount) * 10_000) / 10_000 : 0;
  const { sharpeRatio, sortinoRatio } = computeSharpeAndSortino(
    input.trades,
    input.initialBalanceScaled,
  );

  const gradeBreakdown: BacktestGradeBreakdown = {
    'A+': computeGradeBucketMetrics({
      grade: 'A+',
      trades: input.trades,
      initialBalanceScaled: input.initialBalanceScaled,
      moneyScale: input.moneyScale,
    }),
    A: computeGradeBucketMetrics({
      grade: 'A',
      trades: input.trades,
      initialBalanceScaled: input.initialBalanceScaled,
      moneyScale: input.moneyScale,
    }),
    B: computeGradeBucketMetrics({
      grade: 'B',
      trades: input.trades,
      initialBalanceScaled: input.initialBalanceScaled,
      moneyScale: input.moneyScale,
    }),
  };

  return {
    tradeCount,
    winCount,
    lossCount,
    netPnl: formatScaledBigInt(netPnlScaled, input.moneyScale),
    netPnlPct,
    finalBalance: formatScaledBigInt(input.finalBalanceScaled, input.moneyScale),
    winRate,
    profitFactor,
    expectancy: formatScaledBigInt(expectancyScaled, input.moneyScale),
    netR: Math.round(netR * 10_000) / 10_000,
    avgWin: formatScaledBigInt(avgWinScaled, input.moneyScale),
    avgLoss: formatScaledBigInt(avgLossScaled, input.moneyScale),
    avgRealizedRr,
    maxDrawdownAbs: formatScaledBigInt(input.maxDrawdownAbsScaled, input.moneyScale),
    maxDrawdownPct: input.maxDrawdownPct,
    sharpeRatio,
    sortinoRatio,
    totalFees: formatScaledBigInt(totalFeesScaled, input.moneyScale),
    totalSlippage: formatScaledBigInt(totalSlippageScaled, input.moneyScale),
    gradeBreakdown,
  };
}

function buildTradeEvidence(meta: TradeTrackingMeta): BacktestTradeEvidence {
  return {
    setupId: meta.setup.setupId,
    poiId: meta.setup.poiId,
    poiKind: meta.setup.poiKind,
    direction: meta.setup.direction,
    strategyHash: meta.strategyHash,
    signalInputHash: meta.signalInputHash,
    invalidationRule: meta.setup.invalidationRule,
    invalidationPrice: meta.setup.invalidationPrice,
    plannedRrRatio: meta.setup.rrRatio,
    rootReason: meta.setup.rootTrace.reason,
    passedConfluenceCount: meta.setup.passedConfluenceCount,
    totalConfluenceCount: meta.setup.totalConfluenceCount,
    confluenceResults: meta.setup.confluenceResults.map((c) => ({
      key: c.key,
      label: c.label,
      passed: c.passed,
    })),
  };
}

function buildClosedTradeRecord(input: {
  readonly closedPos: PaperPosition;
  readonly meta: TradeTrackingMeta;
  readonly tradeNumber: number;
  readonly moneyScale: number;
}): InternalBacktestTrade {
  const pnlScaled = parseDecimalToScaledBigInt(input.closedPos.realizedPnl, INTERNAL_PRICE_SCALE);
  const feesScaled = parseDecimalToScaledBigInt(input.closedPos.feesPaid, INTERNAL_PRICE_SCALE);
  const slippageScaled = parseDecimalToScaledBigInt(
    input.closedPos.slippagePaid,
    INTERNAL_PRICE_SCALE,
  );
  const grossPnlScaled = pnlScaled + feesScaled + slippageScaled;
  const exitPrice = input.closedPos.exitPrice ?? input.closedPos.avgEntryPrice;

  return {
    record: {
      id: formatDeterministicUlid('01BT00', input.tradeNumber),
      tradeNumber: input.tradeNumber,
      side: input.meta.side,
      grade: input.meta.setup.grade,
      signalConfirmedAtUtc: input.meta.setup.confirmedAtUtc,
      entryUtcMs: input.closedPos.openedUtcMs,
      exitUtcMs: input.closedPos.closedUtcMs ?? input.closedPos.openedUtcMs,
      entryPrice: input.meta.rawEntryPrice,
      effectiveEntryPrice: input.closedPos.avgEntryPrice,
      slPrice: input.meta.slPrice,
      tpPrice: input.meta.tpPrice,
      exitPrice,
      effectiveExitPrice: exitPrice,
      qty: input.closedPos.qty,
      riskAmount: input.meta.riskAmount,
      fees: input.closedPos.feesPaid,
      slippage: input.closedPos.slippagePaid,
      grossPnl: formatScaledBigInt(grossPnlScaled, input.moneyScale),
      pnl: input.closedPos.realizedPnl,
      realizedRr: input.closedPos.realizedRr ?? 0,
      exitReason: mapPaperCloseReasonToBacktest(input.closedPos.closeReason),
      evidence: buildTradeEvidence(input.meta),
    },
    pnlScaled,
    feesScaled,
    slippageScaled,
  };
}

function computeSimulationRunHash(input: {
  readonly strategyVersionId: string;
  readonly strategyHash: string;
  readonly datasetHash: string;
  readonly config: BacktestConfig;
  readonly currentBarIndex: number;
  readonly trades: readonly BacktestTradeRecord[];
  readonly equityCurve: readonly BacktestEquityPoint[];
  readonly currentBalance: DecimalString;
}): string {
  return computeAnalysisInputHash({
    engineVersion: BACKTEST_ENGINE_VERSION,
    strategyVersionId: input.strategyVersionId,
    strategyHash: input.strategyHash,
    datasetHash: input.datasetHash,
    config: input.config,
    currentBarIndex: input.currentBarIndex,
    currentBalance: input.currentBalance,
    trades: input.trades,
    equityCurve: input.equityCurve,
  });
}

/**
 * Initializes an isolated Bar-by-Bar Replay Engine session bound strictly to a
 * `PAPER_SIMULATED` (`isReplay = true`) virtual account.
 */
export function createReplaySession(input: ReplaySessionCreateInput): ReplaySessionEngine {
  const config = BacktestConfigSchema.parse(input.config);
  const rawAst = input.strategyVersion.ruleAst ?? SMC_ICT_BASELINE_RULE_AST;
  const validation = validateStrategyAst(rawAst, input.strategyVersion.params);
  if (!validation.valid || !validation.document || !validation.strategyHash) {
    const summary = validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new Error(`Invalid Strategy AST for simulation: ${summary}`);
  }

  const candles = prepareBacktestCandles(input.candles, config.startUtcMs, config.endUtcMs);
  const priceScale = inferPriceScaleFromCandles(candles, config.priceScale);
  const resolvedConfig: BacktestConfig = {
    ...config,
    priceScale,
  };

  const maxSetupAgeBars =
    resolvedConfig.maxSetupAgeBars ??
    (typeof input.strategyVersion.params['maxSetupAgeBars'] === 'number'
      ? Math.max(4, Math.min(64, Math.trunc(input.strategyVersion.params['maxSetupAgeBars'])))
      : 16);

  const datasetHash = computeAnalysisInputHash({
    symbol: resolvedConfig.symbol,
    tf: resolvedConfig.tf,
    candles,
  });

  const sessionId = input.sessionId ?? formatDeterministicUlid('01RP00', 1);
  const paperAccountId = input.paperAccountId ?? formatDeterministicUlid('01PA00', 1);
  const initialUtc = candles[0]?.openTimeUtcMs ?? resolvedConfig.startUtcMs;

  const ledger = createPaperLedgerState({
    accountId: paperAccountId,
    name: `Replay ${resolvedConfig.symbol} ${resolvedConfig.tf}`,
    initialBalance: resolvedConfig.initialBalance,
    createdUtcMs: initialUtc,
    isReplay: true,
    priceScale,
    qtyScale: resolvedConfig.qtyScale,
    moneyScale: resolvedConfig.moneyScale,
    leverage: resolvedConfig.leverage,
    maxConcurrentPositions: resolvedConfig.maxConcurrentPositions,
    maxRiskPerTradePct: resolvedConfig.riskPerTradePct,
    maxDailyLossPct: resolvedConfig.maxDailyLossPct,
    tiltConsecutiveLosses: resolvedConfig.tiltConsecutiveLosses,
    respectTiltLock: resolvedConfig.respectTiltLock,
    costModel: resolvedConfig.costModel,
  });

  const initialRunHash = computeSimulationRunHash({
    strategyVersionId: input.strategyVersion.strategyVersionId,
    strategyHash: validation.strategyHash,
    datasetHash,
    config: resolvedConfig,
    currentBarIndex: -1,
    trades: [],
    equityCurve: [],
    currentBalance: formatScaledBigInt(ledger.currentBalanceScaled, ledger.moneyScale),
  });

  return {
    sessionId,
    paperAccountId,
    config: resolvedConfig,
    strategyVersion: {
      ...input.strategyVersion,
      params: {
        ...input.strategyVersion.params,
        priceScale,
      },
    },
    strategyHash: validation.strategyHash,
    datasetHash,
    ruleAst: validation.document,
    candles,
    htfStructures: input.htfStructures ?? [],
    subBarsByParentOpenUtcMs: input.subBarsByParentOpenUtcMs,
    maxAnalysisWindowBars: Math.max(50, Math.trunc(input.maxAnalysisWindowBars ?? 1000)),
    maxSetupAgeBars,
    currentBarIndex: -1,
    ledger,
    peakEquityScaled: ledger.equityScaled,
    maxDrawdownAbsScaled: 0n,
    maxDrawdownPct: 0,
    seenSetupKeys: new Set<string>(),
    pendingSetupOrders: new Map<string, PendingSetupMeta>(),
    tradeMetaByOrderId: new Map<string, TradeTrackingMeta>(),
    trades: [],
    equityCurve: [],
    lastSnapshot: null,
    runHash: initialRunHash,
  };
}

function advanceReplayOneBar(session: ReplaySessionEngine): {
  readonly session: ReplaySessionEngine;
  readonly snapshot: ReplayStepSnapshot;
} {
  const k = session.currentBarIndex + 1;
  const barK = session.candles[k]!;
  const evalUtc = barK.closeTimeUtcMs;
  let ledger = session.ledger;
  const pendingSetupOrders = new Map(session.pendingSetupOrders);
  const tradeMetaByOrderId = new Map(session.tradeMetaByOrderId);
  const seenSetupKeys = new Set(session.seenSetupKeys);
  const trades = session.trades.slice();
  const closedPositionsDelta: PaperPosition[] = [];
  const fillsDelta: PaperFill[] = [];

  // 1. Expire stale pending setup orders strictly from earlier bars
  for (const [orderId, meta] of pendingSetupOrders.entries()) {
    if (k - meta.confirmBarIndex > session.maxSetupAgeBars) {
      const res = cancelPaperOrder(ledger, orderId, evalUtc);
      ledger = res.state;
      pendingSetupOrders.delete(orderId);
    }
  }

  // 2. Process barK against existing pending orders and open positions (strictly from bars < k)
  const subBars = session.subBarsByParentOpenUtcMs?.get(barK.openTimeUtcMs);
  const stepPaper = processCandleOnPaperLedger(ledger, {
    symbol: session.config.symbol,
    candle: barK,
    ...(subBars !== undefined ? { subBars } : {}),
  });
  ledger = stepPaper.state;
  fillsDelta.push(...stepPaper.fills);
  closedPositionsDelta.push(...stepPaper.closedPositions);

  for (const ord of ledger.orders) {
    if (ord.status !== 'PENDING' && pendingSetupOrders.has(ord.id)) {
      pendingSetupOrders.delete(ord.id);
    }
  }

  for (const closedPos of stepPaper.closedPositions) {
    const meta = tradeMetaByOrderId.get(closedPos.entryOrderId);
    if (meta) {
      trades.push(
        buildClosedTradeRecord({
          closedPos,
          meta,
          tradeNumber: trades.length + 1,
          moneyScale: ledger.moneyScale,
        }),
      );
    }
  }

  // 3. Causal analysis on prefix [0..k] only (`confirmedAtUtc <= barK.closeTimeUtcMs`)
  const windowStart = Math.max(0, k + 1 - session.maxAnalysisWindowBars);
  const prefixCandles = session.candles.slice(windowStart, k + 1);
  const analysis = onCandleClosed(
    prefixCandles,
    session.htfStructures,
    session.strategyVersion,
    evalUtc,
  );
  const astEval = evaluateStrategyAstOnAnalysis({
    candles: prefixCandles,
    htfStructures: session.htfStructures,
    analysis,
    strategyVersion: session.strategyVersion,
    ruleAst: session.ruleAst,
    tf: session.config.tf,
  });

  // 4. Enqueue newly confirmed eligible setups as PENDING LIMIT orders (only fillable on bar > k)
  for (const setup of astEval.matchedSetups) {
    if (setup.confirmedAtUtc > evalUtc) {
      continue;
    }
    if (!meetsMinGrade(setup.grade, session.config.minGrade)) {
      continue;
    }
    const dedupKey = `${setup.poiId}:${setup.direction}`;
    if (seenSetupKeys.has(dedupKey)) {
      continue;
    }
    seenSetupKeys.add(dedupKey);

    if (ledger.respectTiltLock && ledger.tiltLocked) {
      continue;
    }

    const openCount = ledger.positions.filter((p) => p.status === 'OPEN').length;
    const pendingCount = ledger.orders.filter((o) => o.status === 'PENDING').length;
    if (openCount + pendingCount >= ledger.maxConcurrentPositions) {
      continue;
    }

    const side: PaperOrderSide = setup.direction === 'LONG' ? 'BUY' : 'SELL';
    const entryScaled = parseDecimalToScaledBigInt(setup.entryPrice, INTERNAL_PRICE_SCALE);
    const slScaled = parseDecimalToScaledBigInt(setup.slPrice, INTERNAL_PRICE_SCALE);

    const sizing = computeRiskBasedPositionSize({
      equityScaled: ledger.equityScaled,
      freeMarginScaled: ledger.freeMarginScaled,
      leverageScaled: ledger.leverageScaled,
      riskPct: session.config.riskPerTradePct,
      entryPriceScaled: entryScaled,
      slPriceScaled: slScaled,
      side,
      costModel: ledger.costModel,
      priceScale: ledger.priceScale,
      qtyScale: ledger.qtyScale,
      moneyScale: ledger.moneyScale,
    });

    if (sizing.qtyScaled <= 0n) {
      continue;
    }

    const qtyFormatted = formatScaledBigInt(sizing.qtyScaled, ledger.qtyScale);
    const placed = placePaperOrder(
      ledger,
      {
        strategyVersionId: session.strategyVersion.strategyVersionId,
        symbol: session.config.symbol,
        side,
        orderType: 'LIMIT',
        qty: qtyFormatted,
        entryPrice: setup.entryPrice,
        slPrice: setup.slPrice,
        tpPrice: setup.tp1Price,
        invalidationPrice: setup.invalidationPrice,
        sourceContext: ledger.isReplay ? 'REPLAY' : 'PAPER',
      },
      evalUtc,
    );

    ledger = placed.state;
    if (placed.accepted && placed.order.status === 'PENDING') {
      pendingSetupOrders.set(placed.order.id, {
        orderId: placed.order.id,
        setup,
        signalInputHash: astEval.inputHash,
        strategyHash: astEval.strategyHash,
        confirmBarIndex: k,
        dedupKey,
      });
      tradeMetaByOrderId.set(placed.order.id, {
        setup,
        signalInputHash: astEval.inputHash,
        strategyHash: astEval.strategyHash,
        side,
        rawEntryPrice: placed.order.entryPrice,
        slPrice: placed.order.slPrice,
        tpPrice: placed.order.tpPrice,
        riskAmount: formatScaledBigInt(sizing.riskAmountScaled, ledger.moneyScale),
      });
    }
  }

  // 5. End-of-data liquidation/close on final bar if configured
  const isLastBar = k === session.candles.length - 1;
  if (isLastBar && session.config.closeOpenAtEnd) {
    for (const [orderId] of pendingSetupOrders.entries()) {
      const cancelRes = cancelPaperOrder(ledger, orderId, evalUtc);
      ledger = cancelRes.state;
      pendingSetupOrders.delete(orderId);
    }
    const stillOpen = ledger.positions.filter((p) => p.status === 'OPEN');
    for (const openPos of stillOpen) {
      const closeRes = closePaperPosition(
        ledger,
        {
          positionId: openPos.id,
          exitPrice: barK.close,
          reason: 'END_OF_DATA',
        },
        evalUtc,
      );
      ledger = closeRes.state;
      if (closeRes.closed && closeRes.position) {
        closedPositionsDelta.push(closeRes.position);
        if (closeRes.fill) {
          fillsDelta.push(closeRes.fill);
        }
        const meta = tradeMetaByOrderId.get(closeRes.position.entryOrderId);
        if (meta) {
          trades.push(
            buildClosedTradeRecord({
              closedPos: closeRes.position,
              meta,
              tradeNumber: trades.length + 1,
              moneyScale: ledger.moneyScale,
            }),
          );
        }
      }
    }
  }

  // 6. Equity & drawdown point at barK close
  const peakEquityScaled = maxBigInt(session.peakEquityScaled, ledger.equityScaled);
  const drawdownAbsScaled = maxBigInt(0n, peakEquityScaled - ledger.equityScaled);
  const drawdownPct =
    peakEquityScaled > 0n ? Number((drawdownAbsScaled * 10_000n) / peakEquityScaled) / 100 : 0;
  const maxDrawdownAbsScaled = maxBigInt(session.maxDrawdownAbsScaled, drawdownAbsScaled);
  const maxDrawdownPct = Math.max(session.maxDrawdownPct, drawdownPct);

  const openPositionsCount = ledger.positions.filter((p) => p.status === 'OPEN').length;
  const equityPoint: BacktestEquityPoint = {
    barIndex: k,
    timeUtcMs: evalUtc,
    balance: formatScaledBigInt(ledger.currentBalanceScaled, ledger.moneyScale),
    equity: formatScaledBigInt(ledger.equityScaled, ledger.moneyScale),
    unrealizedPnl: formatScaledBigInt(ledger.unrealizedPnlScaled, ledger.moneyScale),
    drawdownAbs: formatScaledBigInt(drawdownAbsScaled, ledger.moneyScale),
    drawdownPct,
    openPositions: openPositionsCount,
  };
  const equityCurve = [...session.equityCurve, equityPoint];
  const tradeRecords = trades.map((t) => t.record);

  const runHash = computeSimulationRunHash({
    strategyVersionId: session.strategyVersion.strategyVersionId,
    strategyHash: session.strategyHash,
    datasetHash: session.datasetHash,
    config: session.config,
    currentBarIndex: k,
    trades: tradeRecords,
    equityCurve,
    currentBalance: equityPoint.balance,
  });

  const ledgerView = serializePaperLedgerView(ledger);
  const overlays: ChartOverlay[] = analysis.overlays.map((o) => ({ ...o }));
  const htfBias: HtfBiasSummaryContract = {
    overallBias: analysis.htfBias.overallBias,
    byTimeframe: { ...analysis.htfBias.byTimeframe },
    confirmedCount: analysis.htfBias.confirmedCount,
  };
  const mtfConfluence: MtfConfluence = analysis.mtfConfluence;
  const ltfBias: TrendBias = analysis.ltfBias;

  const snapshot: ReplayStepSnapshot = {
    sessionId: session.sessionId,
    barIndex: k,
    totalBars: session.candles.length,
    candle: barK,
    evaluationNowUtc: evalUtc,
    inputHash: astEval.inputHash,
    strategyHash: session.strategyHash,
    ltfBias,
    htfBias,
    mtfConfluence,
    overlays,
    matchedSetups: astEval.matchedSetups.slice(),
    paperAccount: ledgerView.account,
    openOrders: ledgerView.orders.filter((o) => o.status === 'PENDING'),
    openPositions: ledgerView.positions.filter((p) => p.status === 'OPEN'),
    closedPositionsDelta,
    fillsDelta,
    runHash,
    completed: isLastBar,
  };

  const nextSession: ReplaySessionEngine = {
    ...session,
    currentBarIndex: k,
    ledger,
    peakEquityScaled,
    maxDrawdownAbsScaled,
    maxDrawdownPct,
    seenSetupKeys,
    pendingSetupOrders,
    tradeMetaByOrderId,
    trades,
    equityCurve,
    lastSnapshot: snapshot,
    runHash,
  };

  return { session: nextSession, snapshot };
}

/**
 * Advances a Bar-by-Bar Replay session by `1..N` closed candles using the exact
 * same deterministic pipeline as `runBacktest`.
 */
export function stepReplaySession(
  session: ReplaySessionEngine,
  steps: number = 1,
): {
  readonly session: ReplaySessionEngine;
  readonly snapshots: readonly ReplayStepSnapshot[];
  readonly latestSnapshot: ReplayStepSnapshot;
} {
  const safeSteps = Math.max(1, Math.trunc(steps));
  let current = session;
  const snapshots: ReplayStepSnapshot[] = [];

  for (let s = 0; s < safeSteps; s += 1) {
    if (current.currentBarIndex >= current.candles.length - 1) {
      break;
    }
    const advanced = advanceReplayOneBar(current);
    current = advanced.session;
    snapshots.push(advanced.snapshot);
  }

  const latestSnapshot = snapshots.at(-1) ?? current.lastSnapshot;
  if (!latestSnapshot) {
    throw new Error('Replay session contains zero closed candles in the configured time window.');
  }

  return {
    session: current,
    snapshots,
    latestSnapshot,
  };
}

export function getReplaySessionState(session: ReplaySessionEngine): ReplaySessionState {
  const completed =
    session.candles.length === 0 || session.currentBarIndex >= session.candles.length - 1;
  return {
    id: session.sessionId,
    paperAccountId: session.paperAccountId,
    symbol: session.config.symbol,
    tf: session.config.tf,
    strategyVersionId: session.strategyVersion.strategyVersionId,
    startUtcMs: session.config.startUtcMs,
    endUtcMs: session.config.endUtcMs,
    currentBarIndex: session.currentBarIndex,
    totalBars: session.candles.length,
    currentUtcMs:
      session.currentBarIndex >= 0
        ? session.candles[session.currentBarIndex]!.closeTimeUtcMs
        : null,
    status: completed ? 'COMPLETED' : session.currentBarIndex < 0 ? 'PAUSED' : 'ACTIVE',
    lastSnapshot: session.lastSnapshot,
    runHash: session.runHash,
  };
}

/**
 * Extracts deterministic backtest result & metrics from a completed (or partial) replay session.
 */
export function finalizeBacktestFromSession(session: ReplaySessionEngine): BacktestResult {
  const metrics = computeBacktestMetrics({
    trades: session.trades,
    initialBalanceScaled: session.ledger.initialBalanceScaled,
    finalBalanceScaled: session.ledger.currentBalanceScaled,
    maxDrawdownAbsScaled: session.maxDrawdownAbsScaled,
    maxDrawdownPct: session.maxDrawdownPct,
    moneyScale: session.ledger.moneyScale,
  });

  const tradeRecords = session.trades.map((t) => t.record);
  const runHash = computeSimulationRunHash({
    strategyVersionId: session.strategyVersion.strategyVersionId,
    strategyHash: session.strategyHash,
    datasetHash: session.datasetHash,
    config: session.config,
    currentBarIndex: session.currentBarIndex,
    trades: tradeRecords,
    equityCurve: session.equityCurve,
    currentBalance: metrics.finalBalance,
  });

  return {
    engineVersion: BACKTEST_ENGINE_VERSION,
    strategyVersionId: session.strategyVersion.strategyVersionId,
    strategyHash: session.strategyHash,
    datasetHash: session.datasetHash,
    runHash,
    symbol: session.config.symbol,
    tf: session.config.tf,
    startUtcMs: session.config.startUtcMs,
    endUtcMs: session.config.endUtcMs,
    initialBalance: formatScaledBigInt(
      session.ledger.initialBalanceScaled,
      session.ledger.moneyScale,
    ),
    costModel: session.config.costModel,
    barsEvaluated: session.candles.length,
    status: 'COMPLETED',
    metrics,
    equityCurve: session.equityCurve.slice(),
    trades: tradeRecords,
  };
}

/**
 * Pure deterministic historical backtest runner (`FEATURE_DEVELOPMENT.md §6`).
 * Executes bar-by-bar using the exact same causal pipeline as `stepReplaySession`.
 */
export function runBacktest(input: BacktestSimulationInput): BacktestResult {
  const session = createReplaySession({
    ...input,
    // Keep same deterministic IDs & account config as replay for bit-for-bit parity
    sessionId: formatDeterministicUlid('01RP00', 1),
    paperAccountId: formatDeterministicUlid('01PA00', 1),
  });

  if (session.candles.length === 0) {
    return finalizeBacktestFromSession(session);
  }

  const stepped = stepReplaySession(session, session.candles.length);
  return finalizeBacktestFromSession(stepped.session);
}

/**
 * Helper for serializing current paper account from a replay session.
 */
export function getReplayPaperAccount(session: ReplaySessionEngine) {
  return serializePaperAccount(session.ledger);
}
