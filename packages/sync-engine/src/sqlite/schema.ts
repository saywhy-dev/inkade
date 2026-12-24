import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  FTS_TOKENIZER_VERSION,
} from "@inkade/core/worker-safe";
import type {
  SqliteBatchStatement,
  SqliteExecutor,
  SqliteIntegrityCheckResult,
  SqliteJournalMode,
  SqlitePragmaOptions,
  SqlitePragmaSnapshot,
  SqliteSynchronousMode,
} from "../types/index.ts";
import { augmentTextForSqliteFts } from "./fts-tokenizer.ts";
import { runInSqliteTransaction, runSqliteBatchInTx } from "./tx.ts";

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
  last_error TEXT,
  blob_storage_ref TEXT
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

CREATE TABLE IF NOT EXISTS local_rpc_dedup (
  request_id TEXT PRIMARY KEY,
  session_generation INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_rpc_dedup_created_at
  ON local_rpc_dedup (created_at);
`;

export const REPLICA_ENTITY_HOT_COLUMNS: readonly (readonly [string, string])[] = [
  ["trashed_at", "TEXT"],
  ["status_id", "TEXT"],
  ["project_id", "TEXT"],
  ["due_date", "TEXT"],
  ["scheduled_date", "TEXT"],
  ["order_key", "TEXT"],
  ["trust_tier", "TEXT"],
  ["visibility", "TEXT"],
  ["parent_id", "TEXT"],
  ["title", "TEXT"],
  ["summary", "TEXT"],
  ["created_at", "TEXT"],
  ["kind", "TEXT"],
  ["doc_status", "TEXT"],
  ["pinned", "INTEGER"],
  ["unread_agent_update", "INTEGER"],
  ["daily_date", "TEXT"],
  ["milestone_id", "TEXT"],
  ["parent_task_id", "TEXT"],
  ["assignee_id", "TEXT"],
  ["delegated_binding_id", "TEXT"],
  ["priority", "TEXT"],
  ["scheduled_end_date", "TEXT"],
  ["completed_at", "TEXT"],
  ["canceled_at", "TEXT"],
  ["source_kind", "TEXT"],
  ["task_key", "TEXT"],
  ["description_text", "TEXT"],
];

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
  byte_size INTEGER,
  trashed_at TEXT,
  status_id TEXT,
  project_id TEXT,
  due_date TEXT,
  scheduled_date TEXT,
  order_key TEXT,
  trust_tier TEXT,
  visibility TEXT,
  parent_id TEXT,
  title TEXT,
  summary TEXT,
  created_at TEXT,
  kind TEXT,
  doc_status TEXT,
  pinned INTEGER,
  unread_agent_update INTEGER,
  daily_date TEXT,
  milestone_id TEXT,
  parent_task_id TEXT,
  assignee_id TEXT,
  delegated_binding_id TEXT,
  priority TEXT,
  scheduled_end_date TEXT,
  completed_at TEXT,
  canceled_at TEXT,
  source_kind TEXT,
  task_key TEXT,
  description_text TEXT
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

CREATE TABLE IF NOT EXISTS local_replica_property_index (
  entity_key TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  space_id TEXT,
  field_key TEXT NOT NULL,
  value_index INTEGER NOT NULL DEFAULT 0,
  value_text TEXT,
  value_num_int INTEGER,
  value_date TEXT,
  value_bool INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_key, field_key, value_index)
);
CREATE INDEX IF NOT EXISTS idx_lrpi_text
  ON local_replica_property_index (entity_type, field_key, value_text);
CREATE INDEX IF NOT EXISTS idx_lrpi_num
  ON local_replica_property_index (entity_type, field_key, value_num_int);
CREATE INDEX IF NOT EXISTS idx_lrpi_date
  ON local_replica_property_index (entity_type, field_key, value_date);
CREATE INDEX IF NOT EXISTS idx_lrpi_bool
  ON local_replica_property_index (entity_type, field_key, value_bool);
CREATE INDEX IF NOT EXISTS idx_lrpi_entity
  ON local_replica_property_index (entity_type, entity_id, field_key);

CREATE TABLE IF NOT EXISTS local_replica_tags (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  tag_key TEXT NOT NULL,
  source_entity_key TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id, tag_key)
);
CREATE INDEX IF NOT EXISTS idx_lrt_lookup
  ON local_replica_tags (tag_key, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_lrt_source
  ON local_replica_tags (source_entity_key);

CREATE TABLE IF NOT EXISTS local_replica_fts_rowid_map (
  doc_id TEXT PRIMARY KEY,
  fts_rowid INTEGER NOT NULL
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

const REPLICA_ENTITY_HOT_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_lre_list_updated
  ON local_replica_entities (trashed_at, visibility, updated_at DESC, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_type_list
  ON local_replica_entities (entity_type, trashed_at, visibility, updated_at DESC, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_space_type_list
  ON local_replica_entities (entity_type, space_id, trashed_at, visibility, updated_at DESC, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_docs_pinned
  ON local_replica_entities (entity_type, trashed_at, visibility, pinned DESC, updated_at DESC, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_task_order
  ON local_replica_entities (entity_type, space_id, trashed_at, status_id, order_key, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_task_due
  ON local_replica_entities (entity_type, trashed_at, due_date, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_task_sched
  ON local_replica_entities (entity_type, trashed_at, scheduled_date, entity_id);
CREATE INDEX IF NOT EXISTS idx_lre_project
  ON local_replica_entities (entity_type, project_id, trashed_at, status_id);
`;

export const DROP_REPLICA_ZONE_SQL = `
DROP TABLE IF EXISTS local_replica_fts_rowid_map;
DROP TABLE IF EXISTS local_replica_fts;
DROP TABLE IF EXISTS local_replica_property_index;
DROP TABLE IF EXISTS local_replica_tags;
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

async function ensureReplicaColumns(executor: SqliteExecutor): Promise<void> {
  const columns = await executor.all<{ readonly name: string }>(
    "PRAGMA table_info(local_replica_entities)",
  );
  const existing = new Set(columns.map((c) => c.name));
  for (const [colName, colType] of REPLICA_ENTITY_HOT_COLUMNS) {
    if (!existing.has(colName)) {
      await executor.exec(`ALTER TABLE local_replica_entities ADD COLUMN ${colName} ${colType};`);
    }
  }
}

async function backfillReplicaFtsRowidMap(executor: SqliteExecutor): Promise<void> {
  const existingMap = await executor.get<{ readonly ok: number }>(
    "SELECT 1 AS ok FROM local_replica_fts_rowid_map LIMIT 1",
  );
  if (existingMap) return;
  const hasFts = await executor.get<{ readonly ok: number }>(
    "SELECT 1 AS ok FROM local_replica_fts LIMIT 1",
  );
  if (!hasFts) return;
  await executor.exec(
    "INSERT OR IGNORE INTO local_replica_fts_rowid_map (doc_id, fts_rowid) SELECT doc_id, rowid FROM local_replica_fts;",
  );
}

const FTS_TOKENIZER_META_KEY = "fts_tokenizer_version";
const REPLICA_FTS_BACKFILL_BATCH_SIZE = 200;

interface ReplicaDocForFtsRow {
  readonly entity_id: string;
  readonly space_id: string | null;
  readonly updated_at: string;
  readonly title: string | null;
  readonly kind: string | null;
  readonly visibility: string | null;
  readonly data_json: string;
}

interface ReplicaOutlineNodeForFtsRow {
  readonly entity_id: string;
  readonly scope_root_type: string | null;
  readonly scope_root_id: string | null;
  readonly data_json: string;
}

function parseReplicaJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const TOKENIZER_VERSION_META_RE = /^\s*(?:\{\s*"version"\s*:\s*(\d+)\s*\}|(\d+))\s*$/;

function readStoredTokenizerVersion(metaJson: string | undefined): number {
  if (!metaJson) return 0;
  const match = TOKENIZER_VERSION_META_RE.exec(metaJson);
  const raw = match?.[1] ?? match?.[2];
  return raw ? Number(raw) : 0;
}

const MAX_REPLICA_OUTLINE_FTS_BYTES = 64 * 1024;

function truncateUtf8ToMaxBytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0 || input.length === 0) return "";
  if (input.length * 3 <= maxBytes) return input;
  let bytes = 0;
  let i = 0;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    let unitLen = 1;
    let charBytes: number;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        unitLen = 2;
        charBytes = 4;
      } else {
        charBytes = 3;
      }
    } else if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else {
      charBytes = 3;
    }
    if (bytes + charBytes > maxBytes) {
      return input.slice(0, i);
    }
    bytes += charBytes;
    i += unitLen;
  }
  return input;
}

function isReplicaDocHiddenFromSearch(data: Record<string, unknown>): boolean {
  const visibility = data.visibility;
  return (
    (DOCUMENT_VISIBILITIES.is(visibility) &&
      visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) ||
    (typeof data.trashedAt === "string" && data.trashedAt.length > 0)
  );
}

function resolveReplicaOutlineNodeDocumentId(
  scopeRootType: string | null | undefined,
  scopeRootId: string | null | undefined,
  dataRec: Record<string, unknown> | null,
): string | null {
  if (
    scopeRootType === CORE_ENTITY_TYPES.byKey.Document &&
    typeof scopeRootId === "string" &&
    scopeRootId.length > 0
  ) {
    return scopeRootId;
  }
  if (dataRec && typeof dataRec.documentId === "string" && dataRec.documentId.length > 0) {
    return dataRec.documentId;
  }
  return null;
}

function readStringOrEmpty(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value === "string") return value;
  return "";
}

function readFirstNonEmptyString(
  record: Record<string, unknown>,
  primaryKey: string,
  fallbackKey: string,
): string {
  const primary = readStringOrEmpty(record, primaryKey);
  if (primary.length > 0) return primary;
  return readStringOrEmpty(record, fallbackKey);
}

function aggregateReplicaOutlineNodesText(
  nodesById: ReadonlyMap<string, Record<string, unknown>>,
): string {
  const aliveNodes = [...nodesById.entries()]
    .filter(([, data]) => !(typeof data.deletedAt === "string" && data.deletedAt.length > 0))
    .sort(([idA, a], [idB, b]) => {
      const keyA = readStringOrEmpty(a, "orderKey");
      const keyB = readStringOrEmpty(b, "orderKey");
      return keyA.localeCompare(keyB) || idA.localeCompare(idB);
    });

  const parts: string[] = [];
  let approxBytes = 0;
  for (const [, data] of aliveNodes) {
    const content = readFirstNonEmptyString(data, "contentText", "contentMarkdown");
    const note = readFirstNonEmptyString(data, "noteText", "noteMarkdown");
    const text = (note ? `${content}\n${note}` : content).trim();
    if (!text) continue;
    if (approxBytes >= MAX_REPLICA_OUTLINE_FTS_BYTES) break;
    parts.push(text);
    approxBytes += text.length + 1;
  }
  return truncateUtf8ToMaxBytes(parts.join("\n"), MAX_REPLICA_OUTLINE_FTS_BYTES);
}

async function loadActiveOutlineNodesForBatch(
  tx: SqliteExecutor,
  outlineDocIds: readonly string[],
): Promise<Map<string, Map<string, Record<string, unknown>>>> {
  const nodesByDocId = new Map<string, Map<string, Record<string, unknown>>>();
  if (outlineDocIds.length === 0) return nodesByDocId;
  const outlineDocIdSet = new Set(outlineDocIds);
  const placeholders = outlineDocIds.map(() => "?").join(", ");
  const nodeRows = await tx.all<ReplicaOutlineNodeForFtsRow>(
    `SELECT entity_id, scope_root_type, scope_root_id, data_json
     FROM local_replica_entities
     WHERE entity_type = 'outline_node'
       AND trashed_at IS NULL
       AND (
         scope_root_id IN (${placeholders})
         OR (
           json_valid(data_json)
           AND json_type(data_json, '$.documentId') = 'text'
           AND json_extract(data_json, '$.documentId') IN (${placeholders})
         )
       )`,
    [...outlineDocIds, ...outlineDocIds],
  );
  for (const nodeRow of nodeRows) {
    const nodeData = parseReplicaJsonRecord(nodeRow.data_json);
    if (!nodeData) continue;
    const docId = resolveReplicaOutlineNodeDocumentId(
      nodeRow.scope_root_type,
      nodeRow.scope_root_id,
      nodeData,
    );
    if (!docId || !outlineDocIdSet.has(docId)) continue;
    let docMap = nodesByDocId.get(docId);
    if (!docMap) {
      docMap = new Map<string, Record<string, unknown>>();
      nodesByDocId.set(docId, docMap);
    }
    docMap.set(nodeRow.entity_id, nodeData);
  }
  return nodesByDocId;
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (typeof value === "string") return value;
  return null;
}

function readReplicaDocBodyFallback(data: Record<string, unknown>): string {
  const contentText = readOptionalString(data, "contentText");
  if (contentText !== null) return contentText;
  const contentMarkdown = readOptionalString(data, "contentMarkdown");
  if (contentMarkdown !== null) return contentMarkdown;
  return "";
}

/**
 * Checks `local_replica_meta['fts_tokenizer_version']` and rebuilds `local_replica_fts` from
 * `local_replica_entities` when upgrading from an older tokenizer (e.g. adding Emoji tokens).
 */
export async function ensureReplicaFtsTokenizerVersion(executor: SqliteExecutor): Promise<number> {
  const metaRow = await executor.get<{ readonly meta_json: string }>(
    "SELECT meta_json FROM local_replica_meta WHERE key = ?",
    [FTS_TOKENIZER_META_KEY],
  );
  if (readStoredTokenizerVersion(metaRow?.meta_json) >= FTS_TOKENIZER_VERSION) {
    return 0;
  }

  const hasDocs = await executor.get<{ readonly ok: number }>(
    "SELECT 1 AS ok FROM local_replica_entities WHERE entity_type = 'document' AND trashed_at IS NULL LIMIT 1",
  );
  const hasFts = await executor.get<{ readonly ok: number }>(
    "SELECT 1 AS ok FROM local_replica_fts LIMIT 1",
  );
  if (!hasDocs) {
    if (hasFts) {
      await runInSqliteTransaction(executor, async (tx) => {
        const clearStmts: SqliteBatchStatement[] = [
          { kind: "run", sql: "DELETE FROM local_replica_fts" },
          { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
        ];
        await runSqliteBatchInTx(tx, clearStmts);
        await tx.run(
          `INSERT OR REPLACE INTO local_replica_meta (key, meta_json) VALUES (?, ?)`,
          [FTS_TOKENIZER_META_KEY, JSON.stringify({ version: FTS_TOKENIZER_VERSION })],
        );
      });
    } else {
      await executor.run(
        `INSERT OR REPLACE INTO local_replica_meta (key, meta_json) VALUES (?, ?)`,
        [FTS_TOKENIZER_META_KEY, JSON.stringify({ version: FTS_TOKENIZER_VERSION })],
      );
    }
    return 0;
  }

  let rebuilt = 0;
  await runInSqliteTransaction(executor, async (tx) => {
    const clearStmts: SqliteBatchStatement[] = [
      { kind: "run", sql: "DELETE FROM local_replica_fts" },
      { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
    ];
    await runSqliteBatchInTx(tx, clearStmts);
    let lastId = "";
    for (;;) {
      const rows = await tx.all<ReplicaDocForFtsRow>(
        `SELECT entity_id, space_id, updated_at, title, kind, visibility, data_json
         FROM local_replica_entities
         WHERE entity_type = 'document'
           AND trashed_at IS NULL
           AND entity_id > ?
         ORDER BY entity_id ASC
         LIMIT ?`,
        [lastId, REPLICA_FTS_BACKFILL_BATCH_SIZE],
      );
      if (rows.length === 0) break;
      lastId = rows[rows.length - 1]?.entity_id ?? lastId;

      const visibleDocs: Array<{
        readonly row: ReplicaDocForFtsRow;
        readonly data: Record<string, unknown>;
        readonly kind: string | null;
      }> = [];
      const outlineDocIds: string[] = [];
      for (const row of rows) {
        const parsed = parseReplicaJsonRecord(row.data_json);
        const docData: Record<string, unknown> = parsed
          ? {
              ...parsed,
              ...(parsed.visibility == null && row.visibility !== null
                ? { visibility: row.visibility }
                : {}),
            }
          : {
              ...(row.visibility !== null ? { visibility: row.visibility } : {}),
              ...(row.kind !== null ? { kind: row.kind } : {}),
            };
        if (
          row.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden ||
          isReplicaDocHiddenFromSearch(docData)
        ) {
          continue;
        }
        const kind = readOptionalString(docData, "kind") ?? row.kind;
        visibleDocs.push({ row, data: docData, kind });
        if (kind === DOCUMENT_KINDS.byKey.Outline) {
          outlineDocIds.push(row.entity_id);
        }
      }

      const nodesByDocId = await loadActiveOutlineNodesForBatch(tx, outlineDocIds);
      const stmts: SqliteBatchStatement[] = [];
      for (const { row, data, kind } of visibleDocs) {
        const title = readOptionalString(data, "title") ?? row.title ?? "";
        const tags = Array.isArray(data.tags)
          ? data.tags.filter((t): t is string => typeof t === "string").join(" ")
          : "";
        const fallbackBody = readReplicaDocBodyFallback(data);
        const body =
          kind === DOCUMENT_KINDS.byKey.Outline
            ? aggregateReplicaOutlineNodesText(nodesByDocId.get(row.entity_id) ?? new Map())
            : fallbackBody;
        stmts.push(
          {
            kind: "run",
            sql: `INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body)
                  VALUES (?, ?, ?, ?, ?, ?)`,
            params: [
              row.entity_id,
              row.space_id ?? "",
              row.updated_at,
              augmentTextForSqliteFts(title),
              augmentTextForSqliteFts(tags),
              augmentTextForSqliteFts(body),
            ],
          },
          {
            kind: "run",
            sql: `INSERT INTO local_replica_fts_rowid_map (doc_id, fts_rowid)
                  VALUES (?, last_insert_rowid())
                  ON CONFLICT(doc_id) DO UPDATE SET fts_rowid = excluded.fts_rowid`,
            params: [row.entity_id],
          },
        );
        rebuilt += 1;
      }
      if (stmts.length > 0) {
        await runSqliteBatchInTx(tx, stmts);
      }
    }
    await tx.run(
      `INSERT OR REPLACE INTO local_replica_meta (key, meta_json) VALUES (?, ?)`,
      [FTS_TOKENIZER_META_KEY, JSON.stringify({ version: FTS_TOKENIZER_VERSION })],
    );
  });

  return rebuilt;
}

export async function ensurePendingBlobColumns(executor: SqliteExecutor): Promise<void> {
  const columns = await executor.all<{ readonly name: string }>(
    "PRAGMA table_info(local_pending_blobs)",
  );
  const existing = new Set(columns.map((c) => c.name));
  if (!existing.has("blob_storage_ref")) {
    await executor.exec("ALTER TABLE local_pending_blobs ADD COLUMN blob_storage_ref TEXT;");
  }
}

export async function initializeSqliteSyncSchema(executor: SqliteExecutor): Promise<void> {
  await executor.exec(OUTBOX_ZONE_SCHEMA_SQL);
  await ensureDeadLetterGroupColumns(executor);
  await ensurePendingBlobColumns(executor);
  await executor.exec(REPLICA_ZONE_SCHEMA_SQL);
  await executor.exec("DROP TABLE IF EXISTS local_replica_search_chunks;");
  await ensureReplicaColumns(executor);
  await executor.exec(REPLICA_ENTITY_HOT_INDEXES_SQL);
  await backfillReplicaFtsRowidMap(executor);
  await ensureReplicaFtsTokenizerVersion(executor);
}

const ALLOWED_JOURNAL_MODES = new Set<SqliteJournalMode>([
  "DELETE",
  "WAL",
  "TRUNCATE",
  "PERSIST",
  "MEMORY",
  "OFF",
]);

const ALLOWED_SYNCHRONOUS_MODES = new Set<SqliteSynchronousMode>([
  "OFF",
  "NORMAL",
  "FULL",
  "EXTRA",
]);

function readPragmaNumber(row: Record<string, unknown> | null | undefined, fallback = 0): number {
  if (!row) return fallback;
  const first = Object.values(row)[0];
  return typeof first === "number" && Number.isFinite(first) ? first : fallback;
}

function readPragmaString(row: Record<string, unknown> | null | undefined, fallback = ""): string {
  if (!row) return fallback;
  const first = Object.values(row)[0];
  return typeof first === "string" ? first : fallback;
}

export async function readSqlitePragmaSnapshot(
  executor: SqliteExecutor,
): Promise<SqlitePragmaSnapshot> {
  const foreignKeysRow = await executor.get<Record<string, unknown>>("PRAGMA foreign_keys;");
  const autoVacuumRow = await executor.get<Record<string, unknown>>("PRAGMA auto_vacuum;");
  const cacheSizeRow = await executor.get<Record<string, unknown>>("PRAGMA cache_size;");
  const tempStoreRow = await executor.get<Record<string, unknown>>("PRAGMA temp_store;");
  const journalModeRow = await executor.get<Record<string, unknown>>("PRAGMA journal_mode;");
  const synchronousRow = await executor.get<Record<string, unknown>>("PRAGMA synchronous;");
  return {
    foreignKeys: readPragmaNumber(foreignKeysRow, 0),
    autoVacuum: readPragmaNumber(autoVacuumRow, 0),
    cacheSize: readPragmaNumber(cacheSizeRow, 0),
    tempStore: readPragmaNumber(tempStoreRow, 0),
    journalMode: readPragmaString(journalModeRow, ""),
    synchronous: readPragmaNumber(synchronousRow, 0),
  };
}

/**
 * Applies the V3.4b SQLite connection PRAGMA contract before or immediately after opening a DB.
 * When `auto_vacuum` was previously NONE (0) on an existing table-bearing database, runs one
 * `VACUUM` so `INCREMENTAL` (2) actually activates unless `ensureIncrementalVacuumViaVacuum: false`.
 */
export async function applySqlitePragmas(
  executor: SqliteExecutor,
  options?: SqlitePragmaOptions,
): Promise<SqlitePragmaSnapshot> {
  const journalMode = options?.journalMode ?? "DELETE";
  if (!ALLOWED_JOURNAL_MODES.has(journalMode)) {
    throw new RangeError(`Unsupported SQLite journal_mode: ${journalMode}`);
  }
  const synchronous = options?.synchronous ?? "NORMAL";
  if (!ALLOWED_SYNCHRONOUS_MODES.has(synchronous)) {
    throw new RangeError(`Unsupported SQLite synchronous mode: ${synchronous}`);
  }
  const rawCacheKiB = options?.cacheSizeKiB ?? 8000;
  if (!Number.isFinite(rawCacheKiB) || rawCacheKiB <= 0) {
    throw new RangeError(
      `SQLite cacheSizeKiB must be a positive number in KiB, got ${rawCacheKiB}`,
    );
  }
  const cacheSizeKiB = Math.max(100, Math.floor(rawCacheKiB));

  await executor.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA auto_vacuum = INCREMENTAL;
    PRAGMA cache_size = -${cacheSizeKiB};
    PRAGMA temp_store = MEMORY;
    PRAGMA journal_mode = ${journalMode};
    PRAGMA synchronous = ${synchronous};
  `);

  if (options?.ensureIncrementalVacuumViaVacuum !== false) {
    const avRow = await executor.get<Record<string, unknown>>("PRAGMA auto_vacuum;");
    if (readPragmaNumber(avRow, 0) !== 2) {
      await executor.exec("VACUUM;");
    }
  }

  return readSqlitePragmaSnapshot(executor);
}

/**
 * Reclaims up to `pages` free pages when `auto_vacuum = INCREMENTAL`. Must run outside a write tx.
 */
export async function runIncrementalVacuum(executor: SqliteExecutor, pages = 200): Promise<void> {
  const safePages = Math.floor(pages);
  if (!Number.isFinite(safePages) || safePages < 0) {
    throw new RangeError(`incremental_vacuum pages must be >= 0, got ${pages}`);
  }
  if (safePages === 0) {
    await executor.exec("PRAGMA incremental_vacuum;");
    return;
  }
  await executor.exec(`PRAGMA incremental_vacuum(${safePages});`);
}

export async function checkSqliteIntegrity(
  executor: SqliteExecutor,
): Promise<SqliteIntegrityCheckResult> {
  const rows = await executor.all<Record<string, unknown>>("PRAGMA integrity_check;");
  const messages = rows.map((row) => {
    const val = Object.values(row)[0];
    if (typeof val === "string") return val;
    if (val === null || val === undefined) return "";
    if (typeof val === "number" || typeof val === "bigint" || typeof val === "boolean") {
      return String(val);
    }
    return JSON.stringify(val);
  });
  const ok = messages.length === 1 && messages[0]?.trim().toLowerCase() === "ok";
  return { ok, messages };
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
  await ensureReplicaColumns(executor);
  await executor.exec(REPLICA_ENTITY_HOT_INDEXES_SQL);
}
