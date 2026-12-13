import type {
  AssetClass,
  Candle,
  DataProvenance,
  MockScenario,
  ProvenanceKind,
  Timeframe,
} from '@liqora/contracts';

export const STARTER_WATCHLIST_SYMBOLS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'XAUUSD',
  'EURUSD',
  'NAS100',
] as const;

export type StarterWatchlistSymbol = (typeof STARTER_WATCHLIST_SYMBOLS)[number];

export interface SymbolSpec {
  readonly symbol: string;
  readonly assetClass: AssetClass;
  readonly priceScale: number;
  readonly qtyScale: number;
  readonly sessionProfile: string;
  readonly hasScheduledClosures: boolean;
  readonly basePriceScaled: number;
  readonly baseVolumeScaled: number;
  readonly seed: number;
}

export const STARTER_SYMBOL_SPECS: Readonly<Record<StarterWatchlistSymbol, SymbolSpec>> = {
  BTCUSDT: {
    symbol: 'BTCUSDT',
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 5,
    sessionProfile: 'CRYPTO_24_7',
    hasScheduledClosures: false,
    basePriceScaled: 9420000, // 94200.00
    baseVolumeScaled: 12500000, // 125.00000
    seed: 0x42544331,
  },
  ETHUSDT: {
    symbol: 'ETHUSDT',
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 4,
    sessionProfile: 'CRYPTO_24_7',
    hasScheduledClosures: false,
    basePriceScaled: 342000, // 3420.00
    baseVolumeScaled: 18500000, // 1850.0000
    seed: 0x45544832,
  },
  SOLUSDT: {
    symbol: 'SOLUSDT',
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 3,
    sessionProfile: 'CRYPTO_24_7',
    hasScheduledClosures: false,
    basePriceScaled: 21450, // 214.50
    baseVolumeScaled: 4200000, // 4200.000
    seed: 0x534f4c33,
  },
  XAUUSD: {
    symbol: 'XAUUSD',
    assetClass: 'METAL',
    priceScale: 2,
    qtyScale: 2,
    sessionProfile: 'FX_NY_5PM',
    hasScheduledClosures: true,
    basePriceScaled: 265400, // 2654.00
    baseVolumeScaled: 315000, // 3150.00
    seed: 0x58415534,
  },
  EURUSD: {
    symbol: 'EURUSD',
    assetClass: 'FOREX',
    priceScale: 5,
    qtyScale: 2,
    sessionProfile: 'FX_NY_5PM',
    hasScheduledClosures: true,
    basePriceScaled: 105420, // 1.05420
    baseVolumeScaled: 820000, // 8200.00
    seed: 0x45555235,
  },
  NAS100: {
    symbol: 'NAS100',
    assetClass: 'INDEX',
    priceScale: 2,
    qtyScale: 2,
    sessionProfile: 'CME_INDEX',
    hasScheduledClosures: true,
    basePriceScaled: 2145000, // 21450.00
    baseVolumeScaled: 640000, // 6400.00
    seed: 0x4e415336,
  },
};

export interface TimeRangeUtc {
  readonly fromUtcMs: number;
  readonly toUtcMs: number;
  readonly limit?: number;
}

export interface SessionCalendar {
  readonly symbol: string;
  readonly sessionProfile: string;
  readonly hasScheduledClosures: boolean;
  isMarketOpen(utcMs: number): boolean;
  nextOpenUtcMs(utcMs: number): number | null;
}

export type UnsubscribeFn = () => void;

export interface MarketAdapterCapabilities {
  readonly supportedTimeframes: readonly Timeframe[];
  readonly supportsLiveStream: boolean;
  readonly hasScheduledClosures: boolean;
}

export interface TransportHealth {
  readonly lastHeartbeatUtc: number;
  readonly connected: boolean;
}

export interface LatestQuote {
  readonly lastPrice: string;
  readonly change24hPct: number;
  readonly provenance: DataProvenance;
}

export interface MarketDataAdapter {
  readonly id: string;
  readonly provenance: ProvenanceKind;
  readonly capabilities: MarketAdapterCapabilities;
  readonly supportedSymbols?: readonly string[];
  supportsSymbol?(symbol: string): boolean;
  getHistory(symbol: string, tf: Timeframe, range: TimeRangeUtc): Promise<Candle[]>;
  subscribeCandles(
    symbol: string,
    tf: Timeframe,
    onCandle: (candle: Candle, provenance: DataProvenance) => void,
  ): Promise<UnsubscribeFn>;
  getSessionCalendar(symbol: string): SessionCalendar;
  getProvenance(symbol: string): DataProvenance;
  getLatestQuote?(symbol: string): LatestQuote;
  getLastBackfillUtcMs?(): number | null;
  getScenario?(): MockScenario;
  getTransportHealth(): TransportHealth;
  close(): Promise<void>;
}
