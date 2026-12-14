import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { BrokerFetchFn } from '@liqora/execution/live';
import { createBackendApp } from '../app.js';

const BASE_NOW = Date.UTC(2026, 11, 14, 16, 0, 0);
const FAKE_KEY = 'testnet-key-must-never-leak-12345';
const FAKE_SECRET = 'testnet-secret-must-never-leak-67890';

function createWsClient(url: string): Promise<{
  ws: WebSocket;
  frames: Array<{ kind: string; topic?: string; seq?: number; data?: unknown }>;
  waitForFrame: (
    predicate: (frame: { kind: string; topic?: string; seq?: number; data?: unknown }) => boolean,
  ) => Promise<{ kind: string; topic?: string; seq?: number; data?: unknown }>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: { Origin: url.replace(/^ws/, 'http').replace('/ws', '') },
    });
    const frames: Array<{ kind: string; topic?: string; seq?: number; data?: unknown }> = [];
    const waiters: Array<{
      predicate: (frame: { kind: string; topic?: string; seq?: number; data?: unknown }) => boolean;
      resolve: (frame: { kind: string; topic?: string; seq?: number; data?: unknown }) => void;
    }> = [];

    ws.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString('utf8')) as {
        kind: string;
        topic?: string;
        seq?: number;
        data?: unknown;
      };
      frames.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (w && w.predicate(parsed)) {
          waiters.splice(i, 1);
          w.resolve(parsed);
        }
      }
    });
    ws.on('open', () => {
      resolve({
        ws,
        frames,
        waitForFrame: (predicate) => {
          const existing = frames.find(predicate);
          if (existing) {
            return Promise.resolve(existing);
          }
          return new Promise((res) => {
            waiters.push({ predicate, resolve: res });
          });
        },
        close: () =>
          new Promise<void>((res) => {
            if (ws.readyState === WebSocket.CLOSED) {
              res();
              return;
            }
            ws.once('close', () => res());
            ws.close();
          }),
      });
    });
    ws.on('error', reject);
  });
}

describe('apps/backend Phase 8 Slice 8B approvals, Testnet execution & E-Stop integration', () => {
  it('executes full human-in-the-loop Testnet lifecycle, enforces LIVE_LOCKED, and keeps secrets out of logs/audit/API', async () => {
    let nowUtcMs = BASE_NOW;
    const brokerCalls: Array<{ url: string; method: string; body?: string }> = [];
    const logChunks: string[] = [];
    const logStream = new PassThrough();
    logStream.on('data', (chunk: Buffer) => {
      logChunks.push(chunk.toString('utf8'));
    });

    const fakeFetch: BrokerFetchFn = async (url, init) => {
      brokerCalls.push({
        url,
        method: init?.method ?? 'GET',
        ...(init?.body !== undefined ? { body: String(init.body) } : {}),
      });
      const bodyStr = String(init?.body ?? '');
      const clientOrderMatch = /newClientOrderId=(lq-[0-9A-HJKMNP-TV-Z]{26})/.exec(bodyStr);
      const clientOrderId = clientOrderMatch?.[1] ?? 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0Z0';

      return new Response(
        JSON.stringify({
          orderId: 400100,
          clientOrderId,
          status: 'FILLED',
          executedQty: '0.0450',
          cummulativeQuoteQty: '4050.00',
          transactTime: nowUtcMs,
          fills: [
            {
              price: '90000.00',
              qty: '0.0450',
              commission: '0.0450',
              commissionAsset: 'USDT',
              tradeId: 9001001,
            },
          ],
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      loggerDestination: logStream,
      configOverrides: {
        nodeEnv: 'production',
        host: '127.0.0.1',
        port: 8787,
        liveTradingEnabled: false,
        binanceTestnetEnabled: true,
      },
      executionOptions: {
        fetchFn: fakeFetch,
        credentialsProvider: () => ({ apiKey: FAKE_KEY, apiSecret: FAKE_SECRET }),
      },
    });

    try {
      // 1. /api/v1/live/* must still return 403 LIVE_LOCKED when LIVE_TRADING_ENABLED=false
      const liveAccRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/live/account',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(liveAccRes.statusCode).toBe(403);
      expect(liveAccRes.headers['cache-control']).toBe('no-store');
      expect((liveAccRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      // 2. Live executionTarget on /api/v1/approvals must also return 403 LIVE_LOCKED
      const idempKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0S1';
      const liveCreateRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'live',
        },
      });
      expect(liveCreateRes.statusCode).toBe(403);
      expect((liveCreateRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      // 3. Broker status exposes zero secrets
      const statusRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/execution/status',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(statusRes.statusCode).toBe(200);
      expect(statusRes.headers['cache-control']).toBe('no-store');
      expect(statusRes.body).not.toContain(FAKE_KEY);
      expect(statusRes.body).not.toContain(FAKE_SECRET);

      // 3b. Dry-run risk preview returns VETOED on MIN_RR_VIOLATION and ALLOWED on >= 2.0 R:R
      const previewVetoRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/execution/preview',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '91000.00',
          executionTarget: 'testnet',
        },
      });
      expect(previewVetoRes.statusCode).toBe(200);
      expect(previewVetoRes.headers['cache-control']).toBe('no-store');
      const previewVetoBody = previewVetoRes.json() as {
        data: { verdict: string; vetoReasons: string[] };
      };
      expect(previewVetoBody.data.verdict).toBe('VETOED');
      expect(previewVetoBody.data.vetoReasons).toContain('MIN_RR_VIOLATION');

      const previewAllowRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/execution/preview',
        headers: { host: '127.0.0.1:8787' },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      expect(previewAllowRes.statusCode).toBe(200);
      expect((previewAllowRes.json() as { data: { verdict: string } }).data.verdict).toBe(
        'ALLOWED',
      );

      // 4. Risk veto up front on MIN_RR_VIOLATION
      const vetoRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: {
          host: '127.0.0.1:8787',
          'idempotency-key': 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0S0',
        },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '91000.00',
          executionTarget: 'testnet',
        },
      });
      expect(vetoRes.statusCode).toBe(422);
      const vetoJson = vetoRes.json() as {
        error: { code: string; details: { vetoReasons: string[] } };
      };
      expect(vetoJson.error.code).toBe('RISK_REJECTED');
      expect(vetoJson.error.details.vetoReasons).toContain('MIN_RR_VIOLATION');

      // 5. Create valid Testnet approval ticket
      const createRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers['cache-control']).toBe('no-store');
      const createBody = createRes.json() as {
        ok: boolean;
        data: {
          idempotentReplay: boolean;
          ticket: { id: string; status: string; approvalHash: string; idempotencyKey: string };
        };
      };
      expect(createBody.data.idempotentReplay).toBe(false);
      expect(createBody.data.ticket.status).toBe('PENDING');
      const ticketId = createBody.data.ticket.id;
      const approvalHash = createBody.data.ticket.approvalHash;

      // Exact replay returns 200 idempotentReplay: true; mismatched payload returns 409 PAYLOAD_MISMATCH
      const replayCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      expect(replayCreate.statusCode).toBe(200);
      expect(
        (replayCreate.json() as { data: { idempotentReplay: boolean } }).data.idempotentReplay,
      ).toBe(true);

      const mismatchCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90500.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      expect(mismatchCreate.statusCode).toBe(409);
      expect((mismatchCreate.json() as { error: { code: string } }).error.code).toBe(
        'PAYLOAD_MISMATCH',
      );

      // 6. Tampered approvalHash must fail with 409 PAYLOAD_MISMATCH
      const tamperRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${ticketId}/approve`,
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: { approvalHash: 'b'.repeat(64) },
      });
      expect(tamperRes.statusCode).toBe(409);
      expect((tamperRes.json() as { error: { code: string } }).error.code).toBe('PAYLOAD_MISMATCH');
      expect(brokerCalls).toHaveLength(0);

      // 7. Valid human approval dispatches to Testnet broker and persists FILLED + fill + position
      nowUtcMs += 2_000;
      const approveRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${ticketId}/approve`,
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: { approvalHash },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.headers['cache-control']).toBe('no-store');
      const approveBody = approveRes.json() as {
        data: {
          idempotentReplay: boolean;
          ticket: { status: string };
          order: { id: string; status: string; clientOrderId: string; brokerOrderId: string };
          fills: Array<{ brokerFillId: string }>;
        };
      };
      expect(approveBody.data.idempotentReplay).toBe(false);
      expect(approveBody.data.ticket.status).toBe('FILLED');
      expect(approveBody.data.order.status).toBe('FILLED');
      expect(approveBody.data.order.clientOrderId).toBe(idempKey);
      expect(approveBody.data.order.brokerOrderId).toBe('400100');
      expect(approveBody.data.fills).toHaveLength(1);
      expect(brokerCalls).toHaveLength(1);

      // Duplicate approve replay returns 200 without hitting broker a second time
      const replayApprove = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${ticketId}/approve`,
        headers: { host: '127.0.0.1:8787', 'idempotency-key': idempKey },
        payload: { approvalHash },
      });
      expect(replayApprove.statusCode).toBe(200);
      expect(
        (replayApprove.json() as { data: { idempotentReplay: boolean } }).data.idempotentReplay,
      ).toBe(true);
      expect(brokerCalls).toHaveLength(1);

      // 8. Orders, fills, positions, and audit log reflect full lifecycle without secrets
      const ordersRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/execution/orders',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(ordersRes.statusCode).toBe(200);
      expect((ordersRes.json() as { data: { items: unknown[] } }).data.items).toHaveLength(1);

      const fillsRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/execution/fills',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(fillsRes.statusCode).toBe(200);
      expect((fillsRes.json() as { data: { items: unknown[] } }).data.items).toHaveLength(1);

      const auditVerify = handle.storage.repos.audit.verifyHashChain();
      expect(auditVerify.valid).toBe(true);

      const allLogs = logChunks.join('');
      expect(allLogs).not.toContain(FAKE_KEY);
      expect(allLogs).not.toContain(FAKE_SECRET);
      const auditDump = JSON.stringify(handle.storage.repos.audit.list({ limit: 50 }));
      expect(auditDump).not.toContain(FAKE_KEY);
      expect(auditDump).not.toContain(FAKE_SECRET);
    } finally {
      await handle.close();
    }
  });

  it('rejects expired approval TTL, supports reject & cancel, reconciles UNKNOWN orders, and preempts pending tickets/orders on E-Stop with /ws deltas', async () => {
    let nowUtcMs = BASE_NOW;
    let brokerBehavior: 'ack' | 'timeout' | 'reconcile' | 'cancel' | 'cancelAll' = 'ack';
    const cancelAllSymbolsCalled: string[] = [];

    const fakeFetch: BrokerFetchFn = async (url, init) => {
      if (brokerBehavior === 'timeout') {
        throw new Error('AbortError: broker timed out');
      }
      if (brokerBehavior === 'reconcile') {
        return new Response(
          JSON.stringify({
            orderId: 500200,
            clientOrderId: 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T3',
            status: 'NEW',
            executedQty: '0.0000',
            price: '90000.00',
          }),
          { status: 200 },
        );
      }
      if (brokerBehavior === 'cancel') {
        expect(init?.method).toBe('DELETE');
        return new Response(JSON.stringify({ orderId: 500200, status: 'CANCELED' }), {
          status: 200,
        });
      }
      if (brokerBehavior === 'cancelAll') {
        expect(init?.method).toBe('DELETE');
        const symMatch = /symbol=([A-Z0-9]+)/.exec(url);
        if (symMatch?.[1]) {
          cancelAllSymbolsCalled.push(symMatch[1]);
        }
        return new Response(JSON.stringify([{ orderId: 500201 }]), { status: 200 });
      }
      const bodyStr = String(init?.body ?? '');
      const clientMatch = /newClientOrderId=(lq-[0-9A-HJKMNP-TV-Z]{26})/.exec(bodyStr);
      return new Response(
        JSON.stringify({
          orderId: 500201,
          clientOrderId: clientMatch?.[1] ?? 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T4',
          status: 'NEW',
          executedQty: '0.0000',
          price: '90000.00',
        }),
        { status: 200 },
      );
    };

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => nowUtcMs },
      configOverrides: {
        nodeEnv: 'test',
        host: '127.0.0.1',
        port: 0,
        liveTradingEnabled: false,
        binanceTestnetEnabled: true,
      },
      executionOptions: {
        fetchFn: fakeFetch,
        credentialsProvider: () => ({ apiKey: FAKE_KEY, apiSecret: FAKE_SECRET }),
      },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const hostHeader = new URL(address).host;
    const wsClient = await createWsClient(address.replace('http://', 'ws://') + '/ws');

    try {
      wsClient.ws.send(
        JSON.stringify({
          v: 1,
          op: 'subscribe',
          topics: ['execution', 'mode_state', 'risk_state'],
        }),
      );
      await wsClient.waitForFrame((f) => f.kind === 'snapshot_ref' && f.topic === 'risk_state');

      // A. Expired TTL rejection
      const expKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T1';
      const expCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: hostHeader, 'idempotency-key': expKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
          ttlMs: 30_000,
        },
      });
      expect(expCreate.statusCode).toBe(201);
      const expTicket = (
        expCreate.json() as { data: { ticket: { id: string; approvalHash: string } } }
      ).data.ticket;

      nowUtcMs += 31_000;
      const expApprove = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${expTicket.id}/approve`,
        headers: { host: hostHeader, 'idempotency-key': expKey },
        payload: { approvalHash: expTicket.approvalHash },
      });
      expect(expApprove.statusCode).toBe(409);
      expect((expApprove.json() as { error: { code: string } }).error.code).toBe('TOKEN_EXPIRED');

      // B. Human reject
      const rejKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T2';
      const rejCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: hostHeader, 'idempotency-key': rejKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      const rejTicketId = (rejCreate.json() as { data: { ticket: { id: string } } }).data.ticket.id;
      const rejRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${rejTicketId}/reject`,
        headers: { host: hostHeader },
        payload: { reason: 'Changed mind' },
      });
      expect(rejRes.statusCode).toBe(200);
      expect((rejRes.json() as { data: { ticket: { status: string } } }).data.ticket.status).toBe(
        'REJECTED',
      );

      // C. Timeout -> UNKNOWN locks new approvals -> Reconcile -> Cancel open order
      const unkKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T3';
      const unkCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: hostHeader, 'idempotency-key': unkKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      const unkTicket = (
        unkCreate.json() as { data: { ticket: { id: string; approvalHash: string } } }
      ).data.ticket;

      brokerBehavior = 'timeout';
      const unkApprove = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${unkTicket.id}/approve`,
        headers: { host: hostHeader, 'idempotency-key': unkKey },
        payload: { approvalHash: unkTicket.approvalHash },
      });
      expect(unkApprove.statusCode).toBe(502);
      const unkOrderId = (unkApprove.json() as { error: { details: { orderId: string } } }).error
        .details.orderId;

      // Subsequent approval blocked by UNKNOWN_ORDER_LOCK (423)
      const blockedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: {
          host: hostHeader,
          'idempotency-key': 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T4',
        },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      expect(blockedRes.statusCode).toBe(423);
      expect((blockedRes.json() as { error: { code: string } }).error.code).toBe(
        'UNKNOWN_ORDER_LOCK',
      );

      // Reconcile resolves UNKNOWN -> ACKNOWLEDGED -> Cancel succeeds
      brokerBehavior = 'reconcile';
      const recRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/execution/orders/${unkOrderId}/reconcile`,
        headers: { host: hostHeader },
      });
      expect(recRes.statusCode).toBe(200);
      expect((recRes.json() as { data: { order: { status: string } } }).data.order.status).toBe(
        'ACKNOWLEDGED',
      );

      brokerBehavior = 'cancel';
      const cancelRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/execution/orders/${unkOrderId}/cancel`,
        headers: { host: hostHeader },
        payload: { reason: 'Owner manual cancel' },
      });
      expect(cancelRes.statusCode).toBe(200);
      expect((cancelRes.json() as { data: { order: { status: string } } }).data.order.status).toBe(
        'CANCELLED',
      );

      // D. Open order + Pending approval -> E-Stop cancels both + broadcasts /ws
      brokerBehavior = 'ack';
      const openKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T4';
      const openCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: hostHeader, 'idempotency-key': openKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      const openTicket = (
        openCreate.json() as { data: { ticket: { id: string; approvalHash: string } } }
      ).data.ticket;
      await handle.app.inject({
        method: 'POST',
        url: `/api/v1/approvals/${openTicket.id}/approve`,
        headers: { host: hostHeader, 'idempotency-key': openKey },
        payload: { approvalHash: openTicket.approvalHash },
      });

      const pendingKey = 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T5';
      const pendingCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: { host: hostHeader, 'idempotency-key': pendingKey },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'ETHUSDT',
          side: 'SELL',
          orderType: 'LIMIT',
          entryPrice: '3200.00',
          stopLoss: '3280.00',
          takeProfit: '3000.00',
          executionTarget: 'testnet',
        },
      });
      const pendingId = (pendingCreate.json() as { data: { ticket: { id: string } } }).data.ticket
        .id;

      brokerBehavior = 'cancelAll';
      const eStopRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: { host: hostHeader },
        payload: { reason: 'Preemption drill' },
      });
      expect(eStopRes.statusCode).toBe(200);
      expect(cancelAllSymbolsCalled).toContain('BTCUSDT');

      const inspectPending = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/approvals/${pendingId}`,
        headers: { host: hostHeader },
      });
      expect(
        (inspectPending.json() as { data: { ticket: { status: string } } }).data.ticket.status,
      ).toBe('CANCELLED');

      // New approval blocked by E-Stop (423 EMERGENCY_STOP_ACTIVE)
      const postStopCreate = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/approvals',
        headers: {
          host: hostHeader,
          'idempotency-key': 'lq-01JEZ9W8R0A7V5T4Q3N2M1K0T6',
        },
        payload: {
          strategyId: 'smc-ict-baseline',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          entryPrice: '90000.00',
          stopLoss: '88000.00',
          takeProfit: '95000.00',
          executionTarget: 'testnet',
        },
      });
      expect(postStopCreate.statusCode).toBe(423);
      expect((postStopCreate.json() as { error: { code: string } }).error.code).toBe(
        'EMERGENCY_STOP_ACTIVE',
      );

      const stopDelta = await wsClient.waitForFrame(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'execution' &&
          (f.data as { kind?: string })?.kind === 'E_STOP_CANCEL_ALL',
      );
      expect(stopDelta).toBeDefined();

      const executionDeltas = wsClient.frames.filter(
        (f) => f.kind === 'delta' && f.topic === 'execution',
      );
      expect(executionDeltas.length).toBeGreaterThanOrEqual(4);

      expect(handle.storage.repos.audit.verifyHashChain().valid).toBe(true);
    } finally {
      await wsClient.close();
      await handle.close();
    }
  });
});
