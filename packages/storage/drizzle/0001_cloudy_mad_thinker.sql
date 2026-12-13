CREATE TABLE `candles` (
	`provider` text NOT NULL,
	`symbol` text NOT NULL,
	`tf` text NOT NULL,
	`open_time_utc_ms` integer NOT NULL,
	`close_time_utc_ms` integer NOT NULL,
	`open_scaled` integer NOT NULL,
	`high_scaled` integer NOT NULL,
	`low_scaled` integer NOT NULL,
	`close_scaled` integer NOT NULL,
	`volume` text NOT NULL,
	`ingested_utc_ms` integer NOT NULL,
	PRIMARY KEY(`provider`, `symbol`, `tf`, `open_time_utc_ms`),
	FOREIGN KEY (`provider`,`symbol`) REFERENCES `instruments`(`provider`,`symbol`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_candles_provider_not_mock" CHECK("candles"."provider" NOT IN ('mock', 'mock-seeded')),
	CONSTRAINT "chk_candles_tf" CHECK("candles"."tf" IN ('15m','1h','4h','1D')),
	CONSTRAINT "chk_candles_close_after_open" CHECK("candles"."close_time_utc_ms" > "candles"."open_time_utc_ms"),
	CONSTRAINT "chk_candles_high_ge_low" CHECK("candles"."high_scaled" >= "candles"."low_scaled")
);
--> statement-breakpoint
CREATE INDEX `idx_candles_lookup` ON `candles` (`provider`,`symbol`,`tf`,`open_time_utc_ms`);