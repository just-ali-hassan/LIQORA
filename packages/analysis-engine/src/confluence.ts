import type {
  Candle,
  HtfTimeframe,
  MtfAlignment,
  MtfConfluence,
  Timeframe,
} from '@liqora/contracts';
import { computeWilderAtrScaled, resolveSmcParams, toScaledCandles } from './math.js';
import { detectFairValueGaps, detectOrderBlocks } from './pd-arrays.js';
import { deriveHtfBias, detectStructureBreaks, detectSwings } from './structure.js';
import type {
  ConfirmedHtfStructure,
  HtfBiasSummary,
  StrategyVersionSpec,
  TrendBias,
} from './types.js';

const HTF_TIMEFRAMES_DESC: readonly HtfTimeframe[] = ['1D', '4h', '1h'];

const HIGHER_TIMEFRAMES_FOR: Record<Timeframe, readonly HtfTimeframe[]> = {
  '15m': ['1D', '4h', '1h'],
  '1h': ['1D', '4h'],
  '4h': ['1D'],
  '1D': [],
};

/**
 * Computes deterministic Multi-Timeframe (MTF) confluence strictly from structures
 * confirmed `<= nowBarCloseUtcMs` (`FEATURE_DEVELOPMENT.md §2`, `PRD.md §3.3`).
 */
export function computeMtfConfluence(
  htfStructures: readonly ConfirmedHtfStructure[],
  ltfBias: TrendBias,
  nowBarCloseUtcMs: number,
): {
  confirmedHtf: ConfirmedHtfStructure[];
  htfBias: HtfBiasSummary;
  mtfConfluence: MtfConfluence;
} {
  const { confirmedHtf, htfBias } = deriveHtfBias(htfStructures, nowBarCloseUtcMs);

  const alignedTimeframes: HtfTimeframe[] = [];
  const conflictingTimeframes: HtfTimeframe[] = [];

  for (const tf of HTF_TIMEFRAMES_DESC) {
    const tfBias = htfBias.byTimeframe[tf];
    if (tfBias === 'NEUTRAL' || ltfBias === 'NEUTRAL') {
      continue;
    }
    if (tfBias === ltfBias) {
      alignedTimeframes.push(tf);
    } else {
      conflictingTimeframes.push(tf);
    }
  }

  let alignment: MtfAlignment = 'NEUTRAL';
  if (htfBias.overallBias !== 'NEUTRAL' && ltfBias !== 'NEUTRAL') {
    if (htfBias.overallBias === ltfBias) {
      alignment = ltfBias === 'BULLISH' ? 'ALIGNED_BULLISH' : 'ALIGNED_BEARISH';
    } else {
      alignment = 'CONFLICT';
    }
  } else if (conflictingTimeframes.length > 0 && alignedTimeframes.length === 0) {
    alignment = 'CONFLICT';
  }

  let htfStructureCount = 0;
  let htfPoiCount = 0;
  for (const item of confirmedHtf) {
    if (item.kind === 'BOS' || item.kind === 'CHOCH') {
      htfStructureCount += 1;
    } else if (item.kind === 'OB' || item.kind === 'FVG') {
      htfPoiCount += 1;
    }
  }

  // Deterministic 0..100 confluence score weighted toward 1D (35), 4h (35), 1h (20), HTF POIs (10)
  let rawScore = 0;
  const weights: Record<HtfTimeframe, number> = { '1D': 35, '4h': 35, '1h': 20 };
  for (const tf of alignedTimeframes) {
    rawScore += weights[tf];
  }
  for (const tf of conflictingTimeframes) {
    rawScore -= Math.trunc(weights[tf] / 2);
  }
  if (htfPoiCount > 0 && (alignment === 'ALIGNED_BULLISH' || alignment === 'ALIGNED_BEARISH')) {
    rawScore += 10;
  }
  const confluenceScore = Math.max(0, Math.min(100, rawScore));

  return {
    confirmedHtf,
    htfBias,
    mtfConfluence: {
      htfBias,
      ltfBias,
      alignment,
      alignedTimeframes,
      conflictingTimeframes,
      htfStructureCount,
      htfPoiCount,
      confluenceScore,
    },
  };
}

/**
 * Extracts strictly causal confirmed HTF structures (`SWING_HIGH`, `SWING_LOW`, `BOS`, `CHOCH`,
 * active `OB`, active `FVG`) from closed candles on higher timeframes (`1D`, `4h`, `1h`).
 * Zero lookahead: only closed candles with `closeTimeUtcMs <= nowBarCloseUtcMs` are evaluated,
 * and every emitted structure satisfies `confirmedAtUtc <= nowBarCloseUtcMs`.
 */
export function buildMtfHtfStructures(
  candlesByTf: Partial<Record<Timeframe, readonly Candle[]>>,
  entryTf: Timeframe,
  strategyVersion: StrategyVersionSpec,
  nowBarCloseUtcMs: number,
): ConfirmedHtfStructure[] {
  const targetHtfList = HIGHER_TIMEFRAMES_FOR[entryTf];
  if (targetHtfList.length === 0) {
    return [];
  }

  const params = resolveSmcParams(strategyVersion.params);
  const collected: ConfirmedHtfStructure[] = [];

  for (const htf of targetHtfList) {
    const rawCandles = candlesByTf[htf];
    if (!rawCandles || rawCandles.length === 0) {
      continue;
    }

    const causal = rawCandles
      .filter((c) => c.isClosed && c.closeTimeUtcMs <= nowBarCloseUtcMs)
      .slice()
      .sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs || a.closeTimeUtcMs - b.closeTimeUtcMs);

    if (causal.length === 0) {
      continue;
    }

    const bars = toScaledCandles(causal, params.priceScale);
    const atrSeries = computeWilderAtrScaled(bars, params.atrPeriod);
    const swings = detectSwings(bars, params);
    const { breaks } = detectStructureBreaks(bars, swings, params);
    const orderBlocks = detectOrderBlocks(bars, atrSeries, params);
    const fairValueGaps = detectFairValueGaps(bars, atrSeries, params);

    for (const s of swings) {
      collected.push({
        id: `${htf}_${s.id}`,
        tf: htf,
        kind: s.kind,
        direction: s.kind === 'SWING_HIGH' ? 'BEARISH' : 'BULLISH',
        anchorTimeUtc: s.anchorTimeUtc,
        confirmedAtUtc: s.confirmedAtUtc,
        price: s.price,
      });
    }

    for (const brk of breaks) {
      collected.push({
        id: `${htf}_${brk.id}`,
        tf: htf,
        kind: brk.kind,
        direction: brk.direction,
        anchorTimeUtc: brk.anchorTimeUtc,
        confirmedAtUtc: brk.confirmedAtUtc,
        price: brk.price,
      });
    }

    for (const ob of orderBlocks) {
      if (ob.status === 'INVALIDATED') {
        continue;
      }
      collected.push({
        id: `${htf}_${ob.id}`,
        tf: htf,
        kind: 'OB',
        direction: ob.direction,
        anchorTimeUtc: ob.anchorTimeUtc,
        confirmedAtUtc: ob.confirmedAtUtc,
        highPrice: ob.highPrice,
        lowPrice: ob.lowPrice,
      });
    }

    for (const fvg of fairValueGaps) {
      if (fvg.status === 'INVERTED') {
        continue;
      }
      collected.push({
        id: `${htf}_${fvg.id}`,
        tf: htf,
        kind: 'FVG',
        direction: fvg.direction,
        anchorTimeUtc: fvg.anchorTimeUtc,
        confirmedAtUtc: fvg.confirmedAtUtc,
        highPrice: fvg.highPrice,
        lowPrice: fvg.lowPrice,
      });
    }
  }

  return collected.sort(
    (a, b) =>
      a.confirmedAtUtc - b.confirmedAtUtc ||
      a.anchorTimeUtc - b.anchorTimeUtc ||
      a.id.localeCompare(b.id),
  );
}
