import type Database from 'better-sqlite3';
import { InstrumentSchema, type Clock, type Instrument } from '@liqora/contracts';

interface RawInstrumentRow {
  provider: string;
  symbol: string;
  asset_class: string;
  price_scale: number;
  qty_scale: number;
  tick_size: string;
  step_size: string;
  session_profile: string;
  is_watchlist: number;
  is_enabled: number;
  updated_utc_ms: number;
}

function mapInstrumentRow(row: RawInstrumentRow): Instrument {
  return InstrumentSchema.parse({
    provider: row.provider,
    symbol: row.symbol,
    assetClass: row.asset_class,
    priceScale: row.price_scale,
    qtyScale: row.qty_scale,
    tickSize: row.tick_size,
    stepSize: row.step_size,
    sessionProfile: row.session_profile,
    isWatchlist: row.is_watchlist === 1,
    isEnabled: row.is_enabled === 1,
    updatedUtcMs: row.updated_utc_ms,
  });
}

const PHASE1_DEFAULT_INSTRUMENTS: ReadonlyArray<Omit<Instrument, 'updatedUtcMs'>> = [
  {
    provider: 'binance-public',
    symbol: 'BTCUSDT',
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 5,
    tickSize: '0.01',
    stepSize: '0.00001',
    sessionProfile: 'CRYPTO_24_7',
    isWatchlist: true,
    isEnabled: true,
  },
  {
    provider: 'binance-public',
    symbol: 'ETHUSDT',
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 4,
    tickSize: '0.01',
    stepSize: '0.0001',
    sessionProfile: 'CRYPTO_24_7',
    isWatchlist: true,
    isEnabled: true,
  },
  {
    provider: 'binance-public',
    symbol: 'SOLUSDT',
    assetClass: 'CRYPTO',
    priceScale: 2,
    qtyScale: 3,
    tickSize: '0.01',
    stepSize: '0.001',
    sessionProfile: 'CRYPTO_24_7',
    isWatchlist: true,
    isEnabled: true,
  },
  {
    provider: 'exness-mt5',
    symbol: 'XAUUSD',
    assetClass: 'METAL',
    priceScale: 2,
    qtyScale: 2,
    tickSize: '0.01',
    stepSize: '0.01',
    sessionProfile: 'FX_NY_5PM',
    isWatchlist: true,
    isEnabled: true,
  },
  {
    provider: 'exness-mt5',
    symbol: 'EURUSD',
    assetClass: 'FOREX',
    priceScale: 5,
    qtyScale: 2,
    tickSize: '0.00001',
    stepSize: '0.01',
    sessionProfile: 'FX_NY_5PM',
    isWatchlist: true,
    isEnabled: true,
  },
  {
    provider: 'exness-mt5',
    symbol: 'NAS100',
    assetClass: 'INDEX',
    priceScale: 2,
    qtyScale: 2,
    tickSize: '0.01',
    stepSize: '0.01',
    sessionProfile: 'CME_INDEX',
    isWatchlist: true,
    isEnabled: true,
  },
];

/**
 * Instrument metadata repository (`instruments`, `DATABASE.md §6.1, §8`).
 * Note: `CHECK(provider != 'mock')` forbids persisting mock provider entries.
 */
export class InstrumentsRepo {
  readonly #sqlite: Database.Database;
  readonly #clock: Clock;

  constructor(sqlite: Database.Database, clock: Clock) {
    this.#sqlite = sqlite;
    this.#clock = clock;
  }

  list(options: { watchlistOnly?: boolean } = {}): Instrument[] {
    const sqlQuery = options.watchlistOnly
      ? 'SELECT * FROM instruments WHERE is_watchlist = 1 ORDER BY symbol ASC'
      : 'SELECT * FROM instruments ORDER BY symbol ASC';
    const rows = this.#sqlite.prepare(sqlQuery).all() as RawInstrumentRow[];
    return rows.map(mapInstrumentRow);
  }

  get(provider: string, symbol: string): Instrument | null {
    const row = this.#sqlite
      .prepare('SELECT * FROM instruments WHERE provider = ? AND symbol = ?')
      .get(provider, symbol) as RawInstrumentRow | undefined;
    return row ? mapInstrumentRow(row) : null;
  }

  upsert(instrument: Instrument): Instrument {
    const validated = InstrumentSchema.parse(instrument);
    this.#sqlite
      .prepare(
        `INSERT INTO instruments (
          provider, symbol, asset_class, price_scale, qty_scale, tick_size, step_size,
          session_profile, is_watchlist, is_enabled, updated_utc_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider, symbol) DO UPDATE SET
          asset_class = excluded.asset_class,
          price_scale = excluded.price_scale,
          qty_scale = excluded.qty_scale,
          tick_size = excluded.tick_size,
          step_size = excluded.step_size,
          session_profile = excluded.session_profile,
          is_watchlist = excluded.is_watchlist,
          is_enabled = excluded.is_enabled,
          updated_utc_ms = excluded.updated_utc_ms`,
      )
      .run(
        validated.provider,
        validated.symbol,
        validated.assetClass,
        validated.priceScale,
        validated.qtyScale,
        validated.tickSize,
        validated.stepSize,
        validated.sessionProfile,
        validated.isWatchlist ? 1 : 0,
        validated.isEnabled ? 1 : 0,
        validated.updatedUtcMs,
      );

    return validated;
  }

  seedPhase1Instruments(): Instrument[] {
    const nowUtcMs = this.#clock.nowUtcMs();
    const insertIgnore = this.#sqlite.prepare(`
      INSERT OR IGNORE INTO instruments (
        provider, symbol, asset_class, price_scale, qty_scale, tick_size, step_size,
        session_profile, is_watchlist, is_enabled, updated_utc_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const txn = this.#sqlite.transaction(() => {
      for (const item of PHASE1_DEFAULT_INSTRUMENTS) {
        insertIgnore.run(
          item.provider,
          item.symbol,
          item.assetClass,
          item.priceScale,
          item.qtyScale,
          item.tickSize,
          item.stepSize,
          item.sessionProfile,
          item.isWatchlist ? 1 : 0,
          item.isEnabled ? 1 : 0,
          nowUtcMs,
        );
      }
    });
    txn.immediate();

    return this.list();
  }
}
