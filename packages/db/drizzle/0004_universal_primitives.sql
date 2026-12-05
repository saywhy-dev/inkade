CREATE INDEX IF NOT EXISTS `idx_document_highlights_workspace_status_updated` ON `document_highlights` (`workspace_id`, `status`, `updated_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_document_highlights_workspace_color_updated` ON `document_highlights` (`workspace_id`, `color`, `updated_at`);
--> statement-breakpoint
ALTER TABLE `context_packs` ADD COLUMN `summary_only_doc_ids_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `context_packs` ADD COLUMN `excluded_doc_ids_json` text DEFAULT '[]' NOT NULL;
--> statement-breakpoint
ALTER TABLE `attachments` ADD COLUMN `extracted_text` text;
--> statement-breakpoint
ALTER TABLE `attachments` ADD COLUMN `extraction_status` text DEFAULT 'none' NOT NULL;
