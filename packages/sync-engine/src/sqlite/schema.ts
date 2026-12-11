import type { SqliteExecutor } from "../types/index.ts";

export const OUTBOX_ZONE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS local_outbox_mutations (
  mutation_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_seq INTEGER NOT NULL,
  partition_key TEXT NOT NULL,
  group_id TEXT,
  depends_on_json TEXT NOT NULL,
  op_json TEXT NOT NULL,
  status TEXT NOT NULL,
  retry_count INTEGER NOT NULL,
  next_retry_at INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  derived_from_mutation_id TEXT,
  sent_content_snapshot TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  conflict_detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_local_outbox_status_seq
  ON local_outbox_mutations (status, client_seq);
CREATE INDEX IF NOT EXISTS idx_local_outbox_partition_seq
  ON local_outbox_mutations (partition_key, client_seq);

CREATE TABLE IF NOT EXISTS local_dead_letters (
  mutation_id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_seq INTEGER NOT NULL,
  partition_key TEXT NOT NULL,
  group_id TEXT,
  depends_on_json TEXT NOT NULL,
  derived_from_mutation_id TEXT,
  op_json TEXT NOT NULL,
  error_code TEXT NOT NULL,
  error_message TEXT NOT NULL,
  failed_at TEXT NOT NULL,
  retryable INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS local_pending_blobs (
  attachment_id TEXT PRIMARY KEY,
  document_id TEXT,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  bytes_blob BLOB NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  orphaned_at TEXT,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS local_sync_diagnostics (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  level TEXT NOT NULL,
  phase TEXT NOT NULL,
  message TEXT NOT NULL,
  detail_json TEXT
);

CREATE TABLE IF NOT EXISTS local_merge_reviews (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  merged_version INTEGER NOT NULL,
  base_content_markdown TEXT NOT NULL,
  merged_content_markdown TEXT NOT NULL,
  orphaned_comment_ids_json TEXT NOT NULL,
  merged_at TEXT NOT NULL,
  dismissed INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS local_client_aliases (
  entity_type TEXT NOT NULL,
  client_entity_id TEXT NOT NULL,
  canonical_entity_id TEXT NOT NULL,
  PRIMARY KEY (entity_type, client_entity_id)
);

CREATE TABLE IF NOT EXISTS local_outbox_meta (
  key TEXT PRIMARY KEY,
  value_text TEXT NOT NULL
);
`;

export const REPLICA_ZONE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS local_replica_meta (
  key TEXT PRIMARY KEY,
  meta_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS local_replica_entities (
  entity_key TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  space_id TEXT,
  scope_root_type TEXT,
  scope_root_id TEXT,
  sync_seq INTEGER NOT NULL,
  version INTEGER,
  updated_at TEXT NOT NULL,
  data_json TEXT NOT NULL,
  oversize INTEGER NOT NULL DEFAULT 0,
  content_sha256 TEXT,
  byte_size INTEGER
);
CREATE INDEX IF NOT EXISTS idx_local_replica_entities_type_space
  ON local_replica_entities (entity_type, space_id);
CREATE INDEX IF NOT EXISTS idx_local_replica_entities_type_scope_root
  ON local_replica_entities (entity_type, scope_root_id);
CREATE INDEX IF NOT EXISTS idx_local_replica_entities_type_seq
  ON local_replica_entities (entity_type, sync_seq);
-- Tombstone cascade candidate lookups (scope_root_id / space_id without a leading entity_type):
-- composite (entity_type, ...) indexes cannot serve them, and a full scan reintroduces the
-- O(deletes x replica) stall that buildCascadeCandidateFilters removes.
CREATE INDEX IF NOT EXISTS idx_local_replica_entities_scope_root
  ON local_replica_entities (scope_root_id);
CREATE INDEX IF NOT EXISTS idx_local_replica_entities_space
  ON local_replica_entities (space_id);

CREATE TABLE IF NOT EXISTS local_replica_search_chunks (
  chunk_id TEXT PRIMARY KEY,
  generation TEXT NOT NULL,
  seq INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  total_chunks INTEGER NOT NULL,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS local_replica_fts USING fts5(
  doc_id UNINDEXED,
  space_id UNINDEXED,
  updated_at UNINDEXED,
  title,
  tags,
  body,
  tokenize = 'unicode61 remove_diacritics 2'
);
`;

export const DROP_REPLICA_ZONE_SQL = `
DROP TABLE IF EXISTS local_replica_fts;
DROP TABLE IF EXISTS local_replica_search_chunks;
DROP TABLE IF EXISTS local_replica_entities;
DROP TABLE IF EXISTS local_replica_meta;
`;

const initializedExecutors = new WeakMap<SqliteExecutor, Promise<void>>();

/**
 * Initializes both strictly separated SQLite zones (Outbox Zone + Replica Zone + FTS5)
 * idempotently. Safe to call repeatedly across `expo-sqlite` and `bun:sqlite`.
 */
async function ensureDeadLetterGroupColumns(executor: SqliteExecutor): Promise<void> {
  const columns = await executor.all<{ readonly name: string }>(
    "PRAGMA table_info(local_dead_letters)",
  );
  const existing = new Set(columns.map((c) => c.name));
  if (!existing.has("group_id")) {
    await executor.exec("ALTER TABLE local_dead_letters ADD COLUMN group_id TEXT;");
  }
  if (!existing.has("derived_from_mutation_id")) {
    await executor.exec(
      "ALTER TABLE local_dead_letters ADD COLUMN derived_from_mutation_id TEXT;",
    );
  }
}

export async function initializeSqliteSyncSchema(executor: SqliteExecutor): Promise<void> {
  await executor.exec(OUTBOX_ZONE_SCHEMA_SQL);
  await ensureDeadLetterGroupColumns(executor);
  await executor.exec(REPLICA_ZONE_SCHEMA_SQL);
}

/**
 * Ensures schema initialization has run at least once on `executor`.
 */
export async function ensureSqliteSyncSchema(executor: SqliteExecutor): Promise<void> {
  let pending = initializedExecutors.get(executor);
  if (!pending) {
    pending = initializeSqliteSyncSchema(executor).catch((err) => {
      initializedExecutors.delete(executor);
      throw err;
    });
    initializedExecutors.set(executor, pending);
  }
  await pending;
}

/**
 * Drops and recreates ONLY the Replica Zone tables (including `local_replica_fts`),
 * leaving every Outbox Zone table completely intact.
 */
export async function resetReplicaZoneSchema(executor: SqliteExecutor): Promise<void> {
  await executor.exec(DROP_REPLICA_ZONE_SQL);
  await executor.exec(REPLICA_ZONE_SCHEMA_SQL);
}
