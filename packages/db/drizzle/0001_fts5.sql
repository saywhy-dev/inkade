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
