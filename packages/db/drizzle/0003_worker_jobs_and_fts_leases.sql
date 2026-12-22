ALTER TABLE `pending_index_jobs` ADD COLUMN `lease_owner` text;
--> statement-breakpoint
ALTER TABLE `pending_index_jobs` ADD COLUMN `lease_token` text;
--> statement-breakpoint
ALTER TABLE `pending_index_jobs` ADD COLUMN `lease_until` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_pending_index_jobs_lease`
  ON `pending_index_jobs` (`status`, `lease_until`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `worker_jobs` (
  `id` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `job_type` text NOT NULL,
  `dedupe_key` text NOT NULL,
  `priority` integer DEFAULT 0 NOT NULL,
  `blob_id` text,
  `entity_type` text,
  `entity_id` text,
  `target_version` integer,
  `status` text DEFAULT 'pending' NOT NULL,
  `attempts` integer DEFAULT 0 NOT NULL,
  `max_attempts` integer DEFAULT 3 NOT NULL,
  `lease_owner` text,
  `lease_token` text,
  `lease_until` text,
  `next_retry_at` text NOT NULL,
  `payload_json` text NOT NULL,
  `progress_json` text,
  `last_error` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON DELETE cascade,
  FOREIGN KEY (`blob_id`) REFERENCES `blobs`(`id`) ON DELETE cascade,
  FOREIGN KEY (`entity_type`, `entity_id`) REFERENCES `objects`(`type_id`, `id`) ON DELETE cascade,
  CONSTRAINT "chk_worker_jobs_type_nonempty" CHECK(length(job_type) > 0),
  CONSTRAINT "chk_worker_jobs_status" CHECK(status IN ('pending', 'leased', 'completed', 'failed')),
  CONSTRAINT "chk_worker_jobs_attempts" CHECK(attempts >= 0 AND max_attempts >= 1),
  CONSTRAINT "chk_worker_jobs_entity_pair" CHECK((entity_type IS NULL) = (entity_id IS NULL)),
  CONSTRAINT "chk_worker_jobs_blob_prefix" CHECK(lower(substr(job_type, 1, 5)) != 'blob_' OR blob_id IS NOT NULL),
  CONSTRAINT "chk_worker_jobs_no_fts" CHECK(job_type != 'fts_tokenize'),
  CONSTRAINT "chk_worker_jobs_payload_size" CHECK(length(payload_json) <= 16384),
  CONSTRAINT "chk_worker_jobs_progress_size" CHECK(progress_json IS NULL OR length(progress_json) <= 4096),
  CONSTRAINT "chk_worker_jobs_error_size" CHECK(last_error IS NULL OR length(last_error) <= 2000),
  CONSTRAINT "chk_worker_jobs_lease_cols" CHECK(
    (status = 'leased' AND lease_owner IS NOT NULL AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
    OR (status != 'leased' AND lease_owner IS NULL AND lease_token IS NULL AND lease_until IS NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `ux_worker_jobs_ws_type_dedupe`
  ON `worker_jobs` (`workspace_id`, `job_type`, `dedupe_key`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_worker_jobs_claim`
  ON `worker_jobs` (`status`, `priority` DESC, `next_retry_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_worker_jobs_lease`
  ON `worker_jobs` (`status`, `lease_until`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_worker_jobs_ws_type`
  ON `worker_jobs` (`workspace_id`, `job_type`, `status`);
