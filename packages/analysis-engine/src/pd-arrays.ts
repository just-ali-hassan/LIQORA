import {
  PARAM_SCALE_DENOM,
  absBigInt,
  formatScaledBigInt,
  scaleParameterNumber,
  type ScaledCandleInternal,
} from './math.js';
import type { InternalSwingPoint } from './structure.js';
import type { EquilibriumZone, FairValueGap, OrderBlock, SmcBaselineParams } from './types.js';

const MAX_OB_SEARCH_LOOKBACK = 10;

/**
 * Checks displacement thresholds strictly in scaled BigInt arithmetic (`zero-range` guarded).
 */
export function isDisplacementBar(
  bar: ScaledCandleInternal,
  atrScaled: bigint,
  params: SmcBaselineParams,
): 'BULLISH' | 'BEARISH' | null {
  const range = bar.highScaled - bar.lowScaled;
  const body = absBigInt(bar.closeScaled - bar.openScaled);
  if (range <= 0n || body <= 0n || atrScaled <= 0n) {
    return null;
  }

  const minBodyAtr = scaleParameterNumber(params.minDisplacementBodyAtr);
  const minBodyRatio = scaleParameterNumber(params.minDisplacementBodyRatio);

  const passesAtr = body * PARAM_SCALE_DENOM >= atrScaled * minBodyAtr;
  const passesRatio = body * PARAM_SCALE_DENOM >= range * minBodyRatio;

  if (!passesAtr || !passesRatio) {
    return null;
  }
  return bar.closeScaled > bar.openScaled ? 'BULLISH' : 'BEARISH';
}

/**
 * Detects 3-candle Fair Value Gaps (`bar[i-2]` to `bar[i]`) filtered by `minFvgAtrMultiple`,
 * and tracks causal mitigation (`50_pct_ce` or `full_fill`) and inversion on bars `> i`.
 */
export function detectFairValueGaps(
  bars: readonly ScaledCandleInternal[],
  atrSeries: readonly bigint[],
  params: SmcBaselineParams,
): FairValueGap[] {
  const gaps: FairValueGap[] = [];
  if (bars.length < 3) {
    return gaps;
  }

  const minFvgAtr = scaleParameterNumber(params.minFvgAtrMultiple);

  for (let i = 2; i < bars.length; i += 1) {
    const first = bars[i - 2]!;
    const middle = bars[i - 1]!;
    const third = bars[i]!;
    const atr = atrSeries[i] ?? 0n;
    if (atr <= 0n) {
      continue;
    }

    let direction: 'BULLISH' | 'BEARISH' | null = null;
    let lowScaled = 0n;
    let highScaled = 0n;

    if (third.lowScaled > first.highScaled) {
      direction = 'BULLISH';
      lowScaled = first.highScaled;
      highScaled = third.lowScaled;
    } else if (third.highScaled < first.lowScaled) {
      direction = 'BEARISH';
      lowScaled = third.highScaled;
      highScaled = first.lowScaled;
    }

    if (direction === null) {
      continue;
    }

    const gapWidthScaled = highScaled - lowScaled;
    if (gapWidthScaled <= 0n || gapWidthScaled * PARAM_SCALE_DENOM < atr * minFvgAtr) {
      continue;
    }

    const ceScaled = (highScaled + lowScaled) / 2n;
    const displayScale = Math.max(first.displayScale, middle.displayScale, third.displayScale);

    let mitigatedAtUtc: number | null = null;
    let invertedAtUtc: number | null = null;

    for (let m = i + 1; m < bars.length; m += 1) {
      const barM = bars[m]!;
      if (direction === 'BULLISH') {
        if (mitigatedAtUtc === null) {
          const hit =
            params.fvgMitigation === '50_pct_ce'
              ? barM.lowScaled <= ceScaled
              : barM.lowScaled <= lowScaled;
          if (hit) {
            mitigatedAtUtc = barM.closeTimeUtcMs;
          }
        }
        if (invertedAtUtc === null && barM.closeScaled < lowScaled) {
          invertedAtUtc = barM.closeTimeUtcMs;
        }
      } else {
        if (mitigatedAtUtc === null) {
          const hit =
            params.fvgMitigation === '50_pct_ce'
              ? barM.highScaled >= ceScaled
              : barM.highScaled >= highScaled;
          if (hit) {
            mitigatedAtUtc = barM.closeTimeUtcMs;
          }
        }
        if (invertedAtUtc === null && barM.closeScaled > highScaled) {
          invertedAtUtc = barM.closeTimeUtcMs;
        }
      }

      if (mitigatedAtUtc !== null && invertedAtUtc !== null) {
        break;
      }
    }

    const status: FairValueGap['status'] =
      invertedAtUtc !== null ? 'INVERTED' : mitigatedAtUtc !== null ? 'MITIGATED' : 'ACTIVE';

    gaps.push({
      id: `fvg_${direction === 'BULLISH' ? 'bull' : 'bear'}_${middle.openTimeUtcMs}`,
      direction,
      highPrice: formatScaledBigInt(highScaled, displayScale),
      lowPrice: formatScaledBigInt(lowScaled, displayScale),
      cePrice: formatScaledBigInt(ceScaled, displayScale),
      gapWidth: formatScaledBigInt(gapWidthScaled, displayScale),
      anchorTimeUtc: middle.openTimeUtcMs,
      confirmedAtUtc: third.closeTimeUtcMs,
      mitigatedAtUtc,
      invertedAtUtc,
      status,
    });
  }

  return gaps;
}

/**
 * Detects Order Blocks (`last_opposite_candle_before_displacement`) and tracks
 * causal mitigation and invalidation strictly on subsequent closed bars (`m > d`).
 */
export function detectOrderBlocks(
  bars: readonly ScaledCandleInternal[],
  atrSeries: readonly bigint[],
  params: SmcBaselineParams,
): OrderBlock[] {
  const blocks: OrderBlock[] = [];
  const seenAnchors = new Set<string>();

  for (let d = 1; d < bars.length; d += 1) {
    const dispBar = bars[d]!;
    const dispDir = isDisplacementBar(dispBar, atrSeries[d] ?? 0n, params);
    if (dispDir === null) {
      continue;
    }

    let obIdx = -1;
    const minSearchIdx = Math.max(0, d - MAX_OB_SEARCH_LOOKBACK);
    for (let j = d - 1; j >= minSearchIdx; j -= 1) {
      const candidate = bars[j]!;
      const isOpposite =
        dispDir === 'BULLISH'
          ? candidate.closeScaled < candidate.openScaled
          : candidate.closeScaled > candidate.openScaled;
      if (isOpposite) {
        obIdx = j;
        break;
      }
    }

    if (obIdx === -1) {
      continue;
    }

    const obBar = bars[obIdx]!;
    const dedupKey = `${dispDir}_${obBar.openTimeUtcMs}`;
    if (seenAnchors.has(dedupKey)) {
      continue;
    }
    seenAnchors.add(dedupKey);

    const highScaled = obBar.highScaled;
    const lowScaled = obBar.lowScaled;
    const midScaled = (highScaled + lowScaled) / 2n;

    let mitigatedAtUtc: number | null = null;
    let invalidatedAtUtc: number | null = null;

    for (let m = d + 1; m < bars.length; m += 1) {
      const barM = bars[m]!;
      if (dispDir === 'BULLISH') {
        if (mitigatedAtUtc === null && barM.lowScaled <= highScaled) {
          mitigatedAtUtc = barM.closeTimeUtcMs;
        }
        if (invalidatedAtUtc === null && barM.closeScaled < lowScaled) {
          invalidatedAtUtc = barM.closeTimeUtcMs;
        }
      } else {
        if (mitigatedAtUtc === null && barM.highScaled >= lowScaled) {
          mitigatedAtUtc = barM.closeTimeUtcMs;
        }
        if (invalidatedAtUtc === null && barM.closeScaled > highScaled) {
          invalidatedAtUtc = barM.closeTimeUtcMs;
        }
      }

      if (mitigatedAtUtc !== null && invalidatedAtUtc !== null) {
        break;
      }
    }

    const status: OrderBlock['status'] =
      invalidatedAtUtc !== null ? 'INVALIDATED' : mitigatedAtUtc !== null ? 'MITIGATED' : 'ACTIVE';

    blocks.push({
      id: `ob_${dispDir === 'BULLISH' ? 'bull' : 'bear'}_${obBar.openTimeUtcMs}`,
      direction: dispDir,
      highPrice: formatScaledBigInt(highScaled, obBar.displayScale),
      lowPrice: formatScaledBigInt(lowScaled, obBar.displayScale),
      midPrice: formatScaledBigInt(midScaled, obBar.displayScale),
      anchorTimeUtc: obBar.openTimeUtcMs,
      displacementTimeUtc: dispBar.openTimeUtcMs,
      confirmedAtUtc: dispBar.closeTimeUtcMs,
      mitigatedAtUtc,
      invalidatedAtUtc,
      status,
    });
  }

  return blocks;
}

/**
 * Computes the Premium/Discount 50% equilibrium dealing range from the latest
 * confirmed Swing High and Swing Low.
 */
export function detectEquilibriumZone(
  bars: readonly ScaledCandleInternal[],
  swings: readonly InternalSwingPoint[],
): EquilibriumZone | null {
  if (bars.length === 0) {
    return null;
  }

  let latestHigh: InternalSwingPoint | null = null;
  let latestLow: InternalSwingPoint | null = null;
  for (const s of swings) {
    if (s.kind === 'SWING_HIGH') {
      latestHigh = s;
    } else {
      latestLow = s;
    }
  }

  if (!latestHigh || !latestLow || latestHigh.priceScaled <= latestLow.priceScaled) {
    return null;
  }

  const eqScaled = (latestHigh.priceScaled + latestLow.priceScaled) / 2n;
  const lastBar = bars.at(-1)!;
  const displayScale = Math.max(latestHigh.displayScale, latestLow.displayScale);

  const currentZone: EquilibriumZone['currentZone'] =
    lastBar.closeScaled > eqScaled
      ? 'PREMIUM'
      : lastBar.closeScaled < eqScaled
        ? 'DISCOUNT'
        : 'EQUILIBRIUM';

  const anchorTimeUtc = Math.min(latestHigh.anchorTimeUtc, latestLow.anchorTimeUtc);
  const confirmedAtUtc = Math.max(latestHigh.confirmedAtUtc, latestLow.confirmedAtUtc);

  return {
    id: `eq_${latestHigh.id}_${latestLow.id}`,
    swingHighId: latestHigh.id,
    swingLowId: latestLow.id,
    rangeHighPrice: latestHigh.price,
    rangeLowPrice: latestLow.price,
    equilibriumPrice: formatScaledBigInt(eqScaled, displayScale),
    currentZone,
    anchorTimeUtc,
    confirmedAtUtc,
  };
}
