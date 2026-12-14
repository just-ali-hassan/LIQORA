// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  FEATURE_FLAGS,
  type BacktestRunDetail,
  type PaperAccount,
  type PaperFill,
  type PaperOrder,
  type PaperPosition,
  type ReplaySessionState,
  type ReplayStepSnapshot,
  type SafetyStateResponse,
  type StrategySummary,
  type SystemStatus,
} from '@liqora/contracts';
import { App } from '../App.js';

const BASELINE_STRAT_ID = '01J00000000000000000000001';
const BASELINE_VER_ID = '01J00000000000000000000002';
const CUSTOM_STRAT_ID = '01J00000000000000000000101';
const CUSTOM_VER_ID = '01J00000000000000000000102';
const RUN_ID = '01J00000000000000000000201';
const REPLAY_ID = '01J00000000000000000000301';
const ACCOUNT_ID = '01J00000000000000000000401';
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const NOW_UTC = Date.UTC(2026, 2, 10, 14, 0, 0);

function okJson(data: unknown, status = 200) {
  return new Response(
    JSON.stringify({
      ok: true,
      data,
      meta: {
        requestId: 'req_01JEZ9W8R0A7V5T4Q3N2M1K0J9',
        serverTimeUtcMs: NOW_UTC,
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function createSystemStatus(): SystemStatus {
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    emergencyStop: { engaged: false, closeOpenPositionsOnStop: false },
    watchdog: { status: 'OK', storageIntegrity: 'OK', aiStatus: 'DETERMINISTIC_ONLY' },
    feeds: {
      BTCUSDT: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: NOW_UTC },
      ETHUSDT: {
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
        asOfUtcMs: NOW_UTC,
      },
    },
    lanModeEnabled: false,
  };
}

function createSafetyState(tiltLocked = false): SafetyStateResponse {
  const base = {
    scope: 'PAPER' as const,
    emergencyStopEngaged: false,
    emergencyStopReason: null,
    emergencyStopAtUtcMs: null,
    closeOpenPositionsOnStop: false,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: '2026-03-10',
    weeklyRealizedPnl: '0.00',
    weeklyLossPct: 0,
    weeklyWindowStartUtc: '2026-03-08',
    consecutiveLosses: tiltLocked ? 3 : 0,
    tiltLocked,
    tiltLockReason: tiltLocked ? '3 consecutive losses in PAPER' : null,
    tiltCooldownUntilUtcMs: null,
    updatedUtcMs: NOW_UTC,
  };
  return {
    mode: 'SIGNAL',
    liveTradingEnabled: false,
    autoTradingGate: false,
    paper: base,
    live: { ...base, scope: 'LIVE', consecutiveLosses: 0, tiltLocked: false, tiltLockReason: null },
  };
}

function createStrategies(): StrategySummary[] {
  return [
    {
      id: BASELINE_STRAT_ID,
      slug: 'smc-ict-baseline',
      name: 'SMC-ICT Baseline',
      description: 'Default strategy',
      isDefault: true,
      isEnabled: true,
      isArchived: false,
      archivedUtcMs: null,
      activeVersionId: BASELINE_VER_ID,
      createdUtcMs: NOW_UTC - 10_000_000,
      updatedUtcMs: NOW_UTC - 10_000_000,
      activeVersion: {
        id: BASELINE_VER_ID,
        strategyId: BASELINE_STRAT_ID,
        versionNumber: 1,
        engineSchemaVersion: 1,
        params: {
          swingLookback: 5,
          atrPeriod: 14,
          bosBreak: 'body_close',
          chochBreak: 'body_close',
          minDisplacementBodyAtr: 1.5,
          minDisplacementBodyRatio: 0.65,
          minFvgAtrMultiple: 0.25,
          fvgMitigation: '50_pct_ce',
          obSelection: 'last_opposite_candle_before_displacement',
          liquidityEqualToleranceAtr: 0.1,
          maxActiveZonesPerType: 10,
          maxSetupAgeBars: 16,
        },
        paramsHash: HASH_A,
        ruleAst: {},
        strategyHash: HASH_A,
        createdUtcMs: NOW_UTC - 10_000_000,
      },
    },
    {
      id: CUSTOM_STRAT_ID,
      slug: 'london-fvg-pullback',
      name: 'London FVG Pullback',
      description: 'Custom Phase 5 strategy',
      isDefault: false,
      isEnabled: false,
      isArchived: false,
      archivedUtcMs: null,
      activeVersionId: CUSTOM_VER_ID,
      createdUtcMs: NOW_UTC - 5_000_000,
      updatedUtcMs: NOW_UTC - 5_000_000,
      activeVersion: {
        id: CUSTOM_VER_ID,
        strategyId: CUSTOM_STRAT_ID,
        versionNumber: 2,
        engineSchemaVersion: 1,
        params: {
          swingLookback: 5,
          atrPeriod: 14,
          bosBreak: 'body_close',
          chochBreak: 'body_close',
          minDisplacementBodyAtr: 1.5,
          minDisplacementBodyRatio: 0.65,
          minFvgAtrMultiple: 0.25,
          fvgMitigation: '50_pct_ce',
          obSelection: 'last_opposite_candle_before_displacement',
          liquidityEqualToleranceAtr: 0.1,
          maxActiveZonesPerType: 10,
          maxSetupAgeBars: 16,
        },
        paramsHash: HASH_B,
        ruleAst: {},
        strategyHash: HASH_B,
        createdUtcMs: NOW_UTC - 5_000_000,
      },
    },
  ];
}

function createSampleBacktestRun(): BacktestRunDetail {
  const emptyBucket = (grade: 'A+' | 'A' | 'B') => ({
    grade,
    tradeCount: grade === 'A' ? 1 : 0,
    winCount: grade === 'A' ? 1 : 0,
    lossCount: 0,
    netPnl: grade === 'A' ? '245.50' : '0.00',
    netPnlPct: grade === 'A' ? 2.46 : 0,
    winRate: grade === 'A' ? 100 : 0,
    profitFactor: grade === 'A' ? 2.5 : 0,
    avgWin: grade === 'A' ? '245.50' : '0.00',
    avgLoss: '0.00',
    avgRealizedRr: grade === 'A' ? 2.45 : 0,
    expectancy: grade === 'A' ? '245.50' : '0.00',
  });

  return {
    id: RUN_ID,
    mode: 'PAPER_SIMULATED',
    strategyId: CUSTOM_STRAT_ID,
    strategyVersionId: CUSTOM_VER_ID,
    strategyVersion: 2,
    strategyHash: HASH_B,
    provider: 'mock-seeded',
    isMock: true,
    provenance: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: NOW_UTC },
    symbol: 'BTCUSDT',
    tf: '15m',
    startUtcMs: NOW_UTC - 72 * 3_600_000,
    endUtcMs: NOW_UTC,
    datasetHash: HASH_C,
    runHash: HASH_A,
    costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
    initialBalance: '10000.00',
    engineVersion: '1.0.0',
    tradeCount: 1,
    netPnl: '245.50',
    netPnlPct: 2.46,
    winRate: 100,
    profitFactor: 2.5,
    maxDrawdownPct: 0.45,
    avgWin: '245.50',
    avgLoss: '0.00',
    avgRr: 2.45,
    gradeBreakdown: {
      'A+': emptyBucket('A+'),
      A: emptyBucket('A'),
      B: emptyBucket('B'),
    },
    status: 'COMPLETED',
    createdUtcMs: NOW_UTC,
    completedUtcMs: NOW_UTC,
    config: {
      strategyVersionId: CUSTOM_VER_ID,
      symbol: 'BTCUSDT',
      tf: '15m',
      startUtcMs: NOW_UTC - 72 * 3_600_000,
      endUtcMs: NOW_UTC,
      initialBalance: '10000.00',
      riskPerTradePct: 1.0,
      maxConcurrentPositions: 1,
      minGrade: 'B',
      qtyScale: 4,
      moneyScale: 2,
      leverage: 1,
      closeOpenAtEnd: true,
      respectTiltLock: false,
      maxDailyLossPct: 3.0,
      tiltConsecutiveLosses: 3,
      costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
    },
    metrics: {
      tradeCount: 1,
      winCount: 1,
      lossCount: 0,
      netPnl: '245.50',
      netPnlPct: 2.46,
      finalBalance: '10245.50',
      winRate: 100,
      profitFactor: 2.5,
      expectancy: '245.50',
      netR: 2.45,
      avgWin: '245.50',
      avgLoss: '0.00',
      avgRealizedRr: 2.45,
      maxDrawdownAbs: '45.00',
      maxDrawdownPct: 0.45,
      sharpeRatio: 1.8,
      sortinoRatio: 2.2,
      totalFees: '4.50',
      totalSlippage: '1.20',
      gradeBreakdown: {
        'A+': emptyBucket('A+'),
        A: emptyBucket('A'),
        B: emptyBucket('B'),
      },
    },
    equityCurve: [
      {
        barIndex: 0,
        timeUtcMs: NOW_UTC - 3_600_000,
        balance: '10000.00',
        equity: '10000.00',
        unrealizedPnl: '0.00',
        drawdownAbs: '0.00',
        drawdownPct: 0,
        openPositions: 0,
      },
      {
        barIndex: 1,
        timeUtcMs: NOW_UTC - 2_700_000,
        balance: '10000.00',
        equity: '9955.00',
        unrealizedPnl: '-45.00',
        drawdownAbs: '45.00',
        drawdownPct: 0.45,
        openPositions: 1,
      },
      {
        barIndex: 2,
        timeUtcMs: NOW_UTC - 1_800_000,
        balance: '10245.50',
        equity: '10245.50',
        unrealizedPnl: '0.00',
        drawdownAbs: '0.00',
        drawdownPct: 0,
        openPositions: 0,
      },
    ],
    trades: [
      {
        id: 'trade_01',
        tradeNumber: 1,
        backtestRunId: RUN_ID,
        side: 'BUY',
        grade: 'A',
        signalConfirmedAtUtc: NOW_UTC - 3_600_000,
        entryUtcMs: NOW_UTC - 2_700_000,
        exitUtcMs: NOW_UTC - 1_800_000,
        entryPrice: '94000.00',
        effectiveEntryPrice: '94028.20',
        slPrice: '93500.00',
        tpPrice: '95250.00',
        exitPrice: '95250.00',
        effectiveExitPrice: '95240.00',
        qty: '0.2000',
        riskAmount: '100.00',
        fees: '4.50',
        slippage: '1.20',
        grossPnl: '251.20',
        pnl: '245.50',
        realizedRr: 2.45,
        exitReason: 'TP',
        evidence: {
          setupId: 'setup_01',
          poiId: 'poi_01',
          poiKind: 'OB',
          direction: 'LONG',
          strategyHash: HASH_B,
          signalInputHash: HASH_C,
          invalidationRule: '15m close below OB low',
          invalidationPrice: '93500.00',
          plannedRrRatio: 2.5,
          rootReason: 'Bullish 4h HTF alignment + swept PDL + 15m OB entry',
          passedConfluenceCount: 5,
          totalConfluenceCount: 6,
          confluenceResults: [{ key: 'HTF_BIAS_ALIGNED', label: 'HTF Bias Aligned', passed: true }],
        },
      },
    ],
  };
}

function createReplaySnapshot(
  barIndex: number,
  totalBars: number,
  equity: string,
  hasFill = false,
): ReplayStepSnapshot {
  const closeTime = NOW_UTC - (totalBars - barIndex) * 900_000;
  const acct: PaperAccount = {
    id: ACCOUNT_ID,
    name: 'Replay Account',
    mode: 'PAPER_SIMULATED',
    baseCurrency: 'USD',
    initialBalance: '10000.00',
    currentBalance: equity,
    equity,
    unrealizedPnl: '0.00',
    realizedPnl: (Number(equity) - 10000).toFixed(2),
    usedMargin: '0.00',
    freeMargin: equity,
    openRiskAmount: '0.00',
    openRiskPct: 0,
    consecutiveLosses: 0,
    dailyRealizedPnl: '0.00',
    dailyLossPct: 0,
    dailyTradeCount: hasFill ? 1 : 0,
    dailyWindowDateUtc: '2026-03-10',
    tiltLocked: false,
    tiltLockReason: null,
    isReplay: true,
    createdUtcMs: NOW_UTC - 10_000,
    updatedUtcMs: closeTime,
  };

  return {
    sessionId: REPLAY_ID,
    mode: 'PAPER_SIMULATED',
    provenance: { source: 'mock-seeded', isMock: true, feedState: 'HEALTHY', asOfUtcMs: closeTime },
    barIndex,
    totalBars,
    candle: {
      openTimeUtcMs: closeTime - 900_000,
      closeTimeUtcMs: closeTime,
      open: (94000 + barIndex * 50).toFixed(2),
      high: (94120 + barIndex * 50).toFixed(2),
      low: (93950 + barIndex * 50).toFixed(2),
      close: (94080 + barIndex * 50).toFixed(2),
      volume: '120.0000',
      isClosed: true,
    },
    evaluationNowUtc: closeTime,
    inputHash: HASH_C,
    strategyHash: HASH_A,
    ltfBias: 'BULLISH',
    htfBias: {
      overallBias: 'BULLISH',
      byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
      confirmedCount: 3,
    },
    mtfConfluence: {
      htfBias: {
        overallBias: 'BULLISH',
        byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
        confirmedCount: 3,
      },
      ltfBias: 'BULLISH',
      alignment: 'ALIGNED_BULLISH',
      alignedTimeframes: ['1D', '4h', '1h'],
      conflictingTimeframes: [],
      htfStructureCount: 3,
      htfPoiCount: 1,
      confluenceScore: 85,
    },
    overlays: [
      {
        id: `ob-${barIndex}`,
        kind: 'OB',
        label: 'Bullish OB',
        status: 'ACTIVE',
        startUtcMs: closeTime - 1_800_000,
        endUtcMs: closeTime,
        highPrice: '94050.00',
        lowPrice: '93950.00',
        isPlaceholder: false,
      },
    ],
    matchedSetups: [],
    paperAccount: acct,
    openOrders: [],
    openPositions: [],
    closedPositionsDelta: [],
    fillsDelta: hasFill
      ? [
          {
            id: 'fill_replay_1',
            orderId: 'ord_replay_1',
            positionId: 'pos_replay_1',
            symbol: 'BTCUSDT',
            side: 'BUY',
            price: '94100.00',
            qty: '0.1000',
            fee: '3.76',
            slippage: '0.94',
            isExit: false,
            filledUtcMs: closeTime,
          },
        ]
      : [],
    runHash: HASH_A,
    completed: barIndex === totalBars - 1,
  };
}

function createPaperAccount(overrides: Partial<PaperAccount> = {}): PaperAccount {
  return {
    id: ACCOUNT_ID,
    name: 'Default Paper Account',
    mode: 'PAPER_SIMULATED',
    baseCurrency: 'USD',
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
    dailyWindowDateUtc: '2026-03-10',
    tiltLocked: false,
    tiltLockReason: null,
    isReplay: false,
    createdUtcMs: NOW_UTC - 100_000,
    updatedUtcMs: NOW_UTC,
    ...overrides,
  };
}

describe('LIQORA Slice 6C Backtest, Replay & Paper Trading UI', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '#/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('activates FEATURE_FLAGS.BACKTEST_REPLAY_PAPER and replaces Phase 6 placeholders on NavRail', async () => {
    expect(FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.enabled).toBe(true);
    expect(FEATURE_FLAGS.BACKTEST_REPLAY_PAPER.plannedLabel).toBe('Phase 6');

    const user = userEvent.setup();
    render(
      <App
        disableNetworkBootstrap
        initialSystemStatus={createSystemStatus()}
        initialSafetyState={createSafetyState()}
        initialStrategies={createStrategies()}
      />,
    );

    await user.click(screen.getByTestId('nav-rail-backtest'));
    expect(screen.getByTestId('backtesting-screen')).toBeInTheDocument();
    expect(screen.getByTestId('backtest-phase-badge')).toHaveTextContent('Phase 6');
    expect(screen.getByTestId('backtest-paper-simulated-badge')).toHaveTextContent(
      'PAPER / SIMULATED',
    );

    await user.click(screen.getByTestId('nav-rail-paper'));
    expect(screen.getByTestId('paper-trading-screen')).toBeInTheDocument();
    expect(screen.getByTestId('paper-simulated-banner')).toHaveTextContent('PAPER / SIMULATED');
    expect(screen.getByTestId('paper-exec-lock-badge')).toHaveTextContent(
      'EXEC LOCKED · LIVE_TRADING_ENABLED=false',
    );
    expect(document.body.textContent).not.toMatch(/\bLIVE\b/);
  });

  it('runs a historical backtest, renders KPI cards, equity curve, trade log, and steps Bar-by-Bar Replay', async () => {
    const user = userEvent.setup();
    const sampleRun = createSampleBacktestRun();
    let runs: ReturnType<typeof createSampleBacktestRun>[] = [];
    let replayBarCursor = -1;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
            binancePublic: {
              configured: false,
              permissionScope: 'public',
              lastVerifiedUtcMs: null,
            },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'outbound', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/strategies') return okJson(createStrategies());
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds.BTCUSDT!,
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds.BTCUSDT!,
          strategyVersionId: BASELINE_VER_ID,
          evaluationNowUtc: NOW_UTC,
          inputHash: HASH_A,
          explanationMode: 'DETERMINISTIC_ONLY',
          atrLatest: '120.00',
          ltfBias: 'BULLISH',
          mtfConfluence: {
            htfBias: {
              overallBias: 'BULLISH',
              byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
              confirmedCount: 3,
            },
            ltfBias: 'BULLISH',
            alignment: 'ALIGNED_BULLISH',
            alignedTimeframes: ['1D', '4h', '1h'],
            conflictingTimeframes: [],
            htfStructureCount: 2,
            htfPoiCount: 1,
            confluenceScore: 80,
          },
          overlays: [],
          activeSignal: null,
          grades: [],
          referenceLevels: [],
        });
      }

      if (url.startsWith('/api/v1/backtests?') && method === 'GET') {
        return okJson({ mode: 'PAPER_SIMULATED', items: runs });
      }
      if (url === '/api/v1/backtests' && method === 'POST') {
        runs = [sampleRun];
        return okJson(sampleRun, 201);
      }
      if (url === `/api/v1/backtests/${RUN_ID}` && method === 'GET') {
        return okJson(sampleRun);
      }

      if (url === '/api/v1/replay/sessions' && method === 'POST') {
        replayBarCursor = -1;
        const state: ReplaySessionState = {
          id: REPLAY_ID,
          mode: 'PAPER_SIMULATED',
          provenance: createSystemStatus().feeds.BTCUSDT!,
          paperAccountId: ACCOUNT_ID,
          symbol: 'BTCUSDT',
          tf: '15m',
          strategyVersionId: CUSTOM_VER_ID,
          startUtcMs: NOW_UTC - 72 * 3_600_000,
          endUtcMs: NOW_UTC,
          currentBarIndex: -1,
          totalBars: 5,
          currentUtcMs: null,
          status: 'ACTIVE',
          lastSnapshot: null,
          runHash: HASH_A,
        };
        return okJson(state, 201);
      }

      if (url === `/api/v1/replay/sessions/${REPLAY_ID}/step` && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { steps?: number };
        const steps = body.steps ?? 1;
        const snapshots: ReplayStepSnapshot[] = [];
        for (let i = 0; i < steps && replayBarCursor < 4; i += 1) {
          replayBarCursor += 1;
          const isTradeBar = replayBarCursor === 3;
          snapshots.push(
            createReplaySnapshot(
              replayBarCursor,
              5,
              replayBarCursor >= 3 ? '10125.00' : '10000.00',
              isTradeBar,
            ),
          );
        }
        const latest = snapshots[snapshots.length - 1]!;
        const state: ReplaySessionState = {
          id: REPLAY_ID,
          mode: 'PAPER_SIMULATED',
          provenance: latest.provenance!,
          paperAccountId: ACCOUNT_ID,
          symbol: 'BTCUSDT',
          tf: '15m',
          strategyVersionId: CUSTOM_VER_ID,
          startUtcMs: NOW_UTC - 72 * 3_600_000,
          endUtcMs: NOW_UTC,
          currentBarIndex: latest.barIndex,
          totalBars: 5,
          currentUtcMs: latest.evaluationNowUtc,
          status: latest.completed ? 'COMPLETED' : 'ACTIVE',
          lastSnapshot: latest,
          runHash: HASH_A,
        };
        return okJson({
          mode: 'PAPER_SIMULATED',
          provenance: latest.provenance!,
          session: state,
          snapshots,
          latestSnapshot: latest,
        });
      }

      return okJson({});
    });

    render(<App initialScreen="backtest" />);
    await waitFor(() => expect(screen.getByTestId('backtesting-screen')).toBeInTheDocument());

    // Select custom Phase 5 strategy & run backtest
    await waitFor(() =>
      expect(screen.getByTestId('bt-strategy-select').querySelectorAll('option').length).toBe(2),
    );
    await user.selectOptions(screen.getByTestId('bt-strategy-select'), CUSTOM_STRAT_ID);
    await user.click(screen.getByTestId('run-backtest-btn'));

    expect(await screen.findByTestId('kpi-total-trades')).toHaveTextContent('1');
    expect(screen.getByTestId('kpi-win-rate')).toHaveTextContent('100.0%');
    expect(screen.getByTestId('kpi-profit-factor')).toHaveTextContent('2.50');
    expect(screen.getByTestId('kpi-expectancy')).toHaveTextContent('+$245.50');
    expect(screen.getByTestId('kpi-net-pnl')).toHaveTextContent('+$245.50');
    expect(screen.getByTestId('kpi-max-drawdown')).toHaveTextContent('-0.45%');
    expect(screen.getByTestId('backtest-equity-curve')).toBeInTheDocument();
    expect(screen.getByTestId('backtest-run-hash')).toHaveTextContent('aaaaaaaa');
    expect(screen.getByTestId('backtest-trade-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('backtest-trade-evidence')).toHaveTextContent(
      'Swept PDL'.toLowerCase().length ? 'Bullish 4h HTF alignment' : '',
    );

    // Switch to Bar-by-Bar Replay & step forward, backward, and jump to next trade
    await user.click(screen.getByTestId('backtest-tab-replay'));
    await user.click(screen.getByTestId('replay-start-btn'));

    expect(await screen.findByTestId('replay-bar-counter')).toHaveTextContent('Bar 1 / 5');
    expect(screen.getByTestId('replay-confirmed-overlays-count')).toHaveTextContent(
      'Confirmed SMC Overlays: 1',
    );

    await user.click(screen.getByTestId('replay-step-forward-btn'));
    expect(await screen.findByTestId('replay-bar-counter')).toHaveTextContent('Bar 2 / 5');

    await user.click(screen.getByTestId('replay-step-back-btn'));
    expect(await screen.findByTestId('replay-bar-counter')).toHaveTextContent('Bar 1 / 5');

    await user.click(screen.getByTestId('replay-next-trade-btn'));
    expect(await screen.findByTestId('replay-bar-counter')).toHaveTextContent('Bar 4 / 5');
    expect(screen.getByTestId('replay-equity-value')).toHaveTextContent('$10125.00');
  });

  it('supports Paper Trading order preview, placement, cancel/close, and explicit reset confirmation', async () => {
    const user = userEvent.setup();
    let account = createPaperAccount();
    let orders: PaperOrder[] = [];
    let positions: PaperPosition[] = [];
    let fills: PaperFill[] = [];
    let seenIdempotencyHeader = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url === '/api/v1/system/status') return okJson(createSystemStatus());
      if (url === '/api/v1/safety/state') return okJson(createSafetyState());
      if (url === '/api/v1/settings') {
        return okJson({
          settings: DEFAULT_SETTINGS,
          providers: {
            gemini: { configured: false, permissionScope: 'none', lastVerifiedUtcMs: null },
            ollama: { configured: false, permissionScope: 'local', lastVerifiedUtcMs: null },
            binancePublic: {
              configured: false,
              permissionScope: 'public',
              lastVerifiedUtcMs: null,
            },
            exnessMt5: { configured: false, permissionScope: 'disabled', lastVerifiedUtcMs: null },
            telegram: { configured: false, permissionScope: 'outbound', lastVerifiedUtcMs: null },
          },
        });
      }
      if (url === '/api/v1/watchlist') return okJson([]);
      if (url === '/api/v1/strategies') return okJson(createStrategies());
      if (url.startsWith('/api/v1/market/candles')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds.BTCUSDT!,
          candles: [],
        });
      }
      if (url.startsWith('/api/v1/analysis/latest')) {
        return okJson({
          symbol: 'BTCUSDT',
          tf: '15m',
          provenance: createSystemStatus().feeds.BTCUSDT!,
          strategyVersionId: BASELINE_VER_ID,
          evaluationNowUtc: NOW_UTC,
          inputHash: HASH_A,
          explanationMode: 'DETERMINISTIC_ONLY',
          atrLatest: '120.00',
          ltfBias: 'BULLISH',
          mtfConfluence: {
            htfBias: {
              overallBias: 'BULLISH',
              byTimeframe: { '1D': 'BULLISH', '4h': 'BULLISH', '1h': 'BULLISH' },
              confirmedCount: 3,
            },
            ltfBias: 'BULLISH',
            alignment: 'ALIGNED_BULLISH',
            alignedTimeframes: ['1D', '4h', '1h'],
            conflictingTimeframes: [],
            htfStructureCount: 2,
            htfPoiCount: 1,
            confluenceScore: 80,
          },
          overlays: [],
          activeSignal: null,
          grades: [],
          referenceLevels: [],
        });
      }

      if (url === '/api/v1/paper/account' && method === 'GET') {
        return okJson({
          ...account,
          resetHistory: [],
          riskState: createSafetyState().paper,
        });
      }
      if (url.startsWith('/api/v1/paper/orders') && method === 'GET') {
        return okJson({ mode: 'PAPER_SIMULATED', items: orders });
      }
      if (url.startsWith('/api/v1/paper/positions') && method === 'GET') {
        return okJson({ mode: 'PAPER_SIMULATED', items: positions });
      }
      if (url.startsWith('/api/v1/paper/fills') && method === 'GET') {
        return okJson({ mode: 'PAPER_SIMULATED', items: fills });
      }

      if (url === '/api/v1/risk/preview' && method === 'POST') {
        return okJson({
          scope: 'PAPER',
          mode: 'PAPER_SIMULATED',
          decision: 'APPROVED',
          recommendedQty: '0.1050',
          riskAmount: '98.70',
          riskPct: 0.99,
          projectedOpenRiskPct: 0.99,
          rrRatio: 2.5,
          checks: [{ rule: 'MAX_RISK_PER_TRADE', passed: true, actual: '0.99%', limit: '1.0%' }],
        });
      }

      if (url === '/api/v1/paper/orders' && method === 'POST') {
        const hdrs = new Headers(init?.headers);
        seenIdempotencyHeader = hdrs.get('Idempotency-Key') ?? '';
        const body = JSON.parse(String(init?.body)) as { orderType: 'MARKET' | 'LIMIT' | 'STOP' };
        const isLimit = body.orderType === 'LIMIT';
        const ordId = isLimit ? '01J00000000000000000000602' : '01J00000000000000000000601';
        const order: PaperOrder = {
          id: ordId,
          accountId: ACCOUNT_ID,
          clientOrderId: seenIdempotencyHeader as `lq-${string}`,
          signalId: null,
          strategyVersionId: BASELINE_VER_ID,
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: body.orderType,
          qty: '0.1050',
          entryPrice: '94000.00',
          slPrice: '93060.00',
          tpPrice: '96350.00',
          invalidationPrice: null,
          status: isLimit ? 'PENDING' : 'FILLED',
          sourceContext: 'PAPER',
          filledQty: isLimit ? '0.0000' : '0.1050',
          avgFillPrice: isLimit ? null : '94028.20',
          rejectReason: null,
          createdUtcMs: NOW_UTC,
          updatedUtcMs: NOW_UTC,
        };
        orders = [order, ...orders];
        let createdPos: PaperPosition | null = null;
        let createdFill: PaperFill | null = null;
        if (!isLimit) {
          createdPos = {
            id: '01J00000000000000000000701',
            accountId: ACCOUNT_ID,
            entryOrderId: ordId,
            symbol: 'BTCUSDT',
            side: 'LONG',
            qty: '0.1050',
            avgEntryPrice: '94028.20',
            slPrice: '93060.00',
            tpPrice: '96350.00',
            invalidationPrice: null,
            riskAmount: '98.70',
            riskPct: 0.99,
            marginUsed: '9872.96',
            unrealizedPnl: '0.00',
            realizedPnl: '0.00',
            feesPaid: '3.95',
            slippagePaid: '0.99',
            status: 'OPEN',
            closeReason: null,
            exitPrice: null,
            realizedRr: null,
            openedUtcMs: NOW_UTC,
            closedUtcMs: null,
          };
          createdFill = {
            id: '01J00000000000000000000801',
            orderId: ordId,
            positionId: createdPos.id,
            symbol: 'BTCUSDT',
            side: 'BUY',
            price: '94028.20',
            qty: '0.1050',
            fee: '3.95',
            slippage: '0.99',
            isExit: false,
            filledUtcMs: NOW_UTC,
          };
          positions = [createdPos, ...positions];
          fills = [createdFill, ...fills];
        }
        return okJson(
          {
            mode: 'PAPER_SIMULATED',
            idempotentReplay: false,
            order,
            position: createdPos,
            fill: createdFill,
            account,
            provenance: createSystemStatus().feeds.BTCUSDT!,
          },
          201,
        );
      }

      if (url === '/api/v1/paper/orders/01J00000000000000000000602' && method === 'DELETE') {
        orders = orders.map((o) =>
          o.id === '01J00000000000000000000602' ? { ...o, status: 'CANCELLED' as const } : o,
        );
        return okJson({ mode: 'PAPER_SIMULATED', order: orders[0]!, account });
      }

      if (url === '/api/v1/paper/positions/01J00000000000000000000701/close' && method === 'POST') {
        const closed = {
          ...positions[0]!,
          status: 'CLOSED' as const,
          closeReason: 'MANUAL' as const,
          exitPrice: '94500.00',
          realizedPnl: '45.00',
        };
        positions = [closed];
        account = createPaperAccount({
          currentBalance: '10045.00',
          equity: '10045.00',
          realizedPnl: '45.00',
        });
        return okJson({
          mode: 'PAPER_SIMULATED',
          position: closed,
          fill: {
            id: '01J00000000000000000000802',
            orderId: '01J00000000000000000000601',
            positionId: closed.id,
            symbol: 'BTCUSDT',
            side: 'SELL',
            price: '94500.00',
            qty: '0.1050',
            fee: '3.97',
            slippage: '0.99',
            isExit: true,
            filledUtcMs: NOW_UTC + 1000,
          },
          account,
        });
      }

      if (url === '/api/v1/paper/account/reset' && method === 'POST') {
        account = createPaperAccount({
          initialBalance: '25000.00',
          currentBalance: '25000.00',
          equity: '25000.00',
          freeMargin: '25000.00',
        });
        orders = [];
        positions = [];
        fills = [];
        return okJson({
          ...account,
          resetHistory: [],
          riskState: createSafetyState().paper,
        });
      }

      return okJson({});
    });

    render(<App initialScreen="paper" />);
    await waitFor(() => expect(screen.getByTestId('paper-trading-screen')).toBeInTheDocument());

    // Preview Risk
    await user.click(screen.getByTestId('paper-preview-risk-btn'));
    expect(await screen.findByTestId('paper-risk-preview-card')).toHaveTextContent('APPROVED');

    // Submit MARKET order -> creates open position + fill
    await user.click(screen.getByTestId('paper-submit-order-btn'));
    await waitFor(() =>
      expect(
        screen.getByTestId('paper-position-row-01J00000000000000000000701'),
      ).toBeInTheDocument(),
    );
    expect(seenIdempotencyHeader).toMatch(/^lq-[0-9A-HJKMNP-TV-Z]{26}$/);

    // Submit LIMIT order -> working order with Cancel button
    await user.click(screen.getByTestId('paper-type-LIMIT'));
    await user.click(screen.getByTestId('paper-submit-order-btn'));
    expect(
      await screen.findByTestId('cancel-paper-order-01J00000000000000000000602'),
    ).toBeInTheDocument();

    // Cancel working order
    await user.click(screen.getByTestId('cancel-paper-order-01J00000000000000000000602'));
    await waitFor(() =>
      expect(
        screen.queryByTestId('cancel-paper-order-01J00000000000000000000602'),
      ).not.toBeInTheDocument(),
    );

    // Close open position
    await user.click(screen.getByTestId('close-paper-position-01J00000000000000000000701'));
    await waitFor(() =>
      expect(screen.getByTestId('paper-kpi-balance')).toHaveTextContent('$10045.00'),
    );

    // Reset Paper Account via confirmation modal
    await user.click(screen.getByTestId('paper-reset-account-btn'));
    expect(screen.getByTestId('paper-reset-dialog')).toBeInTheDocument();
    await user.clear(screen.getByTestId('paper-reset-balance-input'));
    await user.type(screen.getByTestId('paper-reset-balance-input'), '25000.00');
    await user.click(screen.getByTestId('paper-reset-confirm-btn'));

    await waitFor(() =>
      expect(screen.getByTestId('paper-kpi-balance')).toHaveTextContent('$25000.00'),
    );
    expect(document.body.textContent).not.toMatch(/\bLIVE\b/);
  });
});
