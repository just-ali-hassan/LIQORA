CREATE TABLE `turbo_evaluations` (
	`id` text PRIMARY KEY NOT NULL,
	`idempotency_key` text NOT NULL,
	`dedup_key` text NOT NULL,
	`signal_id` text,
	`symbol` text NOT NULL,
	`timeframe` text NOT NULL,
	`candle_close_time_utc_ms` integer NOT NULL,
	`strategy_id` text NOT NULL,
	`strategy_version` integer NOT NULL,
	`strategy_hash` text NOT NULL,
	`policy_hash` text NOT NULL,
	`execution_target` text NOT NULL,
	`verdict` text NOT NULL,
	`outcome` text NOT NULL,
	`disarm_reason` text,
	`block_reasons_json` text DEFAULT '[]' NOT NULL,
	`risk_vetoes_json` text DEFAULT '[]' NOT NULL,
	`live_order_id` text,
	`broker_order_id` text,
	`detail` text,
	`evaluated_at_utc_ms` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`live_order_id`) REFERENCES `live_orders`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_turbo_eval_tf" CHECK("turbo_evaluations"."timeframe" IN ('15m','1h','4h','1D')),
	CONSTRAINT "chk_turbo_eval_target" CHECK("turbo_evaluations"."execution_target" IN ('testnet','live')),
	CONSTRAINT "chk_turbo_eval_verdict" CHECK("turbo_evaluations"."verdict" IN ('ALLOW_AUTO_DISPATCH','BLOCK')),
	CONSTRAINT "chk_turbo_eval_outcome" CHECK("turbo_evaluations"."outcome" IN ('DISPATCHED','BLOCKED','AUTO_DISARMED','SKIPPED_NOT_ARMED','BROKER_REJECTED','BROKER_UNKNOWN'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `turbo_evaluations_idempotency_key_unique` ON `turbo_evaluations` (`idempotency_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `turbo_evaluations_dedup_key_unique` ON `turbo_evaluations` (`dedup_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_turbo_eval_candle_dedup` ON `turbo_evaluations` (`symbol`,`timeframe`,`candle_close_time_utc_ms`,`strategy_hash`);--> statement-breakpoint
CREATE INDEX `idx_turbo_eval_evaluated` ON `turbo_evaluations` (`evaluated_at_utc_ms`,`id`);--> statement-breakpoint
CREATE INDEX `idx_turbo_eval_outcome` ON `turbo_evaluations` (`outcome`,`evaluated_at_utc_ms`);--> statement-breakpoint
CREATE TABLE `turbo_state` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'DISARMED' NOT NULL,
	`disarm_reason` text,
	`armed_at_utc_ms` integer,
	`expires_at_utc_ms` integer,
	`disarmed_at_utc_ms` integer,
	`policy_json` text NOT NULL,
	`policy_hash` text NOT NULL,
	`pinned_strategy_id` text NOT NULL,
	`pinned_strategy_version` integer NOT NULL,
	`pinned_strategy_hash` text NOT NULL,
	`daily_window_date_utc` text,
	`orders_dispatched_today` integer DEFAULT 0 NOT NULL,
	`last_order_at_by_symbol_json` text DEFAULT '{}' NOT NULL,
	`last_dispatched_client_order_id` text,
	`owner_attested_at_utc_ms` integer,
	`sequence` integer DEFAULT 0 NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	CONSTRAINT "chk_turbo_state_singleton" CHECK("turbo_state"."id" = 'default'),
	CONSTRAINT "chk_turbo_state_status" CHECK("turbo_state"."status" IN ('DISARMED','ARMED','AUTO_DISARMED'))
);
