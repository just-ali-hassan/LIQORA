import type {
  ClientOrderId,
  Clock,
  ErrorCode,
  ExecutionOrderSide,
  ExecutionOrderType,
  ExecutionTarget,
} from '@liqora/contracts';
import { verifyApprovalToken } from '@liqora/risk-engine';
import type { ExecutionAdapter, ExecutionAdapterStatus } from '../types.js';
import {
  BinanceSpotTestnetBroker,
  BrokerAdapterError,
  type BrokerAdapterHealth,
  type BrokerCancelAllSymbolResult,
  type BrokerCancelResult,
  type BrokerReconcileResult,
  type SubmitBrokerOrderResult,
} from './binance-testnet-broker.js';

export interface LiveExecutionAdapterOptions {
  readonly liveTradingEnabled?: boolean;
  readonly autoTradingGate?: boolean;
  readonly testnetEnabled?: boolean;
  readonly clock?: Clock;
  readonly testnetBroker?: BinanceSpotTestnetBroker;
  readonly consumedTokenIds?: Set<string>;
}

export interface DispatchOrderInput {
  readonly executionTarget: ExecutionTarget;
  readonly clientOrderId: ClientOrderId;
  readonly symbol: string;
  readonly side: ExecutionOrderSide;
  readonly orderType: ExecutionOrderType;
  readonly qty: string;
  readonly entryPrice: string;
  readonly payloadHash: string;
  readonly approvalToken: string;
  readonly tokenSecret: string | Buffer;
}

/**
 * Isolated Live & Testnet Execution Adapter (`ARCHITECTURE.md §10`, `INTEGRATIONS.md §3`).
 * Enforces the Double Lock on live capital: `LIVE_TRADING_ENABLED=false` unconditionally
 * rejects any `live` target dispatch with `403 LIVE_LOCKED`.
 */
export class LiveExecutionAdapter implements ExecutionAdapter {
  readonly scope = 'LIVE' as const;
  readonly lockErrorCode: ErrorCode = 'LIVE_LOCKED';
  readonly #liveTradingEnabled: boolean;
  readonly #autoTradingGate: boolean;
  readonly #testnetEnabled: boolean;
  readonly #clock: Clock;
  readonly #testnetBroker: BinanceSpotTestnetBroker;
  readonly #consumedTokenIds: Set<string>;

  constructor(options: LiveExecutionAdapterOptions = {}) {
    this.#liveTradingEnabled = options.liveTradingEnabled ?? false;
    this.#autoTradingGate = options.autoTradingGate ?? false;
    this.#testnetEnabled = options.testnetEnabled ?? false;
    this.#clock = options.clock ?? { nowUtcMs: () => Date.now() };
    this.#consumedTokenIds = options.consumedTokenIds ?? new Set<string>();
    this.#testnetBroker =
      options.testnetBroker ??
      new BinanceSpotTestnetBroker({
        enabled: this.#testnetEnabled,
        clock: this.#clock,
        consumedTokenIds: this.#consumedTokenIds,
      });
  }

  getStatus(): ExecutionAdapterStatus {
    return {
      adapterId: this.#liveTradingEnabled ? 'live-execution-armed' : 'live-locked-stub',
      scope: 'LIVE',
      enabled: this.#liveTradingEnabled && this.#autoTradingGate,
      reason: !this.#liveTradingEnabled
        ? 'Live execution is hard-locked (LIVE_TRADING_ENABLED=false).'
        : !this.#autoTradingGate
          ? 'Live execution waiting on Auto-Trading master gate.'
          : 'Live execution armed.',
    };
  }

  getTestnetStatus(): BrokerAdapterHealth {
    return this.#testnetBroker.getStatus();
  }

  toJSON(): {
    readonly live: ExecutionAdapterStatus;
    readonly testnet: BrokerAdapterHealth;
  } {
    return {
      live: this.getStatus(),
      testnet: this.getTestnetStatus(),
    };
  }

  assertTargetUnlocked(target: ExecutionTarget): void {
    if (target === 'live') {
      if (!this.#liveTradingEnabled || !this.#autoTradingGate) {
        throw new BrokerAdapterError(
          'LIVE_LOCKED',
          'Live execution is hard-locked (LIVE_TRADING_ENABLED=false).',
          { statusCode: 403 },
        );
      }
      throw new BrokerAdapterError(
        'LIVE_LOCKED',
        'Live exchange execution is locked until Phase 8 soak & DPAPI gates complete.',
        { statusCode: 403 },
      );
    }

    if (!this.#testnetEnabled) {
      throw new BrokerAdapterError(
        'LIVE_LOCKED',
        'Testnet execution is locked (BINANCE_TESTNET_ENABLED=false).',
        { statusCode: 403 },
      );
    }
  }

  verifyBeforeSubmit(
    token: string,
    payloadHash: string,
    nowUtcMs: number,
    options?: {
      readonly secret?: string | Buffer;
      readonly expectedClientOrderId?: ClientOrderId;
    },
  ): boolean {
    const verification = verifyApprovalToken(token, payloadHash, nowUtcMs, {
      ...(options?.secret !== undefined ? { secret: options.secret } : {}),
      ...(options?.expectedClientOrderId !== undefined
        ? { expectedClientOrderId: options.expectedClientOrderId }
        : {}),
      consumedTokenIds: this.#consumedTokenIds,
    });
    return verification.valid;
  }

  async dispatchApprovedOrder(input: DispatchOrderInput): Promise<SubmitBrokerOrderResult> {
    this.assertTargetUnlocked(input.executionTarget);
    return this.#testnetBroker.submitOrder({
      clientOrderId: input.clientOrderId,
      symbol: input.symbol,
      side: input.side,
      orderType: input.orderType,
      qty: input.qty,
      entryPrice: input.entryPrice,
      payloadHash: input.payloadHash,
      approvalToken: input.approvalToken,
      tokenSecret: input.tokenSecret,
    });
  }

  async reconcileOrder(
    target: ExecutionTarget,
    symbol: string,
    clientOrderId: ClientOrderId,
  ): Promise<BrokerReconcileResult> {
    this.assertTargetUnlocked(target);
    return this.#testnetBroker.queryOrderByClientOrderId(symbol, clientOrderId);
  }

  async cancelOrder(
    target: ExecutionTarget,
    symbol: string,
    clientOrderId: ClientOrderId,
  ): Promise<BrokerCancelResult> {
    this.assertTargetUnlocked(target);
    return this.#testnetBroker.cancelOrder(symbol, clientOrderId);
  }

  async cancelAllOnEmergencyStop(
    symbols: readonly string[],
  ): Promise<BrokerCancelAllSymbolResult[]> {
    return this.#testnetBroker.cancelAllOpenOrdersForSymbols(symbols);
  }

  async checkTestnetClockDrift() {
    return this.#testnetBroker.checkClockDrift();
  }

  async syncTestnetAccountBalances() {
    this.assertTargetUnlocked('testnet');
    return this.#testnetBroker.fetchAccountBalances();
  }
}

export * from './binance-testnet-broker.js';
