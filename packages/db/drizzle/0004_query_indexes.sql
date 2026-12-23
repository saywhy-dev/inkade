CREATE INDEX IF NOT EXISTS idx_entity_tags_ws_lower ON entity_tags(workspace_id, LOWER(tag_key)) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_workspace_tags_ws_lower ON workspace_tags(workspace_id, LOWER(tag_key));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_epi_ws_lower_text ON entity_property_index(workspace_id, LOWER(value_text));
