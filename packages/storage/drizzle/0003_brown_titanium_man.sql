CREATE TABLE `signal_ai_explanations` (
	`id` text PRIMARY KEY NOT NULL,
	`signal_id` text NOT NULL,
	`prompt_version` text NOT NULL,
	`input_hash` text NOT NULL,
	`explanation_mode` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`latency_ms` integer NOT NULL,
	`degraded_reason` text,
	`explanation_json` text NOT NULL,
	`token_usage_json` text,
	`generated_utc_ms` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	FOREIGN KEY (`signal_id`) REFERENCES `signals`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_signal_ai_explanations_mode" CHECK("signal_ai_explanations"."explanation_mode" IN ('DETERMINISTIC_ONLY','AI_ENRICHED')),
	CONSTRAINT "chk_signal_ai_explanations_provider" CHECK("signal_ai_explanations"."provider" IN ('gemini','ollama','deterministic-only')),
	CONSTRAINT "chk_signal_ai_explanations_latency" CHECK("signal_ai_explanations"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_signal_ai_explanations_key` ON `signal_ai_explanations` (`signal_id`,`prompt_version`);--> statement-breakpoint
CREATE INDEX `idx_signal_ai_explanations_hash` ON `signal_ai_explanations` (`input_hash`);