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

export interface RegisteredMarketAdapter {
  readonly adapter: MarketDataAdapter;
  readonly enabled: boolean;
  readonly symbols?: readonly string[];
}

export interface HybridMarketDataRouterOptions {
  readonly mockAdapter: MockMarketDataAdapter;
  readonly binanceAdapter?: BinancePublicAdapter;
  readonly binanceEnabled: boolean;
  readonly additionalAdapters?: readonly RegisteredMarketAdapter[];
}

/**
 * Routes crypto symbols (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`) to `BinancePublicAdapter`
 * when `binanceEnabled === true`, routes symbols claimed by enabled `additionalAdapters`
 * (e.g., future FX/Metals/Index adapters) to their respective adapter, and routes
 * remaining symbols or disabled/offline feeds cleanly to `MockMarketDataAdapter`.
 * Provenance is preserved strictly per-symbol (`binance-public` vs `mock-seeded` vs pluggable adapters).
 */
export class HybridMarketDataRouter implements MarketDataAdapter {
  readonly #mockAdapter: MockMarketDataAdapter;
  readonly #binanceAdapter: BinancePublicAdapter | undefined;
  readonly #binanceEnabled: boolean;
  readonly #additionalAdapters: readonly RegisteredMarketAdapter[];

  constructor(options: HybridMarketDataRouterOptions) {
    this.#mockAdapter = options.mockAdapter;
    this.#binanceAdapter = options.binanceAdapter;
    this.#binanceEnabled = options.binanceEnabled && options.binanceAdapter !== undefined;
    this.#additionalAdapters = (options.additionalAdapters ?? []).map((entry) => ({
      adapter: entry.adapter,
      enabled: entry.enabled,
      ...(entry.symbols !== undefined
        ? { symbols: entry.symbols.map((s) => s.toUpperCase()) }
        : {}),
    }));
  }

  get id(): string {
    const hasEnabledAdditional = this.#additionalAdapters.some((entry) => entry.enabled);
    return this.#binanceEnabled || hasEnabledAdditional ? 'hybrid-router' : this.#mockAdapter.id;
  }

  get provenance(): 'MOCK' | 'VERIFIED' {
    const hasVerifiedAdditional = this.#additionalAdapters.some(
      (entry) => entry.enabled && entry.adapter.provenance === 'VERIFIED',
    );
    return this.#binanceEnabled || hasVerifiedAdditional ? 'VERIFIED' : 'MOCK';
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

  #adapterSupportsSymbol(entry: RegisteredMarketAdapter, normalizedSymbol: string): boolean {
    if (entry.adapter.supportsSymbol) {
      return entry.adapter.supportsSymbol(normalizedSymbol);
    }
    if (entry.symbols) {
      return entry.symbols.includes(normalizedSymbol);
    }
    if (entry.adapter.supportedSymbols) {
      return entry.adapter.supportedSymbols.some((s) => s.toUpperCase() === normalizedSymbol);
    }
    return false;
  }

  resolveAdapter(symbol: string): MarketDataAdapter {
    const normalized = symbol.toUpperCase();
    if (this.#binanceEnabled && this.#binanceAdapter?.supportsSymbol(normalized)) {
      return this.#binanceAdapter;
    }
    for (const entry of this.#additionalAdapters) {
      if (entry.enabled && this.#adapterSupportsSymbol(entry, normalized)) {
        return entry.adapter;
      }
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
    const healthChecks: TransportHealth[] = [this.#mockAdapter.getTransportHealth()];
    if (this.#binanceEnabled && this.#binanceAdapter) {
      healthChecks.push(this.#binanceAdapter.getTransportHealth());
    }
    for (const entry of this.#additionalAdapters) {
      if (entry.enabled) {
        healthChecks.push(entry.adapter.getTransportHealth());
      }
    }
    return {
      connected: healthChecks.every((h) => h.connected),
      lastHeartbeatUtc: Math.max(...healthChecks.map((h) => h.lastHeartbeatUtc)),
    };
  }

  listProviders(watchlistSymbols: readonly string[]): MarketProviderInfo[] {
    const providers: MarketProviderInfo[] = [];

    const mockSymbols = watchlistSymbols.filter(
      (sym) => this.resolveProviderId(sym) === this.#mockAdapter.id,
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

    for (const entry of this.#additionalAdapters) {
      const configuredSymbols = entry.symbols ?? entry.adapter.supportedSymbols ?? [];
      const routedSymbols = entry.enabled
        ? watchlistSymbols.filter((sym) => this.#adapterSupportsSymbol(entry, sym.toUpperCase()))
        : [];
      const anyStale =
        !entry.enabled ||
        routedSymbols.some((sym) => entry.adapter.getProvenance(sym).feedState === 'STALE');
      const allClosed =
        entry.enabled &&
        routedSymbols.length > 0 &&
        routedSymbols.every(
          (sym) => entry.adapter.getProvenance(sym).feedState === 'MARKET_CLOSED',
        );
      const lastBackfillUtcMs = entry.adapter.getLastBackfillUtcMs?.() ?? null;

      providers.push({
        id: entry.adapter.id,
        provenance: entry.adapter.provenance,
        feedState: anyStale ? 'STALE' : allClosed ? 'MARKET_CLOSED' : 'HEALTHY',
        configured: entry.enabled,
        symbols: [...configuredSymbols],
        lastBackfillUtcMs,
        capabilities: {
          supportedTimeframes: [...entry.adapter.capabilities.supportedTimeframes],
          supportsLiveStream: entry.adapter.capabilities.supportsLiveStream,
          hasScheduledClosures: entry.adapter.capabilities.hasScheduledClosures,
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
    for (const entry of this.#additionalAdapters) {
      await entry.adapter.close();
    }
  }
}
