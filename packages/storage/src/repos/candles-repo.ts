import type Database from 'better-sqlite3';
import {
  CandleSchema,
  TimeframeSchema,
  type Candle,
  type Clock,
  type Timeframe,
} from '@liqora/contracts';

const TWO_YEARS_MS = 730 * 24 * 60 * 60 * 1000;

interface RawCandleRow {
  open_time_utc_ms: number;
  close_time_utc_ms: number;
  open_scaled: number;
  high_scaled: number;
  low_scaled: number;
  close_scaled: number;
  volume: string;
}

function assertVerifiedProvider(provider: string): string {
  const trimmed = provider.trim();
  if (trimmed.length === 0 || trimmed === 'mock' || trimmed === 'mock-seeded') {
    throw new Error(`Candles table forbids persisting mock provider '${provider}'.`);
  }
  return trimmed;
}

function parseDecimalToSafeScaledInt(value: string, scale: number): number {
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid canonical decimal string '${value}'`);
  }
  const negative = trimmed.startsWith('-');
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPartRaw, fracPartRaw = ''] = unsigned.split('.');
  const intPart = intPartRaw ?? '0';

  // Round half-up at target scale if upstream precision exceeds instrument price_scale
  const padded = fracPartRaw.padEnd(scale + 1, '0');
  const mainFrac = padded.slice(0, scale);
  const nextDigit = padded.charCodeAt(scale) - 48;

  let scaled = BigInt(`${intPart}${mainFrac}` || '0');
  if (nextDigit >= 5) {
    scaled += 1n;
  }
  if (negative) {
    scaled = -scaled;
  }

  const num = Number(scaled);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`Scaled price overflows JS safe integer: ${value} @ scale=${scale}`);
  }
  return num;
}

function formatScaledIntToDecimal(scaled: number, scale: number): string {
  if (scale === 0) {
    return String(scaled);
  }
  const negative = scaled < 0;
  const abs = Math.abs(scaled);
  const raw = String(abs).padStart(scale + 1, '0');
  const splitIdx = raw.length - scale;
  const intPart = raw.slice(0, splitIdx);
  const fracPart = raw.slice(splitIdx);
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

export interface QueryCandlesInput {
  provider: string;
  symbol: string;
  tf: Timeframe;
  fromUtcMs?: number;
  toUtcMs?: number;
  limit?: number;
}

export interface CandleCacheSummary {
  readonly totalVerifiedCandles: number;
  readonly lastIngestedUtcMs: number | null;
  readonly bySymbol: Record<string, number>;
  readonly readyTimeframesBySymbol: Record<string, Timeframe[]>;
}

/**
 * Verified closed-candle repository (`candles`, `DATABASE.md §6.1, §8, §9`).
 * Never persists `mock` / `mock-seeded` or unclosed forming bars.
 */
export class CandlesRepo {
  readonly #sqlite: Database.Database;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, clock: Clock) {
    this.#sqlite = sqlite;
    this.#clock = clock;
  }

  #getInstrumentPriceScale(provider: string, symbol: string): number {
    const row = this.#sqlite
      .prepare('SELECT price_scale FROM instruments WHERE provider = ? AND symbol = ?')
      .get(provider, symbol) as { price_scale: number } | undefined;

    if (!row) {
      throw new Error(
        `Instrument (${provider}, ${symbol}) must exist in instruments before accessing candles.`,
      );
    }
    return row.price_scale;
  }

  upsertClosedCandles(
    provider: string,
    symbol: string,
    tf: Timeframe,
    candlesInput: readonly Candle[],
    options: { priceScale?: number } = {},
  ): number {
    const validProvider = assertVerifiedProvider(provider);
    const validSymbol = symbol.trim().toUpperCase();
    const validTf = TimeframeSchema.parse(tf);

    if (candlesInput.length === 0) {
      return 0;
    }

    const priceScale =
      options.priceScale ?? this.#getInstrumentPriceScale(validProvider, validSymbol);
    const ingestedUtcMs = this.#clock.nowUtcMs();

    const stmt = this.#sqlite.prepare(`
      INSERT INTO candles (
        provider, symbol, tf, open_time_utc_ms, close_time_utc_ms,
        open_scaled, high_scaled, low_scaled, close_scaled, volume, ingested_utc_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, symbol, tf, open_time_utc_ms) DO UPDATE SET
        close_time_utc_ms = excluded.close_time_utc_ms,
        open_scaled = excluded.open_scaled,
        high_scaled = excluded.high_scaled,
        low_scaled = excluded.low_scaled,
        close_scaled = excluded.close_scaled,
        volume = excluded.volume,
        ingested_utc_ms = excluded.ingested_utc_ms
    `);

    const validatedCandles = candlesInput.map((raw) => {
      const candle = CandleSchema.parse(raw);
      if (!candle.isClosed) {
        throw new Error(
          `Refusing to persist unclosed forming candle for ${validSymbol} ${validTf} at ${candle.openTimeUtcMs}`,
        );
      }
      if (candle.closeTimeUtcMs <= candle.openTimeUtcMs) {
        throw new Error(
          `Invalid candle timestamps for ${validSymbol} ${validTf}: closeTimeUtcMs <= openTimeUtcMs`,
        );
      }
      return candle;
    });

    const txn = this.#sqlite.transaction(() => {
      for (const candle of validatedCandles) {
        const openScaled = parseDecimalToSafeScaledInt(candle.open, priceScale);
        const highScaled = parseDecimalToSafeScaledInt(candle.high, priceScale);
        const lowScaled = parseDecimalToSafeScaledInt(candle.low, priceScale);
        const closeScaled = parseDecimalToSafeScaledInt(candle.close, priceScale);

        stmt.run(
          validProvider,
          validSymbol,
          validTf,
          candle.openTimeUtcMs,
          candle.closeTimeUtcMs,
          openScaled,
          highScaled,
          lowScaled,
          closeScaled,
          candle.volume,
          ingestedUtcMs,
        );
      }
    });
    txn.immediate();

    return validatedCandles.length;
  }

  queryCandles(query: QueryCandlesInput): Candle[] {
    const validProvider = assertVerifiedProvider(query.provider);
    const validSymbol = query.symbol.trim().toUpperCase();
    const validTf = TimeframeSchema.parse(query.tf);
    const priceScale = this.#getInstrumentPriceScale(validProvider, validSymbol);

    const conditions = ['provider = ?', 'symbol = ?', 'tf = ?'];
    const params: Array<string | number> = [validProvider, validSymbol, validTf];

    if (query.fromUtcMs !== undefined) {
      conditions.push('open_time_utc_ms >= ?');
      params.push(query.fromUtcMs);
    }
    if (query.toUtcMs !== undefined) {
      conditions.push('open_time_utc_ms <= ?');
      params.push(query.toUtcMs);
    }

    const whereClause = conditions.join(' AND ');
    const limit = query.limit !== undefined ? Math.min(Math.max(query.limit, 1), 5000) : undefined;

    let rows: RawCandleRow[];
    if (limit !== undefined) {
      rows = this.#sqlite
        .prepare(
          `SELECT open_time_utc_ms, close_time_utc_ms, open_scaled, high_scaled, low_scaled, close_scaled, volume
           FROM candles
           WHERE ${whereClause}
           ORDER BY open_time_utc_ms DESC
           LIMIT ?`,
        )
        .all(...params, limit) as RawCandleRow[];
      rows.reverse();
    } else {
      rows = this.#sqlite
        .prepare(
          `SELECT open_time_utc_ms, close_time_utc_ms, open_scaled, high_scaled, low_scaled, close_scaled, volume
           FROM candles
           WHERE ${whereClause}
           ORDER BY open_time_utc_ms ASC`,
        )
        .all(...params) as RawCandleRow[];
    }

    return rows.map((row) =>
      CandleSchema.parse({
        openTimeUtcMs: row.open_time_utc_ms,
        closeTimeUtcMs: row.close_time_utc_ms,
        open: formatScaledIntToDecimal(row.open_scaled, priceScale),
        high: formatScaledIntToDecimal(row.high_scaled, priceScale),
        low: formatScaledIntToDecimal(row.low_scaled, priceScale),
        close: formatScaledIntToDecimal(row.close_scaled, priceScale),
        volume: row.volume,
        isClosed: true,
      }),
    );
  }

  getLatestOpenTimeUtcMs(provider: string, symbol: string, tf: Timeframe): number | null {
    const validProvider = assertVerifiedProvider(provider);
    const validSymbol = symbol.trim().toUpperCase();
    const validTf = TimeframeSchema.parse(tf);

    const row = this.#sqlite
      .prepare(
        `SELECT open_time_utc_ms
         FROM candles
         WHERE provider = ? AND symbol = ? AND tf = ?
         ORDER BY open_time_utc_ms DESC
         LIMIT 1`,
      )
      .get(validProvider, validSymbol, validTf) as { open_time_utc_ms: number } | undefined;

    return row?.open_time_utc_ms ?? null;
  }

  countCandles(provider: string, symbol: string, tf: Timeframe): number {
    const validProvider = assertVerifiedProvider(provider);
    const validSymbol = symbol.trim().toUpperCase();
    const validTf = TimeframeSchema.parse(tf);

    const row = this.#sqlite
      .prepare('SELECT COUNT(*) AS count FROM candles WHERE provider = ? AND symbol = ? AND tf = ?')
      .get(validProvider, validSymbol, validTf) as { count: number };

    return row.count;
  }

  getCacheSummary(provider?: string): CandleCacheSummary {
    const rows = (
      provider !== undefined
        ? this.#sqlite
            .prepare(
              `SELECT symbol, tf, COUNT(*) AS count, MAX(ingested_utc_ms) AS max_ingested
               FROM candles
               WHERE provider = ?
               GROUP BY symbol, tf
               ORDER BY symbol ASC`,
            )
            .all(assertVerifiedProvider(provider))
        : this.#sqlite
            .prepare(
              `SELECT symbol, tf, COUNT(*) AS count, MAX(ingested_utc_ms) AS max_ingested
               FROM candles
               GROUP BY symbol, tf
               ORDER BY symbol ASC`,
            )
            .all()
    ) as Array<{ symbol: string; tf: string; count: number; max_ingested: number | null }>;

    let totalVerifiedCandles = 0;
    let lastIngestedUtcMs: number | null = null;
    const bySymbol: Record<string, number> = {};
    const readyTimeframesBySymbol: Record<string, Timeframe[]> = {};

    for (const row of rows) {
      totalVerifiedCandles += row.count;
      bySymbol[row.symbol] = (bySymbol[row.symbol] ?? 0) + row.count;
      if (row.count > 0) {
        const parsedTf = TimeframeSchema.safeParse(row.tf);
        if (parsedTf.success) {
          const list = readyTimeframesBySymbol[row.symbol] ?? [];
          if (!list.includes(parsedTf.data)) {
            list.push(parsedTf.data);
          }
          readyTimeframesBySymbol[row.symbol] = list;
        }
      }
      if (row.max_ingested !== null) {
        lastIngestedUtcMs =
          lastIngestedUtcMs === null
            ? row.max_ingested
            : Math.max(lastIngestedUtcMs, row.max_ingested);
      }
    }

    return {
      totalVerifiedCandles,
      lastIngestedUtcMs,
      bySymbol,
      readyTimeframesBySymbol,
    };
  }

  /**
   * Enforces `DATABASE.md §9` retention policy:
   * prunes `15m` candles older than 730 days (`2 years`) while keeping `1h`, `4h`, and `1D` indefinitely.
   */
  pruneExpired15mCandles(nowUtcMs = this.#clock.nowUtcMs()): number {
    const cutoffUtcMs = nowUtcMs - TWO_YEARS_MS;
    const result = this.#sqlite
      .prepare("DELETE FROM candles WHERE tf = '15m' AND open_time_utc_ms < ?")
      .run(cutoffUtcMs);
    return result.changes;
  }
}
