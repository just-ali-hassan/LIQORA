import { describe, expect, it } from 'vitest';
import {
  BACKTEST_ENGINE_VERSION,
  BacktestConfigSchema,
  BacktestCostModelSchema,
  BacktestResultSchema,
  ClosePaperPositionRequestSchema,
  CreateBacktestRequestSchema,
  CreateReplaySessionRequestSchema,
  FEATURE_FLAGS,
  PaperAccountResetRequestSchema,
  PaperAccountSchema,
  PaperFillSchema,
  PaperOrderSchema,
  PaperPositionSchema,
  PlacePaperOrderRequestSchema,
  ReplaySessionStateSchema,
  ReplayStepRequestSchema,
  ReplayStepSnapshotSchema,
} from '../index.js';

describe('@liqora/contracts Phase 6A backtest, replay & paper schemas', () => {
  const validUlid = '01J00000000000000000000001';
  const validClientOrderId = 'lq-01J00000000000000000000002';
  const hash64 = 'b'.repeat(64);

  it('keeps BACKTEST_REPLAY_PAPER disabled until Slice 6C UI delivery', () => {
    expect(FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.enabled).toBe(false);
    expect(FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel).toBe('Planned — Phase 6');
  });

  it('validates BacktestConfigSchema, CreateBacktestRequestSchema, and rejects inverted time windows', () => {
    const cfg = BacktestConfigSchema.parse({
      strategyVersionId: validUlid,
      symbol: 'BTCUSDT',
      tf: '15m',
      startUtcMs: 1765470000000,
      endUtcMs: 1765490000000,
    });
    expect(cfg.initialBalance).toBe('10000.00');
    expect(cfg.costModel).toEqual({ spreadBps: 2, commissionBps: 4, slippageBps: 1 });

    expect(
      CreateBacktestRequestSchema.safeParse({
        strategyVersionId: validUlid,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: 1765490000000,
        endUtcMs: 1765470000000,
      }).success,
    ).toBe(false);

    expect(
      BacktestCostModelSchema.safeParse({
        spreadBps: -1,
        commissionBps: 4,
        slippageBps: 1,
      }).success,
    ).toBe(false);

    expect(
      BacktestConfigSchema.safeParse({
        strategyVersionId: validUlid,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: 1765470000000,
        endUtcMs: 1765490000000,
        unknownField: true,
      }).success,
    ).toBe(false);
  });

  it('validates PaperAccount, PaperOrder, PaperPosition, PaperFill, and order placement requests', () => {
    const account = PaperAccountSchema.parse({
      id: validUlid,
      name: 'Default Paper',
      mode: 'PAPER_SIMULATED',
      baseCurrency: 'USDT',
      initialBalance: '10000.00',
      currentBalance: '10050.00',
      equity: '10050.00',
      unrealizedPnl: '0.00',
      realizedPnl: '50.00',
      usedMargin: '0.00',
      freeMargin: '10050.00',
      openRiskAmount: '0.00',
      openRiskPct: 0,
      consecutiveLosses: 0,
      dailyRealizedPnl: '50.00',
      dailyLossPct: 0,
      dailyTradeCount: 1,
      dailyWindowDateUtc: '2026-12-14',
      tiltLocked: false,
      tiltLockReason: null,
      isReplay: false,
      createdUtcMs: 1765470000000,
      updatedUtcMs: 1765480000000,
    });
    expect(account.mode).toBe('PAPER_SIMULATED');

    expect(
      PaperAccountSchema.safeParse({
        ...account,
        mode: 'LIVE',
      }).success,
    ).toBe(false);

    const order = PaperOrderSchema.parse({
      id: validUlid,
      accountId: validUlid,
      clientOrderId: validClientOrderId,
      signalId: null,
      strategyVersionId: validUlid,
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: '0.1000',
      entryPrice: '94000.00',
      slPrice: '93500.00',
      tpPrice: '95250.00',
      invalidationPrice: '93550.00',
      status: 'FILLED',
      sourceContext: 'PAPER',
      filledQty: '0.1000',
      avgFillPrice: '94018.80',
      rejectReason: null,
      createdUtcMs: 1765470000000,
      updatedUtcMs: 1765470900000,
    });
    expect(order.status).toBe('FILLED');

    const pos = PaperPositionSchema.parse({
      id: validUlid,
      accountId: validUlid,
      entryOrderId: validUlid,
      symbol: 'BTCUSDT',
      side: 'LONG',
      qty: '0.1000',
      avgEntryPrice: '94018.80',
      slPrice: '93500.00',
      tpPrice: '95250.00',
      invalidationPrice: '93550.00',
      riskAmount: '51.88',
      riskPct: 0.52,
      marginUsed: '9401.88',
      unrealizedPnl: '0.00',
      realizedPnl: '112.40',
      feesPaid: '7.57',
      slippagePaid: '3.78',
      status: 'CLOSED',
      closeReason: 'TP',
      exitPrice: '95230.95',
      realizedRr: 2.16,
      openedUtcMs: 1765470900000,
      closedUtcMs: 1765471800000,
    });
    expect(pos.closeReason).toBe('TP');

    expect(
      PaperFillSchema.safeParse({
        id: validUlid,
        orderId: validUlid,
        positionId: validUlid,
        symbol: 'BTCUSDT',
        side: 'BUY',
        price: '94018.80',
        qty: '0.1000',
        fee: '3.76',
        slippage: '1.88',
        isExit: false,
        filledUtcMs: 1765470900000,
      }).success,
    ).toBe(true);

    expect(
      PlacePaperOrderRequestSchema.safeParse({
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        entryPrice: '94000.00',
        slPrice: '93500.00',
        tpPrice: '95250.00',
        strategyVersionId: validUlid,
      }).success,
    ).toBe(false);

    expect(
      PlacePaperOrderRequestSchema.safeParse({
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        riskPct: 1.0,
        entryPrice: '94000.00',
        slPrice: '93500.00',
        tpPrice: '95250.00',
        strategyVersionId: validUlid,
      }).success,
    ).toBe(true);

    expect(PaperAccountResetRequestSchema.parse({}).initialBalance).toBe('10000.00');
    expect(ClosePaperPositionRequestSchema.parse({}).reason).toBe('MANUAL');
  });

  it('validates BacktestResultSchema and Replay session/snapshot schemas', () => {
    const emptyBucket = (grade: 'A+' | 'A' | 'B') => ({
      grade,
      tradeCount: 0,
      winCount: 0,
      lossCount: 0,
      netPnl: '0.00',
      netPnlPct: 0,
      winRate: 0,
      profitFactor: 0,
      avgWin: '0.00',
      avgLoss: '0.00',
      avgRealizedRr: 0,
      expectancy: '0.00',
    });

    const result = BacktestResultSchema.parse({
      engineVersion: BACKTEST_ENGINE_VERSION,
      strategyVersionId: validUlid,
      strategyHash: hash64,
      datasetHash: hash64,
      runHash: hash64,
      symbol: 'BTCUSDT',
      tf: '15m',
      startUtcMs: 1765470000000,
      endUtcMs: 1765490000000,
      initialBalance: '10000.00',
      costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
      barsEvaluated: 0,
      status: 'COMPLETED',
      metrics: {
        tradeCount: 0,
        winCount: 0,
        lossCount: 0,
        netPnl: '0.00',
        netPnlPct: 0,
        finalBalance: '10000.00',
        winRate: 0,
        profitFactor: 0,
        expectancy: '0.00',
        netR: 0,
        avgWin: '0.00',
        avgLoss: '0.00',
        avgRealizedRr: 0,
        maxDrawdownAbs: '0.00',
        maxDrawdownPct: 0,
        sharpeRatio: 0,
        sortinoRatio: 0,
        totalFees: '0.00',
        totalSlippage: '0.00',
        gradeBreakdown: {
          'A+': emptyBucket('A+'),
          A: emptyBucket('A'),
          B: emptyBucket('B'),
        },
      },
      equityCurve: [],
      trades: [],
    });
    expect(result.status).toBe('COMPLETED');

    expect(
      CreateReplaySessionRequestSchema.safeParse({
        strategyVersionId: validUlid,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: 1765470000000,
        endUtcMs: 1765490000000,
      }).success,
    ).toBe(true);

    expect(ReplayStepRequestSchema.parse({}).steps).toBe(1);

    const snap = ReplayStepSnapshotSchema.parse({
      sessionId: validUlid,
      barIndex: 0,
      totalBars: 10,
      candle: {
        openTimeUtcMs: 1765470000000,
        closeTimeUtcMs: 1765470900000,
        open: '100.00',
        high: '101.00',
        low: '99.50',
        close: '100.50',
        volume: '100.00',
        isClosed: true,
      },
      evaluationNowUtc: 1765470900000,
      inputHash: hash64,
      strategyHash: hash64,
      ltfBias: 'NEUTRAL',
      htfBias: {
        overallBias: 'NEUTRAL',
        byTimeframe: { '1D': 'NEUTRAL', '4h': 'NEUTRAL', '1h': 'NEUTRAL' },
        confirmedCount: 0,
      },
      mtfConfluence: {
        htfBias: {
          overallBias: 'NEUTRAL',
          byTimeframe: { '1D': 'NEUTRAL', '4h': 'NEUTRAL', '1h': 'NEUTRAL' },
          confirmedCount: 0,
        },
        ltfBias: 'NEUTRAL',
        alignment: 'NEUTRAL',
        alignedTimeframes: [],
        conflictingTimeframes: [],
        htfStructureCount: 0,
        htfPoiCount: 0,
        confluenceScore: 0,
      },
      overlays: [],
      matchedSetups: [],
      paperAccount: {
        id: validUlid,
        name: 'Replay',
        mode: 'PAPER_SIMULATED',
        baseCurrency: 'USDT',
        initialBalance: '10000.00',
        currentBalance: '10000.00',
        equity: '10000.00',
        unrealizedPnl: '0.00',
        realizedPnl: '0.00',
        usedMargin: '0.00',
        freeMargin: '10000.00',
        openRiskAmount: '0.00',
        openRiskPct: 0,
        consecutiveLosses: 0,
        dailyRealizedPnl: '0.00',
        dailyLossPct: 0,
        dailyTradeCount: 0,
        dailyWindowDateUtc: '2026-12-11',
        tiltLocked: false,
        tiltLockReason: null,
        isReplay: true,
        createdUtcMs: 1765470000000,
        updatedUtcMs: 1765470900000,
      },
      openOrders: [],
      openPositions: [],
      closedPositionsDelta: [],
      fillsDelta: [],
      runHash: hash64,
      completed: false,
    });

    expect(
      ReplaySessionStateSchema.safeParse({
        id: validUlid,
        paperAccountId: validUlid,
        symbol: 'BTCUSDT',
        tf: '15m',
        strategyVersionId: validUlid,
        startUtcMs: 1765470000000,
        endUtcMs: 1765490000000,
        currentBarIndex: 0,
        totalBars: 10,
        currentUtcMs: 1765470900000,
        status: 'ACTIVE',
        lastSnapshot: snap,
        runHash: hash64,
      }).success,
    ).toBe(true);
  });
});
