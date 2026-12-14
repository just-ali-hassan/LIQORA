import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  BacktestRunDetailSchema,
  BacktestRunsListResponseSchema,
  BacktestTradesListResponseSchema,
  PaperAccountDetailSchema,
  PaperFillSchema,
  PaperOrderSchema,
  PaperPositionSchema,
  ReplaySessionStateSchema,
  RiskPreviewResponseSchema,
  WsServerFrameSchema,
  type Candle,
  type Clock,
  type WsServerFrame,
} from '@liqora/contracts';
import { BASELINE_STRATEGY_VERSION_ID } from '@liqora/storage';
import { createBackendApp } from '../app.js';

class VirtualClock implements Clock {
  #nowUtcMs: number;
  constructor(initialUtcMs: number) {
    this.#nowUtcMs = initialUtcMs;
  }
  nowUtcMs(): number {
    return this.#nowUtcMs;
  }
  advanceBy(ms: number): void {
    this.#nowUtcMs += ms;
  }
}

function buildDeterministicCandles(startUtcMs: number, count: number, stepMs = 900_000): Candle[] {
  const out: Candle[] = [];
  let price = 94000;
  for (let i = 0; i < count; i += 1) {
    const openUtc = startUtcMs + i * stepMs;
    const closeUtc = openUtc + stepMs;
    const delta = i % 5 === 0 ? 180 : i % 3 === 0 ? -120 : 60;
    const open = price;
    const close = price + delta;
    const high = Math.max(open, close) + 90;
    const low = Math.min(open, close) - 80;
    out.push({
      openTimeUtcMs: openUtc,
      closeTimeUtcMs: closeUtc,
      open: open.toFixed(2),
      high: high.toFixed(2),
      low: low.toFixed(2),
      close: close.toFixed(2),
      volume: '125.5000',
      isClosed: true,
    });
    price = close;
  }
  return out;
}

function createWsClient(
  url: string,
  origin: string,
): Promise<{
  ws: WebSocket;
  waitForFrame: (
    predicate: (f: WsServerFrame) => boolean,
    timeoutMs?: number,
  ) => Promise<WsServerFrame>;
  close: () => Promise<void>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: { origin } });
    const received: WsServerFrame[] = [];
    const waiters: Array<{
      predicate: (f: WsServerFrame) => boolean;
      res: (f: WsServerFrame) => void;
    }> = [];

    ws.on('message', (raw) => {
      const parsed = WsServerFrameSchema.parse(JSON.parse(raw.toString('utf8')) as unknown);
      received.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i]!;
        if (w.predicate(parsed)) {
          waiters.splice(i, 1);
          w.res(parsed);
        }
      }
    });

    ws.once('open', () => {
      resolve({
        ws,
        waitForFrame: (predicate, timeoutMs = 4000) => {
          const hit = received.find(predicate);
          if (hit) {
            return Promise.resolve(hit);
          }
          return new Promise((resFrame, rejFrame) => {
            const timer = setTimeout(() => {
              rejFrame(new Error('Timed out waiting for /ws frame'));
            }, timeoutMs);
            waiters.push({
              predicate,
              res: (f) => {
                clearTimeout(timer);
                resFrame(f);
              },
            });
          });
        },
        close: () =>
          new Promise((resClose) => {
            if (ws.readyState === WebSocket.CLOSED) {
              resClose();
              return;
            }
            ws.once('close', () => resClose());
            ws.close();
          }),
      });
    });

    ws.once('error', reject);
  });
}

describe('apps/backend Phase 6B Backtest, Replay & Isolated Paper Trading REST + /ws API', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 10, 16, 0, 0);
  const headers = { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' };

  it('runs deterministic backtests on mock fallback & SQLite historical candles, enforces no-store & rate limits, and maintains replay parity', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'liquidity_sweep',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const startUtcMs = baseNowUtcMs - 48 * 60 * 60 * 1000;
      const endUtcMs = baseNowUtcMs;

      // 1. Run backtest in mock mode -> persisted + PAPER_SIMULATED + isMock=true
      const createRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/backtests',
        headers,
        payload: {
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          tf: '1h',
          startUtcMs,
          endUtcMs,
          initialBalance: '10000.00',
          riskPerTradePct: 1.0,
          maxConcurrentPositions: 1,
          minGrade: 'B',
        },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers['cache-control']).toBe('no-store');
      const runDetail = BacktestRunDetailSchema.parse((createRes.json() as { data: unknown }).data);
      expect(runDetail.mode).toBe('PAPER_SIMULATED');
      expect(runDetail.isMock).toBe(true);
      expect(runDetail.provenance.source).toBe('mock-seeded');
      expect(runDetail.strategyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(runDetail.runHash).toMatch(/^[0-9a-f]{64}$/);
      expect(runDetail.equityCurve.length).toBeGreaterThan(0);

      // 2. List & Inspect saved backtests & trades
      const listRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/backtests?symbol=BTCUSDT&tf=1h',
        headers,
      });
      expect(listRes.statusCode).toBe(200);
      expect(listRes.headers['cache-control']).toBe('no-store');
      const listData = BacktestRunsListResponseSchema.parse(
        (listRes.json() as { data: unknown }).data,
      );
      expect(listData.items).toHaveLength(1);
      expect(listData.items[0]?.id).toBe(runDetail.id);

      const getRes = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/backtests/${runDetail.id}`,
        headers,
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.headers['cache-control']).toBe('no-store');
      const fetched = BacktestRunDetailSchema.parse((getRes.json() as { data: unknown }).data);
      expect(fetched.runHash).toBe(runDetail.runHash);

      const tradesRes = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/backtests/${runDetail.id}/trades`,
        headers,
      });
      expect(tradesRes.statusCode).toBe(200);
      expect(tradesRes.headers['cache-control']).toBe('no-store');
      const tradesData = BacktestTradesListResponseSchema.parse(
        (tradesRes.json() as { data: unknown }).data,
      );
      expect(tradesData.items).toHaveLength(runDetail.trades.length);

      // 3. Bar-by-Bar Replay Parity against same dataset & strategy
      const replayCreateRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/replay/sessions',
        headers,
        payload: {
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          tf: '1h',
          startUtcMs,
          endUtcMs,
          initialBalance: '10000.00',
          riskPerTradePct: 1.0,
          maxConcurrentPositions: 1,
          minGrade: 'B',
        },
      });
      expect(replayCreateRes.statusCode).toBe(201);
      expect(replayCreateRes.headers['cache-control']).toBe('no-store');
      const replaySession = ReplaySessionStateSchema.parse(
        (replayCreateRes.json() as { data: unknown }).data,
      );
      expect(replaySession.mode).toBe('PAPER_SIMULATED');
      expect(replaySession.totalBars).toBeGreaterThan(5);

      const step1Res = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/replay/sessions/${replaySession.id}/step`,
        headers,
        payload: { steps: 5 },
      });
      expect(step1Res.statusCode).toBe(200);
      expect(step1Res.headers['cache-control']).toBe('no-store');
      const step1Body = (
        step1Res.json() as {
          data: {
            mode: string;
            session: { currentBarIndex: number };
            snapshots: unknown[];
            latestSnapshot: { barIndex: number; paperAccount: { isReplay: boolean } };
          };
        }
      ).data;
      expect(step1Body.mode).toBe('PAPER_SIMULATED');
      expect(step1Body.snapshots).toHaveLength(5);
      expect(step1Body.latestSnapshot.barIndex).toBe(4);
      expect(step1Body.latestSnapshot.paperAccount.isReplay).toBe(true);

      const stepRestRes = await handle.app.inject({
        method: 'POST',
        url: `/api/v1/replay/sessions/${replaySession.id}/step`,
        headers,
        payload: { steps: 500 },
      });
      expect(stepRestRes.statusCode).toBe(200);
      const stepRestBody = (
        stepRestRes.json() as {
          data: {
            session: { status: string; runHash: string };
          };
        }
      ).data;
      expect(stepRestBody.session.status).toBe('COMPLETED');
      expect(stepRestBody.session.runHash).toBe(runDetail.runHash);

      // Replay must NOT mutate Default Paper account balance/state
      const paperAccRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/paper/account',
        headers,
      });
      expect(paperAccRes.statusCode).toBe(200);
      const paperAcc = PaperAccountDetailSchema.parse(
        (paperAccRes.json() as { data: unknown }).data,
      );
      expect(paperAcc.initialBalance).toBe('10000.00');
      expect(paperAcc.currentBalance).toBe('10000.00');
      expect(paperAcc.isReplay).toBe(false);

      // 4. Rate limit compute-heavy backtest runs via SlidingWindowRateLimiter (max 10/min)
      for (let i = 0; i < 9; i += 1) {
        const res = await handle.app.inject({
          method: 'POST',
          url: '/api/v1/backtests',
          headers,
          payload: {
            strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
            symbol: 'BTCUSDT',
            tf: '1D',
            startUtcMs: baseNowUtcMs - 4 * 24 * 60 * 60 * 1000,
            endUtcMs,
          },
        });
        expect(res.statusCode).toBe(201);
      }
      const rateLimitedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/backtests',
        headers,
        payload: {
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          tf: '1D',
          startUtcMs: baseNowUtcMs - 4 * 24 * 60 * 60 * 1000,
          endUtcMs,
        },
      });
      expect(rateLimitedRes.statusCode).toBe(429);
      expect(rateLimitedRes.headers['retry-after']).toBeDefined();
      expect((rateLimitedRes.json() as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );
    } finally {
      await handle.close();
    }
  }, 15_000);

  it('executes backtest directly against stored historical SQLite candles when verified provider is active', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      configOverrides: {
        nodeEnv: 'test',
        host: '127.0.0.1',
        port: 8787,
        binancePublicEnabled: true,
      },
      binanceAdapterOptions: { autoConnect: false },
    });

    try {
      const startUtcMs = baseNowUtcMs - 20 * 900_000;
      const candles15m = buildDeterministicCandles(startUtcMs, 16, 900_000);
      const candles1h = buildDeterministicCandles(startUtcMs, 4, 3_600_000);
      const candles4h = buildDeterministicCandles(startUtcMs, 2, 14_400_000);
      handle.storage.repos.candles.upsertClosedCandles(
        'binance-public',
        'BTCUSDT',
        '15m',
        candles15m,
      );
      handle.storage.repos.candles.upsertClosedCandles(
        'binance-public',
        'BTCUSDT',
        '1h',
        candles1h,
      );
      handle.storage.repos.candles.upsertClosedCandles(
        'binance-public',
        'BTCUSDT',
        '4h',
        candles4h,
      );

      const res = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/backtests',
        headers,
        payload: {
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          tf: '15m',
          startUtcMs,
          endUtcMs: baseNowUtcMs,
        },
      });
      expect(res.statusCode).toBe(201);
      const detail = BacktestRunDetailSchema.parse((res.json() as { data: unknown }).data);
      expect(detail.isMock).toBe(false);
      expect(detail.provenance.source).toBe('binance-public');
      expect(detail.mode).toBe('PAPER_SIMULATED');
    } finally {
      await handle.close();
    }
  }, 15_000);

  it('supports isolated PAPER_SIMULATED order placement, idempotency, candle SL/TP evaluation, /ws broadcasts, tilt lock/override, reset, and keeps 403 LIVE_LOCKED intact', async () => {
    const clock = new VirtualClock(baseNowUtcMs);
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'normal',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 0 },
    });

    await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = handle.app.server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind ephemeral backend port');
    }
    const baseHeaders = {
      host: `127.0.0.1:${addr.port}`,
      origin: `http://127.0.0.1:${addr.port}`,
    };
    const wsClient = await createWsClient(
      `ws://127.0.0.1:${addr.port}/ws`,
      `http://127.0.0.1:${addr.port}`,
    );

    try {
      wsClient.ws.send(
        JSON.stringify({ v: 1, op: 'subscribe', topics: ['paper_ledger', 'risk_state'] }),
      );
      await wsClient.waitForFrame((f) => f.kind === 'snapshot_ref' && f.topic === 'paper_ledger');

      // 1. Risk preview dry-run
      const previewRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/risk/preview',
        headers: baseHeaders,
        payload: {
          scope: 'PAPER',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          riskPct: 1.0,
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '95250.00',
        },
      });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.headers['cache-control']).toBe('no-store');
      const preview = RiskPreviewResponseSchema.parse(
        (previewRes.json() as { data: unknown }).data,
      );
      expect(preview.decision).toBe('APPROVED');
      expect(preview.mode).toBe('PAPER_SIMULATED');

      // 2. Reject invalid R:R (< 2.0) with 422 RISK_REJECTED
      const badRrRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000001',
        },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          riskPct: 1.0,
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '94400.00',
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        },
      });
      expect(badRrRes.statusCode).toBe(422);
      expect((badRrRes.json() as { error: { code: string } }).error.code).toBe('RISK_REJECTED');

      // 3. Place valid PENDING LIMIT order + verify /ws paper_ledger broadcast
      const orderPayload = {
        symbol: 'BTCUSDT',
        side: 'BUY',
        orderType: 'LIMIT',
        qty: '0.0200',
        entryPrice: '94000.00',
        slPrice: '93500.00',
        tpPrice: '95250.00',
        strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
      };

      const placeRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000002',
        },
        payload: orderPayload,
      });
      expect(placeRes.statusCode).toBe(201);
      expect(placeRes.headers['cache-control']).toBe('no-store');
      const placedData = (
        placeRes.json() as {
          data: { mode: string; idempotentReplay: boolean; order: unknown };
        }
      ).data;
      expect(placedData.mode).toBe('PAPER_SIMULATED');
      expect(placedData.idempotentReplay).toBe(false);
      const placedOrder = PaperOrderSchema.parse(placedData.order);
      expect(placedOrder.status).toBe('PENDING');

      const wsPlaceDelta = await wsClient.waitForFrame(
        (f) => f.kind === 'delta' && f.topic === 'paper_ledger',
      );
      expect(wsPlaceDelta.kind).toBe('delta');

      // Exact Idempotency-Key replay -> 200 OK
      const replayRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000002',
        },
        payload: orderPayload,
      });
      expect(replayRes.statusCode).toBe(200);
      expect(
        (replayRes.json() as { data: { idempotentReplay: boolean } }).data.idempotentReplay,
      ).toBe(true);

      // Conflicting Idempotency-Key -> 409 PAYLOAD_MISMATCH
      const conflictRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000002',
        },
        payload: { ...orderPayload, entryPrice: '94100.00' },
      });
      expect(conflictRes.statusCode).toBe(409);
      expect((conflictRes.json() as { error: { code: string } }).error.code).toBe(
        'PAYLOAD_MISMATCH',
      );

      // 4. Incoming closed candle fills PENDING LIMIT order -> opens position
      clock.advanceBy(900_000);
      handle.paperService.onClosedCandle('BTCUSDT', {
        openTimeUtcMs: clock.nowUtcMs() - 900_000,
        closeTimeUtcMs: clock.nowUtcMs(),
        open: '94200.00',
        high: '94300.00',
        low: '93950.00',
        close: '94250.00',
        volume: '100.0000',
        isClosed: true,
      });

      const posAfterFillRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/paper/positions?status=OPEN',
        headers: baseHeaders,
      });
      expect(posAfterFillRes.statusCode).toBe(200);
      const openPositions = (
        posAfterFillRes.json() as { data: { items: unknown[] } }
      ).data.items.map((p) => PaperPositionSchema.parse(p));
      expect(openPositions).toHaveLength(1);
      expect(openPositions[0]?.status).toBe('OPEN');

      // 5. Subsequent closed candle hits TP -> closes position & writes exit fill
      clock.advanceBy(900_000);
      handle.paperService.onClosedCandle('BTCUSDT', {
        openTimeUtcMs: clock.nowUtcMs() - 900_000,
        closeTimeUtcMs: clock.nowUtcMs(),
        open: '94300.00',
        high: '95400.00',
        low: '94200.00',
        close: '95300.00',
        volume: '150.0000',
        isClosed: true,
      });

      const fillsRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/paper/fills',
        headers: baseHeaders,
      });
      expect(fillsRes.statusCode).toBe(200);
      const fills = (fillsRes.json() as { data: { items: unknown[] } }).data.items.map((f) =>
        PaperFillSchema.parse(f),
      );
      expect(fills.length).toBeGreaterThanOrEqual(2);
      expect(fills.some((f) => f.isExit)).toBe(true);

      // 6. Place & Cancel a PENDING order via DELETE /api/v1/paper/orders/:id
      clock.advanceBy(1000);
      const toCancelRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000003',
        },
        payload: { ...orderPayload, entryPrice: '93000.00', slPrice: '92500.00' },
      });
      expect(toCancelRes.statusCode).toBe(201);
      const toCancelId = PaperOrderSchema.parse(
        (toCancelRes.json() as { data: { order: unknown } }).data.order,
      ).id;

      const cancelRes = await handle.app.inject({
        method: 'DELETE',
        url: `/api/v1/paper/orders/${toCancelId}`,
        headers: baseHeaders,
      });
      expect(cancelRes.statusCode).toBe(200);
      expect(
        PaperOrderSchema.parse((cancelRes.json() as { data: { order: unknown } }).data.order)
          .status,
      ).toBe('CANCELLED');

      // 7. Three consecutive SL losses trigger Paper Tilt Lock -> blocks orders until overridden
      for (let lossIdx = 1; lossIdx <= 3; lossIdx += 1) {
        clock.advanceBy(1000);
        const mktRes = await handle.app.inject({
          method: 'POST',
          url: '/api/v1/paper/orders',
          headers: {
            ...baseHeaders,
            'idempotency-key': `lq-01J0000000000000000000001${lossIdx}`,
          },
          payload: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            orderType: 'MARKET',
            qty: '0.0200',
            entryPrice: '94000.00',
            slPrice: '93500.00',
            tpPrice: '95250.00',
            strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          },
        });
        expect(mktRes.statusCode).toBe(201);

        clock.advanceBy(900_000);
        handle.paperService.onClosedCandle('BTCUSDT', {
          openTimeUtcMs: clock.nowUtcMs() - 900_000,
          closeTimeUtcMs: clock.nowUtcMs(),
          open: '93900.00',
          high: '93950.00',
          low: '93400.00',
          close: '93450.00',
          volume: '120.0000',
          isClosed: true,
        });
      }

      const tiltBlockedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000020',
        },
        payload: orderPayload,
      });
      expect(tiltBlockedRes.statusCode).toBe(423);
      expect((tiltBlockedRes.json() as { error: { code: string } }).error.code).toBe('TILT_LOCKED');

      // Override Tilt requires exact confirmationPhrase & >=10-char reason
      const badTiltRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/tilt/override',
        headers: baseHeaders,
        payload: {
          scope: 'PAPER',
          confirmationPhrase: 'WRONG',
          reason: 'Resetting tilt after reviewing execution',
        },
      });
      expect(badTiltRes.statusCode).toBe(400);
      expect((badTiltRes.json() as { error: { code: string } }).error.code).toBe(
        'CONFIRMATION_REQUIRED',
      );

      const okTiltRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/tilt/override',
        headers: baseHeaders,
        payload: {
          scope: 'PAPER',
          confirmationPhrase: 'OVERRIDE_TILT',
          reason: 'Reviewed paper losses and verified deterministic rules.',
        },
      });
      expect(okTiltRes.statusCode).toBe(200);

      // 8. Reset paper account cleanly
      const resetRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/account/reset',
        headers: baseHeaders,
        payload: {
          initialBalance: '15000.00',
          reason: 'Fresh paper trading cycle',
        },
      });
      expect(resetRes.statusCode).toBe(200);
      const resetAcc = PaperAccountDetailSchema.parse((resetRes.json() as { data: unknown }).data);
      expect(resetAcc.initialBalance).toBe('15000.00');
      expect(resetAcc.currentBalance).toBe('15000.00');
      expect(resetAcc.resetHistory).toHaveLength(1);

      // 9. Emergency Stop blocks paper orders immediately
      await handle.app.inject({
        method: 'POST',
        url: '/api/v1/safety/emergency-stop',
        headers: baseHeaders,
        payload: { reason: 'QA drill' },
      });

      const estopBlockedRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...baseHeaders,
          'idempotency-key': 'lq-01J00000000000000000000030',
        },
        payload: orderPayload,
      });
      expect(estopBlockedRes.statusCode).toBe(423);
      expect((estopBlockedRes.json() as { error: { code: string } }).error.code).toBe(
        'EMERGENCY_STOP_ACTIVE',
      );

      // 10. Live Execution routes remain strictly 403 LIVE_LOCKED
      for (const route of [
        { method: 'GET' as const, url: '/api/v1/live/account' },
        { method: 'GET' as const, url: '/api/v1/live/orders' },
        { method: 'POST' as const, url: '/api/v1/approvals/123/approve' },
        { method: 'POST' as const, url: '/api/v1/live/emergency-close' },
      ]) {
        const liveRes = await handle.app.inject({
          method: route.method,
          url: route.url,
          headers: baseHeaders,
        });
        expect(liveRes.statusCode).toBe(403);
        expect((liveRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');
      }

      const livePreviewRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/risk/preview',
        headers: baseHeaders,
        payload: {
          scope: 'LIVE',
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          riskPct: 1.0,
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '95250.00',
        },
      });
      expect(livePreviewRes.statusCode).toBe(403);
      expect((livePreviewRes.json() as { error: { code: string } }).error.code).toBe('LIVE_LOCKED');

      // 11. Audit hash chain valid across all backtest & paper operations
      const verifyAuditRes = await handle.app.inject({
        method: 'POST',
        url: '/api/v1/audit/verify',
        headers: baseHeaders,
      });
      expect(verifyAuditRes.statusCode).toBe(200);
      expect((verifyAuditRes.json() as { data: { valid: boolean } }).data.valid).toBe(true);
    } finally {
      await wsClient.close();
      await handle.close();
    }
  });

  it('supports manual position close, GET replay session, and enforces FEED_STALE (503) & MARKET_CLOSED (422) gates', async () => {
    const clock = new VirtualClock(baseNowUtcMs);

    // 1. Manual position close & GET /api/v1/replay/sessions/:id
    const normalHandle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'normal',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });
    try {
      const placeRes = await normalHandle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...headers,
          'idempotency-key': 'lq-01J00000000000000000000051',
        },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'MARKET',
          qty: '0.0200',
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '95250.00',
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        },
      });
      expect(placeRes.statusCode).toBe(201);
      const posId = PaperPositionSchema.parse(
        (placeRes.json() as { data: { position: unknown } }).data.position,
      ).id;

      clock.advanceBy(5000);
      const closeRes = await normalHandle.app.inject({
        method: 'POST',
        url: `/api/v1/paper/positions/${posId}/close`,
        headers,
        payload: { exitPrice: '94600.00', reason: 'MANUAL' },
      });
      expect(closeRes.statusCode).toBe(200);
      const closedPos = PaperPositionSchema.parse(
        (closeRes.json() as { data: { position: unknown } }).data.position,
      );
      expect(closedPos.status).toBe('CLOSED');
      expect(closedPos.closeReason).toBe('MANUAL');

      const replayRes = await normalHandle.app.inject({
        method: 'POST',
        url: '/api/v1/replay/sessions',
        headers,
        payload: {
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
          symbol: 'BTCUSDT',
          tf: '1h',
          startUtcMs: baseNowUtcMs - 24 * 60 * 60 * 1000,
          endUtcMs: baseNowUtcMs,
        },
      });
      expect(replayRes.statusCode).toBe(201);
      const session = ReplaySessionStateSchema.parse((replayRes.json() as { data: unknown }).data);

      const getReplayRes = await normalHandle.app.inject({
        method: 'GET',
        url: `/api/v1/replay/sessions/${session.id}`,
        headers,
      });
      expect(getReplayRes.statusCode).toBe(200);
      expect(getReplayRes.headers['cache-control']).toBe('no-store');
      expect(
        ReplaySessionStateSchema.parse((getReplayRes.json() as { data: unknown }).data).id,
      ).toBe(session.id);
    } finally {
      await normalHandle.close();
    }

    // 2. STALE feed -> 503 FEED_STALE
    const staleHandle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'stale_dropout',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });
    try {
      const staleRes = await staleHandle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...headers,
          'idempotency-key': 'lq-01J00000000000000000000052',
        },
        payload: {
          symbol: 'BTCUSDT',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '0.0200',
          entryPrice: '94000.00',
          slPrice: '93500.00',
          tpPrice: '95250.00',
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        },
      });
      expect(staleRes.statusCode).toBe(503);
      expect((staleRes.json() as { error: { code: string } }).error.code).toBe('FEED_STALE');
    } finally {
      await staleHandle.close();
    }

    // 3. MARKET_CLOSED -> 422 MARKET_CLOSED
    const closedHandle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      scenario: 'market_closed',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });
    try {
      const closedRes = await closedHandle.app.inject({
        method: 'POST',
        url: '/api/v1/paper/orders',
        headers: {
          ...headers,
          'idempotency-key': 'lq-01J00000000000000000000053',
        },
        payload: {
          symbol: 'XAUUSD',
          side: 'BUY',
          orderType: 'LIMIT',
          qty: '0.10',
          entryPrice: '2650.00',
          slPrice: '2640.00',
          tpPrice: '2680.00',
          strategyVersionId: BASELINE_STRATEGY_VERSION_ID,
        },
      });
      expect(closedRes.statusCode).toBe(422);
      expect((closedRes.json() as { error: { code: string } }).error.code).toBe('MARKET_CLOSED');
    } finally {
      await closedHandle.close();
    }
  });
});
