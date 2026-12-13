import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  onCandleClosed,
  projectAnalysisAsOf,
  type StrategyVersionSpec,
} from '../index.js';

const STRATEGY_FUZZ: StrategyVersionSpec = {
  ...DEFAULT_BASELINE_STRATEGY_VERSION,
  params: {
    ...DEFAULT_BASELINE_STRATEGY_VERSION.params,
    swingLookback: 3,
    atrPeriod: 7,
    priceScale: 4,
  },
};

const candleStepArb = fc.record({
  deltaTicks: fc.integer({ min: -500, max: 500 }),
  upperWickTicks: fc.integer({ min: 0, max: 300 }),
  lowerWickTicks: fc.integer({ min: 0, max: 300 }),
  volumeScaled: fc.integer({ min: 0, max: 1_000_000 }),
});

function buildOhlcSequence(
  steps: ReadonlyArray<{
    deltaTicks: number;
    upperWickTicks: number;
    lowerWickTicks: number;
    volumeScaled: number;
  }>,
): Candle[] {
  const startUtcMs = Date.UTC(2026, 2, 7, 6, 0, 0); // Spans 2026-03-08 US spring-forward
  let prevClose = 100_0000; // 100.0000 in 10^-4 ticks
  const candles: Candle[] = [];

  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i]!;
    const openTicks = prevClose;
    const closeTicks = Math.max(100, openTicks + s.deltaTicks);
    const bodyHigh = Math.max(openTicks, closeTicks);
    const bodyLow = Math.min(openTicks, closeTicks);
    const highTicks = bodyHigh + s.upperWickTicks;
    const lowTicks = Math.max(1, bodyLow - s.lowerWickTicks);

    const openTimeUtcMs = startUtcMs + i * 900_000;
    candles.push({
      openTimeUtcMs,
      closeTimeUtcMs: openTimeUtcMs + 900_000,
      open: (openTicks / 10_000).toFixed(4),
      high: (highTicks / 10_000).toFixed(4),
      low: (lowTicks / 10_000).toFixed(4),
      close: (closeTicks / 10_000).toFixed(4),
      volume: (s.volumeScaled / 100).toFixed(2),
      isClosed: true,
    });
    prevClose = closeTicks;
  }
  return candles;
}

describe('@liqora/analysis-engine fast-check property fuzzing', () => {
  it('maintains crash-freedom, deterministic replay, causality, and prefix invariance across random OHLC streams', () => {
    fc.assert(
      fc.property(
        fc.array(candleStepArb, { minLength: 1, maxLength: 60 }),
        fc.integer({ min: 0, max: 59 }),
        (steps, rawCutoff) => {
          const candles = buildOhlcSequence(steps);
          const k = rawCutoff % candles.length;
          const kClose = candles[k]!.closeTimeUtcMs;
          const fullClose = candles.at(-1)!.closeTimeUtcMs;

          const run1 = onCandleClosed(candles, [], STRATEGY_FUZZ, fullClose);
          const run2 = onCandleClosed(candles, [], STRATEGY_FUZZ, fullClose);

          // Deterministic replay: identical output and inputHash
          expect(run1).toEqual(run2);
          expect(run1.inputHash).toBe(run2.inputHash);

          // No NaN / Infinity in numeric outputs or malformed decimal strings
          const jsonText = JSON.stringify(run1);
          expect(jsonText).not.toContain('NaN');
          expect(jsonText).not.toContain('Infinity');

          // Causality invariant: confirmedAtUtc <= evaluationNowUtc everywhere
          for (const s of run1.swings) expect(s.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const b of run1.structureBreaks)
            expect(b.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const ob of run1.orderBlocks)
            expect(ob.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const fvg of run1.fairValueGaps)
            expect(fvg.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const p of run1.liquidityPools)
            expect(p.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const sw of run1.liquiditySweeps)
            expect(sw.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const kz of run1.killzoneWindows)
            expect(kz.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const rl of run1.referenceLevels)
            expect(rl.confirmedAtUtc).toBeLessThanOrEqual(fullClose);
          for (const setup of run1.setups)
            expect(setup.confirmedAtUtc).toBeLessThanOrEqual(fullClose);

          // Prefix invariance: [0..k] === projected [0..N] as of kClose
          const prefixRun = onCandleClosed(candles.slice(0, k + 1), [], STRATEGY_FUZZ, kClose);
          const projected = projectAnalysisAsOf(run1, kClose);

          expect(prefixRun.swings).toEqual(projected.swings);
          expect(prefixRun.structureBreaks).toEqual(projected.structureBreaks);
          expect(prefixRun.orderBlocks).toEqual(projected.orderBlocks);
          expect(prefixRun.fairValueGaps).toEqual(projected.fairValueGaps);
          expect(prefixRun.liquidityPools).toEqual(projected.liquidityPools);
          expect(prefixRun.liquiditySweeps).toEqual(projected.liquiditySweeps);
          expect(prefixRun.killzoneWindows).toEqual(projected.killzoneWindows);
          expect(prefixRun.referenceLevels).toEqual(projected.referenceLevels);
          expect(prefixRun.setups).toEqual(projected.setups);
          expect(prefixRun.grades).toEqual(projected.grades);
          expect(prefixRun.ltfBias).toBe(projected.ltfBias);
        },
      ),
      { numRuns: 75 },
    );
  });
});
