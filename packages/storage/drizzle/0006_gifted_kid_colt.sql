CREATE TABLE `alert_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`alert_event_id` text NOT NULL,
	`channel` text NOT NULL,
	`status` text NOT NULL,
	`attempt_count` integer DEFAULT 1 NOT NULL,
	`provider_message_id` text,
	`error_message` text,
	`suppressed_reason` text,
	`dispatched_utc_ms` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`alert_event_id`) REFERENCES `alert_events`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_alert_deliveries_channel" CHECK("alert_deliveries"."channel" IN ('IN_APP_TOAST','AUDIO_CHIME','BROWSER_NOTIFICATION','TELEGRAM')),
	CONSTRAINT "chk_alert_deliveries_status" CHECK("alert_deliveries"."status" IN ('SENT','FAILED','SUPPRESSED_COOLDOWN','SKIPPED_DISABLED','SKIPPED_UNCONFIGURED')),
	CONSTRAINT "chk_alert_deliveries_attempts" CHECK("alert_deliveries"."attempt_count" >= 0)
);
--> statement-breakpoint
CREATE INDEX `idx_alert_deliveries_event` ON `alert_deliveries` (`alert_event_id`);--> statement-breakpoint
CREATE INDEX `idx_alert_deliveries_channel_status` ON `alert_deliveries` (`channel`,`status`,`dispatched_utc_ms`);--> statement-breakpoint
CREATE TABLE `alert_events` (
	`id` text PRIMARY KEY NOT NULL,
	`rule_id` text,
	`event_type` text NOT NULL,
	`severity` text NOT NULL,
	`symbol` text,
	`tf` text,
	`dedup_key` text,
	`title` text NOT NULL,
	`message` text NOT NULL,
	`screen_ref` text,
	`payload_json` text NOT NULL,
	`acknowledged` integer DEFAULT 0 NOT NULL,
	`acknowledged_utc_ms` integer,
	`occurred_utc_ms` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `alert_rules`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chk_alert_events_severity" CHECK("alert_events"."severity" IN ('INFO','WARNING','CRITICAL')),
	CONSTRAINT "chk_alert_events_ack" CHECK("alert_events"."acknowledged" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `idx_alert_events_occurred` ON `alert_events` (`occurred_utc_ms`,`id`);--> statement-breakpoint
CREATE INDEX `idx_alert_events_type_symbol` ON `alert_events` (`event_type`,`symbol`,`occurred_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_alert_events_dedup` ON `alert_events` (`dedup_key`);--> statement-breakpoint
CREATE TABLE `alert_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`event_type` text NOT NULL,
	`is_enabled` integer DEFAULT 1 NOT NULL,
	`min_grade` text,
	`symbols_json` text DEFAULT '[]' NOT NULL,
	`channels_json` text NOT NULL,
	`cooldown_ms` integer DEFAULT 60000 NOT NULL,
	`created_utc_ms` integer NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	CONSTRAINT "chk_alert_rules_enabled" CHECK("alert_rules"."is_enabled" IN (0, 1)),
	CONSTRAINT "chk_alert_rules_min_grade" CHECK("alert_rules"."min_grade" IS NULL OR "alert_rules"."min_grade" IN ('A+','A','B')),
	CONSTRAINT "chk_alert_rules_cooldown" CHECK("alert_rules"."cooldown_ms" >= 0)
);
--> statement-breakpoint
CREATE INDEX `idx_alert_rules_event` ON `alert_rules` (`event_type`,`is_enabled`);--> statement-breakpoint
CREATE TABLE `journal_ai_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`journal_entry_id` text NOT NULL,
	`prompt_version` text NOT NULL,
	`input_hash` text NOT NULL,
	`review_mode` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`latency_ms` integer NOT NULL,
	`degraded_reason` text,
	`review_json` text NOT NULL,
	`token_usage_json` text,
	`generated_utc_ms` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_journal_ai_reviews_mode" CHECK("journal_ai_reviews"."review_mode" IN ('DETERMINISTIC_ONLY','AI_ENRICHED')),
	CONSTRAINT "chk_journal_ai_reviews_provider" CHECK("journal_ai_reviews"."provider" IN ('gemini','ollama','deterministic-only')),
	CONSTRAINT "chk_journal_ai_reviews_latency" CHECK("journal_ai_reviews"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_journal_ai_reviews_key` ON `journal_ai_reviews` (`journal_entry_id`,`prompt_version`);--> statement-breakpoint
CREATE INDEX `idx_journal_ai_reviews_hash` ON `journal_ai_reviews` (`input_hash`);--> statement-breakpoint
CREATE TABLE `journal_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`journal_entry_id` text NOT NULL,
	`rel_path` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`caption` text DEFAULT '' NOT NULL,
	`created_utc_ms` integer NOT NULL,
	FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_journal_attachments_mime" CHECK("journal_attachments"."mime_type" IN ('image/png','image/webp')),
	CONSTRAINT "chk_journal_attachments_size" CHECK("journal_attachments"."byte_size" > 0 AND "journal_attachments"."byte_size" <= 10485760)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `journal_attachments_rel_path_unique` ON `journal_attachments` (`rel_path`);--> statement-breakpoint
CREATE INDEX `idx_journal_attachments_entry` ON `journal_attachments` (`journal_entry_id`,`created_utc_ms`);--> statement-breakpoint
CREATE TABLE `journal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`environment` text NOT NULL,
	`signal_id` text,
	`paper_position_id` text,
	`backtest_trade_id` text,
	`live_position_id` text,
	`strategy_version_id` text,
	`symbol` text NOT NULL,
	`tf` text NOT NULL,
	`side` text,
	`setup_grade` text,
	`planned_json` text NOT NULL,
	`actual_json` text NOT NULL,
	`rule_context_json` text NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`emotion_notes` text DEFAULT '' NOT NULL,
	`owner_notes` text DEFAULT '' NOT NULL,
	`ai_review_json` text,
	`opened_utc_ms` integer NOT NULL,
	`closed_utc_ms` integer,
	`created_utc_ms` integer NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	FOREIGN KEY (`signal_id`) REFERENCES `signals`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`paper_position_id`) REFERENCES `paper_positions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`backtest_trade_id`) REFERENCES `backtest_trades`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`strategy_version_id`) REFERENCES `strategy_versions`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_journal_entries_env" CHECK("journal_entries"."environment" IN ('MANUAL','PAPER','BACKTEST','LIVE')),
	CONSTRAINT "chk_journal_entries_tf" CHECK("journal_entries"."tf" IN ('15m','1h','4h','1D')),
	CONSTRAINT "chk_journal_entries_side" CHECK("journal_entries"."side" IS NULL OR "journal_entries"."side" IN ('LONG','SHORT')),
	CONSTRAINT "chk_journal_entries_grade" CHECK("journal_entries"."setup_grade" IS NULL OR "journal_entries"."setup_grade" IN ('A+','A','B','SKIP')),
	CONSTRAINT "chk_journal_entries_single_trade_link" CHECK(((CASE WHEN "journal_entries"."paper_position_id" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "journal_entries"."backtest_trade_id" IS NOT NULL THEN 1 ELSE 0 END) + (CASE WHEN "journal_entries"."live_position_id" IS NOT NULL THEN 1 ELSE 0 END)) <= 1)
);
--> statement-breakpoint
CREATE INDEX `idx_journal_opened` ON `journal_entries` (`symbol`,`opened_utc_ms`,`id`);--> statement-breakpoint
CREATE INDEX `idx_journal_environment` ON `journal_entries` (`environment`,`opened_utc_ms`,`id`);