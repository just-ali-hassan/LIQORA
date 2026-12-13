import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  onCandleClosed,
  projectAnalysisAsOf,
  type ConfirmedHtfStructure,
  type StrategyVersionSpec,
} from '../index.js';

function makeBars(
  specs: ReadonlyArray<{
    o: string;
    h: string;
    l: string;
    c: string;
    closed?: boolean;
  }>,
  startUtcMs = Date.UTC(2026, 4, 4, 12, 0, 0),
): Candle[] {
  return specs.map((s, idx) => {
    const openTimeUtcMs = startUtcMs + idx * 900_000;
    return {
      openTimeUtcMs,
      closeTimeUtcMs: openTimeUtcMs + 900_000,
      open: s.o,
      high: s.h,
      low: s.l,
      close: s.c,
      volume: '100.0',
      isClosed: s.closed ?? true,
    };
  });
}

function makeStrategy(params: Record<string, unknown>): StrategyVersionSpec {
  return {
    ...DEFAULT_BASELINE_STRATEGY_VERSION,
    params: {
      ...DEFAULT_BASELINE_STRATEGY_VERSION.params,
      ...params,
    },
  };
}

describe('@liqora/analysis-engine edge cases (PD arrays, EQL/SSL sweeps, HTF bias, caps)', () => {
  it('returns clean empty state when no closed candles exist <= evaluationNowUtc', () => {
    const bars = makeBars([{ o: '100', h: '101', l: '99', c: '100', closed: false }]);
    const res = onCandleClosed(
      bars,
      [],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      bars[0]!.closeTimeUtcMs,
    );
    expect(res.atrLatest).toBeNull();
    expect(res.overlays).toEqual([]);
    expect(res.ltfBias).toBe('NEUTRAL');
    expect(res.equilibriumZone).toBeNull();
  });

  it('computes HTF directional bias across 1D, 4h, 1h alignments and conflicts without lookahead', () => {
    const bars = makeBars([{ o: '100.00', h: '101.00', l: '99.00', c: '100.50' }]);
    const now = bars[0]!.closeTimeUtcMs;

    const htfConflict: ConfirmedHtfStructure[] = [
      {
        id: 'b',
        tf: '1D',
        kind: 'BOS',
        direction: 'BULLISH',
        anchorTimeUtc: now - 5000,
        confirmedAtUtc: now - 1000,
      },
      {
        id: 'a',
        tf: '4h',
        kind: 'OB',
        direction: 'BEARISH',
        anchorTimeUtc: now - 4000,
        confirmedAtUtc: now - 1000,
      },
      {
        id: 'c',
        tf: '4h',
        kind: 'CHOCH',
        direction: 'BEARISH',
        anchorTimeUtc: now - 3000,
        confirmedAtUtc: now,
      },
    ];
    const conflictRes = onCandleClosed(bars, htfConflict, DEFAULT_BASELINE_STRATEGY_VERSION, now);
    expect(conflictRes.htfBias.overallBias).toBe('NEUTRAL');
    expect(conflictRes.htfBias.byTimeframe['1D']).toBe('BULLISH');
    expect(conflictRes.htfBias.byTimeframe['4h']).toBe('BEARISH');

    const htf1DOnly = onCandleClosed(
      bars,
      [
        {
          id: 'd1',
          tf: '1D',
          kind: 'BOS',
          direction: 'BEARISH',
          anchorTimeUtc: now - 2000,
          confirmedAtUtc: now,
        },
      ],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      now,
    );
    expect(htf1DOnly.htfBias.overallBias).toBe('BEARISH');

    const htf1hOnly = onCandleClosed(
      bars,
      [
        {
          id: 'h1',
          tf: '1h',
          kind: 'BOS',
          direction: 'BULLISH',
          anchorTimeUtc: now - 2000,
          confirmedAtUtc: now,
        },
      ],
      DEFAULT_BASELINE_STRATEGY_VERSION,
      now,
    );
    expect(htf1hOnly.htfBias.overallBias).toBe('BULLISH');
  });

  it('detects bullish FVG full_fill + inversion, bearish OB invalidation, and EQL SSL sweep', () => {
    // swingLookback=3, atrPeriod=7
    const bars = makeBars([
      { o: '105.00', h: '105.50', l: '104.50', c: '104.80' },
      { o: '104.80', h: '105.00', l: '103.50', c: '103.80' },
      { o: '103.80', h: '104.00', l: '102.00', c: '102.30' },
      { o: '102.30', h: '102.50', l: '100.00', c: '100.60' }, // bar 3: swing low #1 = 100.00 (confirms bar 6)
      { o: '100.60', h: '101.80', l: '100.40', c: '101.60' },
      { o: '101.60', h: '102.80', l: '101.40', c: '102.60' },
      { o: '102.60', h: '103.20', l: '102.20', c: '102.80' },
      { o: '102.80', h: '103.50', l: '101.50', c: '101.80' },
      { o: '101.80', h: '102.00', l: '100.80', c: '101.00' },
      { o: '101.00', h: '101.40', l: '100.02', c: '100.60' }, // bar 9: swing low #2 = 100.02 (confirms bar 12) -> EQL!
      { o: '100.60', h: '101.60', l: '100.40', c: '101.40' },
      { o: '101.40', h: '102.40', l: '101.20', c: '102.00' },
      { o: '102.00', h: '102.60', l: '101.60', c: '102.20' },
      { o: '102.20', h: '102.40', l: '99.40', c: '100.50' }, // bar 13: SSL sweep below 100.00, closes 100.50
      { o: '100.50', h: '104.50', l: '100.40', c: '104.30' }, // bar 14: bullish displacement -> Bullish FVG [102.40, 103.20] after bar 15
      { o: '104.30', h: '105.00', l: '103.20', c: '104.80' }, // bar 15: confirms Bullish FVG [102.40, 103.20]
      { o: '104.80', h: '105.20', l: '102.30', c: '103.00' }, // bar 16: full_fill mitigates Bullish FVG (low 102.30 <= 102.40)
      { o: '103.00', h: '103.20', l: '101.00', c: '101.20' }, // bar 17: closes < 102.40 -> INVERTED Bullish FVG; also Bearish displacement (prev bullish bar 15/16 -> Bearish OB)
      { o: '101.20', h: '101.40', l: '96.50', c: '96.70' }, // bar 18: Bearish displacement (prev bullish bar 15 -> Bearish OB)
      { o: '96.70', h: '106.20', l: '96.60', c: '106.00' }, // bar 19: invalidates bearish OB + breaks upside (CHoCH)
    ]);

    const strategy = makeStrategy({
      swingLookback: 3,
      atrPeriod: 7,
      fvgMitigation: 'full_fill',
      liquidityEqualToleranceAtr: 0.15,
      maxActiveZonesPerType: 3,
      priceScale: 2,
    });

    const full = onCandleClosed(bars, [], strategy, bars.at(-1)!.closeTimeUtcMs);

    const eql = full.liquidityPools.find((p) => p.poolKind === 'EQL');
    expect(eql).toBeDefined();
    expect(eql?.side).toBe('SSL');
    expect(eql?.status).toBe('SWEPT');

    const sslSweep = full.liquiditySweeps.find((s) => s.poolKind === 'EQL');
    expect(sslSweep).toBeDefined();
    expect(sslSweep?.sweepExtremePrice).toBe('99.40');

    const bullFvg = full.fairValueGaps.find(
      (g) => g.direction === 'BULLISH' && g.confirmedAtUtc === bars[15]!.closeTimeUtcMs,
    );
    expect(bullFvg).toBeDefined();
    expect(bullFvg?.status).toBe('INVERTED');
    expect(bullFvg?.mitigatedAtUtc).toBe(bars[16]!.closeTimeUtcMs);
    expect(bullFvg?.invertedAtUtc).toBe(bars[17]!.closeTimeUtcMs);

    const bearOb = full.orderBlocks.find((o) => o.direction === 'BEARISH');
    expect(bearOb).toBeDefined();
    expect(bearOb?.status).toBe('INVALIDATED');

    // Project back before bar 17 inversion/invalidation
    const projectedAt15 = projectAnalysisAsOf(full, bars[15]!.closeTimeUtcMs);
    const projFvg = projectedAt15.fairValueGaps.find((g) => g.id === bullFvg!.id);
    expect(projFvg?.status).toBe('ACTIVE');
    expect(projFvg?.mitigatedAtUtc).toBeNull();
    expect(projFvg?.invertedAtUtc).toBeNull();

    const projectedAt16 = projectAnalysisAsOf(full, bars[16]!.closeTimeUtcMs);
    expect(projectedAt16.fairValueGaps.find((g) => g.id === bullFvg!.id)?.status).toBe('MITIGATED');
  });

  it('caps active overlays cleanly via maxActiveZonesPerType', () => {
    // Generate 45 alternating candles with several FVGs/OBs/pools and cap at 3
    const specs: Array<{ o: string; h: string; l: string; c: string }> = [];
    for (let i = 0; i < 45; i += 1) {
      const base = 100 + (i % 6) * 2;
      if (i % 5 === 2) {
        specs.push({
          o: base.toFixed(2),
          h: (base + 5).toFixed(2),
          l: (base - 0.1).toFixed(2),
          c: (base + 4.8).toFixed(2),
        });
      } else {
        specs.push({
          o: base.toFixed(2),
          h: (base + 1).toFixed(2),
          l: (base - 1).toFixed(2),
          c: (base + (i % 2 === 0 ? 0.5 : -0.5)).toFixed(2),
        });
      }
    }
    const bars = makeBars(specs);
    const res = onCandleClosed(
      bars,
      [],
      makeStrategy({ swingLookback: 3, atrPeriod: 7, maxActiveZonesPerType: 3, priceScale: 2 }),
      bars.at(-1)!.closeTimeUtcMs,
    );
    expect(res.overlays.filter((o) => o.kind === 'OB').length).toBeLessThanOrEqual(6);
    expect(res.overlays.filter((o) => o.kind === 'FVG').length).toBeLessThanOrEqual(6);
  });
});
