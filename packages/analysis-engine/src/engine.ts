import type { Candle, ChartOverlay } from '@liqora/contracts';
import { detectKillzonesAndReferenceLevels } from './killzones.js';
import { detectLiquidityAndSweeps } from './liquidity.js';
import {
  computeAnalysisInputHash,
  computeWilderAtrScaled,
  formatScaledBigInt,
  resolveSmcParams,
  toScaledCandles,
} from './math.js';
import { detectEquilibriumZone, detectFairValueGaps, detectOrderBlocks } from './pd-arrays.js';
import { deriveHtfBias, detectStructureBreaks, detectSwings } from './structure.js';
import type {
  AnalysisStepResult,
  ConfirmedHtfStructure,
  FairValueGap,
  LiquidityPool,
  OrderBlock,
  SmcBaselineParams,
  StrategyVersionSpec,
  SwingPoint,
  TrendBias,
} from './types.js';

function stripInternalSwing(swing: SwingPoint): SwingPoint {
  return {
    id: swing.id,
    kind: swing.kind,
    barIndex: swing.barIndex,
    price: swing.price,
    anchorTimeUtc: swing.anchorTimeUtc,
    confirmedAtUtc: swing.confirmedAtUtc,
  };
}

function selectRecentByCap<T>(items: readonly T[], cap: number): readonly T[] {
  if (items.length <= cap) {
    return items;
  }
  return items.slice(items.length - cap);
}

function formatKillzoneLabel(killzone: string): string {
  switch (killzone) {
    case 'ASIAN':
      return 'Asian';
    case 'LONDON_OPEN':
      return 'London Open';
    case 'NY_AM':
      return 'NY AM';
    case 'NY_PM':
      return 'NY PM';
    case 'NY_SILVER_BULLET':
      return 'Silver Bullet';
    default:
      return killzone;
  }
}

export function buildChartOverlays(input: {
  readonly orderBlocks: readonly OrderBlock[];
  readonly fairValueGaps: readonly FairValueGap[];
  readonly liquidityPools: readonly LiquidityPool[];
  readonly structureBreaks: AnalysisStepResult['structureBreaks'];
  readonly killzoneWindows: AnalysisStepResult['killzoneWindows'];
  readonly activeKillzoneSpans: AnalysisStepResult['killzoneWindows'];
  readonly liquiditySweeps: AnalysisStepResult['liquiditySweeps'];
  readonly params: SmcBaselineParams;
  readonly lastBarCloseUtcMs: number;
}): ChartOverlay[] {
  const overlays: ChartOverlay[] = [];
  const cap = input.params.maxActiveZonesPerType;
  const endHorizon = input.lastBarCloseUtcMs;

  const bullObs = selectRecentByCap(
    input.orderBlocks.filter((o) => o.direction === 'BULLISH' && o.status !== 'INVALIDATED'),
    cap,
  );
  const bearObs = selectRecentByCap(
    input.orderBlocks.filter((o) => o.direction === 'BEARISH' && o.status !== 'INVALIDATED'),
    cap,
  );
  for (const ob of [...bullObs, ...bearObs]) {
    overlays.push({
      id: ob.id,
      kind: 'OB',
      label: ob.direction === 'BULLISH' ? 'Bull OB' : 'Bear OB',
      isPlaceholder: false,
      startUtcMs: ob.anchorTimeUtc,
      endUtcMs: ob.invalidatedAtUtc ?? ob.mitigatedAtUtc ?? endHorizon,
      highPrice: ob.highPrice,
      lowPrice: ob.lowPrice,
    });
  }

  const bullFvgs = selectRecentByCap(
    input.fairValueGaps.filter((g) => g.direction === 'BULLISH' && g.status !== 'INVERTED'),
    cap,
  );
  const bearFvgs = selectRecentByCap(
    input.fairValueGaps.filter((g) => g.direction === 'BEARISH' && g.status !== 'INVERTED'),
    cap,
  );
  for (const fvg of [...bullFvgs, ...bearFvgs]) {
    overlays.push({
      id: fvg.id,
      kind: 'FVG',
      label: fvg.direction === 'BULLISH' ? 'Bull FVG' : 'Bear FVG',
      isPlaceholder: false,
      startUtcMs: fvg.anchorTimeUtc,
      endUtcMs: fvg.invertedAtUtc ?? fvg.mitigatedAtUtc ?? endHorizon,
      highPrice: fvg.highPrice,
      lowPrice: fvg.lowPrice,
    });
  }

  const equalPools = selectRecentByCap(
    input.liquidityPools.filter((p) => p.poolKind === 'EQH' || p.poolKind === 'EQL'),
    cap,
  );
  for (const pool of equalPools) {
    overlays.push({
      id: pool.id,
      kind: 'LIQUIDITY',
      label: pool.poolKind === 'EQH' ? 'EQH (BSL)' : 'EQL (SSL)',
      isPlaceholder: false,
      startUtcMs: pool.anchorTimeUtc,
      endUtcMs: pool.sweptAtUtc ?? pool.consumedAtUtc ?? endHorizon,
      price: pool.price,
    });
  }

  for (const sweep of selectRecentByCap(input.liquiditySweeps, cap)) {
    overlays.push({
      id: sweep.id,
      kind: 'LIQUIDITY',
      label: `Sweep ${sweep.side}`,
      isPlaceholder: false,
      startUtcMs: sweep.anchorTimeUtc,
      endUtcMs: sweep.confirmedAtUtc,
      price: sweep.sweepExtremePrice,
    });
  }

  for (const brk of selectRecentByCap(input.structureBreaks, cap * 2)) {
    overlays.push({
      id: brk.id,
      kind: brk.kind,
      label: `${brk.kind === 'CHOCH' ? 'CHoCH' : 'BOS'} ${brk.direction === 'BULLISH' ? 'Bull' : 'Bear'}`,
      isPlaceholder: false,
      startUtcMs: brk.anchorTimeUtc,
      endUtcMs: brk.breakTimeUtc,
      price: brk.price,
    });
  }

  for (const kz of [...input.killzoneWindows, ...input.activeKillzoneSpans]) {
    overlays.push({
      id: kz.id,
      kind: 'KILLZONE',
      label: formatKillzoneLabel(kz.killzone),
      isPlaceholder: false,
      startUtcMs: kz.startUtcMs,
      endUtcMs: kz.endUtcMs,
    });
  }

  return overlays;
}

/**
 * Pure deterministic bar-iterator entrypoint (`FEATURE_DEVELOPMENT.md §2`).
 * Enforces strict causality (`isClosed === true && closeTimeUtcMs <= nowBarCloseUtcMs`)
 * and zero HTF lookahead (`confirmedAtUtc <= nowBarCloseUtcMs`).
 */
export function onCandleClosed(
  windowUpToBarI: readonly Candle[],
  htfStructures: readonly ConfirmedHtfStructure[],
  strategyVersion: StrategyVersionSpec,
  nowBarCloseUtcMs: number,
): AnalysisStepResult {
  const params = resolveSmcParams(strategyVersion.params);

  // Filter strictly to closed bars at or before evaluationNowUtc, sorted chronologically
  const causalCandles = windowUpToBarI
    .filter((c) => c.isClosed && c.closeTimeUtcMs <= nowBarCloseUtcMs)
    .slice()
    .sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs || a.closeTimeUtcMs - b.closeTimeUtcMs);

  const { confirmedHtf, htfBias } = deriveHtfBias(htfStructures, nowBarCloseUtcMs);

  const inputHash = computeAnalysisInputHash({
    strategyVersion: {
      strategyVersionId: strategyVersion.strategyVersionId,
      slug: strategyVersion.slug,
      versionNumber: strategyVersion.versionNumber,
      engineSchemaVersion: strategyVersion.engineSchemaVersion,
      params,
    },
    nowBarCloseUtcMs,
    candles: causalCandles,
    htfStructures: confirmedHtf,
  });

  if (causalCandles.length === 0) {
    return {
      evaluationNowUtc: nowBarCloseUtcMs,
      overlays: [],
      setups: [],
      grades: [],
      inputHash,
      params,
      atrLatest: null,
      ltfBias: 'NEUTRAL',
      htfBias,
      swings: [],
      structureBreaks: [],
      orderBlocks: [],
      fairValueGaps: [],
      equilibriumZone: null,
      liquidityPools: [],
      liquiditySweeps: [],
      killzoneBars: [],
      killzoneWindows: [],
      referenceLevels: [],
    };
  }

  const bars = toScaledCandles(causalCandles, params.priceScale);
  const atrSeries = computeWilderAtrScaled(bars, params.atrPeriod);
  const lastBar = bars.at(-1)!;
  const atrLatest = formatScaledBigInt(atrSeries.at(-1) ?? 0n, lastBar.displayScale);

  const internalSwings = detectSwings(bars, params);
  const { breaks: structureBreaks, ltfBias } = detectStructureBreaks(bars, internalSwings, params);
  const fairValueGaps = detectFairValueGaps(bars, atrSeries, params);
  const orderBlocks = detectOrderBlocks(bars, atrSeries, params);
  const equilibriumZone = detectEquilibriumZone(bars, internalSwings);
  const { pools: liquidityPools, sweeps: liquiditySweeps } = detectLiquidityAndSweeps(
    bars,
    internalSwings,
    atrSeries,
    params,
  );
  const { killzoneBars, killzoneWindows, activeKillzoneSpans, referenceLevels } =
    detectKillzonesAndReferenceLevels(bars);

  const overlays = buildChartOverlays({
    orderBlocks,
    fairValueGaps,
    liquidityPools,
    structureBreaks,
    killzoneWindows,
    activeKillzoneSpans,
    liquiditySweeps,
    params,
    lastBarCloseUtcMs: lastBar.closeTimeUtcMs,
  });

  return {
    evaluationNowUtc: nowBarCloseUtcMs,
    overlays,
    setups: [],
    grades: [],
    inputHash,
    params,
    atrLatest,
    ltfBias,
    htfBias,
    swings: internalSwings.map(stripInternalSwing),
    structureBreaks,
    orderBlocks,
    fairValueGaps,
    equilibriumZone,
    liquidityPools,
    liquiditySweeps,
    killzoneBars,
    killzoneWindows,
    referenceLevels,
  };
}

/**
 * Projects a full `AnalysisStepResult` back to an earlier timestamp `asOfUtcMs`,
 * keeping only structures confirmed `<= asOfUtcMs` and rolling back future lifecycle transitions.
 */
export function projectAnalysisAsOf(
  result: AnalysisStepResult,
  asOfUtcMs: number,
): {
  readonly swings: AnalysisStepResult['swings'];
  readonly structureBreaks: AnalysisStepResult['structureBreaks'];
  readonly orderBlocks: AnalysisStepResult['orderBlocks'];
  readonly fairValueGaps: AnalysisStepResult['fairValueGaps'];
  readonly liquidityPools: AnalysisStepResult['liquidityPools'];
  readonly liquiditySweeps: AnalysisStepResult['liquiditySweeps'];
  readonly killzoneBars: AnalysisStepResult['killzoneBars'];
  readonly killzoneWindows: AnalysisStepResult['killzoneWindows'];
  readonly referenceLevels: AnalysisStepResult['referenceLevels'];
  readonly ltfBias: TrendBias;
} {
  const swings = result.swings.filter((s) => s.confirmedAtUtc <= asOfUtcMs);
  const structureBreaks = result.structureBreaks.filter((b) => b.confirmedAtUtc <= asOfUtcMs);
  const ltfBias: TrendBias = structureBreaks.at(-1)?.direction ?? 'NEUTRAL';

  const orderBlocks = result.orderBlocks
    .filter((ob) => ob.confirmedAtUtc <= asOfUtcMs)
    .map((ob) => {
      const mitigatedAtUtc =
        ob.mitigatedAtUtc !== null && ob.mitigatedAtUtc <= asOfUtcMs ? ob.mitigatedAtUtc : null;
      const invalidatedAtUtc =
        ob.invalidatedAtUtc !== null && ob.invalidatedAtUtc <= asOfUtcMs
          ? ob.invalidatedAtUtc
          : null;
      const status: OrderBlock['status'] =
        invalidatedAtUtc !== null
          ? 'INVALIDATED'
          : mitigatedAtUtc !== null
            ? 'MITIGATED'
            : 'ACTIVE';
      return { ...ob, mitigatedAtUtc, invalidatedAtUtc, status };
    });

  const fairValueGaps = result.fairValueGaps
    .filter((fvg) => fvg.confirmedAtUtc <= asOfUtcMs)
    .map((fvg) => {
      const mitigatedAtUtc =
        fvg.mitigatedAtUtc !== null && fvg.mitigatedAtUtc <= asOfUtcMs ? fvg.mitigatedAtUtc : null;
      const invertedAtUtc =
        fvg.invertedAtUtc !== null && fvg.invertedAtUtc <= asOfUtcMs ? fvg.invertedAtUtc : null;
      const status: FairValueGap['status'] =
        invertedAtUtc !== null ? 'INVERTED' : mitigatedAtUtc !== null ? 'MITIGATED' : 'ACTIVE';
      return { ...fvg, mitigatedAtUtc, invertedAtUtc, status };
    });

  const liquidityPools = result.liquidityPools
    .filter((pool) => pool.confirmedAtUtc <= asOfUtcMs)
    .map((pool) => {
      const sweptAtUtc =
        pool.sweptAtUtc !== null && pool.sweptAtUtc <= asOfUtcMs ? pool.sweptAtUtc : null;
      const consumedAtUtc =
        pool.consumedAtUtc !== null && pool.consumedAtUtc <= asOfUtcMs ? pool.consumedAtUtc : null;
      const status: LiquidityPool['status'] =
        sweptAtUtc !== null ? 'SWEPT' : consumedAtUtc !== null ? 'CONSUMED' : 'ACTIVE';
      return { ...pool, sweptAtUtc, consumedAtUtc, status };
    });

  const liquiditySweeps = result.liquiditySweeps.filter((sw) => sw.confirmedAtUtc <= asOfUtcMs);
  const killzoneBars = result.killzoneBars.filter((kb) => kb.confirmedAtUtc <= asOfUtcMs);
  const killzoneWindows = result.killzoneWindows.filter((kw) => kw.confirmedAtUtc <= asOfUtcMs);
  const referenceLevels = result.referenceLevels.filter((rl) => rl.confirmedAtUtc <= asOfUtcMs);

  return {
    swings,
    structureBreaks,
    orderBlocks,
    fairValueGaps,
    liquidityPools,
    liquiditySweeps,
    killzoneBars,
    killzoneWindows,
    referenceLevels,
    ltfBias,
  };
}
