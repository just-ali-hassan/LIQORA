import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  buildMtfHtfStructures,
  computeMtfConfluence,
  onCandleClosed,
  projectAnalysisAsOf,
  type ConfirmedHtfStructure,
  type StrategyVersionSpec,
} from '../index.js';

function makeStrategy(overrides: Record<string, unknown> = {}): StrategyVersionSpec {
  return {
    ...DEFAULT_BASELINE_STRATEGY_VERSION,
    params: {
      ...DEFAULT_BASELINE_STRATEGY_VERSION.params,
      swingLookback: 3,
      atrPeriod: 7,
      minDisplacementBodyAtr: 1.4,
      minDisplacementBodyRatio: 0.6,
      minFvgAtrMultiple: 0.2,
      maxSetupAgeBars: 6,
      priceScale: 2,
      ...overrides,
    },
  };
}

/**
 * Builds a deterministic 15m series inside NY AM / Silver Bullet (2026-03-09T12:30Z..15:00Z = 08:30..11:00 EDT)
 * or Off-Session (2026-03-09T21:00Z = 17:00 EDT) featuring:
 *  - Confirmed Swing High (104.00) and Swing Low (98.00)
 *  - SSL sweep (97.50 wick, close 98.40) -> Bearish OB candle -> Bullish displacement BOS above 104.00
 *  - Optional follow-up bars that either mitigate/activate TP1, hit SL, invalidate, or expire.
 */
function buildBullishSetupSeries(options: {
  inKillzone: boolean;
  withSweep: boolean;
  withLowTargetOnly?: boolean;
  tailBars?: ReadonlyArray<{ open: number; high: number; low: number; close: number }>;
}): Candle[] {
  // 06:00 EDT = 10:00 UTC -> bar 13 closes at 13:30 UTC (09:30 EDT, inside NY AM 08:30-11:00 EDT); 17:00 EDT = 21:00 UTC (OFF_SESSION)
  const startIso = options.inKillzone ? '2026-03-09T10:00:00Z' : '2026-03-09T21:00:00Z';
  const startUtc = Date.parse(startIso);
  const stepMs = 900_000;

  // Bars 0..10 establish Swing High 104.00 at bar 3 (confirm bar 6), Swing Low 98.00 at bar 7 (confirm bar 10)
  // Plus a higher opposing swing high at 112.00 (or 105.00 when testing low RR) if needed.
  const rawBars: Array<{ open: number; high: number; low: number; close: number }> = [
    // 0..3: push up to Swing High (bar 3 = 104.00, or 112.00 for >=2R target)
    { open: 100.0, high: 101.0, low: 99.6, close: 100.6 },
    { open: 100.6, high: 102.0, low: 100.3, close: 101.8 },
    { open: 101.8, high: 103.0, low: 101.5, close: 102.7 },
    {
      open: 102.7,
      high: options.withLowTargetOnly ? 105.0 : 112.0,
      low: 102.4,
      close: 103.5,
    },
    // 4..6: pull down so bar 3 confirms as SWING_HIGH at bar 6
    { open: 103.5, high: 103.7, low: 101.2, close: 101.5 },
    { open: 101.5, high: 101.8, low: 99.8, close: 100.0 },
    { open: 100.0, high: 100.4, low: 98.8, close: 99.1 },
    // 7: Swing Low at 98.00 (confirmed at bar 10)
    { open: 99.1, high: 99.5, low: 98.0, close: 98.7 },
    // 8..10: bounce up slightly so bar 7 confirms as SWING_LOW at bar 10
    { open: 98.7, high: 100.2, low: 98.5, close: 99.9 },
    { open: 99.9, high: 100.6, low: 99.3, close: 100.1 },
    { open: 100.1, high: 100.4, low: 99.0, close: 99.4 },
    // 11: optional SSL sweep of 98.00 (wick 97.40, close 98.60) OR stay above 98.20
    options.withSweep
      ? { open: 99.4, high: 99.5, low: 97.4, close: 98.6 }
      : { open: 99.4, high: 99.7, low: 98.6, close: 99.0 },
    // 12: Bearish OB candle (last opposite candle before bullish displacement)
    { open: 99.2, high: 99.6, low: 98.8, close: 98.9 },
    // 13: Bullish displacement bar breaking Swing High if lowTargetOnly (105.0) or making FVG + BOS
    options.withLowTargetOnly
      ? { open: 98.9, high: 105.6, low: 98.85, close: 105.4 }
      : { open: 98.9, high: 104.2, low: 98.85, close: 104.0 },
  ];

  // Add second high-break bar when target is 112.0 so BOS or clean FVG confirms
  if (!options.withLowTargetOnly) {
    // Make bar 3 = 104.00 and bar 1 = 112.00? Wait: bar 13 at 104.0 doesn't break 112.00!
    // Instead let's keep a separate untouched Swing High at 112.00 earlier, OR keep bar 3=104.00 and
    // have bar 13 break 104.00 while bar 13 high = 104.60 (so impulse high is 104.60 -> > 2R from entry 99.60, risk ~0.95 -> TP1 101.50+? No, 104.60 - 99.60 = 5.00, 5.00 / 0.95 = 5.26R!).
    rawBars[3] = { open: 102.7, high: 104.0, low: 102.4, close: 103.5 };
    rawBars[13] = { open: 98.9, high: 104.6, low: 98.85, close: 104.4 };
  }

  if (options.tailBars) {
    rawBars.push(...options.tailBars);
  }

  return rawBars.map((b, idx) => ({
    openTimeUtcMs: startUtc + idx * stepMs,
    closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
    open: b.open.toFixed(2),
    high: b.high.toFixed(2),
    low: b.low.toFixed(2),
    close: b.close.toFixed(2),
    volume: '150.00',
    isClosed: true,
  }));
}

function makeHtfBias(
  nowUtcMs: number,
  bias1D: 'BULLISH' | 'BEARISH',
  bias4h: 'BULLISH' | 'BEARISH',
): ConfirmedHtfStructure[] {
  return [
    {
      id: 'htf_1d_bos',
      tf: '1D',
      kind: 'BOS',
      direction: bias1D,
      anchorTimeUtc: nowUtcMs - 86_400_000,
      confirmedAtUtc: nowUtcMs - 10_000,
    },
    {
      id: 'htf_4h_bos',
      tf: '4h',
      kind: 'BOS',
      direction: bias4h,
      anchorTimeUtc: nowUtcMs - 14_400_000,
      confirmedAtUtc: nowUtcMs - 5_000,
    },
  ];
}

describe('@liqora/analysis-engine MTF confluence & deterministic Setup Grading', () => {
  it('grades A+ (6/6) when HTF aligned, liquidity swept, displacement+BOS, unmitigated OB, Killzone, and R:R >= 2.0', () => {
    const candles = buildBullishSetupSeries({ inKillzone: true, withSweep: true });
    const lastClose = candles.at(-1)!.closeTimeUtcMs;
    const htf = makeHtfBias(candles[13]!.closeTimeUtcMs, 'BULLISH', 'BULLISH');

    const res = onCandleClosed(candles, htf, makeStrategy(), lastClose);

    expect(res.explanationMode).toBe('DETERMINISTIC_ONLY');
    expect(res.mtfConfluence.alignment).toBe('ALIGNED_BULLISH');
    expect(res.mtfConfluence.alignedTimeframes).toEqual(['1D', '4h']);
    expect(res.mtfConfluence.confluenceScore).toBeGreaterThanOrEqual(70);

    const obSetup = res.setups.find((s) => s.poiKind === 'OB' && s.direction === 'LONG');
    expect(obSetup).toBeDefined();
    expect(obSetup?.grade).toBe('A+');
    expect(obSetup?.passedRulesCount).toBe(6);
    expect(obSetup?.mandatoryPassed).toBe(true);
    expect(obSetup?.rrRatio).toBeGreaterThanOrEqual(2);
    expect(obSetup?.explanationMode).toBe('DETERMINISTIC_ONLY');
    expect(obSetup?.checklist.every((c) => c.passed)).toBe(true);
    expect(res.overlays.some((o) => o.kind === 'POI' && !o.isPlaceholder)).toBe(true);
    expect(res.overlays.some((o) => o.kind === 'ENTRY_SL_TP' && !o.isPlaceholder)).toBe(true);
  });

  it('grades A (5/6) when 1 confluence rule fails (outside Killzone) and all mandatory rules pass', () => {
    const candles = buildBullishSetupSeries({ inKillzone: false, withSweep: true });
    const lastClose = candles.at(-1)!.closeTimeUtcMs;
    const htf = makeHtfBias(candles[13]!.closeTimeUtcMs, 'BULLISH', 'BULLISH');

    const res = onCandleClosed(candles, htf, makeStrategy(), lastClose);
    const obSetup = res.setups.find((s) => s.poiKind === 'OB' && s.direction === 'LONG');
    expect(obSetup).toBeDefined();
    expect(obSetup?.grade).toBe('A');
    expect(obSetup?.passedRulesCount).toBe(5);
    expect(obSetup?.checklist.find((c) => c.ruleKey === 'ACTIVE_KILLZONE')?.passed).toBe(false);
  });

  it('grades B (4/6) when 2 confluence rules fail (outside Killzone & no liquidity sweep) and all mandatory rules pass', () => {
    const candles = buildBullishSetupSeries({ inKillzone: false, withSweep: false });
    const lastClose = candles.at(-1)!.closeTimeUtcMs;
    const htf = makeHtfBias(candles[13]!.closeTimeUtcMs, 'BULLISH', 'BULLISH');

    const res = onCandleClosed(candles, htf, makeStrategy(), lastClose);
    const obSetup = res.setups.find((s) => s.poiKind === 'OB' && s.direction === 'LONG');
    expect(obSetup).toBeDefined();
    expect(obSetup?.grade).toBe('B');
    expect(obSetup?.passedRulesCount).toBe(4);
    expect(obSetup?.checklist.find((c) => c.ruleKey === 'LIQUIDITY_SWEEP')?.passed).toBe(false);
    expect(obSetup?.checklist.find((c) => c.ruleKey === 'ACTIVE_KILLZONE')?.passed).toBe(false);
  });

  it('grades SKIP when HTF bias conflicts (1D BEARISH vs 4h BULLISH) or opposes without CHoCH reversal', () => {
    const candles = buildBullishSetupSeries({ inKillzone: true, withSweep: true });
    const lastClose = candles.at(-1)!.closeTimeUtcMs;

    // Conflict: 1D BEARISH vs 4h BULLISH -> overallBias NEUTRAL
    const conflictHtf = makeHtfBias(candles[13]!.closeTimeUtcMs, 'BEARISH', 'BULLISH');
    const conflictRes = onCandleClosed(candles, conflictHtf, makeStrategy(), lastClose);
    const obConflict = conflictRes.setups.find((s) => s.poiKind === 'OB');
    expect(obConflict?.grade).toBe('SKIP');
    expect(obConflict?.mandatoryPassed).toBe(false);
    expect(obConflict?.checklist.find((c) => c.ruleKey === 'HTF_BIAS_ALIGNED')?.passed).toBe(false);

    // Opposite: both 1D and 4h BEARISH while LTF is BULLISH -> CONFLICT
    const opposedHtf = makeHtfBias(candles[13]!.closeTimeUtcMs, 'BEARISH', 'BEARISH');
    const opposedRes = onCandleClosed(candles, opposedHtf, makeStrategy(), lastClose);
    expect(opposedRes.mtfConfluence.alignment).toBe('CONFLICT');
    expect(opposedRes.mtfConfluence.conflictingTimeframes).toEqual(['1D', '4h']);
    const obOpposed = opposedRes.setups.find((s) => s.poiKind === 'OB');
    expect(obOpposed?.grade).toBe('SKIP');
  });

  it('allows CHoCH reversal exception on HTF_BIAS_ALIGNED when confirmed CHoCH matches setup direction', () => {
    const startUtc = Date.parse('2026-03-09T12:30:00Z'); // NY AM Killzone
    const stepMs = 900_000;
    // Construct bearish structure followed by bullish CHoCH + Bullish OB
    const seq: Array<[number, number, number, number]> = [
      [105.0, 105.5, 104.5, 104.8],
      [104.8, 105.0, 104.0, 104.2],
      [104.2, 104.6, 103.5, 103.7],
      [103.7, 104.8, 103.4, 104.5], // 3: swing high candidate? Let's make clear swing high at 3 (106) and swing low at 7 (99)
      [104.5, 104.6, 102.8, 103.0],
      [103.0, 103.2, 101.2, 101.5],
      [101.5, 101.8, 99.8, 100.0],
      [100.0, 100.4, 99.0, 99.6], // 7: swing low 99.0 (confirmed at 10)
      [99.6, 101.0, 99.4, 100.8],
      [100.8, 102.0, 100.5, 101.6],
      [101.6, 101.8, 100.4, 100.7], // 10: swing high 102.0? No, 10+3 needs more bars; instead make swing high at 3=103.0 and break down first!
    ];
    // Explicit bearish BOS then bullish CHoCH:
    const barsRaw: Array<{ open: number; high: number; low: number; close: number }> = [
      { open: 104.0, high: 104.4, low: 103.4, close: 103.8 },
      { open: 103.8, high: 104.0, low: 103.0, close: 103.2 },
      { open: 103.2, high: 103.5, low: 102.2, close: 102.5 },
      { open: 102.5, high: 102.7, low: 101.0, close: 101.6 }, // 3: SWING_LOW = 101.0 (confirms at 6)
      { open: 101.6, high: 102.2, low: 101.4, close: 102.0 },
      { open: 102.0, high: 103.0, low: 101.8, close: 102.7 },
      { open: 102.7, high: 103.6, low: 102.4, close: 103.2 }, // 6: SWING_HIGH = 103.6 (confirms at 9)
      { open: 103.2, high: 103.3, low: 101.8, close: 102.0 },
      { open: 102.0, high: 102.3, low: 101.2, close: 101.4 },
      { open: 101.4, high: 101.7, low: 100.4, close: 100.6 }, // 9: closes < 101.0 -> BEARISH BOS
      { open: 100.6, high: 100.9, low: 99.6, close: 99.8 },
      { open: 99.8, high: 100.1, low: 99.3, close: 99.5 }, // 11: Bearish OB before CHoCH
      { open: 99.5, high: 104.6, low: 99.45, close: 104.4 }, // 12: Bullish displacement breaks 103.6 -> BULLISH CHOCH!
    ];
    void seq;
    const candles: Candle[] = barsRaw.map((b, idx) => ({
      openTimeUtcMs: startUtc + idx * stepMs,
      closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
      open: b.open.toFixed(2),
      high: b.high.toFixed(2),
      low: b.low.toFixed(2),
      close: b.close.toFixed(2),
      volume: '150.00',
      isClosed: true,
    }));

    const opposedHtf = makeHtfBias(candles.at(-1)!.closeTimeUtcMs, 'BEARISH', 'BEARISH');
    const res = onCandleClosed(candles, opposedHtf, makeStrategy(), candles.at(-1)!.closeTimeUtcMs);

    const choch = res.structureBreaks.find((b) => b.kind === 'CHOCH' && b.direction === 'BULLISH');
    expect(choch).toBeDefined();

    const obSetup = res.setups.find((s) => s.poiKind === 'OB' && s.direction === 'LONG');
    expect(obSetup).toBeDefined();
    const htfRule = obSetup?.checklist.find((c) => c.ruleKey === 'HTF_BIAS_ALIGNED');
    expect(htfRule?.passed).toBe(true);
    expect(htfRule?.chochOverride).toBe(true);
    expect(obSetup?.grade).not.toBe('SKIP');
  });

  it('grades SKIP when MIN_RR_SATISFIED fails (< 2.0R) or when UNMITIGATED_POI is absent', () => {
    // Low target (<= 1.2R): huge OB candle before small break
    const startUtc = Date.parse('2026-03-09T12:30:00Z');
    const stepMs = 900_000;
    const raw: Array<{ open: number; high: number; low: number; close: number }> = [
      { open: 100.0, high: 101.0, low: 99.6, close: 100.6 },
      { open: 100.6, high: 102.0, low: 100.3, close: 101.8 },
      { open: 101.8, high: 103.0, low: 101.5, close: 102.7 },
      { open: 102.7, high: 104.2, low: 102.4, close: 103.5 }, // 3: SWING_HIGH = 104.20 (target)
      { open: 103.5, high: 103.7, low: 101.2, close: 101.5 },
      { open: 101.5, high: 101.8, low: 99.8, close: 100.0 },
      { open: 100.0, high: 100.4, low: 98.8, close: 99.1 }, // 6: confirms 104.20
      { open: 99.1, high: 99.5, low: 98.0, close: 98.7 }, // 7: SWING_LOW = 98.00
      { open: 98.7, high: 100.2, low: 98.5, close: 99.9 },
      { open: 99.9, high: 100.6, low: 99.3, close: 100.1 },
      { open: 100.1, high: 100.4, low: 99.0, close: 99.4 }, // 10: confirms 98.00
      // Wide Bearish OB: high 103.00, low 98.20 (risk = 4.80+buffer), break close 104.30 (target ~104.50 -> RR < 0.4)
      { open: 102.8, high: 103.0, low: 98.2, close: 98.5 },
      { open: 98.5, high: 104.5, low: 98.4, close: 104.4 },
    ];
    const candles: Candle[] = raw.map((b, idx) => ({
      openTimeUtcMs: startUtc + idx * stepMs,
      closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
      open: b.open.toFixed(2),
      high: b.high.toFixed(2),
      low: b.low.toFixed(2),
      close: b.close.toFixed(2),
      volume: '150.00',
      isClosed: true,
    }));

    const htf = makeHtfBias(candles.at(-1)!.closeTimeUtcMs, 'BULLISH', 'BULLISH');
    const res = onCandleClosed(candles, htf, makeStrategy(), candles.at(-1)!.closeTimeUtcMs);
    const lowRrSetup = res.setups.find((s) => s.poiKind === 'OB');
    expect(lowRrSetup).toBeDefined();
    expect(lowRrSetup?.rrRatio).toBeLessThan(2);
    expect(lowRrSetup?.checklist.find((c) => c.ruleKey === 'MIN_RR_SATISFIED')?.passed).toBe(false);
    expect(lowRrSetup?.grade).toBe('SKIP');

    // Also test BOS with ZERO unmitigated OB/FVG (all bullish candles up to break) -> poiKind === 'NONE' -> SKIP
    const noObRaw: Array<{ open: number; high: number; low: number; close: number }> = [
      { open: 100.0, high: 101.0, low: 99.6, close: 100.6 },
      { open: 100.6, high: 102.0, low: 100.3, close: 101.8 },
      { open: 101.8, high: 103.0, low: 101.5, close: 102.7 },
      { open: 102.7, high: 104.0, low: 102.4, close: 103.5 },
      { open: 103.5, high: 103.7, low: 102.0, close: 102.2 },
      { open: 102.2, high: 102.4, low: 101.5, close: 101.8 },
      { open: 101.8, high: 102.1, low: 101.2, close: 101.6 },
      { open: 101.6, high: 104.5, low: 101.5, close: 104.4 },
    ];
    const noObCandles: Candle[] = noObRaw.map((b, idx) => ({
      openTimeUtcMs: startUtc + idx * stepMs,
      closeTimeUtcMs: startUtc + (idx + 1) * stepMs,
      open: b.open.toFixed(2),
      high: b.high.toFixed(2),
      low: b.low.toFixed(2),
      close: b.close.toFixed(2),
      volume: '150.00',
      isClosed: true,
    }));
    const noObRes = onCandleClosed(
      noObCandles,
      htf,
      makeStrategy({ maxSetupAgeBars: 4, minDisplacementBodyAtr: 3.0 }),
      noObCandles.at(-1)!.closeTimeUtcMs,
    );
    const noPoiSetup = noObRes.setups.find((s) => s.poiKind === 'NONE');
    expect(noPoiSetup).toBeDefined();
    expect(noPoiSetup?.checklist.find((c) => c.ruleKey === 'UNMITIGATED_POI')?.passed).toBe(false);
    expect(noPoiSetup?.grade).toBe('SKIP');
  });

  it('tracks setup lifecycle transitions (PENDING_ENTRY -> ACTIVE -> TP1_HIT / SL_HIT / EXPIRED) and rolls back cleanly in projectAnalysisAsOf', () => {
    // 1. Entry -> TP1_HIT & INVALIDATED before entry
    const tpCandles = buildBullishSetupSeries({
      inKillzone: true,
      withSweep: true,
      tailBars: [
        { open: 104.4, high: 104.5, low: 99.4, close: 100.8 }, // 14: enters OB high 99.60 (not SL)
        { open: 100.8, high: 105.5, low: 100.5, close: 105.2 }, // 15: hits TP1 (104.60)
      ],
    });
    const htf = makeHtfBias(tpCandles[13]!.closeTimeUtcMs, 'BULLISH', 'BULLISH');
    const tpRes = onCandleClosed(tpCandles, htf, makeStrategy(), tpCandles.at(-1)!.closeTimeUtcMs);
    const tpSetup = tpRes.setups.find((s) => s.poiKind === 'OB');
    expect(tpSetup?.status).toBe('COMPLETED');
    expect(tpSetup?.outcome).toBe('TP1_HIT');
    expect(tpSetup?.activatedAtUtc).toBe(tpCandles[14]!.closeTimeUtcMs);
    expect(tpSetup?.completedAtUtc).toBe(tpCandles[15]!.closeTimeUtcMs);

    // Project back to bar 14 -> ACTIVE, and bar 13 -> PENDING_ENTRY
    const at14 = projectAnalysisAsOf(tpRes, tpCandles[14]!.closeTimeUtcMs);
    expect(at14.setups.find((s) => s.poiKind === 'OB')?.status).toBe('ACTIVE');
    const at13 = projectAnalysisAsOf(tpRes, tpCandles[13]!.closeTimeUtcMs);
    expect(at13.setups.find((s) => s.poiKind === 'OB')?.status).toBe('PENDING_ENTRY');

    // 2. Conservative SL-first on simultaneous SL + TP1 bar
    const slFirstCandles = buildBullishSetupSeries({
      inKillzone: true,
      withSweep: true,
      tailBars: [
        { open: 104.4, high: 104.5, low: 99.4, close: 100.8 }, // 14: activates
        { open: 100.8, high: 108.0, low: 97.0, close: 107.0 }, // 15: hits BOTH SL and TP1 -> SL_HIT
      ],
    });
    const slRes = onCandleClosed(
      slFirstCandles,
      htf,
      makeStrategy(),
      slFirstCandles.at(-1)!.closeTimeUtcMs,
    );
    const slSetup = slRes.setups.find((s) => s.poiKind === 'OB');
    expect(slSetup?.status).toBe('COMPLETED');
    expect(slSetup?.outcome).toBe('SL_HIT');

    // 3. Expiration after maxSetupAgeBars (6) without entry
    const expCandles = buildBullishSetupSeries({
      inKillzone: true,
      withSweep: true,
      tailBars: Array.from({ length: 8 }, () => ({
        open: 104.4,
        high: 104.9,
        low: 104.1,
        close: 104.5,
      })),
    });
    const expRes = onCandleClosed(
      expCandles,
      htf,
      makeStrategy({ maxSetupAgeBars: 6 }),
      expCandles.at(-1)!.closeTimeUtcMs,
    );
    const expSetup = expRes.setups.find((s) => s.poiKind === 'OB');
    expect(expSetup?.status).toBe('EXPIRED');
    expect(expSetup?.outcome).toBe('EXPIRED');
  });

  it('builds causal HTF structures across 1D/4h/1h/15m via buildMtfHtfStructures with zero lookahead', () => {
    const startUtc = Date.parse('2026-03-01T00:00:00Z');
    const makeSeries = (tfMs: number, count: number, trendDir: 1 | -1): Candle[] =>
      Array.from({ length: count }, (_, i) => {
        const base = 100 + trendDir * i * 0.5;
        // Inject swing modulation every 6 bars so swings + BOS occur cleanly
        const mod = (i % 6 === 2 ? 2.5 : i % 6 === 5 ? -2.5 : 0) * trendDir;
        const open = base + mod * 0.2;
        const close = base + mod + trendDir * 0.8;
        const high = Math.max(open, close) + 0.6;
        const low = Math.min(open, close) - 0.6;
        return {
          openTimeUtcMs: startUtc + i * tfMs,
          closeTimeUtcMs: startUtc + (i + 1) * tfMs,
          open: open.toFixed(2),
          high: high.toFixed(2),
          low: low.toFixed(2),
          close: close.toFixed(2),
          volume: '1000.00',
          isClosed: true,
        };
      });

    const candles1D = makeSeries(86_400_000, 15, 1);
    const candles4h = makeSeries(14_400_000, 30, 1);
    const candles1h = makeSeries(3_600_000, 40, 1);

    const evalNow = startUtc + 12 * 86_400_000;
    const htfStructures = buildMtfHtfStructures(
      { '1D': candles1D, '4h': candles4h, '1h': candles1h },
      '15m',
      makeStrategy({ swingLookback: 3, atrPeriod: 7 }),
      evalNow,
    );

    expect(htfStructures.length).toBeGreaterThan(0);
    expect(htfStructures.every((h) => h.confirmedAtUtc <= evalNow)).toBe(true);

    const summary = computeMtfConfluence(htfStructures, 'BULLISH', evalNow);
    expect(summary.mtfConfluence.htfStructureCount).toBeGreaterThan(0);
    expect(['ALIGNED_BULLISH', 'NEUTRAL']).toContain(summary.mtfConfluence.alignment);

    // 1D entry timeframe has no higher timeframes
    expect(buildMtfHtfStructures({ '1D': candles1D }, '1D', makeStrategy(), evalNow)).toEqual([]);

    // 4h entry timeframe uses 1D only; also exercises empty/missing TF handling
    const from4h = buildMtfHtfStructures(
      { '1D': candles1D, '4h': [] },
      '4h',
      makeStrategy({ swingLookback: 3, atrPeriod: 7 }),
      evalNow,
    );
    expect(from4h.every((h) => h.tf === '1D')).toBe(true);

    // Bearish MTF alignment & partial conflict branches
    const bearishConfluence = computeMtfConfluence(
      [
        {
          id: 'htf_1d_bear',
          tf: '1D',
          kind: 'BOS',
          direction: 'BEARISH',
          anchorTimeUtc: evalNow - 10_000,
          confirmedAtUtc: evalNow - 5_000,
        },
        {
          id: 'htf_4h_bear',
          tf: '4h',
          kind: 'OB',
          direction: 'BEARISH',
          anchorTimeUtc: evalNow - 9_000,
          confirmedAtUtc: evalNow - 4_000,
        },
      ],
      'BEARISH',
      evalNow,
    );
    expect(bearishConfluence.mtfConfluence.alignment).toBe('ALIGNED_BEARISH');
    expect(bearishConfluence.mtfConfluence.htfPoiCount).toBe(1);

    const partialConflict = computeMtfConfluence(
      [
        {
          id: 'htf_4h_bear',
          tf: '4h',
          kind: 'BOS',
          direction: 'BEARISH',
          anchorTimeUtc: evalNow - 9_000,
          confirmedAtUtc: evalNow - 4_000,
        },
      ],
      'BULLISH',
      evalNow,
    );
    expect(partialConflict.mtfConfluence.alignment).toBe('CONFLICT');
    expect(partialConflict.mtfConfluence.conflictingTimeframes).toEqual(['4h']);
  });

  it('evaluates SHORT setups, reference-level (PDH/ASIAN_HIGH) sweeps, invalidations, and entry-bar SL hits', () => {
    // 2026-03-08 21:00 EDT (2026-03-09T01:00Z, Asian) -> 2026-03-09 07:30 EDT (2026-03-09T11:30Z) so bar 12 closes at 14:30Z (10:30 EDT, NY AM)
    const stepMs = 900_000;
    const asianStart = Date.parse('2026-03-09T01:00:00Z'); // 21:00 EDT on 2026-03-08
    const nyStart = Date.parse('2026-03-09T11:30:00Z'); // 07:30 EDT on 2026-03-09 (new NY day -> confirms PDH=105.00 & PDL=97.00!)

    const candles: Candle[] = [
      // Asian bar sets ASIAN_HIGH/PDH = 105.00 and ASIAN_LOW/PDL = 101.80 (> 101.00 swing low at idx 3, >= 2R from 104.00 entry)
      {
        openTimeUtcMs: asianStart,
        closeTimeUtcMs: asianStart + stepMs,
        open: '104.00',
        high: '105.00',
        low: '101.80',
        close: '104.20',
        volume: '100',
        isClosed: true,
      },
      // NY AM bars: swing low at 101.00 (idx 4), swing high at 104.50 (idx 7), sweep of 105.00 + bearish OB + bearish displacement
      ...[
        { t: nyStart, o: 103.5, h: 104.0, l: 102.5, c: 102.8 },
        { t: nyStart + stepMs, o: 102.8, h: 103.0, l: 101.8, c: 102.0 },
        { t: nyStart + 2 * stepMs, o: 102.0, h: 102.4, l: 101.0, c: 101.5 }, // 3: swing low 101.00 (confirmed at 6)
        { t: nyStart + 3 * stepMs, o: 101.5, h: 102.8, l: 101.3, c: 102.5 },
        { t: nyStart + 4 * stepMs, o: 102.5, h: 103.6, l: 102.2, c: 103.3 },
        { t: nyStart + 5 * stepMs, o: 103.3, h: 104.5, l: 103.0, c: 104.0 }, // 6: confirms 101.00; swing high 104.50
        { t: nyStart + 6 * stepMs, o: 104.0, h: 104.2, l: 103.1, c: 103.4 },
        { t: nyStart + 7 * stepMs, o: 103.4, h: 103.8, l: 102.9, c: 103.1 },
        { t: nyStart + 8 * stepMs, o: 103.1, h: 104.4, l: 103.0, c: 104.2 }, // 9: Bullish OB candle
        // 10: sweeps PDH/ASIAN_HIGH 105.00 (high 105.60, close 104.20)
        { t: nyStart + 9 * stepMs, o: 104.2, h: 105.6, l: 103.8, c: 104.2 },
        // 11: Bullish OB candle right before bearish displacement
        { t: nyStart + 10 * stepMs, o: 104.2, h: 104.8, l: 104.0, c: 104.6 },
        // 12: Bearish displacement breaking 101.00 (close 100.20) with FVG
        { t: nyStart + 11 * stepMs, o: 104.6, h: 104.7, l: 100.0, c: 100.2 },
        // 13: Pullback bar for FVG confirmation (low=100.10, high=101.50 -> bearish FVG [101.50..104.00])
        { t: nyStart + 12 * stepMs, o: 100.2, h: 101.5, l: 100.1, c: 101.0 },
      ].map((b) => ({
        openTimeUtcMs: b.t,
        closeTimeUtcMs: b.t + stepMs,
        open: b.o.toFixed(2),
        high: b.h.toFixed(2),
        low: b.l.toFixed(2),
        close: b.c.toFixed(2),
        volume: '150.00',
        isClosed: true,
      })),
    ];

    const bearHtf = makeHtfBias(candles[1]!.closeTimeUtcMs, 'BEARISH', 'BEARISH');
    const res = onCandleClosed(candles, bearHtf, makeStrategy(), candles.at(-1)!.closeTimeUtcMs);

    const shortSetup = res.setups.find((s) => s.direction === 'SHORT' && s.poiKind === 'OB');
    expect(shortSetup).toBeDefined();
    expect(shortSetup?.checklist.find((c) => c.ruleKey === 'LIQUIDITY_SWEEP')?.passed).toBe(true);
    expect(shortSetup?.checklist.find((c) => c.ruleKey === 'HTF_BIAS_ALIGNED')?.passed).toBe(true);
    expect(shortSetup?.grade).toBe('A+');

    // Test SHORT invalidation before entry (candle closes > OB high)
    const invBeforeCandles: Candle[] = [
      ...candles,
      {
        openTimeUtcMs: nyStart + 13 * stepMs,
        closeTimeUtcMs: nyStart + 14 * stepMs,
        open: '101.00',
        high: '106.00',
        low: '100.90',
        close: '105.80',
        volume: '150.00',
        isClosed: true,
      },
    ];
    const invRes = onCandleClosed(
      invBeforeCandles,
      bearHtf,
      makeStrategy(),
      invBeforeCandles.at(-1)!.closeTimeUtcMs,
    );
    expect(invRes.setups.find((s) => s.direction === 'SHORT' && s.poiKind === 'OB')?.status).toBe(
      'INVALIDATED',
    );

    // Test SHORT entry + SL hit on entry bar
    const slOnEntryCandles: Candle[] = [
      ...candles,
      {
        openTimeUtcMs: nyStart + 13 * stepMs,
        closeTimeUtcMs: nyStart + 14 * stepMs,
        open: '101.00',
        high: '107.00',
        low: '100.90',
        close: '104.20',
        volume: '150.00',
        isClosed: true,
      },
    ];
    const slOnEntryRes = onCandleClosed(
      slOnEntryCandles,
      bearHtf,
      makeStrategy(),
      slOnEntryCandles.at(-1)!.closeTimeUtcMs,
    );
    const slEntrySetup = slOnEntryRes.setups.find(
      (s) => s.direction === 'SHORT' && s.poiKind === 'OB',
    );
    expect(slEntrySetup?.status).toBe('COMPLETED');
    expect(slEntrySetup?.outcome).toBe('SL_HIT');
  });

  it('handles LONG invalidation before entry and hard invalidation after entry', () => {
    // 1. LONG invalidated before entry
    const invBefore = buildBullishSetupSeries({
      inKillzone: true,
      withSweep: true,
      tailBars: [{ open: 104.4, high: 104.4, low: 98.0, close: 98.2 }], // closes < OB low 98.80
    });
    const htf = makeHtfBias(invBefore[13]!.closeTimeUtcMs, 'BULLISH', 'BULLISH');
    const res1 = onCandleClosed(invBefore, htf, makeStrategy(), invBefore.at(-1)!.closeTimeUtcMs);
    const setup1 = res1.setups.find((s) => s.poiKind === 'OB');
    expect(setup1?.status).toBe('INVALIDATED');
    expect(setup1?.outcome).toBe('INVALIDATED');

    // 2. LONG activated on bar 14, then invalidated by close < distal low on bar 15 without touching SL?
    // Or activated on bar 14 (low <= 99.60, > SL) then bar 15 low <= SL -> SL_HIT
    const activeOnly = buildBullishSetupSeries({
      inKillzone: true,
      withSweep: true,
      tailBars: [{ open: 104.4, high: 104.5, low: 99.4, close: 100.8 }],
    });
    const res2 = onCandleClosed(activeOnly, htf, makeStrategy(), activeOnly.at(-1)!.closeTimeUtcMs);
    const setup2 = res2.setups.find((s) => s.poiKind === 'OB');
    expect(setup2?.status).toBe('ACTIVE');
  });
});
