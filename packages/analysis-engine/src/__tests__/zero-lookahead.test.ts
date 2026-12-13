import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Candle } from '@liqora/contracts';
import {
  DEFAULT_BASELINE_STRATEGY_VERSION,
  onCandleClosed,
  projectAnalysisAsOf,
  type ConfirmedHtfStructure,
  type StrategyVersionSpec,
} from '../index.js';

function loadCandles(filename: string): { candles: Candle[]; strategy: StrategyVersionSpec } {
  const raw = readFileSync(new URL(`../../fixtures/${filename}`, import.meta.url), 'utf8');
  const parsed = JSON.parse(raw) as {
    candles: Candle[];
    strategyParams: Record<string, unknown>;
  };
  return {
    candles: parsed.candles,
    strategy: {
      ...DEFAULT_BASELINE_STRATEGY_VERSION,
      params: {
        ...DEFAULT_BASELINE_STRATEGY_VERSION.params,
        ...parsed.strategyParams,
      },
    },
  };
}

describe('@liqora/analysis-engine strict zero-lookahead & prefix invariance', () => {
  it('prefix [0..k] produces identical confirmed structures to [0..N] filtered to confirmedAtUtc <= candle[k].closeTimeUtcMs', () => {
    for (const filename of ['trend-bos-ob.json', 'eqh-sweep-fvg.json']) {
      const { candles, strategy } = loadCandles(filename);
      const fullEndUtc = candles.at(-1)!.closeTimeUtcMs;
      const fullResult = onCandleClosed(candles, [], strategy, fullEndUtc);

      for (let k = 0; k < candles.length; k += 1) {
        const kClose = candles[k]!.closeTimeUtcMs;
        const prefixSlice = candles.slice(0, k + 1);
        const prefixResult = onCandleClosed(prefixSlice, [], strategy, kClose);
        const projectedFull = projectAnalysisAsOf(fullResult, kClose);

        // Causality check: nothing may exist before confirmation
        for (const s of prefixResult.swings) expect(s.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const b of prefixResult.structureBreaks)
          expect(b.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const ob of prefixResult.orderBlocks)
          expect(ob.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const fvg of prefixResult.fairValueGaps)
          expect(fvg.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const p of prefixResult.liquidityPools)
          expect(p.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const sw of prefixResult.liquiditySweeps)
          expect(sw.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const kz of prefixResult.killzoneWindows)
          expect(kz.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const rl of prefixResult.referenceLevels)
          expect(rl.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        for (const setup of prefixResult.setups)
          expect(setup.confirmedAtUtc).toBeLessThanOrEqual(kClose);

        // Strict prefix invariance
        expect(prefixResult.swings).toEqual(projectedFull.swings);
        expect(prefixResult.structureBreaks).toEqual(projectedFull.structureBreaks);
        expect(prefixResult.orderBlocks).toEqual(projectedFull.orderBlocks);
        expect(prefixResult.fairValueGaps).toEqual(projectedFull.fairValueGaps);
        expect(prefixResult.liquidityPools).toEqual(projectedFull.liquidityPools);
        expect(prefixResult.liquiditySweeps).toEqual(projectedFull.liquiditySweeps);
        expect(prefixResult.killzoneBars).toEqual(projectedFull.killzoneBars);
        expect(prefixResult.killzoneWindows).toEqual(projectedFull.killzoneWindows);
        expect(prefixResult.referenceLevels).toEqual(projectedFull.referenceLevels);
        expect(prefixResult.setups).toEqual(projectedFull.setups);
        expect(prefixResult.grades).toEqual(projectedFull.grades);
        expect(prefixResult.ltfBias).toBe(projectedFull.ltfBias);
        if (prefixResult.equilibriumZone !== null) {
          expect(prefixResult.equilibriumZone.confirmedAtUtc).toBeLessThanOrEqual(kClose);
        }
      }
    }
  });

  it('mutating future bars [k+1..N] yields bit-for-bit identical AnalysisStepResult at evaluationNowUtc = candle[k].closeTimeUtcMs', () => {
    const { candles, strategy } = loadCandles('trend-bos-ob.json');
    const k = 17;
    const kClose = candles[k]!.closeTimeUtcMs;

    const baselineAtK = onCandleClosed(candles.slice(0, k + 1), [], strategy, kClose);
    const mutatedFuture = candles.map((c, idx) =>
      idx > k
        ? {
            ...c,
            open: '999.00',
            high: '1200.00',
            low: '10.00',
            close: '1150.00',
          }
        : c,
    );
    const withMutatedFutureAtK = onCandleClosed(mutatedFuture, [], strategy, kClose);

    expect(withMutatedFutureAtK).toEqual(baselineAtK);
    expect(withMutatedFutureAtK.inputHash).toBe(baselineAtK.inputHash);
  });

  it('excludes unclosed forming candles and future-confirmed HTF structures', () => {
    const { candles, strategy } = loadCandles('trend-bos-ob.json');
    const k = 18;
    const kClose = candles[k]!.closeTimeUtcMs;

    const withUnclosedTail: Candle[] = [
      ...candles.slice(0, k + 1),
      {
        ...candles[k + 1]!,
        closeTimeUtcMs: kClose, // even if closeTimeUtcMs <= now, isClosed=false must be excluded
        isClosed: false,
      },
    ];

    const htfStructures: ConfirmedHtfStructure[] = [
      {
        id: 'htf_confirmed',
        tf: '4h',
        kind: 'BOS',
        direction: 'BULLISH',
        anchorTimeUtc: kClose - 3_600_000,
        confirmedAtUtc: kClose,
      },
      {
        id: 'htf_future_leak',
        tf: '4h',
        kind: 'CHOCH',
        direction: 'BEARISH',
        anchorTimeUtc: kClose - 900_000,
        confirmedAtUtc: kClose + 1,
      },
    ];

    const res = onCandleClosed(withUnclosedTail, htfStructures, strategy, kClose);
    const clean = onCandleClosed(candles.slice(0, k + 1), [htfStructures[0]!], strategy, kClose);

    expect(res).toEqual(clean);
    expect(res.htfBias.overallBias).toBe('BULLISH');
    expect(res.htfBias.confirmedCount).toBe(1);
  });
});
