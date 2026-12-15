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

export const backtestRuns = sqliteTable(
  'backtest_runs',
  {
    id: text('id').primaryKey(),
    strategyId: text('strategy_id')
      .notNull()
      .references(() => strategies.id),
    strategyVersionId: text('strategy_version_id')
      .notNull()
      .references(() => strategyVersions.id),
    strategyVersion: integer('strategy_version').notNull(),
    strategyHash: text('strategy_hash').notNull(),
    provider: text('provider').notNull(),
    isMock: integer('is_mock').notNull().default(0),
    symbol: text('symbol').notNull(),
    tf: text('tf').notNull(),
    startUtcMs: integer('start_utc_ms').notNull(),
    endUtcMs: integer('end_utc_ms').notNull(),
    datasetHash: text('dataset_hash').notNull(),
    runHash: text('run_hash').notNull(),
    configJson: text('config_json').notNull(),
    costModelJson: text('cost_model_json').notNull(),
    initialBalance: text('initial_balance').notNull(),
    engineVersion: text('engine_version').notNull(),
    tradeCount: integer('trade_count').notNull().default(0),
    netPnl: text('net_pnl').notNull(),
    netPnlPct: real('net_pnl_pct').notNull(),
    winRate: real('win_rate').notNull(),
    profitFactor: real('profit_factor').notNull(),
    maxDrawdownPct: real('max_drawdown_pct').notNull(),
    avgWin: text('avg_win').notNull(),
    avgLoss: text('avg_loss').notNull(),
    avgRr: real('avg_rr').notNull(),
    gradeBreakdownJson: text('grade_breakdown_json').notNull(),
    metricsJson: text('metrics_json').notNull(),
    equityCurveJson: text('equity_curve_json').notNull(),
    tradeLogJson: text('trade_log_json').notNull(),
    status: text('status').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
    completedUtcMs: integer('completed_utc_ms'),
  },
  (table) => [
    index('idx_backtest_runs_created').on(table.createdUtcMs, table.id),
    index('idx_backtest_runs_symbol_tf').on(table.symbol, table.tf, table.createdUtcMs),
    check('chk_backtest_runs_strategy_version', sql`${table.strategyVersion} >= 1`),
    check('chk_backtest_runs_is_mock', sql`${table.isMock} IN (0, 1)`),
    check('chk_backtest_runs_tf', sql`${table.tf} IN ('15m','1h','4h','1D')`),
    check('chk_backtest_runs_window', sql`${table.endUtcMs} > ${table.startUtcMs}`),
    check('chk_backtest_runs_status', sql`${table.status} IN ('RUNNING','COMPLETED','FAILED')`),
  ],
);

export const backtestTrades = sqliteTable(
  'backtest_trades',
  {
    id: text('id').primaryKey(),
    backtestRunId: text('backtest_run_id')
      .notNull()
      .references(() => backtestRuns.id, { onDelete: 'cascade' }),
    tradeNumber: integer('trade_number').notNull(),
    side: text('side').notNull(),
    grade: text('grade').notNull(),
    signalConfirmedAtUtc: integer('signal_confirmed_at_utc').notNull(),
    entryUtcMs: integer('entry_utc_ms').notNull(),
    exitUtcMs: integer('exit_utc_ms').notNull(),
    entryPrice: text('entry_price').notNull(),
    effectiveEntryPrice: text('effective_entry_price').notNull(),
    slPrice: text('sl_price').notNull(),
    tpPrice: text('tp_price').notNull(),
    exitPrice: text('exit_price').notNull(),
    effectiveExitPrice: text('effective_exit_price').notNull(),
    qty: text('qty').notNull(),
    riskAmount: text('risk_amount').notNull(),
    fees: text('fees').notNull(),
    slippage: text('slippage').notNull(),
    grossPnl: text('gross_pnl').notNull(),
    pnl: text('pnl').notNull(),
    realizedRr: real('realized_rr').notNull(),
    exitReason: text('exit_reason').notNull(),
    evidenceJson: text('evidence_json').notNull(),
  },
  (table) => [
    index('idx_backtest_trades_run').on(table.backtestRunId, table.entryUtcMs, table.tradeNumber),
    check('chk_backtest_trades_side', sql`${table.side} IN ('BUY','SELL')`),
    check('chk_backtest_trades_grade', sql`${table.grade} IN ('A+','A','B','SKIP')`),
    check(
      'chk_backtest_trades_exit_reason',
      sql`${table.exitReason} IN ('TP','SL','INVALIDATION','END_OF_DATA')`,
    ),
  ],
);

export const paperAccounts = sqliteTable(
  'paper_accounts',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    mode: text('mode').notNull().default('PAPER_SIMULATED'),
    baseCurrency: text('base_currency').notNull().default('USDT'),
    initialBalance: text('initial_balance').notNull(),
    currentBalance: text('current_balance').notNull(),
    equity: text('equity').notNull(),
    unrealizedPnl: text('unrealized_pnl').notNull().default('0.00'),
    realizedPnl: text('realized_pnl').notNull().default('0.00'),
    usedMargin: text('used_margin').notNull().default('0.00'),
    freeMargin: text('free_margin').notNull(),
    openRiskAmount: text('open_risk_amount').notNull().default('0.00'),
    openRiskPct: real('open_risk_pct').notNull().default(0),
    consecutiveLosses: integer('consecutive_losses').notNull().default(0),
    dailyRealizedPnl: text('daily_realized_pnl').notNull().default('0.00'),
    dailyLossPct: real('daily_loss_pct').notNull().default(0),
    dailyTradeCount: integer('daily_trade_count').notNull().default(0),
    dailyWindowDateUtc: text('daily_window_date_utc').notNull(),
    tiltLocked: integer('tilt_locked').notNull().default(0),
    tiltLockReason: text('tilt_lock_reason'),
    isReplay: integer('is_replay').notNull().default(0),
    resetEpoch: integer('reset_epoch').notNull().default(0),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    index('idx_paper_accounts_replay').on(table.isReplay, table.createdUtcMs),
    check('chk_paper_accounts_mode', sql`${table.mode} = 'PAPER_SIMULATED'`),
    check('chk_paper_accounts_tilt_locked', sql`${table.tiltLocked} IN (0, 1)`),
    check('chk_paper_accounts_is_replay', sql`${table.isReplay} IN (0, 1)`),
  ],
);

export const paperAccountResets = sqliteTable(
  'paper_account_resets',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => paperAccounts.id),
    previousBalance: text('previous_balance').notNull(),
    previousEquity: text('previous_equity').notNull(),
    newInitialBalance: text('new_initial_balance').notNull(),
    reason: text('reason').notNull(),
    resetUtcMs: integer('reset_utc_ms').notNull(),
  },
  (table) => [index('idx_paper_account_resets_account').on(table.accountId, table.resetUtcMs)],
);

export const paperOrders = sqliteTable(
  'paper_orders',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => paperAccounts.id),
    resetEpoch: integer('reset_epoch').notNull().default(0),
    clientOrderId: text('client_order_id').notNull().unique(),
    signalId: text('signal_id').references(() => signals.id),
    strategyVersionId: text('strategy_version_id')
      .notNull()
      .references(() => strategyVersions.id),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    orderType: text('order_type').notNull(),
    qty: text('qty').notNull(),
    entryPrice: text('entry_price').notNull(),
    slPrice: text('sl_price').notNull(),
    tpPrice: text('tp_price').notNull(),
    invalidationPrice: text('invalidation_price'),
    status: text('status').notNull(),
    sourceContext: text('source_context').notNull(),
    filledQty: text('filled_qty').notNull().default('0'),
    avgFillPrice: text('avg_fill_price'),
    rejectReason: text('reject_reason'),
    payloadHash: text('payload_hash').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    index('idx_paper_orders_account').on(table.accountId, table.createdUtcMs, table.id),
    check('chk_paper_orders_side', sql`${table.side} IN ('BUY','SELL')`),
    check('chk_paper_orders_type', sql`${table.orderType} IN ('MARKET','LIMIT','STOP')`),
    check(
      'chk_paper_orders_status',
      sql`${table.status} IN ('PENDING','FILLED','PARTIALLY_FILLED','CANCELLED','REJECTED')`,
    ),
    check('chk_paper_orders_context', sql`${table.sourceContext} IN ('PAPER','REPLAY')`),
  ],
);

export const paperPositions = sqliteTable(
  'paper_positions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => paperAccounts.id),
    resetEpoch: integer('reset_epoch').notNull().default(0),
    entryOrderId: text('entry_order_id')
      .notNull()
      .references(() => paperOrders.id),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    qty: text('qty').notNull(),
    rawEntryPrice: text('raw_entry_price').notNull(),
    avgEntryPrice: text('avg_entry_price').notNull(),
    slPrice: text('sl_price').notNull(),
    tpPrice: text('tp_price').notNull(),
    invalidationPrice: text('invalidation_price'),
    riskAmount: text('risk_amount').notNull(),
    riskPct: real('risk_pct').notNull(),
    marginUsed: text('margin_used').notNull().default('0.00'),
    entryFee: text('entry_fee').notNull().default('0.00'),
    entrySlippage: text('entry_slippage').notNull().default('0.00'),
    unrealizedPnl: text('unrealized_pnl').notNull().default('0.00'),
    realizedPnl: text('realized_pnl').notNull().default('0.00'),
    feesPaid: text('fees_paid').notNull().default('0.00'),
    slippagePaid: text('slippage_paid').notNull().default('0.00'),
    status: text('status').notNull(),
    closeReason: text('close_reason'),
    exitPrice: text('exit_price'),
    effectiveExitPrice: text('effective_exit_price'),
    realizedRr: real('realized_rr'),
    openedUtcMs: integer('opened_utc_ms').notNull(),
    closedUtcMs: integer('closed_utc_ms'),
  },
  (table) => [
    index('idx_paper_positions_open').on(table.accountId, table.status),
    check('chk_paper_positions_side', sql`${table.side} IN ('LONG','SHORT')`),
    check('chk_paper_positions_status', sql`${table.status} IN ('OPEN','CLOSED')`),
  ],
);

export const paperFills = sqliteTable(
  'paper_fills',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => paperAccounts.id),
    resetEpoch: integer('reset_epoch').notNull().default(0),
    orderId: text('order_id')
      .notNull()
      .references(() => paperOrders.id),
    positionId: text('position_id')
      .notNull()
      .references(() => paperPositions.id),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    price: text('price').notNull(),
    qty: text('qty').notNull(),
    fee: text('fee').notNull(),
    slippage: text('slippage').notNull(),
    isExit: integer('is_exit').notNull().default(0),
    filledUtcMs: integer('filled_utc_ms').notNull(),
  },
  (table) => [
    index('idx_paper_fills_account').on(table.accountId, table.filledUtcMs, table.id),
    check('chk_paper_fills_side', sql`${table.side} IN ('BUY','SELL')`),
    check('chk_paper_fills_is_exit', sql`${table.isExit} IN (0, 1)`),
  ],
);

export const replaySessions = sqliteTable(
  'replay_sessions',
  {
    id: text('id').primaryKey(),
    paperAccountId: text('paper_account_id')
      .notNull()
      .references(() => paperAccounts.id),
    strategyVersionId: text('strategy_version_id')
      .notNull()
      .references(() => strategyVersions.id),
    provider: text('provider').notNull(),
    isMock: integer('is_mock').notNull().default(0),
    symbol: text('symbol').notNull(),
    tf: text('tf').notNull(),
    startUtcMs: integer('start_utc_ms').notNull(),
    endUtcMs: integer('end_utc_ms').notNull(),
    currentBarIndex: integer('current_bar_index').notNull().default(-1),
    totalBars: integer('total_bars').notNull().default(0),
    status: text('status').notNull(),
    configJson: text('config_json').notNull(),
    runHash: text('run_hash').notNull(),
    lastSnapshotJson: text('last_snapshot_json'),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    index('idx_replay_sessions_created').on(table.createdUtcMs, table.id),
    check('chk_replay_sessions_is_mock', sql`${table.isMock} IN (0, 1)`),
    check('chk_replay_sessions_tf', sql`${table.tf} IN ('15m','1h','4h','1D')`),
    check('chk_replay_sessions_window', sql`${table.endUtcMs} > ${table.startUtcMs}`),
    check('chk_replay_sessions_status', sql`${table.status} IN ('ACTIVE','PAUSED','COMPLETED')`),
  ],
);

export const journalEntries = sqliteTable(
  'journal_entries',
  {
    id: text('id').primaryKey(),
    environment: text('environment').notNull(),
    signalId: text('signal_id').references(() => signals.id),
    paperPositionId: text('paper_position_id').references(() => paperPositions.id),
    backtestTradeId: text('backtest_trade_id').references(() => backtestTrades.id),
    livePositionId: text('live_position_id'),
    strategyVersionId: text('strategy_version_id').references(() => strategyVersions.id),
    symbol: text('symbol').notNull(),
    tf: text('tf').notNull(),
    side: text('side'),
    setupGrade: text('setup_grade'),
    plannedJson: text('planned_json').notNull(),
    actualJson: text('actual_json').notNull(),
    ruleContextJson: text('rule_context_json').notNull(),
    tagsJson: text('tags_json').notNull().default('[]'),
    emotionNotes: text('emotion_notes').notNull().default(''),
    ownerNotes: text('owner_notes').notNull().default(''),
    aiReviewJson: text('ai_review_json'),
    openedUtcMs: integer('opened_utc_ms').notNull(),
    closedUtcMs: integer('closed_utc_ms'),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    index('idx_journal_opened').on(table.symbol, table.openedUtcMs, table.id),
    index('idx_journal_environment').on(table.environment, table.openedUtcMs, table.id),
    check(
      'chk_journal_entries_env',
      sql`${table.environment} IN ('MANUAL','PAPER','BACKTEST','LIVE')`,
    ),
    check('chk_journal_entries_tf', sql`${table.tf} IN ('15m','1h','4h','1D')`),
    check(
      'chk_journal_entries_side',
      sql`${table.side} IS NULL OR ${table.side} IN ('LONG','SHORT')`,
    ),
    check(
      'chk_journal_entries_grade',
      sql`${table.setupGrade} IS NULL OR ${table.setupGrade} IN ('A+','A','B','SKIP')`,
    ),
    check(
      'chk_journal_entries_single_trade_link',
      sql`((CASE WHEN ${table.paperPositionId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.backtestTradeId} IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN ${table.livePositionId} IS NOT NULL THEN 1 ELSE 0 END)) <= 1`,
    ),
  ],
);

export const journalAttachments = sqliteTable(
  'journal_attachments',
  {
    id: text('id').primaryKey(),
    journalEntryId: text('journal_entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'cascade' }),
    relPath: text('rel_path').notNull().unique(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    sha256: text('sha256').notNull(),
    caption: text('caption').notNull().default(''),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    index('idx_journal_attachments_entry').on(table.journalEntryId, table.createdUtcMs),
    check('chk_journal_attachments_mime', sql`${table.mimeType} IN ('image/png','image/webp')`),
    check(
      'chk_journal_attachments_size',
      sql`${table.byteSize} > 0 AND ${table.byteSize} <= 10485760`,
    ),
  ],
);

export const journalAiReviews = sqliteTable(
  'journal_ai_reviews',
  {
    id: text('id').primaryKey(),
    journalEntryId: text('journal_entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'cascade' }),
    promptVersion: text('prompt_version').notNull(),
    inputHash: text('input_hash').notNull(),
    reviewMode: text('review_mode').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    latencyMs: integer('latency_ms').notNull(),
    degradedReason: text('degraded_reason'),
    reviewJson: text('review_json').notNull(),
    tokenUsageJson: text('token_usage_json'),
    generatedUtcMs: integer('generated_utc_ms').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    uniqueIndex('idx_journal_ai_reviews_key').on(table.journalEntryId, table.promptVersion),
    index('idx_journal_ai_reviews_hash').on(table.inputHash),
    check(
      'chk_journal_ai_reviews_mode',
      sql`${table.reviewMode} IN ('DETERMINISTIC_ONLY','AI_ENRICHED')`,
    ),
    check(
      'chk_journal_ai_reviews_provider',
      sql`${table.provider} IN ('gemini','ollama','deterministic-only')`,
    ),
    check('chk_journal_ai_reviews_latency', sql`${table.latencyMs} >= 0`),
  ],
);

export const alertRules = sqliteTable(
  'alert_rules',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    eventType: text('event_type').notNull(),
    isEnabled: integer('is_enabled').notNull().default(1),
    minGrade: text('min_grade'),
    symbolsJson: text('symbols_json').notNull().default('[]'),
    channelsJson: text('channels_json').notNull(),
    cooldownMs: integer('cooldown_ms').notNull().default(60000),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    index('idx_alert_rules_event').on(table.eventType, table.isEnabled),
    check('chk_alert_rules_enabled', sql`${table.isEnabled} IN (0, 1)`),
    check(
      'chk_alert_rules_min_grade',
      sql`${table.minGrade} IS NULL OR ${table.minGrade} IN ('A+','A','B')`,
    ),
    check('chk_alert_rules_cooldown', sql`${table.cooldownMs} >= 0`),
  ],
);

export const alertEvents = sqliteTable(
  'alert_events',
  {
    id: text('id').primaryKey(),
    ruleId: text('rule_id').references(() => alertRules.id, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    severity: text('severity').notNull(),
    symbol: text('symbol'),
    tf: text('tf'),
    dedupKey: text('dedup_key'),
    title: text('title').notNull(),
    message: text('message').notNull(),
    screenRef: text('screen_ref'),
    payloadJson: text('payload_json').notNull(),
    acknowledged: integer('acknowledged').notNull().default(0),
    acknowledgedUtcMs: integer('acknowledged_utc_ms'),
    occurredUtcMs: integer('occurred_utc_ms').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    index('idx_alert_events_occurred').on(table.occurredUtcMs, table.id),
    index('idx_alert_events_type_symbol').on(table.eventType, table.symbol, table.occurredUtcMs),
    index('idx_alert_events_dedup').on(table.dedupKey),
    check('chk_alert_events_severity', sql`${table.severity} IN ('INFO','WARNING','CRITICAL')`),
    check('chk_alert_events_ack', sql`${table.acknowledged} IN (0, 1)`),
  ],
);

export const alertDeliveries = sqliteTable(
  'alert_deliveries',
  {
    id: text('id').primaryKey(),
    alertEventId: text('alert_event_id')
      .notNull()
      .references(() => alertEvents.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    status: text('status').notNull(),
    attemptCount: integer('attempt_count').notNull().default(1),
    providerMessageId: text('provider_message_id'),
    errorMessage: text('error_message'),
    suppressedReason: text('suppressed_reason'),
    dispatchedUtcMs: integer('dispatched_utc_ms').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    index('idx_alert_deliveries_event').on(table.alertEventId),
    index('idx_alert_deliveries_channel_status').on(
      table.channel,
      table.status,
      table.dispatchedUtcMs,
    ),
    check(
      'chk_alert_deliveries_channel',
      sql`${table.channel} IN ('IN_APP_TOAST','AUDIO_CHIME','BROWSER_NOTIFICATION','TELEGRAM')`,
    ),
    check(
      'chk_alert_deliveries_status',
      sql`${table.status} IN ('SENT','FAILED','SUPPRESSED_COOLDOWN','SKIPPED_DISABLED','SKIPPED_UNCONFIGURED')`,
    ),
    check('chk_alert_deliveries_attempts', sql`${table.attemptCount} >= 0`),
  ],
);

export const liveAccounts = sqliteTable(
  'live_accounts',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    executionTarget: text('execution_target').notNull().default('testnet'),
    accountLabel: text('account_label').notNull(),
    baseCurrency: text('base_currency').notNull().default('USDT'),
    lastSyncedBalance: text('last_synced_balance').notNull(),
    lastSyncedEquity: text('last_synced_equity').notNull(),
    peakEquity: text('peak_equity').notNull().default('0'),
    lastSyncedUtcMs: integer('last_synced_utc_ms').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    uniqueIndex('idx_live_accounts_target_provider').on(table.executionTarget, table.provider),
    check('chk_live_accounts_target', sql`${table.executionTarget} IN ('testnet','live')`),
  ],
);

export const approvalRequests = sqliteTable(
  'approval_requests',
  {
    id: text('id').primaryKey(),
    clientOrderId: text('client_order_id').notNull().unique(),
    signalId: text('signal_id'),
    strategyId: text('strategy_id').notNull(),
    provider: text('provider').notNull().default('binance-spot-testnet'),
    executionTarget: text('execution_target').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    orderType: text('order_type').notNull(),
    entryPrice: text('entry_price').notNull(),
    stopLoss: text('stop_loss').notNull(),
    takeProfit: text('take_profit').notNull(),
    quantity: text('quantity').notNull(),
    riskAmount: text('risk_amount').notNull(),
    riskPercent: real('risk_percent').notNull(),
    filledQuantity: text('filled_quantity').notNull().default('0'),
    brokerOrderId: text('broker_order_id'),
    riskSnapshotJson: text('risk_snapshot_json').notNull(),
    approvalHash: text('approval_hash').notNull(),
    status: text('status').notNull(),
    decisionReason: text('decision_reason'),
    createdAtUtcMs: integer('created_at_utc_ms').notNull(),
    expiresAtUtcMs: integer('expires_at_utc_ms').notNull(),
    approvedAtUtcMs: integer('approved_at_utc_ms'),
    dispatchedAtUtcMs: integer('dispatched_at_utc_ms'),
    terminalAtUtcMs: integer('terminal_at_utc_ms'),
  },
  (table) => [
    index('idx_approval_requests_status').on(table.status, table.expiresAtUtcMs),
    index('idx_approval_requests_created').on(table.createdAtUtcMs, table.id),
    check('chk_approval_requests_target', sql`${table.executionTarget} IN ('testnet','live')`),
    check('chk_approval_requests_side', sql`${table.side} IN ('BUY','SELL')`),
    check('chk_approval_requests_type', sql`${table.orderType} IN ('MARKET','LIMIT','STOP')`),
    check(
      'chk_approval_requests_status',
      sql`${table.status} IN ('PENDING','APPROVED','DISPATCHED','FILLED','PARTIAL','REJECTED','EXPIRED','CANCELLED')`,
    ),
  ],
);

export const liveOrders = sqliteTable(
  'live_orders',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => liveAccounts.id),
    approvalRequestId: text('approval_request_id').references(() => approvalRequests.id),
    clientOrderId: text('client_order_id').notNull().unique(),
    brokerOrderId: text('broker_order_id'),
    executionTarget: text('execution_target').notNull(),
    provider: text('provider').notNull(),
    strategyId: text('strategy_id').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    orderType: text('order_type').notNull(),
    qty: text('qty').notNull(),
    entryPrice: text('entry_price').notNull(),
    slPrice: text('sl_price').notNull(),
    tpPrice: text('tp_price').notNull(),
    filledQty: text('filled_qty').notNull().default('0'),
    avgFillPrice: text('avg_fill_price'),
    payloadHash: text('payload_hash').notNull(),
    mode: text('mode').notNull().default('APPROVAL'),
    status: text('status').notNull(),
    rejectReason: text('reject_reason'),
    reconciliationNote: text('reconciliation_note'),
    createdUtcMs: integer('created_utc_ms').notNull(),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    index('idx_live_orders_status').on(table.status, table.updatedUtcMs),
    index('idx_live_orders_created').on(table.createdUtcMs, table.id),
    check('chk_live_orders_target', sql`${table.executionTarget} IN ('testnet','live')`),
    check('chk_live_orders_side', sql`${table.side} IN ('BUY','SELL')`),
    check('chk_live_orders_type', sql`${table.orderType} IN ('MARKET','LIMIT','STOP')`),
    check('chk_live_orders_mode', sql`${table.mode} IN ('APPROVAL','TURBO')`),
    check(
      'chk_live_orders_status',
      sql`${table.status} IN ('SUBMITTING','ACKNOWLEDGED','PARTIALLY_FILLED','FILLED','CANCELLED','BROKER_REJECTED','UNKNOWN','CLOSED')`,
    ),
  ],
);

export const livePositions = sqliteTable(
  'live_positions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => liveAccounts.id),
    entryOrderId: text('entry_order_id')
      .notNull()
      .references(() => liveOrders.id),
    executionTarget: text('execution_target').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    qty: text('qty').notNull(),
    avgEntryPrice: text('avg_entry_price').notNull(),
    slPrice: text('sl_price').notNull(),
    tpPrice: text('tp_price').notNull(),
    riskAmount: text('risk_amount').notNull(),
    riskPct: real('risk_pct').notNull(),
    status: text('status').notNull(),
    realizedPnl: text('realized_pnl').notNull().default('0'),
    openedUtcMs: integer('opened_utc_ms').notNull(),
    closedUtcMs: integer('closed_utc_ms'),
  },
  (table) => [
    index('idx_live_positions_open').on(table.accountId, table.status),
    check('chk_live_positions_target', sql`${table.executionTarget} IN ('testnet','live')`),
    check('chk_live_positions_side', sql`${table.side} IN ('LONG','SHORT')`),
    check('chk_live_positions_status', sql`${table.status} IN ('OPEN','CLOSED')`),
  ],
);

export const liveFills = sqliteTable(
  'live_fills',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => liveOrders.id),
    brokerFillId: text('broker_fill_id').notNull().unique(),
    executionTarget: text('execution_target').notNull(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    price: text('price').notNull(),
    qty: text('qty').notNull(),
    fee: text('fee').notNull(),
    feeAsset: text('fee_asset').notNull(),
    filledUtcMs: integer('filled_utc_ms').notNull(),
  },
  (table) => [
    index('idx_live_fills_order').on(table.orderId, table.filledUtcMs),
    index('idx_live_fills_filled').on(table.filledUtcMs, table.id),
    check('chk_live_fills_target', sql`${table.executionTarget} IN ('testnet','live')`),
    check('chk_live_fills_side', sql`${table.side} IN ('BUY','SELL')`),
  ],
);

export const turboState = sqliteTable(
  'turbo_state',
  {
    id: text('id').primaryKey(),
    status: text('status').notNull().default('DISARMED'),
    disarmReason: text('disarm_reason'),
    armedAtUtcMs: integer('armed_at_utc_ms'),
    expiresAtUtcMs: integer('expires_at_utc_ms'),
    disarmedAtUtcMs: integer('disarmed_at_utc_ms'),
    policyJson: text('policy_json').notNull(),
    policyHash: text('policy_hash').notNull(),
    pinnedStrategyId: text('pinned_strategy_id').notNull(),
    pinnedStrategyVersion: integer('pinned_strategy_version').notNull(),
    pinnedStrategyHash: text('pinned_strategy_hash').notNull(),
    dailyWindowDateUtc: text('daily_window_date_utc'),
    ordersDispatchedToday: integer('orders_dispatched_today').notNull().default(0),
    lastOrderAtBySymbolJson: text('last_order_at_by_symbol_json').notNull().default('{}'),
    lastDispatchedClientOrderId: text('last_dispatched_client_order_id'),
    ownerAttestedAtUtcMs: integer('owner_attested_at_utc_ms'),
    sequence: integer('sequence').notNull().default(0),
    updatedUtcMs: integer('updated_utc_ms').notNull(),
  },
  (table) => [
    check('chk_turbo_state_singleton', sql`${table.id} = 'default'`),
    check('chk_turbo_state_status', sql`${table.status} IN ('DISARMED','ARMED','AUTO_DISARMED')`),
  ],
);

export const turboEvaluations = sqliteTable(
  'turbo_evaluations',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    dedupKey: text('dedup_key').notNull().unique(),
    signalId: text('signal_id'),
    symbol: text('symbol').notNull(),
    timeframe: text('timeframe').notNull(),
    candleCloseTimeUtcMs: integer('candle_close_time_utc_ms').notNull(),
    strategyId: text('strategy_id').notNull(),
    strategyVersion: integer('strategy_version').notNull(),
    strategyHash: text('strategy_hash').notNull(),
    policyHash: text('policy_hash').notNull(),
    executionTarget: text('execution_target').notNull(),
    verdict: text('verdict').notNull(),
    outcome: text('outcome').notNull(),
    disarmReason: text('disarm_reason'),
    blockReasonsJson: text('block_reasons_json').notNull().default('[]'),
    riskVetoesJson: text('risk_vetoes_json').notNull().default('[]'),
    liveOrderId: text('live_order_id').references(() => liveOrders.id),
    brokerOrderId: text('broker_order_id'),
    detail: text('detail'),
    evaluatedAtUtcMs: integer('evaluated_at_utc_ms').notNull(),
    createdUtcMs: integer('created_utc_ms').notNull(),
  },
  (table) => [
    uniqueIndex('idx_turbo_eval_candle_dedup').on(
      table.symbol,
      table.timeframe,
      table.candleCloseTimeUtcMs,
      table.strategyHash,
    ),
    index('idx_turbo_eval_evaluated').on(table.evaluatedAtUtcMs, table.id),
    index('idx_turbo_eval_outcome').on(table.outcome, table.evaluatedAtUtcMs),
    check('chk_turbo_eval_tf', sql`${table.timeframe} IN ('15m','1h','4h','1D')`),
    check('chk_turbo_eval_target', sql`${table.executionTarget} IN ('testnet','live')`),
    check('chk_turbo_eval_verdict', sql`${table.verdict} IN ('ALLOW_AUTO_DISPATCH','BLOCK')`),
    check(
      'chk_turbo_eval_outcome',
      sql`${table.outcome} IN ('DISPATCHED','BLOCKED','AUTO_DISARMED','SKIPPED_NOT_ARMED','BROKER_REJECTED','BROKER_UNKNOWN')`,
    ),
  ],
);
