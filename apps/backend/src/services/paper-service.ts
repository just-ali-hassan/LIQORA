import crypto from 'node:crypto';
import {
  PaperLedgerWsDeltaSchema,
  RiskLimitsSettingsSchema,
  RiskPreviewResponseSchema,
  SafetyStateResponseSchema,
  type BacktestCostModel,
  type Candle,
  type ClientOrderId,
  type Clock,
  type DataProvenance,
  type PaperAccount,
  type PaperAccountDetail,
  type PaperFill,
  type PaperOrder,
  type PaperOrderSide,
  type PaperOrderType,
  type PaperPosition,
  type PlacePaperOrderRequest,
  type RiskLimitsSettings,
  type RiskPreviewCheck,
  type RiskPreviewRequest,
  type RiskPreviewResponse,
} from '@liqora/contracts';
import {
  INTERNAL_PRICE_SCALE,
  applyExecutionCostToPrice,
  cancelPaperOrder,
  canonicalizeJson,
  closePaperPosition,
  computeCommissionFeeScaled,
  computeRiskBasedPositionSize,
  divScaled,
  formatScaledBigInt,
  mulScaled,
  parseDecimalToScaledBigInt,
  placePaperOrder,
  processCandleOnPaperLedger,
  quantizeScaled,
  serializePaperLedgerView,
  type InternalPaperFill,
  type InternalPaperOrder,
  type InternalPaperPosition,
  type PaperLedgerState,
} from '@liqora/analysis-engine';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import type { PersistedPaperPositionMeta, StorageRuntime } from '@liqora/storage';
import type { BackendConfig } from '../config.js';
import type { WsHub } from '../ws/hub.js';
import type { LiqoraEventBus } from './event-bus.js';

const DEFAULT_COST_MODEL: BacktestCostModel = {
  spreadBps: 2,
  commissionBps: 4,
  slippageBps: 1,
};

const SCALE_FACTOR = 10n ** BigInt(INTERNAL_PRICE_SCALE);

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export type PaperServiceErrorCode =
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'PAYLOAD_MISMATCH'
  | 'RISK_REJECTED'
  | 'MARKET_CLOSED'
  | 'EMERGENCY_STOP_ACTIVE'
  | 'TILT_LOCKED'
  | 'FEED_STALE'
  | 'CONFLICT';

export class PaperServiceError extends Error {
  readonly code: PaperServiceErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: PaperServiceErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'PaperServiceError';
    this.code = code;
    this.details = details;
  }
}

export interface PaperServiceDeps {
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
  readonly getWatchlistSymbols: () => readonly string[];
}

function computeCanonicalOrderPayloadHash(symbol: string, req: PlacePaperOrderRequest): string {
  const canonical = canonicalizeJson({
    symbol,
    side: req.side,
    orderType: req.orderType,
    qty: req.qty ?? null,
    riskPct: req.riskPct ?? null,
    entryPrice: req.entryPrice,
    slPrice: req.slPrice,
    tpPrice: req.tpPrice,
    invalidationPrice: req.invalidationPrice ?? null,
    signalId: req.signalId ?? null,
    strategyVersionId: req.strategyVersionId,
    sourceContext: req.sourceContext,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function toInternalOrder(ord: PaperOrder): InternalPaperOrder {
  return {
    id: ord.id,
    accountId: ord.accountId,
    clientOrderId: ord.clientOrderId,
    signalId: ord.signalId,
    strategyVersionId: ord.strategyVersionId,
    symbol: ord.symbol,
    side: ord.side,
    orderType: ord.orderType,
    qtyScaled: parseDecimalToScaledBigInt(ord.qty, INTERNAL_PRICE_SCALE),
    entryPriceScaled: parseDecimalToScaledBigInt(ord.entryPrice, INTERNAL_PRICE_SCALE),
    slPriceScaled: parseDecimalToScaledBigInt(ord.slPrice, INTERNAL_PRICE_SCALE),
    tpPriceScaled: parseDecimalToScaledBigInt(ord.tpPrice, INTERNAL_PRICE_SCALE),
    invalidationPriceScaled:
      ord.invalidationPrice !== null
        ? parseDecimalToScaledBigInt(ord.invalidationPrice, INTERNAL_PRICE_SCALE)
        : null,
    status: ord.status,
    sourceContext: ord.sourceContext,
    filledQtyScaled: parseDecimalToScaledBigInt(ord.filledQty, INTERNAL_PRICE_SCALE),
    avgFillPriceScaled:
      ord.avgFillPrice !== null
        ? parseDecimalToScaledBigInt(ord.avgFillPrice, INTERNAL_PRICE_SCALE)
        : null,
    rejectReason: ord.rejectReason,
    createdUtcMs: ord.createdUtcMs,
    updatedUtcMs: ord.updatedUtcMs,
  };
}

function toInternalPosition(pos: PersistedPaperPositionMeta): InternalPaperPosition {
  return {
    id: pos.id,
    accountId: pos.accountId,
    entryOrderId: pos.entryOrderId,
    symbol: pos.symbol,
    side: pos.side,
    qtyScaled: parseDecimalToScaledBigInt(pos.qty, INTERNAL_PRICE_SCALE),
    rawEntryPriceScaled: parseDecimalToScaledBigInt(pos.rawEntryPrice, INTERNAL_PRICE_SCALE),
    effectiveEntryPriceScaled: parseDecimalToScaledBigInt(pos.avgEntryPrice, INTERNAL_PRICE_SCALE),
    slPriceScaled: parseDecimalToScaledBigInt(pos.slPrice, INTERNAL_PRICE_SCALE),
    tpPriceScaled: parseDecimalToScaledBigInt(pos.tpPrice, INTERNAL_PRICE_SCALE),
    invalidationPriceScaled:
      pos.invalidationPrice !== null
        ? parseDecimalToScaledBigInt(pos.invalidationPrice, INTERNAL_PRICE_SCALE)
        : null,
    riskAmountScaled: parseDecimalToScaledBigInt(pos.riskAmount, INTERNAL_PRICE_SCALE),
    riskPct: pos.riskPct,
    marginUsedScaled: parseDecimalToScaledBigInt(pos.marginUsed, INTERNAL_PRICE_SCALE),
    entryFeeScaled: parseDecimalToScaledBigInt(pos.entryFee, INTERNAL_PRICE_SCALE),
    entrySlippageScaled: parseDecimalToScaledBigInt(pos.entrySlippage, INTERNAL_PRICE_SCALE),
    unrealizedPnlScaled: parseDecimalToScaledBigInt(pos.unrealizedPnl, INTERNAL_PRICE_SCALE),
    realizedPnlScaled: parseDecimalToScaledBigInt(pos.realizedPnl, INTERNAL_PRICE_SCALE),
    feesPaidScaled: parseDecimalToScaledBigInt(pos.feesPaid, INTERNAL_PRICE_SCALE),
    slippagePaidScaled: parseDecimalToScaledBigInt(pos.slippagePaid, INTERNAL_PRICE_SCALE),
    status: pos.status,
    closeReason: pos.closeReason,
    exitPriceScaled:
      pos.exitPrice !== null
        ? parseDecimalToScaledBigInt(pos.exitPrice, INTERNAL_PRICE_SCALE)
        : null,
    effectiveExitPriceScaled:
      pos.effectiveExitPrice !== null
        ? parseDecimalToScaledBigInt(pos.effectiveExitPrice, INTERNAL_PRICE_SCALE)
        : null,
    realizedRr: pos.realizedRr,
    openedUtcMs: pos.openedUtcMs,
    closedUtcMs: pos.closedUtcMs,
  };
}

function toInternalFill(fill: PaperFill): InternalPaperFill {
  return {
    id: fill.id,
    orderId: fill.orderId,
    positionId: fill.positionId,
    symbol: fill.symbol,
    side: fill.side,
    priceScaled: parseDecimalToScaledBigInt(fill.price, INTERNAL_PRICE_SCALE),
    qtyScaled: parseDecimalToScaledBigInt(fill.qty, INTERNAL_PRICE_SCALE),
    feeScaled: parseDecimalToScaledBigInt(fill.fee, INTERNAL_PRICE_SCALE),
    slippageScaled: parseDecimalToScaledBigInt(fill.slippage, INTERNAL_PRICE_SCALE),
    isExit: fill.isExit,
    filledUtcMs: fill.filledUtcMs,
  };
}

function toPersistedPositionMeta(
  pos: PaperPosition,
  internal: InternalPaperPosition | undefined,
  state: PaperLedgerState,
): PersistedPaperPositionMeta {
  const rawEntryPrice = internal
    ? formatScaledBigInt(internal.rawEntryPriceScaled, state.priceScale)
    : pos.avgEntryPrice;
  const entryFee = internal
    ? formatScaledBigInt(internal.entryFeeScaled, state.moneyScale)
    : pos.feesPaid;
  const entrySlippage = internal
    ? formatScaledBigInt(internal.entrySlippageScaled, state.moneyScale)
    : pos.slippagePaid;
  const effectiveExitPrice =
    internal && internal.effectiveExitPriceScaled !== null
      ? formatScaledBigInt(internal.effectiveExitPriceScaled, state.priceScale)
      : pos.exitPrice;

  return {
    ...pos,
    rawEntryPrice,
    entryFee,
    entrySlippage,
    effectiveExitPrice,
  };
}

/**
 * Isolated `PAPER_SIMULATED` execution, risk-evaluation, and closed-candle tick orchestrator.
 * Never imports `execution/live` or `LiveTradingRepo`.
 */
export class PaperService {
  readonly #deps: PaperServiceDeps;
  readonly #lastEvaluatedCloseBySymbol = new Map<string, number>();

  constructor(deps: PaperServiceDeps) {
    this.#deps = deps;
  }

  #assertKnownSymbol(rawSymbol: string): string {
    const symbol = rawSymbol.trim().toUpperCase();
    const known = new Set([
      ...this.#deps.getWatchlistSymbols().map((s) => s.toUpperCase()),
      ...this.#deps.storage.repos.instruments.list().map((i) => i.symbol.toUpperCase()),
    ]);
    if (!known.has(symbol)) {
      throw new PaperServiceError('NOT_FOUND', `Unknown symbol: ${symbol}`);
    }
    return symbol;
  }

  #resolveInstrumentScales(symbol: string): { priceScale: number; qtyScale: number } {
    const providerId = this.#deps.marketAdapter.resolveProviderId(symbol);
    const inst =
      providerId !== 'mock-seeded'
        ? this.#deps.storage.repos.instruments.get(providerId, symbol)
        : (this.#deps.storage.repos.instruments.list().find((i) => i.symbol === symbol) ?? null);

    return {
      priceScale: inst?.priceScale ?? 2,
      qtyScale: inst?.qtyScale ?? 4,
    };
  }

  #loadRiskLimits(): RiskLimitsSettings {
    const setting = this.#deps.storage.repos.settings.get('risk_limits');
    return RiskLimitsSettingsSchema.parse(setting.value);
  }

  #hydrateLedgerState(symbolForScales?: string): {
    readonly state: PaperLedgerState;
    readonly riskLimits: RiskLimitsSettings;
  } {
    const hydrated = this.#deps.storage.repos.paper.getHydratedDefaultLedger();
    const riskLimits = this.#loadRiskLimits();
    const scales = symbolForScales
      ? this.#resolveInstrumentScales(symbolForScales)
      : { priceScale: 2, qtyScale: 4 };

    const orders = hydrated.orders.map(toInternalOrder);
    const positions = hydrated.positions.map(toInternalPosition);
    const fills = hydrated.fills.map(toInternalFill);
    const nextSeq = orders.length + positions.length + fills.length + 1;

    const state: PaperLedgerState = {
      accountId: hydrated.account.id,
      name: hydrated.account.name,
      mode: 'PAPER_SIMULATED',
      baseCurrency: hydrated.account.baseCurrency,
      isReplay: false,
      priceScale: scales.priceScale,
      qtyScale: scales.qtyScale,
      moneyScale: 2,
      leverageScaled: SCALE_FACTOR,
      maxConcurrentPositions: riskLimits.maxConcurrentOpenPositions,
      maxRiskPerTradePct: riskLimits.maxRiskPerTradePct,
      maxDailyLossPct: riskLimits.maxDailyLossPct,
      tiltConsecutiveLosses: riskLimits.tiltConsecutiveLosses,
      respectTiltLock: true,
      costModel: DEFAULT_COST_MODEL,
      initialBalanceScaled: parseDecimalToScaledBigInt(
        hydrated.account.initialBalance,
        INTERNAL_PRICE_SCALE,
      ),
      currentBalanceScaled: parseDecimalToScaledBigInt(
        hydrated.account.currentBalance,
        INTERNAL_PRICE_SCALE,
      ),
      equityScaled: parseDecimalToScaledBigInt(hydrated.account.equity, INTERNAL_PRICE_SCALE),
      unrealizedPnlScaled: parseDecimalToScaledBigInt(
        hydrated.account.unrealizedPnl,
        INTERNAL_PRICE_SCALE,
      ),
      realizedPnlScaled: parseDecimalToScaledBigInt(
        hydrated.account.realizedPnl,
        INTERNAL_PRICE_SCALE,
      ),
      usedMarginScaled: parseDecimalToScaledBigInt(
        hydrated.account.usedMargin,
        INTERNAL_PRICE_SCALE,
      ),
      freeMarginScaled: parseDecimalToScaledBigInt(
        hydrated.account.freeMargin,
        INTERNAL_PRICE_SCALE,
      ),
      openRiskAmountScaled: parseDecimalToScaledBigInt(
        hydrated.account.openRiskAmount,
        INTERNAL_PRICE_SCALE,
      ),
      openRiskPct: hydrated.account.openRiskPct,
      consecutiveLosses: hydrated.account.consecutiveLosses,
      dailyRealizedPnlScaled: parseDecimalToScaledBigInt(
        hydrated.account.dailyRealizedPnl,
        INTERNAL_PRICE_SCALE,
      ),
      dailyLossPct: hydrated.account.dailyLossPct,
      dailyTradeCount: hydrated.account.dailyTradeCount,
      dailyWindowDateUtc: hydrated.account.dailyWindowDateUtc,
      tiltLocked: hydrated.account.tiltLocked,
      tiltLockReason: hydrated.account.tiltLockReason,
      orders,
      positions,
      fills,
      nextSeq,
      createdUtcMs: hydrated.account.createdUtcMs,
      updatedUtcMs: hydrated.account.updatedUtcMs,
    };

    return { state, riskLimits };
  }

  #evaluateRiskInternal(input: {
    readonly symbol: string;
    readonly side: PaperOrderSide;
    readonly orderType: PaperOrderType;
    readonly entryPrice: string;
    readonly slPrice: string;
    readonly tpPrice: string;
    readonly qty?: string;
    readonly riskPct?: number;
    readonly ledger: PaperLedgerState;
    readonly riskLimits: RiskLimitsSettings;
    readonly provenance: DataProvenance;
  }): RiskPreviewResponse {
    const paperRisk = this.#deps.storage.repos.riskState.get('PAPER');
    const { ledger, riskLimits, provenance } = input;

    const entryScaled = quantizeScaled(
      parseDecimalToScaledBigInt(input.entryPrice, INTERNAL_PRICE_SCALE),
      ledger.priceScale,
    );
    const slScaled = quantizeScaled(
      parseDecimalToScaledBigInt(input.slPrice, INTERNAL_PRICE_SCALE),
      ledger.priceScale,
    );
    const tpScaled = quantizeScaled(
      parseDecimalToScaledBigInt(input.tpPrice, INTERNAL_PRICE_SCALE),
      ledger.priceScale,
    );

    const geometryValid =
      entryScaled > 0n &&
      slScaled > 0n &&
      tpScaled > 0n &&
      (input.side === 'BUY'
        ? slScaled < entryScaled && tpScaled > entryScaled
        : slScaled > entryScaled && tpScaled < entryScaled);

    const stopDist = absBigInt(entryScaled - slScaled);
    const targetDist = absBigInt(tpScaled - entryScaled);
    const rrRatio =
      geometryValid && stopDist > 0n
        ? Math.round(Number((targetDist * 10_000n) / stopDist)) / 10_000
        : 0;

    let qtyScaled = 0n;
    if (input.qty !== undefined) {
      qtyScaled = parseDecimalToScaledBigInt(input.qty, INTERNAL_PRICE_SCALE);
    } else if (geometryValid) {
      const targetRiskPct = input.riskPct ?? riskLimits.maxRiskPerTradePct;
      const sized = computeRiskBasedPositionSize({
        equityScaled: ledger.equityScaled,
        freeMarginScaled: ledger.freeMarginScaled,
        leverageScaled: ledger.leverageScaled,
        riskPct: Math.min(targetRiskPct, riskLimits.maxRiskPerTradePct),
        entryPriceScaled: entryScaled,
        slPriceScaled: slScaled,
        side: input.side,
        costModel: ledger.costModel,
        priceScale: ledger.priceScale,
        qtyScale: ledger.qtyScale,
        moneyScale: ledger.moneyScale,
      });
      qtyScaled = sized.qtyScaled;
    }

    const effectiveEntry = applyExecutionCostToPrice({
      rawPriceScaled: entryScaled,
      side: input.side,
      costModel: ledger.costModel,
      priceScale: ledger.priceScale,
    });
    const effectiveStopDist = absBigInt(effectiveEntry - slScaled);
    const riskAmountScaled = quantizeScaled(
      mulScaled(effectiveStopDist, qtyScaled),
      ledger.moneyScale,
    );
    const equityBase = ledger.equityScaled > 0n ? ledger.equityScaled : ledger.initialBalanceScaled;
    const tradeRiskPct =
      equityBase > 0n && riskAmountScaled > 0n
        ? Number((riskAmountScaled * 10_000n) / equityBase) / 100
        : 0;
    const projectedOpenRiskPct = Math.round((ledger.openRiskPct + tradeRiskPct) * 100) / 100;

    const notional = mulScaled(effectiveEntry, qtyScaled);
    const requiredMargin = quantizeScaled(
      divScaled(notional, ledger.leverageScaled),
      ledger.moneyScale,
    );
    const estFee = computeCommissionFeeScaled({
      effectivePriceScaled: effectiveEntry,
      qtyScaled,
      commissionBps: ledger.costModel.commissionBps,
      moneyScale: ledger.moneyScale,
    });

    const openPositionsCount = ledger.positions.filter((p) => p.status === 'OPEN').length;
    const pendingOrdersCount = ledger.orders.filter((o) => o.status === 'PENDING').length;

    const checks: RiskPreviewCheck[] = [
      {
        rule: 'EMERGENCY_STOP',
        passed: !paperRisk.emergencyStopEngaged,
        actual: paperRisk.emergencyStopEngaged ? 'ENGAGED' : 'DISARMED',
        limit: 'DISARMED',
      },
      {
        rule: 'TILT_LOCK',
        passed: !ledger.tiltLocked && !paperRisk.tiltLocked,
        actual: ledger.tiltLocked || paperRisk.tiltLocked ? 'LOCKED' : 'UNLOCKED',
        limit: 'UNLOCKED',
      },
      {
        rule: 'FEED_HEALTHY',
        passed: provenance.feedState === 'HEALTHY',
        actual: provenance.feedState,
        limit: 'HEALTHY',
      },
      {
        rule: 'ORDER_GEOMETRY',
        passed: geometryValid && qtyScaled > 0n,
        actual: geometryValid && qtyScaled > 0n ? 'VALID' : 'INVALID',
        limit: 'VALID',
      },
      {
        rule: 'MAX_RISK_PER_TRADE',
        passed: tradeRiskPct > 0 && tradeRiskPct <= riskLimits.maxRiskPerTradePct + 1e-6,
        actual: `${tradeRiskPct.toFixed(2)}%`,
        limit: `${riskLimits.maxRiskPerTradePct}%`,
      },
      {
        rule: 'MAX_CONCURRENT_RISK',
        passed: projectedOpenRiskPct <= riskLimits.maxConcurrentOpenRiskPct + 1e-6,
        actual: `${projectedOpenRiskPct.toFixed(2)}%`,
        limit: `${riskLimits.maxConcurrentOpenRiskPct}%`,
      },
      {
        rule: 'MAX_CONCURRENT_POSITIONS',
        passed: openPositionsCount + pendingOrdersCount < riskLimits.maxConcurrentOpenPositions,
        actual: String(openPositionsCount + pendingOrdersCount),
        limit: String(riskLimits.maxConcurrentOpenPositions),
      },
      {
        rule: 'MIN_RR_RATIO',
        passed: rrRatio >= riskLimits.minRiskRewardRatio,
        actual: rrRatio.toFixed(2),
        limit: riskLimits.minRiskRewardRatio.toFixed(2),
      },
      {
        rule: 'MAX_DAILY_TRADES',
        passed: ledger.dailyTradeCount < riskLimits.maxDailyTrades,
        actual: String(ledger.dailyTradeCount),
        limit: String(riskLimits.maxDailyTrades),
      },
      {
        rule: 'MAX_DAILY_LOSS',
        passed: ledger.dailyLossPct < riskLimits.maxDailyLossPct,
        actual: `${ledger.dailyLossPct.toFixed(2)}%`,
        limit: `${riskLimits.maxDailyLossPct}%`,
      },
      {
        rule: 'MAX_WEEKLY_LOSS',
        passed: paperRisk.weeklyLossPct < riskLimits.maxWeeklyLossPct,
        actual: `${paperRisk.weeklyLossPct.toFixed(2)}%`,
        limit: `${riskLimits.maxWeeklyLossPct}%`,
      },
      {
        rule: 'FREE_MARGIN',
        passed:
          requiredMargin + estFee <= ledger.freeMarginScaled &&
          ledger.currentBalanceScaled >= estFee,
        actual: formatScaledBigInt(requiredMargin + estFee, ledger.moneyScale),
        limit: formatScaledBigInt(ledger.freeMarginScaled, ledger.moneyScale),
      },
    ];

    const allPassed = checks.every((c) => c.passed);

    return RiskPreviewResponseSchema.parse({
      scope: 'PAPER',
      mode: 'PAPER_SIMULATED',
      decision: allPassed ? 'APPROVED' : 'REJECTED',
      recommendedQty: formatScaledBigInt(qtyScaled, ledger.qtyScale),
      riskAmount: formatScaledBigInt(riskAmountScaled, ledger.moneyScale),
      riskPct: tradeRiskPct,
      projectedOpenRiskPct,
      rrRatio,
      checks,
    });
  }

  getAccountDetail(): PaperAccountDetail {
    return this.#deps.storage.repos.paper.getDefaultAccountDetail();
  }

  previewRisk(request: RiskPreviewRequest): RiskPreviewResponse {
    const symbol = this.#assertKnownSymbol(request.symbol);
    const { state, riskLimits } = this.#hydrateLedgerState(symbol);
    const provenance = this.#deps.marketAdapter.getProvenance(symbol);

    return this.#evaluateRiskInternal({
      symbol,
      side: request.side,
      orderType: request.orderType,
      entryPrice: request.entryPrice,
      slPrice: request.slPrice,
      tpPrice: request.tpPrice,
      ...(request.qty !== undefined ? { qty: request.qty } : {}),
      ...(request.riskPct !== undefined ? { riskPct: request.riskPct } : {}),
      ledger: state,
      riskLimits,
      provenance,
    });
  }

  placeOrder(
    clientOrderId: ClientOrderId,
    request: PlacePaperOrderRequest,
    audit: { readonly source: string; readonly correlationId?: string },
  ): {
    readonly mode: 'PAPER_SIMULATED';
    readonly idempotentReplay: boolean;
    readonly order: PaperOrder;
    readonly position: PaperPosition | null;
    readonly fill: PaperFill | null;
    readonly account: PaperAccount;
    readonly provenance: DataProvenance;
  } {
    const symbol = this.#assertKnownSymbol(request.symbol);
    const payloadHash = computeCanonicalOrderPayloadHash(symbol, request);

    // 1. Strict Idempotency-Key check (`API.md §3.3`)
    const existing = this.#deps.storage.repos.paper.findOrderByClientOrderId(clientOrderId);
    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        throw new PaperServiceError(
          'PAYLOAD_MISMATCH',
          'Idempotency-Key already used with a different canonical payloadHash.',
        );
      }
      return {
        mode: 'PAPER_SIMULATED',
        idempotentReplay: true,
        order: existing.order,
        position: existing.position,
        fill: existing.fill,
        account: this.#deps.storage.repos.paper.getDefaultAccount(),
        provenance: this.#deps.marketAdapter.getProvenance(symbol),
      };
    }

    // 2. Verify strategyVersionId exists
    const strategyVersion = this.#deps.storage.repos.strategies.getVersionById(
      request.strategyVersionId,
    );
    if (!strategyVersion) {
      throw new PaperServiceError(
        'NOT_FOUND',
        `Strategy version '${request.strategyVersionId}' not found.`,
      );
    }

    // 3. Hard Safety & Feed Gates
    const paperRisk = this.#deps.storage.repos.riskState.get('PAPER');
    if (paperRisk.emergencyStopEngaged) {
      throw new PaperServiceError(
        'EMERGENCY_STOP_ACTIVE',
        'Emergency Stop is engaged; all new paper entries are blocked.',
      );
    }

    const { state, riskLimits } = this.#hydrateLedgerState(symbol);
    if (state.tiltLocked || paperRisk.tiltLocked) {
      throw new PaperServiceError(
        'TILT_LOCKED',
        `Paper Tilt lock active (${state.tiltLockReason ?? paperRisk.tiltLockReason ?? 'TILT_LOCKED'}).`,
      );
    }

    const provenance = this.#deps.marketAdapter.getProvenance(symbol);
    if (provenance.feedState === 'STALE') {
      throw new PaperServiceError(
        'FEED_STALE',
        `Market feed for ${symbol} is STALE; paper entry blocked.`,
      );
    }
    if (provenance.feedState === 'MARKET_CLOSED') {
      throw new PaperServiceError(
        'MARKET_CLOSED',
        `Market for ${symbol} is currently closed (MARKET_CLOSED).`,
      );
    }

    // 4. Deterministic Risk Engine Evaluation
    const riskPreview = this.#evaluateRiskInternal({
      symbol,
      side: request.side,
      orderType: request.orderType,
      entryPrice: request.entryPrice,
      slPrice: request.slPrice,
      tpPrice: request.tpPrice,
      ...(request.qty !== undefined ? { qty: request.qty } : {}),
      ...(request.riskPct !== undefined ? { riskPct: request.riskPct } : {}),
      ledger: state,
      riskLimits,
      provenance,
    });

    if (riskPreview.decision === 'REJECTED') {
      const failedRules = riskPreview.checks.filter((c) => !c.passed).map((c) => c.rule);
      this.#deps.storage.repos.audit.append({
        eventType: 'RiskEvaluated',
        occurredUtcMs: this.#deps.clock.nowUtcMs(),
        source: audit.source,
        correlationId: audit.correlationId ?? clientOrderId,
        payload: {
          mode: 'PAPER_SIMULATED',
          scope: 'PAPER',
          clientOrderId,
          symbol,
          decision: 'REJECTED',
          failedRules,
        },
      });
      throw new PaperServiceError(
        'RISK_REJECTED',
        `Paper order rejected by Risk Engine (${failedRules.join(', ')}).`,
        {
          failedRules,
          checks: riskPreview.checks,
        },
      );
    }

    // 5. Execute via pure paper-engine
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const placed = placePaperOrder(
      state,
      {
        clientOrderId,
        signalId: request.signalId ?? null,
        strategyVersionId: request.strategyVersionId,
        symbol,
        side: request.side,
        orderType: request.orderType,
        qty: riskPreview.recommendedQty,
        entryPrice: request.entryPrice,
        slPrice: request.slPrice,
        tpPrice: request.tpPrice,
        invalidationPrice: request.invalidationPrice ?? null,
        sourceContext: request.sourceContext,
      },
      nowUtcMs,
    );

    if (!placed.accepted) {
      throw new PaperServiceError(
        'RISK_REJECTED',
        placed.order.rejectReason ?? 'Paper order rejected by simulation ledger.',
        { failedRules: ['PAPER_LEDGER_REJECTED'] },
      );
    }

    const internalPos = placed.position
      ? placed.state.positions.find((p) => p.id === placed.position!.id)
      : undefined;

    const committed = this.#deps.storage.repos.paper.commitOrderPlacement({
      account: serializePaperLedgerView(placed.state).account,
      order: placed.order,
      payloadHash,
      position: placed.position
        ? toPersistedPositionMeta(placed.position, internalPos, placed.state)
        : null,
      fill: placed.fill,
      riskSummary: {
        decision: 'APPROVED',
        riskAmount: riskPreview.riskAmount,
        riskPct: riskPreview.riskPct,
        projectedOpenRiskPct: riskPreview.projectedOpenRiskPct,
        rrRatio: riskPreview.rrRatio,
      },
      audit,
    });

    this.#emitAndBroadcastPaperUpdate(
      committed.account,
      committed.fill ? [committed.fill] : [],
      true,
      audit,
    );

    return {
      mode: 'PAPER_SIMULATED',
      idempotentReplay: false,
      order: committed.order,
      position: committed.position,
      fill: committed.fill,
      account: committed.account,
      provenance,
    };
  }

  cancelOrder(
    orderId: string,
    audit: { readonly source: string; readonly correlationId?: string },
  ): {
    readonly mode: 'PAPER_SIMULATED';
    readonly order: PaperOrder;
    readonly account: PaperAccount;
  } {
    const existing = this.#deps.storage.repos.paper.getOrderById(orderId);
    if (!existing) {
      throw new PaperServiceError('NOT_FOUND', `Paper order '${orderId}' not found.`);
    }
    if (existing.status !== 'PENDING') {
      throw new PaperServiceError(
        'CONFLICT',
        `Cannot cancel paper order '${orderId}' in status '${existing.status}'.`,
      );
    }

    const { state } = this.#hydrateLedgerState(existing.symbol);
    const res = cancelPaperOrder(state, orderId, this.#deps.clock.nowUtcMs());
    if (!res.cancelled || !res.order) {
      throw new PaperServiceError('CONFLICT', `Unable to cancel paper order '${orderId}'.`);
    }

    const committed = this.#deps.storage.repos.paper.commitOrderCancel({
      accountId: state.accountId,
      order: res.order,
      audit,
    });

    this.#emitAndBroadcastPaperUpdate(committed.account, [], false, audit);

    return {
      mode: 'PAPER_SIMULATED',
      order: committed.order,
      account: committed.account,
    };
  }

  closePosition(
    positionId: string,
    input: { readonly exitPrice?: string; readonly reason: 'MANUAL' | 'INVALIDATION' },
    audit: { readonly source: string; readonly correlationId?: string },
  ): {
    readonly mode: 'PAPER_SIMULATED';
    readonly position: PaperPosition;
    readonly fill: PaperFill;
    readonly account: PaperAccount;
  } {
    const existing = this.#deps.storage.repos.paper.getPositionById(positionId);
    if (!existing) {
      throw new PaperServiceError('NOT_FOUND', `Paper position '${positionId}' not found.`);
    }
    if (existing.status !== 'OPEN') {
      throw new PaperServiceError('CONFLICT', `Paper position '${positionId}' is already CLOSED.`);
    }

    const exitPrice =
      input.exitPrice ?? this.#deps.marketAdapter.getLatestQuote(existing.symbol).lastPrice;

    const { state } = this.#hydrateLedgerState(existing.symbol);
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const res = closePaperPosition(
      state,
      {
        positionId,
        exitPrice,
        reason: input.reason,
      },
      nowUtcMs,
    );

    if (!res.closed || !res.position || !res.fill) {
      throw new PaperServiceError('CONFLICT', `Unable to close paper position '${positionId}'.`);
    }

    const internalClosed = res.state.positions.find((p) => p.id === positionId);
    const closedMeta = toPersistedPositionMeta(res.position, internalClosed, res.state);
    const serialized = serializePaperLedgerView(res.state);
    const triggeredTilt = !state.tiltLocked && serialized.account.tiltLocked;

    const committed = this.#deps.storage.repos.paper.commitLedgerTick({
      account: serialized.account,
      updatedOrders: [],
      newPositions: [],
      updatedPositions: [closedMeta],
      newFills: [res.fill],
      triggeredTilt,
      audit,
    });

    this.#emitAndBroadcastPaperUpdate(committed.account, committed.newFills, true, audit);

    return {
      mode: 'PAPER_SIMULATED',
      position: committed.updatedPositions[0]!,
      fill: committed.newFills[0]!,
      account: committed.account,
    };
  }

  resetAccount(
    input: { readonly initialBalance: string; readonly reason: string },
    audit: { readonly source: string; readonly correlationId?: string },
  ): PaperAccountDetail {
    const detail = this.#deps.storage.repos.paper.resetDefaultAccount({
      initialBalance: input.initialBalance,
      reason: input.reason,
      audit,
    });

    this.#deps.eventBus.emit({
      type: 'PaperAccountReset',
      source: audit.source,
      correlationId: audit.correlationId ?? detail.id,
      payload: {
        mode: 'PAPER_SIMULATED',
        accountId: detail.id,
        initialBalance: detail.initialBalance,
        reason: input.reason,
      },
    });

    this.#emitAndBroadcastPaperUpdate(detail, [], true, audit);
    return detail;
  }

  overrideTilt(
    reason: string,
    audit: { readonly source: string; readonly correlationId?: string },
  ): PaperAccount {
    const account = this.#deps.storage.repos.paper.overridePaperTilt({
      reason,
      audit,
    });

    this.#deps.eventBus.emit({
      type: 'TiltOverrideUsed',
      source: audit.source,
      correlationId: audit.correlationId ?? account.id,
      payload: {
        mode: 'PAPER_SIMULATED',
        scope: 'PAPER',
        accountId: account.id,
        reason,
      },
    });

    this.#emitAndBroadcastPaperUpdate(account, [], true, audit);
    return account;
  }

  /**
   * Evaluates pending paper orders (`LIMIT`/`STOP`), open position `SL`/`TP`/`INVALIDATION`
   * triggers, and mark-to-market equity deterministically on incoming closed candles.
   */
  onClosedCandle(rawSymbol: string, candle: Candle): void {
    if (!candle.isClosed) {
      return;
    }

    const symbol = rawSymbol.trim().toUpperCase();
    const prevClose = this.#lastEvaluatedCloseBySymbol.get(symbol);
    if (prevClose !== undefined && candle.closeTimeUtcMs <= prevClose) {
      return;
    }
    this.#lastEvaluatedCloseBySymbol.set(symbol, candle.closeTimeUtcMs);

    if (!this.#deps.storage.repos.paper.hasActiveOrdersOrPositionsForSymbol(symbol)) {
      return;
    }

    const { state } = this.#hydrateLedgerState(symbol);
    const beforeOrdersById = new Map(state.orders.map((o) => [o.id, o]));
    const beforePositionsById = new Map(state.positions.map((p) => [p.id, p]));

    const result = processCandleOnPaperLedger(state, {
      symbol,
      candle,
    });

    const view = serializePaperLedgerView(result.state);
    const updatedOrders: PaperOrder[] = [];
    for (const ord of view.orders) {
      const prev = beforeOrdersById.get(ord.id);
      if (prev && prev.status !== ord.status) {
        updatedOrders.push(ord);
      }
    }

    const newPositions: PersistedPaperPositionMeta[] = [];
    const updatedPositions: PersistedPaperPositionMeta[] = [];

    for (const pos of view.positions) {
      const internal = result.state.positions.find((p) => p.id === pos.id);
      const meta = toPersistedPositionMeta(pos, internal, result.state);
      const prev = beforePositionsById.get(pos.id);
      if (!prev) {
        newPositions.push(meta);
      } else if (
        prev.status !== pos.status ||
        formatScaledBigInt(prev.unrealizedPnlScaled, result.state.moneyScale) !== pos.unrealizedPnl
      ) {
        updatedPositions.push(meta);
      }
    }

    const committed = this.#deps.storage.repos.paper.commitLedgerTick({
      account: view.account,
      updatedOrders,
      newPositions,
      updatedPositions,
      newFills: result.fills,
      triggeredTilt: result.triggeredTilt,
      audit: {
        source: 'paper:candle-tick',
        correlationId: `${symbol}:${candle.closeTimeUtcMs}`,
      },
    });

    const riskChanged =
      committed.newFills.length > 0 || result.closedPositions.length > 0 || result.triggeredTilt;

    this.#emitAndBroadcastPaperUpdate(committed.account, committed.newFills, riskChanged, {
      source: 'paper:candle-tick',
    });
  }

  #emitAndBroadcastPaperUpdate(
    account: PaperAccount,
    recentFills: readonly PaperFill[],
    broadcastRiskState: boolean,
    audit: { readonly source: string; readonly correlationId?: string },
  ): void {
    const openOrders = this.#deps.storage.repos.paper.listOrders({
      accountId: account.id,
      status: 'PENDING',
      activeEpochOnly: true,
      limit: 100,
    }).items;

    const openPositions = this.#deps.storage.repos.paper.listPositions({
      accountId: account.id,
      status: 'OPEN',
      activeEpochOnly: true,
    });

    const delta = PaperLedgerWsDeltaSchema.parse({
      mode: 'PAPER_SIMULATED',
      account,
      openOrders,
      openPositions,
      recentFills: [...recentFills],
      asOfUtcMs: this.#deps.clock.nowUtcMs(),
    });

    this.#deps.wsHub.broadcastDelta('paper_ledger', delta);

    if (broadcastRiskState) {
      const allRisk = this.#deps.storage.repos.riskState.getAll();
      const safetyState = SafetyStateResponseSchema.parse({
        mode: 'SIGNAL',
        liveTradingEnabled: this.#deps.config.liveTradingEnabled,
        autoTradingGate: false,
        paper: allRisk.paper,
        live: allRisk.live,
      });
      this.#deps.wsHub.broadcastDelta('risk_state', safetyState);

      if (account.tiltLocked) {
        this.#deps.eventBus.emit({
          type: 'TiltLockEngaged',
          source: audit.source,
          correlationId: audit.correlationId ?? account.id,
          payload: {
            mode: 'PAPER_SIMULATED',
            scope: 'PAPER',
            reason: account.tiltLockReason,
          },
        });
      }
    }
  }
}
