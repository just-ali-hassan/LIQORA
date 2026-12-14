import type {
  BacktestCostModel,
  Candle,
  ClientOrderId,
  DecimalString,
  PaperAccount,
  PaperCloseReason,
  PaperFill,
  PaperOrder,
  PaperOrderSide,
  PaperOrderType,
  PaperPosition,
  PaperSourceContext,
} from '@liqora/contracts';
import {
  INTERNAL_PRICE_SCALE,
  absBigInt,
  formatScaledBigInt,
  maxBigInt,
  minBigInt,
  parseDecimalToScaledBigInt,
} from './math.js';

const SCALE_FACTOR = 10n ** BigInt(INTERNAL_PRICE_SCALE);
const BPS_SCALE = 100n; // 1 bps = 100 in 1e-6 ratio (20_000 * 100 = 2_000_000)
const BPS_DENOM = 1_000_000n;
const HALF_SPREAD_DENOM = 2_000_000n;
const MS_PER_DAY = 86_400_000;

export interface PaperLedgerConfig {
  readonly accountId?: string;
  readonly name?: string;
  readonly baseCurrency?: string;
  readonly initialBalance: DecimalString;
  readonly createdUtcMs: number;
  readonly isReplay?: boolean;
  readonly priceScale?: number;
  readonly qtyScale?: number;
  readonly moneyScale?: number;
  readonly leverage?: number;
  readonly maxConcurrentPositions?: number;
  readonly maxRiskPerTradePct?: number;
  readonly maxDailyLossPct?: number;
  readonly tiltConsecutiveLosses?: number;
  readonly respectTiltLock?: boolean;
  readonly costModel?: Partial<BacktestCostModel>;
}

export interface PaperOrderPlacementInput {
  readonly clientOrderId?: ClientOrderId;
  readonly signalId?: string | null;
  readonly strategyVersionId: string;
  readonly symbol: string;
  readonly side: PaperOrderSide;
  readonly orderType: PaperOrderType;
  readonly qty?: DecimalString;
  readonly riskPct?: number;
  readonly entryPrice: DecimalString;
  readonly slPrice: DecimalString;
  readonly tpPrice: DecimalString;
  readonly invalidationPrice?: DecimalString | null;
  readonly sourceContext?: PaperSourceContext;
  readonly referencePrice?: DecimalString;
}

export interface InternalPaperOrder {
  readonly id: string;
  readonly accountId: string;
  readonly clientOrderId: ClientOrderId;
  readonly signalId: string | null;
  readonly strategyVersionId: string;
  readonly symbol: string;
  readonly side: PaperOrderSide;
  readonly orderType: PaperOrderType;
  readonly qtyScaled: bigint;
  readonly entryPriceScaled: bigint;
  readonly slPriceScaled: bigint;
  readonly tpPriceScaled: bigint;
  readonly invalidationPriceScaled: bigint | null;
  readonly status: PaperOrder['status'];
  readonly sourceContext: PaperSourceContext;
  readonly filledQtyScaled: bigint;
  readonly avgFillPriceScaled: bigint | null;
  readonly rejectReason: string | null;
  readonly createdUtcMs: number;
  readonly updatedUtcMs: number;
}

export interface InternalPaperPosition {
  readonly id: string;
  readonly accountId: string;
  readonly entryOrderId: string;
  readonly symbol: string;
  readonly side: PaperPosition['side'];
  readonly qtyScaled: bigint;
  readonly rawEntryPriceScaled: bigint;
  readonly effectiveEntryPriceScaled: bigint;
  readonly slPriceScaled: bigint;
  readonly tpPriceScaled: bigint;
  readonly invalidationPriceScaled: bigint | null;
  readonly riskAmountScaled: bigint;
  readonly riskPct: number;
  readonly marginUsedScaled: bigint;
  readonly entryFeeScaled: bigint;
  readonly entrySlippageScaled: bigint;
  readonly unrealizedPnlScaled: bigint;
  readonly realizedPnlScaled: bigint;
  readonly feesPaidScaled: bigint;
  readonly slippagePaidScaled: bigint;
  readonly status: PaperPosition['status'];
  readonly closeReason: PaperCloseReason | null;
  readonly exitPriceScaled: bigint | null;
  readonly effectiveExitPriceScaled: bigint | null;
  readonly realizedRr: number | null;
  readonly openedUtcMs: number;
  readonly closedUtcMs: number | null;
}

export interface InternalPaperFill {
  readonly id: string;
  readonly orderId: string;
  readonly positionId: string;
  readonly symbol: string;
  readonly side: PaperOrderSide;
  readonly priceScaled: bigint;
  readonly qtyScaled: bigint;
  readonly feeScaled: bigint;
  readonly slippageScaled: bigint;
  readonly isExit: boolean;
  readonly filledUtcMs: number;
}

export interface PaperLedgerState {
  readonly accountId: string;
  readonly name: string;
  readonly mode: 'PAPER_SIMULATED';
  readonly baseCurrency: string;
  readonly isReplay: boolean;
  readonly priceScale: number;
  readonly qtyScale: number;
  readonly moneyScale: number;
  readonly leverageScaled: bigint;
  readonly maxConcurrentPositions: number;
  readonly maxRiskPerTradePct: number;
  readonly maxDailyLossPct: number;
  readonly tiltConsecutiveLosses: number;
  readonly respectTiltLock: boolean;
  readonly costModel: BacktestCostModel;
  readonly initialBalanceScaled: bigint;
  readonly currentBalanceScaled: bigint;
  readonly equityScaled: bigint;
  readonly unrealizedPnlScaled: bigint;
  readonly realizedPnlScaled: bigint;
  readonly usedMarginScaled: bigint;
  readonly freeMarginScaled: bigint;
  readonly openRiskAmountScaled: bigint;
  readonly openRiskPct: number;
  readonly consecutiveLosses: number;
  readonly dailyRealizedPnlScaled: bigint;
  readonly dailyLossPct: number;
  readonly dailyTradeCount: number;
  readonly dailyWindowDateUtc: string;
  readonly tiltLocked: boolean;
  readonly tiltLockReason: string | null;
  readonly orders: readonly InternalPaperOrder[];
  readonly positions: readonly InternalPaperPosition[];
  readonly fills: readonly InternalPaperFill[];
  readonly nextSeq: number;
  readonly createdUtcMs: number;
  readonly updatedUtcMs: number;
}

export interface PaperOrderPlacementResult {
  readonly accepted: boolean;
  readonly idempotentReplay: boolean;
  readonly order: PaperOrder;
  readonly position: PaperPosition | null;
  readonly fill: PaperFill | null;
  readonly state: PaperLedgerState;
}

export interface PaperCandleProcessResult {
  readonly state: PaperLedgerState;
  readonly openedPositions: readonly PaperPosition[];
  readonly closedPositions: readonly PaperPosition[];
  readonly fills: readonly PaperFill[];
  readonly triggeredTilt: boolean;
}

/**
 * Deterministic Crockford Base32 ULID formatter using a monotonic sequence counter
 * (zero `Math.random()`, zero `Date.now()`).
 */
export function formatDeterministicUlid(prefixCode: string, seq: number): string {
  const safeCode = prefixCode
    .toUpperCase()
    .replace(/[^0-9A-HJKMNP-TV-Z]/g, '0')
    .slice(0, 6)
    .padEnd(6, '0');
  const numPart = Math.max(0, Math.trunc(seq)).toString().padStart(20, '0').slice(-20);
  return `${safeCode}${numPart}`;
}

/**
 * Pure civil-date UTC formatter (`YYYY-MM-DD`) avoiding `Date.now()` and zero-arg `new Date()`.
 */
export function utcMsToDateKey(utcMs: number): string {
  const z = Math.floor(utcMs / MS_PER_DAY) + 719468;
  const era = (z >= 0 ? z : z - 146096) / 146097;
  const eraInt = Math.trunc(era);
  const doe = z - eraInt * 146097;
  const yoe = Math.trunc(
    (doe - Math.trunc(doe / 1460) + Math.trunc(doe / 36524) - Math.trunc(doe / 146096)) / 365,
  );
  const y = yoe + eraInt * 400;
  const doy = doe - (365 * yoe + Math.trunc(yoe / 4) - Math.trunc(yoe / 100));
  const mp = Math.trunc((5 * doy + 2) / 153);
  const d = doy - Math.trunc((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const year = y + (m <= 2 ? 1 : 0);
  const yy = String(year).padStart(4, '0');
  const mm = String(m).padStart(2, '0');
  const dd = String(d).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function mulScaled(a: bigint, b: bigint): bigint {
  const prod = a * b;
  if (prod === 0n) {
    return 0n;
  }
  const negative = prod < 0n;
  const abs = negative ? -prod : prod;
  const rounded = (abs + SCALE_FACTOR / 2n) / SCALE_FACTOR;
  return negative ? -rounded : rounded;
}

export function divScaled(a: bigint, b: bigint): bigint {
  if (b === 0n || a === 0n) {
    return 0n;
  }
  const negative = a < 0n !== b < 0n;
  const absA = a < 0n ? -a : a;
  const absB = b < 0n ? -b : b;
  const quotient = (absA * SCALE_FACTOR + absB / 2n) / absB;
  return negative ? -quotient : quotient;
}

export function quantizeScaled(value: bigint, decimals: number): bigint {
  const clamped = Math.max(0, Math.min(INTERNAL_PRICE_SCALE, Math.trunc(decimals)));
  if (clamped === INTERNAL_PRICE_SCALE) {
    return value;
  }
  const step = 10n ** BigInt(INTERNAL_PRICE_SCALE - clamped);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const rem = abs % step;
  const rounded = rem >= step / 2n ? abs - rem + step : abs - rem;
  return negative ? -rounded : rounded;
}

function floorToDecimals(value: bigint, decimals: number): bigint {
  if (value <= 0n) {
    return 0n;
  }
  const clamped = Math.max(0, Math.min(INTERNAL_PRICE_SCALE, Math.trunc(decimals)));
  if (clamped === INTERNAL_PRICE_SCALE) {
    return value;
  }
  const step = 10n ** BigInt(INTERNAL_PRICE_SCALE - clamped);
  return (value / step) * step;
}

function bpsToScaledInt(bps: number): bigint {
  if (!Number.isFinite(bps) || bps <= 0) {
    return 0n;
  }
  return BigInt(Math.round(bps * Number(BPS_SCALE)));
}

function scaleFiniteRatio(value: number, decimals: number = 4): bigint {
  if (!Number.isFinite(value) || value <= 0) {
    return 0n;
  }
  const factor = 10 ** decimals;
  return BigInt(Math.round(value * factor));
}

function resolveCostModel(raw?: Partial<BacktestCostModel>): BacktestCostModel {
  return {
    spreadBps:
      raw?.spreadBps !== undefined && Number.isFinite(raw.spreadBps)
        ? Math.max(0, raw.spreadBps)
        : 2,
    commissionBps:
      raw?.commissionBps !== undefined && Number.isFinite(raw.commissionBps)
        ? Math.max(0, raw.commissionBps)
        : 4,
    slippageBps:
      raw?.slippageBps !== undefined && Number.isFinite(raw.slippageBps)
        ? Math.max(0, raw.slippageBps)
        : 1,
  };
}

/**
 * Applies deterministic adverse spread + slippage to an execution price.
 * BUY executes higher (worse), SELL executes lower (worse, floored at 1 tick).
 */
export function applyExecutionCostToPrice(input: {
  readonly rawPriceScaled: bigint;
  readonly side: PaperOrderSide;
  readonly costModel: BacktestCostModel;
  readonly priceScale: number;
}): bigint {
  if (input.rawPriceScaled <= 0n) {
    return 0n;
  }
  const spreadBps = bpsToScaledInt(input.costModel.spreadBps);
  const slippageBps = bpsToScaledInt(input.costModel.slippageBps);
  const deltaBps = spreadBps + 2n * slippageBps; // out of HALF_SPREAD_DENOM (2_000_000)

  if (deltaBps === 0n) {
    return input.rawPriceScaled;
  }

  const rawAdjusted =
    input.side === 'BUY'
      ? (input.rawPriceScaled * (HALF_SPREAD_DENOM + deltaBps) + HALF_SPREAD_DENOM / 2n) /
        HALF_SPREAD_DENOM
      : (input.rawPriceScaled * maxBigInt(1n, HALF_SPREAD_DENOM - deltaBps) +
          HALF_SPREAD_DENOM / 2n) /
        HALF_SPREAD_DENOM;

  const minTick = 10n ** BigInt(Math.max(0, INTERNAL_PRICE_SCALE - input.priceScale));
  return maxBigInt(minTick, quantizeScaled(rawAdjusted, input.priceScale));
}

export function computeCommissionFeeScaled(input: {
  readonly effectivePriceScaled: bigint;
  readonly qtyScaled: bigint;
  readonly commissionBps: number;
  readonly moneyScale: number;
}): bigint {
  const commScaled = bpsToScaledInt(input.commissionBps);
  if (commScaled === 0n || input.effectivePriceScaled <= 0n || input.qtyScaled <= 0n) {
    return 0n;
  }
  const notional = mulScaled(input.effectivePriceScaled, input.qtyScaled);
  const rawFee = (notional * commScaled + BPS_DENOM / 2n) / BPS_DENOM;
  return quantizeScaled(rawFee, input.moneyScale);
}

/**
 * Pure BigInt risk-based position sizer: computes maximum floored quantity
 * whose stop distance risk <= `riskPct%` of equity and whose margin + fee fits `freeMargin`.
 */
export function computeRiskBasedPositionSize(input: {
  readonly equityScaled: bigint;
  readonly freeMarginScaled: bigint;
  readonly leverageScaled: bigint;
  readonly riskPct: number;
  readonly entryPriceScaled: bigint;
  readonly slPriceScaled: bigint;
  readonly side: PaperOrderSide;
  readonly costModel: BacktestCostModel;
  readonly priceScale: number;
  readonly qtyScale: number;
  readonly moneyScale: number;
}): {
  readonly qtyScaled: bigint;
  readonly riskAmountScaled: bigint;
  readonly effectiveEntryPriceScaled: bigint;
  readonly marginRequiredScaled: bigint;
  readonly estimatedEntryFeeScaled: bigint;
} {
  const effectiveEntry = applyExecutionCostToPrice({
    rawPriceScaled: input.entryPriceScaled,
    side: input.side,
    costModel: input.costModel,
    priceScale: input.priceScale,
  });

  const stopDist = absBigInt(effectiveEntry - input.slPriceScaled);
  if (
    input.equityScaled <= 0n ||
    input.freeMarginScaled <= 0n ||
    stopDist <= 0n ||
    effectiveEntry <= 0n
  ) {
    return {
      qtyScaled: 0n,
      riskAmountScaled: 0n,
      effectiveEntryPriceScaled: effectiveEntry,
      marginRequiredScaled: 0n,
      estimatedEntryFeeScaled: 0n,
    };
  }

  const riskBps = BigInt(Math.round(Math.max(0, input.riskPct) * 10_000)); // 1.0% -> 10_000 / 1_000_000
  const maxRiskAmount = (input.equityScaled * riskBps) / 1_000_000n;
  const rawRiskQty = divScaled(maxRiskAmount, stopDist);

  // Also cap by available free margin (accounting for leverage and entry commission)
  const commScaled = bpsToScaledInt(input.costModel.commissionBps);
  const marginPerUnit = divScaled(effectiveEntry, input.leverageScaled);
  const feePerUnit = (effectiveEntry * commScaled) / BPS_DENOM;
  const totalUnitCost = marginPerUnit + feePerUnit;
  const maxMarginQty = totalUnitCost > 0n ? divScaled(input.freeMarginScaled, totalUnitCost) : 0n;

  const boundedQty = minBigInt(rawRiskQty, maxMarginQty);
  let qtyScaled = floorToDecimals(boundedQty, input.qtyScale);

  const qtyStep = 10n ** BigInt(Math.max(0, INTERNAL_PRICE_SCALE - input.qtyScale));
  while (qtyScaled > 0n) {
    const notional = mulScaled(effectiveEntry, qtyScaled);
    const marginReq = quantizeScaled(divScaled(notional, input.leverageScaled), input.moneyScale);
    const entryFee = computeCommissionFeeScaled({
      effectivePriceScaled: effectiveEntry,
      qtyScaled,
      commissionBps: input.costModel.commissionBps,
      moneyScale: input.moneyScale,
    });
    if (marginReq + entryFee <= input.freeMarginScaled) {
      return {
        qtyScaled,
        riskAmountScaled: quantizeScaled(mulScaled(stopDist, qtyScaled), input.moneyScale),
        effectiveEntryPriceScaled: effectiveEntry,
        marginRequiredScaled: marginReq,
        estimatedEntryFeeScaled: entryFee,
      };
    }
    qtyScaled -= qtyStep;
  }

  return {
    qtyScaled: 0n,
    riskAmountScaled: 0n,
    effectiveEntryPriceScaled: effectiveEntry,
    marginRequiredScaled: 0n,
    estimatedEntryFeeScaled: 0n,
  };
}

function serializeOrder(order: InternalPaperOrder, state: PaperLedgerState): PaperOrder {
  return {
    id: order.id,
    accountId: order.accountId,
    clientOrderId: order.clientOrderId,
    signalId: order.signalId,
    strategyVersionId: order.strategyVersionId,
    symbol: order.symbol,
    side: order.side,
    orderType: order.orderType,
    qty: formatScaledBigInt(order.qtyScaled, state.qtyScale),
    entryPrice: formatScaledBigInt(order.entryPriceScaled, state.priceScale),
    slPrice: formatScaledBigInt(order.slPriceScaled, state.priceScale),
    tpPrice: formatScaledBigInt(order.tpPriceScaled, state.priceScale),
    invalidationPrice:
      order.invalidationPriceScaled !== null
        ? formatScaledBigInt(order.invalidationPriceScaled, state.priceScale)
        : null,
    status: order.status,
    sourceContext: order.sourceContext,
    filledQty: formatScaledBigInt(order.filledQtyScaled, state.qtyScale),
    avgFillPrice:
      order.avgFillPriceScaled !== null
        ? formatScaledBigInt(order.avgFillPriceScaled, state.priceScale)
        : null,
    rejectReason: order.rejectReason,
    createdUtcMs: order.createdUtcMs,
    updatedUtcMs: order.updatedUtcMs,
  };
}

function serializePosition(pos: InternalPaperPosition, state: PaperLedgerState): PaperPosition {
  return {
    id: pos.id,
    accountId: pos.accountId,
    entryOrderId: pos.entryOrderId,
    symbol: pos.symbol,
    side: pos.side,
    qty: formatScaledBigInt(pos.qtyScaled, state.qtyScale),
    avgEntryPrice: formatScaledBigInt(pos.effectiveEntryPriceScaled, state.priceScale),
    slPrice: formatScaledBigInt(pos.slPriceScaled, state.priceScale),
    tpPrice: formatScaledBigInt(pos.tpPriceScaled, state.priceScale),
    invalidationPrice:
      pos.invalidationPriceScaled !== null
        ? formatScaledBigInt(pos.invalidationPriceScaled, state.priceScale)
        : null,
    riskAmount: formatScaledBigInt(pos.riskAmountScaled, state.moneyScale),
    riskPct: pos.riskPct,
    marginUsed: formatScaledBigInt(pos.marginUsedScaled, state.moneyScale),
    unrealizedPnl: formatScaledBigInt(pos.unrealizedPnlScaled, state.moneyScale),
    realizedPnl: formatScaledBigInt(pos.realizedPnlScaled, state.moneyScale),
    feesPaid: formatScaledBigInt(pos.feesPaidScaled, state.moneyScale),
    slippagePaid: formatScaledBigInt(pos.slippagePaidScaled, state.moneyScale),
    status: pos.status,
    closeReason: pos.closeReason,
    exitPrice:
      pos.effectiveExitPriceScaled !== null
        ? formatScaledBigInt(pos.effectiveExitPriceScaled, state.priceScale)
        : null,
    realizedRr: pos.realizedRr,
    openedUtcMs: pos.openedUtcMs,
    closedUtcMs: pos.closedUtcMs,
  };
}

function serializeFill(fill: InternalPaperFill, state: PaperLedgerState): PaperFill {
  return {
    id: fill.id,
    orderId: fill.orderId,
    positionId: fill.positionId,
    symbol: fill.symbol,
    side: fill.side,
    price: formatScaledBigInt(fill.priceScaled, state.priceScale),
    qty: formatScaledBigInt(fill.qtyScaled, state.qtyScale),
    fee: formatScaledBigInt(fill.feeScaled, state.moneyScale),
    slippage: formatScaledBigInt(fill.slippageScaled, state.moneyScale),
    isExit: fill.isExit,
    filledUtcMs: fill.filledUtcMs,
  };
}

export function serializePaperAccount(state: PaperLedgerState): PaperAccount {
  return {
    id: state.accountId,
    name: state.name,
    mode: state.mode,
    baseCurrency: state.baseCurrency,
    initialBalance: formatScaledBigInt(state.initialBalanceScaled, state.moneyScale),
    currentBalance: formatScaledBigInt(state.currentBalanceScaled, state.moneyScale),
    equity: formatScaledBigInt(state.equityScaled, state.moneyScale),
    unrealizedPnl: formatScaledBigInt(state.unrealizedPnlScaled, state.moneyScale),
    realizedPnl: formatScaledBigInt(state.realizedPnlScaled, state.moneyScale),
    usedMargin: formatScaledBigInt(state.usedMarginScaled, state.moneyScale),
    freeMargin: formatScaledBigInt(state.freeMarginScaled, state.moneyScale),
    openRiskAmount: formatScaledBigInt(state.openRiskAmountScaled, state.moneyScale),
    openRiskPct: state.openRiskPct,
    consecutiveLosses: state.consecutiveLosses,
    dailyRealizedPnl: formatScaledBigInt(state.dailyRealizedPnlScaled, state.moneyScale),
    dailyLossPct: state.dailyLossPct,
    dailyTradeCount: state.dailyTradeCount,
    dailyWindowDateUtc: state.dailyWindowDateUtc,
    tiltLocked: state.tiltLocked,
    tiltLockReason: state.tiltLockReason,
    isReplay: state.isReplay,
    createdUtcMs: state.createdUtcMs,
    updatedUtcMs: state.updatedUtcMs,
  };
}

export function serializePaperLedgerView(state: PaperLedgerState): {
  readonly account: PaperAccount;
  readonly orders: readonly PaperOrder[];
  readonly positions: readonly PaperPosition[];
  readonly fills: readonly PaperFill[];
} {
  return {
    account: serializePaperAccount(state),
    orders: state.orders.map((o) => serializeOrder(o, state)),
    positions: state.positions.map((p) => serializePosition(p, state)),
    fills: state.fills.map((f) => serializeFill(f, state)),
  };
}

function computePctOfBase(numeratorScaled: bigint, baseScaled: bigint): number {
  if (baseScaled <= 0n || numeratorScaled <= 0n) {
    return 0;
  }
  const bps = (numeratorScaled * 10_000n) / baseScaled;
  return Number(bps) / 100;
}

function recomputeAccountBalances(
  state: PaperLedgerState,
  markPriceBySymbol: ReadonlyMap<string, bigint>,
  nowUtcMs: number,
): PaperLedgerState {
  let usedMargin = 0n;
  let totalUnrealized = 0n;
  let openRisk = 0n;

  const updatedPositions = state.positions.map((pos) => {
    if (pos.status !== 'OPEN') {
      return pos;
    }
    usedMargin += pos.marginUsedScaled;
    openRisk += pos.riskAmountScaled;

    const mark = markPriceBySymbol.get(pos.symbol);
    if (mark === undefined) {
      totalUnrealized += pos.unrealizedPnlScaled;
      return pos;
    }
    const diff =
      pos.side === 'LONG'
        ? mark - pos.effectiveEntryPriceScaled
        : pos.effectiveEntryPriceScaled - mark;
    const unrealized = quantizeScaled(mulScaled(diff, pos.qtyScaled), state.moneyScale);
    totalUnrealized += unrealized;
    return {
      ...pos,
      unrealizedPnlScaled: unrealized,
    };
  });

  const equity = maxBigInt(0n, state.currentBalanceScaled + totalUnrealized);
  const freeMargin = maxBigInt(0n, equity - usedMargin);
  const openRiskPct = computePctOfBase(openRisk, equity > 0n ? equity : state.initialBalanceScaled);

  return {
    ...state,
    positions: updatedPositions,
    unrealizedPnlScaled: totalUnrealized,
    equityScaled: equity,
    usedMarginScaled: usedMargin,
    freeMarginScaled: freeMargin,
    openRiskAmountScaled: openRisk,
    openRiskPct,
    updatedUtcMs: nowUtcMs,
  };
}

function rolloverDailyWindowIfNeeded(state: PaperLedgerState, nowUtcMs: number): PaperLedgerState {
  const dateKey = utcMsToDateKey(nowUtcMs);
  if (dateKey === state.dailyWindowDateUtc) {
    return state;
  }
  return {
    ...state,
    dailyRealizedPnlScaled: 0n,
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: dateKey,
    // Daily rollover unlocks daily-loss tilt if consecutive losses haven't kept it locked
    ...(state.tiltLocked && state.tiltLockReason === 'DAILY_LOSS_LIMIT'
      ? { tiltLocked: false, tiltLockReason: null }
      : {}),
  };
}

/**
 * Creates a clean, isolated `PAPER_SIMULATED` ledger state.
 */
export function createPaperLedgerState(config: PaperLedgerConfig): PaperLedgerState {
  const moneyScale = Math.max(2, Math.min(8, Math.trunc(config.moneyScale ?? 2)));
  const priceScale = Math.max(0, Math.min(12, Math.trunc(config.priceScale ?? 2)));
  const qtyScale = Math.max(0, Math.min(12, Math.trunc(config.qtyScale ?? 4)));
  const initialBalanceScaled = maxBigInt(
    0n,
    quantizeScaled(
      parseDecimalToScaledBigInt(config.initialBalance, INTERNAL_PRICE_SCALE),
      moneyScale,
    ),
  );
  const leverageNum =
    config.leverage !== undefined && Number.isFinite(config.leverage)
      ? Math.max(1, config.leverage)
      : 1;
  const leverageScaled = scaleFiniteRatio(leverageNum, 4) * (SCALE_FACTOR / 10_000n);

  return {
    accountId: config.accountId ?? formatDeterministicUlid('01PA00', 1),
    name: config.name ?? (config.isReplay ? 'Replay Session' : 'Default Paper'),
    mode: 'PAPER_SIMULATED',
    baseCurrency: config.baseCurrency ?? 'USDT',
    isReplay: config.isReplay ?? false,
    priceScale,
    qtyScale,
    moneyScale,
    leverageScaled,
    maxConcurrentPositions: Math.max(1, Math.trunc(config.maxConcurrentPositions ?? 3)),
    maxRiskPerTradePct: config.maxRiskPerTradePct ?? 1.0,
    maxDailyLossPct: config.maxDailyLossPct ?? 3.0,
    tiltConsecutiveLosses: Math.max(1, Math.trunc(config.tiltConsecutiveLosses ?? 3)),
    respectTiltLock: config.respectTiltLock ?? true,
    costModel: resolveCostModel(config.costModel),
    initialBalanceScaled,
    currentBalanceScaled: initialBalanceScaled,
    equityScaled: initialBalanceScaled,
    unrealizedPnlScaled: 0n,
    realizedPnlScaled: 0n,
    usedMarginScaled: 0n,
    freeMarginScaled: initialBalanceScaled,
    openRiskAmountScaled: 0n,
    openRiskPct: 0,
    consecutiveLosses: 0,
    dailyRealizedPnlScaled: 0n,
    dailyLossPct: 0,
    dailyTradeCount: 0,
    dailyWindowDateUtc: utcMsToDateKey(config.createdUtcMs),
    tiltLocked: false,
    tiltLockReason: null,
    orders: [],
    positions: [],
    fills: [],
    nextSeq: 1,
    createdUtcMs: config.createdUtcMs,
    updatedUtcMs: config.createdUtcMs,
  };
}

function validateOrderGeometry(
  side: PaperOrderSide,
  entryScaled: bigint,
  slScaled: bigint,
  tpScaled: bigint,
): string | null {
  if (entryScaled <= 0n || slScaled <= 0n || tpScaled <= 0n) {
    return 'Entry, SL, and TP prices must be strictly positive.';
  }
  if (side === 'BUY') {
    if (slScaled >= entryScaled) {
      return 'BUY order requires SL strictly below entry price.';
    }
    if (tpScaled <= entryScaled) {
      return 'BUY order requires TP strictly above entry price.';
    }
  } else {
    if (slScaled <= entryScaled) {
      return 'SELL order requires SL strictly above entry price.';
    }
    if (tpScaled >= entryScaled) {
      return 'SELL order requires TP strictly below entry price.';
    }
  }
  return null;
}

function executeFillOnOrder(input: {
  readonly state: PaperLedgerState;
  readonly order: InternalPaperOrder;
  readonly rawFillPriceScaled: bigint;
  readonly fillUtcMs: number;
}): {
  readonly state: PaperLedgerState;
  readonly order: InternalPaperOrder;
  readonly position: InternalPaperPosition;
  readonly fill: InternalPaperFill;
} | null {
  const s = input.state;
  const openCount = s.positions.filter((p) => p.status === 'OPEN').length;
  if (openCount >= s.maxConcurrentPositions) {
    return null;
  }

  const effectiveEntry = applyExecutionCostToPrice({
    rawPriceScaled: input.rawFillPriceScaled,
    side: input.order.side,
    costModel: s.costModel,
    priceScale: s.priceScale,
  });

  // Ensure stop-loss stays strictly valid relative to effective entry
  const stopValid =
    input.order.side === 'BUY'
      ? input.order.slPriceScaled < effectiveEntry
      : input.order.slPriceScaled > effectiveEntry;
  if (!stopValid) {
    return null;
  }

  const notional = mulScaled(effectiveEntry, input.order.qtyScaled);
  const marginUsed = quantizeScaled(divScaled(notional, s.leverageScaled), s.moneyScale);
  const entryFee = computeCommissionFeeScaled({
    effectivePriceScaled: effectiveEntry,
    qtyScaled: input.order.qtyScaled,
    commissionBps: s.costModel.commissionBps,
    moneyScale: s.moneyScale,
  });

  if (marginUsed + entryFee > s.freeMarginScaled || s.currentBalanceScaled < entryFee) {
    return null;
  }

  const entrySlippage = quantizeScaled(
    mulScaled(absBigInt(effectiveEntry - input.rawFillPriceScaled), input.order.qtyScaled),
    s.moneyScale,
  );
  const stopDist = absBigInt(effectiveEntry - input.order.slPriceScaled);
  const riskAmount = quantizeScaled(mulScaled(stopDist, input.order.qtyScaled), s.moneyScale);
  const equityBase = s.equityScaled > 0n ? s.equityScaled : s.initialBalanceScaled;
  const riskPct = computePctOfBase(riskAmount, equityBase);

  const posSeq = s.nextSeq;
  const fillSeq = s.nextSeq + 1;
  const posId = formatDeterministicUlid('01PP00', posSeq);
  const fillId = formatDeterministicUlid('01PF00', fillSeq);

  const filledOrder: InternalPaperOrder = {
    ...input.order,
    status: 'FILLED',
    filledQtyScaled: input.order.qtyScaled,
    avgFillPriceScaled: effectiveEntry,
    updatedUtcMs: input.fillUtcMs,
  };

  const pos: InternalPaperPosition = {
    id: posId,
    accountId: s.accountId,
    entryOrderId: filledOrder.id,
    symbol: filledOrder.symbol,
    side: filledOrder.side === 'BUY' ? 'LONG' : 'SHORT',
    qtyScaled: filledOrder.qtyScaled,
    rawEntryPriceScaled: input.rawFillPriceScaled,
    effectiveEntryPriceScaled: effectiveEntry,
    slPriceScaled: filledOrder.slPriceScaled,
    tpPriceScaled: filledOrder.tpPriceScaled,
    invalidationPriceScaled: filledOrder.invalidationPriceScaled,
    riskAmountScaled: riskAmount,
    riskPct,
    marginUsedScaled: marginUsed,
    entryFeeScaled: entryFee,
    entrySlippageScaled: entrySlippage,
    unrealizedPnlScaled: 0n,
    realizedPnlScaled: 0n,
    feesPaidScaled: entryFee,
    slippagePaidScaled: entrySlippage,
    status: 'OPEN',
    closeReason: null,
    exitPriceScaled: null,
    effectiveExitPriceScaled: null,
    realizedRr: null,
    openedUtcMs: input.fillUtcMs,
    closedUtcMs: null,
  };

  const fill: InternalPaperFill = {
    id: fillId,
    orderId: filledOrder.id,
    positionId: pos.id,
    symbol: filledOrder.symbol,
    side: filledOrder.side,
    priceScaled: effectiveEntry,
    qtyScaled: filledOrder.qtyScaled,
    feeScaled: entryFee,
    slippageScaled: entrySlippage,
    isExit: false,
    filledUtcMs: input.fillUtcMs,
  };

  const nextBalance = s.currentBalanceScaled - entryFee;
  const nextOrders = s.orders.map((o) => (o.id === filledOrder.id ? filledOrder : o));
  const markMap = new Map<string, bigint>([[filledOrder.symbol, input.rawFillPriceScaled]]);

  const nextState = recomputeAccountBalances(
    {
      ...s,
      currentBalanceScaled: nextBalance,
      dailyTradeCount: s.dailyTradeCount + 1,
      orders: nextOrders,
      positions: [...s.positions, pos],
      fills: [...s.fills, fill],
      nextSeq: s.nextSeq + 2,
    },
    markMap,
    input.fillUtcMs,
  );

  return {
    state: nextState,
    order: filledOrder,
    position: pos,
    fill,
  };
}

/**
 * Places a simulated paper order (`MARKET`, `LIMIT`, or `STOP`) into the pure ledger.
 * `MARKET` orders fill immediately at `referencePrice ?? entryPrice`.
 * `LIMIT` / `STOP` orders enter `PENDING` state and fill strictly on subsequent candles.
 */
export function placePaperOrder(
  rawState: PaperLedgerState,
  input: PaperOrderPlacementInput,
  nowUtcMs: number,
): PaperOrderPlacementResult {
  const rolled = rolloverDailyWindowIfNeeded(rawState, nowUtcMs);

  // Idempotent replay check by clientOrderId
  if (input.clientOrderId !== undefined) {
    const existing = rolled.orders.find((o) => o.clientOrderId === input.clientOrderId);
    if (existing) {
      const existingPos = rolled.positions.find((p) => p.entryOrderId === existing.id) ?? null;
      const existingFill = rolled.fills.find((f) => f.orderId === existing.id && !f.isExit) ?? null;
      return {
        accepted: existing.status !== 'REJECTED',
        idempotentReplay: true,
        order: serializeOrder(existing, rolled),
        position: existingPos ? serializePosition(existingPos, rolled) : null,
        fill: existingFill ? serializeFill(existingFill, rolled) : null,
        state: rolled,
      };
    }
  }

  const ordSeq = rolled.nextSeq;
  const orderId = formatDeterministicUlid('01PO00', ordSeq);
  const clientOrderId: ClientOrderId =
    input.clientOrderId ?? (`lq-${formatDeterministicUlid('01CO00', ordSeq)}` as ClientOrderId);

  const entryPriceScaled = quantizeScaled(
    parseDecimalToScaledBigInt(input.entryPrice, INTERNAL_PRICE_SCALE),
    rolled.priceScale,
  );
  const slPriceScaled = quantizeScaled(
    parseDecimalToScaledBigInt(input.slPrice, INTERNAL_PRICE_SCALE),
    rolled.priceScale,
  );
  const tpPriceScaled = quantizeScaled(
    parseDecimalToScaledBigInt(input.tpPrice, INTERNAL_PRICE_SCALE),
    rolled.priceScale,
  );
  const invalidationPriceScaled =
    input.invalidationPrice !== undefined && input.invalidationPrice !== null
      ? quantizeScaled(
          parseDecimalToScaledBigInt(input.invalidationPrice, INTERNAL_PRICE_SCALE),
          rolled.priceScale,
        )
      : null;

  let qtyScaled =
    input.qty !== undefined
      ? floorToDecimals(
          parseDecimalToScaledBigInt(input.qty, INTERNAL_PRICE_SCALE),
          rolled.qtyScale,
        )
      : 0n;

  if (input.qty === undefined && input.riskPct !== undefined) {
    const sizing = computeRiskBasedPositionSize({
      equityScaled: rolled.equityScaled,
      freeMarginScaled: rolled.freeMarginScaled,
      leverageScaled: rolled.leverageScaled,
      riskPct: Math.min(input.riskPct, rolled.maxRiskPerTradePct),
      entryPriceScaled,
      slPriceScaled,
      side: input.side,
      costModel: rolled.costModel,
      priceScale: rolled.priceScale,
      qtyScale: rolled.qtyScale,
      moneyScale: rolled.moneyScale,
    });
    qtyScaled = sizing.qtyScaled;
  }

  const makeRejected = (reason: string): PaperOrderPlacementResult => {
    const rejectedOrder: InternalPaperOrder = {
      id: orderId,
      accountId: rolled.accountId,
      clientOrderId,
      signalId: input.signalId ?? null,
      strategyVersionId: input.strategyVersionId,
      symbol: input.symbol,
      side: input.side,
      orderType: input.orderType,
      qtyScaled,
      entryPriceScaled,
      slPriceScaled,
      tpPriceScaled,
      invalidationPriceScaled,
      status: 'REJECTED',
      sourceContext: input.sourceContext ?? (rolled.isReplay ? 'REPLAY' : 'PAPER'),
      filledQtyScaled: 0n,
      avgFillPriceScaled: null,
      rejectReason: reason,
      createdUtcMs: nowUtcMs,
      updatedUtcMs: nowUtcMs,
    };
    const nextState: PaperLedgerState = {
      ...rolled,
      orders: [...rolled.orders, rejectedOrder],
      nextSeq: rolled.nextSeq + 1,
      updatedUtcMs: nowUtcMs,
    };
    return {
      accepted: false,
      idempotentReplay: false,
      order: serializeOrder(rejectedOrder, nextState),
      position: null,
      fill: null,
      state: nextState,
    };
  };

  if (rolled.respectTiltLock && rolled.tiltLocked) {
    return makeRejected(`Paper Tilt lock active (${rolled.tiltLockReason ?? 'TILT_LOCKED'}).`);
  }

  const geomError = validateOrderGeometry(
    input.side,
    entryPriceScaled,
    slPriceScaled,
    tpPriceScaled,
  );
  if (geomError !== null) {
    return makeRejected(geomError);
  }

  if (qtyScaled <= 0n) {
    return makeRejected('Order quantity must be positive and fit available free margin.');
  }

  const openPositionsCount = rolled.positions.filter((p) => p.status === 'OPEN').length;
  const pendingOrdersCount = rolled.orders.filter((o) => o.status === 'PENDING').length;
  if (openPositionsCount + pendingOrdersCount >= rolled.maxConcurrentPositions) {
    return makeRejected(
      `Max concurrent positions/orders limit (${rolled.maxConcurrentPositions}) reached.`,
    );
  }

  const fillRefRaw =
    input.orderType === 'MARKET' && input.referencePrice !== undefined
      ? quantizeScaled(
          parseDecimalToScaledBigInt(input.referencePrice, INTERNAL_PRICE_SCALE),
          rolled.priceScale,
        )
      : entryPriceScaled;

  const effectiveCheckPrice = applyExecutionCostToPrice({
    rawPriceScaled: fillRefRaw,
    side: input.side,
    costModel: rolled.costModel,
    priceScale: rolled.priceScale,
  });
  const requiredNotional = mulScaled(effectiveCheckPrice, qtyScaled);
  const requiredMargin = quantizeScaled(
    divScaled(requiredNotional, rolled.leverageScaled),
    rolled.moneyScale,
  );
  const estFee = computeCommissionFeeScaled({
    effectivePriceScaled: effectiveCheckPrice,
    qtyScaled,
    commissionBps: rolled.costModel.commissionBps,
    moneyScale: rolled.moneyScale,
  });

  if (requiredMargin + estFee > rolled.freeMarginScaled || rolled.currentBalanceScaled < estFee) {
    return makeRejected('Insufficient free margin for simulated order notional and fees.');
  }

  const baseOrder: InternalPaperOrder = {
    id: orderId,
    accountId: rolled.accountId,
    clientOrderId,
    signalId: input.signalId ?? null,
    strategyVersionId: input.strategyVersionId,
    symbol: input.symbol,
    side: input.side,
    orderType: input.orderType,
    qtyScaled,
    entryPriceScaled,
    slPriceScaled,
    tpPriceScaled,
    invalidationPriceScaled,
    status: 'PENDING',
    sourceContext: input.sourceContext ?? (rolled.isReplay ? 'REPLAY' : 'PAPER'),
    filledQtyScaled: 0n,
    avgFillPriceScaled: null,
    rejectReason: null,
    createdUtcMs: nowUtcMs,
    updatedUtcMs: nowUtcMs,
  };

  const stateWithPending: PaperLedgerState = {
    ...rolled,
    orders: [...rolled.orders, baseOrder],
    nextSeq: rolled.nextSeq + 1,
    updatedUtcMs: nowUtcMs,
  };

  if (input.orderType === 'MARKET') {
    const executed = executeFillOnOrder({
      state: stateWithPending,
      order: baseOrder,
      rawFillPriceScaled: fillRefRaw,
      fillUtcMs: nowUtcMs,
    });
    if (!executed) {
      return makeRejected('Unable to fill market order within margin or stop bounds.');
    }
    return {
      accepted: true,
      idempotentReplay: false,
      order: serializeOrder(executed.order, executed.state),
      position: serializePosition(executed.position, executed.state),
      fill: serializeFill(executed.fill, executed.state),
      state: executed.state,
    };
  }

  return {
    accepted: true,
    idempotentReplay: false,
    order: serializeOrder(baseOrder, stateWithPending),
    position: null,
    fill: null,
    state: stateWithPending,
  };
}

/**
 * Cancels a `PENDING` paper order cleanly.
 */
export function cancelPaperOrder(
  state: PaperLedgerState,
  orderId: string,
  nowUtcMs: number,
): {
  readonly cancelled: boolean;
  readonly order: PaperOrder | null;
  readonly state: PaperLedgerState;
} {
  const target = state.orders.find((o) => o.id === orderId);
  if (!target || target.status !== 'PENDING') {
    return {
      cancelled: false,
      order: target ? serializeOrder(target, state) : null,
      state,
    };
  }

  const updatedOrder: InternalPaperOrder = {
    ...target,
    status: 'CANCELLED',
    updatedUtcMs: nowUtcMs,
  };
  const nextState: PaperLedgerState = {
    ...state,
    orders: state.orders.map((o) => (o.id === orderId ? updatedOrder : o)),
    updatedUtcMs: nowUtcMs,
  };
  return {
    cancelled: true,
    order: serializeOrder(updatedOrder, nextState),
    state: nextState,
  };
}

function settleClosedPosition(input: {
  readonly state: PaperLedgerState;
  readonly pos: InternalPaperPosition;
  readonly rawExitPriceScaled: bigint;
  readonly closeReason: PaperCloseReason;
  readonly closedUtcMs: number;
}): {
  readonly state: PaperLedgerState;
  readonly closedPosition: InternalPaperPosition;
  readonly fill: InternalPaperFill;
  readonly triggeredTilt: boolean;
} {
  const s = input.state;
  const exitSide: PaperOrderSide = input.pos.side === 'LONG' ? 'SELL' : 'BUY';
  let effectiveExit = applyExecutionCostToPrice({
    rawPriceScaled: input.rawExitPriceScaled,
    side: exitSide,
    costModel: s.costModel,
    priceScale: s.priceScale,
  });

  const rawDiff =
    input.pos.side === 'LONG'
      ? input.rawExitPriceScaled - input.pos.rawEntryPriceScaled
      : input.pos.rawEntryPriceScaled - input.rawExitPriceScaled;

  const grossPnl = quantizeScaled(mulScaled(rawDiff, input.pos.qtyScaled), s.moneyScale);
  let exitSlippage = quantizeScaled(
    mulScaled(absBigInt(effectiveExit - input.rawExitPriceScaled), input.pos.qtyScaled),
    s.moneyScale,
  );
  const exitFee = computeCommissionFeeScaled({
    effectivePriceScaled: effectiveExit,
    qtyScaled: input.pos.qtyScaled,
    commissionBps: s.costModel.commissionBps,
    moneyScale: s.moneyScale,
  });

  // Cash settlement delta on close (entryFee was already deducted from currentBalance on open)
  let cashDeltaClose = grossPnl - input.pos.entrySlippageScaled - exitSlippage - exitFee;
  let actualCloseReason = input.closeReason;

  // Enforce non-negative balance invariant while conserving exact PnL:
  // if gap/loss exceeds remaining balance, liquidate at exact 0-balance cap.
  if (s.currentBalanceScaled + cashDeltaClose < 0n) {
    cashDeltaClose = -s.currentBalanceScaled;
    actualCloseReason = 'LIQUIDATION';
    // Adjust effectiveExit consistently for audit clarity
    if (input.pos.qtyScaled > 0n) {
      const unitPnl = divScaled(cashDeltaClose + exitFee, input.pos.qtyScaled);
      const minTick = 10n ** BigInt(Math.max(0, INTERNAL_PRICE_SCALE - s.priceScale));
      effectiveExit =
        input.pos.side === 'LONG'
          ? maxBigInt(
              minTick,
              quantizeScaled(input.pos.effectiveEntryPriceScaled + unitPnl, s.priceScale),
            )
          : maxBigInt(
              minTick,
              quantizeScaled(input.pos.effectiveEntryPriceScaled - unitPnl, s.priceScale),
            );
      exitSlippage = quantizeScaled(
        mulScaled(absBigInt(effectiveExit - input.rawExitPriceScaled), input.pos.qtyScaled),
        s.moneyScale,
      );
    }
  }

  const totalFees = input.pos.entryFeeScaled + exitFee;
  const totalSlippage = input.pos.entrySlippageScaled + exitSlippage;
  const realizedPnl = cashDeltaClose - input.pos.entryFeeScaled; // === grossPnl - totalSlippage - totalFees
  const nextBalance = s.currentBalanceScaled + cashDeltaClose;

  const realizedRr =
    input.pos.riskAmountScaled > 0n
      ? Number((realizedPnl * 10_000n) / input.pos.riskAmountScaled) / 10_000
      : 0;

  const fillId = formatDeterministicUlid('01PF00', s.nextSeq);
  const exitFill: InternalPaperFill = {
    id: fillId,
    orderId: input.pos.entryOrderId,
    positionId: input.pos.id,
    symbol: input.pos.symbol,
    side: exitSide,
    priceScaled: effectiveExit,
    qtyScaled: input.pos.qtyScaled,
    feeScaled: exitFee,
    slippageScaled: exitSlippage,
    isExit: true,
    filledUtcMs: input.closedUtcMs,
  };

  const closedPos: InternalPaperPosition = {
    ...input.pos,
    unrealizedPnlScaled: 0n,
    realizedPnlScaled: realizedPnl,
    feesPaidScaled: totalFees,
    slippagePaidScaled: totalSlippage,
    status: 'CLOSED',
    closeReason: actualCloseReason,
    exitPriceScaled: input.rawExitPriceScaled,
    effectiveExitPriceScaled: effectiveExit,
    realizedRr,
    closedUtcMs: input.closedUtcMs,
  };

  const nextConsecutiveLosses =
    realizedPnl < 0n ? s.consecutiveLosses + 1 : realizedPnl > 0n ? 0 : s.consecutiveLosses;
  const nextDailyRealizedPnl = s.dailyRealizedPnlScaled + realizedPnl;
  const lossBase = s.initialBalanceScaled > 0n ? s.initialBalanceScaled : 1n;
  const dailyLossPct =
    nextDailyRealizedPnl < 0n ? computePctOfBase(-nextDailyRealizedPnl, lossBase) : 0;

  let tiltLocked = s.tiltLocked;
  let tiltLockReason = s.tiltLockReason;
  let triggeredTilt = false;

  if (!tiltLocked) {
    if (nextConsecutiveLosses >= s.tiltConsecutiveLosses) {
      tiltLocked = true;
      tiltLockReason = `${s.tiltConsecutiveLosses}_CONSECUTIVE_LOSSES`;
      triggeredTilt = true;
    } else if (dailyLossPct >= s.maxDailyLossPct) {
      tiltLocked = true;
      tiltLockReason = 'DAILY_LOSS_LIMIT';
      triggeredTilt = true;
    }
  }

  const markMap = new Map<string, bigint>([[input.pos.symbol, input.rawExitPriceScaled]]);
  const nextState = recomputeAccountBalances(
    {
      ...s,
      currentBalanceScaled: nextBalance,
      realizedPnlScaled: s.realizedPnlScaled + realizedPnl,
      consecutiveLosses: nextConsecutiveLosses,
      dailyRealizedPnlScaled: nextDailyRealizedPnl,
      dailyLossPct,
      tiltLocked,
      tiltLockReason,
      positions: s.positions.map((p) => (p.id === closedPos.id ? closedPos : p)),
      fills: [...s.fills, exitFill],
      nextSeq: s.nextSeq + 1,
    },
    markMap,
    input.closedUtcMs,
  );

  return {
    state: nextState,
    closedPosition: closedPos,
    fill: exitFill,
    triggeredTilt,
  };
}

/**
 * Manually closes an `OPEN` paper position at the specified price.
 */
export function closePaperPosition(
  rawState: PaperLedgerState,
  input: {
    readonly positionId: string;
    readonly exitPrice: DecimalString;
    readonly reason?: 'MANUAL' | 'INVALIDATION' | 'END_OF_DATA';
  },
  nowUtcMs: number,
): {
  readonly closed: boolean;
  readonly position: PaperPosition | null;
  readonly fill: PaperFill | null;
  readonly state: PaperLedgerState;
} {
  const rolled = rolloverDailyWindowIfNeeded(rawState, nowUtcMs);
  const pos = rolled.positions.find((p) => p.id === input.positionId && p.status === 'OPEN');
  if (!pos) {
    return {
      closed: false,
      position: null,
      fill: null,
      state: rolled,
    };
  }

  const exitPriceScaled = quantizeScaled(
    parseDecimalToScaledBigInt(input.exitPrice, INTERNAL_PRICE_SCALE),
    rolled.priceScale,
  );
  const settled = settleClosedPosition({
    state: rolled,
    pos,
    rawExitPriceScaled: exitPriceScaled,
    closeReason: input.reason ?? 'MANUAL',
    closedUtcMs: nowUtcMs,
  });

  return {
    closed: true,
    position: serializePosition(settled.closedPosition, settled.state),
    fill: serializeFill(settled.fill, settled.state),
    state: settled.state,
  };
}

function checkExitOnBar(input: {
  readonly pos: InternalPaperPosition;
  readonly barOpenScaled: bigint;
  readonly barHighScaled: bigint;
  readonly barLowScaled: bigint;
  readonly barCloseScaled: bigint;
  readonly barIsClosed: boolean;
  readonly subBars?: readonly Candle[];
  readonly priceScale: number;
}): { readonly reason: PaperCloseReason; readonly rawExitPriceScaled: bigint } | null {
  const isLong = input.pos.side === 'LONG';
  const hitSl = isLong
    ? input.barLowScaled <= input.pos.slPriceScaled
    : input.barHighScaled >= input.pos.slPriceScaled;
  const hitTp = isLong
    ? input.barHighScaled >= input.pos.tpPriceScaled
    : input.barLowScaled <= input.pos.tpPriceScaled;

  if (hitSl && hitTp) {
    // FEATURE_DEVELOPMENT.md §6.2: assume worst-case SL first unless sub-bars prove TP first
    if (input.subBars && input.subBars.length > 0) {
      for (const sub of input.subBars) {
        const subHigh = parseDecimalToScaledBigInt(sub.high, INTERNAL_PRICE_SCALE);
        const subLow = parseDecimalToScaledBigInt(sub.low, INTERNAL_PRICE_SCALE);
        const subOpen = parseDecimalToScaledBigInt(sub.open, INTERNAL_PRICE_SCALE);
        const subSl = isLong
          ? subLow <= input.pos.slPriceScaled
          : subHigh >= input.pos.slPriceScaled;
        const subTp = isLong
          ? subHigh >= input.pos.tpPriceScaled
          : subLow <= input.pos.tpPriceScaled;
        if (subSl && subTp) {
          const slFill = isLong
            ? minBigInt(subOpen, input.pos.slPriceScaled)
            : maxBigInt(subOpen, input.pos.slPriceScaled);
          return { reason: 'SL', rawExitPriceScaled: slFill };
        }
        if (subSl) {
          const slFill = isLong
            ? minBigInt(subOpen, input.pos.slPriceScaled)
            : maxBigInt(subOpen, input.pos.slPriceScaled);
          return { reason: 'SL', rawExitPriceScaled: slFill };
        }
        if (subTp) {
          const tpFill = isLong
            ? maxBigInt(subOpen, input.pos.tpPriceScaled)
            : minBigInt(subOpen, input.pos.tpPriceScaled);
          return { reason: 'TP', rawExitPriceScaled: tpFill };
        }
      }
    }
    const slFill = isLong
      ? minBigInt(input.barOpenScaled, input.pos.slPriceScaled)
      : maxBigInt(input.barOpenScaled, input.pos.slPriceScaled);
    return { reason: 'SL', rawExitPriceScaled: slFill };
  }

  if (hitSl) {
    const slFill = isLong
      ? minBigInt(input.barOpenScaled, input.pos.slPriceScaled)
      : maxBigInt(input.barOpenScaled, input.pos.slPriceScaled);
    return { reason: 'SL', rawExitPriceScaled: slFill };
  }

  if (hitTp) {
    const tpFill = isLong
      ? maxBigInt(input.barOpenScaled, input.pos.tpPriceScaled)
      : minBigInt(input.barOpenScaled, input.pos.tpPriceScaled);
    return { reason: 'TP', rawExitPriceScaled: tpFill };
  }

  if (input.barIsClosed && input.pos.invalidationPriceScaled !== null) {
    const invalidated = isLong
      ? input.barCloseScaled < input.pos.invalidationPriceScaled
      : input.barCloseScaled > input.pos.invalidationPriceScaled;
    if (invalidated) {
      return {
        reason: 'INVALIDATION',
        rawExitPriceScaled: quantizeScaled(input.barCloseScaled, input.priceScale),
      };
    }
  }

  return null;
}

/**
 * Evaluates pending paper orders (`LIMIT`/`STOP`), open position `SL`/`TP`/`INVALIDATION`
 * triggers, and mark-to-market equity against an incoming closed or live candle.
 * Enforces strict causality: pending orders only trigger when `candle.closeTimeUtcMs > order.createdUtcMs`.
 */
export function processCandleOnPaperLedger(
  rawState: PaperLedgerState,
  input: {
    readonly symbol: string;
    readonly candle: Candle;
    readonly subBars?: readonly Candle[];
  },
): PaperCandleProcessResult {
  const evalUtc = input.candle.closeTimeUtcMs;
  let state = rolloverDailyWindowIfNeeded(rawState, evalUtc);

  const openScaled = parseDecimalToScaledBigInt(input.candle.open, INTERNAL_PRICE_SCALE);
  const rawHigh = parseDecimalToScaledBigInt(input.candle.high, INTERNAL_PRICE_SCALE);
  const rawLow = parseDecimalToScaledBigInt(input.candle.low, INTERNAL_PRICE_SCALE);
  const highScaled = maxBigInt(rawHigh, rawLow);
  const lowScaled = minBigInt(rawHigh, rawLow);
  const closeScaled = parseDecimalToScaledBigInt(input.candle.close, INTERNAL_PRICE_SCALE);

  const openedPositions: PaperPosition[] = [];
  const closedPositions: PaperPosition[] = [];
  const fills: PaperFill[] = [];
  let triggeredTilt = false;

  // 1. Evaluate already-open positions on this symbol strictly opened before this candle close
  const existingOpen = state.positions.filter(
    (p) => p.status === 'OPEN' && p.symbol === input.symbol && p.openedUtcMs < evalUtc,
  );
  for (const pos of existingOpen) {
    const exit = checkExitOnBar({
      pos,
      barOpenScaled: openScaled,
      barHighScaled: highScaled,
      barLowScaled: lowScaled,
      barCloseScaled: closeScaled,
      barIsClosed: input.candle.isClosed,
      ...(input.subBars !== undefined ? { subBars: input.subBars } : {}),
      priceScale: state.priceScale,
    });
    if (exit) {
      const settled = settleClosedPosition({
        state,
        pos,
        rawExitPriceScaled: exit.rawExitPriceScaled,
        closeReason: exit.reason,
        closedUtcMs: evalUtc,
      });
      state = settled.state;
      closedPositions.push(serializePosition(settled.closedPosition, state));
      fills.push(serializeFill(settled.fill, state));
      if (settled.triggeredTilt) {
        triggeredTilt = true;
      }
    }
  }

  // 2. Evaluate pending LIMIT/STOP orders placed strictly prior to this candle (`order.createdUtcMs < evalUtc`)
  const pendingOrders = state.orders.filter(
    (o) => o.status === 'PENDING' && o.symbol === input.symbol && o.createdUtcMs < evalUtc,
  );

  for (const ord of pendingOrders) {
    if (state.respectTiltLock && state.tiltLocked) {
      continue;
    }

    // Pre-entry invalidation check on closed bars
    if (input.candle.isClosed && ord.invalidationPriceScaled !== null) {
      const preInvalidated =
        ord.side === 'BUY'
          ? closeScaled < ord.invalidationPriceScaled
          : closeScaled > ord.invalidationPriceScaled;
      if (preInvalidated) {
        state = {
          ...state,
          orders: state.orders.map((o) =>
            o.id === ord.id ? { ...o, status: 'CANCELLED', updatedUtcMs: evalUtc } : o,
          ),
        };
        continue;
      }
    }

    let triggerRawPrice: bigint | null = null;
    if (ord.orderType === 'LIMIT') {
      const touched =
        ord.side === 'BUY' ? lowScaled <= ord.entryPriceScaled : highScaled >= ord.entryPriceScaled;
      if (touched) {
        triggerRawPrice = ord.entryPriceScaled;
      }
    } else if (ord.orderType === 'STOP') {
      const triggered =
        ord.side === 'BUY' ? highScaled >= ord.entryPriceScaled : lowScaled <= ord.entryPriceScaled;
      if (triggered) {
        triggerRawPrice =
          ord.side === 'BUY'
            ? maxBigInt(openScaled, ord.entryPriceScaled)
            : minBigInt(openScaled, ord.entryPriceScaled);
      }
    }

    if (triggerRawPrice === null) {
      continue;
    }

    const executed = executeFillOnOrder({
      state,
      order: ord,
      rawFillPriceScaled: quantizeScaled(triggerRawPrice, state.priceScale),
      fillUtcMs: evalUtc,
    });
    if (!executed) {
      continue;
    }
    state = executed.state;
    fills.push(serializeFill(executed.fill, state));

    // Conservative worst-case check on entry bar: check if SL also breached on the entry bar
    const isLong = executed.position.side === 'LONG';
    const hitSlOnEntryBar = isLong
      ? lowScaled <= executed.position.slPriceScaled
      : highScaled >= executed.position.slPriceScaled;

    if (hitSlOnEntryBar) {
      const settled = settleClosedPosition({
        state,
        pos: executed.position,
        rawExitPriceScaled: executed.position.slPriceScaled,
        closeReason: 'SL',
        closedUtcMs: evalUtc,
      });
      state = settled.state;
      closedPositions.push(serializePosition(settled.closedPosition, state));
      fills.push(serializeFill(settled.fill, state));
      if (settled.triggeredTilt) {
        triggeredTilt = true;
      }
    } else {
      openedPositions.push(serializePosition(executed.position, state));
    }
  }

  // 3. Final mark-to-market equity update at candle close
  state = recomputeAccountBalances(state, new Map([[input.symbol, closeScaled]]), evalUtc);

  return {
    state,
    openedPositions,
    closedPositions,
    fills,
    triggeredTilt,
  };
}

export function overridePaperTilt(
  state: PaperLedgerState,
  reason: string,
  nowUtcMs: number,
): PaperLedgerState {
  if (reason.trim().length < 10) {
    throw new Error('Tilt override requires reason of at least 10 characters.');
  }
  return {
    ...state,
    tiltLocked: false,
    tiltLockReason: null,
    consecutiveLosses: 0,
    updatedUtcMs: nowUtcMs,
  };
}

export function resetPaperLedger(
  state: PaperLedgerState,
  initialBalance: DecimalString,
  nowUtcMs: number,
): PaperLedgerState {
  return createPaperLedgerState({
    accountId: state.accountId,
    name: state.name,
    baseCurrency: state.baseCurrency,
    initialBalance,
    createdUtcMs: nowUtcMs,
    isReplay: state.isReplay,
    priceScale: state.priceScale,
    qtyScale: state.qtyScale,
    moneyScale: state.moneyScale,
    leverage: Number(state.leverageScaled / SCALE_FACTOR),
    maxConcurrentPositions: state.maxConcurrentPositions,
    maxRiskPerTradePct: state.maxRiskPerTradePct,
    maxDailyLossPct: state.maxDailyLossPct,
    tiltConsecutiveLosses: state.tiltConsecutiveLosses,
    respectTiltLock: state.respectTiltLock,
    costModel: state.costModel,
  });
}
