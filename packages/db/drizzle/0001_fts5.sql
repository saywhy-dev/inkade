CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  entity_key UNINDEXED,
  workspace_id UNINDEXED,
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  scope_root_id UNINDEXED,
  space_id UNINDEXED,
  entity_subtype UNINDEXED,
  title,
  body,
  tokens,
  tokenize='unicode61'
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS search_fts_rowid_map (
  entity_key TEXT PRIMARY KEY NOT NULL,
  fts_rowid INTEGER NOT NULL,
  workspace_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  scope_root_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_search_fts_rowid_entity
  ON search_fts_rowid_map (entity_type, entity_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_search_fts_rowid_scope_root
  ON search_fts_rowid_map (scope_root_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_search_fts_rowid_map_workspace
  ON search_fts_rowid_map (workspace_id);
