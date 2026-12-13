import { describe, expect, it } from 'vitest';
import type { Candle, Clock, Timeframe } from '@liqora/contracts';
import {
  BinancePublicAdapter,
  BinanceRestKlinesResponseSchema,
  HybridMarketDataRouter,
  MockMarketDataAdapter,
  parseBinanceWsKlineEvent,
  timeframeDurationMs,
  type BinanceWebSocketLike,
  type TimerScheduler,
} from '../index.js';

async function flushMicrotasks(rounds = 32): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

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

interface ScheduledTimer {
  id: number;
  fireAtUtcMs: number;
  callback: () => void;
  cancelled: boolean;
}

class VirtualScheduler implements TimerScheduler {
  readonly #clock: VirtualClock;
  #nextId = 1;
  readonly #timers: ScheduledTimer[] = [];

  constructor(clock: VirtualClock) {
    this.#clock = clock;
  }

  setTimeout(callback: () => void, delayMs: number): unknown {
    const entry: ScheduledTimer = {
      id: this.#nextId++,
      fireAtUtcMs: this.#clock.nowUtcMs() + Math.max(0, delayMs),
      callback,
      cancelled: false,
    };
    this.#timers.push(entry);
    return entry;
  }

  clearTimeout(handle: unknown): void {
    const entry = handle as ScheduledTimer | undefined;
    if (entry) {
      entry.cancelled = true;
    }
  }

  async advanceAndFlush(ms: number): Promise<void> {
    const targetUtcMs = this.#clock.nowUtcMs() + ms;
    while (true) {
      const due = this.#timers
        .filter((t) => !t.cancelled && t.fireAtUtcMs <= targetUtcMs)
        .sort((a, b) => a.fireAtUtcMs - b.fireAtUtcMs);
      const next = due[0];
      if (!next) {
        break;
      }
      next.cancelled = true;
      if (next.fireAtUtcMs > this.#clock.nowUtcMs()) {
        this.#clock.advanceBy(next.fireAtUtcMs - this.#clock.nowUtcMs());
      }
      next.callback();
      await Promise.resolve();
      await Promise.resolve();
    }
    if (targetUtcMs > this.#clock.nowUtcMs()) {
      this.#clock.advanceBy(targetUtcMs - this.#clock.nowUtcMs());
    }
  }
}

class FakeWebSocket implements BinanceWebSocketLike {
  readonly url: string;
  readyState = 0;
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  readonly #listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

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
    this.closeCalls.push({
      ...(code !== undefined ? { code } : {}),
      ...(reason !== undefined ? { reason } : {}),
    });
    this.#emit('close', { code: code ?? 1000, reason: reason ?? '' });
  }

  #emit(type: string, event: unknown): void {
    const listeners = this.#listeners.get(type);
    if (!listeners) {
      return;
    }
    for (const fn of [...listeners]) {
      fn(event);
    }
  }
}

function makeRestTuple(
  openTimeUtcMs: number,
  tf: Timeframe,
  open: string,
  high: string,
  low: string,
  close: string,
  volume = '100.0000',
) {
  const closeTimeUtcMs = openTimeUtcMs + timeframeDurationMs(tf) - 1;
  return [openTimeUtcMs, open, high, low, close, volume, closeTimeUtcMs, '0', 10, '0', '0', '0'];
}

function makeWsKlineFrame(params: {
  symbol: string;
  interval: '15m' | '1h' | '4h' | '1d';
  openTimeUtcMs: number;
  closeTimeUtcMs: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume?: string;
  isClosed: boolean;
  eventTimeUtcMs?: number;
}) {
  return {
    stream: `${params.symbol.toLowerCase()}@kline_${params.interval}`,
    data: {
      e: 'kline' as const,
      E: params.eventTimeUtcMs ?? params.openTimeUtcMs + 1_000,
      s: params.symbol,
      k: {
        t: params.openTimeUtcMs,
        T: params.closeTimeUtcMs,
        s: params.symbol,
        i: params.interval,
        o: params.open,
        c: params.close,
        h: params.high,
        l: params.low,
        v: params.volume ?? '50.0000',
        x: params.isClosed,
      },
    },
  };
}

describe('@liqora/market-data BinancePublicAdapter', () => {
  const step15m = timeframeDurationMs('15m');
  const baseOpenUtcMs = Date.UTC(2026, 11, 13, 10, 0, 0);

  it('validates Binance REST & WS payloads strictly with Zod and rejects malformed shapes', () => {
    const validTuple = makeRestTuple(
      baseOpenUtcMs,
      '15m',
      '94000.00',
      '94200.00',
      '93900.00',
      '94150.00',
    );
    expect(() => BinanceRestKlinesResponseSchema.parse([validTuple])).not.toThrow();

    // high < low rejected
    const badHighLow = makeRestTuple(
      baseOpenUtcMs,
      '15m',
      '94000.00',
      '93000.00',
      '93900.00',
      '93500.00',
    );
    expect(() => BinanceRestKlinesResponseSchema.parse([badHighLow])).toThrow();

    // non-canonical decimal rejected
    const badDecimal = makeRestTuple(
      baseOpenUtcMs,
      '15m',
      'NaN',
      '94200.00',
      '93900.00',
      '94150.00',
    );
    expect(() => BinanceRestKlinesResponseSchema.parse([badDecimal])).toThrow();

    const wsFrame = makeWsKlineFrame({
      symbol: 'BTCUSDT',
      interval: '15m',
      openTimeUtcMs: baseOpenUtcMs,
      closeTimeUtcMs: baseOpenUtcMs + step15m - 1,
      open: '94000.00',
      high: '94300.00',
      low: '93950.00',
      close: '94210.00',
      isClosed: true,
    });
    const parsedWs = parseBinanceWsKlineEvent(wsFrame);
    expect(parsedWs.symbol).toBe('BTCUSDT');
    expect(parsedWs.tf).toBe('15m');
    expect(parsedWs.candle.isClosed).toBe(true);
    expect(parsedWs.candle.closeTimeUtcMs).toBe(baseOpenUtcMs + step15m);

    // Invalid interval rejected
    expect(() =>
      parseBinanceWsKlineEvent({
        e: 'kline',
        E: baseOpenUtcMs,
        s: 'BTCUSDT',
        k: { ...wsFrame.data.k, i: '3m' },
      }),
    ).toThrow();
  });

  it('enforces the 75% API weight throttler on background backfills while preserving critical gap recovery', async () => {
    const clock = new VirtualClock(baseOpenUtcMs + step15m + 1_000);
    const scheduler = new VirtualScheduler(clock);
    const requestedUrls: string[] = [];

    let callIndex = 0;
    const fetchFn = async (url: string): Promise<Response> => {
      requestedUrls.push(url);
      callIndex += 1;
      const body = url.includes('/api/v3/time')
        ? { serverTime: clock.nowUtcMs() }
        : [makeRestTuple(baseOpenUtcMs, '15m', '94000.00', '94100.00', '93900.00', '94050.00')];

      // First & second calls inside same 1m window report >= 75% weight (780, 781); after 60s reset, returns 120
      const weightHeader = callIndex <= 2 ? String(779 + callIndex) : '120';
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-mbx-used-weight-1m': weightHeader,
        },
      });
    };

    const adapter = new BinancePublicAdapter({
      symbols: ['BTCUSDT'],
      clock,
      scheduler,
      fetchFn,
      weightLimit1m: 1000,
      autoConnect: false,
    });

    // Call 1 returns 780 / 1000 (78% >= 75%)
    const first = await adapter.getHistory('BTCUSDT', '15m', {
      fromUtcMs: baseOpenUtcMs,
      toUtcMs: baseOpenUtcMs + step15m,
    });
    expect(first).toHaveLength(1);
    expect(adapter.getRateLimitState().backgroundPaused).toBe(true);
    expect(adapter.getRateLimitState().utilizationPct).toBe(78);

    // Non-critical background backfill must pause/queue instead of hitting fetch immediately
    let secondResolved = false;
    const secondPromise = adapter
      .getHistory('BTCUSDT', '15m', {
        fromUtcMs: baseOpenUtcMs,
        toUtcMs: baseOpenUtcMs + step15m,
      })
      .then((res) => {
        secondResolved = true;
        return res;
      });

    await Promise.resolve();
    expect(secondResolved).toBe(false);
    expect(adapter.getRateLimitState().queuedBackgroundCount).toBe(1);
    expect(requestedUrls).toHaveLength(1);

    // Critical priority check (/api/v3/time) still executes immediately under 75% headroom guard
    const drift = await adapter.checkClockDrift();
    expect(drift.status).toBe('OK');
    expect(requestedUrls).toHaveLength(2);

    // Advance virtual clock by 60s -> 1m window resets -> queued background backfill drains
    await scheduler.advanceAndFlush(60_000);
    const second = await secondPromise;
    expect(secondResolved).toBe(true);
    expect(second).toHaveLength(1);
    expect(adapter.getRateLimitState().backgroundPaused).toBe(false);

    await adapter.close();
  });

  it('performs proactive 23h WebSocket reconnect with handoff backfill and zero duplicate/dropped candles', async () => {
    const t0 = baseOpenUtcMs;
    const t1 = t0 + step15m;
    const clock = new VirtualClock(t1 + 2_000);
    const scheduler = new VirtualScheduler(clock);
    const sockets: FakeWebSocket[] = [];
    const persistedClosed: Candle[] = [];
    const emittedClosed: Candle[] = [];
    const restCalls: string[] = [];

    const fetchFn = async (url: string): Promise<Response> => {
      restCalls.push(url);
      const now = clock.nowUtcMs();
      const bars = [makeRestTuple(t0, '15m', '94000.00', '94100.00', '93950.00', '94050.00')];
      if (now >= t1 + step15m) {
        bars.push(makeRestTuple(t1, '15m', '94050.00', '94200.00', '94010.00', '94180.00'));
      }
      return new Response(JSON.stringify(bars), {
        status: 200,
        headers: { 'x-mbx-used-weight-1m': '10' },
      });
    };

    const wsFactory = (url: string): BinanceWebSocketLike => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      queueMicrotask(() => {
        ws.emitOpen();
      });
      return ws;
    };

    const adapter = new BinancePublicAdapter({
      symbols: ['BTCUSDT'],
      streamTimeframes: ['15m'],
      clock,
      scheduler,
      fetchFn,
      wsFactory,
      proactiveReconnectMs: 23 * 60 * 60 * 1000,
      staleSilenceThresholdMs: 25 * 60 * 60 * 1000,
      staleCandleBoundaryGraceMs: 25 * 60 * 60 * 1000,
      onClosedCandle: (_sym, _tf, candle) => {
        persistedClosed.push(candle);
      },
    });

    // Boot state starts fail-closed STALE before connect
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('STALE');

    await adapter.subscribeCandles('BTCUSDT', '15m', (candle) => {
      if (candle.isClosed) {
        emittedClosed.push(candle);
      }
    });

    expect(sockets).toHaveLength(1);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');
    expect(persistedClosed.map((c) => c.openTimeUtcMs)).toEqual([t0]);

    // Advance virtual time across t1 close + 23h proactive rotation boundary
    clock.advanceBy(step15m);
    await scheduler.advanceAndFlush(23 * 60 * 60 * 1000 - step15m);
    await flushMicrotasks();

    expect(adapter.proactiveRotationCount).toBe(1);
    expect(sockets).toHaveLength(2);
    expect(sockets[0]?.closeCalls).toEqual([{ code: 1000, reason: 'proactive-23h-rotation' }]);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    // t1 was recovered cleanly during handoff without duplicating t0
    expect(persistedClosed.map((c) => c.openTimeUtcMs)).toEqual([t0, t1]);
    expect(emittedClosed.map((c) => c.openTimeUtcMs)).toEqual([t0, t1]);

    // Sending duplicate t1 on new WS must be deduplicated cleanly
    sockets[1]?.emitMessage(
      makeWsKlineFrame({
        symbol: 'BTCUSDT',
        interval: '15m',
        openTimeUtcMs: t1,
        closeTimeUtcMs: t1 + step15m - 1,
        open: '94050.00',
        high: '94200.00',
        low: '94010.00',
        close: '94180.00',
        isClosed: true,
        eventTimeUtcMs: clock.nowUtcMs(),
      }),
    );
    await Promise.resolve();
    expect(persistedClosed.map((c) => c.openTimeUtcMs)).toEqual([t0, t1]);
    expect(restCalls.length).toBeGreaterThanOrEqual(2);

    await adapter.close();
  });

  it('detects WS sequence gaps, triggers REST backfill, and restores HEALTHY without missing bars', async () => {
    const t0 = baseOpenUtcMs;
    const t1 = t0 + step15m;
    const t2 = t0 + 2 * step15m;
    const t3 = t0 + 3 * step15m;

    const clock = new VirtualClock(t0 + step15m + 1_000);
    const scheduler = new VirtualScheduler(clock);
    const sockets: FakeWebSocket[] = [];
    const closedOrder: number[] = [];

    const fetchFn = async (url: string): Promise<Response> => {
      const parsedUrl = new URL(url);
      const startTime = Number(parsedUrl.searchParams.get('startTime') ?? '0');
      const endTime = Number(parsedUrl.searchParams.get('endTime') ?? '0');

      const allBars = [
        makeRestTuple(t0, '15m', '94000.00', '94100.00', '93950.00', '94050.00'),
        makeRestTuple(t1, '15m', '94050.00', '94150.00', '94000.00', '94120.00'),
        makeRestTuple(t2, '15m', '94120.00', '94250.00', '94100.00', '94210.00'),
      ];
      const filtered = allBars.filter((b) => Number(b[0]) >= startTime && Number(b[0]) <= endTime);
      return new Response(JSON.stringify(filtered), {
        status: 200,
        headers: { 'x-mbx-used-weight-1m': '15' },
      });
    };

    const wsFactory = (url: string): BinanceWebSocketLike => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      queueMicrotask(() => ws.emitOpen());
      return ws;
    };

    const adapter = new BinancePublicAdapter({
      symbols: ['BTCUSDT'],
      streamTimeframes: ['15m'],
      clock,
      scheduler,
      fetchFn,
      wsFactory,
    });

    await adapter.subscribeCandles('BTCUSDT', '15m', (candle) => {
      if (candle.isClosed) {
        closedOrder.push(candle.openTimeUtcMs);
      }
    });
    expect(closedOrder).toEqual([t0]);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    // Advance clock to t3 close and deliver WS t3 while skipping t1 and t2 -> triggers gap backfill
    clock.advanceBy(3 * step15m);
    sockets[0]?.emitMessage(
      makeWsKlineFrame({
        symbol: 'BTCUSDT',
        interval: '15m',
        openTimeUtcMs: t3,
        closeTimeUtcMs: t3 + step15m - 1,
        open: '94210.00',
        high: '94400.00',
        low: '94190.00',
        close: '94350.00',
        isClosed: true,
        eventTimeUtcMs: clock.nowUtcMs(),
      }),
    );

    await flushMicrotasks();

    expect(closedOrder).toEqual([t0, t1, t2, t3]);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    // Silence > 15s trips feedState to STALE automatically
    clock.advanceBy(16_000);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('STALE');

    await adapter.close();
  });

  it('routes BTCUSDT/ETHUSDT/SOLUSDT to binance-public and XAUUSD/EURUSD/NAS100 to mock-seeded', async () => {
    const clock = new VirtualClock(baseOpenUtcMs + step15m + 1_000);
    const scheduler = new VirtualScheduler(clock);

    const fetchFn = async (): Promise<Response> =>
      new Response(
        JSON.stringify([
          makeRestTuple(baseOpenUtcMs, '15m', '94000.00', '94100.00', '93950.00', '94050.00'),
        ]),
        { status: 200, headers: { 'x-mbx-used-weight-1m': '5' } },
      );

    const wsFactory = (url: string): BinanceWebSocketLike => {
      const ws = new FakeWebSocket(url);
      queueMicrotask(() => ws.emitOpen());
      return ws;
    };

    const mockAdapter = new MockMarketDataAdapter({ scenario: 'normal', clock });
    const binanceAdapter = new BinancePublicAdapter({
      clock,
      scheduler,
      fetchFn,
      wsFactory,
      autoConnect: false,
    });
    const router = new HybridMarketDataRouter({
      mockAdapter,
      binanceAdapter,
      binanceEnabled: true,
    });

    await binanceAdapter.connect();

    const btcProv = router.getProvenance('BTCUSDT');
    const ethProv = router.getProvenance('ETHUSDT');
    const solProv = router.getProvenance('SOLUSDT');
    const xauProv = router.getProvenance('XAUUSD');
    const eurProv = router.getProvenance('EURUSD');
    const nasProv = router.getProvenance('NAS100');

    expect(btcProv.source).toBe('binance-public');
    expect(btcProv.isMock).toBe(false);
    expect(btcProv.feedState).toBe('HEALTHY');
    expect(ethProv.source).toBe('binance-public');
    expect(solProv.source).toBe('binance-public');

    expect(xauProv.source).toBe('mock-seeded');
    expect(xauProv.isMock).toBe(true);
    expect(eurProv.source).toBe('mock-seeded');
    expect(eurProv.isMock).toBe(true);
    expect(nasProv.source).toBe('mock-seeded');
    expect(nasProv.isMock).toBe(true);

    await router.close();
  });

  it('handles HTTP 429 Retry-After, exchangeInfo sync, and clock-drift thresholds deterministically', async () => {
    const clockMs = baseOpenUtcMs + step15m + 1_000;
    const clock = new VirtualClock(clockMs);
    const scheduler = new VirtualScheduler(clock);
    let serverTimeOffsetMs = 0;
    let klinesAttempts = 0;

    const fetchFn = async (url: string): Promise<Response> => {
      if (url.includes('/api/v3/time')) {
        return new Response(JSON.stringify({ serverTime: clock.nowUtcMs() + serverTimeOffsetMs }), {
          status: 200,
          headers: { 'x-mbx-used-weight-1m': '10' },
        });
      }
      if (url.includes('/api/v3/exchangeInfo')) {
        return new Response(
          JSON.stringify({
            symbols: [
              {
                symbol: 'BTCUSDT',
                status: 'TRADING',
                filters: [
                  { filterType: 'PRICE_FILTER', tickSize: '0.01000000' },
                  { filterType: 'LOT_SIZE', stepSize: '0.00001000' },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'x-mbx-used-weight-1m': '20' } },
        );
      }
      klinesAttempts += 1;
      if (klinesAttempts === 1) {
        return new Response(JSON.stringify({ msg: 'rate limited' }), {
          status: 429,
          headers: { 'retry-after': '5', 'x-mbx-used-weight-1m': '100' },
        });
      }
      return new Response(
        JSON.stringify([
          makeRestTuple(baseOpenUtcMs, '15m', '94000.00', '94100.00', '93950.00', '94050.00'),
        ]),
        { status: 200, headers: { 'x-mbx-used-weight-1m': '25' } },
      );
    };

    const adapter = new BinancePublicAdapter({
      symbols: ['BTCUSDT'],
      clock,
      scheduler,
      fetchFn,
      autoConnect: false,
    });

    // Sync exchangeInfo filters -> canonical priceScale & qtyScale
    const instruments = await adapter.syncInstruments();
    expect(instruments).toHaveLength(1);
    expect(instruments[0]?.priceScale).toBe(2);
    expect(instruments[0]?.qtyScale).toBe(5);
    expect(instruments[0]?.sessionProfile).toBe('CRYPTO_24_7');

    // Clock-drift thresholds: <=1000 OK, >1000 DEGRADED, >1500 BLOCKED
    serverTimeOffsetMs = 500;
    expect((await adapter.checkClockDrift()).status).toBe('OK');
    serverTimeOffsetMs = 1_200;
    expect((await adapter.checkClockDrift()).status).toBe('DEGRADED');
    serverTimeOffsetMs = 1_800;
    expect((await adapter.checkClockDrift()).status).toBe('BLOCKED');

    // HTTP 429 Retry-After=5s waits via virtual scheduler (zero real sleep) then succeeds
    const historyPromise = adapter.getHistory('BTCUSDT', '15m', {
      fromUtcMs: baseOpenUtcMs,
      toUtcMs: baseOpenUtcMs + step15m,
    });
    await flushMicrotasks();
    expect(klinesAttempts).toBe(1);

    await scheduler.advanceAndFlush(5_000);
    const candles = await historyPromise;
    expect(klinesAttempts).toBe(2);
    expect(candles).toHaveLength(1);

    await adapter.close();
  });

  it('emits onFeedHealthChange for heartbeat timeout -> auto-recovery and WS disconnect -> reconnect backfill', async () => {
    const t0 = baseOpenUtcMs;
    const t1 = t0 + step15m;
    const clock = new VirtualClock(t1 + 1_000);
    const scheduler = new VirtualScheduler(clock);
    const sockets: FakeWebSocket[] = [];
    const transitions: Array<{ symbol: string; feedState: string }> = [];

    const fetchFn = async (): Promise<Response> =>
      new Response(
        JSON.stringify([makeRestTuple(t0, '15m', '94000.00', '94100.00', '93950.00', '94050.00')]),
        { status: 200, headers: { 'x-mbx-used-weight-1m': '10' } },
      );

    const wsFactory = (url: string): BinanceWebSocketLike => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      queueMicrotask(() => ws.emitOpen());
      return ws;
    };

    const adapter = new BinancePublicAdapter({
      symbols: ['BTCUSDT'],
      streamTimeframes: ['15m'],
      clock,
      scheduler,
      fetchFn,
      wsFactory,
      staleSilenceThresholdMs: 15_000,
      staleCandleBoundaryGraceMs: 5_000,
      onFeedHealthChange: (symbol, prov) => {
        transitions.push({ symbol, feedState: prov.feedState });
      },
    });

    await adapter.subscribeCandles('BTCUSDT', '15m', () => {});
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');
    expect(adapter.getLastBackfillUtcMs()).toBe(clock.nowUtcMs());

    // Advance virtual scheduler past 15s silence deadline -> automatic STALE transition event
    await scheduler.advanceAndFlush(15_100);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('STALE');
    expect(transitions.at(-1)).toEqual({ symbol: 'BTCUSDT', feedState: 'STALE' });

    // Fresh forming tick arrives -> auto-recovers back to HEALTHY
    sockets[0]?.emitMessage(
      makeWsKlineFrame({
        symbol: 'BTCUSDT',
        interval: '15m',
        openTimeUtcMs: t1,
        closeTimeUtcMs: t1 + step15m - 1,
        open: '94050.00',
        high: '94120.00',
        low: '94020.00',
        close: '94100.00',
        isClosed: false,
        eventTimeUtcMs: clock.nowUtcMs(),
      }),
    );
    await flushMicrotasks();
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');
    expect(transitions.at(-1)).toEqual({ symbol: 'BTCUSDT', feedState: 'HEALTHY' });

    // Unexpected WS disconnect -> trips STALE; exponential reconnect + backfill -> recovers HEALTHY
    sockets[0]?.emitUnexpectedClose();
    await flushMicrotasks();
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('STALE');

    await scheduler.advanceAndFlush(1_000);
    await flushMicrotasks();
    expect(sockets).toHaveLength(2);
    expect(adapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    await adapter.close();
  });
});
