import {
  ClientOrderIdSchema,
  DEFAULT_RISK_ENGINE_CONFIG,
  RiskAccountSnapshotSchema,
  RiskEngineConfigSchema,
  RiskEvaluationVerdictSchema,
  RiskMarketSnapshotSchema,
  RiskOrderIntentSchema,
  type ApprovalRiskSnapshot,
  type EmergencyStopState,
  type RiskAccountSnapshot,
  type RiskEngineConfig,
  type RiskEvaluationVerdict,
  type RiskMarketSnapshot,
  type RiskOrderIntent,
  type RiskRuleCheck,
  type RiskVetoCode,
} from '@liqora/contracts';
import {
  INTERNAL_RISK_SCALE,
  PCT_100_PPM,
  PCT_PPM_UNIT,
  SCALE_FACTOR,
  absBigInt,
  applyAdverseBufferToPrice,
  computeFeeScaled,
  floorToDecimals,
  formatScaledBigInt,
  minBigInt,
  mulScaled,
  pctToPpm,
  quantizeCeilScaled,
  quantizeScaled,
  ratioToPpm,
  tryParseDecimalToScaledBigInt,
} from './decimal.js';

export interface EvaluateRiskInput {
  readonly intent: RiskOrderIntent;
  readonly account: RiskAccountSnapshot;
  readonly market: RiskMarketSnapshot;
  readonly config?: Partial<RiskEngineConfig>;
  readonly emergencyStop: EmergencyStopState;
  readonly nowUtcMs: number;
  readonly knownIdempotencyKeys?: ReadonlySet<string>;
}

function addVeto(vetoes: RiskVetoCode[], code: RiskVetoCode): void {
  if (!vetoes.includes(code)) {
    vetoes.push(code);
  }
}

function ceilPctPpm(partScaled: bigint, wholeScaled: bigint): bigint {
  if (wholeScaled <= 0n) {
    return PCT_100_PPM;
  }
  if (partScaled <= 0n) {
    return 0n;
  }
  return (partScaled * PCT_100_PPM + wholeScaled - 1n) / wholeScaled;
}

function ppmToPctNumber(ppm: bigint): number {
  return Number(ppm) / Number(PCT_PPM_UNIT);
}

/**
 * Pure deterministic Hard Risk Veto & Position Sizing Engine.
 * Zero I/O, zero network, zero database calls, zero `Date.now()` / `Math.random()`.
 * Fails closed on any invalid input, stale feed, active E-Stop, or breached limit.
 */
export function evaluateRisk(input: EvaluateRiskInput): RiskEvaluationVerdict {
  const vetoes: RiskVetoCode[] = [];
  const checks: RiskRuleCheck[] = [];

  const parsedConfig = RiskEngineConfigSchema.safeParse({
    ...DEFAULT_RISK_ENGINE_CONFIG,
    ...(input.config ?? {}),
  });
  const config: RiskEngineConfig = parsedConfig.success
    ? parsedConfig.data
    : DEFAULT_RISK_ENGINE_CONFIG;
  if (!parsedConfig.success) {
    addVeto(vetoes, 'INVALID_SL_TP');
    checks.push({
      rule: 'CONFIG_VALID',
      passed: false,
      vetoCode: 'INVALID_SL_TP',
      actual: 'INVALID',
      limit: 'VALID',
    });
  }

  const parsedIntent = RiskOrderIntentSchema.safeParse(input.intent);
  const parsedAccount = RiskAccountSnapshotSchema.safeParse(input.account);
  const parsedMarket = RiskMarketSnapshotSchema.safeParse(input.market);

  const nowValid =
    typeof input.nowUtcMs === 'number' &&
    Number.isFinite(input.nowUtcMs) &&
    Number.isInteger(input.nowUtcMs) &&
    input.nowUtcMs >= 0;
  const safeNowUtcMs = nowValid ? input.nowUtcMs : 0;

  const intent = parsedIntent.success ? parsedIntent.data : input.intent;
  const account = parsedAccount.success ? parsedAccount.data : input.account;
  const market = parsedMarket.success ? parsedMarket.data : input.market;

  const priceScale = Number.isInteger(intent.priceScale) ? intent.priceScale : 2;
  const qtyScale = Number.isInteger(intent.qtyScale) ? intent.qtyScale : 4;
  const moneyScale = Number.isInteger(intent.moneyScale) ? intent.moneyScale : 2;
  const symbolUpper = typeof intent.symbol === 'string' ? intent.symbol.trim().toUpperCase() : '';
  const marketSymbolUpper =
    typeof market.symbol === 'string' ? market.symbol.trim().toUpperCase() : '';

  // 1. Emergency Stop (unbypassable)
  const eStopEngaged =
    !input.emergencyStop ||
    input.emergencyStop.engaged === true ||
    input.emergencyStop.status === 'ENGAGED';
  if (eStopEngaged) {
    addVeto(vetoes, 'E_STOP_ACTIVE');
  }
  checks.push({
    rule: 'E_STOP',
    passed: !eStopEngaged,
    vetoCode: eStopEngaged ? 'E_STOP_ACTIVE' : null,
    actual: eStopEngaged ? 'ENGAGED' : 'DISARMED',
    limit: 'DISARMED',
  });

  // 2. Execution target & LIVE_TRADING_ENABLED gate
  const liveLocked =
    (intent.executionTarget === 'live' &&
      (!config.liveTradingEnabled || !config.autoTradingGate)) ||
    (intent.executionTarget === 'testnet' && !config.testnetTradingEnabled) ||
    config.unknownOrderLockActive;
  if (liveLocked) {
    addVeto(vetoes, 'LIVE_LOCKED');
  }
  checks.push({
    rule: 'EXECUTION_GATE',
    passed: !liveLocked,
    vetoCode: liveLocked ? 'LIVE_LOCKED' : null,
    actual: liveLocked ? 'LOCKED' : intent.executionTarget.toUpperCase(),
    limit: intent.executionTarget === 'live' ? 'LIVE_ENABLED_AND_ARMED' : 'TESTNET_ENABLED',
  });

  // 3. Idempotency key duplication check
  const idempotencyKey = intent.idempotencyKey;
  const idempotencyKeyMalformed =
    idempotencyKey !== undefined && !ClientOrderIdSchema.safeParse(idempotencyKey).success;
  const duplicateIdempotency =
    idempotencyKey !== undefined &&
    (idempotencyKeyMalformed || Boolean(input.knownIdempotencyKeys?.has(idempotencyKey)));
  if (duplicateIdempotency) {
    addVeto(vetoes, 'DUPLICATE_IDEMPOTENCY_KEY');
  }
  checks.push({
    rule: 'IDEMPOTENCY_KEY',
    passed: !duplicateIdempotency,
    vetoCode: duplicateIdempotency ? 'DUPLICATE_IDEMPOTENCY_KEY' : null,
    actual: duplicateIdempotency ? 'DUPLICATE_OR_INVALID' : 'UNIQUE',
    limit: 'UNIQUE',
  });

  // 4. Stale market data & clock drift check
  const markPriceScaled = tryParseDecimalToScaledBigInt(market.markPrice, INTERNAL_RISK_SCALE);
  const feedAgeMs = nowValid ? safeNowUtcMs - market.lastFeedUpdateUtcMs : Number.POSITIVE_INFINITY;
  const staleMarketData =
    !parsedMarket.success ||
    !nowValid ||
    marketSymbolUpper !== symbolUpper ||
    market.feedState !== 'HEALTHY' ||
    feedAgeMs < 0 ||
    feedAgeMs > config.maxFeedStalenessMs ||
    !Number.isFinite(market.clockDriftMs) ||
    market.clockDriftMs > config.maxClockDriftMs ||
    markPriceScaled === null ||
    markPriceScaled <= 0n;
  if (staleMarketData) {
    addVeto(vetoes, 'STALE_MARKET_DATA');
  }
  checks.push({
    rule: 'MARKET_DATA_FRESHNESS',
    passed: !staleMarketData,
    vetoCode: staleMarketData ? 'STALE_MARKET_DATA' : null,
    actual: !parsedMarket.success
      ? 'INVALID'
      : `${market.feedState} (age=${Number.isFinite(feedAgeMs) ? feedAgeMs : 'INF'}ms, drift=${market.clockDriftMs}ms)`,
    limit: `HEALTHY (age<=${config.maxFeedStalenessMs}ms, drift<=${config.maxClockDriftMs}ms)`,
  });

  // 5. Tilt lockout check
  const cooldownActive =
    account.tiltCooldownUntilUtcMs !== null &&
    account.tiltCooldownUntilUtcMs !== undefined &&
    nowValid &&
    safeNowUtcMs < account.tiltCooldownUntilUtcMs;
  const tiltLocked =
    !parsedAccount.success ||
    account.tiltLocked === true ||
    cooldownActive ||
    account.consecutiveLosses >= config.tiltConsecutiveLosses;
  if (tiltLocked) {
    addVeto(vetoes, 'TILT_LOCKOUT');
  }
  checks.push({
    rule: 'TILT_LOCKOUT',
    passed: !tiltLocked,
    vetoCode: tiltLocked ? 'TILT_LOCKOUT' : null,
    actual: tiltLocked
      ? `LOCKED (losses=${account.consecutiveLosses})`
      : `UNLOCKED (losses=${account.consecutiveLosses})`,
    limit: `< ${config.tiltConsecutiveLosses} consecutive losses`,
  });

  // 6. Daily loss cap & max daily trades
  const dailyLossPpm = pctToPpm(account.dailyLossPct);
  const maxDailyLossPpm = pctToPpm(config.maxDailyLossPct);
  const dailyLossCapBreached =
    !parsedAccount.success ||
    !Number.isFinite(account.dailyLossPct) ||
    dailyLossPpm >= maxDailyLossPpm ||
    account.dailyTradeCount >= config.maxDailyTrades;
  if (dailyLossCapBreached) {
    addVeto(vetoes, 'DAILY_LOSS_CAP');
  }
  checks.push({
    rule: 'DAILY_LOSS_CAP',
    passed: !dailyLossCapBreached,
    vetoCode: dailyLossCapBreached ? 'DAILY_LOSS_CAP' : null,
    actual: `${account.dailyLossPct}% (${account.dailyTradeCount} trades)`,
    limit: `< ${config.maxDailyLossPct}% & < ${config.maxDailyTrades} trades`,
  });

  // 7. Equity, peak equity & max drawdown / weekly loss check
  const equityScaled = parsedAccount.success
    ? tryParseDecimalToScaledBigInt(account.equity, INTERNAL_RISK_SCALE)
    : null;
  const balanceScaled = parsedAccount.success
    ? tryParseDecimalToScaledBigInt(account.balance, INTERNAL_RISK_SCALE)
    : null;
  const freeMarginScaled = parsedAccount.success
    ? tryParseDecimalToScaledBigInt(account.freeMargin, INTERNAL_RISK_SCALE)
    : null;
  const peakEquityScaled = parsedAccount.success
    ? tryParseDecimalToScaledBigInt(account.peakEquity, INTERNAL_RISK_SCALE)
    : null;

  let drawdownPctPpm = 0n;
  if (
    equityScaled === null ||
    equityScaled <= 0n ||
    peakEquityScaled === null ||
    peakEquityScaled <= 0n
  ) {
    drawdownPctPpm = PCT_100_PPM;
  } else if (peakEquityScaled > equityScaled) {
    drawdownPctPpm = ceilPctPpm(peakEquityScaled - equityScaled, peakEquityScaled);
  }
  const weeklyLossPpm = pctToPpm(account.weeklyLossPct ?? 0);
  const drawdownBreached =
    !parsedAccount.success ||
    drawdownPctPpm >= pctToPpm(config.maxDrawdownPct) ||
    weeklyLossPpm >= pctToPpm(config.maxWeeklyLossPct);
  if (drawdownBreached) {
    addVeto(vetoes, 'MAX_DRAWDOWN');
  }
  checks.push({
    rule: 'MAX_DRAWDOWN',
    passed: !drawdownBreached,
    vetoCode: drawdownBreached ? 'MAX_DRAWDOWN' : null,
    actual: `${ppmToPctNumber(drawdownPctPpm).toFixed(2)}% (weekly=${account.weeklyLossPct ?? 0}%)`,
    limit: `< ${config.maxDrawdownPct}% drawdown & < ${config.maxWeeklyLossPct}% weekly`,
  });

  // 8. Max open positions check
  const maxPositionsBreached =
    !parsedAccount.success || account.openPositionsCount >= config.maxConcurrentOpenPositions;
  if (maxPositionsBreached) {
    addVeto(vetoes, 'MAX_OPEN_POSITIONS');
  }
  checks.push({
    rule: 'MAX_OPEN_POSITIONS',
    passed: !maxPositionsBreached,
    vetoCode: maxPositionsBreached ? 'MAX_OPEN_POSITIONS' : null,
    actual: String(account.openPositionsCount),
    limit: `< ${config.maxConcurrentOpenPositions}`,
  });

  // 9. Entry / SL / TP geometry, symbol whitelist, and account positivity
  const rawEntryScaled = tryParseDecimalToScaledBigInt(intent.entryPrice, INTERNAL_RISK_SCALE);
  const rawSlScaled = tryParseDecimalToScaledBigInt(intent.stopLoss, INTERNAL_RISK_SCALE);
  const rawTpScaled = tryParseDecimalToScaledBigInt(intent.takeProfit, INTERNAL_RISK_SCALE);

  const entryScaled = rawEntryScaled !== null ? quantizeScaled(rawEntryScaled, priceScale) : null;
  const slScaled = rawSlScaled !== null ? quantizeScaled(rawSlScaled, priceScale) : null;
  const tpScaled = rawTpScaled !== null ? quantizeScaled(rawTpScaled, priceScale) : null;

  const requestedQtyScaled =
    intent.requestedQty !== undefined
      ? tryParseDecimalToScaledBigInt(intent.requestedQty, INTERNAL_RISK_SCALE)
      : null;

  const symbolWhitelisted =
    !config.requireWhitelistedSymbol ||
    config.allowedSymbols.map((s) => s.trim().toUpperCase()).includes(symbolUpper);

  const accountPositive =
    equityScaled !== null &&
    equityScaled > 0n &&
    balanceScaled !== null &&
    balanceScaled > 0n &&
    freeMarginScaled !== null &&
    freeMarginScaled > 0n;

  const requestedQtyValid =
    intent.requestedQty === undefined || (requestedQtyScaled !== null && requestedQtyScaled > 0n);

  const geometryValid =
    parsedIntent.success &&
    accountPositive &&
    symbolWhitelisted &&
    requestedQtyValid &&
    entryScaled !== null &&
    slScaled !== null &&
    tpScaled !== null &&
    entryScaled > 0n &&
    slScaled > 0n &&
    tpScaled > 0n &&
    (intent.side === 'BUY'
      ? slScaled < entryScaled && tpScaled > entryScaled
      : slScaled > entryScaled && tpScaled < entryScaled);

  let effectiveEntryScaled = 0n;
  let worstCaseSlScaled = 0n;
  let stopDistWorst = 0n;
  if (geometryValid && entryScaled !== null && slScaled !== null) {
    effectiveEntryScaled = applyAdverseBufferToPrice({
      rawPriceScaled: entryScaled,
      direction: intent.side === 'BUY' ? 'WORSE_HIGH' : 'WORSE_LOW',
      spreadBps: config.spreadBps,
      slippageBps: config.slippageBps,
      priceScale,
    });
    worstCaseSlScaled = applyAdverseBufferToPrice({
      rawPriceScaled: slScaled,
      direction: intent.side === 'BUY' ? 'WORSE_LOW' : 'WORSE_HIGH',
      spreadBps: config.spreadBps,
      slippageBps: config.slippageBps,
      priceScale,
    });
    stopDistWorst =
      intent.side === 'BUY'
        ? effectiveEntryScaled - worstCaseSlScaled
        : worstCaseSlScaled - effectiveEntryScaled;
  }

  const slTpValid = geometryValid && stopDistWorst > 0n;
  if (!slTpValid) {
    addVeto(vetoes, 'INVALID_SL_TP');
  }
  checks.push({
    rule: 'SL_TP_GEOMETRY',
    passed: slTpValid,
    vetoCode: slTpValid ? null : 'INVALID_SL_TP',
    actual: slTpValid ? 'VALID' : 'INVALID',
    limit: 'VALID_NON_ZERO_SL_TP_AND_EQUITY',
  });

  // 10. Minimum R:R check (computed on raw entry/SL/TP geometry)
  let rrRatio = 0;
  let rrViolated = false;
  if (slTpValid && entryScaled !== null && slScaled !== null && tpScaled !== null) {
    const rawStopDist = absBigInt(entryScaled - slScaled);
    const rawTargetDist = absBigInt(tpScaled - entryScaled);
    const rrPpm = rawStopDist > 0n ? (rawTargetDist * PCT_PPM_UNIT) / rawStopDist : 0n;
    const minRrPpm = ratioToPpm(config.minRiskRewardRatio);
    rrRatio = Number((rawTargetDist * 10_000n) / rawStopDist) / 10_000;
    if (rrPpm < minRrPpm) {
      rrViolated = true;
      addVeto(vetoes, 'MIN_RR_VIOLATION');
    }
  }
  checks.push({
    rule: 'MIN_RR_RATIO',
    passed: !rrViolated && slTpValid,
    vetoCode: rrViolated ? 'MIN_RR_VIOLATION' : null,
    actual: rrRatio.toFixed(2),
    limit: `>= ${config.minRiskRewardRatio.toFixed(2)}`,
  });

  // 11. Exact BigInt sizing, worst-case loss (spread + fee + slippage), and risk caps
  let qtyScaled = 0n;
  let notionalScaled = 0n;
  let worstCaseLossScaled = 0n;
  let riskPctPpm = 0n;
  let projectedOpenRiskPctPpm = pctToPpm(account.openRiskPct ?? 0);
  let projectedSymbolExposurePctPpm = 0n;

  const maxRiskPerTradePpm = pctToPpm(config.maxRiskPerTradePct);
  const maxConcurrentOpenRiskPpm = pctToPpm(config.maxConcurrentOpenRiskPct);
  const maxSymbolExposurePpm = pctToPpm(config.maxSymbolExposurePct);

  const existingSymbolNotionalScaled =
    tryParseDecimalToScaledBigInt(
      account.symbolNotionalExposureBySymbol?.[symbolUpper] ?? '0',
      INTERNAL_RISK_SCALE,
    ) ?? 0n;

  if (
    slTpValid &&
    equityScaled !== null &&
    equityScaled > 0n &&
    freeMarginScaled !== null &&
    freeMarginScaled > 0n
  ) {
    const requestedRiskPpm =
      intent.requestedRiskPct !== undefined
        ? pctToPpm(intent.requestedRiskPct)
        : maxRiskPerTradePpm;
    const effectiveTargetRiskPpm = minBigInt(requestedRiskPpm, maxRiskPerTradePpm);
    const targetRiskAmountScaled = (equityScaled * effectiveTargetRiskPpm) / PCT_100_PPM;

    const entryFeePerUnit = computeFeeScaled({
      priceScaled: effectiveEntryScaled,
      qtyScaled: SCALE_FACTOR,
      commissionBps: config.commissionBps,
      moneyScale: INTERNAL_RISK_SCALE,
    });
    const slExitFeePerUnit = computeFeeScaled({
      priceScaled: worstCaseSlScaled,
      qtyScaled: SCALE_FACTOR,
      commissionBps: config.commissionBps,
      moneyScale: INTERNAL_RISK_SCALE,
    });
    const worstCaseLossPerUnit = stopDistWorst + entryFeePerUnit + slExitFeePerUnit;

    const computeMetricsForQty = (candidateQty: bigint) => {
      const candidateNotional = quantizeScaled(
        mulScaled(effectiveEntryScaled, candidateQty),
        moneyScale,
      );
      const entryFee = computeFeeScaled({
        priceScaled: effectiveEntryScaled,
        qtyScaled: candidateQty,
        commissionBps: config.commissionBps,
        moneyScale,
      });
      const slExitFee = computeFeeScaled({
        priceScaled: worstCaseSlScaled,
        qtyScaled: candidateQty,
        commissionBps: config.commissionBps,
        moneyScale,
      });
      const grossStopLoss = mulScaled(stopDistWorst, candidateQty);
      const totalWorstCaseLoss = quantizeCeilScaled(
        grossStopLoss + entryFee + slExitFee,
        moneyScale,
      );
      const candidateRiskPpm = ceilPctPpm(totalWorstCaseLoss, equityScaled);
      return {
        candidateNotional,
        entryFee,
        totalWorstCaseLoss,
        candidateRiskPpm,
      };
    };

    if (intent.requestedQty !== undefined && requestedQtyScaled !== null) {
      qtyScaled = floorToDecimals(requestedQtyScaled, qtyScale);
    } else if (worstCaseLossPerUnit > 0n) {
      const rawRiskQty = (targetRiskAmountScaled * SCALE_FACTOR) / worstCaseLossPerUnit;
      const costPerUnit = effectiveEntryScaled + entryFeePerUnit;
      const rawMarginQty = costPerUnit > 0n ? (freeMarginScaled * SCALE_FACTOR) / costPerUnit : 0n;
      qtyScaled = floorToDecimals(minBigInt(rawRiskQty, rawMarginQty), qtyScale);

      const qtyStep = 10n ** BigInt(Math.max(0, INTERNAL_RISK_SCALE - qtyScale));
      while (qtyScaled > 0n) {
        const m = computeMetricsForQty(qtyScaled);
        if (
          m.candidateRiskPpm <= effectiveTargetRiskPpm &&
          m.candidateRiskPpm <= maxRiskPerTradePpm &&
          m.candidateNotional + m.entryFee <= freeMarginScaled
        ) {
          break;
        }
        qtyScaled -= qtyStep;
      }
    }

    if (qtyScaled > 0n) {
      const metrics = computeMetricsForQty(qtyScaled);
      notionalScaled = metrics.candidateNotional;
      worstCaseLossScaled = metrics.totalWorstCaseLoss;
      riskPctPpm = metrics.candidateRiskPpm;
      projectedOpenRiskPctPpm = pctToPpm(account.openRiskPct) + riskPctPpm;
      projectedSymbolExposurePctPpm = ceilPctPpm(
        existingSymbolNotionalScaled + notionalScaled,
        equityScaled,
      );

      const requestedRiskExceedsCap =
        intent.requestedRiskPct !== undefined && requestedRiskPpm > maxRiskPerTradePpm;
      const marginExceeded = notionalScaled + metrics.entryFee > freeMarginScaled;
      const maxRiskViolated =
        requestedRiskExceedsCap ||
        marginExceeded ||
        riskPctPpm > maxRiskPerTradePpm ||
        projectedOpenRiskPctPpm > maxConcurrentOpenRiskPpm;

      if (maxRiskViolated) {
        addVeto(vetoes, 'MAX_RISK_PER_TRADE');
      }
      checks.push({
        rule: 'MAX_RISK_PER_TRADE',
        passed: !maxRiskViolated,
        vetoCode: maxRiskViolated ? 'MAX_RISK_PER_TRADE' : null,
        actual: `${ppmToPctNumber(riskPctPpm).toFixed(4)}% (open=${ppmToPctNumber(projectedOpenRiskPctPpm).toFixed(4)}%)`,
        limit: `<=${config.maxRiskPerTradePct}% trade / <=${config.maxConcurrentOpenRiskPct}% open`,
      });

      const symbolExposureViolated = projectedSymbolExposurePctPpm > maxSymbolExposurePpm;
      if (symbolExposureViolated) {
        addVeto(vetoes, 'MAX_SYMBOL_EXPOSURE');
      }
      checks.push({
        rule: 'MAX_SYMBOL_EXPOSURE',
        passed: !symbolExposureViolated,
        vetoCode: symbolExposureViolated ? 'MAX_SYMBOL_EXPOSURE' : null,
        actual: `${ppmToPctNumber(projectedSymbolExposurePctPpm).toFixed(2)}%`,
        limit: `<=${config.maxSymbolExposurePct}%`,
      });
    } else {
      addVeto(vetoes, 'MAX_RISK_PER_TRADE');
      checks.push({
        rule: 'MAX_RISK_PER_TRADE',
        passed: false,
        vetoCode: 'MAX_RISK_PER_TRADE',
        actual: '0.0000 qty (insufficient risk budget or margin for 1 step)',
        limit: `> 0 qty within <=${config.maxRiskPerTradePct}%`,
      });
      projectedSymbolExposurePctPpm = ceilPctPpm(existingSymbolNotionalScaled, equityScaled);
      const symbolExposureViolated = projectedSymbolExposurePctPpm > maxSymbolExposurePpm;
      if (symbolExposureViolated) {
        addVeto(vetoes, 'MAX_SYMBOL_EXPOSURE');
      }
      checks.push({
        rule: 'MAX_SYMBOL_EXPOSURE',
        passed: !symbolExposureViolated,
        vetoCode: symbolExposureViolated ? 'MAX_SYMBOL_EXPOSURE' : null,
        actual: `${ppmToPctNumber(projectedSymbolExposurePctPpm).toFixed(2)}%`,
        limit: `<=${config.maxSymbolExposurePct}%`,
      });
    }
  } else {
    if (equityScaled !== null && equityScaled > 0n) {
      projectedSymbolExposurePctPpm = ceilPctPpm(existingSymbolNotionalScaled, equityScaled);
    }
  }

  const verdict = vetoes.length === 0 && qtyScaled > 0n ? 'ALLOWED' : 'VETOED';
  const recommendedQty = formatScaledBigInt(qtyScaled, qtyScale);
  const notionalExposure = formatScaledBigInt(notionalScaled, moneyScale);
  const worstCaseLossAmount = formatScaledBigInt(worstCaseLossScaled, moneyScale);
  const riskPercent = ppmToPctNumber(riskPctPpm);
  const projectedOpenRiskPercent = ppmToPctNumber(projectedOpenRiskPctPpm);
  const projectedSymbolExposurePercent = ppmToPctNumber(projectedSymbolExposurePctPpm);

  const riskSnapshot: ApprovalRiskSnapshot = {
    equity: formatScaledBigInt(
      equityScaled !== null && equityScaled > 0n ? equityScaled : 0n,
      moneyScale,
    ),
    openRiskPercent: account.openRiskPct ?? 0,
    dailyLossPercent: account.dailyLossPct ?? 0,
    drawdownPercent: ppmToPctNumber(drawdownPctPpm),
    openPositionsCount: account.openPositionsCount ?? 0,
    symbolExposurePercent: projectedSymbolExposurePercent,
    worstCaseLossAmount,
    notionalExposure,
    rrRatio,
    feedState: parsedMarket.success ? market.feedState : 'STALE',
    evaluatedAtUtc: safeNowUtcMs,
  };

  return RiskEvaluationVerdictSchema.parse({
    verdict,
    vetoReasons: vetoes,
    recommendedQty,
    notionalExposure,
    worstCaseLossAmount,
    riskAmount: worstCaseLossAmount,
    riskPercent,
    projectedOpenRiskPercent,
    projectedSymbolExposurePercent,
    rrRatio,
    checks,
    evaluatedAtUtc: safeNowUtcMs,
    riskSnapshot,
  });
}
