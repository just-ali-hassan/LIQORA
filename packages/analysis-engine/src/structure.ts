import { formatScaledBigInt, type ScaledCandleInternal } from './math.js';
import type {
  BreakMode,
  ConfirmedHtfStructure,
  HtfBiasSummary,
  SmcBaselineParams,
  StructureBreak,
  SwingPoint,
  TrendBias,
} from './types.js';

export interface InternalSwingPoint extends SwingPoint {
  readonly priceScaled: bigint;
  readonly confirmBarIndex: number;
  readonly displayScale: number;
}

/**
 * Detects causal fractal Swing Highs and Swing Lows (`swingLookback` bars left & right).
 * Confirmation occurs strictly at `bar[i + N].closeTimeUtcMs`.
 */
export function detectSwings(
  bars: readonly ScaledCandleInternal[],
  params: SmcBaselineParams,
): InternalSwingPoint[] {
  const n = params.swingLookback;
  const swings: InternalSwingPoint[] = [];
  if (bars.length < n * 2 + 1) {
    return swings;
  }

  for (let i = n; i <= bars.length - 1 - n; i += 1) {
    const center = bars[i]!;
    const confirmBarIdx = i + n;
    const confirmBar = bars[confirmBarIdx]!;

    let isSwingHigh = true;
    let isSwingLow = true;

    for (let j = i - n; j < i; j += 1) {
      const left = bars[j]!;
      if (center.highScaled <= left.highScaled) {
        isSwingHigh = false;
      }
      if (center.lowScaled >= left.lowScaled) {
        isSwingLow = false;
      }
      if (!isSwingHigh && !isSwingLow) {
        break;
      }
    }

    if (isSwingHigh || isSwingLow) {
      for (let j = i + 1; j <= i + n; j += 1) {
        const right = bars[j]!;
        if (center.highScaled < right.highScaled) {
          isSwingHigh = false;
        }
        if (center.lowScaled > right.lowScaled) {
          isSwingLow = false;
        }
        if (!isSwingHigh && !isSwingLow) {
          break;
        }
      }
    }

    if (isSwingHigh) {
      swings.push({
        id: `sh_${center.openTimeUtcMs}`,
        kind: 'SWING_HIGH',
        barIndex: i,
        confirmBarIndex: confirmBarIdx,
        priceScaled: center.highScaled,
        displayScale: center.displayScale,
        price: formatScaledBigInt(center.highScaled, center.displayScale),
        anchorTimeUtc: center.openTimeUtcMs,
        confirmedAtUtc: confirmBar.closeTimeUtcMs,
      });
    }

    if (isSwingLow) {
      swings.push({
        id: `sl_${center.openTimeUtcMs}`,
        kind: 'SWING_LOW',
        barIndex: i,
        confirmBarIndex: confirmBarIdx,
        priceScaled: center.lowScaled,
        displayScale: center.displayScale,
        price: formatScaledBigInt(center.lowScaled, center.displayScale),
        anchorTimeUtc: center.openTimeUtcMs,
        confirmedAtUtc: confirmBar.closeTimeUtcMs,
      });
    }
  }

  return swings;
}

function didBreakUp(bar: ScaledCandleInternal, levelScaled: bigint, mode: BreakMode): boolean {
  return mode === 'wick' ? bar.highScaled > levelScaled : bar.closeScaled > levelScaled;
}

function didBreakDown(bar: ScaledCandleInternal, levelScaled: bigint, mode: BreakMode): boolean {
  return mode === 'wick' ? bar.lowScaled < levelScaled : bar.closeScaled < levelScaled;
}

/**
 * Walks closed bars chronologically and emits causal `BOS` and `CHOCH` events
 * strictly against already-confirmed swings (`confirmBarIndex <= b`).
 */
export function detectStructureBreaks(
  bars: readonly ScaledCandleInternal[],
  swings: readonly InternalSwingPoint[],
  params: SmcBaselineParams,
): { breaks: StructureBreak[]; ltfBias: TrendBias } {
  const breaks: StructureBreak[] = [];
  let ltfBias: TrendBias = 'NEUTRAL';

  const swingsByConfirmIdx = new Map<number, InternalSwingPoint[]>();
  for (const s of swings) {
    const list = swingsByConfirmIdx.get(s.confirmBarIndex);
    if (list) {
      list.push(s);
    } else {
      swingsByConfirmIdx.set(s.confirmBarIndex, [s]);
    }
  }

  let activeHigh: InternalSwingPoint | null = null;
  let activeHighBroken = false;
  let activeLow: InternalSwingPoint | null = null;
  let activeLowBroken = false;

  for (let b = 0; b < bars.length; b += 1) {
    const bar = bars[b]!;
    const newlyConfirmed = swingsByConfirmIdx.get(b);
    if (newlyConfirmed) {
      for (const swing of newlyConfirmed) {
        if (swing.kind === 'SWING_HIGH') {
          activeHigh = swing;
          activeHighBroken = false;
        } else {
          activeLow = swing;
          activeLowBroken = false;
        }
      }
    }

    const checkHighFirst = bar.closeScaled >= bar.openScaled;
    const checks: Array<'UP' | 'DOWN'> = checkHighFirst ? ['UP', 'DOWN'] : ['DOWN', 'UP'];

    for (const dir of checks) {
      if (dir === 'UP' && activeHigh && !activeHighBroken) {
        const expectedKind = ltfBias === 'BEARISH' ? 'CHOCH' : 'BOS';
        const mode = expectedKind === 'CHOCH' ? params.chochBreak : params.bosBreak;
        if (didBreakUp(bar, activeHigh.priceScaled, mode)) {
          breaks.push({
            id: `${expectedKind.toLowerCase()}_bull_${bar.openTimeUtcMs}`,
            kind: expectedKind,
            direction: 'BULLISH',
            breakMode: mode,
            brokenSwingId: activeHigh.id,
            price: activeHigh.price,
            anchorTimeUtc: activeHigh.anchorTimeUtc,
            breakTimeUtc: bar.openTimeUtcMs,
            confirmedAtUtc: bar.closeTimeUtcMs,
          });
          ltfBias = 'BULLISH';
          activeHighBroken = true;
        }
      }

      if (dir === 'DOWN' && activeLow && !activeLowBroken) {
        const expectedKind = ltfBias === 'BULLISH' ? 'CHOCH' : 'BOS';
        const mode = expectedKind === 'CHOCH' ? params.chochBreak : params.bosBreak;
        if (didBreakDown(bar, activeLow.priceScaled, mode)) {
          breaks.push({
            id: `${expectedKind.toLowerCase()}_bear_${bar.openTimeUtcMs}`,
            kind: expectedKind,
            direction: 'BEARISH',
            breakMode: mode,
            brokenSwingId: activeLow.id,
            price: activeLow.price,
            anchorTimeUtc: activeLow.anchorTimeUtc,
            breakTimeUtc: bar.openTimeUtcMs,
            confirmedAtUtc: bar.closeTimeUtcMs,
          });
          ltfBias = 'BEARISH';
          activeLowBroken = true;
        }
      }
    }
  }

  return { breaks, ltfBias };
}

/**
 * Enforces the HTF Anti-Leakage Rule (`FEATURE_DEVELOPMENT.md §2`):
 * filters `htfStructures` strictly to `confirmedAtUtc <= nowBarCloseUtcMs`
 * before deriving higher-timeframe directional bias.
 */
export function deriveHtfBias(
  htfStructures: readonly ConfirmedHtfStructure[],
  nowBarCloseUtcMs: number,
): { confirmedHtf: ConfirmedHtfStructure[]; htfBias: HtfBiasSummary } {
  const confirmedHtf = htfStructures
    .filter((s) => s.confirmedAtUtc <= nowBarCloseUtcMs)
    .slice()
    .sort((a, b) => {
      if (a.confirmedAtUtc !== b.confirmedAtUtc) {
        return a.confirmedAtUtc - b.confirmedAtUtc;
      }
      if (a.anchorTimeUtc !== b.anchorTimeUtc) {
        return a.anchorTimeUtc - b.anchorTimeUtc;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  let bias1D: TrendBias = 'NEUTRAL';
  let bias4h: TrendBias = 'NEUTRAL';
  let bias1h: TrendBias = 'NEUTRAL';

  for (const s of confirmedHtf) {
    if (s.kind !== 'BOS' && s.kind !== 'CHOCH') {
      continue;
    }
    if (s.tf === '1D') {
      bias1D = s.direction;
    } else if (s.tf === '4h') {
      bias4h = s.direction;
    } else if (s.tf === '1h') {
      bias1h = s.direction;
    }
  }

  let overallBias: TrendBias;
  if (bias1D !== 'NEUTRAL' && bias4h !== 'NEUTRAL') {
    overallBias = bias1D === bias4h ? bias4h : 'NEUTRAL';
  } else if (bias4h !== 'NEUTRAL') {
    overallBias = bias4h;
  } else if (bias1D !== 'NEUTRAL') {
    overallBias = bias1D;
  } else {
    overallBias = bias1h;
  }

  return {
    confirmedHtf,
    htfBias: {
      overallBias,
      byTimeframe: {
        '1D': bias1D,
        '4h': bias4h,
        '1h': bias1h,
      },
      confirmedCount: confirmedHtf.length,
    },
  };
}
