CREATE TABLE IF NOT EXISTS `pending_index_jobs` (
  `entity_key` text PRIMARY KEY NOT NULL,
  `workspace_id` text NOT NULL,
  `entity_type` text NOT NULL,
  `entity_id` text NOT NULL,
  `scope_root_id` text NOT NULL,
  `space_id` text NOT NULL,
  `target_version` integer NOT NULL,
  `trashed_at` text,
  `updated_at` text NOT NULL,
  `status` text DEFAULT 'pending' NOT NULL,
  `attempts` integer DEFAULT 0 NOT NULL,
  `last_error` text,
  `enqueued_at` text NOT NULL,
  `next_retry_at` text NOT NULL,
  FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`entity_type`,`entity_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
  CONSTRAINT "chk_pending_index_jobs_status" CHECK(status IN ('pending', 'failed'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_pending_index_jobs_due`
  ON `pending_index_jobs` (`status`, `next_retry_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_pending_index_jobs_ws_entity`
  ON `pending_index_jobs` (`workspace_id`, `entity_type`, `entity_id`);
