import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BACKTEST_ENGINE_VERSION,
  BacktestConfigSchema,
  type BacktestResult,
  type ReplayStepSnapshot,
} from '@liqora/contracts';
import {
  BASELINE_STRATEGY_ID,
  BASELINE_STRATEGY_VERSION_ID,
  DEFAULT_PAPER_ACCOUNT_ID,
  PaperTradingRepoError,
  bootStorage,
} from '../index.js';

const TEMP_DIRS: string[] = [];

function createTmpDbPath(name: string): string {
  const dir = path.resolve(process.cwd(), '.tmp', 'test-storage-phase6');
  fs.mkdirSync(dir, { recursive: true });
  TEMP_DIRS.push(dir);
  return path.join(dir, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
}

afterAll(() => {
  for (const dir of TEMP_DIRS) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeSampleBacktestResult(overrides: Partial<BacktestResult> = {}): BacktestResult {
  const hashA = 'a'.repeat(64);
  const hashB = 'b'.repeat(64);
  const hashC = 'c'.repeat(64);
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

  return {
    engineVersion: BACKTEST_ENGINE_VERSION,
    strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
    strategyHash: hashA,
    datasetHash: hashB,
    runHash: hashC,
    symbol: 'BTCUSDT',
    tf: '15m',
    startUtcMs: 1765470000000,
    endUtcMs: 1765490000000,
    initialBalance: '10000.00',
    costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
    barsEvaluated: 20,
    status: 'COMPLETED',
    metrics: {
      tradeCount: 2,
      winCount: 1,
      lossCount: 1,
      netPnl: '125.00',
      netPnlPct: 1.25,
      finalBalance: '10125.00',
      winRate: 50,
      profitFactor: 2.25,
      expectancy: '62.50',
      netR: 1.25,
      avgWin: '225.00',
      avgLoss: '100.00',
      avgRealizedRr: 1.25,
      maxDrawdownAbs: '100.00',
      maxDrawdownPct: 1.0,
      sharpeRatio: 1.1,
      sortinoRatio: 1.5,
      totalFees: '8.00',
      totalSlippage: '4.00',
      gradeBreakdown: {
        'A+': {
          ...emptyBucket('A+'),
          tradeCount: 1,
          winCount: 1,
          netPnl: '225.00',
          netPnlPct: 2.25,
          winRate: 100,
          profitFactor: 999.99,
          avgWin: '225.00',
          avgRealizedRr: 2.25,
          expectancy: '225.00',
        },
        A: emptyBucket('A'),
        B: {
          ...emptyBucket('B'),
          tradeCount: 1,
          lossCount: 1,
          netPnl: '-100.00',
          netPnlPct: -1.0,
          winRate: 0,
          avgLoss: '100.00',
          avgRealizedRr: -1.0,
          expectancy: '-100.00',
        },
      },
    },
    equityCurve: [
      {
        barIndex: 0,
        timeUtcMs: 1765470900000,
        balance: '10000.00',
        equity: '10000.00',
        unrealizedPnl: '0.00',
        drawdownAbs: '0.00',
        drawdownPct: 0,
        openPositions: 0,
      },
      {
        barIndex: 1,
        timeUtcMs: 1765471800000,
        balance: '10125.00',
        equity: '10125.00',
        unrealizedPnl: '0.00',
        drawdownAbs: '0.00',
        drawdownPct: 0,
        openPositions: 0,
      },
    ],
    trades: [
      {
        id: '01BT0000000000000000000001',
        tradeNumber: 1,
        side: 'BUY',
        grade: 'A+',
        signalConfirmedAtUtc: 1765470900000,
        entryUtcMs: 1765471800000,
        exitUtcMs: 1765472700000,
        entryPrice: '94000.00',
        effectiveEntryPrice: '94018.80',
        slPrice: '93500.00',
        tpPrice: '95250.00',
        exitPrice: '95250.00',
        effectiveExitPrice: '95230.95',
        qty: '0.2000',
        riskAmount: '100.00',
        fees: '4.00',
        slippage: '2.00',
        grossPnl: '231.00',
        pnl: '225.00',
        realizedRr: 2.25,
        exitReason: 'TP',
        evidence: {
          setupId: 'setup-1',
          poiId: 'poi-1',
          poiKind: 'OB',
          direction: 'LONG',
          strategyHash: hashA,
          signalInputHash: hashB,
          invalidationRule: 'POI_DISTAL',
          invalidationPrice: '93480.00',
          plannedRrRatio: 2.5,
          rootReason: 'All gates passed',
          passedConfluenceCount: 2,
          totalConfluenceCount: 2,
          confluenceResults: [{ key: 'ACTIVE_KILLZONE', label: 'NY AM', passed: true }],
        },
      },
      {
        id: '01BT0000000000000000000002',
        tradeNumber: 2,
        side: 'SELL',
        grade: 'B',
        signalConfirmedAtUtc: 1765473600000,
        entryUtcMs: 1765474500000,
        exitUtcMs: 1765475400000,
        entryPrice: '95000.00',
        effectiveEntryPrice: '94981.00',
        slPrice: '95500.00',
        tpPrice: '93500.00',
        exitPrice: '95500.00',
        effectiveExitPrice: '95519.00',
        qty: '0.2000',
        riskAmount: '100.00',
        fees: '4.00',
        slippage: '2.00',
        grossPnl: '-94.00',
        pnl: '-100.00',
        realizedRr: -1.0,
        exitReason: 'SL',
        evidence: {
          setupId: 'setup-2',
          poiId: 'poi-2',
          poiKind: 'FVG',
          direction: 'SHORT',
          strategyHash: hashA,
          signalInputHash: hashB,
          invalidationRule: 'POI_DISTAL',
          invalidationPrice: '95520.00',
          plannedRrRatio: 3.0,
          rootReason: 'Root passed',
          passedConfluenceCount: 1,
          totalConfluenceCount: 2,
          confluenceResults: [{ key: 'ACTIVE_KILLZONE', label: 'NY AM', passed: false }],
        },
      },
    ],
    ...overrides,
  };
}

describe('@liqora/storage Phase 6B BacktestRepo & PaperTradingRepo', () => {
  it('persists and queries backtest runs, trades, cursor pagination, and hash-chained audit events', async () => {
    let now = 1765500000000;
    const runtime = await bootStorage({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.bootStatus.quickCheck).toBe('ok');
      expect(runtime.bootStatus.auditVerification.valid).toBe(true);

      const cfg = BacktestConfigSchema.parse({
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: 1765470000000,
        endUtcMs: 1765490000000,
      });

      const run1 = runtime.repos.backtests.saveBacktestRun({
        strategyId: BASELINE_STRATEGY_ID,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        strategyVersion: 1,
        strategyHash: 'a'.repeat(64),
        provider: 'mock-seeded',
        isMock: true,
        feedState: 'HEALTHY',
        config: cfg,
        result: makeSampleBacktestResult(),
        audit: { source: 'test:backtest', correlationId: 'corr-bt-1' },
      });

      expect(run1.mode).toBe('PAPER_SIMULATED');
      expect(run1.strategyId).toBe(BASELINE_STRATEGY_ID);
      expect(run1.strategyVersion).toBe(1);
      expect(run1.isMock).toBe(true);
      expect(run1.provenance.source).toBe('mock-seeded');
      expect(run1.trades).toHaveLength(2);
      expect(run1.equityCurve).toHaveLength(2);

      // Save second run with same deterministic input trade IDs -> must NOT collide on PK
      now += 1000;
      const run2 = runtime.repos.backtests.saveBacktestRun({
        strategyId: BASELINE_STRATEGY_ID,
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        strategyVersion: 1,
        strategyHash: 'a'.repeat(64),
        provider: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        config: { ...cfg, symbol: 'ETHUSDT', tf: '1h' },
        result: makeSampleBacktestResult({ symbol: 'ETHUSDT', tf: '1h' }),
        audit: { source: 'test:backtest', correlationId: 'corr-bt-2' },
      });

      expect(run2.id).not.toBe(run1.id);
      expect(run2.isMock).toBe(false);
      expect(run2.provenance.source).toBe('binance-public');

      // Cursor pagination over runs
      const page1 = runtime.repos.backtests.listBacktestRuns({ limit: 1 });
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]?.id).toBe(run2.id);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = runtime.repos.backtests.listBacktestRuns({
        limit: 1,
        cursor: page1.nextCursor!,
      });
      expect(page2.items).toHaveLength(1);
      expect(page2.items[0]?.id).toBe(run1.id);
      expect(page2.nextCursor).toBeNull();

      // Filtered query
      const btcRuns = runtime.repos.backtests.listBacktestRuns({ symbol: 'BTCUSDT', tf: '15m' });
      expect(btcRuns.items).toHaveLength(1);
      expect(btcRuns.items[0]?.id).toBe(run1.id);

      // Cursor pagination & grade filter over trades
      const tradesP1 = runtime.repos.backtests.listBacktestTrades(run1.id, { limit: 1 });
      expect(tradesP1?.items).toHaveLength(1);
      expect(tradesP1?.items[0]?.grade).toBe('A+');
      expect(tradesP1?.nextCursor).toBe('1');

      const tradesP2 = runtime.repos.backtests.listBacktestTrades(run1.id, {
        limit: 1,
        cursor: tradesP1!.nextCursor!,
      });
      expect(tradesP2?.items).toHaveLength(1);
      expect(tradesP2?.items[0]?.grade).toBe('B');
      expect(tradesP2?.nextCursor).toBeNull();

      const onlyAPlus = runtime.repos.backtests.listBacktestTrades(run1.id, { grade: 'A+' });
      expect(onlyAPlus?.items).toHaveLength(1);

      const verify = runtime.repos.audit.verifyHashChain();
      expect(verify.valid).toBe(true);
      expect(verify.checkedRows).toBe(2);
    } finally {
      runtime.close();
    }
  });

  it('manages PAPER_SIMULATED order/position/fill lifecycle, reset isolation, replay isolation & WAL durability', async () => {
    let now = 1765500000000;
    const dbPath = createTmpDbPath('paper-lifecycle');
    const runtime = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => now },
    });

    try {
      expect(runtime.journalMode.toLowerCase()).toBe('wal');

      const initialAccount = runtime.repos.paper.getDefaultAccountDetail();
      expect(initialAccount.id).toBe(DEFAULT_PAPER_ACCOUNT_ID);
      expect(initialAccount.mode).toBe('PAPER_SIMULATED');
      expect(initialAccount.initialBalance).toBe('10000.00');
      expect(initialAccount.isReplay).toBe(false);
      expect(initialAccount.resetHistory).toHaveLength(0);

      // 1. Place a PENDING LIMIT order
      now += 1000;
      const pendingPlaced = runtime.repos.paper.commitOrderPlacement({
        account: {
          ...initialAccount,
          updatedUtcMs: now,
        },
        order: {
          id: 'placeholder',
          accountId: initialAccount.id,
          clientOrderId: 'lq-01J00000000000000000000001',
          signalId: null,
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '0.2000',
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '95250.00',
          invalidationPrice: null,
          status: 'PENDING',
          sourceContext: 'PAPER',
          filledQty: '0.0000',
          avgFillPrice: null,
          rejectReason: null,
          createdUtcMs: now,
          updatedUtcMs: now,
        },
        payloadHash: 'd'.repeat(64),
        position: null,
        fill: null,
        riskSummary: {
          decision: 'APPROVED',
          riskAmount: '100.00',
          riskPct: 1.0,
          projectedOpenRiskPct: 1.0,
          rrRatio: 2.5,
        },
        audit: { source: 'test:paper' },
      });

      expect(pendingPlaced.order.status).toBe('PENDING');
      expect(runtime.repos.paper.hasActiveOrdersOrPositionsForSymbol('BTCUSDT')).toBe(true);

      // Idempotency lookup
      const found = runtime.repos.paper.findOrderByClientOrderId('lq-01J00000000000000000000001');
      expect(found?.order.id).toBe(pendingPlaced.order.id);
      expect(found?.payloadHash).toBe('d'.repeat(64));

      // Cancel PENDING order
      now += 1000;
      const cancelled = runtime.repos.paper.commitOrderCancel({
        accountId: initialAccount.id,
        order: { ...pendingPlaced.order, status: 'CANCELLED', updatedUtcMs: now },
        audit: { source: 'test:paper' },
      });
      expect(cancelled.order.status).toBe('CANCELLED');
      expect(() =>
        runtime.repos.paper.commitOrderCancel({
          accountId: initialAccount.id,
          order: cancelled.order,
          audit: { source: 'test:paper' },
        }),
      ).toThrow(PaperTradingRepoError);

      // 2. Place a MARKET order with fill + open position
      now += 1000;
      const marketPlaced = runtime.repos.paper.commitOrderPlacement({
        account: {
          ...initialAccount,
          currentBalance: '9996.24',
          equity: '9996.24',
          usedMargin: '1880.38',
          freeMargin: '8115.86',
          openRiskAmount: '100.00',
          openRiskPct: 1.0,
          dailyTradeCount: 1,
          updatedUtcMs: now,
        },
        order: {
          id: 'placeholder',
          accountId: initialAccount.id,
          clientOrderId: 'lq-01J00000000000000000000002',
          signalId: null,
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'MARKET',
          qty: '0.0200',
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '95250.00',
          invalidationPrice: null,
          status: 'FILLED',
          sourceContext: 'PAPER',
          filledQty: '0.0200',
          avgFillPrice: '94018.80',
          rejectReason: null,
          createdUtcMs: now,
          updatedUtcMs: now,
        },
        payloadHash: 'e'.repeat(64),
        position: {
          id: 'placeholder',
          accountId: initialAccount.id,
          entryOrderId: 'placeholder',
          symbol: 'BTCUSDT',
          side: 'LONG',
          qty: '0.0200',
          rawEntryPrice: '94000.00',
          avgEntryPrice: '94018.80',
          slPrice: '93500.00',
          tpPrice: '95250.00',
          invalidationPrice: null,
          riskAmount: '100.00',
          riskPct: 1.0,
          marginUsed: '1880.38',
          entryFee: '3.76',
          entrySlippage: '0.38',
          unrealizedPnl: '0.00',
          realizedPnl: '0.00',
          feesPaid: '3.76',
          slippagePaid: '0.38',
          status: 'OPEN',
          closeReason: null,
          exitPrice: null,
          effectiveExitPrice: null,
          realizedRr: null,
          openedUtcMs: now,
          closedUtcMs: null,
        },
        fill: {
          id: 'placeholder',
          orderId: 'placeholder',
          positionId: 'placeholder',
          symbol: 'BTCUSDT',
          side: 'BUY',
          price: '94018.80',
          qty: '0.0200',
          fee: '3.76',
          slippage: '0.38',
          isExit: false,
          filledUtcMs: now,
        },
        riskSummary: {
          decision: 'APPROVED',
          riskAmount: '100.00',
          riskPct: 1.0,
          projectedOpenRiskPct: 1.0,
          rrRatio: 2.5,
        },
        audit: { source: 'test:paper' },
      });

      expect(marketPlaced.order.status).toBe('FILLED');
      expect(marketPlaced.position?.status).toBe('OPEN');
      expect(marketPlaced.fill?.isExit).toBe(false);

      // 3. Create isolated Replay session bound to is_replay = 1
      now += 1000;
      const replayAccId = '01J0000000000000000000RP01';
      const replaySessionId = '01J0000000000000000000RS01';
      const replayCfg = BacktestConfigSchema.parse({
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: 1765470000000,
        endUtcMs: 1765490000000,
      });

      const replayCreated = runtime.repos.paper.createReplaySessionRecord({
        sessionId: replaySessionId,
        paperAccount: {
          ...initialAccount,
          id: replayAccId,
          name: 'Replay BTCUSDT 15m',
          isReplay: true,
          createdUtcMs: now,
          updatedUtcMs: now,
        },
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        provider: 'mock-seeded',
        isMock: true,
        config: replayCfg,
        totalBars: 10,
        runHash: 'f'.repeat(64),
        audit: { source: 'test:replay' },
      });
      expect(replayCreated.state.paperAccountId).toBe(replayAccId);

      // Engage Emergency Stop on PAPER & modify LIVE risk_state to confirm reset isolation
      runtime.repos.riskState.engageEmergencyStop('PAPER', 'Test E-Stop isolation');
      runtime.repos.riskState.setTiltLock('LIVE', true, {
        reason: 'LIVE_ISOLATION_MARKER',
        consecutiveLosses: 2,
      });
      runtime.repos.riskState.setTiltLock('PAPER', true, {
        reason: '3_CONSECUTIVE_LOSSES',
        consecutiveLosses: 3,
      });

      // 4. Reset default paper account -> must NOT clear E-Stop, LIVE risk_state, or replay account!
      now += 1000;
      const resetDetail = runtime.repos.paper.resetDefaultAccount({
        initialBalance: '25000.00',
        reason: 'Clean paper reset test',
        audit: { source: 'test:paper-reset' },
      });

      expect(resetDetail.initialBalance).toBe('25000.00');
      expect(resetDetail.currentBalance).toBe('25000.00');
      expect(resetDetail.equity).toBe('25000.00');
      expect(resetDetail.tiltLocked).toBe(false);
      expect(resetDetail.resetHistory).toHaveLength(1);
      expect(resetDetail.resetHistory[0]?.previousBalance).toBe('9996.24');
      expect(resetDetail.resetHistory[0]?.newInitialBalance).toBe('25000.00');

      // Hydrated current epoch should have 0 open orders/positions
      const hydratedAfterReset = runtime.repos.paper.getHydratedDefaultLedger();
      expect(hydratedAfterReset.orders).toHaveLength(0);
      expect(hydratedAfterReset.positions).toHaveLength(0);
      expect(hydratedAfterReset.fills).toHaveLength(0);

      // Historical rows remain in DB closed cleanly
      const oldPositions = runtime.repos.paper.listPositions({ status: 'OPEN' });
      expect(oldPositions).toHaveLength(0);

      // Safety & Isolation checks
      const paperRisk = runtime.repos.riskState.get('PAPER');
      expect(paperRisk.emergencyStopEngaged).toBe(true); // E-Stop preserved!
      expect(paperRisk.tiltLocked).toBe(false); // Paper tilt cleared!

      const liveRisk = runtime.repos.riskState.get('LIVE');
      expect(liveRisk.tiltLocked).toBe(true);
      expect(liveRisk.tiltLockReason).toBe('LIVE_ISOLATION_MARKER');

      const replayAccAfterReset = runtime.repos.paper.getAccountById(replayAccId);
      expect(replayAccAfterReset?.initialBalance).toBe('10000.00');
      expect(replayAccAfterReset?.isReplay).toBe(true);

      // Snapshot of replay step
      now += 1000;
      const snap: ReplayStepSnapshot = {
        sessionId: replaySessionId,
        mode: 'PAPER_SIMULATED',
        provenance: {
          source: 'mock-seeded',
          isMock: true,
          feedState: 'HEALTHY',
          asOfUtcMs: now,
        },
        barIndex: 0,
        totalBars: 10,
        candle: {
          openTimeUtcMs: now - 900_000,
          closeTimeUtcMs: now,
          open: '100.00',
          high: '101.00',
          low: '99.50',
          close: '100.50',
          volume: '50.00',
          isClosed: true,
        },
        evaluationNowUtc: now,
        inputHash: 'a'.repeat(64),
        strategyHash: 'b'.repeat(64),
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
        paperAccount: { ...replayAccAfterReset!, updatedUtcMs: now },
        openOrders: [],
        openPositions: [],
        closedPositionsDelta: [],
        fillsDelta: [],
        runHash: '1'.repeat(64),
        completed: false,
      };

      const stepped = runtime.repos.paper.updateReplaySessionStep({
        sessionId: replaySessionId,
        paperAccount: { ...replayAccAfterReset!, updatedUtcMs: now },
        currentBarIndex: 0,
        status: 'ACTIVE',
        runHash: '1'.repeat(64),
        lastSnapshot: snap,
        audit: { source: 'test:replay' },
      });
      expect(stepped.state.currentBarIndex).toBe(0);
      expect(stepped.state.status).toBe('ACTIVE');

      const verify = runtime.repos.audit.verifyHashChain();
      expect(verify.valid).toBe(true);
      expect(verify.checkedRows).toBeGreaterThanOrEqual(7);
    } finally {
      runtime.close();
    }

    // Re-boot against same SQLite file to verify persistence & boot integrity check
    const rebooted = await bootStorage({
      dbPath,
      clock: { nowUtcMs: () => now + 5000 },
    });
    try {
      expect(rebooted.bootStatus.quickCheck).toBe('ok');
      expect(rebooted.bootStatus.auditVerification.valid).toBe(true);
      expect(rebooted.bootStatus.riskState.paper.emergencyStopEngaged).toBe(true);
      const reloadedAcc = rebooted.repos.paper.getDefaultAccountDetail();
      expect(reloadedAcc.initialBalance).toBe('25000.00');
      expect(reloadedAcc.resetHistory).toHaveLength(1);
    } finally {
      rebooted.close();
    }
  });
});
