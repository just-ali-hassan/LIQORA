import type {
  AstConfluenceEvalResult,
  AstDirectionMatch,
  AstEvalTraceNode,
  AstSetupEvaluation,
  BosConfirmedPredicate,
  Candle,
  ChochConfirmedPredicate,
  DisplacementPresentPredicate,
  FvgOverlapPredicate,
  HtfBiasPredicate,
  InKillzonePredicate,
  LiquiditySweptPredicate,
  ObOverlapPredicate,
  RrRatioPredicate,
  RuleAstNode,
  SessionLevelSweptPredicate,
  SetupDirection,
  SetupGrade,
  StrategyDslDocument,
  StrategyEvaluationResult,
  Timeframe,
} from '@liqora/contracts';
import { computeMtfConfluence } from './confluence.js';
import { onCandleClosed } from './engine.js';
import { collectCandidatePois, resolveSetupTradePlan, type CandidatePoi } from './grading.js';
import {
  INTERNAL_PRICE_SCALE,
  PARAM_SCALE_DENOM,
  computeAnalysisInputHash,
  computeWilderAtrScaled,
  formatScaledBigInt,
  parseDecimalToScaledBigInt,
  resolveSmcParams,
  scaleParameterNumber,
  toScaledCandles,
  type ScaledCandleInternal,
} from './math.js';
import { isDisplacementBar } from './pd-arrays.js';
import { validateStrategyAst } from './strategy-validator.js';
import type {
  AnalysisStepResult,
  ConfirmedHtfStructure,
  SmcBaselineParams,
  StrategyVersionSpec,
  TrendBias,
} from './types.js';

interface CandidateEvaluationContext {
  readonly entryTf: Timeframe;
  readonly candidate: CandidatePoi;
  readonly bars: readonly ScaledCandleInternal[];
  readonly atrSeries: readonly bigint[];
  readonly params: SmcBaselineParams;
  readonly analysis: AnalysisStepResult;
  readonly confirmedHtf: readonly ConfirmedHtfStructure[];
  readonly riskScaled: bigint;
  readonly rewardScaled: bigint;
  readonly rrRatio: number;
  readonly directionalOrderValid: boolean;
  readonly invalidationMatchesEntry: boolean;
}

function resolveDirectionMatch(
  match: AstDirectionMatch,
  setupDirection: SetupDirection,
): 'BULLISH' | 'BEARISH' {
  if (match === 'ALIGNED') {
    return setupDirection === 'LONG' ? 'BULLISH' : 'BEARISH';
  }
  return match;
}

function rangesOverlap(aLow: bigint, aHigh: bigint, bLow: bigint, bHigh: bigint): boolean {
  return aLow <= bHigh && aHigh >= bLow;
}

function formatTraceNode(input: {
  readonly nodePath: string;
  readonly nodeKind: AstEvalTraceNode['nodeKind'];
  readonly predicate?: AstEvalTraceNode['predicate'] | undefined;
  readonly passed: boolean;
  readonly reason: string;
  readonly evidenceRefIds: readonly string[];
  readonly children?: readonly AstEvalTraceNode[] | undefined;
}): AstEvalTraceNode {
  return {
    nodePath: input.nodePath,
    nodeKind: input.nodeKind,
    ...(input.predicate !== undefined ? { predicate: input.predicate } : {}),
    passed: input.passed,
    reason: input.reason,
    evidenceRefIds: input.evidenceRefIds,
    ...(input.children !== undefined ? { children: input.children } : {}),
  };
}

function evaluateHtfBiasPredicate(
  pred: HtfBiasPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const setupConfirmedAtUtc = ctx.candidate.confirmedAtUtc;
  const setupExpectedBias: 'BULLISH' | 'BEARISH' =
    ctx.candidate.direction === 'LONG' ? 'BULLISH' : 'BEARISH';

  let ltfBiasAtSetup: TrendBias = 'NEUTRAL';
  for (const brk of ctx.analysis.structureBreaks) {
    if (brk.confirmedAtUtc <= setupConfirmedAtUtc) {
      ltfBiasAtSetup = brk.direction;
    }
  }

  const { confirmedHtf, htfBias } = computeMtfConfluence(
    ctx.confirmedHtf,
    ltfBiasAtSetup,
    setupConfirmedAtUtc,
  );

  const expectedBias: TrendBias = pred.equals === 'ALIGNED' ? setupExpectedBias : pred.equals;

  let directAligned: boolean;
  if (pred.tf === 'OVERALL') {
    if (pred.equals === 'ALIGNED') {
      const has4hOr1d =
        htfBias.byTimeframe['1D'] === expectedBias || htfBias.byTimeframe['4h'] === expectedBias;
      directAligned = has4hOr1d && htfBias.overallBias === expectedBias;
    } else {
      directAligned = htfBias.overallBias === expectedBias;
    }
  } else {
    directAligned = htfBias.byTimeframe[pred.tf] === expectedBias;
  }

  const chochLookback = pred.chochLookbackBars ?? 12;
  const minChochIdx = Math.max(0, ctx.candidate.confirmBarIndex - chochLookback);
  const minChochTime = ctx.bars[minChochIdx]!.openTimeUtcMs;
  const recentChoch =
    pred.allowChochOverride === true && expectedBias !== 'NEUTRAL'
      ? ctx.analysis.structureBreaks.find(
          (b) =>
            b.kind === 'CHOCH' &&
            b.direction === expectedBias &&
            b.confirmedAtUtc <= setupConfirmedAtUtc &&
            b.confirmedAtUtc >= minChochTime,
        )
      : undefined;

  const passed = directAligned || recentChoch !== undefined;
  const evidenceRefIds = confirmedHtf
    .filter((h) => (h.kind === 'BOS' || h.kind === 'CHOCH') && h.direction === expectedBias)
    .slice(-3)
    .map((h) => h.id);
  if (recentChoch && !directAligned) {
    evidenceRefIds.push(recentChoch.id);
  }

  const bias1D = htfBias.byTimeframe['1D'];
  const bias4h = htfBias.byTimeframe['4h'];
  const reason = directAligned
    ? `HTF ${pred.tf} bias matches ${expectedBias} (1D=${bias1D}, 4h=${bias4h}, overall=${htfBias.overallBias}).`
    : recentChoch
      ? `Confirmed ${expectedBias} CHoCH reversal (${recentChoch.id}) overrides HTF bias (1D=${bias1D}, 4h=${bias4h}).`
      : `HTF ${pred.tf} bias failed ${expectedBias} check (1D=${bias1D}, 4h=${bias4h}, overall=${htfBias.overallBias}).`;

  return {
    predicate: 'htf_bias',
    passed,
    reason,
    evidenceRefIds,
  };
}

function findCausalSessionLevelSweep(input: {
  readonly levels: ReadonlyArray<'PDH' | 'PDL' | 'PWH' | 'PWL' | 'ASIAN_HIGH' | 'ASIAN_LOW'>;
  readonly minBarIdx: number;
  readonly confirmBarIndex: number;
  readonly closeBackInside: boolean;
  readonly ctx: CandidateEvaluationContext;
}): string | null {
  const setupConfirmedAtUtc = input.ctx.candidate.confirmedAtUtc;
  for (const ref of input.ctx.analysis.referenceLevels) {
    if (ref.confirmedAtUtc > setupConfirmedAtUtc || !input.levels.includes(ref.kind)) {
      continue;
    }
    const isHighLevel = ref.kind === 'PDH' || ref.kind === 'PWH' || ref.kind === 'ASIAN_HIGH';
    const refScaled = parseDecimalToScaledBigInt(ref.price, INTERNAL_PRICE_SCALE);

    for (let sIdx = input.minBarIdx; sIdx <= input.confirmBarIndex; sIdx += 1) {
      const barS = input.ctx.bars[sIdx]!;
      if (barS.closeTimeUtcMs <= ref.confirmedAtUtc) {
        continue;
      }
      const swept = isHighLevel
        ? barS.highScaled > refScaled && (!input.closeBackInside || barS.closeScaled < refScaled)
        : barS.lowScaled < refScaled && (!input.closeBackInside || barS.closeScaled > refScaled);
      if (swept) {
        return ref.id;
      }
    }
  }
  return null;
}

function evaluateLiquiditySweptPredicate(
  pred: LiquiditySweptPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const setupConfirmedAtUtc = ctx.candidate.confirmedAtUtc;
  const minSweepIdx = Math.max(0, ctx.candidate.confirmBarIndex - pred.withinBars);
  const minSweepTime = ctx.bars[minSweepIdx]!.openTimeUtcMs;
  const opposingSide: 'SSL' | 'BSL' = ctx.candidate.direction === 'LONG' ? 'SSL' : 'BSL';
  const expectedSide: 'SSL' | 'BSL' | null =
    pred.direction !== undefined
      ? resolveDirectionMatch(pred.direction, ctx.candidate.direction) === 'BULLISH'
        ? 'SSL'
        : 'BSL'
      : pred.targets.includes('OPPOSING_LIQUIDITY')
        ? opposingSide
        : null;

  const matchingSweep = ctx.analysis.liquiditySweeps.find((sw) => {
    if (sw.confirmedAtUtc > setupConfirmedAtUtc || sw.confirmedAtUtc < minSweepTime) {
      return false;
    }
    if (expectedSide !== null && sw.side !== expectedSide) {
      return false;
    }
    return pred.targets.some((target) => {
      if (target === 'OPPOSING_LIQUIDITY') {
        return sw.side === opposingSide;
      }
      if (target === 'SSL' || target === 'BSL') {
        return sw.side === target;
      }
      return sw.poolKind === target;
    });
  });

  if (matchingSweep) {
    return {
      predicate: 'liquidity_swept',
      passed: true,
      reason: `Confirmed ${matchingSweep.poolKind} ${matchingSweep.side} liquidity sweep at ${matchingSweep.levelPrice}.`,
      evidenceRefIds: [matchingSweep.id],
    };
  }

  const sessionTargets: Array<'PDH' | 'PDL' | 'PWH' | 'PWL' | 'ASIAN_HIGH' | 'ASIAN_LOW'> = [];
  for (const target of pred.targets) {
    if (target === 'OPPOSING_LIQUIDITY') {
      if (ctx.candidate.direction === 'LONG') {
        sessionTargets.push('PDL', 'PWL', 'ASIAN_LOW');
      } else {
        sessionTargets.push('PDH', 'PWH', 'ASIAN_HIGH');
      }
    } else if (
      target === 'PDH' ||
      target === 'PDL' ||
      target === 'PWH' ||
      target === 'PWL' ||
      target === 'ASIAN_HIGH' ||
      target === 'ASIAN_LOW'
    ) {
      sessionTargets.push(target);
    }
  }

  if (sessionTargets.length > 0) {
    const refId = findCausalSessionLevelSweep({
      levels: sessionTargets,
      minBarIdx: minSweepIdx,
      confirmBarIndex: ctx.candidate.confirmBarIndex,
      closeBackInside: true,
      ctx,
    });
    if (refId !== null) {
      return {
        predicate: 'liquidity_swept',
        passed: true,
        reason: `Confirmed session reference level sweep (${refId}) within ${pred.withinBars} bars.`,
        evidenceRefIds: [refId],
      };
    }
  }

  return {
    predicate: 'liquidity_swept',
    passed: false,
    reason: `No confirmed liquidity sweep matching [${pred.targets.join(', ')}] within ${pred.withinBars} bars.`,
    evidenceRefIds: [],
  };
}

function evaluateSessionLevelSweptPredicate(
  pred: SessionLevelSweptPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const minSweepIdx = Math.max(0, ctx.candidate.confirmBarIndex - pred.withinBars);
  const closeBackInside = pred.closeBackInside ?? true;
  const refId = findCausalSessionLevelSweep({
    levels: pred.levels,
    minBarIdx: minSweepIdx,
    confirmBarIndex: ctx.candidate.confirmBarIndex,
    closeBackInside,
    ctx,
  });

  return refId !== null
    ? {
        predicate: 'session_level_swept',
        passed: true,
        reason: `Confirmed session level sweep (${refId}) within ${pred.withinBars} bars.`,
        evidenceRefIds: [refId],
      }
    : {
        predicate: 'session_level_swept',
        passed: false,
        reason: `No session level sweep among [${pred.levels.join(', ')}] within ${pred.withinBars} bars.`,
        evidenceRefIds: [],
      };
}

function evaluateStructureBreakPredicate(
  kind: 'BOS' | 'CHOCH',
  pred: BosConfirmedPredicate | ChochConfirmedPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const predicateName = kind === 'BOS' ? 'bos_confirmed' : 'choch_confirmed';
  const expectedDir = resolveDirectionMatch(pred.direction, ctx.candidate.direction);
  const setupConfirmedAtUtc = ctx.candidate.confirmedAtUtc;

  if (pred.tf === 'ENTRY' || pred.tf === ctx.entryTf) {
    const withinBars = pred.withinBars ?? 16;
    const minBreakIdx = Math.max(0, ctx.candidate.confirmBarIndex - withinBars);
    const minBreakTime = ctx.bars[minBreakIdx]!.openTimeUtcMs;
    const match = ctx.analysis.structureBreaks.find(
      (b) =>
        b.kind === kind &&
        b.direction === expectedDir &&
        b.confirmedAtUtc <= setupConfirmedAtUtc &&
        b.confirmedAtUtc >= minBreakTime &&
        (pred.breakMode === undefined || b.breakMode === pred.breakMode),
    );

    return match
      ? {
          predicate: predicateName,
          passed: true,
          reason: `Confirmed ${expectedDir} ${kind} (${match.id}) at ${match.price}.`,
          evidenceRefIds: [match.id],
        }
      : {
          predicate: predicateName,
          passed: false,
          reason: `No confirmed ${expectedDir} ${kind} on ${ctx.entryTf} within ${withinBars} bars.`,
          evidenceRefIds: [],
        };
  }

  const htfMatch = ctx.confirmedHtf.find(
    (h) =>
      h.tf === pred.tf &&
      h.kind === kind &&
      h.direction === expectedDir &&
      h.confirmedAtUtc <= setupConfirmedAtUtc,
  );
  return htfMatch
    ? {
        predicate: predicateName,
        passed: true,
        reason: `Confirmed ${pred.tf} ${expectedDir} ${kind} (${htfMatch.id}).`,
        evidenceRefIds: [htfMatch.id],
      }
    : {
        predicate: predicateName,
        passed: false,
        reason: `No confirmed ${pred.tf} ${expectedDir} ${kind} at or before setup confirmation.`,
        evidenceRefIds: [],
      };
}

function evaluateDisplacementPredicate(
  pred: DisplacementPresentPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const expectedDir = resolveDirectionMatch(pred.direction, ctx.candidate.direction);
  const setupDir = ctx.candidate.direction === 'LONG' ? 'BULLISH' : 'BEARISH';
  const withinBars = pred.withinBars ?? 4;
  const startIdx = Math.max(0, ctx.candidate.confirmBarIndex - (withinBars - 1));

  const effectiveParams: SmcBaselineParams = {
    ...ctx.params,
    ...(pred.minBodyAtr !== undefined ? { minDisplacementBodyAtr: pred.minBodyAtr } : {}),
    ...(pred.minBodyRatio !== undefined ? { minDisplacementBodyRatio: pred.minBodyRatio } : {}),
  };

  if (
    ctx.candidate.poiKind === 'OB' &&
    expectedDir === setupDir &&
    pred.minBodyAtr === undefined &&
    pred.minBodyRatio === undefined
  ) {
    return {
      predicate: 'displacement_present',
      passed: true,
      reason: `Order Block POI ${ctx.candidate.poiId} formed on confirmed ${expectedDir} displacement.`,
      evidenceRefIds: [ctx.candidate.poiId],
    };
  }

  for (let dIdx = startIdx; dIdx <= ctx.candidate.confirmBarIndex; dIdx += 1) {
    const bar = ctx.bars[dIdx]!;
    const atr = ctx.atrSeries[dIdx] ?? 0n;
    if (isDisplacementBar(bar, atr, effectiveParams) === expectedDir) {
      return {
        predicate: 'displacement_present',
        passed: true,
        reason: `Confirmed ${expectedDir} displacement bar at ${bar.closeTimeUtcMs}.`,
        evidenceRefIds: [`disp_${bar.openTimeUtcMs}`],
      };
    }
  }

  return {
    predicate: 'displacement_present',
    passed: false,
    reason: `No ${expectedDir} displacement bar satisfying ATR (${effectiveParams.minDisplacementBodyAtr}x) and body ratio (${effectiveParams.minDisplacementBodyRatio}) within ${withinBars} bars.`,
    evidenceRefIds: [],
  };
}

function matchHtfPoiOverlap(input: {
  readonly kind: 'OB' | 'FVG';
  readonly tf: '15m' | '1h' | '4h' | '1D';
  readonly expectedDir: 'BULLISH' | 'BEARISH';
  readonly ctx: CandidateEvaluationContext;
}): string | null {
  const setupConfirmedAtUtc = input.ctx.candidate.confirmedAtUtc;
  const candLow = input.ctx.candidate.poiLowScaled ?? input.ctx.candidate.entryScaled;
  const candHigh = input.ctx.candidate.poiHighScaled ?? input.ctx.candidate.entryScaled;

  for (const h of input.ctx.confirmedHtf) {
    if (
      h.tf !== input.tf ||
      h.kind !== input.kind ||
      h.direction !== input.expectedDir ||
      h.confirmedAtUtc > setupConfirmedAtUtc
    ) {
      continue;
    }
    if (h.lowPrice !== undefined && h.highPrice !== undefined) {
      const hLow = parseDecimalToScaledBigInt(h.lowPrice, INTERNAL_PRICE_SCALE);
      const hHigh = parseDecimalToScaledBigInt(h.highPrice, INTERNAL_PRICE_SCALE);
      if (rangesOverlap(candLow, candHigh, hLow, hHigh)) {
        return h.id;
      }
    } else if (h.price !== undefined) {
      const hPrice = parseDecimalToScaledBigInt(h.price, INTERNAL_PRICE_SCALE);
      if (hPrice >= candLow && hPrice <= candHigh) {
        return h.id;
      }
    }
  }
  return null;
}

function evaluateObOverlapPredicate(
  pred: ObOverlapPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const expectedDir = resolveDirectionMatch(pred.direction ?? 'ALIGNED', ctx.candidate.direction);
  const setupConfirmedAtUtc = ctx.candidate.confirmedAtUtc;

  if (pred.tf !== 'ENTRY' && pred.tf !== ctx.entryTf) {
    const htfId = matchHtfPoiOverlap({
      kind: 'OB',
      tf: pred.tf,
      expectedDir,
      ctx,
    });
    return htfId !== null
      ? {
          predicate: 'ob_overlap',
          passed: true,
          reason: `Overlaps confirmed ${pred.tf} ${expectedDir} Order Block (${htfId}).`,
          evidenceRefIds: [htfId],
        }
      : {
          predicate: 'ob_overlap',
          passed: false,
          reason: `No overlapping ${pred.tf} ${expectedDir} Order Block confirmed at setup time.`,
          evidenceRefIds: [],
        };
  }

  if (ctx.candidate.poiKind === 'NONE') {
    return {
      predicate: 'ob_overlap',
      passed: false,
      reason: `Candidate ${ctx.candidate.poiId} has no active Order Block POI.`,
      evidenceRefIds: [],
    };
  }

  const candLow = ctx.candidate.poiLowScaled!;
  const candHigh = ctx.candidate.poiHighScaled!;

  const matchedOb = ctx.analysis.orderBlocks.find((ob) => {
    if (ob.direction !== expectedDir || ob.confirmedAtUtc > setupConfirmedAtUtc) {
      return false;
    }
    if (pred.unmitigatedOnly) {
      const unmitigated = ob.mitigatedAtUtc === null || ob.mitigatedAtUtc > setupConfirmedAtUtc;
      const uninvalidated =
        ob.invalidatedAtUtc === null || ob.invalidatedAtUtc > setupConfirmedAtUtc;
      if (!unmitigated || !uninvalidated) {
        return false;
      }
    }
    if (ctx.candidate.poiKind === 'OB' && ob.id === ctx.candidate.poiId) {
      return true;
    }
    const obLow = parseDecimalToScaledBigInt(ob.lowPrice, INTERNAL_PRICE_SCALE);
    const obHigh = parseDecimalToScaledBigInt(ob.highPrice, INTERNAL_PRICE_SCALE);
    return rangesOverlap(candLow, candHigh, obLow, obHigh);
  });

  return matchedOb
    ? {
        predicate: 'ob_overlap',
        passed: true,
        reason: `Active ${pred.unmitigatedOnly ? 'unmitigated ' : ''}${expectedDir} OB POI (${matchedOb.id}) confirmed at ${setupConfirmedAtUtc}.`,
        evidenceRefIds: [matchedOb.id],
      }
    : {
        predicate: 'ob_overlap',
        passed: false,
        reason: `No ${pred.unmitigatedOnly ? 'unmitigated ' : ''}${expectedDir} Order Block overlaps ${ctx.candidate.poiId}.`,
        evidenceRefIds: [],
      };
}

function evaluateFvgOverlapPredicate(
  pred: FvgOverlapPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const expectedDir = resolveDirectionMatch(pred.direction ?? 'ALIGNED', ctx.candidate.direction);
  const setupConfirmedAtUtc = ctx.candidate.confirmedAtUtc;

  if (pred.tf !== 'ENTRY' && pred.tf !== ctx.entryTf) {
    const htfId = matchHtfPoiOverlap({
      kind: 'FVG',
      tf: pred.tf,
      expectedDir,
      ctx,
    });
    return htfId !== null
      ? {
          predicate: 'fvg_overlap',
          passed: true,
          reason: `Overlaps confirmed ${pred.tf} ${expectedDir} FVG (${htfId}).`,
          evidenceRefIds: [htfId],
        }
      : {
          predicate: 'fvg_overlap',
          passed: false,
          reason: `No overlapping ${pred.tf} ${expectedDir} FVG confirmed at setup time.`,
          evidenceRefIds: [],
        };
  }

  if (ctx.candidate.poiKind === 'NONE') {
    return {
      predicate: 'fvg_overlap',
      passed: false,
      reason: `Candidate ${ctx.candidate.poiId} has no active FVG POI.`,
      evidenceRefIds: [],
    };
  }

  const candLow = ctx.candidate.poiLowScaled!;
  const candHigh = ctx.candidate.poiHighScaled!;
  const atrAtConfirm = ctx.atrSeries[ctx.candidate.confirmBarIndex] ?? 0n;
  const minAtrScaled =
    pred.minAtrMultiple !== undefined ? scaleParameterNumber(pred.minAtrMultiple) : null;

  const matchedFvg = ctx.analysis.fairValueGaps.find((fvg) => {
    if (fvg.direction !== expectedDir || fvg.confirmedAtUtc > setupConfirmedAtUtc) {
      return false;
    }
    if (pred.unmitigatedOnly) {
      const unmitigated = fvg.mitigatedAtUtc === null || fvg.mitigatedAtUtc > setupConfirmedAtUtc;
      const uninverted = fvg.invertedAtUtc === null || fvg.invertedAtUtc > setupConfirmedAtUtc;
      if (!unmitigated || !uninverted) {
        return false;
      }
    }
    if (minAtrScaled !== null) {
      if (atrAtConfirm <= 0n) {
        return false;
      }
      const gapWidthScaled = parseDecimalToScaledBigInt(fvg.gapWidth, INTERNAL_PRICE_SCALE);
      if (gapWidthScaled * PARAM_SCALE_DENOM < atrAtConfirm * minAtrScaled) {
        return false;
      }
    }
    if (ctx.candidate.poiKind === 'FVG' && fvg.id === ctx.candidate.poiId) {
      return true;
    }
    const fvgLow = parseDecimalToScaledBigInt(fvg.lowPrice, INTERNAL_PRICE_SCALE);
    const fvgHigh = parseDecimalToScaledBigInt(fvg.highPrice, INTERNAL_PRICE_SCALE);
    return rangesOverlap(candLow, candHigh, fvgLow, fvgHigh);
  });

  return matchedFvg
    ? {
        predicate: 'fvg_overlap',
        passed: true,
        reason: `Active ${pred.unmitigatedOnly ? 'unmitigated ' : ''}${expectedDir} FVG POI (${matchedFvg.id}) confirmed at ${setupConfirmedAtUtc}.`,
        evidenceRefIds: [matchedFvg.id],
      }
    : {
        predicate: 'fvg_overlap',
        passed: false,
        reason: `No ${pred.unmitigatedOnly ? 'unmitigated ' : ''}${expectedDir} FVG overlaps ${ctx.candidate.poiId}.`,
        evidenceRefIds: [],
      };
}

function evaluateInKillzonePredicate(
  pred: InKillzonePredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  const kzBar = ctx.analysis.killzoneBars[ctx.candidate.confirmBarIndex];
  const matchedZones = (kzBar?.activeKillzones ?? []).filter((kz) => pred.killzones.includes(kz));
  const passed = matchedZones.length > 0;

  return {
    predicate: 'in_killzone',
    passed,
    reason: passed
      ? `Trigger confirmed inside target ICT Killzone (${matchedZones.join(', ')}).`
      : `Trigger outside target killzones [${pred.killzones.join(', ')}] (session=${kzBar?.session ?? 'OFF_SESSION'}).`,
    evidenceRefIds: kzBar && passed ? [`kz_bar_${kzBar.anchorTimeUtc}`] : [],
  };
}

function evaluateRrRatioPredicate(
  pred: RrRatioPredicate,
  ctx: CandidateEvaluationContext,
): Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'> {
  if (ctx.riskScaled <= 0n || ctx.invalidationMatchesEntry || !ctx.directionalOrderValid) {
    return {
      predicate: 'rr_ratio',
      passed: false,
      reason: `R:R ${ctx.rrRatio.toFixed(2)} failed: invalid stop/target geometry or zero risk distance.`,
      evidenceRefIds: [ctx.candidate.poiId],
    };
  }

  let passed = false;
  let comparisonText = '';
  if (pred.operator === '>=') {
    const thresholdScaled = scaleParameterNumber(pred.value);
    passed = ctx.rewardScaled * PARAM_SCALE_DENOM >= ctx.riskScaled * thresholdScaled;
    comparisonText = `>= ${pred.value.toFixed(2)}`;
  } else if (pred.operator === '<=') {
    const thresholdScaled = scaleParameterNumber(pred.value);
    passed = ctx.rewardScaled * PARAM_SCALE_DENOM <= ctx.riskScaled * thresholdScaled;
    comparisonText = `<= ${pred.value.toFixed(2)}`;
  } else if (pred.operator === 'between') {
    const minScaled = scaleParameterNumber(pred.min);
    const maxScaled = scaleParameterNumber(pred.max);
    passed =
      ctx.rewardScaled * PARAM_SCALE_DENOM >= ctx.riskScaled * minScaled &&
      ctx.rewardScaled * PARAM_SCALE_DENOM <= ctx.riskScaled * maxScaled;
    comparisonText = `between ${pred.min.toFixed(2)} and ${pred.max.toFixed(2)}`;
  }

  return {
    predicate: 'rr_ratio',
    passed,
    reason: passed
      ? `R:R ${ctx.rrRatio.toFixed(2)} satisfies ${comparisonText}.`
      : `R:R ${ctx.rrRatio.toFixed(2)} does not satisfy ${comparisonText}.`,
    evidenceRefIds: [ctx.candidate.poiId],
  };
}

function evaluateRuleAstNode(
  node: RuleAstNode,
  nodePath: string,
  ctx: CandidateEvaluationContext,
): AstEvalTraceNode {
  if ('op' in node) {
    if (node.op === 'NOT') {
      const childTrace = evaluateRuleAstNode(node.rule, `${nodePath}.rule`, ctx);
      const passed = !childTrace.passed;
      return formatTraceNode({
        nodePath,
        nodeKind: 'NOT',
        passed,
        reason: passed ? 'Negated rule evaluated true.' : 'Negated rule evaluated false.',
        evidenceRefIds: passed ? [] : childTrace.evidenceRefIds,
        children: [childTrace],
      });
    }

    const childTraces = node.rules.map((child, idx) =>
      evaluateRuleAstNode(child, `${nodePath}.rules[${idx}]`, ctx),
    );
    const passed =
      node.op === 'ALL' ? childTraces.every((c) => c.passed) : childTraces.some((c) => c.passed);

    const passedCount = childTraces.filter((c) => c.passed).length;
    const evidenceSet = new Set<string>();
    for (const c of childTraces) {
      if (c.passed || node.op === 'ALL') {
        for (const id of c.evidenceRefIds) {
          evidenceSet.add(id);
        }
      }
    }

    return formatTraceNode({
      nodePath,
      nodeKind: node.op,
      passed,
      reason:
        node.op === 'ALL'
          ? `ALL combinator: ${passedCount}/${childTraces.length} child rules passed.`
          : `ANY combinator: ${passedCount}/${childTraces.length} child rules passed.`,
      evidenceRefIds: Array.from(evidenceSet),
      children: childTraces,
    });
  }

  let leaf: Omit<AstEvalTraceNode, 'nodePath' | 'nodeKind'>;
  switch (node.predicate) {
    case 'htf_bias':
      leaf = evaluateHtfBiasPredicate(node, ctx);
      break;
    case 'liquidity_swept':
      leaf = evaluateLiquiditySweptPredicate(node, ctx);
      break;
    case 'session_level_swept':
      leaf = evaluateSessionLevelSweptPredicate(node, ctx);
      break;
    case 'bos_confirmed':
      leaf = evaluateStructureBreakPredicate('BOS', node, ctx);
      break;
    case 'choch_confirmed':
      leaf = evaluateStructureBreakPredicate('CHOCH', node, ctx);
      break;
    case 'displacement_present':
      leaf = evaluateDisplacementPredicate(node, ctx);
      break;
    case 'ob_overlap':
      leaf = evaluateObOverlapPredicate(node, ctx);
      break;
    case 'fvg_overlap':
      leaf = evaluateFvgOverlapPredicate(node, ctx);
      break;
    case 'in_killzone':
      leaf = evaluateInKillzonePredicate(node, ctx);
      break;
    case 'rr_ratio':
      leaf = evaluateRrRatioPredicate(node, ctx);
      break;
  }

  return formatTraceNode({
    nodePath,
    nodeKind: 'PREDICATE',
    ...leaf,
  });
}

function mapAstSetupGrade(
  rootPassed: boolean,
  passedConfluenceCount: number,
  totalConfluenceCount: number,
): SetupGrade {
  if (!rootPassed) {
    return 'SKIP';
  }
  if (totalConfluenceCount === 0) {
    return 'A+';
  }
  if (passedConfluenceCount === totalConfluenceCount) {
    return 'A+';
  }
  if (passedConfluenceCount * 3 >= totalConfluenceCount * 2) {
    return 'A';
  }
  if (passedConfluenceCount * 3 >= totalConfluenceCount) {
    return 'B';
  }
  return 'SKIP';
}

/**
 * Evaluates a validated closed-world `StrategyDslDocument` against an existing
 * deterministic `AnalysisStepResult` without mutating or leaking future data.
 */
export function evaluateStrategyAstOnAnalysis(input: {
  readonly candles: readonly Candle[];
  readonly htfStructures: readonly ConfirmedHtfStructure[];
  readonly analysis: AnalysisStepResult;
  readonly strategyVersion: StrategyVersionSpec;
  readonly ruleAst: unknown;
  readonly tf?: Timeframe;
}): StrategyEvaluationResult {
  const validation = validateStrategyAst(input.ruleAst, input.strategyVersion.params);
  if (!validation.valid || !validation.document || !validation.strategyHash) {
    const summary = validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new Error(`Invalid Strategy AST: ${summary}`);
  }

  const doc: StrategyDslDocument = validation.document;
  const entryTf: Timeframe = input.tf ?? '15m';
  const evaluationNowUtc = input.analysis.evaluationNowUtc;
  const strategyHash = validation.strategyHash;
  const inputHash = computeAnalysisInputHash({
    analysisInputHash: input.analysis.inputHash,
    strategyHash,
    tf: entryTf,
  });

  if (!doc.risk.allowedTimeframes.includes(entryTf)) {
    return {
      dslVersion: doc.dslVersion,
      tf: entryTf,
      evaluationNowUtc,
      strategyHash,
      inputHash,
      evaluatedSetups: [],
      matchedSetups: [],
    };
  }

  const params = resolveSmcParams(input.strategyVersion.params);
  const causalCandles = input.candles
    .filter((c) => c.isClosed && c.closeTimeUtcMs <= evaluationNowUtc)
    .slice()
    .sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs || a.closeTimeUtcMs - b.closeTimeUtcMs);

  if (causalCandles.length === 0) {
    return {
      dslVersion: doc.dslVersion,
      tf: entryTf,
      evaluationNowUtc,
      strategyHash,
      inputHash,
      evaluatedSetups: [],
      matchedSetups: [],
    };
  }

  const confirmedHtf = input.htfStructures
    .filter((h) => h.confirmedAtUtc <= evaluationNowUtc)
    .slice()
    .sort(
      (a, b) =>
        a.confirmedAtUtc - b.confirmedAtUtc ||
        a.anchorTimeUtc - b.anchorTimeUtc ||
        a.id.localeCompare(b.id),
    );

  const bars = toScaledCandles(causalCandles, params.priceScale);
  const atrSeries = computeWilderAtrScaled(bars, params.atrPeriod);
  const candidates = collectCandidatePois({
    bars,
    orderBlocks: input.analysis.orderBlocks,
    fairValueGaps: input.analysis.fairValueGaps,
    structureBreaks: input.analysis.structureBreaks,
  });

  const evaluatedSetups: AstSetupEvaluation[] = [];

  for (const cand of candidates) {
    if (cand.confirmedAtUtc > evaluationNowUtc) {
      continue;
    }

    const atrAtConfirm = atrSeries[cand.confirmBarIndex] ?? 0n;
    const tradePlan = resolveSetupTradePlan({
      candidate: cand,
      atrAtConfirm,
      swings: input.analysis.swings,
      structureBreaks: input.analysis.structureBreaks,
      liquidityPools: input.analysis.liquidityPools,
      referenceLevels: input.analysis.referenceLevels,
      bars,
      invalidationMode: doc.invalidation.mode,
      atrBufferMultiple: doc.invalidation.atrBufferMultiple,
      minRrRatio: doc.risk.minRrRatio,
    });

    const ctx: CandidateEvaluationContext = {
      entryTf,
      candidate: cand,
      bars,
      atrSeries,
      params,
      analysis: input.analysis,
      confirmedHtf,
      riskScaled: tradePlan.riskScaled,
      rewardScaled: tradePlan.rewardScaled,
      rrRatio: tradePlan.rrRatio,
      directionalOrderValid: tradePlan.directionalOrderValid,
      invalidationMatchesEntry: tradePlan.invalidationScaled === cand.entryScaled,
    };

    const rawRootTrace = evaluateRuleAstNode(doc.root, 'root', ctx);
    const directionAllowed = doc.risk.allowedDirections.includes(cand.direction);
    const rootTrace: AstEvalTraceNode = directionAllowed
      ? rawRootTrace
      : formatTraceNode({
          nodePath: 'root',
          nodeKind: rawRootTrace.nodeKind,
          ...(rawRootTrace.predicate !== undefined ? { predicate: rawRootTrace.predicate } : {}),
          passed: false,
          reason: `Setup direction ${cand.direction} excluded by risk.allowedDirections [${doc.risk.allowedDirections.join(', ')}].`,
          evidenceRefIds: [],
          ...(rawRootTrace.children !== undefined ? { children: rawRootTrace.children } : {}),
        });

    const confluenceResults: AstConfluenceEvalResult[] = doc.confluenceRules.map((cr, idx) => {
      const trace = evaluateRuleAstNode(cr.rule, `confluenceRules[${idx}].rule`, ctx);
      return {
        key: cr.key,
        label: cr.label,
        passed: trace.passed,
        trace,
      };
    });

    const rootPassed = directionAllowed && rawRootTrace.passed;
    const passedConfluenceCount = confluenceResults.filter((c) => c.passed).length;
    const grade = mapAstSetupGrade(rootPassed, passedConfluenceCount, confluenceResults.length);
    const matched = rootPassed && grade !== 'SKIP';

    evaluatedSetups.push({
      setupId: `setup_${cand.poiId}_${cand.direction.toLowerCase()}`,
      poiId: cand.poiId,
      poiKind: cand.poiKind,
      direction: cand.direction,
      matched,
      rootPassed,
      grade,
      passedConfluenceCount,
      totalConfluenceCount: confluenceResults.length,
      entryPrice: formatScaledBigInt(tradePlan.entryScaled, cand.displayScale),
      slPrice: formatScaledBigInt(tradePlan.slScaled, cand.displayScale),
      tp1Price: formatScaledBigInt(tradePlan.tp1Scaled, cand.displayScale),
      tp2Price:
        tradePlan.tp2Scaled !== null
          ? formatScaledBigInt(tradePlan.tp2Scaled, cand.displayScale)
          : null,
      invalidationPrice: formatScaledBigInt(tradePlan.invalidationScaled, cand.displayScale),
      invalidationRule: tradePlan.invalidationRule,
      rrRatio: tradePlan.rrRatio,
      anchorTimeUtc: cand.anchorTimeUtc,
      confirmedAtUtc: cand.confirmedAtUtc,
      rootTrace,
      confluenceResults,
    });
  }

  return {
    dslVersion: doc.dslVersion,
    tf: entryTf,
    evaluationNowUtc,
    strategyHash,
    inputHash,
    evaluatedSetups,
    matchedSetups: evaluatedSetups.filter((s) => s.matched),
  };
}

/**
 * Pure deterministic end-to-end entrypoint: runs `onCandleClosed` strictly up to
 * `nowBarCloseUtcMs` and evaluates the validated `StrategyDslDocument` AST.
 */
export function evaluateStrategyAstOnCandles(input: {
  readonly candles: readonly Candle[];
  readonly htfStructures: readonly ConfirmedHtfStructure[];
  readonly strategyVersion: StrategyVersionSpec;
  readonly ruleAst: unknown;
  readonly nowBarCloseUtcMs: number;
  readonly tf?: Timeframe;
}): StrategyEvaluationResult {
  const validation = validateStrategyAst(input.ruleAst, input.strategyVersion.params);
  if (!validation.valid || !validation.document) {
    const summary = validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    throw new Error(`Invalid Strategy AST: ${summary}`);
  }

  const analysis = onCandleClosed(
    input.candles,
    input.htfStructures,
    input.strategyVersion,
    input.nowBarCloseUtcMs,
  );

  return evaluateStrategyAstOnAnalysis({
    candles: input.candles,
    htfStructures: input.htfStructures,
    analysis,
    strategyVersion: input.strategyVersion,
    ruleAst: validation.document,
    ...(input.tf !== undefined ? { tf: input.tf } : {}),
  });
}
