CREATE TABLE `audit_events` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`event_id` text NOT NULL,
	`event_type` text NOT NULL,
	`occurred_utc_ms` integer NOT NULL,
	`source` text NOT NULL,
	`correlation_id` text,
	`payload_json` text NOT NULL,
	`prev_hash` text NOT NULL,
	`event_hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `audit_events_event_id_unique` ON `audit_events` (`event_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_type_time` ON `audit_events` (`event_type`,`occurred_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_audit_correlation` ON `audit_events` (`correlation_id`);--> statement-breakpoint
CREATE TABLE `instruments` (
	`provider` text NOT NULL,
	`symbol` text NOT NULL,
	`asset_class` text NOT NULL,
	`price_scale` integer NOT NULL,
	`qty_scale` integer NOT NULL,
	`tick_size` text NOT NULL,
	`step_size` text NOT NULL,
	`session_profile` text NOT NULL,
	`is_watchlist` integer DEFAULT 0 NOT NULL,
	`is_enabled` integer DEFAULT 1 NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	PRIMARY KEY(`provider`, `symbol`),
	CONSTRAINT "chk_instruments_provider_not_mock" CHECK("instruments"."provider" != 'mock'),
	CONSTRAINT "chk_instruments_asset_class" CHECK("instruments"."asset_class" IN ('CRYPTO','FOREX','METAL','INDEX','COMMODITY')),
	CONSTRAINT "chk_instruments_price_scale" CHECK("instruments"."price_scale" >= 0 AND "instruments"."price_scale" <= 12),
	CONSTRAINT "chk_instruments_qty_scale" CHECK("instruments"."qty_scale" >= 0 AND "instruments"."qty_scale" <= 12),
	CONSTRAINT "chk_instruments_is_watchlist" CHECK("instruments"."is_watchlist" IN (0, 1)),
	CONSTRAINT "chk_instruments_is_enabled" CHECK("instruments"."is_enabled" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `risk_state` (
	`scope` text PRIMARY KEY NOT NULL,
	`emergency_stop_engaged` integer DEFAULT 0 NOT NULL,
	`emergency_stop_reason` text,
	`emergency_stop_at_utc_ms` integer,
	`close_open_positions_on_stop` integer DEFAULT 0 NOT NULL,
	`daily_realized_pnl` text DEFAULT '0' NOT NULL,
	`daily_loss_pct` real DEFAULT 0 NOT NULL,
	`daily_trade_count` integer DEFAULT 0 NOT NULL,
	`daily_window_date_utc` text NOT NULL,
	`weekly_realized_pnl` text DEFAULT '0' NOT NULL,
	`weekly_loss_pct` real DEFAULT 0 NOT NULL,
	`weekly_window_start_utc` text NOT NULL,
	`consecutive_losses` integer DEFAULT 0 NOT NULL,
	`tilt_locked` integer DEFAULT 0 NOT NULL,
	`tilt_lock_reason` text,
	`tilt_cooldown_until_utc_ms` integer,
	`updated_utc_ms` integer NOT NULL,
	CONSTRAINT "chk_risk_state_scope" CHECK("risk_state"."scope" IN ('PAPER', 'LIVE')),
	CONSTRAINT "chk_risk_state_estop" CHECK("risk_state"."emergency_stop_engaged" IN (0, 1)),
	CONSTRAINT "chk_risk_state_close_on_stop" CHECK("risk_state"."close_open_positions_on_stop" IN (0, 1)),
	CONSTRAINT "chk_risk_state_tilt_locked" CHECK("risk_state"."tilt_locked" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`schema_version` integer NOT NULL,
	`value_json` text NOT NULL,
	`updated_utc_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER `trg_audit_events_no_update`
BEFORE UPDATE ON `audit_events`
BEGIN
	SELECT RAISE(ABORT, 'audit_events is append-only: UPDATE forbidden');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_audit_events_no_delete`
BEFORE DELETE ON `audit_events`
BEGIN
	SELECT RAISE(ABORT, 'audit_events is append-only: DELETE forbidden');
END;
