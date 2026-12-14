import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { computeApprovalHash, mintApprovalToken } from '@liqora/risk-engine';
import {
  BinanceSpotTestnetBroker,
  BrokerAdapterError,
  LiveExecutionAdapter,
  assertAllowedTestnetBaseUrl,
  sanitizeBrokerText,
  type BrokerFetchFn,
} from '../live/index.js';

const NOW_UTC = 1_765_480_000_000;
const TOKEN_SECRET = 'liqora-testnet-ephemeral-secret-32bytes';
const API_KEY = 'testnet-api-key-super-secret-value';
const API_SECRET = 'testnet-api-secret-super-secret-value';
const CLIENT_ORDER_ID = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0R1' as const;

describe('packages/execution BinanceSpotTestnetBroker & LiveExecutionAdapter', () => {
  it('enforces Testnet URL allowlist and rejects production endpoints', () => {
    expect(assertAllowedTestnetBaseUrl('https://testnet.binance.vision')).toBe(
      'https://testnet.binance.vision',
    );
    expect(
      () =>
        new BinanceSpotTestnetBroker({
          enabled: true,
          baseUrl: 'https://api.binance.com',
          clock: { nowUtcMs: () => NOW_UTC },
        }),
    ).toThrowError(BrokerAdapterError);

    expect(() => assertAllowedTestnetBaseUrl('https://fapi.binance.com')).toThrowError(
      /non-allowlisted/i,
    );
  });

  it('enforces Double Lock: refuses live execution target with 403 LIVE_LOCKED when LIVE_TRADING_ENABLED=false', async () => {
    const adapter = new LiveExecutionAdapter({
      liveTradingEnabled: false,
      autoTradingGate: false,
      testnetEnabled: true,
      clock: { nowUtcMs: () => NOW_UTC },
    });

    expect(adapter.getStatus().enabled).toBe(false);
    expect(() => adapter.assertTargetUnlocked('live')).toThrowError(BrokerAdapterError);

    try {
      await adapter.dispatchApprovedOrder({
        executionTarget: 'live',
        clientOrderId: CLIENT_ORDER_ID,
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '0.0100',
        entryPrice: '90000.00',
        payloadHash: 'a'.repeat(64),
        approvalToken: 'invalid.token',
        tokenSecret: TOKEN_SECRET,
      });
      expect.fail('Expected LIVE_LOCKED error');
    } catch (err) {
      expect(err).toBeInstanceOf(BrokerAdapterError);
      expect((err as BrokerAdapterError).code).toBe('LIVE_LOCKED');
      expect((err as BrokerAdapterError).statusCode).toBe(403);
    }
  });

  it('signs requests with HMAC-SHA256, propagates newClientOrderId lq-<ULID>, and redacts secrets', async () => {
    const capturedRequests: Array<{ url: string; init?: RequestInit }> = [];
    const fakeFetch: BrokerFetchFn = async (url, init) => {
      capturedRequests.push(init !== undefined ? { url, init } : { url });
      return new Response(
        JSON.stringify({
          orderId: 55443322,
          clientOrderId: CLIENT_ORDER_ID,
          status: 'FILLED',
          executedQty: '0.0100',
          cummulativeQuoteQty: '900.00',
          transactTime: NOW_UTC,
          fills: [
            {
              price: '90000.00',
              qty: '0.0100',
              commission: '0.00001000',
              commissionAsset: 'BTC',
              tradeId: 889911,
            },
          ],
        }),
        { status: 200 },
      );
    };

    const broker = new BinanceSpotTestnetBroker({
      enabled: true,
      clock: { nowUtcMs: () => NOW_UTC },
      fetchFn: fakeFetch,
      credentialsProvider: () => ({ apiKey: API_KEY, apiSecret: API_SECRET }),
    });

    // Status and JSON serialization never expose secrets
    const serialized = JSON.stringify(broker);
    expect(serialized).not.toContain(API_KEY);
    expect(serialized).not.toContain(API_SECRET);
    expect(broker.getStatus().configured).toBe(true);

    const payloadHash = computeApprovalHash({
      idempotencyKey: CLIENT_ORDER_ID,
      signalId: null,
      strategyId: 'smc-ict-baseline',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      entryPrice: '90000.00',
      stopLoss: '88000.00',
      takeProfit: '95000.00',
      quantity: '0.0100',
      executionTarget: 'testnet',
    });

    const minted = mintApprovalToken({
      tokenId: '01JEZ9W8R0A7V5T4Q3N2M1K0R2',
      clientOrderId: CLIENT_ORDER_ID,
      payloadHash,
      mode: 'APPROVAL',
      issuedAtUtc: NOW_UTC,
      ttlMs: 30_000,
      secret: TOKEN_SECRET,
    });

    const result = await broker.submitOrder({
      clientOrderId: CLIENT_ORDER_ID,
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: '0.0100',
      entryPrice: '90000.00',
      payloadHash,
      approvalToken: minted.token,
      tokenSecret: TOKEN_SECRET,
    });

    expect(result.outcome).toBe('ACCEPTED');
    if (result.outcome !== 'ACCEPTED') return;
    expect(result.brokerOrderId).toBe('55443322');
    expect(result.clientOrderId).toBe(CLIENT_ORDER_ID);
    expect(result.orderStatus).toBe('FILLED');
    expect(result.fills[0]?.brokerFillId).toBe('889911');

    expect(capturedRequests).toHaveLength(1);
    const req = capturedRequests[0]!;
    expect(req.url).toBe('https://testnet.binance.vision/api/v3/order');
    const headers = req.init?.headers as Record<string, string>;
    expect(headers['X-MBX-APIKEY']).toBe(API_KEY);

    const bodyStr = String(req.init?.body ?? '');
    const sigMatch = /&signature=([0-9a-f]{64})$/.exec(bodyStr);
    expect(sigMatch).not.toBeNull();
    const unsignedQuery = bodyStr.slice(0, bodyStr.indexOf('&signature='));
    const expectedSig = createHmac('sha256', API_SECRET)
      .update(unsignedQuery, 'utf8')
      .digest('hex');
    expect(sigMatch?.[1]).toBe(expectedSig);
    expect(unsignedQuery).toContain(`newClientOrderId=${CLIENT_ORDER_ID}`);

    // Replaying the single-use approval token is rejected before hitting network
    const replayRes = await broker.submitOrder({
      clientOrderId: CLIENT_ORDER_ID,
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: '0.0100',
      entryPrice: '90000.00',
      payloadHash,
      approvalToken: minted.token,
      tokenSecret: TOKEN_SECRET,
    });
    expect(replayRes.outcome).toBe('REJECTED');
    expect(capturedRequests).toHaveLength(1);
  });

  it('returns UNKNOWN on timeout/5xx, reconciles by clientOrderId, and executes cancel-all on E-Stop without leaking secrets', async () => {
    let mode: 'timeout' | 'reconcile' | 'cancelAll' = 'timeout';
    const fakeFetch: BrokerFetchFn = async (url, init) => {
      if (mode === 'timeout') {
        throw new Error(`timeout connecting with key ${API_KEY} and signature=${'f'.repeat(64)}`);
      }
      if (mode === 'reconcile') {
        expect(url).toContain(`origClientOrderId=${CLIENT_ORDER_ID}`);
        return new Response(
          JSON.stringify({
            orderId: 777001,
            clientOrderId: CLIENT_ORDER_ID,
            status: 'NEW',
            executedQty: '0.0000',
            price: '90000.00',
          }),
          { status: 200 },
        );
      }
      expect(init?.method).toBe('DELETE');
      if (url.includes('symbol=ETHUSDT')) {
        return new Response(JSON.stringify({ code: -2011, msg: 'Unknown order sent.' }), {
          status: 400,
        });
      }
      return new Response(JSON.stringify([{ orderId: 777001 }]), { status: 200 });
    };

    const broker = new BinanceSpotTestnetBroker({
      enabled: true,
      clock: { nowUtcMs: () => NOW_UTC },
      fetchFn: fakeFetch,
      credentialsProvider: () => ({ apiKey: API_KEY, apiSecret: API_SECRET }),
    });

    const payloadHash = computeApprovalHash({
      idempotencyKey: CLIENT_ORDER_ID,
      signalId: null,
      strategyId: 'smc-ict-baseline',
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      entryPrice: '90000.00',
      stopLoss: '88000.00',
      takeProfit: '95000.00',
      quantity: '0.0100',
      executionTarget: 'testnet',
    });

    const minted = mintApprovalToken({
      tokenId: '01JEZ9W8R0A7V5T4Q3N2M1K0R3',
      clientOrderId: CLIENT_ORDER_ID,
      payloadHash,
      mode: 'APPROVAL',
      issuedAtUtc: NOW_UTC,
      ttlMs: 30_000,
      secret: TOKEN_SECRET,
    });

    const unknownOutcome = await broker.submitOrder({
      clientOrderId: CLIENT_ORDER_ID,
      symbol: 'BTCUSDT',
      side: 'BUY',
      orderType: 'LIMIT',
      qty: '0.0100',
      entryPrice: '90000.00',
      payloadHash,
      approvalToken: minted.token,
      tokenSecret: TOKEN_SECRET,
    });
    expect(unknownOutcome.outcome).toBe('UNKNOWN');
    if (unknownOutcome.outcome === 'UNKNOWN') {
      expect(unknownOutcome.reason).not.toContain(API_KEY);
      expect(unknownOutcome.reason).not.toContain('ffffffff');
      expect(unknownOutcome.reason).toContain('[REDACTED]');
    }

    mode = 'reconcile';
    const reconciled = await broker.queryOrderByClientOrderId('BTCUSDT', CLIENT_ORDER_ID);
    expect(reconciled.found).toBe(true);
    if (reconciled.found) {
      expect(reconciled.orderStatus).toBe('ACKNOWLEDGED');
      expect(reconciled.brokerOrderId).toBe('777001');
    }

    mode = 'cancelAll';
    const cancelAllRes = await broker.cancelAllOpenOrdersForSymbols(['BTCUSDT', 'ETHUSDT']);
    expect(cancelAllRes).toHaveLength(2);
    expect(cancelAllRes[0]?.cancelledCount).toBe(1);
    expect(cancelAllRes[1]?.cancelledCount).toBe(0);
    expect(cancelAllRes[1]?.error).toBeNull();

    const sanitized = sanitizeBrokerText(`X-MBX-APIKEY: ${API_KEY} signature=${'a'.repeat(64)}`, {
      apiKey: API_KEY,
      apiSecret: API_SECRET,
    });
    expect(sanitized).not.toContain(API_KEY);
    expect(sanitized).not.toContain('aaaa');
  });
});
