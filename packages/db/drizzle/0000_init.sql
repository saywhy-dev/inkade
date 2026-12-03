CREATE TABLE `ade_thread_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`document_id` text NOT NULL,
	`node_id` text,
	`selection_anchor_json` text,
	`ade_kind` text NOT NULL,
	`external_workspace_id` text,
	`external_thread_id` text NOT NULL,
	`deep_link` text,
	`title` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`last_summary` text,
	`unread_result` integer DEFAULT false NOT NULL,
	`last_synced_at` text NOT NULL,
	`created_at` text NOT NULL,
	`running_since` text,
	`parent_binding_id` text,
	`progress_steps_json` text,
	`pending_approval_json` text,
	`steering_queue_json` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`node_id`) REFERENCES `outline_nodes`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_ade_bindings_doc` ON `ade_thread_bindings` (`workspace_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `idx_ade_bindings_status` ON `ade_thread_bindings` (`workspace_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_ade_bindings_external` ON `ade_thread_bindings` (`workspace_id`,`ade_kind`,`external_thread_id`);--> statement-breakpoint
CREATE TABLE `agent_briefing_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`cron_expr` text NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`execution_path` text DEFAULT 'builtin_rag' NOT NULL,
	`binding_id` text,
	`token_rule_id` text,
	`target_space_id` text,
	`prompt_template` text NOT NULL,
	`sources_json` text DEFAULT '{}' NOT NULL,
	`target_json` text DEFAULT '{}' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_run_at` text,
	`last_status` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`token_rule_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_agent_briefing_jobs_workspace_enabled` ON `agent_briefing_jobs` (`workspace_id`,`enabled`);--> statement-breakpoint
CREATE TABLE `agent_briefing_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`trigger_kind` text DEFAULT 'schedule' NOT NULL,
	`status` text NOT NULL,
	`batch_id` text,
	`document_id` text,
	`summary` text,
	`citations_json` text DEFAULT '[]' NOT NULL,
	`error_message` text,
	`dismissed_at` text,
	`duration_ms` integer,
	`started_at` text NOT NULL,
	`finished_at` text,
	FOREIGN KEY (`job_id`) REFERENCES `agent_briefing_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_agent_briefing_runs_workspace_started` ON `agent_briefing_runs` (`workspace_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_briefing_runs_job_started` ON `agent_briefing_runs` (`job_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_agent_briefing_runs_workspace_status` ON `agent_briefing_runs` (`workspace_id`,`status`,`dismissed_at`);--> statement-breakpoint
CREATE TABLE `ai_settings` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`provider` text DEFAULT 'openai' NOT NULL,
	`base_url` text DEFAULT 'https://api.openai.com/v1' NOT NULL,
	`model` text DEFAULT 'gpt-4o-mini' NOT NULL,
	`api_key` text DEFAULT '' NOT NULL,
	`temperature` real DEFAULT 0.3 NOT NULL,
	`embedding_provider` text DEFAULT 'local' NOT NULL,
	`embedding_base_url` text DEFAULT '' NOT NULL,
	`embedding_model` text DEFAULT 'local-ngram-128' NOT NULL,
	`embedding_api_key` text DEFAULT '' NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_prefix` text NOT NULL,
	`scope_json` text NOT NULL,
	`expires_at` text,
	`revoked_at` text,
	`last_used_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_token_hash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_api_tokens_workspace` ON `api_tokens` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`document_id` text,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`storage_key` text NOT NULL,
	`filename` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_attachments_workspace_doc` ON `attachments` (`workspace_id`,`document_id`);--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`principal_kind` text NOT NULL,
	`token_id` text,
	`token_name` text,
	`transport` text NOT NULL,
	`action` text NOT NULL,
	`resource` text NOT NULL,
	`space_id` text,
	`document_id` text,
	`decision` text NOT NULL,
	`reason` text,
	`summary` text,
	`created_at` text NOT NULL,
	`before_revision_id` text,
	`after_revision_id` text,
	`diff_preview_json` text,
	`reversible` integer DEFAULT false NOT NULL,
	`irreversible_reason` text,
	`batch_id` text,
	`execution_mode` text DEFAULT 'autonomous' NOT NULL,
	`reversed_by_audit_id` text,
	`undo_payload_json` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_audit_logs_workspace_created` ON `audit_logs` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_token` ON `audit_logs` (`workspace_id`,`token_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_document` ON `audit_logs` (`workspace_id`,`document_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_workspace_batch` ON `audit_logs` (`workspace_id`,`batch_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `bridge_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`harness_name` text NOT NULL,
	`ade_kind` text NOT NULL,
	`external_thread_id` text NOT NULL,
	`workspace_path` text,
	`pid` integer,
	`capabilities_json` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'online' NOT NULL,
	`last_seen_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_bridge_sessions_unique` ON `bridge_sessions` (`workspace_id`,`harness_name`,`external_thread_id`);--> statement-breakpoint
CREATE INDEX `idx_bridge_sessions_ws_status` ON `bridge_sessions` (`workspace_id`,`status`,`last_seen_at`);--> statement-breakpoint
CREATE TABLE `calendar_events_cache` (
	`id` text PRIMARY KEY NOT NULL,
	`subscription_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`uid` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`location` text,
	`start_at` text NOT NULL,
	`end_at` text NOT NULL,
	`all_day` integer DEFAULT false NOT NULL,
	`timezone` text,
	`rrule` text,
	`exdates_json` text DEFAULT '[]' NOT NULL,
	`raw_summary_json` text DEFAULT '{}' NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `calendar_subscriptions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_calendar_events_cache_sub_uid` ON `calendar_events_cache` (`subscription_id`,`uid`);--> statement-breakpoint
CREATE INDEX `idx_calendar_events_cache_workspace_range` ON `calendar_events_cache` (`workspace_id`,`start_at`,`end_at`);--> statement-breakpoint
CREATE TABLE `calendar_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`color` text DEFAULT '#3b82f6' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`etag` text,
	`last_modified` text,
	`last_synced_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_calendar_subscriptions_workspace` ON `calendar_subscriptions` (`workspace_id`,`enabled`);--> statement-breakpoint
CREATE TABLE `chunk_embeddings` (
	`chunk_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`model_key` text NOT NULL,
	`dimensions` integer NOT NULL,
	`vector_blob` blob NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`chunk_id`, `model_key`),
	FOREIGN KEY (`chunk_id`) REFERENCES `document_chunks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_chunk_embeddings_workspace_model` ON `chunk_embeddings` (`workspace_id`,`model_key`);--> statement-breakpoint
CREATE TABLE `context_packs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`rules_json` text DEFAULT '{}' NOT NULL,
	`max_tokens` integer DEFAULT 12000 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_context_packs_workspace_slug` ON `context_packs` (`workspace_id`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_context_packs_workspace_updated` ON `context_packs` (`workspace_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `document_artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`document_id` text NOT NULL,
	`title` text NOT NULL,
	`html_source` text NOT NULL,
	`capabilities_json` text DEFAULT '{}' NOT NULL,
	`sources_json` text DEFAULT '[]' NOT NULL,
	`fallback_markdown` text NOT NULL,
	`height_px` integer DEFAULT 420 NOT NULL,
	`sha256` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_artifacts_ws_doc` ON `document_artifacts` (`workspace_id`,`document_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_document_artifacts_ws_updated` ON `document_artifacts` (`workspace_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `document_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`attachment_id` text NOT NULL,
	`companion_document_id` text,
	`asset_kind` text NOT NULL,
	`page_count` integer DEFAULT 0 NOT NULL,
	`annotations_json` text DEFAULT '[]' NOT NULL,
	`extracted_pages_json` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`attachment_id`) REFERENCES `attachments`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`companion_document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_document_assets_workspace_doc` ON `document_assets` (`workspace_id`,`companion_document_id`);--> statement-breakpoint
CREATE INDEX `idx_document_assets_workspace_att` ON `document_assets` (`workspace_id`,`attachment_id`);--> statement-breakpoint
CREATE TABLE `document_chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`doc_id` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`heading_path` text,
	`node_id` text,
	`token_count` integer NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`content_text` text NOT NULL,
	`content_hash` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`doc_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_chunks_workspace_doc` ON `document_chunks` (`workspace_id`,`doc_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_document_chunks_doc_idx` ON `document_chunks` (`doc_id`,`chunk_index`);--> statement-breakpoint
CREATE TABLE `document_highlights` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`document_id` text NOT NULL,
	`quote` text NOT NULL,
	`prefix_context` text DEFAULT '' NOT NULL,
	`suffix_context` text DEFAULT '' NOT NULL,
	`color` text DEFAULT 'amber' NOT NULL,
	`note_markdown` text DEFAULT '' NOT NULL,
	`binding_id` text,
	`status` text DEFAULT 'open' NOT NULL,
	`resolved_at` text,
	`resolved_by_type` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_document_highlights_doc` ON `document_highlights` (`workspace_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `idx_document_highlights_doc_status` ON `document_highlights` (`workspace_id`,`document_id`,`status`);--> statement-breakpoint
CREATE TABLE `document_links` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_document_id` text NOT NULL,
	`source_node_id` text,
	`target_document_id` text,
	`target_slug_or_title` text NOT NULL,
	`anchor_text` text,
	`context_snippet` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_node_id`) REFERENCES `outline_nodes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_document_links_target_doc` ON `document_links` (`workspace_id`,`target_document_id`);--> statement-breakpoint
CREATE INDEX `idx_document_links_target_name` ON `document_links` (`workspace_id`,`target_slug_or_title`);--> statement-breakpoint
CREATE INDEX `idx_document_links_source` ON `document_links` (`source_document_id`,`source_node_id`);--> statement-breakpoint
CREATE TABLE `document_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`content_markdown` text NOT NULL,
	`outline_snapshot_json` text,
	`change_summary` text,
	`actor_type` text NOT NULL,
	`actor_id` text,
	`batch_id` text,
	`execution_mode` text DEFAULT 'autonomous' NOT NULL,
	`reversed_by_audit_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_document_revisions_doc_ver` ON `document_revisions` (`document_id`,`version`);--> statement-breakpoint
CREATE INDEX `idx_document_revisions_batch` ON `document_revisions` (`batch_id`);--> statement-breakpoint
CREATE TABLE `document_tags` (
	`document_id` text NOT NULL,
	`tag` text NOT NULL,
	PRIMARY KEY(`document_id`, `tag`),
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_tags_tag` ON `document_tags` (`tag`);--> statement-breakpoint
CREATE TABLE `document_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`source_engine` text NOT NULL,
	`doc_id` text NOT NULL,
	`block_key` text NOT NULL,
	`line_index` integer,
	`title` text NOT NULL,
	`completed` integer DEFAULT false NOT NULL,
	`priority` text,
	`scheduled_date` text,
	`scheduled_start_min` integer,
	`duration_min` integer,
	`due_date` text,
	`recurrence_rule` text,
	`space_id` text NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`doc_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_tasks_workspace_scheduled` ON `document_tasks` (`workspace_id`,`scheduled_date`,`scheduled_start_min`);--> statement-breakpoint
CREATE INDEX `idx_document_tasks_workspace_due` ON `document_tasks` (`workspace_id`,`due_date`);--> statement-breakpoint
CREATE INDEX `idx_document_tasks_workspace_completed` ON `document_tasks` (`workspace_id`,`completed`);--> statement-breakpoint
CREATE INDEX `idx_document_tasks_doc_block` ON `document_tasks` (`doc_id`,`block_key`);--> statement-breakpoint
CREATE INDEX `idx_document_tasks_workspace_space` ON `document_tasks` (`workspace_id`,`space_id`);--> statement-breakpoint
CREATE TABLE `document_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`content_markdown` text DEFAULT '' NOT NULL,
	`is_default_daily` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_templates_workspace` ON `document_templates` (`workspace_id`,`kind`);--> statement-breakpoint
CREATE TABLE `document_triage` (
	`document_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`snoozed_until` text,
	`marked_unread` integer DEFAULT false NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_triage_workspace_archived` ON `document_triage` (`workspace_id`,`archived`);--> statement-breakpoint
CREATE INDEX `idx_document_triage_workspace_snoozed` ON `document_triage` (`workspace_id`,`snoozed_until`);--> statement-breakpoint
CREATE TABLE `document_yjs_states` (
	`document_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`state_base64` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_yjs_states_workspace` ON `document_yjs_states` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`slug` text NOT NULL,
	`daily_date` text,
	`visibility` text DEFAULT 'user' NOT NULL,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`content_markdown` text DEFAULT '' NOT NULL,
	`content_text` text DEFAULT '' NOT NULL,
	`excerpt` text DEFAULT '' NOT NULL,
	`source_url` text,
	`source_meta_json` text,
	`properties_json` text,
	`version` integer DEFAULT 1 NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`unread_agent_update` integer DEFAULT false NOT NULL,
	`last_edited_by_type` text DEFAULT 'human' NOT NULL,
	`trashed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_space` ON `documents` (`workspace_id`,`space_id`,`trashed_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_visibility` ON `documents` (`workspace_id`,`visibility`,`trashed_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_trust_tier` ON `documents` (`workspace_id`,`trust_tier`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_kind` ON `documents` (`workspace_id`,`kind`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_slug` ON `documents` (`workspace_id`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_source_url` ON `documents` (`workspace_id`,`source_url`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_documents_workspace_daily_date` ON `documents` (`workspace_id`,`daily_date`) WHERE daily_date IS NOT NULL AND trashed_at IS NULL;--> statement-breakpoint
CREATE TABLE `highlight_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`highlight_id` text NOT NULL,
	`document_id` text NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text,
	`author_name` text NOT NULL,
	`body_markdown` text NOT NULL,
	`sent_to_agent_at` text,
	`wake_event_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`highlight_id`) REFERENCES `document_highlights`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`wake_event_id`) REFERENCES `thread_wake_events`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_highlight_comments_highlight` ON `highlight_comments` (`workspace_id`,`highlight_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_highlight_comments_doc` ON `highlight_comments` (`workspace_id`,`document_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `ingest_webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_prefix` text NOT NULL,
	`target_space_id` text NOT NULL,
	`default_kind` text DEFAULT 'clip' NOT NULL,
	`tags_json` text DEFAULT '[]' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_used_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ingest_webhooks_token_hash_unique` ON `ingest_webhooks` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_ingest_webhooks_workspace` ON `ingest_webhooks` (`workspace_id`,`enabled`);--> statement-breakpoint
CREATE TABLE `mutation_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`principal_kind` text NOT NULL,
	`token_id` text,
	`token_name` text,
	`transport` text NOT NULL,
	`execution_mode` text DEFAULT 'autonomous' NOT NULL,
	`summary` text,
	`status` text DEFAULT 'active' NOT NULL,
	`reversed_by_audit_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_mutation_batches_workspace_created` ON `mutation_batches` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `outline_nodes` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`parent_node_id` text,
	`order_key` text NOT NULL,
	`content_markdown` text DEFAULT '' NOT NULL,
	`content_text` text DEFAULT '' NOT NULL,
	`note_markdown` text DEFAULT '' NOT NULL,
	`note_text` text DEFAULT '' NOT NULL,
	`checked` integer,
	`collapsed` integer DEFAULT false NOT NULL,
	`author_type` text DEFAULT 'human' NOT NULL,
	`author_id` text,
	`source_binding_id` text,
	`mirror_of_node_id` text,
	`rolled_over_to_doc_id` text,
	`task_priority` text,
	`task_scheduled_date` text,
	`task_scheduled_slot` text,
	`task_scheduled_start_min` integer,
	`task_due_date` text,
	`task_duration_min` integer,
	`task_recurrence_rule` text,
	`task_completed_at` text,
	`task_spawned_next_node_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_outline_nodes_doc_order` ON `outline_nodes` (`document_id`,`deleted_at`,`order_key`);--> statement-breakpoint
CREATE INDEX `idx_outline_nodes_parent` ON `outline_nodes` (`document_id`,`parent_node_id`);--> statement-breakpoint
CREATE INDEX `idx_outline_nodes_mirror` ON `outline_nodes` (`mirror_of_node_id`);--> statement-breakpoint
CREATE INDEX `idx_outline_nodes_rollover` ON `outline_nodes` (`rolled_over_to_doc_id`);--> statement-breakpoint
CREATE INDEX `idx_outline_nodes_task_sched` ON `outline_nodes` (`deleted_at`,`checked`,`task_scheduled_date`);--> statement-breakpoint
CREATE TABLE `project_scope_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`match_type` text NOT NULL,
	`pattern` text NOT NULL,
	`writable_space_ids_json` text NOT NULL,
	`readonly_space_ids_json` text NOT NULL,
	`default_inbox_space_id` text,
	`default_research_space_id` text,
	`extra_instructions` text,
	`priority` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_project_scope_rules_workspace` ON `project_scope_rules` (`workspace_id`,`priority`);--> statement-breakpoint
CREATE TABLE `public_sites` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`subtitle` text DEFAULT '' NOT NULL,
	`source_type` text NOT NULL,
	`source_id` text NOT NULL,
	`exposed_fields_json` text DEFAULT '[]' NOT NULL,
	`enable_rss` integer DEFAULT true NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_public_sites_slug` ON `public_sites` (`slug`);--> statement-breakpoint
CREATE INDEX `idx_public_sites_workspace_updated` ON `public_sites` (`workspace_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `rss_feeds` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`target_space_id` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`etag` text,
	`last_modified` text,
	`last_fetched_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_rss_feeds_workspace_enabled` ON `rss_feeds` (`workspace_id`,`enabled`);--> statement-breakpoint
CREATE TABLE `saved_views` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`color` text,
	`filter_json` text NOT NULL,
	`display_mode` text DEFAULT 'grid' NOT NULL,
	`group_by_field` text,
	`visible_columns_json` text,
	`column_widths_json` text,
	`sort_rules_json` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_saved_views_workspace` ON `saved_views` (`workspace_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `share_links` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`document_id` text NOT NULL,
	`token` text NOT NULL,
	`expires_at` text,
	`revoked_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `share_links_token_unique` ON `share_links` (`token`);--> statement-breakpoint
CREATE INDEX `idx_share_links_doc` ON `share_links` (`workspace_id`,`document_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_share_links_token` ON `share_links` (`token`);--> statement-breakpoint
CREATE TABLE `space_property_schemas` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text,
	`template_id` text,
	`fields_json` text DEFAULT '[]' NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`template_id`) REFERENCES `document_templates`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_space_property_schemas_space` ON `space_property_schemas` (`workspace_id`,`space_id`) WHERE space_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_space_property_schemas_template` ON `space_property_schemas` (`workspace_id`,`template_id`) WHERE template_id IS NOT NULL;--> statement-breakpoint
CREATE TABLE `spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`parent_id` text,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`color` text,
	`default_kind` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_spaces_workspace_slug` ON `spaces` (`workspace_id`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_spaces_workspace_parent` ON `spaces` (`workspace_id`,`parent_id`);--> statement-breakpoint
CREATE TABLE `thread_wake_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`binding_id` text,
	`document_id` text NOT NULL,
	`target_ade_kind` text,
	`target_external_thread_id` text,
	`target_workspace_path` text,
	`sender_kind` text NOT NULL,
	`sender_name` text NOT NULL,
	`reason` text NOT NULL,
	`summary` text NOT NULL,
	`formatted_prompt_text` text NOT NULL,
	`source_payload_json` text NOT NULL,
	`delivery_status` text DEFAULT 'pending' NOT NULL,
	`dedupe_key` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` text NOT NULL,
	`delivered_at` text,
	`acked_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_ws_status` ON `thread_wake_events` (`workspace_id`,`delivery_status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_binding` ON `thread_wake_events` (`workspace_id`,`binding_id`,`delivery_status`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_target` ON `thread_wake_events` (`workspace_id`,`target_external_thread_id`,`delivery_status`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_doc` ON `thread_wake_events` (`workspace_id`,`document_id`,`delivery_status`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_dedupe` ON `thread_wake_events` (`workspace_id`,`dedupe_key`,`created_at`);--> statement-breakpoint
CREATE TABLE `user_preferences` (
	`workspace_id` text NOT NULL,
	`principal_key` text NOT NULL,
	`prefs_json` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `principal_key`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspaces_slug_unique` ON `workspaces` (`slug`);--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_unique` ON `sessions` (`token`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
