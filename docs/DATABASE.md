# LIQORA — Database & Local Storage Specification

**Document Version:** 1.0  
**Status:** Approved Baseline (Pre-Implementation)  
**Related Specs:** [PRD.md](./PRD.md) | [ARCHITECTURE.md](./ARCHITECTURE.md) | [DESIGN.md](./DESIGN.md)

---

## 1. Purpose & Persistence Principles

This document defines the SQLite database schema, precision rules, physical table isolation, immutability triggers, retention schedule, online backup policy, and boot integrity verification for **LIQORA**.

### Core Persistence Principles
1. **Local-First & Outside Git:** All runtime databases, disk attachments, and backups reside outside the repository under `LIQORA_DATA_DIR`.
2. **Strict UTC Storage:** Every timestamp column (`*_utc_ms`) stores UTC epoch milliseconds (`INTEGER`). Timezone conversions (`America/New_York`, `Asia/Karachi`) happen strictly in display/session calculation layers.
3. **Mock Data Never Persisted:** Only finalized closed candles from verified adapters are written to `candles`. Mock candles are deterministically regenerated in memory from fixed seeds.
4. **Zero Secrets in SQLite:** API keys, broker secrets, LLM keys, and plaintext PINs/passphrases are never written to SQLite (see `AUTHENTICATION_AND_SECURITY.md`).
5. **Physical Paper vs. Live Isolation:** Paper trading (`paper_*`) and live execution (`live_*`) occupy physically separate table families—preventing cross-contamination by construction.
6. **Tamper-Evident Immutability:** `audit_events` and `strategy_versions` are protected by SQLite `BEFORE UPDATE` and `BEFORE DELETE` triggers plus cryptographic hash chaining.

---

## 2. Data Directory Layout & OS Defaults

Runtime data location is configured via `LIQORA_DATA_DIR` (resolved outside the workspace):

| OS | Default `LIQORA_DATA_DIR` Path |
| :--- | :--- |
| **Windows (Primary)** | `%LOCALAPPDATA%\LIQORA\` |
| **macOS** | `~/Library/Application Support/LIQORA/` |
| **Linux** | `${XDG_DATA_HOME:-~/.local/share}/liqora/` |

```text
<LIQORA_DATA_DIR>/
├── liqora.db                 # Primary SQLite database (WAL mode)
├── liqora.db-wal             # Write-ahead log
├── liqora.db-shm             # Shared-memory index
├── attachments/
│   └── YYYY/
│       └── MM/
│           └── <ULID>.png    # Validated PNG/WebP journal screenshots
└── backups/
    ├── daily/
    │   └── liqora-YYYY-MM-DD.db
    └── pre-migration/
        └── liqora-v<N>-<UTC>.db
```

---

## 3. SQLite Engine Configuration & Mandatory Pragmas

Every connection opened by `packages/storage` (`better-sqlite3`) immediately executes the following pragmas before any query or migration runs:

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
```

| Pragma | Purpose |
| :--- | :--- |
| `journal_mode = WAL` | Enables concurrent non-blocking reads alongside single-writer commits. |
| `foreign_keys = ON` | Enforces referential integrity across all foreign keys and cascades. |
| `synchronous = FULL` | Guarantees durability against unexpected desktop power loss or OS crash. |
| `busy_timeout = 5000` | Waits up to `5,000 ms` on transient SQLite lock contention instead of failing immediately. |

---

## 4. Data Types, Precision & Identifier Conventions

| Domain Value | SQLite Type | Precision / Format Rule |
| :--- | :--- | :--- |
| **Entity IDs** | `TEXT` | 26-character Crockford Base32 **ULID** (time-sortable, URL- and filename-safe). |
| **Timestamps** | `INTEGER` | UTC epoch milliseconds (`*_utc_ms`). Never local timezone strings. |
| **Candle OHLC** | `INTEGER` | Scaled integer: `Math.round(price * 10^price_scale)` using `instruments.price_scale`. Exact, compact, zero float drift. |
| **Candle Volume** | `TEXT` | Canonical decimal string (overflow guard preventing high-volume crypto pairs from exceeding `Number.MAX_SAFE_INTEGER`). |
| **Order / Fill / Risk Money & Qty** | `TEXT` | Canonical fixed-precision decimal string normalized to instrument `tick_size` / `step_size` (matches Risk Engine `payloadHash`). |
| **Analytics Ratios & Percentages** | `REAL` | IEEE-754 float strictly for derived metrics (`win_rate`, `max_drawdown_pct`, `rr_ratio`, `profit_factor`). |
| **Structured Payloads** | `TEXT` | UTF-8 JSON validated via Zod schemas in `packages/contracts` before persistence. |

---

## 5. Entity-Relationship Diagram

```mermaid
erDiagram
    instruments ||--o{ candles : "stores closed bars"
    strategies ||--o{ strategy_versions : "owns immutable versions"
    strategy_versions ||--o{ signals : "generates"
    strategy_versions ||--o{ backtest_runs : "evaluated in"
    backtest_runs ||--o{ backtest_trades : "records"

    paper_accounts ||--o{ paper_orders : "places"
    paper_accounts ||--o{ paper_positions : "holds"
    paper_orders ||--o{ paper_fills : "executes"
    paper_orders ||--o| paper_positions : "opens"
    signals ||--o{ paper_orders : "triggers optionally"

    live_accounts ||--o{ live_orders : "places"
    live_accounts ||--o{ live_positions : "holds"
    approval_requests ||--o| live_orders : "authorizes"
    live_orders ||--o{ live_fills : "executes"
    live_orders ||--o| live_positions : "opens"
    signals ||--o{ approval_requests : "proposes"
    signals ||--o{ live_orders : "triggers in turbo"

    signals ||--o{ journal_entries : "linked to"
    paper_positions ||--o{ journal_entries : "reviewed in"
    backtest_trades ||--o{ journal_entries : "reviewed in"
    live_positions ||--o{ journal_entries : "reviewed in"
    journal_entries ||--o{ journal_attachments : "stores screenshots"
    journal_entries ||--o{ journal_ai_reviews : "caches AI review"
    alert_rules ||--o{ alert_events : "triggers"
    alert_events ||--o{ alert_deliveries : "tracks delivery"
```

*(Isolated state tables `risk_state`, `settings`, `audit_events`, and `schema_migrations` operate as global system ledgers without foreign-key coupling to mutable trading entities.)*

---

## 6. Schema Reference

### 6.1 Market Reference & Verified Candles

#### `instruments`
Stores instrument metadata, scaling precision, and session calendar rules so `priceScale` and scheduled closure logic are never hardcoded or silently mismatched.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `provider` | `TEXT` | `NOT NULL, CHECK(provider != 'mock')` | Verified provider ID (e.g., `binance-public`, `exness-mt5`) |
| `symbol` | `TEXT` | `NOT NULL` | Normalized symbol (e.g., `BTCUSDT`, `XAUUSD`) |
| `asset_class` | `TEXT` | `NOT NULL, CHECK(asset_class IN ('CRYPTO','FOREX','METAL','INDEX','COMMODITY'))` | Asset category |
| `price_scale` | `INTEGER` | `NOT NULL, CHECK(price_scale >= 0 AND price_scale <= 12)` | Decimal exponent for candle OHLC scaling |
| `qty_scale` | `INTEGER` | `NOT NULL, CHECK(qty_scale >= 0 AND qty_scale <= 12)` | Decimal exponent for quantity formatting |
| `tick_size` | `TEXT` | `NOT NULL` | Canonical decimal string (e.g., `0.01`) |
| `step_size` | `TEXT` | `NOT NULL` | Canonical decimal string (e.g., `0.0001`) |
| `session_profile` | `TEXT` | `NOT NULL` | Calendar identifier (`CRYPTO_24_7`, `FX_NY_5PM`, `CME_INDEX`, etc.) |
| `is_watchlist` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_watchlist IN (0,1))` | Default UI watchlist toggle |
| `is_enabled` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK(is_enabled IN (0,1))` | Instrument whitelist flag |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last metadata sync timestamp |

- **Primary Key:** `PRIMARY KEY (provider, symbol)`

#### `candles`
Stores finalized closed candles from verified providers only.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `provider` | `TEXT` | `NOT NULL, CHECK(provider NOT IN ('mock', 'mock-seeded'))` | Verified provider ID |
| `symbol` | `TEXT` | `NOT NULL` | Instrument symbol |
| `tf` | `TEXT` | `NOT NULL, CHECK(tf IN ('15m','1h','4h','1D'))` | Candle timeframe |
| `open_time_utc_ms` | `INTEGER` | `NOT NULL` | Bar open UTC epoch ms |
| `close_time_utc_ms` | `INTEGER` | `NOT NULL, CHECK(close_time_utc_ms > open_time_utc_ms)` | Bar close UTC epoch ms |
| `open_scaled` | `INTEGER` | `NOT NULL` | `round(open * 10^price_scale)` |
| `high_scaled` | `INTEGER` | `NOT NULL` | `round(high * 10^price_scale)` |
| `low_scaled` | `INTEGER` | `NOT NULL, CHECK(high_scaled >= low_scaled)` | `round(low * 10^price_scale)` |
| `close_scaled` | `INTEGER` | `NOT NULL` | `round(close * 10^price_scale)` |
| `volume` | `TEXT` | `NOT NULL` | Canonical decimal volume (overflow-safe) |
| `ingested_utc_ms` | `INTEGER` | `NOT NULL` | Local ingestion timestamp |

- **Primary Key:** `PRIMARY KEY (provider, symbol, tf, open_time_utc_ms)`
- **Foreign Key:** `FOREIGN KEY (provider, symbol) REFERENCES instruments(provider, symbol)`
- **Index:** `idx_candles_lookup ON candles(provider, symbol, tf, open_time_utc_ms DESC)`

---

### 6.2 Strategies, Immutable Versions & Signals

#### `strategies`
Mutable header record for strategy naming and enablement.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `slug` | `TEXT` | `UNIQUE NOT NULL` | Stable machine identifier (e.g., `smc-ict-baseline`) |
| `name` | `TEXT` | `UNIQUE NOT NULL` | Display name |
| `description` | `TEXT` | `NOT NULL DEFAULT ''` | Summary |
| `is_default` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_default IN (0,1))` | Built-in SMC/ICT baseline marker (protected from delete/overwrite) |
| `is_enabled` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK(is_enabled IN (0,1))` | Active evaluation toggle (single-active-strategy partial unique index) |
| `is_archived` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1))` | Soft-archive flag for custom strategies (Phase 5) |
| `archived_utc_ms` | `INTEGER` | `NULL` | Archive timestamp when `is_archived = 1` |
| `active_version_id` | `TEXT` | `NULL` | Points to current immutable version |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last metadata update |

- **Indexes:**
  - `UNIQUE idx_strategies_single_active ON strategies(is_enabled) WHERE is_enabled = 1 AND is_archived = 0`

#### `strategy_versions` (Trigger-Locked Immutable)
Every parameter tweak or custom rule edit creates a new version row. Existing rows are immutable via SQLite triggers (`§7`).

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `strategy_id` | `TEXT` | `NOT NULL REFERENCES strategies(id)` | Parent strategy |
| `version_number` | `INTEGER` | `NOT NULL CHECK(version_number >= 1)` | Sequential per strategy |
| `params_json` | `TEXT` | `NOT NULL` | Mechanical parameters (`swingLookback`, `bosMode`, `minFvgAtr`, etc.) |
| `rule_ast_json` | `TEXT` | `NOT NULL` | Explicit deterministic condition AST |
| `params_hash` | `TEXT` | `NOT NULL` | `SHA-256` of canonical `(params_json + rule_ast_json)` |
| `strategy_hash` | `TEXT` | `NULL` | Canonical `SHA-256` from `computeStrategyHash(params, ruleAst)` (Phase 5) |
| `engine_schema_version` | `INTEGER` | `NOT NULL` | Analysis engine compatibility version |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |

- **Unique Constraint:** `UNIQUE(strategy_id, version_number)`

#### `signals`
Stores deterministic setup detections and grading separately from nullable AI explanations.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `provider` | `TEXT` | `NOT NULL` | Source provider (`binance-public`, `mock-seeded`, etc.) |
| `is_mock` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_mock IN (0,1))` | Explicit mock provenance flag (`1` when mock) |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `tf` | `TEXT` | `NOT NULL, CHECK(tf IN ('15m','1h','4h','1D'))` | Entry timeframe |
| `candle_open_utc_ms` | `INTEGER` | `NOT NULL` | Closed trigger bar timestamp |
| `strategy_version_id` | `TEXT` | `NOT NULL REFERENCES strategy_versions(id)` | Exact rule snapshot |
| `poi_id` | `TEXT` | `NOT NULL` | Anchored POI identifier (dedup key component) |
| `direction` | `TEXT` | `NOT NULL, CHECK(direction IN ('LONG','SHORT','NO_SETUP'))` | Directional bias/trigger |
| `grade` | `TEXT` | `NOT NULL, CHECK(grade IN ('A+','A','B','SKIP'))` | Deterministic Setup Grade |
| `evidence_json` | `TEXT` | `NOT NULL` | Deterministic rule checklist, MTF bias, OB/FVG/sweep coordinates |
| `invalidation_price` | `TEXT` | `NOT NULL` | Canonical decimal invalidation level |
| `entry_price` | `TEXT` | `NOT NULL` | Canonical decimal entry |
| `sl_price` | `TEXT` | `NOT NULL` | Canonical decimal stop loss |
| `tp1_price` | `TEXT` | `NOT NULL` | Canonical decimal TP1 |
| `tp2_price` | `TEXT` | `NULL` | Optional TP2 |
| `rr_ratio` | `REAL` | `NOT NULL` | Computed Risk:Reward ratio |
| `input_hash` | `TEXT` | `NOT NULL` | `SHA-256` over input candle window + `params_hash` |
| `ai_rationale_json` | `TEXT` | `NULL` | Plain-language explanation, invalidation text, qualified model estimate |
| `ai_provider` | `TEXT` | `NULL` | `gemini` | `ollama` | `null` |
| `ai_generated_utc_ms` | `INTEGER` | `NULL` | When AI attached rationale |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Signal creation timestamp |

- **Indexes:**
  - `idx_signals_symbol_tf ON signals(symbol, tf, created_utc_ms DESC)`
  - `idx_signals_grade ON signals(grade, created_utc_ms DESC)`
  - `idx_signals_input_hash ON signals(input_hash)`
  - `UNIQUE idx_signals_dedup ON signals(provider, symbol, tf, strategy_version_id, poi_id, direction)`

#### `signal_ai_explanations`
Persists versioned AI setup explanations keyed by `(signal_id, prompt_version)` alongside provider provenance, latency, token usage, and degradation reason.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `signal_id` | `TEXT` | `NOT NULL REFERENCES signals(id) ON DELETE CASCADE` | Target deterministic signal |
| `prompt_version` | `TEXT` | `NOT NULL` | Versioned prompt template (`setup-explain-v1`) |
| `input_hash` | `TEXT` | `NOT NULL` | `SHA-256` deterministic input hash for cache invalidation |
| `explanation_mode` | `TEXT` | `NOT NULL CHECK(explanation_mode IN ('DETERMINISTIC_ONLY','AI_ENRICHED'))` | Honest explanation mode |
| `provider` | `TEXT` | `NOT NULL CHECK(provider IN ('gemini','ollama','deterministic-only'))` | Generating provider or fallback |
| `model` | `TEXT` | `NOT NULL` | Model identifier (`gemini-2.5-flash`, `qwen2.5:7b`, `deterministic-engine`) |
| `latency_ms` | `INTEGER` | `NOT NULL CHECK(latency_ms >= 0)` | Generation latency ms |
| `degraded_reason` | `TEXT` | `NULL` | Sanitized degradation reason if fallback occurred |
| `explanation_json` | `TEXT` | `NOT NULL` | Zod-validated `AiStructuredExplanation` JSON |
| `token_usage_json` | `TEXT` | `NULL` | Optional `{ inputTokens, outputTokens }` JSON |
| `generated_utc_ms` | `INTEGER` | `NOT NULL` | Generation timestamp |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Record creation |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last refresh timestamp |

- **Indexes:**
  - `UNIQUE idx_signal_ai_explanations_key ON signal_ai_explanations(signal_id, prompt_version)`
  - `idx_signal_ai_explanations_hash ON signal_ai_explanations(input_hash)`

#### `analysis_snapshots`
Persists deterministic analysis step snapshots (overlays, MTF confluence, reference levels, and `input_hash`) alongside source provenance.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `provider` | `TEXT` | `NOT NULL` | Source provider (`binance-public`, `mock-seeded`, etc.) |
| `is_mock` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_mock IN (0,1))` | Explicit mock provenance flag |
| `feed_state` | `TEXT` | `NOT NULL CHECK(feed_state IN ('HEALTHY','MARKET_CLOSED','STALE'))` | Feed state when evaluated |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `tf` | `TEXT` | `NOT NULL CHECK(tf IN ('15m','1h','4h','1D'))` | Evaluated timeframe |
| `strategy_version_id` | `TEXT` | `NOT NULL REFERENCES strategy_versions(id)` | Strategy version snapshot |
| `evaluation_now_utc_ms` | `INTEGER` | `NOT NULL` | Causal closed-bar cutoff UTC ms |
| `input_hash` | `TEXT` | `NOT NULL` | `SHA-256` over input window + HTF structures + params |
| `ltf_bias` | `TEXT` | `NOT NULL CHECK(ltf_bias IN ('BULLISH','BEARISH','NEUTRAL'))` | LTF structural bias |
| `htf_overall_bias` | `TEXT` | `NOT NULL CHECK(htf_overall_bias IN ('BULLISH','BEARISH','NEUTRAL'))` | HTF overall bias |
| `snapshot_json` | `TEXT` | `NOT NULL` | Zod-validated `AnalysisSnapshotPayload` JSON |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Snapshot persistence timestamp |

- **Indexes:**
  - `idx_analysis_snapshots_lookup ON analysis_snapshots(provider, symbol, tf, evaluation_now_utc_ms DESC)`
  - `idx_analysis_snapshots_hash ON analysis_snapshots(input_hash)`

---

### 6.3 Reproducible Backtest Ledger

#### `backtest_runs`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `strategy_id` | `TEXT` | `NOT NULL REFERENCES strategies(id)` | Parent strategy |
| `strategy_version_id` | `TEXT` | `NOT NULL REFERENCES strategy_versions(id)` | Exact strategy snapshot |
| `strategy_version` | `INTEGER` | `NOT NULL, CHECK(strategy_version >= 1)` | Strategy version number |
| `strategy_hash` | `TEXT` | `NOT NULL` | Canonical `SHA-256` of strategy params + Rule AST |
| `provider` | `TEXT` | `NOT NULL` | Source provider (`binance-public`, `mock-seeded`, etc.) |
| `is_mock` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_mock IN (0,1))` | Explicit mock provenance flag |
| `symbol` | `TEXT` | `NOT NULL` | Tested symbol |
| `tf` | `TEXT` | `NOT NULL, CHECK(tf IN ('15m','1h','4h','1D'))` | Tested timeframe |
| `start_utc_ms` | `INTEGER` | `NOT NULL` | Window start |
| `end_utc_ms` | `INTEGER` | `NOT NULL, CHECK(end_utc_ms > start_utc_ms)` | Window end |
| `dataset_hash` | `TEXT` | `NOT NULL` | `SHA-256` of exact candle slice for reproducibility |
| `run_hash` | `TEXT` | `NOT NULL` | Canonical `SHA-256` over config, equity curve, and trades |
| `config_json` | `TEXT` | `NOT NULL` | Canonical JSON backtest config |
| `cost_model_json` | `TEXT` | `NOT NULL` | Spread, commission/fees, slippage model |
| `initial_balance` | `TEXT` | `NOT NULL` | Canonical decimal starting equity |
| `engine_version` | `TEXT` | `NOT NULL` | Backtester semver |
| `trade_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Total executed simulated trades |
| `net_pnl` | `TEXT` | `NOT NULL` | Canonical decimal net PnL |
| `net_pnl_pct` | `REAL` | `NOT NULL` | Net return percentage |
| `win_rate` | `REAL` | `NOT NULL` | Win rate (`0.0–100.0`) |
| `profit_factor` | `REAL` | `NOT NULL` | Gross profit / gross loss |
| `max_drawdown_pct` | `REAL` | `NOT NULL` | Max peak-to-trough drawdown % |
| `avg_win` | `TEXT` | `NOT NULL` | Canonical decimal average win |
| `avg_loss` | `TEXT` | `NOT NULL` | Canonical decimal average loss |
| `avg_rr` | `REAL` | `NOT NULL` | Average realized R:R |
| `grade_breakdown_json` | `TEXT` | `NOT NULL` | Metrics grouped by `A+`, `A`, `B` |
| `metrics_json` | `TEXT` | `NOT NULL` | Full Zod-validated `BacktestMetrics` JSON |
| `equity_curve_json` | `TEXT` | `NOT NULL` | Per-bar equity curve JSON |
| `trade_log_json` | `TEXT` | `NOT NULL` | Serialized `BacktestTradeRecord[]` JSON |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('RUNNING','COMPLETED','FAILED'))` | Run lifecycle |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Start timestamp |
| `completed_utc_ms` | `INTEGER` | `NULL` | Completion timestamp |

#### `backtest_trades`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `backtest_run_id` | `TEXT` | `NOT NULL REFERENCES backtest_runs(id) ON DELETE CASCADE` | Parent run |
| `trade_number` | `INTEGER` | `NOT NULL` | Sequential 1-based trade index |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('BUY','SELL'))` | Trade direction |
| `grade` | `TEXT` | `NOT NULL, CHECK(grade IN ('A+','A','B','SKIP'))` | Deterministic Setup Grade |
| `signal_confirmed_at_utc` | `INTEGER` | `NOT NULL` | Setup confirmation bar UTC ms |
| `entry_utc_ms` | `INTEGER` | `NOT NULL` | Simulated entry bar time |
| `exit_utc_ms` | `INTEGER` | `NOT NULL` | Simulated exit bar time |
| `entry_price` | `TEXT` | `NOT NULL` | Raw entry price |
| `effective_entry_price` | `TEXT` | `NOT NULL` | Spread + slippage adjusted entry price |
| `sl_price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `tp_price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `exit_price` | `TEXT` | `NOT NULL` | Raw exit price |
| `effective_exit_price` | `TEXT` | `NOT NULL` | Spread + slippage adjusted exit price |
| `qty` | `TEXT` | `NOT NULL` | Canonical decimal |
| `risk_amount` | `TEXT` | `NOT NULL` | Dollar risk at entry |
| `fees` | `TEXT` | `NOT NULL` | Canonical decimal |
| `slippage` | `TEXT` | `NOT NULL` | Canonical decimal |
| `gross_pnl` | `TEXT` | `NOT NULL` | Gross trade PnL before fees/slippage |
| `pnl` | `TEXT` | `NOT NULL` | Net trade PnL |
| `realized_rr` | `REAL` | `NOT NULL` | Realized R:R |
| `exit_reason` | `TEXT` | `NOT NULL, CHECK(exit_reason IN ('TP','SL','INVALIDATION','END_OF_DATA'))` | Exit trigger |
| `evidence_json` | `TEXT` | `NOT NULL` | Snapshot of rule matches at entry |

- **Index:** `idx_backtest_trades_run ON backtest_trades(backtest_run_id, entry_utc_ms)`

---

### 6.4 Physically Isolated Paper Trading Family (`paper_*` & `replay_sessions`)

These six tables store virtual `PAPER_SIMULATED` trading, reset history, and Bar-by-Bar Replay execution. They have **zero foreign keys or shared storage** with `live_*` tables.

#### `paper_accounts`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `name` | `TEXT` | `NOT NULL` | Account label (e.g., `Default Paper`, `Replay Session`) |
| `mode` | `TEXT` | `NOT NULL DEFAULT 'PAPER_SIMULATED' CHECK(mode = 'PAPER_SIMULATED')` | Isolated simulation mode stamp |
| `base_currency` | `TEXT` | `NOT NULL DEFAULT 'USDT'` | Quote currency |
| `initial_balance` | `TEXT` | `NOT NULL` | Canonical decimal |
| `current_balance` | `TEXT` | `NOT NULL` | Realized virtual cash balance |
| `equity` | `TEXT` | `NOT NULL` | Balance + unrealized PnL |
| `unrealized_pnl` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Open unrealized PnL |
| `realized_pnl` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Epoch realized PnL |
| `used_margin` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Margin locked by open positions |
| `free_margin` | `TEXT` | `NOT NULL` | Available margin |
| `open_risk_amount` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Aggregate open risk `$` |
| `open_risk_pct` | `REAL` | `NOT NULL DEFAULT 0` | Aggregate open risk `%` |
| `consecutive_losses` | `INTEGER` | `NOT NULL DEFAULT 0` | Paper consecutive SL counter |
| `daily_realized_pnl` | `TEXT` | `NOT NULL DEFAULT '0.00'` | UTC daily realized PnL |
| `daily_loss_pct` | `REAL` | `NOT NULL DEFAULT 0` | UTC daily loss `%` |
| `daily_trade_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Daily paper trades opened |
| `daily_window_date_utc` | `TEXT` | `NOT NULL` | `YYYY-MM-DD` UTC key |
| `tilt_locked` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(tilt_locked IN (0,1))` | Paper Tilt lock flag |
| `tilt_lock_reason` | `TEXT` | `NULL` | Tilt lock reason |
| `is_replay` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_replay IN (0,1))` | Separates Bar-by-Bar Replay accounts |
| `reset_epoch` | `INTEGER` | `NOT NULL DEFAULT 0` | Monotonic reset epoch for clean ledger isolation |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last balance update |

#### `paper_account_resets`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `account_id` | `TEXT` | `NOT NULL REFERENCES paper_accounts(id)` | Paper account |
| `previous_balance` | `TEXT` | `NOT NULL` | Balance prior to reset |
| `previous_equity` | `TEXT` | `NOT NULL` | Equity prior to reset |
| `new_initial_balance` | `TEXT` | `NOT NULL` | New reset starting balance |
| `reason` | `TEXT` | `NOT NULL` | Reset reason |
| `reset_utc_ms` | `INTEGER` | `NOT NULL` | Reset timestamp |

#### `paper_orders`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `account_id` | `TEXT` | `NOT NULL REFERENCES paper_accounts(id)` | Paper account |
| `reset_epoch` | `INTEGER` | `NOT NULL DEFAULT 0` | Active reset epoch |
| `client_order_id` | `TEXT` | `UNIQUE NOT NULL` | `lq-<ULID>` idempotency key |
| `signal_id` | `TEXT` | `NULL REFERENCES signals(id)` | Originating setup |
| `strategy_version_id` | `TEXT` | `NOT NULL REFERENCES strategy_versions(id)` | Rule snapshot |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('BUY','SELL'))` | Side |
| `order_type` | `TEXT` | `NOT NULL, CHECK(order_type IN ('MARKET','LIMIT','STOP'))` | Order type |
| `qty` | `TEXT` | `NOT NULL` | Canonical decimal |
| `entry_price` | `TEXT` | `NOT NULL` | Requested entry |
| `sl_price` | `TEXT` | `NOT NULL` | Required SL |
| `tp_price` | `TEXT` | `NOT NULL` | Required TP |
| `invalidation_price` | `TEXT` | `NULL` | Optional structural invalidation price |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('PENDING','FILLED','PARTIALLY_FILLED','CANCELLED','REJECTED'))` | Simulated status |
| `source_context` | `TEXT` | `NOT NULL, CHECK(source_context IN ('PAPER','REPLAY'))` | Originates from paper or replay |
| `filled_qty` | `TEXT` | `NOT NULL DEFAULT '0'` | Filled quantity |
| `avg_fill_price` | `TEXT` | `NULL` | Spread/slippage-adjusted fill price |
| `reject_reason` | `TEXT` | `NULL` | Rejection detail |
| `payload_hash` | `TEXT` | `NOT NULL` | Canonical SHA-256 for `Idempotency-Key` conflict detection |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Created timestamp |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Updated timestamp |

#### `paper_positions`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `account_id` | `TEXT` | `NOT NULL REFERENCES paper_accounts(id)` | Paper account |
| `reset_epoch` | `INTEGER` | `NOT NULL DEFAULT 0` | Active reset epoch |
| `entry_order_id` | `TEXT` | `NOT NULL REFERENCES paper_orders(id)` | Opening order |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('LONG','SHORT'))` | Position direction |
| `qty` | `TEXT` | `NOT NULL` | Open/closed size |
| `raw_entry_price` | `TEXT` | `NOT NULL` | Raw entry trigger price |
| `avg_entry_price` | `TEXT` | `NOT NULL` | Effective entry price |
| `sl_price` | `TEXT` | `NOT NULL` | Stop loss |
| `tp_price` | `TEXT` | `NOT NULL` | Take profit |
| `invalidation_price` | `TEXT` | `NULL` | Optional invalidation level |
| `risk_amount` | `TEXT` | `NOT NULL` | Dollar risk at entry |
| `risk_pct` | `REAL` | `NOT NULL` | Equity % risked |
| `margin_used` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Margin reserved |
| `entry_fee` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Entry fee |
| `entry_slippage` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Entry slippage |
| `unrealized_pnl` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Mark-to-market unrealized PnL |
| `realized_pnl` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Net realized PnL after fees |
| `fees_paid` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Total fees paid |
| `slippage_paid` | `TEXT` | `NOT NULL DEFAULT '0.00'` | Total slippage paid |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('OPEN','CLOSED'))` | Lifecycle |
| `close_reason` | `TEXT` | `NULL` | `TP` \| `SL` \| `INVALIDATION` \| `MANUAL` \| `LIQUIDATION` \| `END_OF_DATA` |
| `exit_price` | `TEXT` | `NULL` | Raw exit price |
| `effective_exit_price` | `TEXT` | `NULL` | Cost-adjusted exit price |
| `realized_rr` | `REAL` | `NULL` | Realized R:R |
| `opened_utc_ms` | `INTEGER` | `NOT NULL` | Open time |
| `closed_utc_ms` | `INTEGER` | `NULL` | Close time |

- **Index:** `idx_paper_positions_open ON paper_positions(account_id, status)`

#### `paper_fills`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `account_id` | `TEXT` | `NOT NULL REFERENCES paper_accounts(id)` | Paper account |
| `reset_epoch` | `INTEGER` | `NOT NULL DEFAULT 0` | Active reset epoch |
| `order_id` | `TEXT` | `NOT NULL REFERENCES paper_orders(id)` | Parent paper order |
| `position_id` | `TEXT` | `NOT NULL REFERENCES paper_positions(id)` | Associated position |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('BUY','SELL'))` | Fill side |
| `price` | `TEXT` | `NOT NULL` | Simulated fill price |
| `qty` | `TEXT` | `NOT NULL` | Filled quantity |
| `fee` | `TEXT` | `NOT NULL` | Simulated fee |
| `slippage` | `TEXT` | `NOT NULL` | Simulated slippage |
| `is_exit` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_exit IN (0,1))` | Entry vs exit fill |
| `filled_utc_ms` | `INTEGER` | `NOT NULL` | Fill timestamp |

#### `replay_sessions`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `paper_account_id` | `TEXT` | `NOT NULL REFERENCES paper_accounts(id)` | Isolated `is_replay = 1` paper account |
| `strategy_version_id` | `TEXT` | `NOT NULL REFERENCES strategy_versions(id)` | Strategy snapshot |
| `provider` | `TEXT` | `NOT NULL` | Candle source provider |
| `is_mock` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(is_mock IN (0,1))` | Mock provenance flag |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `tf` | `TEXT` | `NOT NULL, CHECK(tf IN ('15m','1h','4h','1D'))` | Timeframe |
| `start_utc_ms` | `INTEGER` | `NOT NULL` | Window start |
| `end_utc_ms` | `INTEGER` | `NOT NULL, CHECK(end_utc_ms > start_utc_ms)` | Window end |
| `current_bar_index` | `INTEGER` | `NOT NULL DEFAULT -1` | Latest stepped bar index |
| `total_bars` | `INTEGER` | `NOT NULL DEFAULT 0` | Closed bars in window |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('ACTIVE','PAUSED','COMPLETED'))` | Session lifecycle |
| `config_json` | `TEXT` | `NOT NULL` | Canonical JSON `BacktestConfig` |
| `run_hash` | `TEXT` | `NOT NULL` | Deterministic run hash |
| `last_snapshot_json` | `TEXT` | `NULL` | Latest `ReplayStepSnapshot` JSON |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last step timestamp |

---

### 6.5 Physically Isolated Live Execution Family (`live_*` + `approval_requests`)

Accessible **only** by `LiveTradingRepo` when `LIVE_TRADING_ENABLED=true`.

#### `live_accounts`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `provider` | `TEXT` | `NOT NULL` | Verified broker/exchange ID (`binance-spot-testnet`, `binance-spot-live`) |
| `execution_target` | `TEXT` | `NOT NULL DEFAULT 'testnet', CHECK(execution_target IN ('testnet','live'))` | Separates Testnet staging from Live accounts |
| `account_label` | `TEXT` | `NOT NULL` | Owner-assigned label |
| `base_currency` | `TEXT` | `NOT NULL DEFAULT 'USDT'` | Account currency |
| `last_synced_balance` | `TEXT` | `NOT NULL` | Canonical decimal |
| `last_synced_equity` | `TEXT` | `NOT NULL` | Canonical decimal |
| `peak_equity` | `TEXT` | `NOT NULL DEFAULT '0'` | Peak equity watermark for drawdown tracking |
| `last_synced_utc_ms` | `INTEGER` | `NOT NULL` | Last verified sync |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |

- **Unique Index:** `idx_live_accounts_target_provider ON live_accounts(execution_target, provider)`

#### `approval_requests`
Tracks Approval Mode proposals, exact canonical `approval_hash`, monotonic status transitions, and owner decisions before any broker order is submitted.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `client_order_id` | `TEXT` | `UNIQUE NOT NULL` | `lq-<ULID>` idempotency key |
| `signal_id` | `TEXT` | `NULL` | Source signal ID (optional) |
| `strategy_id` | `TEXT` | `NOT NULL` | Originating strategy identifier |
| `provider` | `TEXT` | `NOT NULL DEFAULT 'binance-spot-testnet'` | Target broker adapter |
| `execution_target` | `TEXT` | `NOT NULL, CHECK(execution_target IN ('testnet','live'))` | Target environment |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('BUY','SELL'))` | Side |
| `order_type` | `TEXT` | `NOT NULL, CHECK(order_type IN ('MARKET','LIMIT','STOP'))` | Order type |
| `entry_price` | `TEXT` | `NOT NULL` | Normalized decimal |
| `stop_loss` | `TEXT` | `NOT NULL` | Normalized decimal |
| `take_profit` | `TEXT` | `NOT NULL` | Normalized decimal |
| `quantity` | `TEXT` | `NOT NULL` | Risk-sized canonical decimal |
| `risk_amount` | `TEXT` | `NOT NULL` | Estimated `$` risk |
| `risk_percent` | `REAL` | `NOT NULL` | Estimated `%` risk |
| `filled_quantity` | `TEXT` | `NOT NULL DEFAULT '0'` | Cumulative filled quantity |
| `broker_order_id` | `TEXT` | `NULL` | Exchange-assigned order ID once dispatched |
| `risk_snapshot_json` | `TEXT` | `NOT NULL` | `ApprovalRiskSnapshot` JSON at evaluation time |
| `approval_hash` | `TEXT` | `NOT NULL` | `SHA-256` bound into the 30s approval token |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('PENDING','APPROVED','DISPATCHED','FILLED','PARTIAL','REJECTED','EXPIRED','CANCELLED'))` | Monotonic approval lifecycle (`Slice 8A/8B`) |
| `decision_reason` | `TEXT` | `NULL` | Rejection, cancellation, or expiration reason |
| `created_at_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |
| `expires_at_utc_ms` | `INTEGER` | `NOT NULL` | Preview expiration |
| `approved_at_utc_ms` | `INTEGER` | `NULL` | Owner approval timestamp |
| `dispatched_at_utc_ms` | `INTEGER` | `NULL` | Broker dispatch timestamp |
| `terminal_at_utc_ms` | `INTEGER` | `NULL` | Terminal transition timestamp |

- **Indexes:**
  - `idx_approval_requests_status ON approval_requests(status, expires_at_utc_ms)`
  - `idx_approval_requests_created ON approval_requests(created_at_utc_ms, id)`

#### `live_orders`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `account_id` | `TEXT` | `NOT NULL REFERENCES live_accounts(id)` | Target account |
| `approval_request_id` | `TEXT` | `NULL REFERENCES approval_requests(id)` | Required for `APPROVAL`, null for `TURBO` |
| `client_order_id` | `TEXT` | `UNIQUE NOT NULL` | `lq-<ULID>` sent to broker (`newClientOrderId`) |
| `broker_order_id` | `TEXT` | `NULL` | Exchange-assigned order ID |
| `execution_target` | `TEXT` | `NOT NULL, CHECK(execution_target IN ('testnet','live'))` | Target environment |
| `provider` | `TEXT` | `NOT NULL` | Broker adapter ID |
| `strategy_id` | `TEXT` | `NOT NULL` | Strategy identifier |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('BUY','SELL'))` | Side |
| `order_type` | `TEXT` | `NOT NULL, CHECK(order_type IN ('MARKET','LIMIT','STOP'))` | Order type |
| `qty` | `TEXT` | `NOT NULL` | Canonical decimal |
| `entry_price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `sl_price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `tp_price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `filled_qty` | `TEXT` | `NOT NULL DEFAULT '0'` | Cumulative filled quantity |
| `avg_fill_price` | `TEXT` | `NULL` | Average fill price |
| `payload_hash` | `TEXT` | `NOT NULL` | Verified token `payloadHash` (`approvalHash`) |
| `mode` | `TEXT` | `NOT NULL DEFAULT 'APPROVAL', CHECK(mode IN ('APPROVAL','TURBO'))` | Execution mode |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('SUBMITTING','ACKNOWLEDGED','PARTIALLY_FILLED','FILLED','CANCELLED','BROKER_REJECTED','UNKNOWN','CLOSED'))` | Order state machine |
| `reject_reason` | `TEXT` | `NULL` | Rejection or cancel detail |
| `reconciliation_note` | `TEXT` | `NULL` | Populated if order entered `UNKNOWN` |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last state update |

- **Indexes:**
  - `idx_live_orders_status ON live_orders(status, updated_utc_ms)`
  - `idx_live_orders_created ON live_orders(created_utc_ms, id)`

#### `live_positions`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `account_id` | `TEXT` | `NOT NULL REFERENCES live_accounts(id)` | Target account |
| `entry_order_id` | `TEXT` | `NOT NULL REFERENCES live_orders(id)` | Opening order |
| `execution_target` | `TEXT` | `NOT NULL, CHECK(execution_target IN ('testnet','live'))` | Target environment |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('LONG','SHORT'))` | Direction |
| `qty` | `TEXT` | `NOT NULL` | Canonical decimal |
| `avg_entry_price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `sl_price` | `TEXT` | `NOT NULL` | Stop loss |
| `tp_price` | `TEXT` | `NOT NULL` | Take profit |
| `risk_amount` | `TEXT` | `NOT NULL` | Dollar risk |
| `risk_pct` | `REAL` | `NOT NULL` | Equity % risk |
| `status` | `TEXT` | `NOT NULL, CHECK(status IN ('OPEN','CLOSED'))` | Lifecycle |
| `realized_pnl` | `TEXT` | `NOT NULL DEFAULT '0'` | Net realized PnL |
| `opened_utc_ms` | `INTEGER` | `NOT NULL` | Open time |
| `closed_utc_ms` | `INTEGER` | `NULL` | Close time |

- **Index:** `idx_live_positions_open ON live_positions(account_id, status)`

#### `live_fills`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `order_id` | `TEXT` | `NOT NULL REFERENCES live_orders(id)` | Parent live/testnet order |
| `broker_fill_id` | `TEXT` | `UNIQUE NOT NULL` | Broker execution ID for fill dedup |
| `execution_target` | `TEXT` | `NOT NULL, CHECK(execution_target IN ('testnet','live'))` | Target environment |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `side` | `TEXT` | `NOT NULL, CHECK(side IN ('BUY','SELL'))` | Fill side |
| `price` | `TEXT` | `NOT NULL` | Canonical decimal |
| `qty` | `TEXT` | `NOT NULL` | Canonical decimal |
| `fee` | `TEXT` | `NOT NULL` | Canonical decimal |
| `fee_asset` | `TEXT` | `NOT NULL` | Fee currency |
| `filled_utc_ms` | `INTEGER` | `NOT NULL` | Execution timestamp |

- **Indexes:**
  - `idx_live_fills_order ON live_fills(order_id, filled_utc_ms)`
  - `idx_live_fills_filled ON live_fills(filled_utc_ms, id)`

#### `turbo_state` (Phase 9 Singleton State & Pinned Policy)

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY, CHECK(id = 'default')` | Singleton row key |
| `status` | `TEXT` | `NOT NULL DEFAULT 'DISARMED', CHECK(status IN ('DISARMED','ARMED','AUTO_DISARMED'))` | Turbo arming state machine |
| `disarm_reason` | `TEXT` | `NULL` | Exact `TurboDisarmReason` code |
| `armed_at_utc_ms` | `INTEGER` | `NULL` | Last arming timestamp |
| `expires_at_utc_ms` | `INTEGER` | `NULL` | Bounded arm TTL expiry |
| `disarmed_at_utc_ms` | `INTEGER` | `NULL` | Last disarm / auto-disarm timestamp |
| `policy_json` | `TEXT` | `NOT NULL` | Serialized bounded `TurboPolicyConfig` JSON |
| `policy_hash` | `TEXT` | `NOT NULL` | Canonical SHA-256 `policyHash` |
| `pinned_strategy_id` | `TEXT` | `NOT NULL` | Pinned strategy ID |
| `pinned_strategy_version` | `INTEGER` | `NOT NULL` | Pinned strategy version number |
| `pinned_strategy_hash` | `TEXT` | `NOT NULL` | Pinned strategy SHA-256 hash |
| `daily_window_date_utc` | `TEXT` | `NULL` | UTC `YYYY-MM-DD` counter window |
| `orders_dispatched_today` | `INTEGER` | `NOT NULL DEFAULT 0` | Autonomous daily dispatch counter |
| `last_order_at_by_symbol_json` | `TEXT` | `NOT NULL DEFAULT '{}'` | Per-symbol cooldown map |
| `last_dispatched_client_order_id` | `TEXT` | `NULL` | Most recent autonomous `lq-<ULID>` |
| `owner_attested_at_utc_ms` | `INTEGER` | `NULL` | Server-recorded owner attestation timestamp |
| `sequence` | `INTEGER` | `NOT NULL DEFAULT 0` | Monotonic state transition counter |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last state update |

#### `turbo_evaluations` (Phase 9 Evaluation & Autonomous Dispatch Ledger)

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `idempotency_key` | `TEXT` | `UNIQUE NOT NULL` | Deterministic `lq-<ULID>` |
| `dedup_key` | `TEXT` | `UNIQUE NOT NULL` | `<symbol>:<tf>:<candleCloseTimeUtc>:<strategyHash>` |
| `signal_id` | `TEXT` | `NULL` | Source deterministic signal ID |
| `symbol` | `TEXT` | `NOT NULL` | Symbol |
| `timeframe` | `TEXT` | `NOT NULL, CHECK(timeframe IN ('15m','1h','4h','1D'))` | Candle timeframe |
| `candle_close_time_utc_ms` | `INTEGER` | `NOT NULL` | Closed bar timestamp |
| `strategy_id` | `TEXT` | `NOT NULL` | Evaluated strategy ID |
| `strategy_version` | `INTEGER` | `NOT NULL` | Evaluated strategy version |
| `strategy_hash` | `TEXT` | `NOT NULL` | Evaluated strategy hash |
| `policy_hash` | `TEXT` | `NOT NULL` | Pinned policy hash |
| `execution_target` | `TEXT` | `NOT NULL, CHECK(execution_target IN ('testnet','live'))` | Target environment |
| `verdict` | `TEXT` | `NOT NULL, CHECK(verdict IN ('ALLOW_AUTO_DISPATCH','BLOCK'))` | Pure policy verdict |
| `outcome` | `TEXT` | `NOT NULL, CHECK(outcome IN ('DISPATCHED','BLOCKED','AUTO_DISARMED','SKIPPED_NOT_ARMED','BROKER_REJECTED','BROKER_UNKNOWN'))` | Runner persistence outcome |
| `disarm_reason` | `TEXT` | `NULL` | Populated on `AUTO_DISARMED` |
| `block_reasons_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON array of `TurboBlockReason` |
| `risk_vetoes_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | JSON array of `RiskVetoCode` |
| `live_order_id` | `TEXT` | `NULL REFERENCES live_orders(id)` | Linked write-ahead order |
| `broker_order_id` | `TEXT` | `NULL` | Exchange-assigned order ID |
| `detail` | `TEXT` | `NULL` | Outcome detail |
| `evaluated_at_utc_ms` | `INTEGER` | `NOT NULL` | Evaluation timestamp |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Insert timestamp |

- **Indexes:**
  - `UNIQUE idx_turbo_eval_candle_dedup ON turbo_evaluations(symbol, timeframe, candle_close_time_utc_ms, strategy_hash)`
  - `idx_turbo_eval_evaluated ON turbo_evaluations(evaluated_at_utc_ms, id)`
  - `idx_turbo_eval_outcome ON turbo_evaluations(outcome, evaluated_at_utc_ms)`

---

### 6.6 Trade Journal, Disk Attachments & Alerts

#### `journal_entries`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `environment` | `TEXT` | `NOT NULL, CHECK(environment IN ('MANUAL','PAPER','BACKTEST','LIVE'))` | Trade origin |
| `signal_id` | `TEXT` | `NULL REFERENCES signals(id)` | Linked setup |
| `paper_position_id` | `TEXT` | `NULL REFERENCES paper_positions(id)` | Linked paper trade |
| `backtest_trade_id` | `TEXT` | `NULL REFERENCES backtest_trades(id)` | Linked backtest trade |
| `live_position_id` | `TEXT` | `NULL` *(Phase 8 FK to `live_positions(id)`)* | Linked live trade |
| `strategy_version_id` | `TEXT` | `NULL REFERENCES strategy_versions(id)` | Strategy context |
| `symbol` | `TEXT` | `NOT NULL` | Instrument |
| `tf` | `TEXT` | `NOT NULL, CHECK(tf IN ('15m','1h','4h','1D'))` | Timeframe |
| `side` | `TEXT` | `NULL, CHECK(side IS NULL OR side IN ('LONG','SHORT'))` | Trade direction |
| `setup_grade` | `TEXT` | `NULL, CHECK(setup_grade IS NULL OR setup_grade IN ('A+','A','B','SKIP'))` | Grade snapshot |
| `planned_json` | `TEXT` | `NOT NULL` | Planned Entry/SL/TP/R:R |
| `actual_json` | `TEXT` | `NOT NULL` | Actual Entry/Exit/Qty/PnL/Realized R:R |
| `rule_context_json` | `TEXT` | `NOT NULL` | Snapshot of matched rules |
| `tags_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | Owner tags |
| `emotion_notes` | `TEXT` | `NOT NULL DEFAULT ''` | Execution psychology / emotion notes |
| `owner_notes` | `TEXT` | `NOT NULL DEFAULT ''` | Execution & post-trade notes |
| `ai_review_json` | `TEXT` | `NULL` | Latest AI post-trade review envelope (optional) |
| `opened_utc_ms` | `INTEGER` | `NOT NULL` | Trade open time |
| `closed_utc_ms` | `INTEGER` | `NULL` | Trade close time |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Record creation |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last edit |

- **Constraint:** `CHECK(((CASE WHEN paper_position_id IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN backtest_trade_id IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN live_position_id IS NOT NULL THEN 1 ELSE 0 END)) <= 1)`
- **Indexes:**
  - `idx_journal_opened ON journal_entries(symbol, opened_utc_ms, id)`
  - `idx_journal_environment ON journal_entries(environment, opened_utc_ms, id)`

#### `journal_attachments`
Metadata for disk screenshots stored under `<LIQORA_DATA_DIR>/attachments/YYYY/MM/<id>.<ext>`.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID (serves directly as the disk filename stem — zero path traversal) |
| `journal_entry_id` | `TEXT` | `NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE` | Parent entry |
| `rel_path` | `TEXT` | `UNIQUE NOT NULL` | Strictly `attachments/YYYY/MM/<ULID>.(png|webp)` |
| `mime_type` | `TEXT` | `NOT NULL, CHECK(mime_type IN ('image/png','image/webp'))` | Verified against file magic bytes on upload |
| `byte_size` | `INTEGER` | `NOT NULL, CHECK(byte_size > 0 AND byte_size <= 10485760)` | `10 MB` (`10,485,760` bytes) hard cap |
| `sha256` | `TEXT` | `NOT NULL` | File integrity digest |
| `caption` | `TEXT` | `NOT NULL DEFAULT ''` | Optional caption |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Upload timestamp |

#### `journal_ai_reviews`
Versioned AI post-trade reviews keyed by `(journal_entry_id, prompt_version)` with provider provenance and degradation tracking.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `journal_entry_id` | `TEXT` | `NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE` | Parent journal entry |
| `prompt_version` | `TEXT` | `NOT NULL` | Versioned prompt template (`journal-review-v1`) |
| `input_hash` | `TEXT` | `NOT NULL` | `SHA-256` input snapshot hash for cache invalidation |
| `review_mode` | `TEXT` | `NOT NULL CHECK(review_mode IN ('DETERMINISTIC_ONLY','AI_ENRICHED'))` | Honest review mode |
| `provider` | `TEXT` | `NOT NULL CHECK(provider IN ('gemini','ollama','deterministic-only'))` | Generating provider or fallback |
| `model` | `TEXT` | `NOT NULL` | Model identifier |
| `latency_ms` | `INTEGER` | `NOT NULL CHECK(latency_ms >= 0)` | Generation latency ms |
| `degraded_reason` | `TEXT` | `NULL` | Sanitized degradation reason if fallback occurred |
| `review_json` | `TEXT` | `NOT NULL` | Zod-validated `JournalPostTradeReviewStructured` JSON |
| `token_usage_json` | `TEXT` | `NULL` | Optional `{ inputTokens, outputTokens }` JSON |
| `generated_utc_ms` | `INTEGER` | `NOT NULL` | Generation timestamp |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Record creation |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last refresh timestamp |

- **Indexes:**
  - `UNIQUE idx_journal_ai_reviews_key ON journal_ai_reviews(journal_entry_id, prompt_version)`
  - `idx_journal_ai_reviews_hash ON journal_ai_reviews(input_hash)`

#### `alert_rules`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `name` | `TEXT` | `NOT NULL` | Rule label |
| `event_type` | `TEXT` | `NOT NULL` | `SETUP_DETECTED`, `FEED_STALE`, `EMERGENCY_STOP_ENGAGED`, etc. |
| `is_enabled` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK(is_enabled IN (0,1))` | Active flag |
| `min_grade` | `TEXT` | `NULL CHECK(min_grade IS NULL OR min_grade IN ('A+','A','B'))` | Optional grade floor |
| `symbols_json` | `TEXT` | `NOT NULL DEFAULT '[]'` | Optional symbol whitelist (`[]` = all) |
| `channels_json` | `TEXT` | `NOT NULL` | Enabled channel flags (`inAppToast`, `audioChime`, `browserNotification`, `telegram`) |
| `cooldown_ms` | `INTEGER` | `NOT NULL DEFAULT 60000 CHECK(cooldown_ms >= 0)` | Anti-storm transition cooldown |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Creation time |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last update |

#### `alert_events`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `rule_id` | `TEXT` | `NULL REFERENCES alert_rules(id) ON DELETE SET NULL` | Matching rule |
| `event_type` | `TEXT` | `NOT NULL` | Alert event discriminator |
| `severity` | `TEXT` | `NOT NULL CHECK(severity IN ('INFO','WARNING','CRITICAL'))` | Severity level |
| `symbol` | `TEXT` | `NULL` | Target symbol |
| `tf` | `TEXT` | `NULL` | Target timeframe |
| `dedup_key` | `TEXT` | `NULL` | Signal/order deduplication key |
| `title` | `TEXT` | `NOT NULL` | Scrubbed alert title |
| `message` | `TEXT` | `NOT NULL` | Scrubbed alert summary |
| `screen_ref` | `TEXT` | `NULL` | Relative PWA route reference |
| `payload_json` | `TEXT` | `NOT NULL` | Scrubbed metadata JSON (zero balances/secrets) |
| `acknowledged` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1))` | Owner acknowledgement flag |
| `acknowledged_utc_ms` | `INTEGER` | `NULL` | Acknowledgement time |
| `occurred_utc_ms` | `INTEGER` | `NOT NULL` | Event timestamp |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Persistence timestamp |

#### `alert_deliveries`

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `TEXT` | `PRIMARY KEY` | ULID |
| `alert_event_id` | `TEXT` | `NOT NULL REFERENCES alert_events(id) ON DELETE CASCADE` | Parent alert event |
| `channel` | `TEXT` | `NOT NULL CHECK(channel IN ('IN_APP_TOAST','AUDIO_CHIME','BROWSER_NOTIFICATION','TELEGRAM'))` | Delivery channel |
| `status` | `TEXT` | `NOT NULL CHECK(status IN ('SENT','FAILED','SUPPRESSED_COOLDOWN','SKIPPED_DISABLED','SKIPPED_UNCONFIGURED'))` | Delivery outcome |
| `attempt_count` | `INTEGER` | `NOT NULL DEFAULT 1 CHECK(attempt_count >= 0)` | Attempt counter |
| `provider_message_id` | `TEXT` | `NULL` | Upstream Telegram `message_id` |
| `error_message` | `TEXT` | `NULL` | Secret-redacted delivery error |
| `suppressed_reason` | `TEXT` | `NULL` | Suppression / skip reason |
| `dispatched_utc_ms` | `INTEGER` | `NOT NULL` | Dispatch attempt time |
| `created_utc_ms` | `INTEGER` | `NOT NULL` | Record creation |

---

### 6.7 Persisted Safety State, Typed Settings & Immutable Audit Log

#### `risk_state`
Persists Emergency Stop, daily/weekly loss windows, and Tilt cooldowns across backend crashes and restarts.

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `scope` | `TEXT` | `PRIMARY KEY CHECK(scope IN ('PAPER','LIVE'))` | Separate risk state for Paper vs. Live |
| `emergency_stop_engaged` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(emergency_stop_engaged IN (0,1))` | **Survives restart:** `1` stays locked on boot |
| `emergency_stop_reason` | `TEXT` | `NULL` | Reason recorded when engaged |
| `emergency_stop_at_utc_ms` | `INTEGER` | `NULL` | Timestamp engaged |
| `close_open_positions_on_stop` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(close_open_positions_on_stop IN (0,1))` | Separate explicit policy (default `0`) |
| `daily_realized_pnl` | `TEXT` | `NOT NULL DEFAULT '0'` | Canonical decimal |
| `daily_loss_pct` | `REAL` | `NOT NULL DEFAULT 0.0` | Current UTC/session day drawdown % |
| `daily_trade_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Trades opened today |
| `daily_window_date_utc` | `TEXT` | `NOT NULL` | `YYYY-MM-DD` UTC key |
| `weekly_realized_pnl` | `TEXT` | `NOT NULL DEFAULT '0'` | Canonical decimal |
| `weekly_loss_pct` | `REAL` | `NOT NULL DEFAULT 0.0` | Current week drawdown % |
| `weekly_window_start_utc` | `TEXT` | `NOT NULL` | ISO week start date (`YYYY-MM-DD`) |
| `consecutive_losses` | `INTEGER` | `NOT NULL DEFAULT 0` | Counter for Tilt trigger (`3` default) |
| `tilt_locked` | `INTEGER` | `NOT NULL DEFAULT 0 CHECK(tilt_locked IN (0,1))` | **Survives restart:** `1` stays locked |
| `tilt_lock_reason` | `TEXT` | `NULL` | e.g., `3_CONSECUTIVE_LOSSES` or `DAILY_LOSS_LIMIT` |
| `tilt_cooldown_until_utc_ms` | `INTEGER` | `NULL` | Session rollover unlock time |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last state update |

#### `settings`
Zod-validated typed configuration documents (secrets strictly excluded).

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `key` | `TEXT` | `PRIMARY KEY` | Domain key (`ui`, `risk_limits`, `alerts`, `ai_config`, `security_lan`) |
| `schema_version` | `INTEGER` | `NOT NULL` | Zod schema version |
| `value_json` | `TEXT` | `NOT NULL` | Validated JSON document (zero API keys/secrets) |
| `updated_utc_ms` | `INTEGER` | `NOT NULL` | Last change timestamp |

- **Audit Rule:** Every `settings` update runs inside a single SQLite transaction alongside an appended `SettingsUpdated` row in `audit_events` recording redacted `oldValue` and `newValue`.

#### `audit_events` (Trigger-Locked Append-Only + Hash-Chained)

| Column | Type | Constraints | Notes |
| :--- | :--- | :--- | :--- |
| `seq` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` | Strictly monotonic global sequence |
| `event_id` | `TEXT` | `UNIQUE NOT NULL` | ULID |
| `event_type` | `TEXT` | `NOT NULL` | Event discriminator from `ARCHITECTURE.md §5` |
| `occurred_utc_ms` | `INTEGER` | `NOT NULL` | UTC event timestamp |
| `source` | `TEXT` | `NOT NULL` | Originating module/route |
| `correlation_id` | `TEXT` | `NULL` | Links intent → risk → approval → order → fill |
| `payload_json` | `TEXT` | `NOT NULL` | Secret-redacted canonical event payload |
| `prev_hash` | `TEXT` | `NOT NULL` | Previous row's `event_hash` (`'GENESIS'` for `seq = 1`) |
| `event_hash` | `TEXT` | `NOT NULL` | `SHA-256` tamper-evidence digest |

- **Indexes:**
  - `idx_audit_type_time ON audit_events(event_type, occurred_utc_ms DESC)`
  - `idx_audit_correlation ON audit_events(correlation_id)`

---

## 7. Immutability Triggers & Hash-Chain Specification

### SQLite Immutability Triggers
```sql
CREATE TRIGGER trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only: UPDATE forbidden');
END;

CREATE TRIGGER trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'audit_events is append-only: DELETE forbidden');
END;

CREATE TRIGGER trg_strategy_versions_no_update
BEFORE UPDATE ON strategy_versions
BEGIN
  SELECT RAISE(ABORT, 'strategy_versions is immutable: UPDATE forbidden');
END;

CREATE TRIGGER trg_strategy_versions_no_delete
BEFORE DELETE ON strategy_versions
BEGIN
  SELECT RAISE(ABORT, 'strategy_versions is immutable: DELETE forbidden');
END;

CREATE TRIGGER trg_strategies_no_delete_default
BEFORE DELETE ON strategies
WHEN OLD.is_default = 1
BEGIN
  SELECT RAISE(ABORT, 'built-in default strategy cannot be deleted');
END;
```

### Audit Hash-Chain Formula
Before inserting row `seq`, `AuditRepo` reads the latest `event_hash` (`'GENESIS'` if table is empty) inside a `BEGIN IMMEDIATE` transaction, computes `event_hash`:

```text
event_hash = SHA256(
  prev_hash + "|" + seq + "|" + event_id + "|" + event_type + "|" + occurred_utc_ms + "|" + payload_json
)
```

If an external actor alters or deletes a historical row, boot verification detects the hash mismatch immediately.

---

## 8. Repository Isolation (`packages/storage`)

`packages/storage` exposes segregated repository modules rather than a single unrestricted DB handle to runtime services:

| Repository Module | Accessible Tables | Allowed Consumers |
| :--- | :--- | :--- |
| `MarketDataRepo` (`InstrumentsRepo`, `CandlesRepo`) | `instruments`, `candles` | Market-data sync & Backtester |
| `AnalysisRepo` | `strategies`, `strategy_versions`, `signals`, `analysis_snapshots` | Analysis Orchestrator |
| `StrategyRepo` | `strategies`, `strategy_versions`, `audit_events` (append) | Strategy Builder CRUD, versioning, activation & clone |
| `AiExplanationRepo` | `signal_ai_explanations`, `signals` (AI fields), `audit_events` (append) | AI Explanation API & narrative caching |
| `BacktestRepo` | `backtest_runs`, `backtest_trades`, `candles` (read), `audit_events` (append) | Backtesting Engine |
| `PaperTradingRepo` | `paper_accounts`, `paper_account_resets`, `paper_orders`, `paper_positions`, `paper_fills`, `replay_sessions`, `risk_state (scope='PAPER')`, `audit_events` (append) | `PaperExecutionAdapter`, Paper Service, Replay |
| `LiveTradingRepo` | `live_accounts`, `approval_requests`, `live_orders`, `live_positions`, `live_fills`, `risk_state (scope='LIVE')` | `LiveExecutionAdapter` & Approval Orchestrator **only** |
| `TurboRepo` | `turbo_state`, `turbo_evaluations`, `live_orders` (write-ahead `TURBO` insert + soak-gate read), `risk_state (scope='LIVE')`, `audit_events` (append + verify) | `TurboService` (Phase 9 runner & `/api/v1/turbo/*`) **only** |
| `JournalRepo` | `journal_entries`, `journal_attachments`, `journal_ai_reviews`, `audit_events` (append) | Trade Journal service |
| `AlertsRepo` | `alert_rules`, `alert_events`, `alert_deliveries`, `audit_events` (append) | Alert Dispatcher service |
| `AuditRepo` | `audit_events` (insert + read-only query) | Event Bus sync audit subscriber |
| `SettingsRepo` | `settings` + transactional `audit_events` insert | Settings API & boot loader |

Combined with `dependency-cruiser` boundaries (`ARCHITECTURE.md §4`), Paper Trading and Backtesting modules cannot import `LiveTradingRepo`.

---

## 9. Migration Discipline, Retention & Online Backups

### Drizzle Kit Migration Discipline
1. All schema changes are authored as versioned SQL migrations via `drizzle-kit` and tracked in `schema_migrations`.
2. Before running pending migrations at boot, `StorageBoot` creates an online pre-migration backup (`backups/pre-migration/liqora-v<N>-<UTC>.db`).
3. On completion, boot verifies the applied `schema_version` matches the running backend version; mismatches fail closed.

### Data Retention Schedule

| Table / Asset | Retention Window | Pruning Mechanism |
| :--- | :--- | :--- |
| `audit_events` | **Forever** | Never deleted or pruned |
| `candles` (`15m`) | `2 years` (`730 days`) | Scheduled rolling delete on `open_time_utc_ms < now - 730d` |
| `candles` (`1h`, `4h`, `1D`) | **Indefinite** | Retained for multi-year backtesting |
| `strategies`, `strategy_versions`, `signals` | **Indefinite** | Retained for reproducibility |
| `backtest_runs`, `backtest_trades`, `paper_*`, `live_*`, `journal_entries`, `journal_attachments`, `journal_ai_reviews`, `alert_rules`, `alert_events`, `alert_deliveries` | **Indefinite** | Owner-initiated archive/delete only (never touches `audit_events`) |

### Online Backup Policy
- **Strict Online API Only:** Backups execute exclusively via `better-sqlite3`'s `db.backup(destPath)` (or `VACUUM INTO`). Raw OS file copies (`cp`/`Copy-Item`) while WAL is active are **strictly forbidden** because they risk torn snapshots without `-wal` frames.
- **Atomic Manifest & Integrity Verification (`BackupIntegrityManager`):** Each verified snapshot writes `<backupId>.db` and `<backupId>.manifest.json` atomically (temp file + rename) inside `<LIQORA_DATA_DIR>/backups/<kind>/` (`manual`, `daily`, `pre-migration`) with strict `path.resolve` containment. Manifests record `schemaVersion`, `createdAtUtc`, `dbSha256`, `attachmentCount`, `auditTipSeq`, `auditTipHash`, and `attachmentChecksums`. Verification checks SHA-256 match, SQLite `PRAGMA integrity_check`, and full `audit_events` hash-chain linkage (reporting exact `brokenAtSeq` and `brokenAtEventId` on tamper). Safe restore preflight (`preflightRestore`) verifies all checks before any restore swap.
- **Schedule & Retention:** Automated/manual daily & manual snapshots retain the latest `14` files per kind (`backups/daily/`, `backups/manual/`) plus all pre-migration snapshots in `backups/pre-migration/`.

---

## 10. Boot Integrity Verification & Recovery Playbook

### 5-Step Boot Verification Sequence
1. **Open & Apply Pragmas:** Connect to `liqora.db` and execute `WAL`, `foreign_keys`, `synchronous = FULL`, `busy_timeout = 5000`.
2. **Database Integrity Check:** Execute `PRAGMA quick_check;`. Must return a single row `'ok'`.
3. **Pre-Migration Backup & Drizzle Migrate:** If pending migrations exist, create online snapshot first, apply migrations, and confirm `schema_version`.
4. **Audit Hash-Chain Verification:** Walk `audit_events` ordered by `seq ASC`, verifying contiguous `seq`, `prev_hash` linkage, and recomputed `SHA-256` `event_hash`.
5. **Safety State Hydration:** Load `risk_state` (`PAPER` and `LIVE`) and verify active `emergency_stop_engaged` and `tilt_locked` flags remain enforced before opening REST/WS listeners.

**Fail-Closed Behavior:** Any failure in Steps 1–4 sets Watchdog status to `CRITICAL`, locks all live and paper execution, forces UI mode to `SIGNAL`, and displays a persistent red error banner.

### Corruption / Restore Recovery Playbook
1. Stop the LIQORA backend process cleanly.
2. Move `liqora.db`, `liqora.db-wal`, and `liqora.db-shm` into a `backups/corrupted-<UTC>/` folder (preserve for post-mortem inspection).
3. Copy the latest verified snapshot from `backups/daily/` (or `backups/pre-migration/`) to `liqora.db`.
4. Restart LIQORA; confirm Boot Verification passes all 5 steps and review reconciled state before resuming operations.

---

## 11. Phase-by-Phase Schema Rollout

| Phase | Tables & Migrations Activated |
| :--- | :--- |
| **Phase 1** | `instruments` (seed metadata), `settings`, `risk_state`, `audit_events` (+ triggers), `schema_migrations` |
| **Phase 2** | `candles` populated by verified Binance Public adapter |
| **Phase 3** | `strategies` (seed SMC/ICT baseline), `strategy_versions` (+ triggers), `signals`, `analysis_snapshots` |
| **Phase 4** | `signal_ai_explanations` (keyed by `(signal_id, prompt_version)`) + `AiExplanationReady`/`AiDegraded` audit events |
| **Phase 5** | Custom user `strategies` & `strategy_versions` rows via Strategy Builder |
| **Phase 6** | `backtest_runs`, `backtest_trades`, `paper_accounts`, `paper_account_resets`, `paper_orders`, `paper_positions`, `paper_fills`, `replay_sessions` |
| **Phase 7** | `journal_entries`, `journal_attachments`, `journal_ai_reviews`, `alert_rules`, `alert_events`, `alert_deliveries` (plus disk `attachments/YYYY/MM/`) |
| **Phase 8** | `live_accounts`, `approval_requests`, `live_orders`, `live_positions`, `live_fills` |
| **Phase 9** | `turbo_state`, `turbo_evaluations` (`0008_known_tattoo.sql`) |
