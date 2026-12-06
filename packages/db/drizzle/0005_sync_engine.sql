CREATE TABLE IF NOT EXISTS `sync_workspace_state` (
  `workspace_id` text PRIMARY KEY NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `sync_epoch` text NOT NULL,
  `current_seq` integer DEFAULT 0 NOT NULL,
  `min_retained_seq` integer DEFAULT 0 NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_changelog` (
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `entity_type` text NOT NULL,
  `entity_id` text NOT NULL,
  `sync_seq` integer NOT NULL,
  `space_id` text,
  `op` text NOT NULL,
  `occurred_at` text NOT NULL,
  PRIMARY KEY (`workspace_id`, `entity_type`, `entity_id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `idx_sync_changelog_ws_seq` ON `sync_changelog` (`workspace_id`, `sync_seq`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sync_changelog_occurred` ON `sync_changelog` (`workspace_id`, `occurred_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_applied_mutations` (
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `client_id` text NOT NULL,
  `mutation_id` text NOT NULL,
  `client_seq` integer NOT NULL,
  `status` text NOT NULL,
  `result_json` text NOT NULL,
  `applied_at` text NOT NULL,
  PRIMARY KEY (`workspace_id`, `client_id`, `mutation_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sync_applied_mutations_at` ON `sync_applied_mutations` (`workspace_id`, `applied_at`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_client_id_aliases` (
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `client_id` text NOT NULL,
  `entity_type` text NOT NULL,
  `client_entity_id` text NOT NULL,
  `canonical_entity_id` text NOT NULL,
  `created_at` text NOT NULL,
  PRIMARY KEY (`workspace_id`, `client_id`, `entity_type`, `client_entity_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_entity_checksums` (
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `entity_type` text NOT NULL,
  `entity_id` text NOT NULL,
  `document_id` text,
  `space_id` text,
  `kind` text,
  `visibility` text,
  `bucket` integer NOT NULL,
  `entity_seq` integer NOT NULL,
  `hash_hi` integer NOT NULL,
  `hash_lo` integer NOT NULL,
  PRIMARY KEY (`workspace_id`, `entity_type`, `entity_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sync_checksums_scope_bucket` ON `sync_entity_checksums` (`workspace_id`, `entity_type`, `bucket`, `space_id`, `kind`, `visibility`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_sync_checksums_doc` ON `sync_entity_checksums` (`workspace_id`, `document_id`);
--> statement-breakpoint
ALTER TABLE `document_highlights` ADD COLUMN `anchor_status` text DEFAULT 'anchored' NOT NULL;
