import WebSocket from 'ws';
import { describe, expect, it } from 'vitest';
import {
  WsServerFrameSchema,
  type Clock,
  type Timeframe,
  type WsServerFrame,
} from '@liqora/contracts';
import {
  timeframeDurationMs,
  type BinanceWebSocketLike,
  type TimerScheduler,
} from '@liqora/market-data';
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

  emitUnexpectedClose(): void {
    this.readyState = 3;
    this.#emit('close', { code: 1006 });
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.#emit('close', { code: code ?? 1000, reason: reason ?? '' });
  }

  #emit(type: string, event: unknown): void {
    const set = this.#listeners.get(type);
    if (!set) {
      return;
    }
    for (const fn of [...set]) {
      fn(event);
    }
  }
}

async function flushMicrotasks(rounds = 32): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function makeRestTuple(
  openTimeUtcMs: number,
  tf: Timeframe,
  open: string,
  high: string,
  low: string,
  close: string,
  volume = '120.5000',
) {
  return [
    openTimeUtcMs,
    open,
    high,
    low,
    close,
    volume,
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

describe('apps/backend Phase 2A Hybrid BinancePublicAdapter integration', () => {
  const step15m = timeframeDurationMs('15m');
  const t0 = Date.UTC(2026, 11, 13, 10, 0, 0);
  const t1 = t0 + step15m;
  const t2 = t0 + 2 * step15m;
  const t3 = t0 + 3 * step15m;

  it('serves mixed provenance (BTCUSDT=binance-public, XAUUSD=mock-seeded), persists closed candles, and streams /ws deltas', async () => {
    const clock = new VirtualClock(t3 + 1_000);
    const scheduler = new NoopVirtualScheduler();
    const sockets: FakeBinanceWs[] = [];
    let failRest = false;

    const fetchFn = async (url: string): Promise<Response> => {
      if (failRest) {
        return new Response(JSON.stringify({ msg: 'upstream down' }), { status: 503 });
      }
      const parsedUrl = new URL(url);
      const tf = (parsedUrl.searchParams.get('interval') ?? '15m') as Timeframe;
      const effectiveTf: Timeframe = tf === ('1d' as Timeframe) ? '1D' : tf;
      const bars =
        effectiveTf === '15m'
          ? [
              makeRestTuple(t0, '15m', '94000.00', '94100.00', '93950.00', '94050.00'),
              makeRestTuple(t1, '15m', '94050.00', '94200.00', '94000.00', '94150.00'),
              makeRestTuple(t2, '15m', '94150.00', '94300.00', '94100.00', '94250.00'),
            ]
          : [makeRestTuple(t0, effectiveTf, '94000.00', '94300.00', '93950.00', '94250.00')];

      return new Response(JSON.stringify(bars), {
        status: 200,
        headers: { 'x-mbx-used-weight-1m': '15' },
      });
    };

    const wsFactory = (): BinanceWebSocketLike => {
      const ws = new FakeBinanceWs();
      sockets.push(ws);
      queueMicrotask(() => ws.emitOpen());
      return ws;
    };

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
        fetchFn,
        wsFactory,
        scheduler,
      },
    });

    const address = await handle.app.listen({ host: '127.0.0.1', port: 0 });
    const port = new URL(address).port;

    try {
      // 1. Mixed provenance on /api/v1/system/status & /api/v1/watchlist
      const statusRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/status',
        headers: { host: `127.0.0.1:${port}` },
      });
      expect(statusRes.statusCode).toBe(200);
      const statusBody = statusRes.json() as {
        data: {
          feeds: Record<string, { source: string; isMock: boolean; feedState: string }>;
        };
      };
      expect(statusBody.data.feeds['BTCUSDT']).toMatchObject({
        source: 'binance-public',
        isMock: false,
        feedState: 'HEALTHY',
      });
      expect(statusBody.data.feeds['ETHUSDT']?.source).toBe('binance-public');
      expect(statusBody.data.feeds['SOLUSDT']?.source).toBe('binance-public');
      expect(statusBody.data.feeds['XAUUSD']).toMatchObject({
        source: 'mock-seeded',
        isMock: true,
        feedState: 'HEALTHY',
      });
      expect(statusBody.data.feeds['EURUSD']?.isMock).toBe(true);
      expect(statusBody.data.feeds['NAS100']?.isMock).toBe(true);

      // 2. /api/v1/market/providers + /api/v1/settings expose configured status without secrets
      const providersRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/market/providers',
        headers: { host: `127.0.0.1:${port}` },
      });
      expect(providersRes.statusCode).toBe(200);
      const providersBody = providersRes.json() as {
        data: Array<{ id: string; provenance: string; configured: boolean }>;
      };
      const binanceInfo = providersBody.data.find((p) => p.id === 'binance-public');
      const mockInfo = providersBody.data.find((p) => p.id === 'mock-seeded');
      expect(binanceInfo).toMatchObject({ provenance: 'VERIFIED', configured: true });
      expect(mockInfo).toMatchObject({ provenance: 'MOCK', configured: true });

      const settingsRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/settings',
        headers: { host: `127.0.0.1:${port}` },
      });
      expect(settingsRes.statusCode).toBe(200);
      expect(
        (settingsRes.json() as { data: { providers: { binancePublic: { configured: boolean } } } })
          .data.providers.binancePublic.configured,
      ).toBe(true);

      // 2b. /api/v1/system/health exposes candleCache & Binance throttler headroom diagnostics
      const healthRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/system/health',
        headers: { host: `127.0.0.1:${port}` },
      });
      expect(healthRes.statusCode).toBe(200);
      const healthBody = healthRes.json() as {
        data: {
          candleCache: { totalVerifiedCandles: number; bySymbol: Record<string, number> };
          binanceThrottler: {
            enabled: boolean;
            connected: boolean;
            headroomPct: number;
            lastBackfillUtcMs: number | null;
          };
        };
      };
      expect(healthBody.data.candleCache.totalVerifiedCandles).toBeGreaterThanOrEqual(3);
      expect(healthBody.data.candleCache.bySymbol['BTCUSDT']).toBeGreaterThanOrEqual(3);
      expect(healthBody.data.binanceThrottler.enabled).toBe(true);
      expect(healthBody.data.binanceThrottler.connected).toBe(true);
      expect(healthBody.data.binanceThrottler.headroomPct).toBeGreaterThan(90);
      expect(healthBody.data.binanceThrottler.lastBackfillUtcMs).toBe(clock.nowUtcMs());

      // 2c. /api/v1/watchlist exposes mixed provenance + readyTimeframes
      const watchlistRes = await handle.app.inject({
        method: 'GET',
        url: '/api/v1/watchlist',
        headers: { host: `127.0.0.1:${port}` },
      });
      expect(watchlistRes.statusCode).toBe(200);
      const watchlistBody = watchlistRes.json() as {
        data: Array<{
          symbol: string;
          readyTimeframes?: string[];
          provenance: { isMock: boolean };
        }>;
      };
      const btcWl = watchlistBody.data.find((w) => w.symbol === 'BTCUSDT');
      const xauWl = watchlistBody.data.find((w) => w.symbol === 'XAUUSD');
      expect(btcWl?.provenance.isMock).toBe(false);
      expect(btcWl?.readyTimeframes).toContain('15m');
      expect(xauWl?.provenance.isMock).toBe(true);
      expect(xauWl?.readyTimeframes).toEqual(['15m', '1h', '4h', '1D']);

      // 3. Closed candles persisted in SQLite `candles` for BTCUSDT, never for XAUUSD
      expect(handle.storage.repos.candles.countCandles('binance-public', 'BTCUSDT', '15m')).toBe(3);
      expect(handle.storage.repos.candles.countCandles('binance-public', 'XAUUSD', '15m')).toBe(0);

      // 4. Connect /ws client and observe forming + closed binance-public candle deltas
      const clientWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
        },
      });
      await new Promise<void>((resolve, reject) => {
        clientWs.once('open', () => resolve());
        clientWs.once('error', reject);
      });

      try {
        const queue = createWsQueue(clientWs);
        clientWs.send(
          JSON.stringify({
            v: 1,
            op: 'subscribe',
            topics: ['market:BTCUSDT:15m', 'system_health'],
          }),
        );
        await queue.nextMatching((f) => f.kind === 'snapshot_ref' && f.topic === 'system_health');

        // Emit forming t3 bar -> /ws receives it, SQLite does NOT persist forming bar
        sockets[0]?.emitMessage({
          stream: 'btcusdt@kline_15m',
          data: {
            e: 'kline',
            E: clock.nowUtcMs(),
            s: 'BTCUSDT',
            k: {
              t: t3,
              T: t3 + step15m - 1,
              s: 'BTCUSDT',
              i: '15m',
              o: '94250.00',
              c: '94290.00',
              h: '94310.00',
              l: '94240.00',
              v: '12.5000',
              x: false,
            },
          },
        });
        await flushMicrotasks();

        const formingDelta = await queue.nextMatching(
          (f) => f.kind === 'delta' && f.topic === 'market:BTCUSDT:15m',
        );
        if (formingDelta.kind === 'delta') {
          const payload = formingDelta.data as {
            provenance: { source: string; isMock: boolean };
            candle: { openTimeUtcMs: number; isClosed: boolean };
          };
          expect(payload.provenance.source).toBe('binance-public');
          expect(payload.provenance.isMock).toBe(false);
          expect(payload.candle.openTimeUtcMs).toBe(t3);
          expect(payload.candle.isClosed).toBe(false);
        }
        expect(handle.storage.repos.candles.countCandles('binance-public', 'BTCUSDT', '15m')).toBe(
          3,
        );

        // Emit closed t3 bar -> /ws receives it AND SQLite persists 4th candle
        clock.advanceBy(step15m);
        sockets[0]?.emitMessage({
          stream: 'btcusdt@kline_15m',
          data: {
            e: 'kline',
            E: clock.nowUtcMs(),
            s: 'BTCUSDT',
            k: {
              t: t3,
              T: t3 + step15m - 1,
              s: 'BTCUSDT',
              i: '15m',
              o: '94250.00',
              c: '94420.00',
              h: '94450.00',
              l: '94240.00',
              v: '88.1000',
              x: true,
            },
          },
        });
        await flushMicrotasks();

        const closedDelta = await queue.nextMatching(
          (f) => f.kind === 'delta' && f.topic === 'market:BTCUSDT:15m',
        );
        if (closedDelta.kind === 'delta') {
          const payload = closedDelta.data as {
            candle: { openTimeUtcMs: number; close: string; isClosed: boolean };
          };
          expect(payload.candle.isClosed).toBe(true);
          expect(payload.candle.close).toBe('94420.00');
        }
        expect(handle.storage.repos.candles.countCandles('binance-public', 'BTCUSDT', '15m')).toBe(
          4,
        );

        // 5. Simulate WS unexpected close -> system_health broadcasts DEGRADED / STALE
        sockets[0]?.emitUnexpectedClose();
        await flushMicrotasks();
        const healthDelta = await queue.nextMatching(
          (f) => f.kind === 'delta' && f.topic === 'system_health',
        );
        if (healthDelta.kind === 'delta') {
          const payload = healthDelta.data as {
            status: string;
            feeds: Record<string, { feedState: string }>;
          };
          expect(payload.status).toBe('DEGRADED');
          expect(payload.feeds['BTCUSDT']?.feedState).toBe('STALE');
        }

        // 6. When REST is also down, /api/v1/market/candles serves persisted SQLite candles with STALE provenance
        failRest = true;
        const fallbackRes = await handle.app.inject({
          method: 'GET',
          url: `/api/v1/market/candles?symbol=BTCUSDT&tf=15m&fromUtcMs=${t0}&toUtcMs=${t3}`,
          headers: { host: `127.0.0.1:${port}` },
        });
        expect(fallbackRes.statusCode).toBe(200);
        const fallbackBody = fallbackRes.json() as {
          data: {
            provenance: { source: string; isMock: boolean; feedState: string };
            candles: Array<{ openTimeUtcMs: number }>;
          };
        };
        expect(fallbackBody.data.provenance).toMatchObject({
          source: 'binance-public',
          isMock: false,
          feedState: 'STALE',
        });
        expect(fallbackBody.data.candles.map((c) => c.openTimeUtcMs)).toEqual([t0, t1, t2, t3]);

        // 7. Restore REST & trigger reconnect -> system_health broadcasts OK / HEALTHY auto-recovery
        failRest = false;
        await handle.marketAdapter.binanceAdapter?.connect();
        await flushMicrotasks();
        const recoveredDelta = await queue.nextMatching(
          (f) =>
            f.kind === 'delta' &&
            f.topic === 'system_health' &&
            (f.data as { status?: string }).status === 'OK',
        );
        if (recoveredDelta.kind === 'delta') {
          const payload = recoveredDelta.data as {
            status: string;
            feeds: Record<string, { feedState: string; isMock: boolean; source: string }>;
          };
          expect(payload.status).toBe('OK');
          expect(payload.feeds['BTCUSDT']).toMatchObject({
            source: 'binance-public',
            isMock: false,
            feedState: 'HEALTHY',
          });
          expect(payload.feeds['XAUUSD']).toMatchObject({
            source: 'mock-seeded',
            isMock: true,
            feedState: 'HEALTHY',
          });
        }
      } finally {
        clientWs.close();
      }
    } finally {
      await handle.close();
    }
  });
});
