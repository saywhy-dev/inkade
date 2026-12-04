-- Audit hardening: nullable additive columns keep upgrades from existing databases lossless.
-- drizzle-kit omits ON DELETE SET NULL on ALTER TABLE ADD COLUMN, so it is written by hand
-- to match the foreignKey() declared in schema/sqlite.ts.
ALTER TABLE `agent_briefing_jobs` ADD `created_by_token_id` text REFERENCES api_tokens(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `agent_briefing_jobs` ADD `creator_scope_json` text;--> statement-breakpoint
ALTER TABLE `thread_wake_events` ADD `target_token_id` text REFERENCES api_tokens(id) ON DELETE SET NULL;--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_ws_token_status` ON `thread_wake_events` (`workspace_id`,`target_token_id`,`delivery_status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_ws_trashed_pinned_updated` ON `documents` (`workspace_id`,`trashed_at`,`pinned` DESC,`updated_at` DESC,`id`);
