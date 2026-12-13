import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  onCandleClosed,
  type StrategyVersionSpec,
} from '../index.js';

function loadFixture<T>(filename: string): T {
  const raw = readFileSync(new URL(`../../fixtures/${filename}`, import.meta.url), 'utf8');
  return JSON.parse(raw) as T;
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

describe('@liqora/analysis-engine Golden-Dataset fixtures', () => {
  it('trend-bos-ob.json: detects swings, bullish BOS, bullish OB, and causal OB mitigation', () => {
    const fixture = loadFixture<{
      strategyParams: Record<string, unknown>;
      candles: Candle[];
      expected: {
        swings: Array<{
          kind: string;
          barIndex: number;
          price: string;
          anchorTimeUtc: number;
          confirmedAtUtc: number;
        }>;
        structureBreaks: Array<{
          kind: string;
          direction: string;
          price: string;
          anchorTimeUtc: number;
          confirmedAtUtc: number;
        }>;
        orderBlock: {
          direction: string;
          highPrice: string;
          lowPrice: string;
          anchorTimeUtc: number;
          confirmedAtUtc: number;
          mitigatedAtUtc: number;
          status: string;
        };
        ltfBias: string;
      };
    }>('trend-bos-ob.json');

    const lastBar = fixture.candles.at(-1)!;
    const result = onCandleClosed(
      fixture.candles,
      [],
      makeStrategy(fixture.strategyParams),
      lastBar.closeTimeUtcMs,
    );

    expect(result.ltfBias).toBe(fixture.expected.ltfBias);

    for (const expSwing of fixture.expected.swings) {
      const match = result.swings.find(
        (s) => s.kind === expSwing.kind && s.barIndex === expSwing.barIndex,
      );
      expect(match).toBeDefined();
      expect(match?.price).toBe(expSwing.price);
      expect(match?.anchorTimeUtc).toBe(expSwing.anchorTimeUtc);
      expect(match?.confirmedAtUtc).toBe(expSwing.confirmedAtUtc);
    }

    for (const expBreak of fixture.expected.structureBreaks) {
      const match = result.structureBreaks.find(
        (b) => b.kind === expBreak.kind && b.confirmedAtUtc === expBreak.confirmedAtUtc,
      );
      expect(match).toBeDefined();
      expect(match?.direction).toBe(expBreak.direction);
      expect(match?.price).toBe(expBreak.price);
      expect(match?.anchorTimeUtc).toBe(expBreak.anchorTimeUtc);
    }

    const obMatch = result.orderBlocks.find(
      (ob) => ob.anchorTimeUtc === fixture.expected.orderBlock.anchorTimeUtc,
    );
    expect(obMatch).toBeDefined();
    expect(obMatch?.direction).toBe(fixture.expected.orderBlock.direction);
    expect(obMatch?.highPrice).toBe(fixture.expected.orderBlock.highPrice);
    expect(obMatch?.lowPrice).toBe(fixture.expected.orderBlock.lowPrice);
    expect(obMatch?.confirmedAtUtc).toBe(fixture.expected.orderBlock.confirmedAtUtc);
    expect(obMatch?.mitigatedAtUtc).toBe(fixture.expected.orderBlock.mitigatedAtUtc);
    expect(obMatch?.status).toBe(fixture.expected.orderBlock.status);

    expect(result.overlays.every((o) => o.isPlaceholder === false)).toBe(true);
    expect(result.equilibriumZone).not.toBeNull();
  });

  it('eqh-sweep-fvg.json: detects EQH liquidity pool, BSL sweep, bearish FVG, and 50% CE mitigation', () => {
    const fixture = loadFixture<{
      strategyParams: Record<string, unknown>;
      candles: Candle[];
      expected: {
        eqhPool: {
          poolKind: string;
          side: string;
          price: string;
          anchorTimeUtc: number;
          confirmedAtUtc: number;
        };
        sweep: {
          poolKind: string;
          side: string;
          levelPrice: string;
          sweepExtremePrice: string;
          anchorTimeUtc: number;
          confirmedAtUtc: number;
        };
        fvg: {
          direction: string;
          highPrice: string;
          lowPrice: string;
          cePrice: string;
          gapWidth: string;
          anchorTimeUtc: number;
          confirmedAtUtc: number;
          mitigatedAtUtc: number;
          status: string;
        };
      };
    }>('eqh-sweep-fvg.json');

    const lastBar = fixture.candles.at(-1)!;
    const result = onCandleClosed(
      fixture.candles,
      [],
      makeStrategy(fixture.strategyParams),
      lastBar.closeTimeUtcMs,
    );

    const eqhPool = result.liquidityPools.find((p) => p.poolKind === 'EQH');
    expect(eqhPool).toBeDefined();
    expect(eqhPool?.side).toBe(fixture.expected.eqhPool.side);
    expect(eqhPool?.price).toBe(fixture.expected.eqhPool.price);
    expect(eqhPool?.anchorTimeUtc).toBe(fixture.expected.eqhPool.anchorTimeUtc);
    expect(eqhPool?.confirmedAtUtc).toBe(fixture.expected.eqhPool.confirmedAtUtc);

    const sweep = result.liquiditySweeps.find((s) => s.poolKind === 'EQH');
    expect(sweep).toBeDefined();
    expect(sweep?.side).toBe(fixture.expected.sweep.side);
    expect(sweep?.levelPrice).toBe(fixture.expected.sweep.levelPrice);
    expect(sweep?.sweepExtremePrice).toBe(fixture.expected.sweep.sweepExtremePrice);
    expect(sweep?.anchorTimeUtc).toBe(fixture.expected.sweep.anchorTimeUtc);
    expect(sweep?.confirmedAtUtc).toBe(fixture.expected.sweep.confirmedAtUtc);

    const fvg = result.fairValueGaps.find(
      (g) => g.anchorTimeUtc === fixture.expected.fvg.anchorTimeUtc,
    );
    expect(fvg).toBeDefined();
    expect(fvg?.direction).toBe(fixture.expected.fvg.direction);
    expect(fvg?.highPrice).toBe(fixture.expected.fvg.highPrice);
    expect(fvg?.lowPrice).toBe(fixture.expected.fvg.lowPrice);
    expect(fvg?.cePrice).toBe(fixture.expected.fvg.cePrice);
    expect(fvg?.gapWidth).toBe(fixture.expected.fvg.gapWidth);
    expect(fvg?.confirmedAtUtc).toBe(fixture.expected.fvg.confirmedAtUtc);
    expect(fvg?.mitigatedAtUtc).toBe(fixture.expected.fvg.mitigatedAtUtc);
    expect(fvg?.status).toBe(fixture.expected.fvg.status);
  });

  it('zero-range-doji.json: handles flat zero-range bars safely with zero NaN or divisions by zero', () => {
    const fixture = loadFixture<{
      strategyParams: Record<string, unknown>;
      candles: Candle[];
      expected: {
        atrLatest: string;
        swingsCount: number;
        structureBreaksCount: number;
        orderBlocksCount: number;
        fairValueGapsCount: number;
        liquidityPoolsCount: number;
        equilibriumZone: null;
        ltfBias: string;
      };
    }>('zero-range-doji.json');

    const lastBar = fixture.candles.at(-1)!;
    const result = onCandleClosed(
      fixture.candles,
      [],
      makeStrategy(fixture.strategyParams),
      lastBar.closeTimeUtcMs,
    );

    expect(result.atrLatest).toBe(fixture.expected.atrLatest);
    expect(result.swings).toHaveLength(fixture.expected.swingsCount);
    expect(result.structureBreaks).toHaveLength(fixture.expected.structureBreaksCount);
    expect(result.orderBlocks).toHaveLength(fixture.expected.orderBlocksCount);
    expect(result.fairValueGaps).toHaveLength(fixture.expected.fairValueGapsCount);
    expect(result.liquidityPools).toHaveLength(fixture.expected.liquidityPoolsCount);
    expect(result.equilibriumZone).toBeNull();
    expect(result.ltfBias).toBe(fixture.expected.ltfBias);
  });

  it('detects CHoCH reversal and respects wick vs body_close break modes', () => {
    // Construct a short bearish-then-bullish CHoCH sequence with swingLookback=3
    const baseTime = 1_780_500_000_000;
    const highs = [
      105, 104, 103, 102, 101, 102, 103, 106, 104, 103, 102, 100, 99, 98, 99, 100, 101, 107,
    ];
    const lows = [
      104, 103, 102, 101, 99, 100, 101, 104, 103, 102, 100, 98, 97, 96, 97, 98, 99, 100,
    ];
    const closes = [
      104.5, 103.5, 102.5, 101.5, 99.5, 101, 102, 105, 103.5, 102.5, 100.5, 98.5, 97.5, 96.5, 98,
      99, 100.5, 105,
    ];
    const candles: Candle[] = highs.map((h, i) => ({
      openTimeUtcMs: baseTime + i * 900_000,
      closeTimeUtcMs: baseTime + (i + 1) * 900_000,
      open: (i === 0 ? 104.8 : closes[i - 1]!).toFixed(2),
      high: h.toFixed(2),
      low: lows[i]!.toFixed(2),
      close: closes[i]!.toFixed(2),
      volume: '100.0',
      isClosed: true,
    }));

    // At index 13 low=96 (confirmed at 16) breaks index 4 low=99 -> BEARISH BOS at bar 11 (close 98.5 < 99)
    // At index 7 high=106 (confirmed at 10) -> index 17 close=105 (wick=107) breaks 106 ONLY in wick mode, NOT body_close mode!
    const bodyCloseRes = onCandleClosed(
      candles,
      [],
      makeStrategy({
        swingLookback: 3,
        atrPeriod: 7,
        bosBreak: 'body_close',
        chochBreak: 'body_close',
        priceScale: 2,
      }),
      candles.at(-1)!.closeTimeUtcMs,
    );
    expect(
      bodyCloseRes.structureBreaks.some((b) => b.kind === 'BOS' && b.direction === 'BEARISH'),
    ).toBe(true);
    expect(bodyCloseRes.structureBreaks.some((b) => b.kind === 'CHOCH')).toBe(false);

    const wickChochRes = onCandleClosed(
      candles,
      [],
      makeStrategy({
        swingLookback: 3,
        atrPeriod: 7,
        bosBreak: 'body_close',
        chochBreak: 'wick',
        priceScale: 2,
      }),
      candles.at(-1)!.closeTimeUtcMs,
    );
    const choch = wickChochRes.structureBreaks.find((b) => b.kind === 'CHOCH');
    expect(choch).toBeDefined();
    expect(choch?.direction).toBe('BULLISH');
    expect(choch?.breakMode).toBe('wick');
  });
});
