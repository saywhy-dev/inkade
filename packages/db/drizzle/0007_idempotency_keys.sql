-- Idempotent write-entry dedupe ledger.
-- One row per (workspace, principal, operation scope, client-supplied key). Rows are claimed with
-- INSERT .. ON CONFLICT DO NOTHING so concurrent retries of the same key serialize on the unique
-- index instead of creating duplicate resources; the stored `resource_id` lets a replay return the
-- resource created by the first attempt even when the original HTTP response was lost.
CREATE TABLE IF NOT EXISTS `idempotency_keys` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `principal_id` text NOT NULL,
  `scope` text NOT NULL,
  `key` text NOT NULL,
  `resource_id` text,
  `response_json` text,
  `status` text DEFAULT 'pending' NOT NULL,
  `created_at` text NOT NULL,
  `expires_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idempotency_keys_scope_unique` ON `idempotency_keys` (`workspace_id`, `principal_id`, `scope`, `key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_idempotency_keys_expires_at` ON `idempotency_keys` (`expires_at`);
--> statement-breakpoint
-- Additive columns: safe for databases that already applied an earlier revision of this
-- unpublished migration (the ledger table is created above when missing).
ALTER TABLE `idempotency_keys` ADD COLUMN `request_hash` text;
--> statement-breakpoint
ALTER TABLE `sync_changelog` ADD COLUMN `prev_space_id` text;
