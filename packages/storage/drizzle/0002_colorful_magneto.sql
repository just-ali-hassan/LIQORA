CREATE TABLE `analysis_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`is_mock` integer DEFAULT 0 NOT NULL,
	`feed_state` text NOT NULL,
	`symbol` text NOT NULL,
	`tf` text NOT NULL,
	`strategy_version_id` text NOT NULL,
	`evaluation_now_utc_ms` integer NOT NULL,
	`input_hash` text NOT NULL,
	`ltf_bias` text NOT NULL,
	`htf_overall_bias` text NOT NULL,
	`snapshot_json` text NOT NULL,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`strategy_version_id`) REFERENCES `strategy_versions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_analysis_snapshots_is_mock" CHECK("analysis_snapshots"."is_mock" IN (0, 1)),
	CONSTRAINT "chk_analysis_snapshots_feed_state" CHECK("analysis_snapshots"."feed_state" IN ('HEALTHY','MARKET_CLOSED','STALE')),
	CONSTRAINT "chk_analysis_snapshots_tf" CHECK("analysis_snapshots"."tf" IN ('15m','1h','4h','1D')),
	CONSTRAINT "chk_analysis_snapshots_ltf_bias" CHECK("analysis_snapshots"."ltf_bias" IN ('BULLISH','BEARISH','NEUTRAL')),
	CONSTRAINT "chk_analysis_snapshots_htf_bias" CHECK("analysis_snapshots"."htf_overall_bias" IN ('BULLISH','BEARISH','NEUTRAL'))
);
--> statement-breakpoint
CREATE INDEX `idx_analysis_snapshots_lookup` ON `analysis_snapshots` (`provider`,`symbol`,`tf`,`evaluation_now_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_analysis_snapshots_hash` ON `analysis_snapshots` (`input_hash`);--> statement-breakpoint
CREATE TABLE `signals` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`is_mock` integer DEFAULT 0 NOT NULL,
	`symbol` text NOT NULL,
	`tf` text NOT NULL,
	`candle_open_utc_ms` integer NOT NULL,
	`strategy_version_id` text NOT NULL,
	`poi_id` text NOT NULL,
	`direction` text NOT NULL,
	`grade` text NOT NULL,
	`evidence_json` text NOT NULL,
	`invalidation_price` text NOT NULL,
	`entry_price` text NOT NULL,
	`sl_price` text NOT NULL,
	`tp1_price` text NOT NULL,
	`tp2_price` text,
	`rr_ratio` real NOT NULL,
	`input_hash` text NOT NULL,
	`ai_rationale_json` text,
	`ai_provider` text,
	`ai_generated_utc_ms` integer,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`strategy_version_id`) REFERENCES `strategy_versions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_signals_is_mock" CHECK("signals"."is_mock" IN (0, 1)),
	CONSTRAINT "chk_signals_tf" CHECK("signals"."tf" IN ('15m','1h','4h','1D')),
	CONSTRAINT "chk_signals_direction" CHECK("signals"."direction" IN ('LONG','SHORT','NO_SETUP')),
	CONSTRAINT "chk_signals_grade" CHECK("signals"."grade" IN ('A+','A','B','SKIP'))
);
--> statement-breakpoint
CREATE INDEX `idx_signals_symbol_tf` ON `signals` (`symbol`,`tf`,`created_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_signals_grade` ON `signals` (`grade`,`created_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_signals_input_hash` ON `signals` (`input_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_signals_dedup` ON `signals` (`provider`,`symbol`,`tf`,`strategy_version_id`,`poi_id`,`direction`);--> statement-breakpoint
CREATE TABLE `strategies` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`is_default` integer DEFAULT 0 NOT NULL,
	`is_enabled` integer DEFAULT 1 NOT NULL,
	`active_version_id` text,
	`created_utc_ms` integer NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	CONSTRAINT "chk_strategies_is_default" CHECK("strategies"."is_default" IN (0, 1)),
	CONSTRAINT "chk_strategies_is_enabled" CHECK("strategies"."is_enabled" IN (0, 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `strategies_slug_unique` ON `strategies` (`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `strategies_name_unique` ON `strategies` (`name`);--> statement-breakpoint
CREATE TABLE `strategy_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`strategy_id` text NOT NULL,
	`version_number` integer NOT NULL,
	`params_json` text NOT NULL,
	`rule_ast_json` text NOT NULL,
	`params_hash` text NOT NULL,
	`engine_schema_version` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`strategy_id`) REFERENCES `strategies`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_strategy_versions_number" CHECK("strategy_versions"."version_number" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_strategy_versions_unique` ON `strategy_versions` (`strategy_id`,`version_number`);
--> statement-breakpoint
CREATE TRIGGER `trg_strategy_versions_no_update`
BEFORE UPDATE ON `strategy_versions`
BEGIN
	SELECT RAISE(ABORT, 'strategy_versions is immutable: UPDATE forbidden');
END;
--> statement-breakpoint
CREATE TRIGGER `trg_strategy_versions_no_delete`
BEFORE DELETE ON `strategy_versions`
BEGIN
	SELECT RAISE(ABORT, 'strategy_versions is immutable: DELETE forbidden');
END;