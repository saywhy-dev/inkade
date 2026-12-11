-- Wave 0A first-principles foundations:
-- 1. document-level highlight discussions (`anchor_kind`)
-- 2. first-class workspace tag metadata (`workspace_tags`)
-- 3. task provenance links (`source_doc_id`, `source_highlight_id`)
-- 4. optional document visual identity & maturity (`icon`, `doc_status`)
ALTER TABLE `document_highlights` ADD COLUMN `anchor_kind` text NOT NULL DEFAULT 'quote';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_document_highlights_doc_kind` ON `document_highlights` (`document_id`, `anchor_kind`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `workspace_tags` (
  `workspace_id` text NOT NULL REFERENCES `workspaces`(`id`) ON DELETE CASCADE,
  `tag_key` text NOT NULL,
  `display_name` text NOT NULL,
  `color` text,
  `icon` text,
  `description` text NOT NULL DEFAULT '',
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  PRIMARY KEY (`workspace_id`, `tag_key`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_workspace_tags_ws` ON `workspace_tags` (`workspace_id`);
--> statement-breakpoint
ALTER TABLE `document_tasks` ADD COLUMN `source_doc_id` text REFERENCES `documents`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `document_tasks` ADD COLUMN `source_highlight_id` text REFERENCES `document_highlights`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_document_tasks_source_doc` ON `document_tasks` (`workspace_id`, `source_doc_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_document_tasks_source_hl` ON `document_tasks` (`workspace_id`, `source_highlight_id`);
--> statement-breakpoint
ALTER TABLE `outline_nodes` ADD COLUMN `source_doc_id` text REFERENCES `documents`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `outline_nodes` ADD COLUMN `source_highlight_id` text REFERENCES `document_highlights`(`id`) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_outline_nodes_source_doc` ON `outline_nodes` (`document_id`, `source_doc_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_outline_nodes_source_hl` ON `outline_nodes` (`document_id`, `source_highlight_id`);
--> statement-breakpoint
ALTER TABLE `documents` ADD COLUMN `icon` text;
--> statement-breakpoint
ALTER TABLE `documents` ADD COLUMN `doc_status` text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_documents_ws_status` ON `documents` (`workspace_id`, `doc_status`);
