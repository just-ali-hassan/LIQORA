import {
  PARAM_SCALE_DENOM,
  absBigInt,
  formatScaledBigInt,
  maxBigInt,
  minBigInt,
  scaleParameterNumber,
  type ScaledCandleInternal,
} from './math.js';
import type { InternalSwingPoint } from './structure.js';
import type { LiquidityPool, LiquiditySweep, SmcBaselineParams } from './types.js';

interface PoolCandidate {
  readonly id: string;
  readonly poolKind: LiquidityPool['poolKind'];
  readonly side: LiquidityPool['side'];
  readonly priceScaled: bigint;
  readonly displayScale: number;
  readonly price: string;
  readonly memberSwingIds: readonly string[];
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly confirmBarIndex: number;
}

function trackPoolSweepAndConsumption(
  pool: PoolCandidate,
  bars: readonly ScaledCandleInternal[],
): { poolResult: LiquidityPool; sweep: LiquiditySweep | null } {
  let sweptAtUtc: number | null = null;
  let consumedAtUtc: number | null = null;
  let sweep: LiquiditySweep | null = null;

  for (let m = pool.confirmBarIndex + 1; m < bars.length; m += 1) {
    const barM = bars[m]!;
    if (pool.side === 'BSL') {
      if (barM.highScaled > pool.priceScaled) {
        if (barM.closeScaled < pool.priceScaled) {
          sweptAtUtc = barM.closeTimeUtcMs;
          sweep = {
            id: `sweep_${pool.id}_${barM.openTimeUtcMs}`,
            poolId: pool.id,
            poolKind: pool.poolKind,
            side: 'BSL',
            levelPrice: pool.price,
            sweepExtremePrice: formatScaledBigInt(barM.highScaled, barM.displayScale),
            anchorTimeUtc: barM.openTimeUtcMs,
            confirmedAtUtc: barM.closeTimeUtcMs,
          };
        } else {
          consumedAtUtc = barM.closeTimeUtcMs;
        }
        break;
      }
    } else {
      if (barM.lowScaled < pool.priceScaled) {
        if (barM.closeScaled > pool.priceScaled) {
          sweptAtUtc = barM.closeTimeUtcMs;
          sweep = {
            id: `sweep_${pool.id}_${barM.openTimeUtcMs}`,
            poolId: pool.id,
            poolKind: pool.poolKind,
            side: 'SSL',
            levelPrice: pool.price,
            sweepExtremePrice: formatScaledBigInt(barM.lowScaled, barM.displayScale),
            anchorTimeUtc: barM.openTimeUtcMs,
            confirmedAtUtc: barM.closeTimeUtcMs,
          };
        } else {
          consumedAtUtc = barM.closeTimeUtcMs;
        }
        break;
      }
    }
  }

  const status: LiquidityPool['status'] =
    sweptAtUtc !== null ? 'SWEPT' : consumedAtUtc !== null ? 'CONSUMED' : 'ACTIVE';

  return {
    poolResult: {
      id: pool.id,
      poolKind: pool.poolKind,
      side: pool.side,
      price: pool.price,
      memberSwingIds: pool.memberSwingIds,
      anchorTimeUtc: pool.anchorTimeUtc,
      confirmedAtUtc: pool.confirmedAtUtc,
      sweptAtUtc,
      consumedAtUtc,
      status,
    },
    sweep,
  };
}

/**
 * Detects swing BSL/SSL pools and Equal Highs/Lows (`EQH`/`EQL`) within
 * `liquidityEqualToleranceAtr * ATR`, plus causal wick-beyond-close-inside sweeps.
 */
export function detectLiquidityAndSweeps(
  bars: readonly ScaledCandleInternal[],
  swings: readonly InternalSwingPoint[],
  atrSeries: readonly bigint[],
  params: SmcBaselineParams,
): { pools: LiquidityPool[]; sweeps: LiquiditySweep[] } {
  const candidates: PoolCandidate[] = [];
  const tolScaled = scaleParameterNumber(params.liquidityEqualToleranceAtr);

  const priorHighPools: Array<{
    swing: InternalSwingPoint;
    sweptAtUtc: number | null;
    consumedAtUtc: number | null;
  }> = [];
  const priorLowPools: Array<{
    swing: InternalSwingPoint;
    sweptAtUtc: number | null;
    consumedAtUtc: number | null;
  }> = [];

  // Process swings in strict confirmation order
  const orderedSwings = swings.slice().sort((a, b) => {
    if (a.confirmedAtUtc !== b.confirmedAtUtc) {
      return a.confirmedAtUtc - b.confirmedAtUtc;
    }
    return a.anchorTimeUtc - b.anchorTimeUtc;
  });

  for (const s of orderedSwings) {
    const side: LiquidityPool['side'] = s.kind === 'SWING_HIGH' ? 'BSL' : 'SSL';
    const swingCandidate: PoolCandidate = {
      id: `liq_${s.kind === 'SWING_HIGH' ? 'sh' : 'sl'}_${s.anchorTimeUtc}`,
      poolKind: s.kind,
      side,
      priceScaled: s.priceScaled,
      displayScale: s.displayScale,
      price: s.price,
      memberSwingIds: [s.id],
      anchorTimeUtc: s.anchorTimeUtc,
      confirmedAtUtc: s.confirmedAtUtc,
      confirmBarIndex: s.confirmBarIndex,
    };
    candidates.push(swingCandidate);

    // Track when this individual swing is first swept/consumed to avoid pairing stale swings into EQH/EQL
    const swingTracked = trackPoolSweepAndConsumption(swingCandidate, bars);
    const { sweptAtUtc, consumedAtUtc } = swingTracked.poolResult;

    const atrAtConfirm = atrSeries[s.confirmBarIndex] ?? 0n;
    const priorList = s.kind === 'SWING_HIGH' ? priorHighPools : priorLowPools;

    // Pair with the most recent prior intact swing of same kind within tolerance
    for (let pIdx = priorList.length - 1; pIdx >= 0; pIdx -= 1) {
      const prior = priorList[pIdx]!;
      // Causal check: if `prior` was already cleanly closed through <= s.confirmedAtUtc,
      // or swept strictly before `s` formed, do not pair it into EQH/EQL.
      if (prior.consumedAtUtc !== null && prior.consumedAtUtc <= s.confirmedAtUtc) {
        continue;
      }
      if (prior.sweptAtUtc !== null && prior.sweptAtUtc < s.anchorTimeUtc) {
        continue;
      }

      const spread = absBigInt(s.priceScaled - prior.swing.priceScaled);
      const withinTolerance =
        atrAtConfirm === 0n
          ? spread === 0n
          : spread * PARAM_SCALE_DENOM <= atrAtConfirm * tolScaled;

      if (withinTolerance) {
        const poolPriceScaled =
          s.kind === 'SWING_HIGH'
            ? maxBigInt(prior.swing.priceScaled, s.priceScaled)
            : minBigInt(prior.swing.priceScaled, s.priceScaled);
        const displayScale = Math.max(prior.swing.displayScale, s.displayScale);
        const poolKind = s.kind === 'SWING_HIGH' ? 'EQH' : 'EQL';

        candidates.push({
          id: `liq_${poolKind.toLowerCase()}_${prior.swing.anchorTimeUtc}_${s.anchorTimeUtc}`,
          poolKind,
          side,
          priceScaled: poolPriceScaled,
          displayScale,
          price: formatScaledBigInt(poolPriceScaled, displayScale),
          memberSwingIds: [prior.swing.id, s.id],
          anchorTimeUtc: prior.swing.anchorTimeUtc,
          confirmedAtUtc: s.confirmedAtUtc,
          confirmBarIndex: s.confirmBarIndex,
        });
        break;
      }
    }

    priorList.push({ swing: s, sweptAtUtc, consumedAtUtc });
  }

  const pools: LiquidityPool[] = [];
  const sweeps: LiquiditySweep[] = [];

  for (const candidate of candidates) {
    const tracked = trackPoolSweepAndConsumption(candidate, bars);
    pools.push(tracked.poolResult);
    if (tracked.sweep) {
      sweeps.push(tracked.sweep);
    }
  }

  sweeps.sort((a, b) => {
    if (a.confirmedAtUtc !== b.confirmedAtUtc) {
      return a.confirmedAtUtc - b.confirmedAtUtc;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return { pools, sweeps };
}
