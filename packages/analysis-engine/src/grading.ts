import type {
  ChecklistItem,
  DecimalString,
  MtfConfluence,
  SetupDirection,
  SetupGrade,
  SetupLifecycleStatus,
  SetupOutcome,
} from '@liqora/contracts';
import { computeMtfConfluence } from './confluence.js';
import {
  INTERNAL_PRICE_SCALE,
  PARAM_SCALE_DENOM,
  absBigInt,
  formatScaledBigInt,
  maxBigInt,
  parseDecimalToScaledBigInt,
  scaleParameterNumber,
  type ScaledCandleInternal,
} from './math.js';
import { isDisplacementBar } from './pd-arrays.js';
import type {
  ConfirmedHtfStructure,
  FairValueGap,
  GradedSetup,
  KillzoneBarMatch,
  KillzoneId,
  LiquidityPool,
  LiquiditySweep,
  OrderBlock,
  ReferenceLevel,
  SmcBaselineParams,
  StructureBreak,
  SwingPoint,
  TrendBias,
} from './types.js';

const ENTRY_KILLZONES = new Set<KillzoneId>(['LONDON_OPEN', 'NY_AM', 'NY_PM', 'NY_SILVER_BULLET']);

const SWEEP_LOOKBACK_BARS = 24;
const BREAK_LOOKBACK_BARS = 16;
const CHOCH_REVERSAL_LOOKBACK_BARS = 12;

export interface CandidatePoi {
  readonly poiId: string;
  readonly poiKind: 'OB' | 'FVG' | 'NONE';
  readonly direction: SetupDirection;
  readonly poiHighScaled: bigint | null;
  readonly poiLowScaled: bigint | null;
  readonly entryScaled: bigint;
  readonly invalidationScaled: bigint;
  readonly displayScale: number;
  readonly anchorTimeUtc: number;
  readonly confirmedAtUtc: number;
  readonly confirmBarIndex: number;
  readonly candleOpenUtcMs: number;
  readonly invalidationRule: string;
}

export interface SetupTradePlan {
  readonly entryScaled: bigint;
  readonly slScaled: bigint;
  readonly tp1Scaled: bigint;
  readonly tp2Scaled: bigint | null;
  readonly invalidationScaled: bigint;
  readonly invalidationRule: string;
  readonly riskScaled: bigint;
  readonly rewardScaled: bigint;
  readonly rrRatio: number;
  readonly directionalOrderValid: boolean;
  readonly minRrPassed: boolean;
}

interface TargetCandidate {
  readonly priceScaled: bigint;
  readonly distance: bigint;
}

function collectOpposingTargets(input: {
  readonly direction: SetupDirection;
  readonly entryScaled: bigint;
  readonly setupConfirmedAtUtc: number;
  readonly swings: readonly SwingPoint[];
  readonly structureBreaks: readonly StructureBreak[];
  readonly liquidityPools: readonly LiquidityPool[];
  readonly referenceLevels: readonly ReferenceLevel[];
  readonly bars: readonly ScaledCandleInternal[];
  readonly confirmBarIndex: number;
}): TargetCandidate[] {
  const brokenSwingIds = new Set<string>();
  for (const brk of input.structureBreaks) {
    if (brk.confirmedAtUtc <= input.setupConfirmedAtUtc) {
      brokenSwingIds.add(brk.brokenSwingId);
    }
  }

  const rawPrices: bigint[] = [];

  for (const sw of input.swings) {
    if (sw.confirmedAtUtc > input.setupConfirmedAtUtc || brokenSwingIds.has(sw.id)) {
      continue;
    }
    if (
      (input.direction === 'LONG' && sw.kind === 'SWING_HIGH') ||
      (input.direction === 'SHORT' && sw.kind === 'SWING_LOW')
    ) {
      rawPrices.push(parseDecimalToScaledBigInt(sw.price, INTERNAL_PRICE_SCALE));
    }
  }

  for (const pool of input.liquidityPools) {
    if (pool.confirmedAtUtc > input.setupConfirmedAtUtc) {
      continue;
    }
    const stillActiveAtSetup =
      (pool.sweptAtUtc === null || pool.sweptAtUtc > input.setupConfirmedAtUtc) &&
      (pool.consumedAtUtc === null || pool.consumedAtUtc > input.setupConfirmedAtUtc);
    if (!stillActiveAtSetup) {
      continue;
    }
    if (
      (input.direction === 'LONG' && pool.side === 'BSL') ||
      (input.direction === 'SHORT' && pool.side === 'SSL')
    ) {
      rawPrices.push(parseDecimalToScaledBigInt(pool.price, INTERNAL_PRICE_SCALE));
    }
  }

  for (const ref of input.referenceLevels) {
    if (ref.confirmedAtUtc > input.setupConfirmedAtUtc) {
      continue;
    }
    const isLongTarget =
      input.direction === 'LONG' &&
      (ref.kind === 'PDH' || ref.kind === 'PWH' || ref.kind === 'ASIAN_HIGH');
    const isShortTarget =
      input.direction === 'SHORT' &&
      (ref.kind === 'PDL' || ref.kind === 'PWL' || ref.kind === 'ASIAN_LOW');
    if (isLongTarget || isShortTarget) {
      rawPrices.push(parseDecimalToScaledBigInt(ref.price, INTERNAL_PRICE_SCALE));
    }
  }

  // Deduplicate exact target prices and filter strictly beyond entryScaled
  const seen = new Set<bigint>();
  const targets: TargetCandidate[] = [];
  for (const priceScaled of rawPrices) {
    if (seen.has(priceScaled)) {
      continue;
    }
    const validDir =
      input.direction === 'LONG'
        ? priceScaled > input.entryScaled
        : priceScaled < input.entryScaled;
    if (!validDir) {
      continue;
    }
    seen.add(priceScaled);
    targets.push({
      priceScaled,
      distance: absBigInt(priceScaled - input.entryScaled),
    });
  }

  targets.sort((a, b) => (a.distance < b.distance ? -1 : a.distance > b.distance ? 1 : 0));

  if (targets.length === 0) {
    // Price discovery / no prior opposing swing: use causal impulse extreme up to confirmBarIndex
    const startIdx = Math.max(0, input.confirmBarIndex - 20);
    let extremeScaled = input.bars[input.confirmBarIndex]!.highScaled;
    if (input.direction === 'SHORT') {
      extremeScaled = input.bars[input.confirmBarIndex]!.lowScaled;
    }
    for (let i = startIdx; i <= input.confirmBarIndex; i += 1) {
      const b = input.bars[i]!;
      if (input.direction === 'LONG' && b.highScaled > extremeScaled) {
        extremeScaled = b.highScaled;
      } else if (input.direction === 'SHORT' && b.lowScaled < extremeScaled) {
        extremeScaled = b.lowScaled;
      }
    }
    const validImpulse =
      input.direction === 'LONG'
        ? extremeScaled > input.entryScaled
        : extremeScaled < input.entryScaled;
    if (validImpulse) {
      targets.push({
        priceScaled: extremeScaled,
        distance: absBigInt(extremeScaled - input.entryScaled),
      });
    }
  }

  return targets;
}

export function trackSetupLifecycle(input: {
  readonly direction: SetupDirection;
  readonly entryScaled: bigint;
  readonly slScaled: bigint;
  readonly tp1Scaled: bigint;
  readonly tp2Scaled: bigint | null;
  readonly invalidationScaled: bigint;
  readonly confirmBarIndex: number;
  readonly maxSetupAgeBars: number;
  readonly bars: readonly ScaledCandleInternal[];
}): {
  readonly status: SetupLifecycleStatus;
  readonly outcome: SetupOutcome;
  readonly activatedAtUtc: number | null;
  readonly completedAtUtc: number | null;
  readonly invalidatedAtUtc: number | null;
  readonly expiredAtUtc: number | null;
} {
  let status: SetupLifecycleStatus = 'PENDING_ENTRY';
  let outcome: SetupOutcome = null;
  let activatedAtUtc: number | null = null;
  let completedAtUtc: number | null = null;
  let invalidatedAtUtc: number | null = null;
  let expiredAtUtc: number | null = null;

  for (let m = input.confirmBarIndex + 1; m < input.bars.length; m += 1) {
    const bar = input.bars[m]!;
    const isLong = input.direction === 'LONG';

    if (status === 'PENDING_ENTRY') {
      if (m - input.confirmBarIndex > input.maxSetupAgeBars) {
        status = 'EXPIRED';
        outcome = 'EXPIRED';
        expiredAtUtc = bar.closeTimeUtcMs;
        break;
      }

      const invalidatedBeforeEntry = isLong
        ? bar.closeScaled < input.invalidationScaled
        : bar.closeScaled > input.invalidationScaled;

      if (invalidatedBeforeEntry) {
        status = 'INVALIDATED';
        outcome = 'INVALIDATED';
        invalidatedAtUtc = bar.closeTimeUtcMs;
        break;
      }

      const hitEntry = isLong
        ? bar.lowScaled <= input.entryScaled
        : bar.highScaled >= input.entryScaled;

      if (hitEntry) {
        status = 'ACTIVE';
        activatedAtUtc = bar.closeTimeUtcMs;
        // Conservative worst-case check on activation bar: if SL also hit on entry bar, mark SL_HIT
        const hitSlOnEntry = isLong
          ? bar.lowScaled <= input.slScaled
          : bar.highScaled >= input.slScaled;
        if (hitSlOnEntry) {
          status = 'COMPLETED';
          outcome = 'SL_HIT';
          completedAtUtc = bar.closeTimeUtcMs;
          break;
        }
      }
      continue;
    }

    // status === 'ACTIVE' (strictly subsequent bars > activation bar)
    const hitSl = isLong ? bar.lowScaled <= input.slScaled : bar.highScaled >= input.slScaled;
    const hitTp1 = isLong ? bar.highScaled >= input.tp1Scaled : bar.lowScaled <= input.tp1Scaled;
    const hitTp2 =
      input.tp2Scaled !== null &&
      (isLong ? bar.highScaled >= input.tp2Scaled : bar.lowScaled <= input.tp2Scaled);

    // Conservative intra-bar conflict resolution (`FEATURE_DEVELOPMENT.md §6.2`): SL checked first
    if (hitSl) {
      status = 'COMPLETED';
      outcome = 'SL_HIT';
      completedAtUtc = bar.closeTimeUtcMs;
      break;
    }

    if (hitTp1) {
      status = 'COMPLETED';
      outcome = hitTp2 && bar.highScaled === bar.lowScaled ? 'TP2_HIT' : 'TP1_HIT';
      completedAtUtc = bar.closeTimeUtcMs;
      break;
    }

    if (hitTp2) {
      status = 'COMPLETED';
      outcome = 'TP2_HIT';
      completedAtUtc = bar.closeTimeUtcMs;
      break;
    }

    const hardInvalidated = isLong
      ? bar.closeScaled < input.invalidationScaled
      : bar.closeScaled > input.invalidationScaled;
    if (hardInvalidated) {
      status = 'INVALIDATED';
      outcome = 'INVALIDATED';
      invalidatedAtUtc = bar.closeTimeUtcMs;
      break;
    }
  }

  return {
    status,
    outcome,
    activatedAtUtc,
    completedAtUtc,
    invalidatedAtUtc,
    expiredAtUtc,
  };
}

export function collectCandidatePois(input: {
  readonly bars: readonly ScaledCandleInternal[];
  readonly orderBlocks: readonly OrderBlock[];
  readonly fairValueGaps: readonly FairValueGap[];
  readonly structureBreaks: readonly StructureBreak[];
}): CandidatePoi[] {
  if (input.bars.length === 0) {
    return [];
  }

  const barIdxByCloseUtc = new Map<number, number>();
  for (const b of input.bars) {
    barIdxByCloseUtc.set(b.closeTimeUtcMs, b.index);
  }

  const rawCandidates: CandidatePoi[] = [];

  for (const ob of input.orderBlocks) {
    const confirmBarIndex = barIdxByCloseUtc.get(ob.confirmedAtUtc);
    if (confirmBarIndex === undefined) {
      continue;
    }
    const bar = input.bars[confirmBarIndex]!;
    const direction: SetupDirection = ob.direction === 'BULLISH' ? 'LONG' : 'SHORT';
    const highScaled = parseDecimalToScaledBigInt(ob.highPrice, INTERNAL_PRICE_SCALE);
    const lowScaled = parseDecimalToScaledBigInt(ob.lowPrice, INTERNAL_PRICE_SCALE);
    const entryScaled = direction === 'LONG' ? highScaled : lowScaled;
    const invalidationScaled = direction === 'LONG' ? lowScaled : highScaled;

    rawCandidates.push({
      poiId: ob.id,
      poiKind: 'OB',
      direction,
      poiHighScaled: highScaled,
      poiLowScaled: lowScaled,
      entryScaled,
      invalidationScaled,
      displayScale: bar.displayScale,
      anchorTimeUtc: ob.anchorTimeUtc,
      confirmedAtUtc: ob.confirmedAtUtc,
      confirmBarIndex,
      candleOpenUtcMs: bar.openTimeUtcMs,
      invalidationRule:
        direction === 'LONG'
          ? `Invalidated if a closed candle closes below ${ob.lowPrice} (Bullish OB distal low).`
          : `Invalidated if a closed candle closes above ${ob.highPrice} (Bearish OB distal high).`,
    });
  }

  for (const fvg of input.fairValueGaps) {
    const confirmBarIndex = barIdxByCloseUtc.get(fvg.confirmedAtUtc);
    if (confirmBarIndex === undefined) {
      continue;
    }
    const bar = input.bars[confirmBarIndex]!;
    const direction: SetupDirection = fvg.direction === 'BULLISH' ? 'LONG' : 'SHORT';
    const highScaled = parseDecimalToScaledBigInt(fvg.highPrice, INTERNAL_PRICE_SCALE);
    const lowScaled = parseDecimalToScaledBigInt(fvg.lowPrice, INTERNAL_PRICE_SCALE);
    const ceScaled = parseDecimalToScaledBigInt(fvg.cePrice, INTERNAL_PRICE_SCALE);
    const invalidationScaled = direction === 'LONG' ? lowScaled : highScaled;

    rawCandidates.push({
      poiId: fvg.id,
      poiKind: 'FVG',
      direction,
      poiHighScaled: highScaled,
      poiLowScaled: lowScaled,
      entryScaled: ceScaled,
      invalidationScaled,
      displayScale: bar.displayScale,
      anchorTimeUtc: fvg.anchorTimeUtc,
      confirmedAtUtc: fvg.confirmedAtUtc,
      confirmBarIndex,
      candleOpenUtcMs: bar.openTimeUtcMs,
      invalidationRule:
        direction === 'LONG'
          ? `Invalidated if a closed candle closes below ${fvg.lowPrice} (Bullish FVG distal low).`
          : `Invalidated if a closed candle closes above ${fvg.highPrice} (Bearish FVG distal high).`,
    });
  }

  // Also emit a SKIP candidate for structure breaks that occur with zero active unmitigated OB/FVG in that direction
  for (const brk of input.structureBreaks) {
    const confirmBarIndex = barIdxByCloseUtc.get(brk.confirmedAtUtc);
    if (confirmBarIndex === undefined) {
      continue;
    }
    const hasActiveOb = input.orderBlocks.some(
      (ob) =>
        ob.direction === brk.direction &&
        ob.confirmedAtUtc <= brk.confirmedAtUtc &&
        (ob.mitigatedAtUtc === null || ob.mitigatedAtUtc > brk.confirmedAtUtc) &&
        (ob.invalidatedAtUtc === null || ob.invalidatedAtUtc > brk.confirmedAtUtc),
    );
    const hasActiveFvg = input.fairValueGaps.some(
      (fvg) =>
        fvg.direction === brk.direction &&
        fvg.confirmedAtUtc <= brk.confirmedAtUtc &&
        (fvg.mitigatedAtUtc === null || fvg.mitigatedAtUtc > brk.confirmedAtUtc) &&
        (fvg.invertedAtUtc === null || fvg.invertedAtUtc > brk.confirmedAtUtc),
    );
    if (hasActiveOb || hasActiveFvg) {
      continue;
    }

    const bar = input.bars[confirmBarIndex]!;
    const direction: SetupDirection = brk.direction === 'BULLISH' ? 'LONG' : 'SHORT';
    const invalidationScaled = direction === 'LONG' ? bar.lowScaled : bar.highScaled;
    const invFormatted = formatScaledBigInt(invalidationScaled, bar.displayScale);

    rawCandidates.push({
      poiId: brk.id,
      poiKind: 'NONE',
      direction,
      poiHighScaled: null,
      poiLowScaled: null,
      entryScaled: bar.closeScaled,
      invalidationScaled,
      displayScale: bar.displayScale,
      anchorTimeUtc: brk.anchorTimeUtc,
      confirmedAtUtc: brk.confirmedAtUtc,
      confirmBarIndex,
      candleOpenUtcMs: bar.openTimeUtcMs,
      invalidationRule:
        direction === 'LONG'
          ? `No unmitigated POI; break invalidation below ${invFormatted}.`
          : `No unmitigated POI; break invalidation above ${invFormatted}.`,
    });
  }

  rawCandidates.sort(
    (a, b) =>
      a.confirmedAtUtc - b.confirmedAtUtc ||
      a.anchorTimeUtc - b.anchorTimeUtc ||
      a.poiId.localeCompare(b.poiId),
  );

  const seenDedup = new Set<string>();
  const deduped: CandidatePoi[] = [];
  for (const cand of rawCandidates) {
    const dedupKey = `${cand.poiId}:${cand.direction}`;
    if (seenDedup.has(dedupKey)) {
      continue;
    }
    seenDedup.add(dedupKey);
    deduped.push(cand);
  }
  return deduped;
}

export function resolveSetupTradePlan(input: {
  readonly candidate: CandidatePoi;
  readonly atrAtConfirm: bigint;
  readonly swings: readonly SwingPoint[];
  readonly structureBreaks: readonly StructureBreak[];
  readonly liquidityPools: readonly LiquidityPool[];
  readonly referenceLevels: readonly ReferenceLevel[];
  readonly bars: readonly ScaledCandleInternal[];
  readonly invalidationMode?: 'POI_DISTAL' | 'SWING_EXTREME' | 'ATR_MULTIPLE';
  readonly atrBufferMultiple?: number;
  readonly minRrRatio?: number;
}): SetupTradePlan {
  const cand = input.candidate;
  const setupConfirmedAtUtc = cand.confirmedAtUtc;
  const invalidationMode = input.invalidationMode ?? 'POI_DISTAL';
  const atrBufferMultiple = input.atrBufferMultiple ?? 0.1;
  const minRrRatio = input.minRrRatio ?? 2.0;

  const minTickScaled = 10n ** BigInt(Math.max(0, INTERNAL_PRICE_SCALE - cand.displayScale));
  const bufferScaled = maxBigInt(
    minTickScaled,
    (input.atrAtConfirm * scaleParameterNumber(atrBufferMultiple)) / PARAM_SCALE_DENOM,
  );

  let invalidationScaled = cand.invalidationScaled;
  let invalidationRule = cand.invalidationRule;

  if (invalidationMode === 'SWING_EXTREME') {
    const targetKind = cand.direction === 'LONG' ? 'SWING_LOW' : 'SWING_HIGH';
    let latestSwing: SwingPoint | null = null;
    for (const sw of input.swings) {
      if (sw.kind !== targetKind || sw.confirmedAtUtc > setupConfirmedAtUtc) {
        continue;
      }
      const swScaled = parseDecimalToScaledBigInt(sw.price, INTERNAL_PRICE_SCALE);
      const validSide =
        cand.direction === 'LONG' ? swScaled < cand.entryScaled : swScaled > cand.entryScaled;
      if (validSide) {
        latestSwing = sw;
      }
    }
    if (latestSwing) {
      invalidationScaled = parseDecimalToScaledBigInt(latestSwing.price, INTERNAL_PRICE_SCALE);
      invalidationRule =
        cand.direction === 'LONG'
          ? `Invalidated if a closed candle closes below ${latestSwing.price} (confirmed swing low ${latestSwing.id}).`
          : `Invalidated if a closed candle closes above ${latestSwing.price} (confirmed swing high ${latestSwing.id}).`;
    }
  } else if (invalidationMode === 'ATR_MULTIPLE') {
    const atrOffset = maxBigInt(
      minTickScaled,
      (input.atrAtConfirm * scaleParameterNumber(Math.max(0.1, atrBufferMultiple))) /
        PARAM_SCALE_DENOM,
    );
    invalidationScaled =
      cand.direction === 'LONG'
        ? maxBigInt(minTickScaled, cand.entryScaled - atrOffset)
        : cand.entryScaled + atrOffset;
    const invText = formatScaledBigInt(invalidationScaled, cand.displayScale);
    invalidationRule =
      cand.direction === 'LONG'
        ? `Invalidated if a closed candle closes below ${invText} (${atrBufferMultiple}x ATR stop).`
        : `Invalidated if a closed candle closes above ${invText} (${atrBufferMultiple}x ATR stop).`;
  }

  const slScaled =
    invalidationMode === 'ATR_MULTIPLE'
      ? invalidationScaled
      : cand.direction === 'LONG'
        ? maxBigInt(minTickScaled, invalidationScaled - bufferScaled)
        : invalidationScaled + bufferScaled;

  const riskScaled = absBigInt(cand.entryScaled - slScaled);
  const opposingTargets = collectOpposingTargets({
    direction: cand.direction,
    entryScaled: cand.entryScaled,
    setupConfirmedAtUtc,
    swings: input.swings,
    structureBreaks: input.structureBreaks,
    liquidityPools: input.liquidityPools,
    referenceLevels: input.referenceLevels,
    bars: input.bars,
    confirmBarIndex: cand.confirmBarIndex,
  });

  const minRrScaled = scaleParameterNumber(minRrRatio);
  const qualifiedTargets =
    riskScaled > 0n
      ? opposingTargets.filter((t) => t.distance * PARAM_SCALE_DENOM >= riskScaled * minRrScaled)
      : [];

  let tp1Scaled: bigint;
  let tp2Scaled: bigint | null = null;

  if (qualifiedTargets.length > 0) {
    tp1Scaled = qualifiedTargets[0]!.priceScaled;
    if (qualifiedTargets.length > 1) {
      tp2Scaled = qualifiedTargets[1]!.priceScaled;
    } else {
      tp2Scaled =
        cand.direction === 'LONG'
          ? tp1Scaled + riskScaled
          : maxBigInt(minTickScaled, tp1Scaled - riskScaled);
    }
  } else if (opposingTargets.length > 0) {
    tp1Scaled = opposingTargets.at(-1)!.priceScaled;
  } else {
    const fallbackReward = maxBigInt(minTickScaled, riskScaled);
    tp1Scaled =
      cand.direction === 'LONG'
        ? cand.entryScaled + fallbackReward
        : maxBigInt(minTickScaled, cand.entryScaled - fallbackReward);
  }

  const rewardScaled = absBigInt(tp1Scaled - cand.entryScaled);
  const rrScaled = riskScaled > 0n ? (rewardScaled * 10_000n) / riskScaled : 0n;
  const rrRatio = Number(rrScaled) / 10_000;

  const directionalOrderValid =
    cand.direction === 'LONG'
      ? slScaled < cand.entryScaled && tp1Scaled > cand.entryScaled
      : slScaled > cand.entryScaled && tp1Scaled < cand.entryScaled;

  const minRrPassed =
    riskScaled > 0n &&
    invalidationScaled !== cand.entryScaled &&
    directionalOrderValid &&
    rewardScaled * PARAM_SCALE_DENOM >= riskScaled * minRrScaled;

  return {
    entryScaled: cand.entryScaled,
    slScaled,
    tp1Scaled,
    tp2Scaled,
    invalidationScaled,
    invalidationRule,
    riskScaled,
    rewardScaled,
    rrRatio,
    directionalOrderValid,
    minRrPassed,
  };
}

/**
 * Pure deterministic setup detector and 6-rule grading engine (`FEATURE_DEVELOPMENT.md §4`).
 * Evaluates every rule strictly at `<= setup.confirmedAtUtc` to guarantee zero-lookahead prefix invariance.
 */
export function detectAndGradeSetups(input: {
  readonly bars: readonly ScaledCandleInternal[];
  readonly atrSeries: readonly bigint[];
  readonly swings: readonly SwingPoint[];
  readonly structureBreaks: readonly StructureBreak[];
  readonly orderBlocks: readonly OrderBlock[];
  readonly fairValueGaps: readonly FairValueGap[];
  readonly liquidityPools: readonly LiquidityPool[];
  readonly liquiditySweeps: readonly LiquiditySweep[];
  readonly killzoneBars: readonly KillzoneBarMatch[];
  readonly referenceLevels: readonly ReferenceLevel[];
  readonly htfStructures: readonly ConfirmedHtfStructure[];
  readonly params: SmcBaselineParams;
}): { setups: GradedSetup[]; grades: SetupGrade[] } {
  const candidates = collectCandidatePois({
    bars: input.bars,
    orderBlocks: input.orderBlocks,
    fairValueGaps: input.fairValueGaps,
    structureBreaks: input.structureBreaks,
  });

  if (candidates.length === 0) {
    return { setups: [], grades: [] };
  }

  const setups: GradedSetup[] = [];
  const grades: SetupGrade[] = [];

  for (const cand of candidates) {
    const setupConfirmedAtUtc = cand.confirmedAtUtc;
    const expectedBias: TrendBias = cand.direction === 'LONG' ? 'BULLISH' : 'BEARISH';

    // LTF bias strictly at <= setupConfirmedAtUtc
    let ltfBiasAtSetup: TrendBias = 'NEUTRAL';
    for (const brk of input.structureBreaks) {
      if (brk.confirmedAtUtc <= setupConfirmedAtUtc) {
        ltfBiasAtSetup = brk.direction;
      }
    }

    const { confirmedHtf, htfBias, mtfConfluence } = computeMtfConfluence(
      input.htfStructures,
      ltfBiasAtSetup,
      setupConfirmedAtUtc,
    );

    // 1. HTF_BIAS_ALIGNED (Mandatory unless confirmed CHOCH reversal)
    const bias1D = htfBias.byTimeframe['1D'];
    const bias4h = htfBias.byTimeframe['4h'];
    const has4hOr1d = bias1D === expectedBias || bias4h === expectedBias;
    const directAligned = has4hOr1d && htfBias.overallBias === expectedBias;

    const minChochIdx = Math.max(0, cand.confirmBarIndex - CHOCH_REVERSAL_LOOKBACK_BARS);
    const minChochTime = input.bars[minChochIdx]!.openTimeUtcMs;
    const recentChoch = input.structureBreaks.find(
      (b) =>
        b.kind === 'CHOCH' &&
        b.direction === expectedBias &&
        b.confirmedAtUtc <= setupConfirmedAtUtc &&
        b.confirmedAtUtc >= minChochTime,
    );

    const htfRulePassed = directAligned || recentChoch !== undefined;
    const htfEvidenceIds = confirmedHtf
      .filter((h) => (h.kind === 'BOS' || h.kind === 'CHOCH') && h.direction === expectedBias)
      .slice(-3)
      .map((h) => h.id);
    if (recentChoch && !directAligned) {
      htfEvidenceIds.push(recentChoch.id);
    }

    const htfRuleReason = directAligned
      ? `Direction ${cand.direction} aligns with confirmed HTF bias (1D=${bias1D}, 4h=${bias4h}).`
      : recentChoch
        ? `Confirmed ${expectedBias} CHoCH reversal exception (${recentChoch.id}) overrides HTF bias (1D=${bias1D}, 4h=${bias4h}).`
        : `HTF bias misaligned or unconfirmed for ${cand.direction} (1D=${bias1D}, 4h=${bias4h}, overall=${htfBias.overallBias}).`;

    // 2. LIQUIDITY_SWEEP (Confluence)
    const minSweepIdx = Math.max(0, cand.confirmBarIndex - SWEEP_LOOKBACK_BARS);
    const minSweepTime = input.bars[minSweepIdx]!.openTimeUtcMs;
    const expectedSweepSide = cand.direction === 'LONG' ? 'SSL' : 'BSL';
    const matchingSweep = input.liquiditySweeps.find(
      (sw) =>
        sw.side === expectedSweepSide &&
        sw.confirmedAtUtc <= setupConfirmedAtUtc &&
        sw.confirmedAtUtc >= minSweepTime,
    );

    let refSweepId: string | null = null;
    if (!matchingSweep) {
      for (const ref of input.referenceLevels) {
        if (ref.confirmedAtUtc > setupConfirmedAtUtc) {
          continue;
        }
        const relevantRef =
          cand.direction === 'LONG'
            ? ref.kind === 'PDL' || ref.kind === 'PWL' || ref.kind === 'ASIAN_LOW'
            : ref.kind === 'PDH' || ref.kind === 'PWH' || ref.kind === 'ASIAN_HIGH';
        if (!relevantRef) {
          continue;
        }
        const refScaled = parseDecimalToScaledBigInt(ref.price, INTERNAL_PRICE_SCALE);
        for (let sIdx = minSweepIdx; sIdx <= cand.confirmBarIndex; sIdx += 1) {
          const barS = input.bars[sIdx]!;
          if (barS.closeTimeUtcMs <= ref.confirmedAtUtc) {
            continue;
          }
          const swept =
            cand.direction === 'LONG'
              ? barS.lowScaled < refScaled && barS.closeScaled > refScaled
              : barS.highScaled > refScaled && barS.closeScaled < refScaled;
          if (swept) {
            refSweepId = ref.id;
            break;
          }
        }
        if (refSweepId !== null) {
          break;
        }
      }
    }

    const sweepPassed = matchingSweep !== undefined || refSweepId !== null;
    const sweepRefIds = matchingSweep ? [matchingSweep.id] : refSweepId ? [refSweepId] : [];
    const sweepReason = matchingSweep
      ? `Confirmed ${matchingSweep.poolKind} ${matchingSweep.side} liquidity sweep at ${matchingSweep.levelPrice}.`
      : refSweepId
        ? `Confirmed session reference level sweep (${refSweepId}) prior to setup.`
        : `No confirmed ${expectedSweepSide} or PDH/PDL/Asian liquidity sweep within lookback.`;

    // 3. DISPLACEMENT_STRUCTURE (Confluence)
    const minBreakIdx = Math.max(0, cand.confirmBarIndex - BREAK_LOOKBACK_BARS);
    const minBreakTime = input.bars[minBreakIdx]!.openTimeUtcMs;
    const matchingBreak = input.structureBreaks.find(
      (b) =>
        b.direction === expectedBias &&
        b.confirmedAtUtc <= setupConfirmedAtUtc &&
        b.confirmedAtUtc >= minBreakTime,
    );

    const dispSearchStart = Math.max(0, cand.confirmBarIndex - 3);
    let hasDisplacement = cand.poiKind === 'OB';
    if (!hasDisplacement) {
      for (let dIdx = dispSearchStart; dIdx <= cand.confirmBarIndex; dIdx += 1) {
        if (
          isDisplacementBar(input.bars[dIdx]!, input.atrSeries[dIdx] ?? 0n, input.params) ===
          expectedBias
        ) {
          hasDisplacement = true;
          break;
        }
      }
    }

    const dispStructPassed = hasDisplacement && matchingBreak !== undefined;
    const dispStructRefIds = matchingBreak ? [matchingBreak.id] : [];
    const dispStructReason = dispStructPassed
      ? `Displacement threshold satisfied with confirmed ${expectedBias} ${matchingBreak.kind} at ${matchingBreak.price}.`
      : !hasDisplacement
        ? `Displacement candle thresholds (ATR x${input.params.minDisplacementBodyAtr}, body ratio ${input.params.minDisplacementBodyRatio}) not satisfied.`
        : `No confirmed ${expectedBias} BOS or CHoCH structure break within ${BREAK_LOOKBACK_BARS} bars.`;

    // 4. UNMITIGATED_POI (Mandatory)
    const poiPassed = cand.poiKind !== 'NONE';
    const poiRefIds = poiPassed ? [cand.poiId] : [];
    const poiReason = poiPassed
      ? `Active unmitigated ${cand.poiKind} POI (${cand.poiId}) confirmed at ${cand.confirmedAtUtc}.`
      : `No active unmitigated OB or FVG POI aligns with ${cand.poiId}.`;

    // 5. ACTIVE_KILLZONE (Confluence)
    const kzBar = input.killzoneBars[cand.confirmBarIndex];
    const activeEntryKillzones = (kzBar?.activeKillzones ?? []).filter((kz) =>
      ENTRY_KILLZONES.has(kz),
    );
    const killzonePassed = activeEntryKillzones.length > 0;
    const killzoneReason = killzonePassed
      ? `Trigger confirmed inside active ICT Killzone (${activeEntryKillzones.join(', ')}).`
      : `Trigger occurred outside active ICT Killzone windows (session=${kzBar?.session ?? 'OFF_SESSION'}).`;

    // 6. MIN_RR_SATISFIED (Mandatory) + BigInt scaled Entry/SL/TP1/TP2
    const atrAtConfirm = input.atrSeries[cand.confirmBarIndex] ?? 0n;
    const tradePlan = resolveSetupTradePlan({
      candidate: cand,
      atrAtConfirm,
      swings: input.swings,
      structureBreaks: input.structureBreaks,
      liquidityPools: input.liquidityPools,
      referenceLevels: input.referenceLevels,
      bars: input.bars,
      invalidationMode: 'POI_DISTAL',
      atrBufferMultiple: 0.1,
      minRrRatio: 2.0,
    });
    const { slScaled, tp1Scaled, tp2Scaled, rrRatio, minRrPassed } = tradePlan;

    const rrReason = minRrPassed
      ? `R:R ${rrRatio.toFixed(2)} satisfies >= 2.00 minimum with explicit invalidation.`
      : `R:R ${rrRatio.toFixed(2)} below 2.00 minimum or invalid stop/target geometry.`;

    const checklist: ChecklistItem[] = [
      {
        ruleKey: 'HTF_BIAS_ALIGNED',
        gateType: 'MANDATORY',
        passed: htfRulePassed,
        reason: htfRuleReason,
        evidenceRefIds: htfEvidenceIds,
        ...(!directAligned && recentChoch ? { chochOverride: true } : {}),
      },
      {
        ruleKey: 'LIQUIDITY_SWEEP',
        gateType: 'CONFLUENCE',
        passed: sweepPassed,
        reason: sweepReason,
        evidenceRefIds: sweepRefIds,
      },
      {
        ruleKey: 'DISPLACEMENT_STRUCTURE',
        gateType: 'CONFLUENCE',
        passed: dispStructPassed,
        reason: dispStructReason,
        evidenceRefIds: dispStructRefIds,
      },
      {
        ruleKey: 'UNMITIGATED_POI',
        gateType: 'MANDATORY',
        passed: poiPassed,
        reason: poiReason,
        evidenceRefIds: poiRefIds,
      },
      {
        ruleKey: 'ACTIVE_KILLZONE',
        gateType: 'CONFLUENCE',
        passed: killzonePassed,
        reason: killzoneReason,
        evidenceRefIds: kzBar ? [`kz_bar_${kzBar.anchorTimeUtc}`] : [],
      },
      {
        ruleKey: 'MIN_RR_SATISFIED',
        gateType: 'MANDATORY',
        passed: minRrPassed,
        reason: rrReason,
        evidenceRefIds: [cand.poiId],
      },
    ];

    const passedRulesCount = checklist.filter((c) => c.passed).length;
    const mandatoryPassed = checklist
      .filter((c) => c.gateType === 'MANDATORY')
      .every((c) => c.passed);

    let grade: SetupGrade = 'SKIP';
    if (mandatoryPassed && passedRulesCount === 6) {
      grade = 'A+';
    } else if (mandatoryPassed && passedRulesCount === 5) {
      grade = 'A';
    } else if (mandatoryPassed && passedRulesCount === 4) {
      grade = 'B';
    }

    const lifecycle = trackSetupLifecycle({
      direction: cand.direction,
      entryScaled: cand.entryScaled,
      slScaled,
      tp1Scaled,
      tp2Scaled,
      invalidationScaled: cand.invalidationScaled,
      confirmBarIndex: cand.confirmBarIndex,
      maxSetupAgeBars: input.params.maxSetupAgeBars,
      bars: input.bars,
    });

    const entryPrice = formatScaledBigInt(cand.entryScaled, cand.displayScale);
    const slPrice = formatScaledBigInt(slScaled, cand.displayScale);
    const tp1Price = formatScaledBigInt(tp1Scaled, cand.displayScale);
    const tp2Price = tp2Scaled !== null ? formatScaledBigInt(tp2Scaled, cand.displayScale) : null;
    const invalidationPrice = formatScaledBigInt(cand.invalidationScaled, cand.displayScale);
    const poiHighPrice: DecimalString | null =
      cand.poiHighScaled !== null
        ? formatScaledBigInt(cand.poiHighScaled, cand.displayScale)
        : null;
    const poiLowPrice: DecimalString | null =
      cand.poiLowScaled !== null ? formatScaledBigInt(cand.poiLowScaled, cand.displayScale) : null;

    const mtfSummary: MtfConfluence = mtfConfluence;

    setups.push({
      id: `setup_${cand.poiId}_${cand.direction.toLowerCase()}`,
      poiId: cand.poiId,
      poiKind: cand.poiKind,
      poiHighPrice,
      poiLowPrice,
      direction: cand.direction,
      grade,
      checklist,
      passedRulesCount,
      mandatoryPassed,
      entryPrice,
      slPrice,
      tp1Price,
      tp2Price,
      invalidationPrice,
      invalidationRule: cand.invalidationRule,
      rrRatio,
      mtfConfluence: mtfSummary,
      explanationMode: 'DETERMINISTIC_ONLY',
      status: lifecycle.status,
      outcome: lifecycle.outcome,
      candleOpenUtcMs: cand.candleOpenUtcMs,
      anchorTimeUtc: cand.anchorTimeUtc,
      confirmedAtUtc: setupConfirmedAtUtc,
      activatedAtUtc: lifecycle.activatedAtUtc,
      completedAtUtc: lifecycle.completedAtUtc,
      invalidatedAtUtc: lifecycle.invalidatedAtUtc,
      expiredAtUtc: lifecycle.expiredAtUtc,
      activeKillzones: activeEntryKillzones,
    });
    grades.push(grade);
  }

  return { setups, grades };
}
