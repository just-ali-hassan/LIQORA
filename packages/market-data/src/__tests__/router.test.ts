import { describe, expect, it, vi } from 'vitest';
import type { Candle, DataProvenance, Timeframe } from '@liqora/contracts';
import {
  HybridMarketDataRouter,
  MockMarketDataAdapter,
  STARTER_WATCHLIST_SYMBOLS,
  type MarketDataAdapter,
} from '../index.js';

function createStubFxAdapter(
  id: string,
  options: { feedState?: 'HEALTHY' | 'MARKET_CLOSED' | 'STALE'; closed?: { value: boolean } } = {},
): MarketDataAdapter {
  const feedState = options.feedState ?? 'HEALTHY';
  const supported = ['XAUUSD', 'EURUSD', 'NAS100'] as const;
  const asOfUtcMs = Date.UTC(2026, 11, 13, 12, 0, 0);

  return {
    id,
    provenance: 'VERIFIED',
    supportedSymbols: supported,
    capabilities: {
      supportedTimeframes: ['15m', '1h', '4h', '1D'],
      supportsLiveStream: true,
      hasScheduledClosures: true,
    },
    supportsSymbol(symbol: string): boolean {
      return (supported as readonly string[]).includes(symbol.toUpperCase());
    },
    async getHistory(): Promise<Candle[]> {
      return [];
    },
    async subscribeCandles(
      _symbol: string,
      _tf: Timeframe,
      _onCandle: (candle: Candle, provenance: DataProvenance) => void,
    ) {
      return () => {};
    },
    getSessionCalendar(symbol: string) {
      return {
        symbol: symbol.toUpperCase(),
        sessionProfile: symbol.toUpperCase() === 'NAS100' ? 'CME_INDEX' : 'FX_NY_5PM',
        hasScheduledClosures: true,
        isMarketOpen: () => feedState !== 'MARKET_CLOSED',
        nextOpenUtcMs: () => (feedState === 'MARKET_CLOSED' ? asOfUtcMs + 3_600_000 : null),
      };
    },
    getProvenance(): DataProvenance {
      return {
        source: id,
        isMock: false,
        feedState,
        asOfUtcMs,
      };
    },
    getLatestQuote(symbol: string) {
      return {
        lastPrice: symbol.toUpperCase() === 'EURUSD' ? '1.05500' : '2655.00',
        change24hPct: 0.25,
        provenance: {
          source: id,
          isMock: false,
          feedState,
          asOfUtcMs,
        },
      };
    },
    getLastBackfillUtcMs() {
      return asOfUtcMs;
    },
    getTransportHealth() {
      return {
        connected: feedState !== 'STALE',
        lastHeartbeatUtc: asOfUtcMs,
      };
    },
    async close(): Promise<void> {
      if (options.closed) {
        options.closed.value = true;
      }
    },
  };
}

describe('@liqora/market-data HybridMarketDataRouter', () => {
  const fixedNowUtcMs = Date.UTC(2026, 11, 13, 12, 0, 0);

  it('keeps XAUUSD, EURUSD, and NAS100 explicitly on MockMarketDataAdapter in Phase 2 baseline', async () => {
    const mockAdapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    const router = new HybridMarketDataRouter({
      mockAdapter,
      binanceEnabled: false,
    });

    for (const symbol of STARTER_WATCHLIST_SYMBOLS) {
      expect(router.resolveProviderId(symbol)).toBe('mock-seeded');
      const prov = router.getProvenance(symbol);
      expect(prov.source).toBe('mock-seeded');
      expect(prov.isMock).toBe(true);
    }

    const providers = router.listProviders(STARTER_WATCHLIST_SYMBOLS);
    expect(providers).toHaveLength(1);
    expect(providers[0]?.id).toBe('mock-seeded');
    expect(providers[0]?.symbols).toEqual([...STARTER_WATCHLIST_SYMBOLS]);

    await router.close();
  });

  it('allows a future FX/Metals/Index adapter to drop into additionalAdapters without refactoring', async () => {
    const mockAdapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    const fxClosed = { value: false };
    const fxAdapter = createStubFxAdapter('exness-mt5', {
      feedState: 'MARKET_CLOSED',
      closed: fxClosed,
    });
    const closeSpy = vi.spyOn(fxAdapter, 'close');

    const router = new HybridMarketDataRouter({
      mockAdapter,
      binanceEnabled: false,
      additionalAdapters: [
        {
          adapter: fxAdapter,
          enabled: true,
        },
      ],
    });

    expect(router.id).toBe('hybrid-router');
    expect(router.provenance).toBe('VERIFIED');
    expect(router.resolveProviderId('XAUUSD')).toBe('exness-mt5');
    expect(router.resolveProviderId('EURUSD')).toBe('exness-mt5');
    expect(router.resolveProviderId('NAS100')).toBe('exness-mt5');
    expect(router.resolveProviderId('BTCUSDT')).toBe('mock-seeded');

    expect(router.getProvenance('XAUUSD')).toMatchObject({
      source: 'exness-mt5',
      isMock: false,
      feedState: 'MARKET_CLOSED',
    });
    expect(router.getSessionCalendar('XAUUSD').isMarketOpen(fixedNowUtcMs)).toBe(false);
    expect(router.getLatestQuote('EURUSD').lastPrice).toBe('1.05500');

    const providers = router.listProviders(STARTER_WATCHLIST_SYMBOLS);
    expect(providers).toHaveLength(2);
    expect(providers.find((p) => p.id === 'mock-seeded')?.symbols).toEqual([
      'BTCUSDT',
      'ETHUSDT',
      'SOLUSDT',
    ]);
    expect(providers.find((p) => p.id === 'exness-mt5')).toMatchObject({
      id: 'exness-mt5',
      provenance: 'VERIFIED',
      feedState: 'MARKET_CLOSED',
      configured: true,
      symbols: ['XAUUSD', 'EURUSD', 'NAS100'],
    });
    expect(router.getTransportHealth().connected).toBe(true);

    await router.close();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(fxClosed.value).toBe(true);
  });

  it('falls back to mock-seeded when an additional FX adapter is registered but disabled', async () => {
    const mockAdapter = new MockMarketDataAdapter({
      scenario: 'normal',
      clock: { nowUtcMs: () => fixedNowUtcMs },
    });
    const fxAdapter = createStubFxAdapter('exness-mt5', { feedState: 'HEALTHY' });

    const router = new HybridMarketDataRouter({
      mockAdapter,
      binanceEnabled: false,
      additionalAdapters: [
        {
          adapter: fxAdapter,
          enabled: false,
          symbols: ['XAUUSD', 'EURUSD', 'NAS100'],
        },
      ],
    });

    expect(router.id).toBe('mock-seeded');
    expect(router.provenance).toBe('MOCK');
    expect(router.resolveProviderId('XAUUSD')).toBe('mock-seeded');
    expect(router.getProvenance('XAUUSD').isMock).toBe(true);

    const providers = router.listProviders(STARTER_WATCHLIST_SYMBOLS);
    expect(providers.find((p) => p.id === 'exness-mt5')).toMatchObject({
      id: 'exness-mt5',
      configured: false,
      feedState: 'STALE',
    });

    await router.close();
  });
});
