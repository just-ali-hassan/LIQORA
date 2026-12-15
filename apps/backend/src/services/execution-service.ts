import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import {
  DEFAULT_SETTINGS,
  ExecutionBrokerStatusSchema,
  type ApprovalTicket,
  type ClientOrderId,
  type Clock,
  type CreateApprovalRequest,
  type EmergencyStopState,
  type ErrorCode,
  type ExecutionAccount,
  type ExecutionBrokerStatus,
  type ExecutionFill,
  type ExecutionOrder,
  type ExecutionOrderSide,
  type ExecutionOrderType,
  type ExecutionPosition,
  type ExecutionTarget,
  type RiskEngineConfig,
  type RiskEvaluationVerdict,
  type RiskMarketSnapshot,
  type RiskVetoCode,
} from '@liqora/contracts';
import {
  BinanceSpotTestnetBroker,
  BrokerAdapterError,
  LiveExecutionAdapter,
  type BrokerCredentialsProvider,
  type BrokerFetchFn,
  type SubmitBrokerOrderResult,
} from '@liqora/execution/live';
import type { HybridMarketDataRouter } from '@liqora/market-data';
import {
  createApprovalTicket,
  createInitialEmergencyStopState,
  evaluateRisk,
  mintApprovalToken,
  transitionApprovalTicket,
} from '@liqora/risk-engine';
import { LiveTradingRepoError, type LiveAuditMeta, type StorageRuntime } from '@liqora/storage';
import { resolveBackendTestnetBrokerCredentials, type BackendConfig } from '../config.js';
import type { WsHub } from '../ws/hub.js';
import type { LiqoraEventBus } from './event-bus.js';
import type { CandleRingBuffer } from './ring-buffer.js';

export class ExecutionServiceError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ExecutionServiceError';
    this.code = code;
    this.details = details;
  }
}

export interface ExecutionServiceOptions {
  readonly testnetBaseUrl?: string;
  readonly fetchFn?: BrokerFetchFn;
  readonly credentialsProvider?: BrokerCredentialsProvider;
  readonly orderTimeoutMs?: number;
}

export interface ExecutionServiceDeps {
  readonly config: BackendConfig;
  readonly clock: Clock;
  readonly storage: StorageRuntime;
  readonly marketAdapter: HybridMarketDataRouter;
  readonly ringBuffer: CandleRingBuffer;
  readonly eventBus: LiqoraEventBus;
  readonly wsHub: WsHub;
  readonly options?: ExecutionServiceOptions;
}

function mapVetoCodeToErrorCode(vetoCode: RiskVetoCode | undefined, feedState?: string): ErrorCode {
  switch (vetoCode) {
    case 'E_STOP_ACTIVE':
      return 'EMERGENCY_STOP_ACTIVE';
    case 'LIVE_LOCKED':
      return 'LIVE_LOCKED';
    case 'TILT_LOCKOUT':
      return 'TILT_LOCKED';
    case 'STALE_MARKET_DATA':
      return feedState === 'MARKET_CLOSED' ? 'MARKET_CLOSED' : 'FEED_STALE';
    case 'DUPLICATE_IDEMPOTENCY_KEY':
      return 'PAYLOAD_MISMATCH';
    default:
      return 'RISK_REJECTED';
  }
}

export class ExecutionService {
  readonly #deps: ExecutionServiceDeps;
  readonly #tokenSecret: Buffer;
  readonly #adapter: LiveExecutionAdapter;
  readonly #testnetBroker: BinanceSpotTestnetBroker;

  constructor(deps: ExecutionServiceDeps) {
    this.#deps = deps;
    // Ephemeral per-boot 256-bit HMAC secret kept strictly in backend RAM (`ARCHITECTURE.md §10`)
    this.#tokenSecret = randomBytes(32);

    const credentialsProvider =
      deps.options?.credentialsProvider ?? (() => resolveBackendTestnetBrokerCredentials());

    this.#testnetBroker = new BinanceSpotTestnetBroker({
      enabled: deps.config.binanceTestnetEnabled,
      ...(deps.options?.testnetBaseUrl !== undefined
        ? { baseUrl: deps.options.testnetBaseUrl }
        : {}),
      clock: deps.clock,
      ...(deps.options?.fetchFn !== undefined ? { fetchFn: deps.options.fetchFn } : {}),
      credentialsProvider,
      ...(deps.options?.orderTimeoutMs !== undefined
        ? { orderTimeoutMs: deps.options.orderTimeoutMs }
        : {}),
    });

    this.#adapter = new LiveExecutionAdapter({
      liveTradingEnabled: deps.config.liveTradingEnabled,
      autoTradingGate: false,
      testnetEnabled: deps.config.binanceTestnetEnabled,
      clock: deps.clock,
      testnetBroker: this.#testnetBroker,
    });
  }

  assertTargetUnlocked(target: ExecutionTarget): void {
    if (target === 'live') {
      if (!this.#deps.config.liveTradingEnabled) {
        throw new ExecutionServiceError(
          'LIVE_LOCKED',
          'Live execution is hard-locked (LIVE_TRADING_ENABLED=false).',
          { executionTarget: 'live', liveTradingEnabled: false },
        );
      }
      throw new ExecutionServiceError(
        'LIVE_LOCKED',
        'Live execution requires Auto-Trading gate armed and soak gate completion.',
        { executionTarget: 'live' },
      );
    }

    if (!this.#deps.config.binanceTestnetEnabled && !this.#deps.config.liveTradingEnabled) {
      throw new ExecutionServiceError(
        'LIVE_LOCKED',
        'Testnet execution is disabled (BINANCE_TESTNET_ENABLED=false).',
        { executionTarget: 'testnet', binanceTestnetEnabled: false },
      );
    }
  }

  isApprovalRoutesUnlocked(): boolean {
    return this.#deps.config.liveTradingEnabled || this.#deps.config.binanceTestnetEnabled;
  }

  getBrokerStatus(): ExecutionBrokerStatus {
    const riskState = this.#deps.storage.repos.riskState.get('LIVE');
    const testnetHealth = this.#adapter.getTestnetStatus();
    const liveStatus = this.#adapter.getStatus();
    const unknownTestnet = this.#deps.storage.repos.live.hasUnknownOrders('testnet');
    const unknownLive = this.#deps.storage.repos.live.hasUnknownOrders('live');

    return ExecutionBrokerStatusSchema.parse({
      liveTradingEnabled: this.#deps.config.liveTradingEnabled,
      binanceTestnetEnabled: this.#deps.config.binanceTestnetEnabled,
      autoTradingGate: false,
      mode: 'SIGNAL',
      emergencyStopEngaged: riskState.emergencyStopEngaged,
      unknownOrderLockActive: unknownTestnet || unknownLive,
      pendingApprovalsCount: this.#deps.storage.repos.live.countPendingApprovals(),
      testnet: {
        adapterId: testnetHealth.adapterId,
        executionTarget: 'testnet',
        enabled: testnetHealth.enabled,
        configured: testnetHealth.configured,
        baseUrl: testnetHealth.baseUrl,
        clockDriftMs: testnetHealth.clockDriftMs,
        unknownOrderLockActive: unknownTestnet,
        reason: testnetHealth.reason,
      },
      live: {
        adapterId: liveStatus.adapterId,
        executionTarget: 'live',
        enabled: liveStatus.enabled,
        configured: false,
        baseUrl: null,
        clockDriftMs: null,
        unknownOrderLockActive: unknownLive,
        reason: liveStatus.reason,
      },
    });
  }

  getAccount(target: ExecutionTarget): ExecutionAccount {
    this.assertTargetUnlocked(target);
    const provider = target === 'testnet' ? 'binance-spot-testnet' : 'binance-spot-live';
    return this.#deps.storage.repos.live.ensureAccount(target, provider);
  }

  async syncAccount(target: ExecutionTarget): Promise<ExecutionAccount> {
    this.assertTargetUnlocked(target);
    const balances = await this.#adapter.syncTestnetAccountBalances();
    return this.#deps.storage.repos.live.syncAccountBalances(
      target,
      'binance-spot-testnet',
      balances,
    );
  }

  #buildEmergencyStopState(): EmergencyStopState {
    const rs = this.#deps.storage.repos.riskState.get('LIVE');
    return createInitialEmergencyStopState({
      engaged: rs.emergencyStopEngaged,
      reason: rs.emergencyStopReason,
      source: 'SYSTEM_BOOT',
      engagedAtUtc: rs.emergencyStopAtUtcMs,
      closeOpenPositionsOnStop: rs.closeOpenPositionsOnStop,
    });
  }

  #buildRiskConfig(target: ExecutionTarget): Partial<RiskEngineConfig> {
    const storedLimits =
      this.#deps.storage.repos.settings.get('risk_limits')?.value ?? DEFAULT_SETTINGS.risk_limits;
    return {
      maxRiskPerTradePct: storedLimits.maxRiskPerTradePct,
      maxConcurrentOpenRiskPct: storedLimits.maxConcurrentOpenRiskPct,
      maxDailyLossPct: storedLimits.maxDailyLossPct,
      maxWeeklyLossPct: storedLimits.maxWeeklyLossPct,
      maxConcurrentOpenPositions: storedLimits.maxConcurrentOpenPositions,
      minRiskRewardRatio: storedLimits.minRiskRewardRatio,
      maxDailyTrades: storedLimits.maxDailyTrades,
      tiltConsecutiveLosses: storedLimits.tiltConsecutiveLosses,
      liveTradingEnabled: this.#deps.config.liveTradingEnabled,
      autoTradingGate: false,
      testnetTradingEnabled: this.#deps.config.binanceTestnetEnabled,
      unknownOrderLockActive: this.#deps.storage.repos.live.hasUnknownOrders(target),
    };
  }

  #buildMarketSnapshot(symbol: string, fallbackPrice: string): RiskMarketSnapshot {
    const symUpper = symbol.trim().toUpperCase();
    const prov = this.#deps.marketAdapter.getProvenance(symUpper);
    const providerId = this.#deps.marketAdapter.resolveProviderId(symUpper);
    const candles = this.#deps.ringBuffer.get(providerId, symUpper, '15m');
    const latestCandle = candles[candles.length - 1];
    const clockDriftMs = this.#adapter.getTestnetStatus().clockDriftMs ?? 0;

    return {
      symbol: symUpper,
      feedState: prov.feedState,
      lastFeedUpdateUtcMs: prov.asOfUtcMs,
      markPrice: latestCandle?.close ?? fallbackPrice,
      clockDriftMs,
    };
  }

  #broadcastExecutionUpdate(kind: string, data: Record<string, unknown>): void {
    this.#deps.wsHub.broadcastDelta('execution', {
      kind,
      ...data,
    });
    this.#deps.wsHub.broadcastDelta('mode_state', {
      mode: 'SIGNAL',
      liveTradingEnabled: this.#deps.config.liveTradingEnabled,
      autoTradingGate: false,
      emergencyStopEngaged: this.#deps.storage.repos.riskState.get('LIVE').emergencyStopEngaged,
      pendingApprovalsCount: this.#deps.storage.repos.live.countPendingApprovals(),
    });
  }

  previewApprovalRisk(req: CreateApprovalRequest): RiskEvaluationVerdict {
    this.assertTargetUnlocked(req.executionTarget);

    const market = this.#buildMarketSnapshot(req.symbol, req.entryPrice);
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const emergencyStop = this.#buildEmergencyStopState();
    const account = this.#deps.storage.repos.live.buildRiskAccountSnapshot(
      req.executionTarget,
      'binance-spot-testnet',
      nowUtcMs,
    );
    const riskConfig = this.#buildRiskConfig(req.executionTarget);

    return evaluateRisk({
      intent: {
        signalId: req.signalId ?? null,
        strategyId: req.strategyId,
        symbol: req.symbol.trim().toUpperCase(),
        side: req.side,
        orderType: req.orderType,
        entryPrice: req.entryPrice,
        stopLoss: req.stopLoss,
        takeProfit: req.takeProfit,
        ...(req.requestedQty !== undefined ? { requestedQty: req.requestedQty } : {}),
        ...(req.requestedRiskPct !== undefined ? { requestedRiskPct: req.requestedRiskPct } : {}),
        executionTarget: req.executionTarget,
        priceScale: 2,
        qtyScale: 4,
        moneyScale: 2,
      },
      account,
      market,
      config: riskConfig,
      emergencyStop,
      nowUtcMs,
    });
  }

  createApproval(
    idempotencyKey: ClientOrderId,
    req: CreateApprovalRequest,
    audit: LiveAuditMeta,
  ): {
    readonly idempotentReplay: boolean;
    readonly ticket: ApprovalTicket;
    readonly verdict: RiskEvaluationVerdict;
  } {
    this.assertTargetUnlocked(req.executionTarget);

    if (this.#deps.storage.repos.live.hasUnknownOrders(req.executionTarget)) {
      throw new ExecutionServiceError(
        'UNKNOWN_ORDER_LOCK',
        'An unresolved UNKNOWN order locks new executions until reconciled.',
      );
    }

    const market = this.#buildMarketSnapshot(req.symbol, req.entryPrice);
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const emergencyStop = this.#buildEmergencyStopState();
    const account = this.#deps.storage.repos.live.buildRiskAccountSnapshot(
      req.executionTarget,
      'binance-spot-testnet',
      nowUtcMs,
    );
    const riskConfig = this.#buildRiskConfig(req.executionTarget);

    const existing =
      this.#deps.storage.repos.live.getApprovalTicketByIdempotencyKey(idempotencyKey);
    const existingMap = new Map<string, ApprovalTicket>();
    if (existing) {
      existingMap.set(existing.idempotencyKey, existing);
    }

    const result = createApprovalTicket({
      id: ulid(nowUtcMs),
      intent: {
        idempotencyKey,
        signalId: req.signalId ?? null,
        strategyId: req.strategyId,
        symbol: req.symbol.trim().toUpperCase(),
        side: req.side,
        orderType: req.orderType,
        entryPrice: req.entryPrice,
        stopLoss: req.stopLoss,
        takeProfit: req.takeProfit,
        ...(req.requestedQty !== undefined ? { requestedQty: req.requestedQty } : {}),
        ...(req.requestedRiskPct !== undefined ? { requestedRiskPct: req.requestedRiskPct } : {}),
        executionTarget: req.executionTarget,
        priceScale: 2,
        qtyScale: 4,
        moneyScale: 2,
      },
      account,
      market,
      config: riskConfig,
      emergencyStop,
      nowUtcMs,
      ...(req.ttlMs !== undefined ? { ttlMs: req.ttlMs } : {}),
      existingTicketsByIdempotencyKey: existingMap,
    });

    if (!result.ok) {
      const primaryCode =
        result.errorCode === 'VALIDATION_ERROR'
          ? 'VALIDATION_ERROR'
          : mapVetoCodeToErrorCode(result.vetoReasons[0], market.feedState);
      throw new ExecutionServiceError(primaryCode, result.message, {
        vetoReasons: result.vetoReasons,
        verdict: result.verdict,
      });
    }

    if (result.idempotentReplay) {
      return {
        idempotentReplay: true,
        ticket: result.ticket,
        verdict: result.verdict,
      };
    }

    const persisted = this.#deps.storage.repos.live.createApprovalTicket({
      ticket: result.ticket,
      provider: 'binance-spot-testnet',
      riskVerdictSummary: {
        verdict: result.verdict.verdict,
        vetoReasons: result.verdict.vetoReasons,
        rrRatio: result.verdict.rrRatio,
        riskPercent: result.verdict.riskPercent,
      },
      audit,
    });

    this.#deps.eventBus.emit({
      type: 'OrderAwaitingApproval',
      source: audit.source,
      correlationId: audit.correlationId ?? persisted.idempotencyKey,
      payload: {
        ticketId: persisted.id,
        idempotencyKey: persisted.idempotencyKey,
        symbol: persisted.symbol,
        executionTarget: persisted.executionTarget,
        expiresAtUtc: persisted.expiresAtUtc,
      },
    });

    this.#broadcastExecutionUpdate('APPROVAL_CREATED', { ticket: persisted });
    return {
      idempotentReplay: false,
      ticket: persisted,
      verdict: result.verdict,
    };
  }

  async approveTicket(
    ticketId: string,
    idempotencyKey: ClientOrderId,
    expectedApprovalHash: string,
    audit: LiveAuditMeta,
  ): Promise<{
    readonly idempotentReplay: boolean;
    readonly ticket: ApprovalTicket;
    readonly order: ExecutionOrder;
    readonly fills: readonly ExecutionFill[];
  }> {
    let ticket: ApprovalTicket;
    try {
      ticket = this.#deps.storage.repos.live.getApprovalTicketById(ticketId);
    } catch (err) {
      if (err instanceof LiveTradingRepoError && err.code === 'NOT_FOUND') {
        throw new ExecutionServiceError('NOT_FOUND', err.message);
      }
      throw err;
    }

    this.assertTargetUnlocked(ticket.executionTarget);

    if (this.#deps.storage.repos.live.hasUnknownOrders(ticket.executionTarget)) {
      throw new ExecutionServiceError(
        'UNKNOWN_ORDER_LOCK',
        'An unresolved UNKNOWN order locks approvals and dispatches until reconciled.',
      );
    }

    if (idempotencyKey !== ticket.idempotencyKey) {
      throw new ExecutionServiceError(
        'PAYLOAD_MISMATCH',
        'Idempotency-Key does not match the target approval ticket.',
      );
    }

    if (expectedApprovalHash !== ticket.approvalHash) {
      throw new ExecutionServiceError(
        'PAYLOAD_MISMATCH',
        'Provided approvalHash does not match canonical ticket approvalHash.',
      );
    }

    // Exact idempotent replay for already approved/dispatched/filled tickets
    if (
      ticket.status === 'DISPATCHED' ||
      ticket.status === 'PARTIAL' ||
      ticket.status === 'FILLED' ||
      ticket.status === 'APPROVED'
    ) {
      const existingOrder = this.#deps.storage.repos.live.getOrderByApprovalRequestId(ticket.id);
      if (existingOrder) {
        const fills = this.#deps.storage.repos.live.listFills({ orderId: existingOrder.id }).items;
        return {
          idempotentReplay: true,
          ticket,
          order: existingOrder,
          fills,
        };
      }
    }

    const market = this.#buildMarketSnapshot(ticket.symbol, ticket.entryPrice);
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const emergencyStop = this.#buildEmergencyStopState();
    const account = this.#deps.storage.repos.live.buildRiskAccountSnapshot(
      ticket.executionTarget,
      'binance-spot-testnet',
      nowUtcMs,
    );
    const riskConfig = this.#buildRiskConfig(ticket.executionTarget);

    const approveTransition = transitionApprovalTicket(ticket, {
      action: 'APPROVE',
      expectedApprovalHash,
      idempotencyKey,
      nowUtcMs,
      account,
      market,
      config: riskConfig,
      emergencyStop,
    });

    if (!approveTransition.ok) {
      if (approveTransition.errorCode === 'APPROVAL_EXPIRED') {
        const expired = this.#deps.storage.repos.live.markApprovalExpired(
          approveTransition.ticket,
          audit,
        );
        this.#deps.eventBus.emit({
          type: 'OrderApprovalExpired',
          source: audit.source,
          correlationId: audit.correlationId ?? expired.idempotencyKey,
          payload: { ticketId: expired.id, idempotencyKey: expired.idempotencyKey },
        });
        this.#broadcastExecutionUpdate('APPROVAL_EXPIRED', { ticket: expired });
        throw new ExecutionServiceError('TOKEN_EXPIRED', approveTransition.message, {
          ticket: expired,
        });
      }

      if (approveTransition.errorCode === 'APPROVAL_HASH_MISMATCH') {
        throw new ExecutionServiceError('PAYLOAD_MISMATCH', approveTransition.message);
      }
      if (approveTransition.errorCode === 'E_STOP_ACTIVE') {
        throw new ExecutionServiceError('EMERGENCY_STOP_ACTIVE', approveTransition.message);
      }
      if (approveTransition.errorCode === 'LIVE_LOCKED') {
        throw new ExecutionServiceError('LIVE_LOCKED', approveTransition.message);
      }
      if (approveTransition.errorCode === 'DUPLICATE_IDEMPOTENCY_KEY') {
        throw new ExecutionServiceError('PAYLOAD_MISMATCH', approveTransition.message);
      }
      if (approveTransition.errorCode === 'RISK_VETOED') {
        const mapped = mapVetoCodeToErrorCode(approveTransition.vetoReasons[0], market.feedState);
        throw new ExecutionServiceError(mapped, approveTransition.message, {
          vetoReasons: approveTransition.vetoReasons,
          verdict: approveTransition.verdict,
        });
      }
      throw new ExecutionServiceError('INVALID_TRANSITION', approveTransition.message);
    }

    // Mint 30s single-use HMAC token immediately prior to write-ahead audit + broker submission
    const minted = mintApprovalToken({
      tokenId: ulid(nowUtcMs),
      clientOrderId: approveTransition.ticket.idempotencyKey,
      payloadHash: approveTransition.ticket.approvalHash,
      mode: 'APPROVAL',
      issuedAtUtc: nowUtcMs,
      ttlMs: 30_000,
      secret: this.#tokenSecret,
    });

    const targetAccount = this.#deps.storage.repos.live.ensureAccount(
      approveTransition.ticket.executionTarget,
      'binance-spot-testnet',
    );

    // Mandatory write-ahead SQLite commit BEFORE calling broker HTTP
    const committed = this.#deps.storage.repos.live.commitApprovalWriteAheadOrder({
      approvedTicket: approveTransition.ticket,
      orderId: ulid(nowUtcMs),
      accountId: targetAccount.id,
      provider: 'binance-spot-testnet',
      mode: 'APPROVAL',
      audit,
    });

    const dispatchCheck = transitionApprovalTicket(committed.ticket, {
      action: 'DISPATCH',
      expectedApprovalHash,
      idempotencyKey,
      nowUtcMs: this.#deps.clock.nowUtcMs(),
      config: riskConfig,
      emergencyStop,
    });

    if (!dispatchCheck.ok) {
      throw new ExecutionServiceError(
        dispatchCheck.errorCode === 'E_STOP_ACTIVE'
          ? 'EMERGENCY_STOP_ACTIVE'
          : dispatchCheck.errorCode === 'LIVE_LOCKED'
            ? 'LIVE_LOCKED'
            : 'INVALID_TRANSITION',
        dispatchCheck.message,
      );
    }

    let dispatchRes;
    try {
      dispatchRes = await this.#adapter.dispatchApprovedOrder({
        executionTarget: committed.ticket.executionTarget,
        clientOrderId: committed.ticket.idempotencyKey,
        symbol: committed.ticket.symbol,
        side: committed.ticket.side,
        orderType: committed.ticket.orderType,
        qty: committed.ticket.quantity,
        entryPrice: committed.ticket.entryPrice,
        payloadHash: committed.ticket.approvalHash,
        approvalToken: minted.token,
        tokenSecret: this.#tokenSecret,
      });
    } catch (err) {
      if (err instanceof BrokerAdapterError) {
        const failed = this.#deps.storage.repos.live.recordBrokerOutcome({
          orderId: committed.order.id,
          approvalRequestId: committed.ticket.id,
          brokerOrderId: null,
          orderStatus: err.isUnknownOutcome ? 'UNKNOWN' : 'BROKER_REJECTED',
          ...(err.isUnknownOutcome ? {} : { ticketStatus: 'REJECTED' }),
          rejectReason: err.message,
          reconciliationNote: err.isUnknownOutcome ? err.message : null,
          audit,
        });
        this.#broadcastExecutionUpdate('ORDER_FAILED', {
          order: failed.order,
          ticket: failed.ticket,
        });
        throw new ExecutionServiceError(err.code, err.message, {
          orderId: failed.order.id,
          clientOrderId: failed.order.clientOrderId,
          status: failed.order.status,
        });
      }
      throw err;
    }

    if (dispatchRes.outcome === 'UNKNOWN') {
      const unknownOutcome = this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId: committed.order.id,
        approvalRequestId: committed.ticket.id,
        brokerOrderId: null,
        orderStatus: 'UNKNOWN',
        reconciliationNote: dispatchRes.reason,
        audit,
      });
      this.#deps.eventBus.emit({
        type: 'OrderStateUnknown',
        source: audit.source,
        correlationId: audit.correlationId ?? committed.order.clientOrderId,
        payload: {
          orderId: unknownOutcome.order.id,
          clientOrderId: unknownOutcome.order.clientOrderId,
          reason: dispatchRes.reason,
        },
      });
      this.#broadcastExecutionUpdate('ORDER_UNKNOWN', {
        order: unknownOutcome.order,
        ticket: unknownOutcome.ticket,
      });
      throw new ExecutionServiceError('BROKER_ERROR', dispatchRes.reason, {
        orderId: unknownOutcome.order.id,
        clientOrderId: unknownOutcome.order.clientOrderId,
        status: 'UNKNOWN',
      });
    }

    if (dispatchRes.outcome === 'REJECTED') {
      const rejectedOutcome = this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId: committed.order.id,
        approvalRequestId: committed.ticket.id,
        brokerOrderId: null,
        orderStatus: 'BROKER_REJECTED',
        ticketStatus: 'REJECTED',
        rejectReason: dispatchRes.reason,
        audit,
      });
      this.#deps.eventBus.emit({
        type: 'OrderRejectedByBroker',
        source: audit.source,
        correlationId: audit.correlationId ?? committed.order.clientOrderId,
        payload: {
          orderId: rejectedOutcome.order.id,
          clientOrderId: rejectedOutcome.order.clientOrderId,
          reason: dispatchRes.reason,
        },
      });
      this.#broadcastExecutionUpdate('ORDER_REJECTED', {
        order: rejectedOutcome.order,
        ticket: rejectedOutcome.ticket,
      });
      throw new ExecutionServiceError(dispatchRes.errorCode, dispatchRes.reason, {
        orderId: rejectedOutcome.order.id,
        clientOrderId: rejectedOutcome.order.clientOrderId,
      });
    }

    const nextTicketStatus =
      dispatchRes.orderStatus === 'FILLED'
        ? 'FILLED'
        : dispatchRes.orderStatus === 'PARTIALLY_FILLED'
          ? 'PARTIAL'
          : dispatchRes.orderStatus === 'CANCELLED'
            ? 'CANCELLED'
            : dispatchRes.orderStatus === 'BROKER_REJECTED'
              ? 'REJECTED'
              : 'DISPATCHED';

    const acceptedOutcome = this.#deps.storage.repos.live.recordBrokerOutcome({
      orderId: committed.order.id,
      approvalRequestId: committed.ticket.id,
      brokerOrderId: dispatchRes.brokerOrderId,
      orderStatus: dispatchRes.orderStatus,
      ticketStatus: nextTicketStatus,
      filledQty: dispatchRes.filledQty,
      avgFillPrice: dispatchRes.avgFillPrice,
      fills: dispatchRes.fills,
      openPositionRiskAmount: committed.ticket.riskAmount,
      openPositionRiskPct: committed.ticket.riskPercent,
      audit,
    });

    this.#deps.eventBus.emit({
      type:
        dispatchRes.orderStatus === 'FILLED' || dispatchRes.orderStatus === 'PARTIALLY_FILLED'
          ? 'OrderFilled'
          : 'OrderAcknowledged',
      source: audit.source,
      correlationId: audit.correlationId ?? acceptedOutcome.order.clientOrderId,
      payload: {
        orderId: acceptedOutcome.order.id,
        brokerOrderId: acceptedOutcome.order.brokerOrderId,
        clientOrderId: acceptedOutcome.order.clientOrderId,
        status: acceptedOutcome.order.status,
      },
    });

    this.#broadcastExecutionUpdate('ORDER_UPDATED', {
      order: acceptedOutcome.order,
      ticket: acceptedOutcome.ticket,
      fills: acceptedOutcome.fills,
    });

    return {
      idempotentReplay: false,
      ticket: acceptedOutcome.ticket ?? committed.ticket,
      order: acceptedOutcome.order,
      fills: acceptedOutcome.fills,
    };
  }

  rejectTicket(ticketId: string, reason: string, audit: LiveAuditMeta): ApprovalTicket {
    let ticket: ApprovalTicket;
    try {
      ticket = this.#deps.storage.repos.live.getApprovalTicketById(ticketId);
    } catch (err) {
      if (err instanceof LiveTradingRepoError && err.code === 'NOT_FOUND') {
        throw new ExecutionServiceError('NOT_FOUND', err.message);
      }
      throw err;
    }

    this.assertTargetUnlocked(ticket.executionTarget);

    const res = transitionApprovalTicket(ticket, {
      action: 'REJECT',
      reason,
      nowUtcMs: this.#deps.clock.nowUtcMs(),
    });
    if (!res.ok) {
      throw new ExecutionServiceError('INVALID_TRANSITION', res.message);
    }

    const persisted = this.#deps.storage.repos.live.markApprovalRejected(res.ticket, audit);
    this.#deps.eventBus.emit({
      type: 'OrderUserRejected',
      source: audit.source,
      correlationId: audit.correlationId ?? persisted.idempotencyKey,
      payload: { ticketId: persisted.id, reason: persisted.decisionReason },
    });
    this.#broadcastExecutionUpdate('APPROVAL_REJECTED', { ticket: persisted });
    return persisted;
  }

  async cancelOrder(
    orderId: string,
    reason: string,
    audit: LiveAuditMeta,
  ): Promise<{ readonly order: ExecutionOrder; readonly ticket: ApprovalTicket | null }> {
    let order: ExecutionOrder;
    try {
      order = this.#deps.storage.repos.live.getOrderById(orderId);
    } catch (err) {
      if (err instanceof LiveTradingRepoError && err.code === 'NOT_FOUND') {
        throw new ExecutionServiceError('NOT_FOUND', err.message);
      }
      throw err;
    }

    this.assertTargetUnlocked(order.executionTarget);

    if (
      order.status === 'FILLED' ||
      order.status === 'CANCELLED' ||
      order.status === 'BROKER_REJECTED' ||
      order.status === 'CLOSED'
    ) {
      throw new ExecutionServiceError(
        'INVALID_TRANSITION',
        `Cannot cancel order in terminal status '${order.status}'.`,
      );
    }

    const cancelRes = await this.#adapter.cancelOrder(
      order.executionTarget,
      order.symbol,
      order.clientOrderId,
    );

    const outcome = this.#deps.storage.repos.live.recordBrokerOutcome({
      orderId: order.id,
      approvalRequestId: order.approvalRequestId,
      brokerOrderId: cancelRes.brokerOrderId ?? order.brokerOrderId,
      orderStatus: 'CANCELLED',
      ...(order.approvalRequestId ? { ticketStatus: 'CANCELLED' as const } : {}),
      rejectReason: reason,
      audit,
    });

    this.#deps.eventBus.emit({
      type: 'OrderCancelled',
      source: audit.source,
      correlationId: audit.correlationId ?? outcome.order.clientOrderId,
      payload: { orderId: outcome.order.id, clientOrderId: outcome.order.clientOrderId, reason },
    });
    this.#broadcastExecutionUpdate('ORDER_CANCELLED', {
      order: outcome.order,
      ticket: outcome.ticket,
    });

    return { order: outcome.order, ticket: outcome.ticket };
  }

  async reconcileOrder(
    orderId: string,
    audit: LiveAuditMeta,
  ): Promise<{ readonly order: ExecutionOrder; readonly ticket: ApprovalTicket | null }> {
    let order: ExecutionOrder;
    try {
      order = this.#deps.storage.repos.live.getOrderById(orderId);
    } catch (err) {
      if (err instanceof LiveTradingRepoError && err.code === 'NOT_FOUND') {
        throw new ExecutionServiceError('NOT_FOUND', err.message);
      }
      throw err;
    }

    this.assertTargetUnlocked(order.executionTarget);

    const reconciled = await this.#adapter.reconcileOrder(
      order.executionTarget,
      order.symbol,
      order.clientOrderId,
    );

    if (!reconciled.found) {
      const outcome = this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId: order.id,
        approvalRequestId: order.approvalRequestId,
        brokerOrderId: order.brokerOrderId,
        orderStatus: 'BROKER_REJECTED',
        ...(order.approvalRequestId ? { ticketStatus: 'REJECTED' as const } : {}),
        reconciliationNote: reconciled.reason,
        audit,
      });
      this.#broadcastExecutionUpdate('ORDER_RECONCILED', {
        order: outcome.order,
        ticket: outcome.ticket,
      });
      return { order: outcome.order, ticket: outcome.ticket };
    }

    const ticketStatus =
      reconciled.orderStatus === 'FILLED'
        ? ('FILLED' as const)
        : reconciled.orderStatus === 'PARTIALLY_FILLED'
          ? ('PARTIAL' as const)
          : reconciled.orderStatus === 'CANCELLED'
            ? ('CANCELLED' as const)
            : reconciled.orderStatus === 'BROKER_REJECTED'
              ? ('REJECTED' as const)
              : ('DISPATCHED' as const);

    const outcome = this.#deps.storage.repos.live.recordBrokerOutcome({
      orderId: order.id,
      approvalRequestId: order.approvalRequestId,
      brokerOrderId: reconciled.brokerOrderId,
      orderStatus: reconciled.orderStatus,
      ...(order.approvalRequestId ? { ticketStatus } : {}),
      filledQty: reconciled.filledQty,
      avgFillPrice: reconciled.avgFillPrice,
      reconciliationNote: `Reconciled from broker as ${reconciled.orderStatus}.`,
      audit,
    });

    this.#broadcastExecutionUpdate('ORDER_RECONCILED', {
      order: outcome.order,
      ticket: outcome.ticket,
    });
    return { order: outcome.order, ticket: outcome.ticket };
  }

  async handleEmergencyStopEngaged(
    reason: string,
    audit: LiveAuditMeta,
  ): Promise<{
    readonly cancelledApprovalsCount: number;
    readonly cancelledOrdersCount: number;
  }> {
    const nowUtcMs = this.#deps.clock.nowUtcMs();
    const cancelledTickets = this.#deps.storage.repos.live.cancelPendingApprovalsOnEStop(
      reason,
      audit,
      nowUtcMs,
    );

    const openOrders = this.#deps.storage.repos.live.listOpenOrders('testnet');
    const openSymbols = [...new Set(openOrders.map((o) => o.symbol))];

    if (openSymbols.length > 0 && this.#deps.config.binanceTestnetEnabled) {
      await this.#adapter.cancelAllOnEmergencyStop(openSymbols);
    }

    for (const ord of openOrders) {
      this.#deps.storage.repos.live.recordBrokerOutcome({
        orderId: ord.id,
        approvalRequestId: ord.approvalRequestId,
        brokerOrderId: ord.brokerOrderId,
        orderStatus: 'CANCELLED',
        ...(ord.approvalRequestId ? { ticketStatus: 'CANCELLED' as const } : {}),
        rejectReason: `Cancelled by Emergency Stop: ${reason}`,
        audit,
      });
    }

    this.#broadcastExecutionUpdate('E_STOP_CANCEL_ALL', {
      reason,
      cancelledApprovalsCount: cancelledTickets.length,
      cancelledOrdersCount: openOrders.length,
    });

    return {
      cancelledApprovalsCount: cancelledTickets.length,
      cancelledOrdersCount: openOrders.length,
    };
  }

  listPositions(target: ExecutionTarget): ExecutionPosition[] {
    this.assertTargetUnlocked(target);
    return this.#deps.storage.repos.live.listPositions({ executionTarget: target });
  }

  getEmergencyStopState(): EmergencyStopState {
    return this.#buildEmergencyStopState();
  }

  buildRiskConfig(target: ExecutionTarget): Partial<RiskEngineConfig> {
    return this.#buildRiskConfig(target);
  }

  getTestnetClockDriftMs(): number {
    return this.#adapter.getTestnetStatus().clockDriftMs ?? 0;
  }

  async dispatchTurboOrder(input: {
    readonly executionTarget: ExecutionTarget;
    readonly clientOrderId: ClientOrderId;
    readonly symbol: string;
    readonly side: ExecutionOrderSide;
    readonly orderType: ExecutionOrderType;
    readonly qty: string;
    readonly entryPrice: string;
    readonly payloadHash: string;
    readonly nowUtcMs: number;
  }): Promise<SubmitBrokerOrderResult> {
    this.assertTargetUnlocked(input.executionTarget);

    const minted = mintApprovalToken({
      tokenId: ulid(input.nowUtcMs),
      clientOrderId: input.clientOrderId,
      payloadHash: input.payloadHash,
      mode: 'TURBO',
      issuedAtUtc: input.nowUtcMs,
      ttlMs: 30_000,
      secret: this.#tokenSecret,
    });

    return this.#adapter.dispatchApprovedOrder({
      executionTarget: input.executionTarget,
      clientOrderId: input.clientOrderId,
      symbol: input.symbol,
      side: input.side,
      orderType: input.orderType,
      qty: input.qty,
      entryPrice: input.entryPrice,
      payloadHash: input.payloadHash,
      approvalToken: minted.token,
      tokenSecret: this.#tokenSecret,
    });
  }
}
