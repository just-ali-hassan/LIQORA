import type { Candle, Clock, DataProvenance, MockScenario, Timeframe } from '@liqora/contracts';
import {
  aggregate15mCandles,
  alignToTimeframeStartUtc,
  formatScaledToDecimal,
  timeframeDurationMs,
} from './rollup.js';
import {
  STARTER_SYMBOL_SPECS,
  STARTER_WATCHLIST_SYMBOLS,
  type MarketAdapterCapabilities,
  type MarketDataAdapter,
  type SessionCalendar,
  type StarterWatchlistSymbol,
  type SymbolSpec,
  type TimeRangeUtc,
  type TransportHealth,
  type UnsubscribeFn,
} from './types.js';

const SOURCE_ID = 'mock-seeded' as const;
const DEFAULT_LOOKBACK_15M_BARS = 96 * 4; // 4 days of 15m bars -> supports 1D rollups cleanly
const VOLUME_SCALE = 4;

export interface MockMarketDataAdapterOptions {
  scenario?: MockScenario;
  clock?: Clock;
  symbols?: readonly string[];
}

interface CandleSubscriber {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly callback: (candle: Candle, provenance: DataProvenance) => void;
}

function mixSeed(seed: number, index: number, scenarioOffset: number): number {
  let state = (seed ^ Math.imul(index + 1, 0x9e3779b1) ^ scenarioOffset) >>> 0;
  state ^= state >>> 16;
  state = Math.imul(state, 0x85ebca6b) >>> 0;
  state ^= state >>> 13;
  state = Math.imul(state, 0xc2b2ae35) >>> 0;
  state ^= state >>> 16;
  return state >>> 0;
}

function seededUnit(seed: number, index: number, salt: number): number {
  return mixSeed(seed, index, salt) / 0x100000000;
}

function getSymbolSpec(symbol: string): SymbolSpec {
  if (symbol in STARTER_SYMBOL_SPECS) {
    return STARTER_SYMBOL_SPECS[symbol as StarterWatchlistSymbol];
  }
  // Fallback deterministic spec for unknown test symbol
  let hash = 0x811c9dc5;
  for (let i = 0; i < symbol.length; i += 1) {
    hash ^= symbol.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return {
    symbol,
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 4,
    sessionProfile: 'CRYPTO_24_7',
    hasScheduledClosures: false,
    basePriceScaled: 10000,
    baseVolumeScaled: 100000,
    seed: hash,
  };
}

/**
 * Deterministic seeded mock market data generator (`INTEGRATIONS.md §2`).
 * Generates repeatable `15m` base candles and mathematically rolls up `1h`, `4h`, and `1D`.
 */
export class MockMarketDataAdapter implements MarketDataAdapter {
  readonly id = SOURCE_ID;
  readonly provenance = 'MOCK' as const;
  readonly capabilities: MarketAdapterCapabilities = {
    supportedTimeframes: ['15m', '1h', '4h', '1D'],
    supportsLiveStream: true,
    hasScheduledClosures: true,
  };

  readonly #clock: Clock;
  #scenario: MockScenario;
  #tickStep = 0;
  #lastHeartbeatUtc: number;
  readonly #subscribers = new Set<CandleSubscriber>();
  #closed = false;

  constructor(options: MockMarketDataAdapterOptions = {}) {
    this.#clock = options.clock ?? { nowUtcMs: () => Date.now() };
    this.#scenario = options.scenario ?? 'normal';
    this.#lastHeartbeatUtc = this.#clock.nowUtcMs();
  }

  getScenario(): MockScenario {
    return this.#scenario;
  }

  setScenario(scenario: MockScenario): void {
    this.#scenario = scenario;
    if (scenario !== 'stale_dropout') {
      this.#lastHeartbeatUtc = this.#clock.nowUtcMs();
    }
  }

  getWatchlistSymbols(): readonly string[] {
    return STARTER_WATCHLIST_SYMBOLS;
  }

  getSessionCalendar(symbol: string): SessionCalendar {
    const spec = getSymbolSpec(symbol);
    return {
      symbol: spec.symbol,
      sessionProfile: spec.sessionProfile,
      hasScheduledClosures: spec.hasScheduledClosures,
      isMarketOpen: () => {
        if (!spec.hasScheduledClosures) {
          return true;
        }
        return this.#scenario !== 'market_closed';
      },
      nextOpenUtcMs: (utcMs: number) => {
        if (!spec.hasScheduledClosures || this.#scenario !== 'market_closed') {
          return null;
        }
        // Deterministic next open offset (+8h aligned to 15m)
        return alignToTimeframeStartUtc(utcMs + 8 * 60 * 60 * 1000, '15m');
      },
    };
  }

  getProvenance(symbol: string): DataProvenance {
    const nowUtcMs = this.#clock.nowUtcMs();
    const spec = getSymbolSpec(symbol);

    let feedState: DataProvenance['feedState'] = 'HEALTHY';
    if (this.#scenario === 'stale_dropout') {
      feedState = 'STALE';
    } else if (this.#scenario === 'market_closed' && spec.hasScheduledClosures) {
      feedState = 'MARKET_CLOSED';
    }

    return {
      source: SOURCE_ID,
      isMock: true,
      feedState,
      asOfUtcMs: this.#scenario === 'stale_dropout' ? this.#lastHeartbeatUtc - 20_000 : nowUtcMs,
    };
  }

  getTransportHealth(): TransportHealth {
    if (this.#scenario === 'stale_dropout') {
      return {
        connected: false,
        lastHeartbeatUtc: this.#lastHeartbeatUtc - 20_000,
      };
    }
    return {
      connected: !this.#closed,
      lastHeartbeatUtc: this.#lastHeartbeatUtc,
    };
  }

  async getHistory(symbol: string, tf: Timeframe, range: TimeRangeUtc): Promise<Candle[]> {
    const spec = getSymbolSpec(symbol);
    const step15mMs = timeframeDurationMs('15m');
    const alignedStart = alignToTimeframeStartUtc(range.fromUtcMs, '1D');
    const alignedEnd = alignToTimeframeStartUtc(range.toUtcMs, '15m');
    const nowUtcMs = this.#clock.nowUtcMs();
    const effectiveEnd = Math.min(alignedEnd, alignToTimeframeStartUtc(nowUtcMs, '15m'));

    const minBarsStart = effectiveEnd - DEFAULT_LOOKBACK_15M_BARS * step15mMs;
    const baseFromUtcMs = Math.min(alignedStart, minBarsStart);

    const base15m = this.#generateBase15mSeries(spec, baseFromUtcMs, effectiveEnd, nowUtcMs);
    const rolled =
      tf === '15m' ? base15m : aggregate15mCandles(base15m, tf, spec.priceScale, VOLUME_SCALE);

    const filtered = rolled.filter(
      (c) => c.openTimeUtcMs >= range.fromUtcMs && c.openTimeUtcMs <= range.toUtcMs,
    );

    const limit = Math.min(Math.max(range.limit ?? 500, 1), 1000);
    if (filtered.length <= limit) {
      return filtered;
    }
    return filtered.slice(filtered.length - limit);
  }

  async subscribeCandles(
    symbol: string,
    tf: Timeframe,
    onCandle: (candle: Candle, provenance: DataProvenance) => void,
  ): Promise<UnsubscribeFn> {
    const subscriber: CandleSubscriber = { symbol, tf, callback: onCandle };
    this.#subscribers.add(subscriber);
    return () => {
      this.#subscribers.delete(subscriber);
    };
  }

  /**
   * Advances deterministic forming-bar tick state and notifies subscribed listeners.
   * Used both by the backend interval ticker and deterministic unit/integration tests.
   */
  emitMockTick(): Array<{
    symbol: string;
    tf: Timeframe;
    candle: Candle;
    provenance: DataProvenance;
  }> {
    if (this.#closed || this.#scenario === 'stale_dropout') {
      return [];
    }

    this.#tickStep += 1;
    const nowUtcMs = this.#clock.nowUtcMs();
    this.#lastHeartbeatUtc = nowUtcMs;

    const emitted: Array<{
      symbol: string;
      tf: Timeframe;
      candle: Candle;
      provenance: DataProvenance;
    }> = [];

    for (const sub of this.#subscribers) {
      const spec = getSymbolSpec(sub.symbol);
      const provenance = this.getProvenance(sub.symbol);
      if (provenance.feedState === 'MARKET_CLOSED') {
        continue;
      }

      const currentBarOpen = alignToTimeframeStartUtc(nowUtcMs, '15m');
      const series = this.#generateBase15mSeries(
        spec,
        alignToTimeframeStartUtc(currentBarOpen, '1D'),
        currentBarOpen,
        nowUtcMs,
      );

      const rolled =
        sub.tf === '15m'
          ? series
          : aggregate15mCandles(series, sub.tf, spec.priceScale, VOLUME_SCALE);
      const latest = rolled.at(-1);
      if (!latest) {
        continue;
      }

      sub.callback(latest, provenance);
      emitted.push({
        symbol: sub.symbol,
        tf: sub.tf,
        candle: latest,
        provenance,
      });
    }

    return emitted;
  }

  getLatestQuote(symbol: string): {
    lastPrice: string;
    change24hPct: number;
    provenance: DataProvenance;
  } {
    const nowUtcMs = this.#clock.nowUtcMs();
    const spec = getSymbolSpec(symbol);
    const fromUtcMs = alignToTimeframeStartUtc(nowUtcMs - 24 * 60 * 60 * 1000, '15m');
    const toUtcMs = alignToTimeframeStartUtc(nowUtcMs, '15m');
    const series = this.#generateBase15mSeries(spec, fromUtcMs, toUtcMs, nowUtcMs);
    const first = series[0];
    const last = series.at(-1);
    const openVal = first ? Number(first.open) : spec.basePriceScaled / 10 ** spec.priceScale;
    const closeVal = last ? Number(last.close) : openVal;
    const change24hPct =
      openVal > 0 ? Number((((closeVal - openVal) / openVal) * 100).toFixed(2)) : 0;

    return {
      lastPrice: last
        ? last.close
        : formatScaledToDecimal(BigInt(spec.basePriceScaled), spec.priceScale),
      change24hPct,
      provenance: this.getProvenance(symbol),
    };
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#subscribers.clear();
  }

  #generateBase15mSeries(
    spec: SymbolSpec,
    fromUtcMs: number,
    toUtcMs: number,
    nowUtcMs: number,
  ): Candle[] {
    const stepMs = timeframeDurationMs('15m');
    const candles: Candle[] = [];
    const anchorEpochIdx = Math.floor(fromUtcMs / stepMs);

    // Deterministic smooth structural wave anchored on bar index so any overlapping window matches 100%
    const endIdx = Math.floor(toUtcMs / stepMs);
    const totalBars = endIdx - anchorEpochIdx + 1;
    if (totalBars <= 0) {
      return [];
    }

    const basePrice = BigInt(spec.basePriceScaled);
    const stepUnit = BigInt(Math.max(1, Math.floor(spec.basePriceScaled * 0.0012)));
    const scenarioSalt = this.#scenario === 'liquidity_sweep' ? 0x5151 : 0x1111;

    let prevClose = this.#computeAnchorPrice(spec, anchorEpochIdx - 1, basePrice, stepUnit);

    for (let barIdx = anchorEpochIdx; barIdx <= endIdx; barIdx += 1) {
      const openTimeUtcMs = barIdx * stepMs;
      const closeTimeUtcMs = openTimeUtcMs + stepMs;
      const isFormingBar = closeTimeUtcMs > nowUtcMs;

      const u1 = seededUnit(spec.seed, barIdx, scenarioSalt);
      const u2 = seededUnit(spec.seed, barIdx, scenarioSalt + 7);
      const u3 = seededUnit(spec.seed, barIdx, scenarioSalt + 19);

      // Mean-reverting + trending deterministic delta
      const wave = Math.sin(barIdx / 11) * 0.65 + Math.cos(barIdx / 29) * 0.35;
      const driftRatio = (u1 - 0.48) * 1.4 + wave * 0.45;
      let deltaScaled = BigInt(Math.round(driftRatio * Number(stepUnit)));

      // Pull back gently toward basePrice to keep synthetic prices realistic over any time window
      const deviation = prevClose - basePrice;
      const meanRevert = -(deviation / 40n);
      deltaScaled += meanRevert;

      const openScaled = prevClose;
      let closeScaled = openScaled + deltaScaled;

      // Apply forming tick micro-variation only to the current open bar
      if (isFormingBar && this.#tickStep > 0) {
        const tickOffset = BigInt(
          Math.round(Math.sin(this.#tickStep * 1.3) * Number(stepUnit) * 0.35),
        );
        closeScaled += tickOffset;
      }

      if (closeScaled < 1n) {
        closeScaled = 1n;
      }

      const bodyHigh = openScaled > closeScaled ? openScaled : closeScaled;
      const bodyLow = openScaled < closeScaled ? openScaled : closeScaled;

      let upperWick = BigInt(Math.max(1, Math.round(u2 * Number(stepUnit) * 0.9)));
      let lowerWick = BigInt(Math.max(1, Math.round(u3 * Number(stepUnit) * 0.9)));

      // In liquidity_sweep mode, synthesize pronounced sweep wicks & displacement every ~24 bars
      if (this.#scenario === 'liquidity_sweep' && barIdx % 24 === 20) {
        upperWick += stepUnit * 4n;
        closeScaled = openScaled - stepUnit * 2n;
      } else if (this.#scenario === 'liquidity_sweep' && barIdx % 24 === 21) {
        lowerWick += stepUnit * 4n;
        closeScaled = openScaled + stepUnit * 3n;
      }

      const finalBodyHigh = openScaled > closeScaled ? openScaled : closeScaled;
      const finalBodyLow = openScaled < closeScaled ? openScaled : closeScaled;
      const highScaled = (finalBodyHigh > bodyHigh ? finalBodyHigh : bodyHigh) + upperWick;
      let lowScaled = (finalBodyLow < bodyLow ? finalBodyLow : bodyLow) - lowerWick;
      if (lowScaled < 1n) {
        lowScaled = 1n;
      }

      const volFactor =
        0.6 + u1 * 0.9 + (this.#scenario === 'liquidity_sweep' && barIdx % 24 === 20 ? 1.5 : 0);
      const volumeScaled = BigInt(Math.max(1, Math.round(spec.baseVolumeScaled * volFactor)));

      candles.push({
        openTimeUtcMs,
        closeTimeUtcMs,
        open: formatScaledToDecimal(openScaled, spec.priceScale),
        high: formatScaledToDecimal(highScaled, spec.priceScale),
        low: formatScaledToDecimal(lowScaled, spec.priceScale),
        close: formatScaledToDecimal(closeScaled, spec.priceScale),
        volume: formatScaledToDecimal(volumeScaled, VOLUME_SCALE),
        isClosed: !isFormingBar,
      });

      prevClose = closeScaled;
    }

    return candles;
  }

  #computeAnchorPrice(
    spec: SymbolSpec,
    barIdx: number,
    basePrice: bigint,
    stepUnit: bigint,
  ): bigint {
    const u = seededUnit(spec.seed, barIdx, 0x777);
    const wave = Math.sin(barIdx / 17) * 6 + (u - 0.5) * 4;
    const anchored = basePrice + BigInt(Math.round(wave * Number(stepUnit)));
    return anchored > 1n ? anchored : basePrice;
  }
}
