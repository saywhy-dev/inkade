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
	`issuer_ref` text,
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
CREATE TABLE `idempotency_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`principal_id` text NOT NULL,
	`scope` text NOT NULL,
	`key` text NOT NULL,
	`request_hash` text,
	`resource_id` text,
	`response_json` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`pending_expires_at` text,
	`claim_token` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idempotency_keys_scope_unique` ON `idempotency_keys` (`workspace_id`,`principal_id`,`scope`,`key`);--> statement-breakpoint
CREATE INDEX `idx_idempotency_keys_expires_at` ON `idempotency_keys` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_idempotency_keys_pending_expires_at` ON `idempotency_keys` (`pending_expires_at`);--> statement-breakpoint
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
CREATE TABLE `user_preferences` (
	`workspace_id` text NOT NULL,
	`principal_key` text NOT NULL,
	`prefs_json` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `principal_key`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workspace_invitations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text DEFAULT 'editor' NOT NULL,
	`token_hash` text NOT NULL,
	`token_prefix` text NOT NULL,
	`invited_by_user_id` text NOT NULL,
	`expires_at` text NOT NULL,
	`accepted_at` text,
	`accepted_by_user_id` text,
	`revoked_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_invitations_token_hash_unique` ON `workspace_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_workspace_invitations_ws` ON `workspace_invitations` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `workspace_members` (
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'editor' NOT NULL,
	`joined_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `user_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_workspace_members_user` ON `workspace_members` (`user_id`,`workspace_id`);--> statement-breakpoint
CREATE TABLE `workspace_tags` (
	`workspace_id` text NOT NULL,
	`tag_key` text NOT NULL,
	`display_name` text NOT NULL,
	`color` text,
	`icon` text,
	`description` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `tag_key`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_workspace_tags_ws` ON `workspace_tags` (`workspace_id`);--> statement-breakpoint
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
CREATE TABLE `blob_derivatives` (
	`id` text PRIMARY KEY NOT NULL,
	`blob_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`payload_json` text,
	`byte_size` integer DEFAULT 0 NOT NULL,
	`error_code` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`blob_id`) REFERENCES `blobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_blob_derivatives_kind" CHECK(kind IN ('extracted_text', 'metadata', 'pdf_pages', 'transcript')),
	CONSTRAINT "chk_blob_derivatives_error_code" CHECK(error_code IS NULL OR error_code IN ('EXTRACTION_TIMEOUT', 'EXTRACTION_LIMIT_EXCEEDED', 'EXTRACTION_UNSUPPORTED', 'EXTRACTION_FAILED'))
);
--> statement-breakpoint
CREATE INDEX `idx_blob_derivatives_blob` ON `blob_derivatives` (`blob_id`,`kind`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_blob_derivatives_blob_kind` ON `blob_derivatives` (`blob_id`,`kind`);--> statement-breakpoint
CREATE TABLE `blobs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`lifecycle` text DEFAULT 'live' NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`storage_key` text NOT NULL,
	`filename` text NOT NULL,
	`uploaded_by_actor_key` text,
	`draft_lease_expires_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_blobs_lifecycle" CHECK(lifecycle IN ('draft', 'live', 'tombstone', 'quarantine', 'unlink'))
);
--> statement-breakpoint
CREATE INDEX `idx_blobs_workspace_sha` ON `blobs` (`workspace_id`,`sha256`);--> statement-breakpoint
CREATE INDEX `idx_blobs_ws_active_lease` ON `blobs` (`workspace_id`,`draft_lease_expires_at`) WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX `idx_blobs_ws_storage_key` ON `blobs` (`workspace_id`,`storage_key`) WHERE deleted_at IS NULL;--> statement-breakpoint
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
CREATE TABLE `document_seed_identities` (
	`document_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`seed_key` text NOT NULL,
	`seed_version` integer DEFAULT 1 NOT NULL,
	`original_content_sha256` text NOT NULL,
	`original_outline_sha256` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_document_seed_identities_workspace_seed_key` ON `document_seed_identities` (`workspace_id`,`seed_key`);--> statement-breakpoint
CREATE INDEX `idx_document_seed_identities_workspace` ON `document_seed_identities` (`workspace_id`);--> statement-breakpoint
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
	`note_markdown` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_triage_workspace_archived` ON `document_triage` (`workspace_id`,`archived`);--> statement-breakpoint
CREATE INDEX `idx_document_triage_workspace_snoozed` ON `document_triage` (`workspace_id`,`snoozed_until`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`icon` text,
	`doc_status` text,
	`slug` text NOT NULL,
	`daily_date` text,
	`visibility` text DEFAULT 'user' NOT NULL,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`owner_attested_at` text,
	`owner_attested_by` text,
	`owner_attested_hash` text,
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
	FOREIGN KEY (`id`) REFERENCES `objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_documents_visibility" CHECK(visibility IN ('user', 'system_hidden')),
	CONSTRAINT "chk_documents_trust_tier" CHECK(trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input'))
);
--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_space` ON `documents` (`workspace_id`,`space_id`,`trashed_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_visibility` ON `documents` (`workspace_id`,`visibility`,`trashed_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_trust_tier` ON `documents` (`workspace_id`,`trust_tier`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_kind` ON `documents` (`workspace_id`,`kind`,`updated_at`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_slug` ON `documents` (`workspace_id`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_documents_workspace_source_url` ON `documents` (`workspace_id`,`source_url`);--> statement-breakpoint
CREATE INDEX `idx_documents_ws_trashed_pinned_updated` ON `documents` (`workspace_id`,`trashed_at`,"pinned" DESC,"updated_at" DESC,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_documents_workspace_daily_date` ON `documents` (`workspace_id`,`daily_date`) WHERE daily_date IS NOT NULL AND trashed_at IS NULL;--> statement-breakpoint
CREATE INDEX `idx_documents_ws_status` ON `documents` (`workspace_id`,`doc_status`);--> statement-breakpoint
CREATE TABLE `object_blobs` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text,
	`object_type` text NOT NULL,
	`object_id` text NOT NULL,
	`blob_id` text NOT NULL,
	`role` text DEFAULT 'attachment' NOT NULL,
	`source` text DEFAULT 'explicit' NOT NULL,
	`source_ref_id` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blob_id`) REFERENCES `blobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`object_type`,`object_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_object_blobs_role" CHECK(role IN ('primary', 'inline', 'cover', 'source', 'attachment', 'source_pdf', 'companion')),
	CONSTRAINT "chk_object_blobs_source" CHECK(source IN ('explicit', 'inline_ref'))
);
--> statement-breakpoint
CREATE INDEX `idx_object_blobs_blob_active` ON `object_blobs` (`blob_id`,`object_type`,`object_id`) WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_object_blobs_active_unique` ON `object_blobs` (`workspace_id`,`object_type`,`object_id`,`blob_id`,`role`,`source`,`source_ref_id`) WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_object_blobs_single_cover` ON `object_blobs` (`workspace_id`,`object_type`,`object_id`) WHERE role = 'cover' AND deleted_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_object_blobs_single_primary` ON `object_blobs` (`workspace_id`,`object_type`,`object_id`) WHERE role = 'primary' AND deleted_at IS NULL;--> statement-breakpoint
CREATE TABLE `object_types` (
	`workspace_id` text NOT NULL,
	`type_id` text NOT NULL,
	`name` text NOT NULL,
	`plural_name` text NOT NULL,
	`icon` text DEFAULT 'file' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`capabilities_json` text DEFAULT '[]' NOT NULL,
	`default_layout` text DEFAULT 'table' NOT NULL,
	`built_in` integer DEFAULT false NOT NULL,
	`allow_agent_write` integer DEFAULT false NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	PRIMARY KEY(`workspace_id`, `type_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_object_types_default_layout" CHECK(default_layout IN ('table', 'cards', 'board'))
);
--> statement-breakpoint
CREATE TABLE `objects` (
	`id` text PRIMARY KEY NOT NULL,
	`type_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text,
	`parent_id` text,
	`title` text DEFAULT '' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`icon` text,
	`cover_blob_id` text,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`visibility` text DEFAULT 'user' NOT NULL,
	`data_json` text DEFAULT '{}' NOT NULL,
	`owner_attested_at` text,
	`owner_attested_by` text,
	`owner_attested_hash` text,
	`version` integer DEFAULT 1 NOT NULL,
	`sync_seq` integer DEFAULT 0 NOT NULL,
	`trashed_at` text,
	`deleted_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cover_blob_id`) REFERENCES `blobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`workspace_id`,`type_id`) REFERENCES `object_types`(`workspace_id`,`type_id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_objects_trust_tier" CHECK(trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input')),
	CONSTRAINT "chk_objects_visibility" CHECK(visibility IN ('user', 'system_hidden'))
);
--> statement-breakpoint
CREATE INDEX `idx_objects_ws_type_trashed_updated` ON `objects` (`workspace_id`,`type_id`,`trashed_at`,"updated_at" DESC,`id`);--> statement-breakpoint
CREATE INDEX `idx_objects_ws_space_type_trashed` ON `objects` (`workspace_id`,`space_id`,`type_id`,`trashed_at`);--> statement-breakpoint
CREATE INDEX `idx_objects_ws_trashed_updated` ON `objects` (`workspace_id`,`trashed_at`,"updated_at" DESC,`id`);--> statement-breakpoint
CREATE INDEX `idx_objects_ws_cover_blob` ON `objects` (`workspace_id`,`cover_blob_id`) WHERE cover_blob_id IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_objects_type_id` ON `objects` (`type_id`,`id`);--> statement-breakpoint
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
	`embedded_entity_type` text,
	`embedded_entity_id` text,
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
CREATE INDEX `idx_outline_nodes_embedded` ON `outline_nodes` (`document_id`,`embedded_entity_type`,`embedded_entity_id`);--> statement-breakpoint
CREATE TABLE `pending_blob_unlinks` (
	`storage_key` text PRIMARY KEY NOT NULL,
	`quarantine_path` text NOT NULL,
	`workspace_id` text NOT NULL,
	`failed_at` text NOT NULL,
	`attempts` integer DEFAULT 1 NOT NULL,
	`last_error_code` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_pending_blob_unlinks_ws` ON `pending_blob_unlinks` (`workspace_id`,`failed_at`);--> statement-breakpoint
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
CREATE TABLE `spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`parent_id` text,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`color` text,
	`default_kind` text,
	`guidance_doc_id` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`guidance_doc_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_spaces_workspace_slug` ON `spaces` (`workspace_id`,`slug`);--> statement-breakpoint
CREATE INDEX `idx_spaces_workspace_parent` ON `spaces` (`workspace_id`,`parent_id`);--> statement-breakpoint
CREATE TABLE `entity_chunks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`scope_root_type` text NOT NULL,
	`scope_root_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`heading_path` text,
	`token_count` integer NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`content_text` text NOT NULL,
	`content_hash` text NOT NULL,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`trashed_at` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`entity_type`,`entity_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_entity_chunks_trust_tier" CHECK(trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input'))
);
--> statement-breakpoint
CREATE INDEX `idx_entity_chunks_ws_entity` ON `entity_chunks` (`workspace_id`,`entity_type`,`entity_id`,`trashed_at`);--> statement-breakpoint
CREATE INDEX `idx_entity_chunks_ws_scope` ON `entity_chunks` (`workspace_id`,`space_id`,`trust_tier`,`trashed_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_entity_chunks_entity_idx` ON `entity_chunks` (`entity_type`,`entity_id`,`chunk_index`);--> statement-breakpoint
CREATE TABLE `entity_links` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`src_type` text NOT NULL,
	`src_id` text NOT NULL,
	`src_space_id` text NOT NULL,
	`dst_type` text NOT NULL,
	`dst_id` text,
	`dst_space_id` text,
	`dst_unresolved_key` text,
	`relation_kind` text DEFAULT 'relates_to' NOT NULL,
	`anchor_json` text,
	`reanchor_status` text DEFAULT 'anchored' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`src_space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`src_type`,`src_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_entity_links_reanchor_status" CHECK(reanchor_status IN ('anchored', 'reanchored', 'orphaned'))
);
--> statement-breakpoint
CREATE INDEX `idx_entity_links_src` ON `entity_links` (`workspace_id`,`src_type`,`src_id`,`relation_kind`);--> statement-breakpoint
CREATE INDEX `idx_entity_links_dst` ON `entity_links` (`workspace_id`,`dst_type`,`dst_id`,`relation_kind`);--> statement-breakpoint
CREATE INDEX `idx_entity_links_unresolved` ON `entity_links` (`workspace_id`,`src_space_id`,`dst_unresolved_key`);--> statement-breakpoint
CREATE TABLE `entity_property_index` (
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`field_key` text NOT NULL,
	`value_index` integer DEFAULT 0 NOT NULL,
	`value_text` text,
	`value_num` real,
	`value_num_int` integer,
	`value_date` text,
	`value_bool` integer,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `entity_type`, `entity_id`, `field_key`, `value_index`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`entity_type`,`entity_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_epi_value_date" CHECK(value_date IS NULL OR value_date GLOB '????-??-??*'),
	CONSTRAINT "chk_epi_value_bool" CHECK(value_bool IS NULL OR value_bool IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `idx_epi_text` ON `entity_property_index` (`workspace_id`,`entity_type`,`field_key`,`value_text`);--> statement-breakpoint
CREATE INDEX `idx_epi_num` ON `entity_property_index` (`workspace_id`,`entity_type`,`field_key`,`value_num_int`);--> statement-breakpoint
CREATE INDEX `idx_epi_date` ON `entity_property_index` (`workspace_id`,`entity_type`,`field_key`,`value_date`);--> statement-breakpoint
CREATE TABLE `entity_property_schemas` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text,
	`entity_type` text NOT NULL,
	`scope_type` text DEFAULT 'workspace' NOT NULL,
	`scope_id` text,
	`fields_json` text DEFAULT '[]' NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_eps_scope_pair" CHECK((scope_type = 'workspace' AND scope_id IS NULL) OR (scope_type IN ('space', 'project', 'template') AND scope_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_eps_ws` ON `entity_property_schemas` (`workspace_id`,`entity_type`) WHERE scope_id IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_eps_scope` ON `entity_property_schemas` (`workspace_id`,`entity_type`,`scope_type`,`scope_id`) WHERE scope_id IS NOT NULL;--> statement-breakpoint
CREATE TABLE `entity_tags` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`tag_key` text NOT NULL,
	`created_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`entity_type`,`entity_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_entity_tags_active` ON `entity_tags` (`workspace_id`,`entity_type`,`entity_id`,`tag_key`) WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX `idx_entity_tags_lookup` ON `entity_tags` (`workspace_id`,`tag_key`,`entity_type`,`entity_id`) WHERE deleted_at IS NULL;--> statement-breakpoint
CREATE INDEX `idx_entity_tags_space` ON `entity_tags` (`workspace_id`,`space_id`,`tag_key`);--> statement-breakpoint
CREATE TABLE `search_index` (
	`entity_key` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_subtype` text,
	`entity_id` text NOT NULL,
	`scope_root_id` text NOT NULL,
	`project_id` text,
	`space_id` text NOT NULL,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`trashed_at` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`entity_type`,`entity_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_search_index_trust_tier" CHECK(trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input'))
);
--> statement-breakpoint
CREATE INDEX `idx_si_scope_recent` ON `search_index` (`workspace_id`,`entity_type`,`project_id`,`trashed_at`,"updated_at" DESC,`entity_key`);--> statement-breakpoint
CREATE INDEX `idx_si_ws_space_trashed` ON `search_index` (`workspace_id`,`space_id`,`trashed_at`);--> statement-breakpoint
CREATE TABLE `ade_thread_bindings` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`anchor_json` text,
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
	`created_by_token_id` text,
	`running_since` text,
	`parent_binding_id` text,
	`progress_steps_json` text,
	`activities_json` text DEFAULT '[]' NOT NULL,
	`pending_approval_json` text,
	`steering_queue_json` text,
	`last_ack_at` text,
	`cancel_requested_at` text,
	`lease_expires_at` text,
	`released_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_type`,`target_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_ade_bindings_target` ON `ade_thread_bindings` (`workspace_id`,`target_type`,`target_id`);--> statement-breakpoint
CREATE INDEX `idx_ade_bindings_status` ON `ade_thread_bindings` (`workspace_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_ade_bindings_lease` ON `ade_thread_bindings` (`workspace_id`,`lease_expires_at`,`released_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_ade_bindings_external` ON `ade_thread_bindings` (`workspace_id`,`ade_kind`,`external_thread_id`) WHERE released_at IS NULL;--> statement-breakpoint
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
	`target_entity_type` text,
	`target_entity_id` text,
	`creator_principal_id` text,
	`prompt_template` text NOT NULL,
	`sources_json` text DEFAULT '{}' NOT NULL,
	`target_json` text DEFAULT '{}' NOT NULL,
	`created_by_token_id` text,
	`creator_scope_json` text,
	`enabled` integer DEFAULT true NOT NULL,
	`last_run_at` text,
	`last_status` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`token_rule_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE set null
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
CREATE TABLE `entity_comments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`parent_id` text,
	`anchor_kind` text DEFAULT 'entity' NOT NULL,
	`color` text DEFAULT 'amber' NOT NULL,
	`anchor_json` text,
	`body_markdown` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`author_type` text DEFAULT 'human' NOT NULL,
	`author_id` text,
	`author_name` text NOT NULL,
	`binding_id` text,
	`wake_event_id` text,
	`sent_to_agent_at` text,
	`resolved_at` text,
	`resolved_by_type` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`wake_event_id`) REFERENCES `thread_wake_events`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_type`,`target_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `entity_comments`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_entity_comments_anchor_kind" CHECK(anchor_kind IN ('entity', 'text_quote', 'pdf_region')),
	CONSTRAINT "chk_entity_comments_status" CHECK(status IN ('open', 'resolved')),
	CONSTRAINT "chk_entity_comments_trust_tier" CHECK(trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input'))
);
--> statement-breakpoint
CREATE INDEX `idx_entity_comments_target` ON `entity_comments` (`workspace_id`,`target_type`,`target_id`,`parent_id`,`anchor_kind`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_entity_comments_anchor` ON `entity_comments` (`workspace_id`,`anchor_kind`,`status`,"updated_at" DESC);--> statement-breakpoint
CREATE INDEX `idx_entity_comments_color` ON `entity_comments` (`workspace_id`,`color`,"updated_at" DESC);--> statement-breakpoint
CREATE INDEX `idx_entity_comments_trust` ON `entity_comments` (`workspace_id`,`trust_tier`);--> statement-breakpoint
CREATE TABLE `thread_wake_events` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`binding_id` text,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`target_title` text NOT NULL,
	`target_trashed_at` text,
	`comment_id` text,
	`root_wake_id` text,
	`hop` integer DEFAULT 0 NOT NULL,
	`sender_principal_id` text,
	`target_ade_kind` text,
	`target_external_thread_id` text,
	`target_workspace_path` text,
	`target_token_id` text,
	`sender_kind` text DEFAULT 'owner' NOT NULL,
	`sender_name` text NOT NULL,
	`reason` text DEFAULT 'comment_sent' NOT NULL,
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
	FOREIGN KEY (`target_token_id`) REFERENCES `api_tokens`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_type`,`target_id`) REFERENCES `objects`(`type_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_ws_status` ON `thread_wake_events` (`workspace_id`,`delivery_status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_binding` ON `thread_wake_events` (`workspace_id`,`binding_id`,`delivery_status`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_ws_token_status` ON `thread_wake_events` (`workspace_id`,`target_token_id`,`delivery_status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_target` ON `thread_wake_events` (`workspace_id`,`target_external_thread_id`,`delivery_status`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_entity` ON `thread_wake_events` (`workspace_id`,`target_type`,`target_id`,`delivery_status`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_dedupe` ON `thread_wake_events` (`workspace_id`,`dedupe_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_thread_wake_events_root_hop` ON `thread_wake_events` (`workspace_id`,`root_wake_id`,`created_at`);--> statement-breakpoint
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
	FOREIGN KEY (`chunk_id`) REFERENCES `entity_chunks`(`id`) ON UPDATE no action ON DELETE cascade,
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
	FOREIGN KEY (`attachment_id`) REFERENCES `blobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`companion_document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_document_assets_workspace_doc` ON `document_assets` (`workspace_id`,`companion_document_id`);--> statement-breakpoint
CREATE INDEX `idx_document_assets_workspace_att` ON `document_assets` (`workspace_id`,`attachment_id`);--> statement-breakpoint
CREATE TABLE `saved_views` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`target_entity_type` text DEFAULT 'document' NOT NULL,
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
CREATE INDEX `idx_saved_views_ws_target` ON `saved_views` (`workspace_id`,`target_entity_type`,`sort_order`);--> statement-breakpoint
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
	`entity_type` text,
	`entity_id` text,
	`entity_version_before` integer,
	`entity_version_after` integer,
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
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_audit_logs_undo_payload_size" CHECK(undo_payload_json IS NULL OR length(undo_payload_json) <= 65536)
);
--> statement-breakpoint
CREATE INDEX `idx_audit_logs_workspace_created` ON `audit_logs` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_token` ON `audit_logs` (`workspace_id`,`token_id`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_document` ON `audit_logs` (`workspace_id`,`document_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_entity` ON `audit_logs` (`workspace_id`,`entity_type`,`entity_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_audit_logs_workspace_batch` ON `audit_logs` (`workspace_id`,`batch_id`,`created_at`);--> statement-breakpoint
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
CREATE TABLE `sync_applied_mutations` (
	`workspace_id` text NOT NULL,
	`client_id` text NOT NULL,
	`mutation_id` text NOT NULL,
	`client_seq` integer NOT NULL,
	`status` text NOT NULL,
	`result_json` text NOT NULL,
	`applied_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `client_id`, `mutation_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_sync_applied_mutations_at` ON `sync_applied_mutations` (`workspace_id`,`applied_at`);--> statement-breakpoint
CREATE TABLE `sync_changelog` (
	`workspace_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`sync_seq` integer NOT NULL,
	`scope_root_type` text NOT NULL,
	`scope_root_id` text NOT NULL,
	`space_id` text,
	`entity_subtype` text,
	`visibility` text,
	`prev_space_id` text,
	`prev_space_ids_json` text,
	`prev_subtypes_json` text,
	`prev_tags_json` text,
	`prev_trust_tiers_json` text,
	`op` text NOT NULL,
	`occurred_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `entity_type`, `entity_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_sync_changelog_ws_seq` ON `sync_changelog` (`workspace_id`,`sync_seq`);--> statement-breakpoint
CREATE INDEX `idx_sync_changelog_occurred` ON `sync_changelog` (`workspace_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `idx_sync_changelog_scope_root` ON `sync_changelog` (`workspace_id`,`scope_root_type`,`scope_root_id`);--> statement-breakpoint
CREATE TABLE `sync_client_id_aliases` (
	`workspace_id` text NOT NULL,
	`principal_key` text NOT NULL,
	`device_client_id` text NOT NULL,
	`scope_hash` text NOT NULL,
	`entity_type` text NOT NULL,
	`client_entity_id` text NOT NULL,
	`canonical_entity_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `principal_key`, `device_client_id`, `scope_hash`, `entity_type`, `client_entity_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `sync_entity_checksums` (
	`workspace_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`scope_root_type` text NOT NULL,
	`scope_root_id` text NOT NULL,
	`space_id` text,
	`entity_subtype` text,
	`visibility` text,
	`trust_tier` text,
	`bucket` integer NOT NULL,
	`entity_seq` integer NOT NULL,
	`hash_hi` integer NOT NULL,
	`hash_lo` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `entity_type`, `entity_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_sync_checksums_scope_bucket` ON `sync_entity_checksums` (`workspace_id`,`entity_type`,`bucket`,`space_id`,`entity_subtype`,`visibility`);--> statement-breakpoint
CREATE INDEX `idx_sync_checksums_scope_root` ON `sync_entity_checksums` (`workspace_id`,`scope_root_type`,`scope_root_id`);--> statement-breakpoint
CREATE TABLE `sync_workspace_state` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`sync_epoch` text NOT NULL,
	`current_seq` integer DEFAULT 0 NOT NULL,
	`min_retained_seq` integer DEFAULT 0 NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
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
CREATE TABLE `focus_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`mode` text DEFAULT 'pomodoro' NOT NULL,
	`planned_minutes` integer,
	`actual_seconds` integer DEFAULT 0 NOT NULL,
	`started_at` text NOT NULL,
	`ended_at` text,
	`completed` integer DEFAULT false NOT NULL,
	`note` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_focus_sessions_ws_task` ON `focus_sessions` (`workspace_id`,`task_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `idx_focus_sessions_ws_user` ON `focus_sessions` (`workspace_id`,`user_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `project_milestones` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`target_date` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`completed_at` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_project_milestones_ws_proj` ON `project_milestones` (`workspace_id`,`project_id`,`sort_order`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`slug` text NOT NULL,
	`key_prefix` text NOT NULL,
	`name` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`icon` text,
	`color` text DEFAULT 'indigo' NOT NULL,
	`status` text DEFAULT 'planned' NOT NULL,
	`lead_id` text,
	`description_doc_id` text,
	`guidance_doc_id` text,
	`start_date` text,
	`target_date` text,
	`properties_json` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`archived_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`description_doc_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`guidance_doc_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_projects_ws_slug` ON `projects` (`workspace_id`,`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_projects_ws_prefix` ON `projects` (`workspace_id`,`key_prefix`);--> statement-breakpoint
CREATE INDEX `idx_projects_ws_space` ON `projects` (`workspace_id`,`space_id`,`archived_at`,`sort_order`);--> statement-breakpoint
CREATE TABLE `task_assignments` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`binding_id` text,
	`assigned_at` text NOT NULL,
	`released_at` text,
	`release_reason` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_task_assignments_task` ON `task_assignments` (`workspace_id`,`task_id`,`assigned_at`);--> statement-breakpoint
CREATE INDEX `idx_task_assignments_binding` ON `task_assignments` (`workspace_id`,`binding_id`,`released_at`);--> statement-breakpoint
CREATE TABLE `task_reminders` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`fire_at` text NOT NULL,
	`fired_at` text,
	`channel` text DEFAULT 'in_app' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_task_reminders_ws_fire` ON `task_reminders` (`workspace_id`,`fired_at`,`fire_at`);--> statement-breakpoint
CREATE INDEX `idx_task_reminders_task` ON `task_reminders` (`task_id`);--> statement-breakpoint
CREATE TABLE `task_sequence_counters` (
	`workspace_id` text NOT NULL,
	`scope_key` text NOT NULL,
	`next_seq` integer DEFAULT 1 NOT NULL,
	PRIMARY KEY(`workspace_id`, `scope_key`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`space_id` text NOT NULL,
	`project_id` text,
	`milestone_id` text,
	`parent_task_id` text,
	`tree_depth` integer DEFAULT 0 NOT NULL,
	`sequence_number` integer,
	`task_key` text,
	`order_key` text NOT NULL,
	`title` text NOT NULL,
	`description_markdown` text DEFAULT '' NOT NULL,
	`description_text` text DEFAULT '' NOT NULL,
	`status_id` text NOT NULL,
	`cancel_revert_status_id` text,
	`priority` text DEFAULT 'none' NOT NULL,
	`assignee_id` text,
	`delegated_binding_id` text,
	`reporter_id` text,
	`estimate` real,
	`scheduled_date` text,
	`scheduled_end_date` text,
	`scheduled_slot` text,
	`scheduled_start_min` integer,
	`duration_min` integer,
	`due_date` text,
	`due_time_min` integer,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`recurrence_rule` text,
	`recurrence_mode` text DEFAULT 'schedule' NOT NULL,
	`spawned_next_task_id` text,
	`source_kind` text DEFAULT 'native' NOT NULL,
	`trust_tier` text DEFAULT 'owner_authored' NOT NULL,
	`properties_json` text,
	`version` integer DEFAULT 1 NOT NULL,
	`completed_at` text,
	`canceled_at` text,
	`trashed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `objects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`milestone_id`) REFERENCES `project_milestones`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`status_id`) REFERENCES `workflow_states`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`cancel_revert_status_id`) REFERENCES `workflow_states`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`delegated_binding_id`) REFERENCES `ade_thread_bindings`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`parent_task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_tasks_no_self_parent" CHECK(parent_task_id IS NULL OR parent_task_id <> id),
	CONSTRAINT "chk_tasks_tree_depth" CHECK(tree_depth >= 0 AND tree_depth <= 64),
	CONSTRAINT "chk_tasks_trust_tier" CHECK(trust_tier IN ('owner_authored', 'agent_authored', 'external_clip', 'external_ingest', 'collaborator_input'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tasks_ws_seq` ON `tasks` (`workspace_id`,`sequence_number`) WHERE sequence_number IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tasks_ws_key` ON `tasks` (`workspace_id`,`task_key`) WHERE task_key IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_tasks_ws_space_status` ON `tasks` (`workspace_id`,`space_id`,`trashed_at`,`status_id`,`order_key`);--> statement-breakpoint
CREATE INDEX `idx_tasks_ws_project` ON `tasks` (`workspace_id`,`project_id`,`trashed_at`,`status_id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_ws_sched` ON `tasks` (`workspace_id`,`trashed_at`,`scheduled_date`,`scheduled_start_min`);--> statement-breakpoint
CREATE INDEX `idx_tasks_ws_due` ON `tasks` (`workspace_id`,`trashed_at`,`due_date`);--> statement-breakpoint
CREATE INDEX `idx_tasks_parent` ON `tasks` (`workspace_id`,`parent_task_id`,`order_key`);--> statement-breakpoint
CREATE INDEX `idx_tasks_delegate` ON `tasks` (`workspace_id`,`delegated_binding_id`);--> statement-breakpoint
CREATE INDEX `idx_tasks_trust` ON `tasks` (`workspace_id`,`trust_tier`);--> statement-breakpoint
CREATE TABLE `workflow_states` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`scope_type` text DEFAULT 'workspace' NOT NULL,
	`scope_id` text,
	`name` text NOT NULL,
	`category` text NOT NULL,
	`color` text DEFAULT 'slate' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_workflow_states_is_default" CHECK(is_default IN (0, 1)),
	CONSTRAINT "chk_workflow_states_scope" CHECK((scope_type = 'workspace' AND scope_id IS NULL) OR (scope_type IN ('space', 'project') AND scope_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_ws_default` ON `workflow_states` (`workspace_id`,`scope_type`,coalesce(`scope_id`, '')) WHERE is_default = 1;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_ws_name` ON `workflow_states` (`workspace_id`,`scope_type`,coalesce(`scope_id`, ''),`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_ws_pos` ON `workflow_states` (`workspace_id`,`scope_type`,coalesce(`scope_id`, ''),`position`);--> statement-breakpoint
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
--> statement-breakpoint
CREATE TRIGGER `trg_spaces_guidance_trust_insert`
BEFORE INSERT ON `spaces`
WHEN NEW.`guidance_doc_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'GUIDANCE_UNATTESTED')
  WHERE NOT EXISTS (
    SELECT 1 FROM `documents` d
    WHERE d.`id` = NEW.`guidance_doc_id`
      AND d.`workspace_id` = NEW.`workspace_id`
      AND d.`kind` = 'article'
      AND d.`trust_tier` = 'owner_authored'
      AND d.`owner_attested_at` IS NOT NULL
      AND length(trim(coalesce(d.`owner_attested_at`, ''))) > 0
      AND length(trim(coalesce(d.`owner_attested_hash`, ''))) = 64
      AND length(d.`owner_attested_hash`) = 64
      AND d.`owner_attested_hash` NOT GLOB '*[^0-9a-fA-F]*'
      AND d.`trashed_at` IS NULL
  );
END;
--> statement-breakpoint
CREATE TRIGGER `trg_spaces_guidance_trust_update`
BEFORE UPDATE OF `guidance_doc_id`, `workspace_id` ON `spaces`
WHEN NEW.`guidance_doc_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'GUIDANCE_UNATTESTED')
  WHERE NOT EXISTS (
    SELECT 1 FROM `documents` d
    WHERE d.`id` = NEW.`guidance_doc_id`
      AND d.`workspace_id` = NEW.`workspace_id`
      AND d.`kind` = 'article'
      AND d.`trust_tier` = 'owner_authored'
      AND d.`owner_attested_at` IS NOT NULL
      AND length(trim(coalesce(d.`owner_attested_at`, ''))) > 0
      AND length(trim(coalesce(d.`owner_attested_hash`, ''))) = 64
      AND length(d.`owner_attested_hash`) = 64
      AND d.`owner_attested_hash` NOT GLOB '*[^0-9a-fA-F]*'
      AND d.`trashed_at` IS NULL
  );
END;
--> statement-breakpoint
CREATE TRIGGER `trg_projects_guidance_trust_insert`
BEFORE INSERT ON `projects`
WHEN NEW.`guidance_doc_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'GUIDANCE_UNATTESTED')
  WHERE NOT EXISTS (
    SELECT 1 FROM `documents` d
    WHERE d.`id` = NEW.`guidance_doc_id`
      AND d.`workspace_id` = NEW.`workspace_id`
      AND d.`kind` = 'article'
      AND d.`trust_tier` = 'owner_authored'
      AND d.`owner_attested_at` IS NOT NULL
      AND length(trim(coalesce(d.`owner_attested_at`, ''))) > 0
      AND length(trim(coalesce(d.`owner_attested_hash`, ''))) = 64
      AND length(d.`owner_attested_hash`) = 64
      AND d.`owner_attested_hash` NOT GLOB '*[^0-9a-fA-F]*'
      AND d.`trashed_at` IS NULL
  );
END;
--> statement-breakpoint
CREATE TRIGGER `trg_projects_guidance_trust_update`
BEFORE UPDATE OF `guidance_doc_id`, `workspace_id` ON `projects`
WHEN NEW.`guidance_doc_id` IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'GUIDANCE_UNATTESTED')
  WHERE NOT EXISTS (
    SELECT 1 FROM `documents` d
    WHERE d.`id` = NEW.`guidance_doc_id`
      AND d.`workspace_id` = NEW.`workspace_id`
      AND d.`kind` = 'article'
      AND d.`trust_tier` = 'owner_authored'
      AND d.`owner_attested_at` IS NOT NULL
      AND length(trim(coalesce(d.`owner_attested_at`, ''))) > 0
      AND length(trim(coalesce(d.`owner_attested_hash`, ''))) = 64
      AND length(d.`owner_attested_hash`) = 64
      AND d.`owner_attested_hash` NOT GLOB '*[^0-9a-fA-F]*'
      AND d.`trashed_at` IS NULL
  );
END;
--> statement-breakpoint
CREATE TRIGGER `trg_documents_invalidate_guidance_on_trust_drop`
AFTER UPDATE OF `title`, `content_markdown`, `kind`, `trust_tier`, `trashed_at`, `workspace_id` ON `documents`
WHEN (
  NEW.`kind` <> 'article'
  OR NEW.`trust_tier` <> 'owner_authored'
  OR NEW.`trashed_at` IS NOT NULL
  OR NEW.`workspace_id` <> OLD.`workspace_id`
  OR NEW.`title` <> OLD.`title`
  OR NEW.`content_markdown` <> OLD.`content_markdown`
)
BEGIN
  UPDATE `documents`
  SET `owner_attested_at` = NULL,
      `owner_attested_by` = NULL,
      `owner_attested_hash` = NULL
  WHERE `id` = NEW.`id`
    AND (
      `owner_attested_at` IS NOT NULL
      OR `owner_attested_by` IS NOT NULL
      OR `owner_attested_hash` IS NOT NULL
    );
  UPDATE `spaces`
  SET `guidance_doc_id` = NULL
  WHERE `guidance_doc_id` = OLD.`id`;
  UPDATE `projects`
  SET `guidance_doc_id` = NULL
  WHERE `guidance_doc_id` = OLD.`id`;
END;
