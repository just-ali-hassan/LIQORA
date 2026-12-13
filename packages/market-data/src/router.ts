import type {
  Candle,
  DataProvenance,
  MarketProviderInfo,
  MockScenario,
  Timeframe,
} from '@liqora/contracts';
import type { BinancePublicAdapter } from './binance-adapter.js';
import type { MockMarketDataAdapter } from './mock-adapter.js';
import type {
  LatestQuote,
  MarketAdapterCapabilities,
  MarketDataAdapter,
  SessionCalendar,
  TimeRangeUtc,
  TransportHealth,
  UnsubscribeFn,
} from './types.js';

export interface HybridMarketDataRouterOptions {
  readonly mockAdapter: MockMarketDataAdapter;
  readonly binanceAdapter?: BinancePublicAdapter;
  readonly binanceEnabled: boolean;
}

/**
 * Routes crypto symbols (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`) to `BinancePublicAdapter`
 * when `binanceEnabled === true`, while routing non-crypto symbols (`XAUUSD`, `EURUSD`, `NAS100`)
 * and offline/test mode cleanly to `MockMarketDataAdapter`.
 * Provenance is preserved strictly per-symbol (`binance-public` vs `mock-seeded`).
 */
export class HybridMarketDataRouter implements MarketDataAdapter {
  readonly #mockAdapter: MockMarketDataAdapter;
  readonly #binanceAdapter: BinancePublicAdapter | undefined;
  readonly #binanceEnabled: boolean;

  constructor(options: HybridMarketDataRouterOptions) {
    this.#mockAdapter = options.mockAdapter;
    this.#binanceAdapter = options.binanceAdapter;
    this.#binanceEnabled = options.binanceEnabled && options.binanceAdapter !== undefined;
  }

  get id(): string {
    return this.#binanceEnabled ? 'hybrid-router' : this.#mockAdapter.id;
  }

  get provenance(): 'MOCK' | 'VERIFIED' {
    return this.#binanceEnabled ? 'VERIFIED' : 'MOCK';
  }

  get capabilities(): MarketAdapterCapabilities {
    return this.#mockAdapter.capabilities;
  }

  get mockAdapter(): MockMarketDataAdapter {
    return this.#mockAdapter;
  }

  get binanceAdapter(): BinancePublicAdapter | undefined {
    return this.#binanceAdapter;
  }

  get isBinanceEnabled(): boolean {
    return this.#binanceEnabled;
  }

  resolveAdapter(symbol: string): MarketDataAdapter {
    const normalized = symbol.toUpperCase();
    if (this.#binanceEnabled && this.#binanceAdapter?.supportsSymbol(normalized)) {
      return this.#binanceAdapter;
    }
    return this.#mockAdapter;
  }

  resolveProviderId(symbol: string): string {
    return this.resolveAdapter(symbol).id;
  }

  getScenario(): MockScenario {
    return this.#mockAdapter.getScenario();
  }

  setScenario(scenario: MockScenario): void {
    this.#mockAdapter.setScenario(scenario);
  }

  async getHistory(symbol: string, tf: Timeframe, range: TimeRangeUtc): Promise<Candle[]> {
    return this.resolveAdapter(symbol).getHistory(symbol, tf, range);
  }

  async subscribeCandles(
    symbol: string,
    tf: Timeframe,
    onCandle: (candle: Candle, provenance: DataProvenance) => void,
  ): Promise<UnsubscribeFn> {
    return this.resolveAdapter(symbol).subscribeCandles(symbol, tf, onCandle);
  }

  getSessionCalendar(symbol: string): SessionCalendar {
    return this.resolveAdapter(symbol).getSessionCalendar(symbol);
  }

  getProvenance(symbol: string): DataProvenance {
    return this.resolveAdapter(symbol).getProvenance(symbol);
  }

  getLatestQuote(symbol: string): LatestQuote {
    const adapter = this.resolveAdapter(symbol);
    if (adapter.getLatestQuote) {
      return adapter.getLatestQuote(symbol);
    }
    return this.#mockAdapter.getLatestQuote(symbol);
  }

  getTransportHealth(): TransportHealth {
    const mockHealth = this.#mockAdapter.getTransportHealth();
    if (!this.#binanceEnabled || !this.#binanceAdapter) {
      return mockHealth;
    }
    const binanceHealth = this.#binanceAdapter.getTransportHealth();
    return {
      connected: mockHealth.connected && binanceHealth.connected,
      lastHeartbeatUtc: Math.max(mockHealth.lastHeartbeatUtc, binanceHealth.lastHeartbeatUtc),
    };
  }

  listProviders(watchlistSymbols: readonly string[]): MarketProviderInfo[] {
    const providers: MarketProviderInfo[] = [];

    const mockSymbols = watchlistSymbols.filter(
      (sym) => !this.#binanceEnabled || !this.#binanceAdapter?.supportsSymbol(sym),
    );
    const mockStale = mockSymbols.some(
      (sym) => this.#mockAdapter.getProvenance(sym).feedState === 'STALE',
    );
    const mockClosed =
      mockSymbols.length > 0 &&
      mockSymbols.every(
        (sym) => this.#mockAdapter.getProvenance(sym).feedState === 'MARKET_CLOSED',
      );

    providers.push({
      id: this.#mockAdapter.id,
      provenance: this.#mockAdapter.provenance,
      feedState: mockStale ? 'STALE' : mockClosed ? 'MARKET_CLOSED' : 'HEALTHY',
      configured: true,
      symbols: mockSymbols,
      capabilities: {
        supportedTimeframes: [...this.#mockAdapter.capabilities.supportedTimeframes],
        supportsLiveStream: this.#mockAdapter.capabilities.supportsLiveStream,
        hasScheduledClosures: this.#mockAdapter.capabilities.hasScheduledClosures,
      },
    });

    if (this.#binanceAdapter) {
      const binanceSymbols = this.#binanceEnabled
        ? watchlistSymbols.filter((sym) => this.#binanceAdapter?.supportsSymbol(sym))
        : [];
      const anyStale =
        !this.#binanceEnabled ||
        binanceSymbols.some(
          (sym) => this.#binanceAdapter?.getProvenance(sym).feedState === 'STALE',
        );

      const lastBackfillUtcMs = this.#binanceAdapter.getLastBackfillUtcMs();
      providers.push({
        id: this.#binanceAdapter.id,
        provenance: this.#binanceAdapter.provenance,
        feedState: this.#binanceEnabled ? (anyStale ? 'STALE' : 'HEALTHY') : 'STALE',
        configured: this.#binanceEnabled,
        symbols: [...this.#binanceAdapter.supportedSymbols],
        ...(lastBackfillUtcMs !== null ? { lastBackfillUtcMs } : { lastBackfillUtcMs: null }),
        capabilities: {
          supportedTimeframes: [...this.#binanceAdapter.capabilities.supportedTimeframes],
          supportsLiveStream: this.#binanceAdapter.capabilities.supportsLiveStream,
          hasScheduledClosures: this.#binanceAdapter.capabilities.hasScheduledClosures,
        },
      });
    }

    return providers;
  }

  async close(): Promise<void> {
    await this.#mockAdapter.close();
    if (this.#binanceAdapter) {
      await this.#binanceAdapter.close();
    }
  }
}
