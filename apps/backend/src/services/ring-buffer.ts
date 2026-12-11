import type { Candle, Timeframe } from '@liqora/contracts';

const DEFAULT_MAX_CANDLES = 1000;
const DEFAULT_MAX_KEYS = 12;

export interface RingBufferOptions {
  maxCandles?: number;
  maxKeys?: number;
}

/**
 * Bounded sliding-window in-memory candle ring buffer (`ARCHITECTURE.md §8`).
 * Maintains up to `1,000` candles per key and up to `12` active `(provider, symbol, tf)` keys via LRU eviction.
 */
export class CandleRingBuffer {
  readonly #maxCandles: number;
  readonly #maxKeys: number;
  readonly #buffers = new Map<string, Candle[]>();

  constructor(options: RingBufferOptions = {}) {
    this.#maxCandles = Math.min(Math.max(options.maxCandles ?? DEFAULT_MAX_CANDLES, 1), 1000);
    this.#maxKeys = Math.max(options.maxKeys ?? DEFAULT_MAX_KEYS, 1);
  }

  static makeKey(provider: string, symbol: string, tf: Timeframe): string {
    return `${provider}:${symbol}:${tf}`;
  }

  get keyCount(): number {
    return this.#buffers.size;
  }

  get(provider: string, symbol: string, tf: Timeframe): readonly Candle[] {
    const key = CandleRingBuffer.makeKey(provider, symbol, tf);
    const existing = this.#buffers.get(key);
    if (!existing) {
      return [];
    }
    // Touch LRU order
    this.#buffers.delete(key);
    this.#buffers.set(key, existing);
    return existing;
  }

  seed(provider: string, symbol: string, tf: Timeframe, candles: readonly Candle[]): void {
    const key = CandleRingBuffer.makeKey(provider, symbol, tf);
    const trimmed =
      candles.length > this.#maxCandles
        ? candles.slice(candles.length - this.#maxCandles)
        : [...candles];
    this.#touchAndEvict(key, trimmed);
  }

  upsertCandle(provider: string, symbol: string, tf: Timeframe, candle: Candle): void {
    const key = CandleRingBuffer.makeKey(provider, symbol, tf);
    const existing = this.#buffers.get(key) ?? [];
    const last = existing.at(-1);

    let next: Candle[];
    if (last && last.openTimeUtcMs === candle.openTimeUtcMs) {
      next = [...existing.slice(0, -1), candle];
    } else if (!last || candle.openTimeUtcMs > last.openTimeUtcMs) {
      next = [...existing, candle];
    } else {
      const idx = existing.findIndex((c) => c.openTimeUtcMs === candle.openTimeUtcMs);
      if (idx >= 0) {
        next = [...existing];
        next[idx] = candle;
      } else {
        next = [...existing, candle].sort((a, b) => a.openTimeUtcMs - b.openTimeUtcMs);
      }
    }

    if (next.length > this.#maxCandles) {
      next = next.slice(next.length - this.#maxCandles);
    }

    this.#touchAndEvict(key, next);
  }

  #touchAndEvict(key: string, candles: Candle[]): void {
    if (this.#buffers.has(key)) {
      this.#buffers.delete(key);
    } else if (this.#buffers.size >= this.#maxKeys) {
      const oldestKey = this.#buffers.keys().next().value;
      if (oldestKey !== undefined) {
        this.#buffers.delete(oldestKey);
      }
    }
    this.#buffers.set(key, candles);
  }
}
