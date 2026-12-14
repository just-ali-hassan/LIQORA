import { createHmac } from 'node:crypto';
import {
  ClientOrderIdSchema,
  type ClientOrderId,
  type Clock,
  type ErrorCode,
  type ExecutionOrderSide,
  type ExecutionOrderStatus,
  type ExecutionOrderType,
} from '@liqora/contracts';
import { verifyApprovalToken } from '@liqora/risk-engine';

export type BrokerFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface BrokerCredentials {
  readonly apiKey: string;
  readonly apiSecret: string;
}

export type BrokerCredentialsProvider = () => BrokerCredentials | undefined;

export const ALLOWED_TESTNET_BASE_URLS = ['https://testnet.binance.vision'] as const;
export const DEFAULT_BINANCE_TESTNET_REST_URL = 'https://testnet.binance.vision' as const;
export const DEFAULT_BROKER_ORDER_TIMEOUT_MS = 10_000;
export const DEFAULT_BROKER_RECV_WINDOW_MS = 5_000;
export const MAX_ALLOWED_CLOCK_DRIFT_MS = 1_500;

export class BrokerAdapterError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly brokerCode: number | null;
  readonly isUnknownOutcome: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    options: {
      statusCode?: number;
      brokerCode?: number | null;
      isUnknownOutcome?: boolean;
    } = {},
  ) {
    super(message);
    this.name = 'BrokerAdapterError';
    this.code = code;
    this.statusCode =
      options.statusCode ??
      (code === 'LIVE_LOCKED'
        ? 403
        : code === 'CLOCK_DRIFT_BLOCK'
          ? 422
          : code === 'RATE_LIMITED'
            ? 429
            : code === 'TOKEN_EXPIRED' || code === 'PAYLOAD_MISMATCH'
              ? 409
              : 502);
    this.brokerCode = options.brokerCode ?? null;
    this.isUnknownOutcome = options.isUnknownOutcome ?? false;
  }
}

export interface BinanceSpotTestnetBrokerOptions {
  readonly enabled: boolean;
  readonly baseUrl?: string;
  readonly clock: Clock;
  readonly fetchFn?: BrokerFetchFn;
  readonly credentialsProvider?: BrokerCredentialsProvider;
  readonly orderTimeoutMs?: number;
  readonly recvWindowMs?: number;
  readonly consumedTokenIds?: Set<string>;
}

export interface SubmitBrokerOrderInput {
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

export interface BrokerFillRecord {
  readonly brokerFillId: string;
  readonly price: string;
  readonly qty: string;
  readonly fee: string;
  readonly feeAsset: string;
  readonly filledUtcMs: number;
}

export type SubmitBrokerOrderResult =
  | {
      readonly outcome: 'ACCEPTED';
      readonly brokerOrderId: string;
      readonly clientOrderId: ClientOrderId;
      readonly orderStatus: ExecutionOrderStatus;
      readonly filledQty: string;
      readonly avgFillPrice: string | null;
      readonly fills: readonly BrokerFillRecord[];
    }
  | {
      readonly outcome: 'REJECTED';
      readonly errorCode: ErrorCode;
      readonly brokerCode: number | null;
      readonly reason: string;
    }
  | {
      readonly outcome: 'UNKNOWN';
      readonly clientOrderId: ClientOrderId;
      readonly reason: string;
    };

export type BrokerReconcileResult =
  | {
      readonly found: true;
      readonly brokerOrderId: string;
      readonly clientOrderId: ClientOrderId;
      readonly orderStatus: ExecutionOrderStatus;
      readonly filledQty: string;
      readonly avgFillPrice: string | null;
    }
  | {
      readonly found: false;
      readonly reason: string;
    };

export interface BrokerCancelResult {
  readonly cancelled: boolean;
  readonly brokerOrderId: string | null;
  readonly orderStatus: ExecutionOrderStatus;
  readonly reason: string | null;
}

export interface BrokerCancelAllSymbolResult {
  readonly symbol: string;
  readonly cancelledCount: number;
  readonly cancelledBrokerOrderIds: readonly string[];
  readonly error: string | null;
}

export interface BrokerAdapterHealth {
  readonly adapterId: 'binance-spot-testnet';
  readonly executionTarget: 'testnet';
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly baseUrl: string;
  readonly clockDriftMs: number | null;
  readonly reason: string;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizeBrokerText(input: string, creds?: BrokerCredentials): string {
  let out = input;
  if (creds) {
    for (const secret of [creds.apiKey, creds.apiSecret]) {
      const trimmed = secret.trim();
      if (trimmed.length >= 4) {
        out = out.replace(new RegExp(escapeRegExp(trimmed), 'g'), '[REDACTED]');
      }
    }
  }
  out = out.replace(/signature=[0-9a-fA-F]{32,}/g, 'signature=[REDACTED]');
  out = out.replace(/x-mbx-apikey[:=]\s*[^\s,;]+/gi, 'x-mbx-apikey=[REDACTED]');
  out = out.replace(/\s+/g, ' ').trim();
  return out.length > 240 ? `${out.slice(0, 237)}...` : out;
}

export function assertAllowedTestnetBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BrokerAdapterError('VALIDATION_ERROR', 'Invalid Testnet base URL format.', {
      statusCode: 400,
    });
  }

  const origin = parsed.origin.toLowerCase();
  if (!(ALLOWED_TESTNET_BASE_URLS as readonly string[]).includes(origin)) {
    throw new BrokerAdapterError(
      'LIVE_LOCKED',
      `Testnet adapter refused non-allowlisted endpoint origin '${origin}'.`,
      { statusCode: 403 },
    );
  }

  return origin;
}

function mapBinanceOrderStatus(rawStatus: unknown): ExecutionOrderStatus {
  switch (rawStatus) {
    case 'NEW':
      return 'ACKNOWLEDGED';
    case 'PARTIALLY_FILLED':
      return 'PARTIALLY_FILLED';
    case 'FILLED':
      return 'FILLED';
    case 'CANCELED':
    case 'PENDING_CANCEL':
      return 'CANCELLED';
    case 'REJECTED':
    case 'EXPIRED':
    case 'EXPIRED_IN_MATCH':
      return 'BROKER_REJECTED';
    default:
      return 'UNKNOWN';
  }
}

function computeAvgPriceFromBinanceResponse(
  executedQty: string,
  cummulativeQuoteQty: string | undefined,
  fallbackPrice: string | undefined,
  fills: readonly BrokerFillRecord[],
): string | null {
  const execNum = Number(executedQty);
  if (Number.isFinite(execNum) && execNum > 0) {
    if (cummulativeQuoteQty !== undefined) {
      const quoteNum = Number(cummulativeQuoteQty);
      if (Number.isFinite(quoteNum) && quoteNum > 0) {
        return (quoteNum / execNum).toFixed(2);
      }
    }
    if (fills.length > 0 && fills[0]) {
      return fills[0].price;
    }
  }
  if (fallbackPrice && Number(fallbackPrice) > 0) {
    return fallbackPrice;
  }
  return null;
}

interface BinanceOrderRawResponse {
  orderId?: number | string;
  clientOrderId?: string;
  status?: string;
  executedQty?: string;
  cummulativeQuoteQty?: string;
  price?: string;
  transactTime?: number;
  fills?: Array<{
    price?: string;
    qty?: string;
    commission?: string;
    commissionAsset?: string;
    tradeId?: number | string;
  }>;
  code?: number;
  msg?: string;
}

interface BinanceAccountRawResponse {
  balances?: Array<{
    asset?: string;
    free?: string;
    locked?: string;
  }>;
  code?: number;
  msg?: string;
}

/**
 * Isolated Binance Spot Testnet REST broker adapter (`INTEGRATIONS.md §3.1`).
 * Uses Node 22 built-in `fetch`, `AbortController`, and `node:crypto` HMAC-SHA256.
 * Never connects to production Binance endpoints (`api.binance.com`).
 */
export class BinanceSpotTestnetBroker {
  readonly #enabled: boolean;
  readonly #baseUrl: string;
  readonly #clock: Clock;
  readonly #fetchFn: BrokerFetchFn;
  readonly #credentialsProvider: BrokerCredentialsProvider;
  readonly #orderTimeoutMs: number;
  readonly #recvWindowMs: number;
  readonly #consumedTokenIds: Set<string>;
  #lastClockDriftMs: number | null = null;

  constructor(options: BinanceSpotTestnetBrokerOptions) {
    this.#enabled = options.enabled;
    this.#baseUrl = assertAllowedTestnetBaseUrl(
      options.baseUrl ?? DEFAULT_BINANCE_TESTNET_REST_URL,
    );
    this.#clock = options.clock;
    this.#fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.#credentialsProvider = options.credentialsProvider ?? (() => undefined);
    this.#orderTimeoutMs = options.orderTimeoutMs ?? DEFAULT_BROKER_ORDER_TIMEOUT_MS;
    this.#recvWindowMs = options.recvWindowMs ?? DEFAULT_BROKER_RECV_WINDOW_MS;
    this.#consumedTokenIds = options.consumedTokenIds ?? new Set<string>();
  }

  getStatus(): BrokerAdapterHealth {
    const creds = this.#resolveCredentialsSafe();
    const configured = Boolean(creds && creds.apiKey.length > 0 && creds.apiSecret.length > 0);
    return {
      adapterId: 'binance-spot-testnet',
      executionTarget: 'testnet',
      enabled: this.#enabled,
      configured,
      baseUrl: this.#baseUrl,
      clockDriftMs: this.#lastClockDriftMs,
      reason: !this.#enabled
        ? 'Binance Spot Testnet adapter disabled (BINANCE_TESTNET_ENABLED=false).'
        : !configured
          ? 'Binance Spot Testnet credentials not configured.'
          : 'Binance Spot Testnet adapter ready.',
    };
  }

  toJSON(): BrokerAdapterHealth {
    return this.getStatus();
  }

  #resolveCredentialsSafe(): BrokerCredentials | undefined {
    try {
      const creds = this.#credentialsProvider();
      if (!creds) {
        return undefined;
      }
      const apiKey = creds.apiKey.trim();
      const apiSecret = creds.apiSecret.trim();
      if (!apiKey || !apiSecret) {
        return undefined;
      }
      return { apiKey, apiSecret };
    } catch {
      return undefined;
    }
  }

  #requireReadyCredentials(): BrokerCredentials {
    if (!this.#enabled) {
      throw new BrokerAdapterError(
        'LIVE_LOCKED',
        'Testnet broker dispatch is disabled (BINANCE_TESTNET_ENABLED=false).',
        { statusCode: 403 },
      );
    }
    const creds = this.#resolveCredentialsSafe();
    if (!creds) {
      throw new BrokerAdapterError(
        'BROKER_ERROR',
        'Testnet broker API credentials are not configured server-side.',
        { statusCode: 502 },
      );
    }
    return creds;
  }

  #signParams(params: Record<string, string | number>, apiSecret: string): string {
    const search = new URLSearchParams();
    for (const [key, val] of Object.entries(params)) {
      search.set(key, String(val));
    }
    const query = search.toString();
    const signature = createHmac('sha256', apiSecret).update(query, 'utf8').digest('hex');
    return `${query}&signature=${signature}`;
  }

  async #fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.#orderTimeoutMs);
    try {
      return await this.#fetchFn(url, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async checkClockDrift(): Promise<{
    readonly serverTimeUtcMs: number;
    readonly driftMs: number;
    readonly blocked: boolean;
  }> {
    const res = await this.#fetchWithTimeout(`${this.#baseUrl}/api/v3/time`, { method: 'GET' });
    if (!res.ok) {
      throw new BrokerAdapterError(
        'BROKER_ERROR',
        `Testnet server time check failed with HTTP ${res.status}.`,
      );
    }
    const body = (await res.json()) as { serverTime?: unknown };
    if (typeof body.serverTime !== 'number' || !Number.isFinite(body.serverTime)) {
      throw new BrokerAdapterError('BROKER_ERROR', 'Invalid serverTime response from Testnet.');
    }
    const localUtcMs = this.#clock.nowUtcMs();
    const driftMs = Math.abs(localUtcMs - body.serverTime);
    this.#lastClockDriftMs = driftMs;
    return {
      serverTimeUtcMs: body.serverTime,
      driftMs,
      blocked: driftMs > MAX_ALLOWED_CLOCK_DRIFT_MS,
    };
  }

  async fetchAccountBalances(): Promise<{
    readonly balance: string;
    readonly equity: string;
    readonly syncedUtcMs: number;
  }> {
    const creds = this.#requireReadyCredentials();
    const timestamp = this.#clock.nowUtcMs();
    const signedQuery = this.#signParams(
      {
        recvWindow: this.#recvWindowMs,
        timestamp,
      },
      creds.apiSecret,
    );

    const res = await this.#fetchWithTimeout(`${this.#baseUrl}/api/v3/account?${signedQuery}`, {
      method: 'GET',
      headers: {
        'X-MBX-APIKEY': creds.apiKey,
      },
    });

    const data = (await res.json()) as BinanceAccountRawResponse;
    if (!res.ok) {
      const msg = sanitizeBrokerText(data.msg ?? `HTTP ${res.status}`, creds);
      throw new BrokerAdapterError(
        data.code === -1021 ? 'CLOCK_DRIFT_BLOCK' : 'BROKER_ERROR',
        `Testnet account query failed: ${msg}`,
        { brokerCode: data.code ?? null },
      );
    }

    const usdt = (data.balances ?? []).find((b) => b.asset === 'USDT');
    const freeNum = Number(usdt?.free ?? '0');
    const lockedNum = Number(usdt?.locked ?? '0');
    const freeStr = Number.isFinite(freeNum) ? freeNum.toFixed(2) : '0.00';
    const equityStr =
      Number.isFinite(freeNum) && Number.isFinite(lockedNum)
        ? (freeNum + lockedNum).toFixed(2)
        : freeStr;

    return {
      balance: freeStr,
      equity: equityStr,
      syncedUtcMs: timestamp,
    };
  }

  async submitOrder(input: SubmitBrokerOrderInput): Promise<SubmitBrokerOrderResult> {
    if (!ClientOrderIdSchema.safeParse(input.clientOrderId).success) {
      return {
        outcome: 'REJECTED',
        errorCode: 'VALIDATION_ERROR',
        brokerCode: null,
        reason: 'clientOrderId must match lq-<ULID>.',
      };
    }

    // Verify single-use 30s HMAC approval token before any network call
    const tokenCheck = verifyApprovalToken(
      input.approvalToken,
      input.payloadHash,
      this.#clock.nowUtcMs(),
      {
        secret: input.tokenSecret,
        expectedClientOrderId: input.clientOrderId,
        consumedTokenIds: this.#consumedTokenIds,
      },
    );
    if (!tokenCheck.valid) {
      return {
        outcome: 'REJECTED',
        errorCode: tokenCheck.reason?.includes('expired') ? 'TOKEN_EXPIRED' : 'PAYLOAD_MISMATCH',
        brokerCode: null,
        reason: tokenCheck.reason ?? 'Approval token verification failed.',
      };
    }

    const creds = this.#requireReadyCredentials();
    const nowUtcMs = this.#clock.nowUtcMs();
    const binanceType =
      input.orderType === 'MARKET'
        ? 'MARKET'
        : input.orderType === 'LIMIT'
          ? 'LIMIT'
          : 'STOP_LOSS_LIMIT';

    const params: Record<string, string | number> = {
      symbol: input.symbol.trim().toUpperCase(),
      side: input.side,
      type: binanceType,
      quantity: input.qty,
      newClientOrderId: input.clientOrderId,
      newOrderRespType: 'FULL',
      recvWindow: this.#recvWindowMs,
      timestamp: nowUtcMs,
    };

    if (binanceType === 'LIMIT' || binanceType === 'STOP_LOSS_LIMIT') {
      params['timeInForce'] = 'GTC';
      params['price'] = input.entryPrice;
    }
    if (binanceType === 'STOP_LOSS_LIMIT') {
      params['stopPrice'] = input.entryPrice;
    }

    const signedBody = this.#signParams(params, creds.apiSecret);

    let response: Response;
    try {
      response = await this.#fetchWithTimeout(`${this.#baseUrl}/api/v3/order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-MBX-APIKEY': creds.apiKey,
        },
        body: signedBody,
      });
    } catch (err) {
      const sanitized = sanitizeBrokerText(
        err instanceof Error ? err.message : 'Network/timeout error',
        creds,
      );
      return {
        outcome: 'UNKNOWN',
        clientOrderId: input.clientOrderId,
        reason: `Broker order request timed out or failed (${sanitized}); reconciliation required.`,
      };
    }

    if (response.status >= 500) {
      return {
        outcome: 'UNKNOWN',
        clientOrderId: input.clientOrderId,
        reason: `Broker returned HTTP ${response.status}; order outcome ambiguous, reconciliation required.`,
      };
    }

    let payload: BinanceOrderRawResponse;
    try {
      payload = (await response.json()) as BinanceOrderRawResponse;
    } catch {
      return {
        outcome: 'UNKNOWN',
        clientOrderId: input.clientOrderId,
        reason: `Broker returned malformed JSON (HTTP ${response.status}); reconciliation required.`,
      };
    }

    if (!response.ok) {
      const codeNum = typeof payload.code === 'number' ? payload.code : null;
      const reason = sanitizeBrokerText(payload.msg ?? `HTTP ${response.status}`, creds);
      const errorCode: ErrorCode =
        codeNum === -1021
          ? 'CLOCK_DRIFT_BLOCK'
          : response.status === 429 || response.status === 418
            ? 'RATE_LIMITED'
            : 'BROKER_ERROR';
      return {
        outcome: 'REJECTED',
        errorCode,
        brokerCode: codeNum,
        reason,
      };
    }

    const brokerOrderId =
      payload.orderId !== undefined && payload.orderId !== null
        ? String(payload.orderId)
        : input.clientOrderId;
    const orderStatus = mapBinanceOrderStatus(payload.status);
    const filledQty = payload.executedQty ?? '0';
    const fillTime =
      typeof payload.transactTime === 'number' && Number.isInteger(payload.transactTime)
        ? payload.transactTime
        : nowUtcMs;

    const fills: BrokerFillRecord[] = (payload.fills ?? []).map((f, idx) => ({
      brokerFillId:
        f.tradeId !== undefined && f.tradeId !== null
          ? String(f.tradeId)
          : `${brokerOrderId}-${idx + 1}`,
      price: f.price ?? input.entryPrice,
      qty: f.qty ?? filledQty,
      fee: f.commission ?? '0',
      feeAsset: f.commissionAsset ?? 'USDT',
      filledUtcMs: fillTime,
    }));

    const avgFillPrice = computeAvgPriceFromBinanceResponse(
      filledQty,
      payload.cummulativeQuoteQty,
      payload.price,
      fills,
    );

    return {
      outcome: 'ACCEPTED',
      brokerOrderId,
      clientOrderId: (payload.clientOrderId as ClientOrderId | undefined) ?? input.clientOrderId,
      orderStatus,
      filledQty,
      avgFillPrice,
      fills,
    };
  }

  async queryOrderByClientOrderId(
    symbol: string,
    clientOrderId: ClientOrderId,
  ): Promise<BrokerReconcileResult> {
    const creds = this.#requireReadyCredentials();
    const nowUtcMs = this.#clock.nowUtcMs();
    const signedQuery = this.#signParams(
      {
        symbol: symbol.trim().toUpperCase(),
        origClientOrderId: clientOrderId,
        recvWindow: this.#recvWindowMs,
        timestamp: nowUtcMs,
      },
      creds.apiSecret,
    );

    let res: Response;
    try {
      res = await this.#fetchWithTimeout(`${this.#baseUrl}/api/v3/order?${signedQuery}`, {
        method: 'GET',
        headers: { 'X-MBX-APIKEY': creds.apiKey },
      });
    } catch (err) {
      throw new BrokerAdapterError(
        'BROKER_ERROR',
        `Reconcile query failed: ${sanitizeBrokerText(err instanceof Error ? err.message : String(err), creds)}`,
        { isUnknownOutcome: true },
      );
    }

    const payload = (await res.json()) as BinanceOrderRawResponse;
    if (!res.ok) {
      if (payload.code === -2013) {
        return {
          found: false,
          reason: 'Order does not exist on broker (code -2013).',
        };
      }
      throw new BrokerAdapterError(
        'BROKER_ERROR',
        `Reconcile query failed: ${sanitizeBrokerText(payload.msg ?? `HTTP ${res.status}`, creds)}`,
        { brokerCode: payload.code ?? null },
      );
    }

    const filledQty = payload.executedQty ?? '0';
    return {
      found: true,
      brokerOrderId: String(payload.orderId ?? clientOrderId),
      clientOrderId: (payload.clientOrderId as ClientOrderId | undefined) ?? clientOrderId,
      orderStatus: mapBinanceOrderStatus(payload.status),
      filledQty,
      avgFillPrice: computeAvgPriceFromBinanceResponse(
        filledQty,
        payload.cummulativeQuoteQty,
        payload.price,
        [],
      ),
    };
  }

  async cancelOrder(symbol: string, clientOrderId: ClientOrderId): Promise<BrokerCancelResult> {
    const creds = this.#requireReadyCredentials();
    const nowUtcMs = this.#clock.nowUtcMs();
    const signedQuery = this.#signParams(
      {
        symbol: symbol.trim().toUpperCase(),
        origClientOrderId: clientOrderId,
        recvWindow: this.#recvWindowMs,
        timestamp: nowUtcMs,
      },
      creds.apiSecret,
    );

    let res: Response;
    try {
      res = await this.#fetchWithTimeout(`${this.#baseUrl}/api/v3/order?${signedQuery}`, {
        method: 'DELETE',
        headers: { 'X-MBX-APIKEY': creds.apiKey },
      });
    } catch (err) {
      throw new BrokerAdapterError(
        'BROKER_ERROR',
        `Cancel order failed: ${sanitizeBrokerText(err instanceof Error ? err.message : String(err), creds)}`,
      );
    }

    const payload = (await res.json()) as BinanceOrderRawResponse;
    if (!res.ok) {
      const msg = sanitizeBrokerText(payload.msg ?? `HTTP ${res.status}`, creds);
      throw new BrokerAdapterError('BROKER_ERROR', `Cancel order failed: ${msg}`, {
        brokerCode: payload.code ?? null,
      });
    }

    return {
      cancelled: true,
      brokerOrderId: payload.orderId !== undefined ? String(payload.orderId) : null,
      orderStatus: mapBinanceOrderStatus(payload.status ?? 'CANCELED'),
      reason: null,
    };
  }

  async cancelAllOpenOrdersForSymbols(
    symbols: readonly string[],
  ): Promise<BrokerCancelAllSymbolResult[]> {
    const uniqueSymbols = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
    if (uniqueSymbols.length === 0) {
      return [];
    }

    const creds = this.#resolveCredentialsSafe();
    if (!this.#enabled || !creds) {
      return uniqueSymbols.map((symbol) => ({
        symbol,
        cancelledCount: 0,
        cancelledBrokerOrderIds: [],
        error: !this.#enabled ? 'Testnet disabled' : 'Testnet credentials unconfigured',
      }));
    }

    const results: BrokerCancelAllSymbolResult[] = [];
    for (const symbol of uniqueSymbols) {
      const nowUtcMs = this.#clock.nowUtcMs();
      const signedQuery = this.#signParams(
        {
          symbol,
          recvWindow: this.#recvWindowMs,
          timestamp: nowUtcMs,
        },
        creds.apiSecret,
      );

      try {
        const res = await this.#fetchWithTimeout(
          `${this.#baseUrl}/api/v3/openOrders?${signedQuery}`,
          {
            method: 'DELETE',
            headers: { 'X-MBX-APIKEY': creds.apiKey },
          },
        );
        const body = (await res.json()) as
          Array<{ orderId?: number | string }> | { code?: number; msg?: string };

        if (!res.ok) {
          const errObj = body as { code?: number; msg?: string };
          if (errObj.code === -2011) {
            results.push({
              symbol,
              cancelledCount: 0,
              cancelledBrokerOrderIds: [],
              error: null,
            });
          } else {
            results.push({
              symbol,
              cancelledCount: 0,
              cancelledBrokerOrderIds: [],
              error: sanitizeBrokerText(errObj.msg ?? `HTTP ${res.status}`, creds),
            });
          }
          continue;
        }

        const list = Array.isArray(body) ? body : [];
        const ids = list
          .map((item) => (item.orderId !== undefined ? String(item.orderId) : null))
          .filter((id): id is string => id !== null);
        results.push({
          symbol,
          cancelledCount: ids.length,
          cancelledBrokerOrderIds: ids,
          error: null,
        });
      } catch (err) {
        results.push({
          symbol,
          cancelledCount: 0,
          cancelledBrokerOrderIds: [],
          error: sanitizeBrokerText(err instanceof Error ? err.message : String(err), creds),
        });
      }
    }

    return results;
  }
}
