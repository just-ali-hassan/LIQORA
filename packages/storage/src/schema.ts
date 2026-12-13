import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

/**
 * Phase 1 & Phase 2 SQLite Schema (`DATABASE.md §6.1, §6.7, §11`):
 *   - instruments
 *   - candles (Phase 2 — verified finalized bars only)
 *   - settings
 *   - risk_state
 *   - audit_events (trigger-locked append-only + hash-chained)
 */

export const instruments = sqliteTable(
  'instruments',
  {
    provider: text('provider').notNull(),
    symbol: text('symbol').notNull(),
    assetClass: text('asset_class').notNull(),
    priceScale: integer('price_scale').notNull(),
    qtyScale: integer('qty_scale').notNull(),
    tickSize: text('tick_size').notNull(),
    stepSize: text('step_size').notNull(),
    sessionProfile: text('session_profile').notNull(),
    isWatchlist: integer('is_watchlist').notNull().default(0),
    isEnabled: integer('is_enabled').notNull().default(1),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.symbol] }),
    check('chk_instruments_provider_not_mock', sql`${table.provider} != 'mock'`),
    check(
      'chk_instruments_asset_class',
      sql`${table.assetClass} IN ('CRYPTO','FOREX','METAL','INDEX','COMMODITY')`,
    ),
    check(
      'chk_instruments_price_scale',
      sql`${table.priceScale} >= 0 AND ${table.priceScale} <= 12`,
    ),
    check('chk_instruments_qty_scale', sql`${table.qtyScale} >= 0 AND ${table.qtyScale} <= 12`),
    check('chk_instruments_is_watchlist', sql`${table.isWatchlist} IN (0, 1)`),
    check('chk_instruments_is_enabled', sql`${table.isEnabled} IN (0, 1)`),
  ],
);

export const candles = sqliteTable(
  'candles',
  {
    provider: text('provider').notNull(),
    symbol: text('symbol').notNull(),
    tf: text('tf').notNull(),
    openTimeUtcMs: integer('open_time_utc_ms').notNull(),
    closeTimeUtcMs: integer('close_time_utc_ms').notNull(),
    openScaled: integer('open_scaled').notNull(),
    highScaled: integer('high_scaled').notNull(),
    lowScaled: integer('low_scaled').notNull(),
    closeScaled: integer('close_scaled').notNull(),
    volume: text('volume').notNull(),
    ingestedUtcMs: integer('ingested_utc_ms').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.symbol, table.tf, table.openTimeUtcMs] }),
    foreignKey({
      columns: [table.provider, table.symbol],
      foreignColumns: [instruments.provider, instruments.symbol],
    }),
    index('idx_candles_lookup').on(table.provider, table.symbol, table.tf, table.openTimeUtcMs),
    check('chk_candles_provider_not_mock', sql`${table.provider} NOT IN ('mock', 'mock-seeded')`),
    check('chk_candles_tf', sql`${table.tf} IN ('15m','1h','4h','1D')`),
    check('chk_candles_close_after_open', sql`${table.closeTimeUtcMs} > ${table.openTimeUtcMs}`),
    check('chk_candles_high_ge_low', sql`${table.highScaled} >= ${table.lowScaled}`),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  schemaVersion: integer('schema_version').notNull(),
  valueJson: text('value_json').notNull(),
  updatedUtcMs: integer('updated_utc_ms').notNull(),
});

export const riskState = sqliteTable(
  'risk_state',
  {
    scope: text('scope').primaryKey(),
    emergencyStopEngaged: integer('emergency_stop_engaged').notNull().default(0),
    emergencyStopReason: text('emergency_stop_reason'),
    emergencyStopAtUtcMs: integer('emergency_stop_at_utc_ms'),
    closeOpenPositionsOnStop: integer('close_open_positions_on_stop').notNull().default(0),
    dailyRealizedPnl: text('daily_realized_pnl').notNull().default('0'),
    dailyLossPct: real('daily_loss_pct').notNull().default(0.0),
    dailyTradeCount: integer('daily_trade_count').notNull().default(0),
    dailyWindowDateUtc: text('daily_window_date_utc').notNull(),
    weeklyRealizedPnl: text('weekly_realized_pnl').notNull().default('0'),
    weeklyLossPct: real('weekly_loss_pct').notNull().default(0.0),
    weeklyWindowStartUtc: text('weekly_window_start_utc').notNull(),
    consecutiveLosses: integer('consecutive_losses').notNull().default(0),
    tiltLocked: integer('tilt_locked').notNull().default(0),
    tiltLockReason: text('tilt_lock_reason'),
    tiltCooldownUntilUtcMs: integer('tilt_cooldown_until_utc_ms'),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    check('chk_risk_state_scope', sql`${table.scope} IN ('PAPER', 'LIVE')`),
    check('chk_risk_state_estop', sql`${table.emergencyStopEngaged} IN (0, 1)`),
    check('chk_risk_state_close_on_stop', sql`${table.closeOpenPositionsOnStop} IN (0, 1)`),
    check('chk_risk_state_tilt_locked', sql`${table.tiltLocked} IN (0, 1)`),
  ],
);

export const auditEvents = sqliteTable(
  'audit_events',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    eventId: text('event_id').notNull().unique(),
    eventType: text('event_type').notNull(),
    occurredUtcMs: integer('occurred_utc_ms').notNull(),
    source: text('source').notNull(),
    correlationId: text('correlation_id'),
    payloadJson: text('payload_json').notNull(),
    prevHash: text('prev_hash').notNull(),
    eventHash: text('event_hash').notNull(),
  },
  (table) => [
    index('idx_audit_type_time').on(table.eventType, table.occurredUtcMs),
    index('idx_audit_correlation').on(table.correlationId),
  ],
);
