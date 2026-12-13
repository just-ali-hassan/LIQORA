import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import {
  WsServerFrameSchema,
  type Candle,
  type Clock,
  type Timeframe,
  type WsServerFrame,
} from '@liqora/contracts';
import {
  timeframeDurationMs,
  type BinanceWebSocketLike,
  type TimerScheduler,
} from '@liqora/market-data';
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

class NoopVirtualScheduler implements TimerScheduler {
  setTimeout(_callback: () => void, _delayMs: number): unknown {
    return {};
  }
  clearTimeout(_handle: unknown): void {}
}

class FakeBinanceWs implements BinanceWebSocketLike {
  readyState = 0;
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void {
    let set = this.#listeners.get(type);
    if (!set) {
      set = new Set();
      this.#listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void {
    this.#listeners.get(type)?.delete(listener);
  }

  emitOpen(): void {
    this.readyState = 1;
    this.#emit('open', {});
  }

  emitMessage(payload: unknown): void {
    this.#emit('message', { data: JSON.stringify(payload) });
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.#emit('close', { code: code ?? 1000, reason: reason ?? '' });
  }

  #emit(type: string, event: unknown): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) {
      fn(event);
    }
  }
}

function makeRestTuple(
  openTimeUtcMs: number,
  tf: Timeframe,
  open: number,
  high: number,
  low: number,
  close: number,
) {
  return [
    openTimeUtcMs,
    open.toFixed(2),
    high.toFixed(2),
    low.toFixed(2),
    close.toFixed(2),
    '150.00',
    openTimeUtcMs + timeframeDurationMs(tf) - 1,
    '0',
    10,
    '0',
    '0',
    '0',
  ];
}

function createWsQueue(ws: WebSocket) {
  const queue: WsServerFrame[] = [];
  const waiters: Array<(frame: WsServerFrame) => void> = [];

  ws.on('message', (data) => {
    const parsed = WsServerFrameSchema.parse(JSON.parse(data.toString('utf8')) as unknown);
    const waiter = waiters.shift();
    if (waiter) {
      waiter(parsed);
    } else {
      queue.push(parsed);
    }
  });

  return {
    next(): Promise<WsServerFrame> {
      const existing = queue.shift();
      if (existing) {
        return Promise.resolve(existing);
      }
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    async nextMatching(predicate: (frame: WsServerFrame) => boolean): Promise<WsServerFrame> {
      while (true) {
        const frame = await this.next();
        if (predicate(frame)) {
          return frame;
        }
      }
    },
  };
}

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

function waitForClose(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    ws.once('close', () => resolve());
    ws.close();
  });
}

async function flushMicrotasks(rounds = 32): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('apps/backend Phase 3B deterministic analysis, signals, strategies & /ws broadcasts', () => {
  const baseNowUtcMs = Date.UTC(2026, 2, 9, 14, 0, 0); // 2026-03-09 10:00 EDT (NY AM + Silver Bullet)

  it('exposes /api/v1/strategies, /api/v1/analysis/latest, /api/v1/signals, and /api/v1/signals/:id with no-store and mock provenance', async () => {
    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => baseNowUtcMs },
      scenario: 'liquidity_sweep',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      // 1. Strategies endpoint
      const stratRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/strategies',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(stratRes.statusCode).toBe(200);
      expect(stratRes.headers['cache-control']).toBe('no-store');
      const stratBody = stratRes.json() as {
        ok: boolean;
        data: Array<{ slug: string; isDefault: boolean; activeVersionId: string }>;
      };
      expect(stratBody.data[0]?.slug).toBe('smc-ict-baseline');
      expect(stratBody.data[0]?.activeVersionId).toBe(BASELINE_STRATEGY_VERSION_ID);

      // 2. Unknown symbol returns 404 NOT_FOUND
      const unknownRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=UNKNOWN&tf=15m',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(unknownRes.statusCode).toBe(404);

      // 3. Analysis latest on mock liquidity_sweep computes deterministic overlays & MTF confluence
      const latestRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(latestRes.statusCode).toBe(200);
      expect(latestRes.headers['cache-control']).toBe('no-store');
      const latestBody = latestRes.json() as {
        ok: boolean;
        data: {
          symbol: string;
          tf: string;
          provenance: { source: string; isMock: boolean; feedState: string };
          explanationMode: string;
          inputHash: string;
          overlays: Array<{ isPlaceholder: boolean; kind: string }>;
          mtfConfluence: { alignment: string; htfBias: { overallBias: string } };
        };
      };
      expect(latestBody.data.provenance.source).toBe('mock-seeded');
      expect(latestBody.data.provenance.isMock).toBe(true);
      expect(latestBody.data.provenance.feedState).toBe('HEALTHY');
      expect(latestBody.data.explanationMode).toBe('DETERMINISTIC_ONLY');
      expect(latestBody.data.inputHash).toMatch(/^[0-9a-f]{64}$/);
      expect(latestBody.data.overlays.length).toBeGreaterThan(0);
      expect(latestBody.data.overlays.every((o) => o.isPlaceholder === false)).toBe(true);

      // 4. Signals list & detail
      const signalsRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/signals?symbol=BTCUSDT&tf=15m&limit=10',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(signalsRes.statusCode).toBe(200);
      expect(signalsRes.headers['cache-control']).toBe('no-store');
      const signalsBody = signalsRes.json() as {
        ok: boolean;
        data: {
          items: Array<{
            id: string;
            grade: string;
            explanationMode: string;
            aiRationale: unknown;
            provenance: { isMock: boolean; source: string };
            evidence: { checklist: unknown[] };
          }>;
          provenance: { isMock: boolean; source: string } | null;
        };
      };
      expect(signalsBody.data.provenance?.isMock).toBe(true);
      expect(signalsBody.data.items.length).toBeGreaterThan(0);

      const firstSignal = signalsBody.data.items[0]!;
      expect(firstSignal.explanationMode).toBe('DETERMINISTIC_ONLY');
      expect(firstSignal.aiRationale).toBeNull();
      expect(firstSignal.evidence.checklist).toHaveLength(6);

      const detailRes = await handle.app.inject({
        method: 'GET',
        url: `/api/v1/signals/${firstSignal.id}`,
        headers: { host: '127.0.0.1:8787' },
      });
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.headers['cache-control']).toBe('no-store');

      const missingDetailRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/signals/01J00000000000000000000999',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(missingDetailRes.statusCode).toBe(404);

      const badCursorRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/signals?cursor=invalid',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(badCursorRes.statusCode).toBe(400);

      // 5. LIVE_TRADING_ENABLED=false lock remains untouched
      const liveRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/live/orders',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(liveRes.statusCode).toBe(403);
    } finally {
      await handle.close();
    }
  });

  it('handles STALE and MARKET_CLOSED feed health honestly without upgrading degraded feeds to healthy signals', async () => {
    const staleHandle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => baseNowUtcMs },
      scenario: 'stale_dropout',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const staleSnap = await staleHandle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=BTCUSDT&tf=15m',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(staleSnap.statusCode).toBe(200);
      const staleBody = staleSnap.json() as {
        data: { provenance: { feedState: string }; activeSignal: unknown };
      };
      expect(staleBody.data.provenance.feedState).toBe('STALE');
      expect(staleBody.data.activeSignal).toBeNull();

      // Zero signals persisted while STALE
      const signalsRes = await staleHandle.app.inject({
        method: 'GET',
        url: '/api/v1/signals?symbol=BTCUSDT',
        headers: { host: '127.0.0.1:8787' },
      });
      const signalsBody = signalsRes.json() as { data: { items: unknown[] } };
      expect(signalsBody.data.items).toHaveLength(0);
    } finally {
      await staleHandle.close();
    }

    const closedHandle = await createBackendApp({
      dbPath: ':memory:',
      clock: { nowUtcMs: () => baseNowUtcMs },
      scenario: 'market_closed',
      configOverrides: { nodeEnv: 'test', host: '127.0.0.1', port: 8787 },
    });

    try {
      const closedSnap = await closedHandle.app.inject({
        method: 'GET',
        url: '/api/v1/analysis/latest?symbol=XAUUSD&tf=15m',
        headers: { host: '127.0.0.1:8787' },
      });
      expect(closedSnap.statusCode).toBe(200);
      const closedBody = closedSnap.json() as {
        data: { provenance: { feedState: string; isMock: boolean }; activeSignal: unknown };
      };
      expect(closedBody.data.provenance.feedState).toBe('MARKET_CLOSED');
      expect(closedBody.data.provenance.isMock).toBe(true);
      expect(closedBody.data.activeSignal).toBeNull();
    } finally {
      await closedHandle.close();
    }
  });

  it('computes MTF confluence, persists binance-public signals, and broadcasts /ws overlays + signals deltas on closed candles (zero live network)', async () => {
    const startUtc = Date.parse('2026-03-09T09:00:00Z'); // bar 19 opens 13:45Z = 09:45 EDT (NY AM Killzone)
    const step15m = 900_000;
    const bar19Open = startUtc + 19 * step15m;
    const clock = new VirtualClock(bar19Open + step15m - 2_000);
    const sockets: FakeBinanceWs[] = [];

    // Pre-build 19 closed 15m bars matching production swingLookback=5, atrPeriod=14
    const base15m: Candle[] = [
      // 0..4: left side of Swing High
      { open: '100.00', high: '100.80', low: '99.70', close: '100.50' },
      { open: '100.50', high: '101.40', low: '100.20', close: '101.10' },
      { open: '101.10', high: '102.00', low: '100.80', close: '101.70' },
      { open: '101.70', high: '102.60', low: '101.40', close: '102.30' },
      { open: '102.30', high: '103.20', low: '102.00', close: '103.00' },
      // 5: Swing High = 104.00 (confirms at 10)
      { open: '103.00', high: '104.00', low: '102.80', close: '103.60' },
      // 6..10: pullback (5 right bars < 104.00 and > 98.00)
      { open: '103.60', high: '103.70', low: '102.10', close: '102.40' },
      { open: '102.40', high: '102.60', low: '101.00', close: '101.20' },
      { open: '101.20', high: '101.50', low: '100.10', close: '100.30' },
      { open: '100.30', high: '100.60', low: '99.40', close: '99.60' },
      { open: '99.60', high: '100.00', low: '98.80', close: '99.10' },
      // 11: Swing Low = 98.00 (confirms at 16)
      { open: '99.10', high: '99.40', low: '98.00', close: '98.60' },
      // 12..16: bounce (5 right bars > 98.00)
      { open: '98.60', high: '99.80', low: '98.40', close: '99.60' },
      { open: '99.60', high: '100.40', low: '99.20', close: '100.10' },
      { open: '100.10', high: '100.80', low: '99.60', close: '100.30' },
      { open: '100.30', high: '100.50', low: '99.40', close: '99.70' },
      { open: '99.70', high: '100.10', low: '99.00', close: '99.30' },
      // 17: SSL sweep of 98.00
      { open: '99.30', high: '99.50', low: '97.20', close: '98.70' },
      // 18: Bearish OB candle before bullish displacement
      { open: '99.20', high: '99.60', low: '98.80', close: '98.90' },
    ].map((b, idx) => ({
      openTimeUtcMs: startUtc + idx * step15m,
      closeTimeUtcMs: startUtc + (idx + 1) * step15m,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: '150.00',
      isClosed: true,
    }));

    const step4h = timeframeDurationMs('4h');
    const htf4hStart = startUtc - 16 * step4h; // 17 bars: bar 16 opens 09:00Z and closes 13:00Z (< 13:59:58Z)
    const htf4hRaw = [
      100,
      101,
      102,
      103,
      104,
      106, // 5: Swing High 106 (confirms at 10)
      105,
      104,
      103,
      102,
      103,
      104,
      105,
      106.5,
      108,
      109,
      110, // 14+: breaks 106 -> BULLISH BOS
    ];
    const htf4hBars: Candle[] = htf4hRaw.map((c, i) => ({
      openTimeUtcMs: htf4hStart + i * step4h,
      closeTimeUtcMs: htf4hStart + (i + 1) * step4h,
      open: (c - 0.5).toFixed(2),
      high: (c + 0.6).toFixed(2),
      low: (c - 0.8).toFixed(2),
      close: c.toFixed(2),
      volume: '500.00',
      isClosed: true,
    }));

    const restKlines15m = base15m.map((c) =>
      makeRestTuple(
        c.openTimeUtcMs,
        '15m',
        Number(c.open),
        Number(c.high),
        Number(c.low),
        Number(c.close),
      ),
    );
    const restKlines4h = htf4hBars.map((c) =>
      makeRestTuple(
        c.openTimeUtcMs,
        '4h',
        Number(c.open),
        Number(c.high),
        Number(c.low),
        Number(c.close),
      ),
    );

    const handle = await createBackendApp({
      dbPath: ':memory:',
      clock,
      configOverrides: {
        nodeEnv: 'test',
        host: '127.0.0.1',
        port: 0,
        binancePublicEnabled: true,
      },
      binanceAdapterOptions: {
        scheduler: new NoopVirtualScheduler(),
        wsFactory: () => {
          const wsConn = new FakeBinanceWs();
          sockets.push(wsConn);
          queueMicrotask(() => wsConn.emitOpen());
          return wsConn;
        },
        fetchFn: async (input) => {
          const parsedUrl = new URL(String(input));
          if (parsedUrl.pathname.includes('/api/v3/time')) {
            return new Response(JSON.stringify({ serverTime: clock.nowUtcMs() }), { status: 200 });
          }
          const interval = parsedUrl.searchParams.get('interval') ?? '15m';
          const effectiveTf: Timeframe = interval === '1d' ? '1D' : (interval as Timeframe);
          const payload =
            effectiveTf === '15m'
              ? restKlines15m
              : effectiveTf === '4h'
                ? restKlines4h
                : effectiveTf === '1h'
                  ? [makeRestTuple(startUtc + 3 * 3_600_000, '1h', 100, 101, 99, 100.5)]
                  : [makeRestTuple(startUtc - 86_400_000, '1D', 100, 101, 99, 100.5)];
          return new Response(JSON.stringify(payload), {
            status: 200,
            headers: { 'x-mbx-used-weight-1m': '10' },
          });
        },
      },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(address).port;
    await flushMicrotasks();
    expect(handle.marketAdapter.binanceAdapter?.getFeedHealthSnapshot('BTCUSDT')).toMatchObject({
      connected: true,
      backfillVerified: true,
      hasCandleGap: false,
      staleReason: null,
    });

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
      },
    });

    try {
      await waitForOpen(ws);
      const messages = createWsQueue(ws);

      ws.send(
        JSON.stringify({
          v: 1,
          op: 'subscribe',
          topics: ['overlays:BTCUSDT:15m', 'signals'],
        }),
      );
      await messages.nextMatching(
        (f) => f.kind === 'snapshot_ref' && f.topic === 'overlays:BTCUSDT:15m',
      );
      await messages.nextMatching((f) => f.kind === 'snapshot_ref' && f.topic === 'signals');

      // Seed 15m base bars + bullish 4h HTF bars into verified storage so MTF confluence aligns BULLISH
      handle.storage.repos.candles.upsertClosedCandles('binance-public', 'BTCUSDT', '15m', base15m);
      handle.storage.repos.candles.upsertClosedCandles(
        'binance-public',
        'BTCUSDT',
        '4h',
        htf4hBars,
      );

      // Emit closed 15m displacement bar 19 on active Binance WS socket (2s later -> within 15s heartbeat)
      clock.advanceBy(2_000);
      sockets[0]?.emitMessage({
        stream: 'btcusdt@kline_15m',
        data: {
          e: 'kline',
          E: clock.nowUtcMs(),
          s: 'BTCUSDT',
          k: {
            t: bar19Open,
            T: bar19Open + step15m - 1,
            s: 'BTCUSDT',
            i: '15m',
            o: '98.90',
            c: '105.40',
            h: '105.60',
            l: '98.85',
            v: '250.00',
            x: true,
          },
        },
      });
      await flushMicrotasks();

      const overlayDelta = await messages.nextMatching(
        (f) => f.kind === 'delta' && f.topic === 'overlays:BTCUSDT:15m',
      );
      expect(overlayDelta.kind).toBe('delta');
      if (overlayDelta.kind === 'delta') {
        const data = overlayDelta.data as {
          provenance: { source: string; isMock: boolean; feedState: string };
          explanationMode: string;
          overlays: Array<{ isPlaceholder: boolean }>;
        };
        expect(data.provenance.source).toBe('binance-public');
        expect(data.provenance.isMock).toBe(false);
        expect(data.provenance.feedState).toBe('HEALTHY');
        expect(data.explanationMode).toBe('DETERMINISTIC_ONLY');
        expect(data.overlays.every((o) => o.isPlaceholder === false)).toBe(true);
      }

      const signalDelta = await messages.nextMatching(
        (f) =>
          f.kind === 'delta' &&
          f.topic === 'signals' &&
          (f.data as { signal?: { grade?: string } }).signal?.grade !== 'SKIP',
      );
      expect(signalDelta.kind).toBe('delta');
      if (signalDelta.kind === 'delta') {
        const data = signalDelta.data as {
          eventType: string;
          provenance: { source: string; isMock: boolean };
          signal: { grade: string; symbol: string; explanationMode: string };
        };
        expect(data.provenance.source).toBe('binance-public');
        expect(data.provenance.isMock).toBe(false);
        expect(data.signal.symbol).toBe('BTCUSDT');
        expect(data.signal.explanationMode).toBe('DETERMINISTIC_ONLY');
        expect(['A+', 'A', 'B']).toContain(data.signal.grade);
      }

      // Query /api/v1/signals?symbol=BTCUSDT&includeSkip=false -> verified Binance signal persisted
      const listRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/signals?symbol=BTCUSDT&includeSkip=false',
        headers: { host: `127.0.0.1:${port}` },
      });
      expect(listRes.statusCode).toBe(200);
      const listBody = listRes.json() as {
        data: { items: Array<{ provider: string; provenance: { isMock: boolean } }> };
      };
      expect(listBody.data.items.length).toBeGreaterThanOrEqual(1);
      expect(listBody.data.items[0]?.provider).toBe('binance-public');
      expect(listBody.data.items[0]?.provenance.isMock).toBe(false);

      await waitForClose(ws);
    } finally {
      await handle.close();
    }
  });
});
