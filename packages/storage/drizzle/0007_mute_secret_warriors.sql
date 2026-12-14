CREATE TABLE `approval_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`client_order_id` text NOT NULL,
	`signal_id` text,
	`strategy_id` text NOT NULL,
	`provider` text DEFAULT 'binance-spot-testnet' NOT NULL,
	`execution_target` text NOT NULL,
	`symbol` text NOT NULL,
	`side` text NOT NULL,
	`order_type` text NOT NULL,
	`entry_price` text NOT NULL,
	`stop_loss` text NOT NULL,
	`take_profit` text NOT NULL,
	`quantity` text NOT NULL,
	`risk_amount` text NOT NULL,
	`risk_percent` real NOT NULL,
	`filled_quantity` text DEFAULT '0' NOT NULL,
	`broker_order_id` text,
	`risk_snapshot_json` text NOT NULL,
	`approval_hash` text NOT NULL,
	`status` text NOT NULL,
	`decision_reason` text,
	`created_at_utc_ms` integer NOT NULL,
	`expires_at_utc_ms` integer NOT NULL,
	`approved_at_utc_ms` integer,
	`dispatched_at_utc_ms` integer,
	`terminal_at_utc_ms` integer,
	CONSTRAINT "chk_approval_requests_target" CHECK("approval_requests"."execution_target" IN ('testnet','live')),
	CONSTRAINT "chk_approval_requests_side" CHECK("approval_requests"."side" IN ('BUY','SELL')),
	CONSTRAINT "chk_approval_requests_type" CHECK("approval_requests"."order_type" IN ('MARKET','LIMIT','STOP')),
	CONSTRAINT "chk_approval_requests_status" CHECK("approval_requests"."status" IN ('PENDING','APPROVED','DISPATCHED','FILLED','PARTIAL','REJECTED','EXPIRED','CANCELLED'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `approval_requests_client_order_id_unique` ON `approval_requests` (`client_order_id`);--> statement-breakpoint
CREATE INDEX `idx_approval_requests_status` ON `approval_requests` (`status`,`expires_at_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_approval_requests_created` ON `approval_requests` (`created_at_utc_ms`,`id`);--> statement-breakpoint
CREATE TABLE `live_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`execution_target` text DEFAULT 'testnet' NOT NULL,
	`account_label` text NOT NULL,
	`base_currency` text DEFAULT 'USDT' NOT NULL,
	`last_synced_balance` text NOT NULL,
	`last_synced_equity` text NOT NULL,
	`peak_equity` text DEFAULT '0' NOT NULL,
	`last_synced_utc_ms` integer NOT NULL,
	`created_utc_ms` integer NOT NULL,
	CONSTRAINT "chk_live_accounts_target" CHECK("live_accounts"."execution_target" IN ('testnet','live'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_live_accounts_target_provider` ON `live_accounts` (`execution_target`,`provider`);--> statement-breakpoint
CREATE TABLE `live_fills` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`broker_fill_id` text NOT NULL,
	`execution_target` text NOT NULL,
	`symbol` text NOT NULL,
	`side` text NOT NULL,
	`price` text NOT NULL,
	`qty` text NOT NULL,
	`fee` text NOT NULL,
	`fee_asset` text NOT NULL,
	`filled_utc_ms` integer NOT NULL,
	FOREIGN KEY (`order_id`) REFERENCES `live_orders`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_live_fills_target" CHECK("live_fills"."execution_target" IN ('testnet','live')),
	CONSTRAINT "chk_live_fills_side" CHECK("live_fills"."side" IN ('BUY','SELL'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_fills_broker_fill_id_unique` ON `live_fills` (`broker_fill_id`);--> statement-breakpoint
CREATE INDEX `idx_live_fills_order` ON `live_fills` (`order_id`,`filled_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_live_fills_filled` ON `live_fills` (`filled_utc_ms`,`id`);--> statement-breakpoint
CREATE TABLE `live_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`approval_request_id` text,
	`client_order_id` text NOT NULL,
	`broker_order_id` text,
	`execution_target` text NOT NULL,
	`provider` text NOT NULL,
	`strategy_id` text NOT NULL,
	`symbol` text NOT NULL,
	`side` text NOT NULL,
	`order_type` text NOT NULL,
	`qty` text NOT NULL,
	`entry_price` text NOT NULL,
	`sl_price` text NOT NULL,
	`tp_price` text NOT NULL,
	`filled_qty` text DEFAULT '0' NOT NULL,
	`avg_fill_price` text,
	`payload_hash` text NOT NULL,
	`mode` text DEFAULT 'APPROVAL' NOT NULL,
	`status` text NOT NULL,
	`reject_reason` text,
	`reconciliation_note` text,
	`created_utc_ms` integer NOT NULL,
	`updated_utc_ms` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `live_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`approval_request_id`) REFERENCES `approval_requests`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_live_orders_target" CHECK("live_orders"."execution_target" IN ('testnet','live')),
	CONSTRAINT "chk_live_orders_side" CHECK("live_orders"."side" IN ('BUY','SELL')),
	CONSTRAINT "chk_live_orders_type" CHECK("live_orders"."order_type" IN ('MARKET','LIMIT','STOP')),
	CONSTRAINT "chk_live_orders_mode" CHECK("live_orders"."mode" IN ('APPROVAL','TURBO')),
	CONSTRAINT "chk_live_orders_status" CHECK("live_orders"."status" IN ('SUBMITTING','ACKNOWLEDGED','PARTIALLY_FILLED','FILLED','CANCELLED','BROKER_REJECTED','UNKNOWN','CLOSED'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_orders_client_order_id_unique` ON `live_orders` (`client_order_id`);--> statement-breakpoint
CREATE INDEX `idx_live_orders_status` ON `live_orders` (`status`,`updated_utc_ms`);--> statement-breakpoint
CREATE INDEX `idx_live_orders_created` ON `live_orders` (`created_utc_ms`,`id`);--> statement-breakpoint
CREATE TABLE `live_positions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`entry_order_id` text NOT NULL,
	`execution_target` text NOT NULL,
	`symbol` text NOT NULL,
	`side` text NOT NULL,
	`qty` text NOT NULL,
	`avg_entry_price` text NOT NULL,
	`sl_price` text NOT NULL,
	`tp_price` text NOT NULL,
	`risk_amount` text NOT NULL,
	`risk_pct` real NOT NULL,
	`status` text NOT NULL,
	`realized_pnl` text DEFAULT '0' NOT NULL,
	`opened_utc_ms` integer NOT NULL,
	`closed_utc_ms` integer,
	FOREIGN KEY (`account_id`) REFERENCES `live_accounts`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`entry_order_id`) REFERENCES `live_orders`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "chk_live_positions_target" CHECK("live_positions"."execution_target" IN ('testnet','live')),
	CONSTRAINT "chk_live_positions_side" CHECK("live_positions"."side" IN ('LONG','SHORT')),
	CONSTRAINT "chk_live_positions_status" CHECK("live_positions"."status" IN ('OPEN','CLOSED'))
);
--> statement-breakpoint
CREATE INDEX `idx_live_positions_open` ON `live_positions` (`account_id`,`status`);