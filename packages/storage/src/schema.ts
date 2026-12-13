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
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * Phase 1, 2 & 3 SQLite Schema (`DATABASE.md §6.1, §6.2, §6.7, §11`):
 *   - instruments
 *   - candles (Phase 2 — verified finalized bars only)
 *   - strategies, strategy_versions (trigger-locked immutable), signals, analysis_snapshots (Phase 3)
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

export const strategies = sqliteTable(
  'strategies',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull().unique(),
    description: text('description').notNull().default(''),
    isDefault: integer('is_default').notNull().default(0),
    isEnabled: integer('is_enabled').notNull().default(1),
    isArchived: integer('is_archived').notNull().default(0),
    archivedUtcMs: integer('archived_utc_ms'),
    activeVersionId: text('active_version_id'),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    uniqueIndex('idx_strategies_single_active')
      .on(table.isEnabled)
      .where(sql`${table.isEnabled} = 1 AND ${table.isArchived} = 0`),
    check('chk_strategies_is_default', sql`${table.isDefault} IN (0, 1)`),
    check('chk_strategies_is_enabled', sql`${table.isEnabled} IN (0, 1)`),
    check('chk_strategies_is_archived', sql`${table.isArchived} IN (0, 1)`),
  ],
);

export const strategyVersions = sqliteTable(
  'strategy_versions',
  {
    id: text('id').primaryKey(),
    strategyId: text('strategy_id')
      .notNull()
      .references(() => strategies.id),
    versionNumber: integer('version_number').notNull(),
    paramsJson: text('params_json').notNull(),
    ruleAstJson: text('rule_ast_json').notNull(),
    paramsHash: text('params_hash').notNull(),
    strategyHash: text('strategy_hash'),
    engineSchemaVersion: integer('engine_schema_version').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    uniqueIndex('idx_strategy_versions_unique').on(table.strategyId, table.versionNumber),
    check('chk_strategy_versions_number', sql`${table.versionNumber} >= 1`),
  ],
);

export const signals = sqliteTable(
  'signals',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    isMock: integer('is_mock').notNull().default(0),
    symbol: text('symbol').notNull(),
    tf: text('tf').notNull(),
    candleOpenUtcMs: integer('candle_open_utc_ms').notNull(),
    strategyVersionId: text('strategy_version_id')
      .notNull()
      .references(() => strategyVersions.id),
    poiId: text('poi_id').notNull(),
    direction: text('direction').notNull(),
    grade: text('grade').notNull(),
    evidenceJson: text('evidence_json').notNull(),
    invalidationPrice: text('invalidation_price').notNull(),
    entryPrice: text('entry_price').notNull(),
    slPrice: text('sl_price').notNull(),
    tp1Price: text('tp1_price').notNull(),
    tp2Price: text('tp2_price'),
    rrRatio: real('rr_ratio').notNull(),
    inputHash: text('input_hash').notNull(),
    aiRationaleJson: text('ai_rationale_json'),
    aiProvider: text('ai_provider'),
    aiGeneratedUtcMs: integer('ai_generated_utc_ms'),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    index('idx_signals_symbol_tf').on(table.symbol, table.tf, table.createdUtcMs),
    index('idx_signals_grade').on(table.grade, table.createdUtcMs),
    index('idx_signals_input_hash').on(table.inputHash),
    uniqueIndex('idx_signals_dedup').on(
      table.provider,
      table.symbol,
      table.tf,
      table.strategyVersionId,
      table.poiId,
      table.direction,
    ),
    check('chk_signals_is_mock', sql`${table.isMock} IN (0, 1)`),
    check('chk_signals_tf', sql`${table.tf} IN ('15m','1h','4h','1D')`),
    check('chk_signals_direction', sql`${table.direction} IN ('LONG','SHORT','NO_SETUP')`),
    check('chk_signals_grade', sql`${table.grade} IN ('A+','A','B','SKIP')`),
  ],
);

export const analysisSnapshots = sqliteTable(
  'analysis_snapshots',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    isMock: integer('is_mock').notNull().default(0),
    feedState: text('feed_state').notNull(),
    symbol: text('symbol').notNull(),
    tf: text('tf').notNull(),
    strategyVersionId: text('strategy_version_id')
      .notNull()
      .references(() => strategyVersions.id),
    evaluationNowUtcMs: integer('evaluation_now_utc_ms').notNull(),
    inputHash: text('input_hash').notNull(),
    ltfBias: text('ltf_bias').notNull(),
    htfOverallBias: text('htf_overall_bias').notNull(),
    snapshotJson: text('snapshot_json').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    index('idx_analysis_snapshots_lookup').on(
      table.provider,
      table.symbol,
      table.tf,
      table.evaluationNowUtcMs,
    ),
    index('idx_analysis_snapshots_hash').on(table.inputHash),
    check('chk_analysis_snapshots_is_mock', sql`${table.isMock} IN (0, 1)`),
    check(
      'chk_analysis_snapshots_feed_state',
      sql`${table.feedState} IN ('HEALTHY','MARKET_CLOSED','STALE')`,
    ),
    check('chk_analysis_snapshots_tf', sql`${table.tf} IN ('15m','1h','4h','1D')`),
    check(
      'chk_analysis_snapshots_ltf_bias',
      sql`${table.ltfBias} IN ('BULLISH','BEARISH','NEUTRAL')`,
    ),
    check(
      'chk_analysis_snapshots_htf_bias',
      sql`${table.htfOverallBias} IN ('BULLISH','BEARISH','NEUTRAL')`,
    ),
  ],
);

export const signalAiExplanations = sqliteTable(
  'signal_ai_explanations',
  {
    id: text('id').primaryKey(),
    signalId: text('signal_id')
      .notNull()
      .references(() => signals.id, { onDelete: 'cascade' }),
    promptVersion: text('prompt_version').notNull(),
    inputHash: text('input_hash').notNull(),
    explanationMode: text('explanation_mode').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    degradedReason: text('degraded_reason'),
    explanationJson: text('explanation_json').notNull(),
    tokenUsageJson: text('token_usage_json'),
    generatedUtcMs: integer('generated_utc_ms').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    uniqueIndex('idx_signal_ai_explanations_key').on(table.signalId, table.promptVersion),
    index('idx_signal_ai_explanations_hash').on(table.inputHash),
    check(
      'chk_signal_ai_explanations_mode',
      sql`${table.explanationMode} IN ('DETERMINISTIC_ONLY','AI_ENRICHED')`,
    ),
    check(
      'chk_signal_ai_explanations_provider',
      sql`${table.provider} IN ('gemini','ollama','deterministic-only')`,
    ),
    check('chk_signal_ai_explanations_latency', sql`${table.latencyMs} >= 0`),
  ],
);
