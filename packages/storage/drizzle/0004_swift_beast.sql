ALTER TABLE `strategies` ADD `is_archived` integer DEFAULT 0 NOT NULL CONSTRAINT "chk_strategies_is_archived" CHECK("is_archived" IN (0, 1));--> statement-breakpoint
ALTER TABLE `strategies` ADD `archived_utc_ms` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_strategies_single_active` ON `strategies` (`is_enabled`) WHERE `is_enabled` = 1 AND `is_archived` = 0;--> statement-breakpoint
ALTER TABLE `strategy_versions` ADD `strategy_hash` text;--> statement-breakpoint
CREATE TRIGGER `trg_strategies_no_delete_default`
BEFORE DELETE ON `strategies`
WHEN OLD.`is_default` = 1
BEGIN
	SELECT RAISE(ABORT, 'built-in default strategy cannot be deleted');
END;
