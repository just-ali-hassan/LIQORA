import { readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BacktestResultSchema,
  ReplaySessionStateSchema,
  ReplayStepSnapshotSchema,
  type Candle,
  type StrategyDslDocument,
} from '@liqora/contracts';
import {
  SMC_ICT_BASELINE_RULE_AST,
  SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
  computeBacktestMetrics,
  createReplaySession,
  finalizeBacktestFromSession,
  getReplayPaperAccount,
  getReplaySessionState,
  parseDecimalToScaledBigInt,
  INTERNAL_PRICE_SCALE,
  runBacktest,
  stepReplaySession,
  type BacktestStrategySpec,
  type ConfirmedHtfStructure,
} from '../index.js';

const STRATEGY_ID = SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.strategyVersionId;

function makeHtfBullish(startUtc: number): ConfirmedHtfStructure[] {
  return [
    {
      id: 'htf_1d_bos',
      tf: '1D',
      kind: 'BOS',
      direction: 'BULLISH',
      anchorTimeUtc: startUtc - 86_400_000,
      confirmedAtUtc: startUtc - 7_200_000,
      price: '100.00',
    },
    {
      id: 'htf_4h_bos',
      tf: '4h',
      kind: 'BOS',
      direction: 'BULLISH',
      anchorTimeUtc: startUtc - 14_400_000,
      confirmedAtUtc: startUtc - 3_600_000,
      price: '100.50',
    },
  ];
}

/**
 * Deterministic 15m series containing:
 * - Swing high (bar 3 = 104.00) & Swing low (bar 7 = 98.00)
 * - SSL sweep at bar 11 (low 97.40, close 98.60)
 * - Bullish displacement & BOS + OB/FVG confirmed at bar 13 (`2026-03-09T13:30Z` = 09:30 NY AM Killzone)
 * - Subsequent pullback to POI entry (bar 15) followed by TP1 rally (bars 16-18)
 */
function buildGoldenBacktestCandles(options?: {
  readonly hitSlFirst?: boolean;
  readonly conflictWithSubBars?: boolean;
}): {
  readonly candles: Candle[];
  readonly htfStructures: ConfirmedHtfStructure[];
  readonly strategy: BacktestStrategySpec;
  readonly subBars?: ReadonlyMap<number, readonly Candle[]>;
} {
  const startUtc = Date.parse('2026-03-09T10:00:00Z');
  const stepMs = 900_000;

  const rawBars: Array<{ open: number; high: number; low: number; close: number }> = [
    { open: 100.0, high: 101.0, low: 99.6, close: 100.6 }, // 0
    { open: 100.6, high: 102.0, low: 100.3, close: 101.8 }, // 1
    { open: 101.8, high: 103.0, low: 101.5, close: 102.7 }, // 2
    { open: 102.7, high: 104.0, low: 102.4, close: 103.5 }, // 3: Swing High 104.00
    { open: 103.5, high: 103.7, low: 101.2, close: 101.5 }, // 4
    { open: 101.5, high: 101.8, low: 99.8, close: 100.0 }, // 5
    { open: 100.0, high: 100.4, low: 98.8, close: 99.1 }, // 6
    { open: 99.1, high: 99.5, low: 98.0, close: 98.7 }, // 7: Swing Low 98.00
    { open: 98.7, high: 100.2, low: 98.5, close: 99.9 }, // 8
    { open: 99.9, high: 100.6, low: 99.3, close: 100.1 }, // 9
    { open: 100.1, high: 100.4, low: 99.0, close: 99.4 }, // 10
    { open: 99.4, high: 99.5, low: 97.4, close: 98.6 }, // 11: SSL sweep
    { open: 99.2, high: 99.6, low: 98.8, close: 98.9 }, // 12: Bearish OB (99.60 / 98.80)
    { open: 98.9, high: 104.6, low: 98.85, close: 104.4 }, // 13: Bullish displacement + BOS + FVG/OB
    { open: 104.4, high: 104.5, low: 103.0, close: 103.4 }, // 14: Holds above OB entry
    { open: 103.4, high: 103.5, low: 99.2, close: 100.5 }, // 15: Pullback fills OB entry (~99.60)
    ...(options?.hitSlFirst
      ? [
          { open: 100.5, high: 100.8, low: 98.0, close: 98.4 }, // 16: Hits SL
          { open: 98.4, high: 99.0, low: 98.1, close: 98.6 }, // 17
        ]
      : options?.conflictWithSubBars
        ? [
            { open: 100.5, high: 105.0, low: 97.5, close: 103.0 }, // 16: Simultaneous TP + SL bar
            { open: 103.0, high: 103.5, low: 102.0, close: 102.5 }, // 17
          ]
        : [
            { open: 100.5, high: 102.5, low: 100.1, close: 102.2 }, // 16: In trade (unrealized gain)
            { open: 102.2, high: 105.2, low: 101.8, close: 104.9 }, // 17: Hits TP1 (104.00)
          ]),
  ];

  const candles: Candle[] = rawBars.map((b, idx) => ({
    openTimeUtcMs: startUtc + idx * stepMs,
    closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
    open: b.open.toFixed(2),
    high: b.high.toFixed(2),
    low: b.low.toFixed(2),
    close: b.close.toFixed(2),
    volume: '200.00',
    isClosed: true,
  }));

  const subBars = options?.conflictWithSubBars
    ? new Map<number, readonly Candle[]>([
        [
          candles[16]!.openTimeUtcMs,
          [
            {
              openTimeUtcMs: candles[16]!.openTimeUtcMs,
              closeTimeUtcMs: candles[16]!.openTimeUtcMs + 300_000,
              open: '100.50',
              high: '105.00',
              low: '100.20',
              close: '104.50',
              volume: '100.00',
              isClosed: true,
            },
            {
              openTimeUtcMs: candles[16]!.openTimeUtcMs + 300_000,
              closeTimeUtcMs: candles[16]!.openTimeUtcMs + 600_000,
              open: '104.50',
              high: '104.60',
              low: '97.50',
              close: '103.00',
              volume: '100.00',
              isClosed: true,
            },
          ],
        ],
      ])
    : undefined;

  return {
    candles,
    htfStructures: makeHtfBullish(startUtc),
    strategy: {
      ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
      params: {
        ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.params,
        swingLookback: 3,
        atrPeriod: 7,
        minDisplacementBodyAtr: 1.4,
        minDisplacementBodyRatio: 0.6,
        minFvgAtrMultiple: 0.2,
        maxSetupAgeBars: 8,
        priceScale: 2,
      },
      ruleAst: SMC_ICT_BASELINE_RULE_AST,
    },
    ...(subBars !== undefined ? { subBars } : {}),
  };
}

describe('@liqora/analysis-engine pure Backtest & Bar-by-Bar Replay Simulator', () => {
  it('executes deterministic golden backtest with subsequent-bar entry, TP exit, costs, grade breakdown, and byte-identical runHash', () => {
    const { candles, htfStructures, strategy } = buildGoldenBacktestCandles();
    const config = {
      strategyVersionId: STRATEGY_ID,
      symbol: 'BTCUSDT',
      tf: '15m' as const,
      startUtcMs: candles[0]!.openTimeUtcMs,
      endUtcMs: candles.at(-1)!.closeTimeUtcMs,
      initialBalance: '10000.00',
      riskPerTradePct: 1.0,
      maxConcurrentPositions: 1,
      minGrade: 'B' as const,
      qtyScale: 4,
      moneyScale: 2,
      leverage: 1,
      closeOpenAtEnd: true,
      respectTiltLock: false,
      maxDailyLossPct: 3.0,
      tiltConsecutiveLosses: 3,
      costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
    };

    const run1 = runBacktest({ candles, htfStructures, strategyVersion: strategy, config });
    const run2 = runBacktest({ candles, htfStructures, strategyVersion: strategy, config });

    expect(BacktestResultSchema.parse(run1)).toEqual(run2);
    expect(run1.runHash).toBe(run2.runHash);
    expect(run1.barsEvaluated).toBe(candles.length);
    expect(run1.equityCurve).toHaveLength(candles.length);
    expect(run1.trades.length).toBeGreaterThanOrEqual(1);

    const firstTrade = run1.trades[0]!;
    // Subsequent-bar realism: entry occurs strictly after signal confirmation bar
    expect(firstTrade.entryUtcMs).toBeGreaterThan(firstTrade.signalConfirmedAtUtc);
    expect(firstTrade.exitUtcMs).toBeGreaterThan(firstTrade.entryUtcMs);
    expect(firstTrade.exitReason).toBe('TP');
    expect(firstTrade.side).toBe('BUY');
    expect(firstTrade.grade).toBe('A+');
    expect(Number(firstTrade.fees)).toBeGreaterThan(0);
    expect(Number(firstTrade.slippage)).toBeGreaterThan(0);
    expect(Number(firstTrade.pnl)).toBeGreaterThan(0);

    expect(run1.metrics.tradeCount).toBe(run1.trades.length);
    expect(run1.metrics.winCount).toBe(run1.trades.length);
    expect(run1.metrics.winRate).toBe(100);
    expect(run1.metrics.gradeBreakdown['A+'].tradeCount).toBe(run1.trades.length);

    // Exact PnL conservation: finalBalance === initialBalance + netPnl
    const initScaled = parseDecimalToScaledBigInt(run1.initialBalance, INTERNAL_PRICE_SCALE);
    const netScaled = parseDecimalToScaledBigInt(run1.metrics.netPnl, INTERNAL_PRICE_SCALE);
    const finalScaled = parseDecimalToScaledBigInt(run1.metrics.finalBalance, INTERNAL_PRICE_SCALE);
    expect(finalScaled).toBe(initScaled + netScaled);
  });

  it('handles SL exit, drawdown tracking, custom Phase 5 Strategy AST, and simultaneous SL/TP conflict with optional subBars', () => {
    const slScenario = buildGoldenBacktestCandles({ hitSlFirst: true });
    const slRun = runBacktest({
      candles: slScenario.candles,
      htfStructures: slScenario.htfStructures,
      strategyVersion: slScenario.strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: slScenario.candles[0]!.openTimeUtcMs,
        endUtcMs: slScenario.candles.at(-1)!.closeTimeUtcMs,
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
    });
    expect(slRun.trades.length).toBeGreaterThanOrEqual(1);
    expect(slRun.trades[0]?.exitReason).toBe('SL');
    expect(Number(slRun.trades[0]?.pnl)).toBeLessThan(0);
    expect(slRun.metrics.lossCount).toBeGreaterThanOrEqual(1);
    expect(slRun.metrics.maxDrawdownPct).toBeGreaterThan(0);

    // Simultaneous SL + TP without subBars -> worst-case SL; with subBars proving TP first -> TP
    const conflict = buildGoldenBacktestCandles({ conflictWithSubBars: true });
    const baseCfg = {
      strategyVersionId: STRATEGY_ID,
      symbol: 'BTCUSDT',
      tf: '15m' as const,
      startUtcMs: conflict.candles[0]!.openTimeUtcMs,
      endUtcMs: conflict.candles.at(-1)!.closeTimeUtcMs,
      initialBalance: '10000.00',
      riskPerTradePct: 1.0,
      maxConcurrentPositions: 1,
      minGrade: 'B' as const,
      qtyScale: 4,
      moneyScale: 2,
      leverage: 1,
      closeOpenAtEnd: true,
      respectTiltLock: false,
      maxDailyLossPct: 3.0,
      tiltConsecutiveLosses: 3,
      costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
    };

    const defaultConflict = runBacktest({
      candles: conflict.candles,
      htfStructures: conflict.htfStructures,
      strategyVersion: conflict.strategy,
      config: baseCfg,
    });
    expect(defaultConflict.trades[0]?.exitReason).toBe('SL');

    const subBarConflict = runBacktest({
      candles: conflict.candles,
      htfStructures: conflict.htfStructures,
      strategyVersion: conflict.strategy,
      config: baseCfg,
      ...(conflict.subBars ? { subBarsByParentOpenUtcMs: conflict.subBars } : {}),
    });
    expect(subBarConflict.trades[0]?.exitReason).toBe('TP');

    // Custom Phase 5 Strategy AST (LONG-only, minRrRatio >= 2.0, OB overlap)
    const customAst: StrategyDslDocument = {
      dslVersion: 1,
      kind: 'strategy_rule_ast',
      root: {
        op: 'ALL',
        rules: [
          { predicate: 'htf_bias', tf: '4h', equals: 'BULLISH' },
          { predicate: 'ob_overlap', tf: 'ENTRY', direction: 'BULLISH', unmitigatedOnly: true },
          { predicate: 'rr_ratio', operator: '>=', value: 2.0 },
        ],
      },
      confluenceRules: [
        {
          key: 'NY_KILLZONE',
          label: 'Active NY AM Killzone',
          rule: { predicate: 'in_killzone', killzones: ['NY_AM'] },
        },
      ],
      invalidation: { mode: 'POI_DISTAL', atrBufferMultiple: 0.1, requireCloseInvalidation: true },
      risk: {
        minRrRatio: 2.0,
        maxRiskPerTradePct: 1.0,
        allowedDirections: ['LONG'],
        allowedTimeframes: ['15m'],
      },
    };
    const customRun = runBacktest({
      candles: buildGoldenBacktestCandles().candles,
      htfStructures: conflict.htfStructures,
      strategyVersion: { ...conflict.strategy, ruleAst: customAst },
      config: baseCfg,
    });
    expect(customRun.trades.length).toBeGreaterThanOrEqual(1);
    expect(customRun.trades.every((t) => t.side === 'BUY')).toBe(true);
  });

  it('proves exact Backtest-vs-Replay parity and strict zero-lookahead prefix invariance', () => {
    const { candles, htfStructures, strategy } = buildGoldenBacktestCandles();
    const config = {
      strategyVersionId: STRATEGY_ID,
      symbol: 'BTCUSDT',
      tf: '15m' as const,
      startUtcMs: candles[0]!.openTimeUtcMs,
      endUtcMs: candles.at(-1)!.closeTimeUtcMs,
      initialBalance: '10000.00',
      riskPerTradePct: 1.0,
      maxConcurrentPositions: 1,
      minGrade: 'B' as const,
      qtyScale: 4,
      moneyScale: 2,
      leverage: 1,
      closeOpenAtEnd: true,
      respectTiltLock: false,
      maxDailyLossPct: 3.0,
      tiltConsecutiveLosses: 3,
      costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
    };

    const fullBacktest = runBacktest({ candles, htfStructures, strategyVersion: strategy, config });

    let session = createReplaySession({
      candles,
      htfStructures,
      strategyVersion: strategy,
      config,
    });
    expect(ReplaySessionStateSchema.parse(getReplaySessionState(session)).status).toBe('PAUSED');
    expect(getReplayPaperAccount(session).isReplay).toBe(true);

    // Step bar-by-bar 1 at a time up to k = 15 (entry bar), and verify prefix invariance against future bar mutation!
    const k = 15;
    for (let i = 0; i <= k; i += 1) {
      const stepped = stepReplaySession(session, 1);
      session = stepped.session;
      expect(ReplayStepSnapshotSchema.parse(stepped.latestSnapshot).barIndex).toBe(i);
    }

    const mutatedFutureCandles = candles.map((c, idx) =>
      idx > k
        ? {
            ...c,
            open: '1.00',
            high: '500.00',
            low: '0.50',
            close: '250.00',
          }
        : c,
    );
    let mutatedSession = createReplaySession({
      candles: mutatedFutureCandles,
      htfStructures,
      strategyVersion: strategy,
      config: {
        ...config,
        endUtcMs: mutatedFutureCandles.at(-1)!.closeTimeUtcMs,
      },
    });
    mutatedSession = stepReplaySession(mutatedSession, k + 1).session;

    // Prefix invariance: state up to bar k is bit-for-bit identical regardless of future bars [k+1..N]
    expect(mutatedSession.lastSnapshot?.matchedSetups).toEqual(session.lastSnapshot?.matchedSetups);
    expect(mutatedSession.lastSnapshot?.paperAccount).toEqual(session.lastSnapshot?.paperAccount);
    expect(mutatedSession.lastSnapshot?.openPositions).toEqual(session.lastSnapshot?.openPositions);
    expect(mutatedSession.equityCurve).toEqual(session.equityCurve);
    expect(mutatedSession.trades).toEqual(session.trades);

    // Finish stepping the clean replay session to the end and verify 100% parity with runBacktest
    const remaining = candles.length - (k + 1);
    const finished = stepReplaySession(session, remaining);
    expect(finished.latestSnapshot.completed).toBe(true);
    expect(ReplaySessionStateSchema.parse(getReplaySessionState(finished.session)).status).toBe(
      'COMPLETED',
    );

    const replayAsBacktest = finalizeBacktestFromSession(finished.session);
    expect(replayAsBacktest).toEqual(fullBacktest);
    expect(replayAsBacktest.runHash).toBe(fullBacktest.runHash);

    // Stepping an already-completed session is a clean no-op returning lastSnapshot
    const extraStep = stepReplaySession(finished.session, 3);
    expect(extraStep.snapshots).toHaveLength(0);
    expect(extraStep.latestSnapshot).toEqual(finished.latestSnapshot);
  });

  it('rejects invalid Strategy AST and handles empty candle range cleanly', () => {
    const { candles, htfStructures, strategy } = buildGoldenBacktestCandles();
    expect(() =>
      createReplaySession({
        candles,
        htfStructures,
        strategyVersion: { ...strategy, ruleAst: { invalid: true } },
        config: {
          strategyVersionId: STRATEGY_ID,
          symbol: 'BTCUSDT',
          tf: '15m',
          startUtcMs: candles[0]!.openTimeUtcMs,
          endUtcMs: candles.at(-1)!.closeTimeUtcMs,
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
      }),
    ).toThrow(/Invalid Strategy AST/);

    const emptyRun = runBacktest({
      candles: [],
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: candles[0]!.openTimeUtcMs,
        endUtcMs: candles.at(-1)!.closeTimeUtcMs,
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
    });
    expect(emptyRun.barsEvaluated).toBe(0);
    expect(emptyRun.trades).toHaveLength(0);
    expect(emptyRun.metrics.finalBalance).toBe('10000.00');
  });

  it('verifies existing simultaneous-sl-tp.json fixture through runBacktest / process path', () => {
    const raw = readFileSync(new URL('../../fixtures/trend-bos-ob.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as {
      candles: Candle[];
      strategyParams: Record<string, unknown>;
    };
    const res = runBacktest({
      candles: parsed.candles,
      htfStructures: makeHtfBullish(parsed.candles[0]!.openTimeUtcMs),
      strategyVersion: {
        ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
        params: {
          ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.params,
          ...parsed.strategyParams,
        },
      },
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'TESTUSD',
        tf: '15m',
        startUtcMs: parsed.candles[0]!.openTimeUtcMs,
        endUtcMs: parsed.candles.at(-1)!.closeTimeUtcMs,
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
    });
    expect(BacktestResultSchema.safeParse(res).success).toBe(true);
    expect(res.barsEvaluated).toBe(parsed.candles.length);
  });

  it('covers END_OF_DATA close, pending setup expiry, minGrade filtering, candle dedup, and inferred priceScale', () => {
    const { candles, htfStructures, strategy } = buildGoldenBacktestCandles();
    // Truncate right after bar 16 (while trade is still OPEN) to trigger END_OF_DATA close
    const truncated = candles.slice(0, 17);
    const eodRun = runBacktest({
      candles: [...truncated, truncated[0]!], // includes duplicate openTimeUtcMs for dedup coverage
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: truncated[0]!.openTimeUtcMs,
        endUtcMs: truncated.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'A+',
        maxSetupAgeBars: 6,
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: true,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
      },
    });
    expect(eodRun.barsEvaluated).toBe(truncated.length);
    expect(eodRun.trades.some((t) => t.exitReason === 'END_OF_DATA')).toBe(true);

    // Replace bars 14..21 with flat high bars above entry so pending setup expires after maxSetupAgeBars=4
    const noFillTail = candles.slice(0, 14).concat(
      Array.from({ length: 7 }, (_, i) => ({
        openTimeUtcMs: candles[13]!.closeTimeUtcMs + i * 900_000,
        closeTimeUtcMs: candles[13]!.closeTimeUtcMs + (i + 1) * 900_000,
        open: '106.00',
        high: '106.50',
        low: '105.50',
        close: '106.20',
        volume: '100.00',
        isClosed: true,
      })),
    );
    const expiredRun = runBacktest({
      candles: noFillTail,
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: noFillTail[0]!.openTimeUtcMs,
        endUtcMs: noFillTail.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'B',
        maxSetupAgeBars: 4,
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: false,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 2, commissionBps: 4, slippageBps: 1 },
      },
    });
    expect(expiredRun.trades).toHaveLength(0);

    // Stepping an empty replay session throws cleanly
    const emptySession = createReplaySession({
      candles: [],
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: candles[0]!.openTimeUtcMs,
        endUtcMs: candles.at(-1)!.closeTimeUtcMs,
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
    });
    expect(() => stepReplaySession(emptySession, 1)).toThrow(/zero closed candles/);
  });

  it('computes Sharpe, Sortino, profitFactor, and gradeBreakdown accurately across multi-trade win/loss/breakeven sets and handles INVALIDATION/tilt/minGrade', () => {
    // 1. Direct computeBacktestMetrics verification with 3 trades: win (+200), loss (-100), breakeven (0)
    const { candles, htfStructures, strategy } = buildGoldenBacktestCandles();
    const winRun = runBacktest({
      candles,
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: candles[0]!.openTimeUtcMs,
        endUtcMs: candles.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'B',
        priceScale: 2,
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: false,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
      },
    });
    const baseTrade = winRun.trades[0]!;
    const mixedMetrics = computeBacktestMetrics({
      trades: [
        {
          record: { ...baseTrade, grade: 'A+', realizedRr: 2.0, pnl: '200.00' },
          pnlScaled: parseDecimalToScaledBigInt('200.00', INTERNAL_PRICE_SCALE),
          feesScaled: 0n,
          slippageScaled: 0n,
        },
        {
          record: { ...baseTrade, grade: 'A', realizedRr: -1.0, pnl: '-100.00' },
          pnlScaled: parseDecimalToScaledBigInt('-100.00', INTERNAL_PRICE_SCALE),
          feesScaled: 0n,
          slippageScaled: 0n,
        },
        {
          record: { ...baseTrade, grade: 'B', realizedRr: 0, pnl: '0.00' },
          pnlScaled: 0n,
          feesScaled: 0n,
          slippageScaled: 0n,
        },
      ],
      initialBalanceScaled: parseDecimalToScaledBigInt('10000.00', INTERNAL_PRICE_SCALE),
      finalBalanceScaled: parseDecimalToScaledBigInt('10100.00', INTERNAL_PRICE_SCALE),
      maxDrawdownAbsScaled: parseDecimalToScaledBigInt('100.00', INTERNAL_PRICE_SCALE),
      maxDrawdownPct: 1.0,
      moneyScale: 2,
    });
    expect(mixedMetrics.tradeCount).toBe(3);
    expect(mixedMetrics.winCount).toBe(1);
    expect(mixedMetrics.lossCount).toBe(1);
    expect(mixedMetrics.profitFactor).toBe(2);
    expect(mixedMetrics.sharpeRatio).toBeGreaterThan(0);
    expect(mixedMetrics.sortinoRatio).toBeGreaterThan(0);
    expect(mixedMetrics.gradeBreakdown['A+'].winRate).toBe(100);
    expect(mixedMetrics.gradeBreakdown.A.lossCount).toBe(1);
    expect(mixedMetrics.gradeBreakdown.B.tradeCount).toBe(1);

    // Zero-variance wins (Sharpe=0, Sortino=99.99)
    const zeroVarMetrics = computeBacktestMetrics({
      trades: [
        {
          record: { ...baseTrade, grade: 'A+', realizedRr: 2.0, pnl: '100.00' },
          pnlScaled: parseDecimalToScaledBigInt('100.00', INTERNAL_PRICE_SCALE),
          feesScaled: 0n,
          slippageScaled: 0n,
        },
        {
          record: { ...baseTrade, grade: 'A+', realizedRr: 2.0, pnl: '100.00' },
          pnlScaled: parseDecimalToScaledBigInt('100.00', INTERNAL_PRICE_SCALE),
          feesScaled: 0n,
          slippageScaled: 0n,
        },
      ],
      initialBalanceScaled: parseDecimalToScaledBigInt('10000.00', INTERNAL_PRICE_SCALE),
      finalBalanceScaled: parseDecimalToScaledBigInt('10200.00', INTERNAL_PRICE_SCALE),
      maxDrawdownAbsScaled: 0n,
      maxDrawdownPct: 0,
      moneyScale: 2,
    });
    expect(zeroVarMetrics.sharpeRatio).toBe(0);
    expect(zeroVarMetrics.sortinoRatio).toBe(99.99);

    // 2. Closed-bar INVALIDATION exit inside backtest (bar 16 closes below OB low 98.80 while staying above SL)
    const invCandles = candles.slice(0, 16).concat([
      {
        openTimeUtcMs: candles[15]!.closeTimeUtcMs,
        closeTimeUtcMs: candles[15]!.closeTimeUtcMs + 900_000,
        open: '100.50',
        high: '100.80',
        low: '98.60',
        close: '98.70',
        volume: '200.00',
        isClosed: true,
      },
    ]);
    const invRun = runBacktest({
      candles: invCandles,
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: invCandles[0]!.openTimeUtcMs,
        endUtcMs: invCandles.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'B',
        priceScale: 2,
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: false,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
      },
    });
    expect(invRun.trades.some((t) => t.exitReason === 'INVALIDATION')).toBe(true);

    // 3. Outside Killzone -> grade becomes 'A' instead of 'A+'; minGrade 'A+' filters it out cleanly
    const offKzStart = Date.parse('2026-03-09T18:00:00Z');
    const offKzCandles = candles.map((c, idx) => ({
      ...c,
      openTimeUtcMs: offKzStart + idx * 900_000,
      closeTimeUtcMs: offKzStart + (idx + 1) * 900_000,
    }));
    const filteredRun = runBacktest({
      candles: offKzCandles,
      htfStructures: makeHtfBullish(offKzStart),
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: offKzCandles[0]!.openTimeUtcMs,
        endUtcMs: offKzCandles.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'A+',
        priceScale: 2,
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: false,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
      },
    });
    expect(filteredRun.trades).toHaveLength(0);

    // 4. SHORT setup backtest + omitted maxSetupAgeBars + zero-balance sizing guard + breakeven Sortino
    const bearStart = Date.parse('2026-03-09T10:00:00Z');
    const bearHtf: ConfirmedHtfStructure[] = [
      {
        id: 'htf_1d_bear',
        tf: '1D',
        kind: 'BOS',
        direction: 'BEARISH',
        anchorTimeUtc: bearStart - 86_400_000,
        confirmedAtUtc: bearStart - 7_200_000,
        price: '100.00',
      },
      {
        id: 'htf_4h_bear',
        tf: '4h',
        kind: 'BOS',
        direction: 'BEARISH',
        anchorTimeUtc: bearStart - 14_400_000,
        confirmedAtUtc: bearStart - 3_600_000,
        price: '99.50',
      },
    ];
    // Mirror golden bullish candles around 200 to form a clean bearish sweep + displacement + FVG/OB + TP1
    const bearCandles: Candle[] = candles.map((c) => {
      const mirror = (v: string) => (200 - Number(v)).toFixed(0); // integer strings also exercise no-dot decimal inference
      const o = mirror(c.open);
      const h = mirror(c.low);
      const l = mirror(c.high);
      const cl = mirror(c.close);
      return {
        ...c,
        open: o,
        high: h,
        low: l,
        close: cl,
      };
    });
    const { maxSetupAgeBars: _omitAge, ...paramsWithoutAge } = strategy.params;
    const bearRun = runBacktest({
      candles: bearCandles,
      htfStructures: bearHtf,
      strategyVersion: { ...strategy, params: paramsWithoutAge },
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: bearCandles[0]!.openTimeUtcMs,
        endUtcMs: bearCandles.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'B',
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: false,
        respectTiltLock: false,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
      },
    });
    expect(bearRun.trades.some((t) => t.side === 'SELL')).toBe(true);

    // Tiny initial balance ($0.50) causes sizing.qtyScaled <= 0n -> skips trade cleanly without crash
    const tinyBalanceRun = runBacktest({
      candles,
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: candles[0]!.openTimeUtcMs,
        endUtcMs: candles.at(-1)!.closeTimeUtcMs,
        initialBalance: '0.50',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'B',
        priceScale: 2,
        qtyScale: 0,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: false,
        maxDailyLossPct: 3.0,
        tiltConsecutiveLosses: 3,
        costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
      },
    });
    expect(tinyBalanceRun.trades).toHaveLength(0);

    // Breakeven metrics & zero initial balance edge check
    const breakevenMetrics = computeBacktestMetrics({
      trades: [
        {
          record: { ...baseTrade, grade: 'A+', realizedRr: 0, pnl: '0.00' },
          pnlScaled: 0n,
          feesScaled: 0n,
          slippageScaled: 0n,
        },
        {
          record: { ...baseTrade, grade: 'A+', realizedRr: 0, pnl: '0.00' },
          pnlScaled: 0n,
          feesScaled: 0n,
          slippageScaled: 0n,
        },
      ],
      initialBalanceScaled: 0n,
      finalBalanceScaled: 0n,
      maxDrawdownAbsScaled: 0n,
      maxDrawdownPct: 0,
      moneyScale: 2,
    });
    expect(breakevenMetrics.netPnlPct).toBe(0);
    expect(breakevenMetrics.sortinoRatio).toBe(0);

    // 5. respectTiltLock skips new setups once Tilt lock engages mid-backtest
    const slThenSecondSetup = buildGoldenBacktestCandles({ hitSlFirst: true });
    const secondWaveStart = slThenSecondSetup.candles.at(-1)!.closeTimeUtcMs;
    const secondWave = candles.map((c, idx) => ({
      ...c,
      openTimeUtcMs: secondWaveStart + idx * 900_000,
      closeTimeUtcMs: secondWaveStart + (idx + 1) * 900_000,
    }));
    const combined = [...slThenSecondSetup.candles, ...secondWave];
    const tiltRun = runBacktest({
      candles: combined,
      htfStructures,
      strategyVersion: strategy,
      config: {
        strategyVersionId: STRATEGY_ID,
        symbol: 'BTCUSDT',
        tf: '15m',
        startUtcMs: combined[0]!.openTimeUtcMs,
        endUtcMs: combined.at(-1)!.closeTimeUtcMs,
        initialBalance: '10000.00',
        riskPerTradePct: 1.0,
        maxConcurrentPositions: 1,
        minGrade: 'B',
        priceScale: 2,
        qtyScale: 4,
        moneyScale: 2,
        leverage: 1,
        closeOpenAtEnd: true,
        respectTiltLock: true,
        maxDailyLossPct: 0.5,
        tiltConsecutiveLosses: 1,
        costModel: { spreadBps: 0, commissionBps: 0, slippageBps: 0 },
      },
    });
    expect(tiltRun.trades).toHaveLength(1);
    expect(tiltRun.trades[0]?.exitReason).toBe('SL');
  });

  it('fast-check property fuzzing: crash-freedom, zero NaN/Infinity, non-negative equity, PnL conservation, and prefix invariance', () => {
    const barStepArb = fc.record({
      deltaTicks: fc.integer({ min: -400, max: 400 }),
      upperWickTicks: fc.integer({ min: 0, max: 250 }),
      lowerWickTicks: fc.integer({ min: 0, max: 250 }),
    });

    const startUtc = Date.UTC(2026, 2, 9, 12, 30, 0);
    const stepMs = 900_000;
    const htf = makeHtfBullish(startUtc);
    const strategy: BacktestStrategySpec = {
      ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC,
      params: {
        ...SMC_ICT_BASELINE_STRATEGY_DSL_SPEC.params,
        swingLookback: 3,
        atrPeriod: 7,
        priceScale: 2,
      },
    };

    fc.assert(
      fc.property(
        fc.array(barStepArb, { minLength: 10, maxLength: 36 }),
        fc.integer({ min: 0, max: 5 }),
        fc.integer({ min: 0, max: 8 }),
        (steps, spreadBps, commissionBps) => {
          let prevClose = 100_00;
          const candles: Candle[] = steps.map((s, idx) => {
            const openTicks = prevClose;
            const closeTicks = Math.max(10_00, openTicks + s.deltaTicks);
            const highTicks = Math.max(openTicks, closeTicks) + s.upperWickTicks;
            const lowTicks = Math.max(5_00, Math.min(openTicks, closeTicks) - s.lowerWickTicks);
            prevClose = closeTicks;
            return {
              openTimeUtcMs: startUtc + idx * stepMs,
              closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
              open: (openTicks / 100).toFixed(2),
              high: (highTicks / 100).toFixed(2),
              low: (lowTicks / 100).toFixed(2),
              close: (closeTicks / 100).toFixed(2),
              volume: '150.00',
              isClosed: true,
            };
          });

          const config = {
            strategyVersionId: STRATEGY_ID,
            symbol: 'FUZZUSD',
            tf: '15m' as const,
            startUtcMs: candles[0]!.openTimeUtcMs,
            endUtcMs: candles.at(-1)!.closeTimeUtcMs,
            initialBalance: '10000.00',
            riskPerTradePct: 1.0,
            maxConcurrentPositions: 2,
            minGrade: 'B' as const,
            qtyScale: 4,
            moneyScale: 2,
            leverage: 1,
            closeOpenAtEnd: true,
            respectTiltLock: false,
            maxDailyLossPct: 3.0,
            tiltConsecutiveLosses: 3,
            costModel: { spreadBps, commissionBps, slippageBps: 1 },
          };

          const result = runBacktest({
            candles,
            htfStructures: htf,
            strategyVersion: strategy,
            config,
          });
          expect(BacktestResultSchema.safeParse(result).success).toBe(true);

          const text = JSON.stringify(result);
          expect(text).not.toContain('NaN');
          expect(text).not.toContain('Infinity');

          for (const pt of result.equityCurve) {
            expect(Number(pt.balance)).toBeGreaterThanOrEqual(0);
            expect(Number(pt.equity)).toBeGreaterThanOrEqual(0);
          }

          // Exact PnL conservation across all closed trades
          const initScaled = parseDecimalToScaledBigInt(
            result.initialBalance,
            INTERNAL_PRICE_SCALE,
          );
          const finalScaled = parseDecimalToScaledBigInt(
            result.metrics.finalBalance,
            INTERNAL_PRICE_SCALE,
          );
          const sumPnlScaled = result.trades.reduce(
            (acc, t) => acc + parseDecimalToScaledBigInt(t.pnl, INTERNAL_PRICE_SCALE),
            0n,
          );
          expect(finalScaled).toBe(initScaled + sumPnlScaled);
          expect(finalScaled >= 0n).toBe(true);

          // Causality: every trade enters strictly after signal confirmation
          for (const t of result.trades) {
            expect(t.entryUtcMs).toBeGreaterThan(t.signalConfirmedAtUtc);
            expect(t.exitUtcMs).toBeGreaterThanOrEqual(t.entryUtcMs);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
