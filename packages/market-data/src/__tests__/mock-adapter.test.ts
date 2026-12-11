import { describe, expect, it } from 'vitest';
import { MockMarketDataAdapter, STARTER_WATCHLIST_SYMBOLS, aggregate15mCandles } from '../index.js';

describe('@liqora/market-data MockMarketDataAdapter', () => {
  const fixedNowUtcMs = Date.UTC(2026, 11, 11, 18, 0, 0);

  it('covers all 6 starter watchlist symbols with mandatory mock provenance', async () => {
    const adapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });

    expect(adapter.id).toBe('mock-seeded');
    expect(adapter.provenance).toBe('MOCK');
    expect(STARTER_WATCHLIST_SYMBOLS).toEqual([
      'BTCUSDT',
      'ETHUSDT',
      'SOLUSDT',
      'XAUUSD',
      'EURUSD',
      'NAS100',
    ]);

    for (const symbol of STARTER_WATCHLIST_SYMBOLS) {
      const candles = await adapter.getHistory(symbol, '15m', {
        fromUtcMs: fixedNowUtcMs - 24 * 60 * 60 * 1000,
        toUtcMs: fixedNowUtcMs,
      });
      expect(candles.length).toBeGreaterThan(0);
      const prov = adapter.getProvenance(symbol);
      expect(prov.source).toBe('mock-seeded');
      expect(prov.isMock).toBe(true);
      expect(prov.feedState).toBe('HEALTHY');
    }

    await adapter.close();
  });

  it('produces identical deterministic series across two adapter instances with same clock', async () => {
    const a1 = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    const a2 = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });

    const c1 = await a1.getHistory('BTCUSDT', '15m', {
      fromUtcMs: fixedNowUtcMs - 12 * 60 * 60 * 1000,
      toUtcMs: fixedNowUtcMs,
      limit: 48,
    });
    const c2 = await a2.getHistory('BTCUSDT', '15m', {
      fromUtcMs: fixedNowUtcMs - 12 * 60 * 60 * 1000,
      toUtcMs: fixedNowUtcMs,
      limit: 48,
    });

    expect(c1).toEqual(c2);
    await a1.close();
    await a2.close();
  });

  it('mathematically rolls up 1h, 4h, and 1D candles from the exact 15m base series', async () => {
    const adapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });

    const fromUtcMs = Date.UTC(2026, 11, 9, 0, 0, 0);
    const toUtcMs = Date.UTC(2026, 11, 11, 0, 0, 0);

    const base15m = await adapter.getHistory('BTCUSDT', '15m', { fromUtcMs, toUtcMs, limit: 1000 });
    const h1 = await adapter.getHistory('BTCUSDT', '1h', { fromUtcMs, toUtcMs, limit: 1000 });
    const h4 = await adapter.getHistory('BTCUSDT', '4h', { fromUtcMs, toUtcMs, limit: 1000 });
    const d1 = await adapter.getHistory('BTCUSDT', '1D', { fromUtcMs, toUtcMs, limit: 1000 });

    const expectedH1 = aggregate15mCandles(base15m, '1h', 2);
    const expectedH4 = aggregate15mCandles(base15m, '4h', 2);
    const expectedD1 = aggregate15mCandles(base15m, '1D', 2);

    expect(h1).toEqual(expectedH1);
    expect(h4).toEqual(expectedH4);
    expect(d1).toEqual(expectedD1);
    expect(h1.length).toBeGreaterThan(0);
    expect(h4.length).toBeGreaterThan(0);
    expect(d1.length).toBeGreaterThan(0);

    // Check first 1h bar strictly equals rollup of its 4 constituent 15m bars
    const first4 = base15m.slice(0, 4);
    expect(first4).toHaveLength(4);
    const first1h = h1[0];
    expect(first1h).toBeDefined();
    expect(first1h?.open).toBe(first4[0]?.open);
    expect(first1h?.close).toBe(first4[3]?.close);

    const maxHigh = Math.max(...first4.map((c) => Number(c.high)));
    const minLow = Math.min(...first4.map((c) => Number(c.low)));
    expect(Number(first1h?.high)).toBeCloseTo(maxHigh, 2);
    expect(Number(first1h?.low)).toBeCloseTo(minLow, 2);

    await adapter.close();
  });

  it('supports injectable MOCK_SCENARIO modes: liquidity_sweep, stale_dropout, market_closed', async () => {
    const sweepAdapter = new MockMarketDataAdapter({
      scenario: 'liquidity_sweep',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    const sweepCandles = await sweepAdapter.getHistory('EURUSD', '15m', {
      fromUtcMs: fixedNowUtcMs - 10 * 60 * 60 * 1000,
      toUtcMs: fixedNowUtcMs,
    });
    const normalAdapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    const normalCandles = await normalAdapter.getHistory('EURUSD', '15m', {
      fromUtcMs: fixedNowUtcMs - 10 * 60 * 60 * 1000,
      toUtcMs: fixedNowUtcMs,
    });
    expect(sweepCandles).not.toEqual(normalCandles);

    const staleAdapter = new MockMarketDataAdapter({
      scenario: 'stale_dropout',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    expect(staleAdapter.getProvenance('BTCUSDT').feedState).toBe('STALE');
    expect(staleAdapter.getTransportHealth().connected).toBe(false);

    const closedAdapter = new MockMarketDataAdapter({
      scenario: 'market_closed',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    // Scheduled closure symbols transition to MARKET_CLOSED while 24/7 crypto remains HEALTHY
    expect(closedAdapter.getProvenance('XAUUSD').feedState).toBe('MARKET_CLOSED');
    expect(closedAdapter.getProvenance('EURUSD').feedState).toBe('MARKET_CLOSED');
    expect(closedAdapter.getProvenance('NAS100').feedState).toBe('MARKET_CLOSED');
    expect(closedAdapter.getProvenance('BTCUSDT').feedState).toBe('HEALTHY');

    await sweepAdapter.close();
    await normalAdapter.close();
    await staleAdapter.close();
    await closedAdapter.close();
  });

  it('emits live mock ticks to subscribers and preserves virtual clock timestamps', async () => {
    let nowUtcMs = Date.UTC(2026, 11, 11, 18, 5, 0);
    const adapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => nowUtcMs },
    });

    const received: Array<{ openTimeUtcMs: number; close: string; isClosed: boolean }> = [];
    const unsubscribe = await adapter.subscribeCandles('BTCUSDT', '15m', (candle) => {
      received.push({
        openTimeUtcMs: candle.openTimeUtcMs,
        close: candle.close,
        isClosed: candle.isClosed,
      });
    });

    nowUtcMs += 5_000;
    adapter.emitMockTick();
    nowUtcMs += 5_000;
    adapter.emitMockTick();

    expect(received).toHaveLength(2);
    expect(received[0]?.isClosed).toBe(false);
    expect(adapter.getProvenance('BTCUSDT').asOfUtcMs).toBe(nowUtcMs);

    unsubscribe();
    await adapter.close();
  });
});
