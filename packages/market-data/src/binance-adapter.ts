import {
  InstrumentSchema,
  type Candle,
  type Clock,
  type DataProvenance,
  type Instrument,
  type Timeframe,
} from '@liqora/contracts';
import { FeedHealthMonitor, type FeedHealthSnapshot } from './feed-health-monitor.js';
import {
  BINANCE_SUPPORTED_SYMBOLS,
  BinanceExchangeInfoResponseSchema,
  BinanceRestKlinesResponseSchema,
  BinanceServerTimeResponseSchema,
  parseBinanceRestKline,
  parseBinanceWsKlineEvent,
  toBinanceInterval,
  type BinanceSupportedSymbol,
} from './binance-schemas.js';
import {
  BinanceWeightThrottler,
  DEFAULT_TIMER_SCHEDULER,
  type RateLimitState,
  type RequestPriority,
  type TimerScheduler,
} from './binance-throttler.js';
import { alignToTimeframeStartUtc, timeframeDurationMs } from './rollup.js';
import type {
  LatestQuote,
  MarketAdapterCapabilities,
  MarketDataAdapter,
  SessionCalendar,
  TimeRangeUtc,
  TransportHealth,
  UnsubscribeFn,
} from './types.js';

const SOURCE_ID = 'binance-public' as const;
const DEFAULT_REST_BASE_URL = 'https://api.binance.com';
const DEFAULT_REST_MIRROR_URL = 'https://data-api.binance.vision';
const DEFAULT_WS_BASE_URL = 'wss://stream.binance.com:9443';
const DEFAULT_PROACTIVE_RECONNECT_MS = 23 * 60 * 60 * 1000; // 23 hours (`INTEGRATIONS.md §3.2`)
const DEFAULT_STALE_SILENCE_MS = 15_000;
const DEFAULT_CANDLE_BOUNDARY_GRACE_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_BACKOFF_INITIAL_MS = 1_000;
const DEFAULT_BACKOFF_MAX_MS = 60_000;
const ALL_TIMEFRAMES: readonly Timeframe[] = ['15m', '1h', '4h', '1D'];

export type BinanceFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface BinanceWebSocketLike {
  readonly readyState: number;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void;
  removeEventListener?(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: unknown) => void,
  ): void;
}

export type BinanceWebSocketFactory = (url: string) => BinanceWebSocketLike;

export interface ClockDriftCheckResult {
  readonly localUtcMs: number;
  readonly serverUtcMs: number;
  readonly driftMs: number;
  readonly status: 'OK' | 'DEGRADED' | 'BLOCKED';
}

export interface BinancePublicAdapterOptions {
  restBaseUrl?: string;
  restMirrorBaseUrl?: string;
  wsBaseUrl?: string;
  symbols?: readonly string[];
  streamTimeframes?: readonly Timeframe[];
  clock?: Clock;
  fetchFn?: BinanceFetchFn;
  wsFactory?: BinanceWebSocketFactory;
  scheduler?: TimerScheduler;
  weightLimit1m?: number;
  proactiveReconnectMs?: number;
  staleSilenceThresholdMs?: number;
  staleCandleBoundaryGraceMs?: number;
  requestTimeoutMs?: number;
  initialBackfillOnConnect?: boolean;
  autoConnect?: boolean;
  onClosedCandle?: (symbol: string, tf: Timeframe, candle: Candle) => void;
  onFeedHealthChange?: (symbol: string, provenance: DataProvenance) => void;
}

interface CandleSubscriber {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly callback: (candle: Candle, provenance: DataProvenance) => void;
}

interface CachedQuote {
  lastPrice: string;
  change24hPct: number;
}

function countStepDecimals(step: string): number {
  const trimmed = step.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx < 0) {
    return 0;
  }
  const frac = trimmed.slice(dotIdx + 1).replace(/0+$/, '');
  return frac.length;
}

function defaultWsFactory(url: string): BinanceWebSocketLike {
  return new globalThis.WebSocket(url) as unknown as BinanceWebSocketLike;
}

function defaultFetchFn(url: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(url, init);
}

function extractMessagePayload(event: unknown): string | null {
  if (typeof event === 'string') {
    return event;
  }
  if (typeof event === 'object' && event !== null && 'data' in event) {
    const data = (event as { data: unknown }).data;
    if (typeof data === 'string') {
      return data;
    }
    if (Buffer.isBuffer(data)) {
      return data.toString('utf8');
    }
    if (data instanceof ArrayBuffer) {
      return Buffer.from(data).toString('utf8');
    }
  }
  return null;
}

/**
 * Read-only Binance Spot public market-data adapter (`INTEGRATIONS.md §3–4`).
 * Uses keyless public REST & WebSocket endpoints only (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`).
 * Implements:
 * - Strict Zod validation on all REST & WS payloads
 * - Dynamic 75% 1-minute API weight throttler
 * - Proactive 23-hour WS rotation before Binance's 24h cutoff
 * - Automatic sequence gap detection & REST backfill
 * - 3-state fail-closed `FeedHealth` (`STALE` -> `HEALTHY` only after gap-free verification)
 */
export class BinancePublicAdapter implements MarketDataAdapter {
  readonly id = SOURCE_ID;
  readonly provenance = 'VERIFIED' as const;
  readonly capabilities: MarketAdapterCapabilities = {
    supportedTimeframes: ALL_TIMEFRAMES,
    supportsLiveStream: true,
    hasScheduledClosures: false,
  };

  readonly #restBaseUrl: string;
  readonly #restMirrorBaseUrl: string;
  readonly #wsBaseUrl: string;
  readonly #symbols: readonly string[];
  readonly #streamTimeframes: readonly Timeframe[];
  readonly #clock: Clock;
  readonly #fetchFn: BinanceFetchFn;
  readonly #wsFactory: BinanceWebSocketFactory;
  readonly #scheduler: TimerScheduler;
  readonly #throttler: BinanceWeightThrottler;
  readonly #proactiveReconnectMs: number;
  readonly #staleSilenceThresholdMs: number;
  readonly #staleCandleBoundaryGraceMs: number;
  readonly #requestTimeoutMs: number;
  readonly #initialBackfillOnConnect: boolean;
  readonly #autoConnect: boolean;
  readonly #onClosedCandle: ((symbol: string, tf: Timeframe, candle: Candle) => void) | undefined;
  readonly #onFeedHealthChange: ((symbol: string, provenance: DataProvenance) => void) | undefined;

  readonly #subscribers = new Set<CandleSubscriber>();
  readonly #healthMonitor: FeedHealthMonitor;
  readonly #lastClosedOpenTime = new Map<string, number>();
  readonly #latestQuotes = new Map<string, CachedQuote>();
  readonly #backfillLocks = new Map<string, Promise<void>>();
  readonly #intentionalClosingSockets = new WeakSet<BinanceWebSocketLike>();

  #activeWs: BinanceWebSocketLike | null = null;
  #connectPromise: Promise<void> | null = null;
  #rotationPromise: Promise<void> | null = null;
  #proactiveTimer: unknown = null;
  #reconnectTimer: unknown = null;
  #healthCheckTimer: unknown = null;
  #reconnectAttempt = 0;
  #rotationCount = 0;
  #connected = false;
  #lastHeartbeatUtc = 0;
  #lastBackfillUtcMs: number | null = null;
  #closed = false;

  constructor(options: BinancePublicAdapterOptions = {}) {
    this.#restBaseUrl = (options.restBaseUrl ?? DEFAULT_REST_BASE_URL).replace(/\/+$/, '');
    this.#restMirrorBaseUrl = (options.restMirrorBaseUrl ?? DEFAULT_REST_MIRROR_URL).replace(
      /\/+$/,
      '',
    );
    this.#wsBaseUrl = (options.wsBaseUrl ?? DEFAULT_WS_BASE_URL).replace(/\/+$/, '');
    this.#symbols = (options.symbols ?? BINANCE_SUPPORTED_SYMBOLS).map((s) => s.toUpperCase());
    this.#streamTimeframes = options.streamTimeframes ?? ALL_TIMEFRAMES;
    this.#clock = options.clock ?? { nowUtcMs: () => Date.now() };
    this.#fetchFn = options.fetchFn ?? defaultFetchFn;
    this.#wsFactory = options.wsFactory ?? defaultWsFactory;
    this.#scheduler = options.scheduler ?? DEFAULT_TIMER_SCHEDULER;
    this.#throttler = new BinanceWeightThrottler({
      clock: this.#clock,
      scheduler: this.#scheduler,
      ...(options.weightLimit1m !== undefined ? { weightLimit1m: options.weightLimit1m } : {}),
    });
    this.#proactiveReconnectMs = options.proactiveReconnectMs ?? DEFAULT_PROACTIVE_RECONNECT_MS;
    this.#staleSilenceThresholdMs = options.staleSilenceThresholdMs ?? DEFAULT_STALE_SILENCE_MS;
    this.#staleCandleBoundaryGraceMs =
      options.staleCandleBoundaryGraceMs ?? DEFAULT_CANDLE_BOUNDARY_GRACE_MS;
    this.#requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.#initialBackfillOnConnect = options.initialBackfillOnConnect ?? true;
    this.#autoConnect = options.autoConnect ?? true;
    this.#onClosedCandle = options.onClosedCandle;
    this.#onFeedHealthChange = options.onFeedHealthChange;

    this.#healthMonitor = new FeedHealthMonitor({
      clock: this.#clock,
      staleSilenceThresholdMs: this.#staleSilenceThresholdMs,
      staleCandleBoundaryGraceMs: this.#staleCandleBoundaryGraceMs,
      onTransition: (transition) => {
        this.#onFeedHealthChange?.(transition.symbol, transition.provenance);
      },
    });

    for (const symbol of this.#symbols) {
      // Fail-closed boot state (`ARCHITECTURE.md §7`)
      this.#healthMonitor.registerSymbol(symbol, {
        source: SOURCE_ID,
        isMock: false,
        calendar: this.getSessionCalendar(symbol),
        initialState: 'STALE',
        connected: false,
        backfillVerified: false,
        watchedTimeframes: ['15m'],
      });
    }
  }

  get supportedSymbols(): readonly string[] {
    return this.#symbols;
  }

  get proactiveRotationCount(): number {
    return this.#rotationCount;
  }

  getRateLimitState(): RateLimitState {
    return this.#throttler.getState();
  }

  getLastBackfillUtcMs(): number | null {
    return this.#lastBackfillUtcMs;
  }

  getFeedHealthSnapshot(symbol: string): FeedHealthSnapshot | null {
    return this.#healthMonitor.getSnapshot(symbol);
  }

  flushThrottler(): void {
    this.#throttler.flushEligible();
  }

  supportsSymbol(symbol: string): boolean {
    return this.#symbols.includes(symbol.toUpperCase());
  }

  getSessionCalendar(symbol: string): SessionCalendar {
    const normalized = symbol.toUpperCase();
    return {
      symbol: normalized,
      sessionProfile: 'CRYPTO_24_7',
      hasScheduledClosures: false,
      isMarketOpen: () => true,
      nextOpenUtcMs: () => null,
    };
  }

  getProvenance(symbol: string): DataProvenance {
    const normalized = symbol.toUpperCase();
    return this.#healthMonitor.evaluateSymbol(normalized);
  }

  getTransportHealth(): TransportHealth {
    return {
      connected: this.#connected && !this.#closed,
      lastHeartbeatUtc: this.#lastHeartbeatUtc,
    };
  }

  getLatestQuote(symbol: string): LatestQuote {
    const normalized = symbol.toUpperCase();
    const cached = this.#latestQuotes.get(normalized);
    return {
      lastPrice: cached?.lastPrice ?? '0',
      change24hPct: cached?.change24hPct ?? 0,
      provenance: this.getProvenance(normalized),
    };
  }

  /**
   * Queries `/api/v3/klines` (background priority for ad-hoc history queries).
   */
  async getHistory(symbol: string, tf: Timeframe, range: TimeRangeUtc): Promise<Candle[]> {
    const normalized = symbol.toUpperCase();
    const candles = await this.#fetchRestKlinesRaw(normalized, tf, range, 'background');
    const key = `${normalized}:${tf}`;

    for (const bar of candles) {
      if (bar.isClosed) {
        const currentLast = this.#lastClosedOpenTime.get(key);
        if (currentLast === undefined || bar.openTimeUtcMs > currentLast) {
          this.#lastClosedOpenTime.set(key, bar.openTimeUtcMs);
          this.#onClosedCandle?.(normalized, tf, bar);
        }
      }
    }

    const latest = candles.at(-1);
    if (latest) {
      this.#updateLatestQuoteFromCandle(normalized, tf, latest, candles);
    }

    return candles;
  }

  async subscribeCandles(
    symbol: string,
    tf: Timeframe,
    onCandle: (candle: Candle, provenance: DataProvenance) => void,
  ): Promise<UnsubscribeFn> {
    const normalized = symbol.toUpperCase();
    this.#assertSupportedSymbol(normalized);

    const subscriber: CandleSubscriber = { symbol: normalized, tf, callback: onCandle };
    this.#subscribers.add(subscriber);
    this.#healthMonitor.setWatchedTimeframes(
      normalized,
      this.#activeTimeframesForSymbol(normalized),
    );

    if (this.#autoConnect && !this.#closed && !this.#activeWs && !this.#connectPromise) {
      await this.connect();
    } else if (this.#connectPromise) {
      await this.#connectPromise;
    }

    return () => {
      this.#subscribers.delete(subscriber);
      this.#healthMonitor.setWatchedTimeframes(
        normalized,
        this.#activeTimeframesForSymbol(normalized),
      );
    };
  }

  async connect(): Promise<void> {
    if (this.#closed) {
      throw new Error('BinancePublicAdapter is closed.');
    }
    if (this.#activeWs && this.#connected) {
      return;
    }
    if (this.#connectPromise) {
      return this.#connectPromise;
    }

    this.#connectPromise = this.#openInitialConnection().finally(() => {
      this.#connectPromise = null;
    });
    return this.#connectPromise;
  }

  /**
   * Executes the proactive 23-hour WS rotation & handoff backfill (`INTEGRATIONS.md §3.2`).
   */
  async triggerProactiveReconnect(): Promise<void> {
    if (this.#closed) {
      return;
    }
    if (this.#rotationPromise) {
      return this.#rotationPromise;
    }
    this.#rotationPromise = this.#performProactiveRotation().finally(() => {
      this.#rotationPromise = null;
    });
    return this.#rotationPromise;
  }

  /**
   * Syncs `PRICE_FILTER.tickSize` and `LOT_SIZE.stepSize` from `/api/v3/exchangeInfo` (`INTEGRATIONS.md §4.2`).
   */
  async syncInstruments(): Promise<Instrument[]> {
    const symbolsParam = encodeURIComponent(JSON.stringify(this.#symbols));
    const pathAndQuery = `/api/v3/exchangeInfo?symbols=${symbolsParam}`;
    const raw = await this.#requestRestJson('background', 20, pathAndQuery);
    const parsed = BinanceExchangeInfoResponseSchema.parse(raw);
    const nowUtcMs = this.#clock.nowUtcMs();
    const result: Instrument[] = [];

    for (const symInfo of parsed.symbols) {
      const symbol = symInfo.symbol.toUpperCase();
      if (!this.supportsSymbol(symbol)) {
        continue;
      }
      const priceFilter = symInfo.filters.find((f) => f.filterType === 'PRICE_FILTER');
      const lotFilter = symInfo.filters.find((f) => f.filterType === 'LOT_SIZE');
      const tickSize = priceFilter?.tickSize ?? '0.01';
      const stepSize = lotFilter?.stepSize ?? '0.0001';

      result.push(
        InstrumentSchema.parse({
          provider: SOURCE_ID,
          symbol,
          assetClass: 'CRYPTO',
          priceScale: Math.min(12, countStepDecimals(tickSize)),
          qtyScale: Math.min(12, countStepDecimals(stepSize)),
          tickSize,
          stepSize,
          sessionProfile: 'CRYPTO_24_7',
          isWatchlist: true,
          isEnabled: symInfo.status ? symInfo.status === 'TRADING' : true,
          updatedUtcMs: nowUtcMs,
        }),
      );
    }

    return result;
  }

  /**
   * Queries `/api/v3/time` to check local vs exchange UTC drift (`INTEGRATIONS.md §4.3`).
   */
  async checkClockDrift(): Promise<ClockDriftCheckResult> {
    const raw = await this.#requestRestJson('critical', 1, '/api/v3/time');
    const parsed = BinanceServerTimeResponseSchema.parse(raw);
    const localUtcMs = this.#clock.nowUtcMs();
    const driftMs = Math.abs(localUtcMs - parsed.serverTime);
    const status: ClockDriftCheckResult['status'] =
      driftMs > 1_500 ? 'BLOCKED' : driftMs > 1_000 ? 'DEGRADED' : 'OK';
    return {
      localUtcMs,
      serverUtcMs: parsed.serverTime,
      driftMs,
      status,
    };
  }

  /**
   * Evaluates 15s silence / 5s missed-candle-boundary staleness across all symbols.
   */
  evaluateHealth(): Record<string, DataProvenance> {
    const out: Record<string, DataProvenance> = {};
    for (const symbol of this.#symbols) {
      out[symbol] = this.getProvenance(symbol);
    }
    return out;
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#connected = false;
    this.#clearTimers();
    this.#throttler.close();

    if (this.#activeWs) {
      const ws = this.#activeWs;
      this.#activeWs = null;
      this.#intentionalClosingSockets.add(ws);
      ws.close(1000, 'adapter-closed');
    }

    for (const symbol of this.#symbols) {
      this.#healthMonitor.markStale(symbol, 'stream_disconnected');
    }
    this.#subscribers.clear();
  }

  #assertSupportedSymbol(symbol: string): asserts symbol is BinanceSupportedSymbol {
    if (!this.supportsSymbol(symbol)) {
      throw new Error(
        `Symbol '${symbol}' is not supported by BinancePublicAdapter (${this.#symbols.join(', ')}).`,
      );
    }
  }

  #buildCombinedStreamUrl(): string {
    const streams: string[] = [];
    for (const symbol of this.#symbols) {
      const lowerSym = symbol.toLowerCase();
      for (const tf of this.#streamTimeframes) {
        streams.push(`${lowerSym}@kline_${toBinanceInterval(tf)}`);
      }
    }
    return `${this.#wsBaseUrl}/stream?streams=${streams.join('/')}`;
  }

  async #openInitialConnection(): Promise<void> {
    const ws = await this.#openSocket(this.#buildCombinedStreamUrl());
    this.#attachActiveSocket(ws);
    this.#connected = true;
    this.#reconnectAttempt = 0;
    this.#lastHeartbeatUtc = this.#clock.nowUtcMs();
    this.#healthMonitor.setConnected('ALL', true, this.#lastHeartbeatUtc);

    this.#scheduleProactiveTimer();

    if (this.#initialBackfillOnConnect) {
      const ok = await this.#backfillAllSymbols('critical');
      if (ok && this.#connected && !this.#closed) {
        const now = this.#clock.nowUtcMs();
        this.#lastBackfillUtcMs = now;
        this.#healthMonitor.recordBackfillVerified('ALL', now);
      }
    } else {
      const now = this.#clock.nowUtcMs();
      this.#lastBackfillUtcMs = now;
      this.#healthMonitor.recordBackfillVerified('ALL', now);
    }

    this.#scheduleHealthTimer();
  }

  async #performProactiveRotation(): Promise<void> {
    const legacyWs = this.#activeWs;
    const nextWs = await this.#openSocket(this.#buildCombinedStreamUrl());

    this.#rotationCount += 1;
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#lastHeartbeatUtc = nowUtcMs;
    this.#healthMonitor.recordHeartbeat('ALL', nowUtcMs);

    // Attach replacement socket before closing legacy so stream stays continuous
    this.#attachActiveSocket(nextWs);
    this.#connected = true;
    this.#healthMonitor.setConnected('ALL', true, nowUtcMs);

    // Backfill handoff window across [lastClosedOpenTime - 1 bar, nowUtcMs] with critical priority
    const gapFree = await this.#backfillHandoffWindow();

    if (legacyWs) {
      this.#intentionalClosingSockets.add(legacyWs);
      legacyWs.close(1000, 'proactive-23h-rotation');
    }

    if (gapFree) {
      const finishedAt = this.#clock.nowUtcMs();
      this.#lastBackfillUtcMs = finishedAt;
      this.#healthMonitor.recordBackfillVerified('ALL', finishedAt);
    }

    this.#scheduleProactiveTimer();
    this.#scheduleHealthTimer();
  }

  #openSocket(url: string): Promise<BinanceWebSocketLike> {
    return new Promise((resolve, reject) => {
      const ws = this.#wsFactory(url);
      let settled = false;

      const onOpen = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(ws);
      };
      const onError = (err: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('WebSocket failed before opening.'));
      };
      const onClose = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(new Error('WebSocket closed before opening.'));
      };

      const cleanup = () => {
        ws.removeEventListener?.('open', onOpen);
        ws.removeEventListener?.('error', onError);
        ws.removeEventListener?.('close', onClose);
      };

      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onError);
      ws.addEventListener('close', onClose);
    });
  }

  #attachActiveSocket(ws: BinanceWebSocketLike): void {
    this.#activeWs = ws;

    ws.addEventListener('message', (event) => {
      if (this.#closed) {
        return;
      }
      const rawText = extractMessagePayload(event);
      if (rawText === null) {
        return;
      }
      void this.#handleWsMessage(rawText);
    });

    ws.addEventListener('close', () => {
      if (this.#intentionalClosingSockets.has(ws) || this.#closed) {
        return;
      }
      if (this.#activeWs === ws) {
        this.#activeWs = null;
        this.#connected = false;
        this.#clearProactiveTimer();
        this.#clearHealthTimer();
        this.#healthMonitor.setConnected('ALL', false);
        this.#scheduleUnexpectedReconnect();
      }
    });

    ws.addEventListener('error', () => {
      if (this.#intentionalClosingSockets.has(ws) || this.#closed) {
        return;
      }
      if (this.#activeWs === ws) {
        this.#healthMonitor.markStale('ALL', 'stream_disconnected');
      }
    });
  }

  async #handleWsMessage(rawText: string): Promise<void> {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText) as unknown;
    } catch {
      return;
    }

    let eventData: ReturnType<typeof parseBinanceWsKlineEvent>;
    try {
      eventData = parseBinanceWsKlineEvent(parsedJson);
    } catch {
      return;
    }

    const { symbol, tf, candle } = eventData;
    if (!this.supportsSymbol(symbol)) {
      return;
    }

    const nowUtcMs = this.#clock.nowUtcMs();
    this.#lastHeartbeatUtc = nowUtcMs;

    const key = `${symbol}:${tf}`;
    const stepMs = timeframeDurationMs(tf);
    const prevClosedOpen = this.#lastClosedOpenTime.get(key);

    if (candle.isClosed) {
      // Deduplicate already-processed closed bars (e.g. overlap during 23h handoff)
      if (prevClosedOpen !== undefined && candle.openTimeUtcMs <= prevClosedOpen) {
        this.#healthMonitor.recordHeartbeat(symbol, nowUtcMs);
        this.#scheduleHealthTimer();
        return;
      }

      // Detect missing closed candle gap
      if (prevClosedOpen !== undefined && candle.openTimeUtcMs > prevClosedOpen + stepMs) {
        this.#healthMonitor.markStale(symbol, 'missing_candle_interval', nowUtcMs);
        const gapFrom = prevClosedOpen + stepMs;
        const gapTo = candle.openTimeUtcMs - stepMs;
        const recovered = await this.#recoverGap(symbol, tf, gapFrom, gapTo);
        if (!recovered) {
          this.#emitCandleToListeners(symbol, tf, candle);
          this.#lastClosedOpenTime.set(key, candle.openTimeUtcMs);
          this.#healthMonitor.recordClosedCandlePointer(symbol, tf, candle.openTimeUtcMs);
          return;
        }
        const recoveredAt = this.#clock.nowUtcMs();
        this.#lastBackfillUtcMs = recoveredAt;
        this.#healthMonitor.recordBackfillVerified(symbol, recoveredAt);
      }

      this.#lastClosedOpenTime.set(key, candle.openTimeUtcMs);
      this.#healthMonitor.recordTick(symbol, tf, candle, nowUtcMs);
      this.#updateLatestQuoteFromCandle(symbol, tf, candle);
      this.#emitCandleToListeners(symbol, tf, candle);
      this.#scheduleHealthTimer();
      return;
    }

    // Forming bar update: emit only if not behind latest closed bar
    if (prevClosedOpen !== undefined && candle.openTimeUtcMs <= prevClosedOpen) {
      this.#healthMonitor.recordHeartbeat(symbol, nowUtcMs);
      this.#scheduleHealthTimer();
      return;
    }

    this.#healthMonitor.recordTick(symbol, tf, candle, nowUtcMs);
    this.#updateLatestQuoteFromCandle(symbol, tf, candle);
    this.#emitCandleToListeners(symbol, tf, candle);
    this.#scheduleHealthTimer();
  }

  async #recoverGap(
    symbol: string,
    tf: Timeframe,
    fromUtcMs: number,
    toUtcMs: number,
  ): Promise<boolean> {
    const key = `${symbol}:${tf}`;
    const existing = this.#backfillLocks.get(key);
    if (existing) {
      await existing;
    }

    let ok = false;
    const task = (async () => {
      try {
        const candles = await this.#fetchRestKlinesRaw(
          symbol,
          tf,
          { fromUtcMs, toUtcMs, limit: 1000 },
          'critical',
        );
        const closedBars = candles.filter((c) => c.isClosed);
        const stepMs = timeframeDurationMs(tf);
        let expectedOpen = fromUtcMs;

        for (const bar of closedBars) {
          if (bar.openTimeUtcMs !== expectedOpen) {
            ok = false;
            return;
          }
          const prevClosed = this.#lastClosedOpenTime.get(key);
          if (prevClosed === undefined || bar.openTimeUtcMs > prevClosed) {
            this.#lastClosedOpenTime.set(key, bar.openTimeUtcMs);
            this.#healthMonitor.recordClosedCandlePointer(symbol, tf, bar.openTimeUtcMs);
            this.#updateLatestQuoteFromCandle(symbol, tf, bar);
            this.#emitCandleToListeners(symbol, tf, bar);
          }
          expectedOpen += stepMs;
        }

        ok = expectedOpen > toUtcMs;
      } catch {
        ok = false;
      }
    })();

    this.#backfillLocks.set(key, task);
    try {
      await task;
    } finally {
      if (this.#backfillLocks.get(key) === task) {
        this.#backfillLocks.delete(key);
      }
    }
    return ok;
  }

  async #backfillHandoffWindow(): Promise<boolean> {
    const nowUtcMs = this.#clock.nowUtcMs();
    let allGapFree = true;

    for (const symbol of this.#symbols) {
      const tfs = this.#activeTimeframesForSymbol(symbol);
      for (const tf of tfs) {
        const key = `${symbol}:${tf}`;
        const stepMs = timeframeDurationMs(tf);
        const lastClosed = this.#lastClosedOpenTime.get(key);
        const fromUtcMs =
          lastClosed !== undefined
            ? Math.max(0, lastClosed - stepMs)
            : alignToTimeframeStartUtc(nowUtcMs - 4 * stepMs, tf);

        try {
          const bars = await this.#fetchRestKlinesRaw(
            symbol,
            tf,
            { fromUtcMs, toUtcMs: nowUtcMs, limit: 500 },
            'critical',
          );
          const closedBars = bars.filter((c) => c.isClosed);
          if (!this.#verifyContinuity(closedBars, tf)) {
            allGapFree = false;
          }
          for (const bar of closedBars) {
            const currentLast = this.#lastClosedOpenTime.get(key);
            if (currentLast === undefined || bar.openTimeUtcMs > currentLast) {
              this.#lastClosedOpenTime.set(key, bar.openTimeUtcMs);
              this.#healthMonitor.recordClosedCandlePointer(symbol, tf, bar.openTimeUtcMs);
              this.#updateLatestQuoteFromCandle(symbol, tf, bar);
              this.#emitCandleToListeners(symbol, tf, bar);
            }
          }
        } catch {
          allGapFree = false;
          this.#healthMonitor.markStale(symbol, 'backfill_failed');
        }
      }
    }

    return allGapFree;
  }

  async #backfillAllSymbols(priority: RequestPriority): Promise<boolean> {
    const nowUtcMs = this.#clock.nowUtcMs();
    let allOk = true;

    for (const symbol of this.#symbols) {
      const tfs = this.#activeTimeframesForSymbol(symbol);
      for (const tf of tfs) {
        const key = `${symbol}:${tf}`;
        const stepMs = timeframeDurationMs(tf);
        const lastClosed = this.#lastClosedOpenTime.get(key);
        const fromUtcMs =
          lastClosed !== undefined
            ? lastClosed + stepMs
            : alignToTimeframeStartUtc(nowUtcMs - 24 * stepMs, tf);
        const toUtcMs = nowUtcMs;
        if (fromUtcMs > toUtcMs) {
          continue;
        }
        try {
          const bars = await this.#fetchRestKlinesRaw(
            symbol,
            tf,
            { fromUtcMs, toUtcMs, limit: 500 },
            priority,
          );
          const closedBars = bars.filter((c) => c.isClosed);
          if (
            !this.#verifyContinuity(closedBars, tf) ||
            (lastClosed !== undefined &&
              closedBars.length > 0 &&
              closedBars[0]!.openTimeUtcMs > lastClosed + stepMs)
          ) {
            allOk = false;
            this.#healthMonitor.markStale(symbol, 'missing_candle_interval');
            continue;
          }
          for (const bar of closedBars) {
            const currentLast = this.#lastClosedOpenTime.get(key);
            if (currentLast === undefined || bar.openTimeUtcMs > currentLast) {
              this.#lastClosedOpenTime.set(key, bar.openTimeUtcMs);
              this.#healthMonitor.recordClosedCandlePointer(symbol, tf, bar.openTimeUtcMs);
              this.#updateLatestQuoteFromCandle(symbol, tf, bar);
              this.#emitCandleToListeners(symbol, tf, bar);
            }
          }
        } catch {
          allOk = false;
          this.#healthMonitor.markStale(symbol, 'backfill_failed');
        }
      }
    }

    return allOk;
  }

  #activeTimeframesForSymbol(symbol: string): readonly Timeframe[] {
    const subscribed = new Set<Timeframe>();
    for (const sub of this.#subscribers) {
      if (sub.symbol === symbol) {
        subscribed.add(sub.tf);
      }
    }
    return subscribed.size > 0 ? Array.from(subscribed) : ['15m'];
  }

  #verifyContinuity(closedCandles: readonly Candle[], tf: Timeframe): boolean {
    if (closedCandles.length <= 1) {
      return true;
    }
    const stepMs = timeframeDurationMs(tf);
    for (let i = 1; i < closedCandles.length; i += 1) {
      const prev = closedCandles[i - 1];
      const curr = closedCandles[i];
      if (!prev || !curr || curr.openTimeUtcMs - prev.openTimeUtcMs !== stepMs) {
        return false;
      }
    }
    return true;
  }

  async #fetchRestKlinesRaw(
    symbol: string,
    tf: Timeframe,
    range: TimeRangeUtc,
    priority: RequestPriority,
  ): Promise<Candle[]> {
    const normalized = symbol.toUpperCase();
    this.#assertSupportedSymbol(normalized);

    const limit = Math.min(Math.max(range.limit ?? 500, 1), 1000);
    const interval = toBinanceInterval(tf);
    const params = new URLSearchParams({
      symbol: normalized,
      interval,
      startTime: String(Math.max(0, Math.floor(range.fromUtcMs))),
      endTime: String(Math.max(0, Math.floor(range.toUtcMs))),
      limit: String(limit),
    });

    const raw = await this.#requestRestJson(priority, 2, `/api/v3/klines?${params.toString()}`);
    const tuples = BinanceRestKlinesResponseSchema.parse(raw);
    const nowUtcMs = this.#clock.nowUtcMs();
    return tuples.map((tuple) => parseBinanceRestKline(tuple, tf, nowUtcMs));
  }

  async #requestRestJson(
    priority: RequestPriority,
    estimatedWeight: number,
    pathAndQuery: string,
    attempt = 0,
  ): Promise<unknown> {
    return this.#throttler.schedule(priority, estimatedWeight, async () => {
      const bases =
        this.#restMirrorBaseUrl && this.#restMirrorBaseUrl !== this.#restBaseUrl
          ? [this.#restBaseUrl, this.#restMirrorBaseUrl]
          : [this.#restBaseUrl];

      let lastError: unknown;
      for (const base of bases) {
        const controller = new AbortController();
        const timeoutHandle = this.#scheduler.setTimeout(() => {
          controller.abort();
        }, this.#requestTimeoutMs);

        try {
          const response = await this.#fetchFn(`${base}${pathAndQuery}`, {
            method: 'GET',
            signal: controller.signal,
          });
          this.#throttler.recordResponseHeaders(response.headers, response.status);

          if (response.status === 418) {
            const state = this.#throttler.getState();
            if (state.consecutive418Count >= 2) {
              this.#healthMonitor.markStale('ALL', 'rate_limited_ban');
            }
            throw new Error(`Binance REST returned HTTP 418 IP ban/throttle.`);
          }

          if (response.status === 429) {
            if (attempt < 2) {
              return this.#requestRestJson(priority, estimatedWeight, pathAndQuery, attempt + 1);
            }
            throw new Error(`Binance REST rate limited (HTTP 429).`);
          }

          if (!response.ok) {
            lastError = new Error(`Binance REST HTTP ${response.status} on ${pathAndQuery}`);
            if (response.status >= 500) {
              continue; // Try mirror base URL
            }
            throw lastError;
          }

          return (await response.json()) as unknown;
        } catch (err) {
          lastError = err;
          if (
            err instanceof Error &&
            (err.message.includes('418') || err.message.includes('429'))
          ) {
            throw err;
          }
          // Try mirror on network / 5xx error
        } finally {
          this.#scheduler.clearTimeout(timeoutHandle);
        }
      }

      throw lastError instanceof Error ? lastError : new Error('Binance REST request failed.');
    });
  }

  #emitCandleToListeners(symbol: string, tf: Timeframe, candle: Candle): void {
    if (candle.isClosed) {
      this.#onClosedCandle?.(symbol, tf, candle);
    }
    const provenance = this.getProvenance(symbol);
    for (const sub of this.#subscribers) {
      if (sub.symbol === symbol && sub.tf === tf) {
        sub.callback(candle, provenance);
      }
    }
  }

  #updateLatestQuoteFromCandle(
    symbol: string,
    _tf: Timeframe,
    latest: Candle,
    series?: readonly Candle[],
  ): void {
    const existing = this.#latestQuotes.get(symbol);
    let change24hPct = existing?.change24hPct ?? 0;
    if (series && series.length > 1) {
      const first = series[0];
      const openNum = first ? Number(first.open) : 0;
      const closeNum = Number(latest.close);
      if (openNum > 0 && Number.isFinite(closeNum)) {
        change24hPct = Number((((closeNum - openNum) / openNum) * 100).toFixed(2));
      }
    }
    this.#latestQuotes.set(symbol, {
      lastPrice: latest.close,
      change24hPct,
    });
  }

  #scheduleHealthTimer(): void {
    this.#clearHealthTimer();
    if (this.#closed || !this.#connected) {
      return;
    }
    const deadlineUtcMs = this.#healthMonitor.getNextDeadlineUtcMs();
    if (deadlineUtcMs === null) {
      return;
    }
    const delayMs = Math.max(100, deadlineUtcMs - this.#clock.nowUtcMs());
    this.#healthCheckTimer = this.#scheduler.setTimeout(() => {
      this.#healthCheckTimer = null;
      this.evaluateHealth();
      this.#scheduleHealthTimer();
    }, delayMs);
  }

  #clearHealthTimer(): void {
    if (this.#healthCheckTimer !== null) {
      this.#scheduler.clearTimeout(this.#healthCheckTimer);
      this.#healthCheckTimer = null;
    }
  }

  #scheduleProactiveTimer(): void {
    this.#clearProactiveTimer();
    if (this.#closed) {
      return;
    }
    this.#proactiveTimer = this.#scheduler.setTimeout(() => {
      this.#proactiveTimer = null;
      void this.triggerProactiveReconnect();
    }, this.#proactiveReconnectMs);
  }

  #scheduleUnexpectedReconnect(): void {
    if (this.#closed || this.#reconnectTimer !== null) {
      return;
    }
    const delayMs = Math.min(
      DEFAULT_BACKOFF_INITIAL_MS * 2 ** this.#reconnectAttempt,
      DEFAULT_BACKOFF_MAX_MS,
    );
    this.#reconnectAttempt += 1;

    this.#reconnectTimer = this.#scheduler.setTimeout(() => {
      this.#reconnectTimer = null;
      void this.connect().catch(() => {
        if (!this.#closed) {
          this.#scheduleUnexpectedReconnect();
        }
      });
    }, delayMs);
  }

  #clearProactiveTimer(): void {
    if (this.#proactiveTimer !== null) {
      this.#scheduler.clearTimeout(this.#proactiveTimer);
      this.#proactiveTimer = null;
    }
  }

  #clearTimers(): void {
    this.#clearProactiveTimer();
    this.#clearHealthTimer();
    if (this.#reconnectTimer !== null) {
      this.#scheduler.clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
  }
}
