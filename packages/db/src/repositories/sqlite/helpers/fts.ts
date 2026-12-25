import type { Database } from "bun:sqlite";
import {
  FTS_TOKENIZER_VERSION,
  tokenizeForFtsIndex,
  type ContentTrustTier,
  type OpenEntityType,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { escapeSqlLike } from "./common.ts";

const FTS_ROWID_DELETE_CHUNK_SIZE = 500;

interface SearchFtsRowidMapRow {
  readonly entity_key: string;
  readonly fts_rowid: number;
}

function nextPrefixUpperBound(prefix: string): string | null {
  for (let i = prefix.length - 1; i >= 0; i -= 1) {
    const code = prefix.charCodeAt(i);
    if (code < 0xffff) {
      return `${prefix.slice(0, i)}${String.fromCharCode(code + 1)}`;
    }
  }
  return null;
}

function deleteSearchFtsByMappedRows(
  sqlite: Database,
  rows: readonly SearchFtsRowidMapRow[],
): void {
  if (rows.length === 0) return;
  const deleteFtsStmt = sqlite.prepare("DELETE FROM search_fts WHERE rowid = ?");
  try {
    for (const row of rows) {
      deleteFtsStmt.run(row.fts_rowid);
    }
  } finally {
    deleteFtsStmt.finalize();
  }
  for (let i = 0; i < rows.length; i += FTS_ROWID_DELETE_CHUNK_SIZE) {
    const chunk = rows.slice(i, i + FTS_ROWID_DELETE_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    sqlite
      .query(`DELETE FROM search_fts_rowid_map WHERE entity_key IN (${placeholders})`)
      .run(...chunk.map((row) => row.entity_key));
  }
}

export const FTS_COLUMN_NAMES = [
  "entity_key",
  "workspace_id",
  "entity_type",
  "entity_id",
  "scope_root_id",
  "space_id",
  "entity_subtype",
  "title",
  "body",
  "tokens",
] as const;

export type FtsColumnName = (typeof FTS_COLUMN_NAMES)[number];

const FTS_COLUMN_WEIGHTS: Readonly<Record<FtsColumnName, number>> = {
  entity_key: 0,
  workspace_id: 0,
  entity_type: 0,
  entity_id: 0,
  scope_root_id: 0,
  space_id: 0,
  entity_subtype: 0,
  title: 10,
  body: 1,
  tokens: 4,
};

/** 0-based column index of `body` inside `search_fts` for SQLite `snippet(search_fts, 8, ...)` calls. */
export const FTS_BODY_COLUMN_INDEX = FTS_COLUMN_NAMES.indexOf("body");

/** Builds a `bm25(...)` expression whose argument weights stay aligned with `FTS_COLUMN_NAMES`. */
export function buildFtsBm25Sql(tableAlias = "search_fts"): string {
  const weights = FTS_COLUMN_NAMES.map((col) => String(FTS_COLUMN_WEIGHTS[col]));
  return `bm25(${[tableAlias, ...weights].join(", ")})`;
}

/** Documents with body length >= this UTF-16 threshold defer FTS5 indexing to `pending_index_jobs`. */
export const ASYNC_FTS_THRESHOLD_CHARS = 65_536;

export interface UpsertSearchIndexAndFtsParams {
  readonly entityKey: string;
  readonly workspaceId: string;
  readonly entityType: OpenEntityType;
  readonly entitySubtype?: string | null | undefined;
  readonly entityId: string;
  readonly scopeRootId: string;
  readonly projectId?: string | null | undefined;
  readonly spaceId: string;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly updatedAt: string;
  readonly title: string;
  readonly body: string;
}

export interface EnqueuePendingIndexJobParams {
  readonly entityKey: string;
  readonly workspaceId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootId: string;
  readonly spaceId: string;
  readonly targetVersion: number;
  readonly trashedAt?: string | null | undefined;
  readonly updatedAt: string;
  readonly nextRetryAt?: string | undefined;
}

/** Updates only the `search_index` metadata row without tokenizing or touching `search_fts`. */
export function upsertSearchIndexOnlySync(
  sqlite: Database,
  params: Omit<UpsertSearchIndexAndFtsParams, "title" | "body">,
): void {
  const entitySubtype = params.entitySubtype ?? null;
  const projectId = params.projectId ?? null;
  const trustTier: ContentTrustTier = params.trustTier ?? "owner_authored";
  const trashedAt = params.trashedAt ?? null;

  sqlite
    .query(
      `INSERT INTO search_index (
        entity_key, workspace_id, entity_type, entity_subtype, entity_id,
        scope_root_id, project_id, space_id, trust_tier, trashed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_key) DO UPDATE SET
        entity_subtype = excluded.entity_subtype,
        scope_root_id = excluded.scope_root_id,
        project_id = excluded.project_id,
        space_id = excluded.space_id,
        trust_tier = excluded.trust_tier,
        trashed_at = excluded.trashed_at,
        updated_at = excluded.updated_at`,
    )
    .run(
      params.entityKey,
      params.workspaceId,
      params.entityType,
      entitySubtype,
      params.entityId,
      params.scopeRootId,
      projectId,
      params.spaceId,
      trustTier,
      trashedAt,
      params.updatedAt,
    );
}

/** Atomically replaces one entity's `search_fts` row and its `search_fts_rowid_map` pointer. */
export function upsertFtsRowSync(
  sqlite: Database,
  params: UpsertSearchIndexAndFtsParams,
  precomputedTokens?: string,
): void {
  const entitySubtype = params.entitySubtype ?? null;
  const tokens = precomputedTokens ?? tokenizeForFtsIndex(`${params.title} ${params.body}`);

  const existingMapRow = sqlite
    .query<SearchFtsRowidMapRow, [string]>(
      "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE entity_key = ?",
    )
    .get(params.entityKey);
  if (existingMapRow) {
    sqlite.query("DELETE FROM search_fts WHERE rowid = ?").run(existingMapRow.fts_rowid);
  }
  const insertResult = sqlite
    .query(
      `INSERT INTO search_fts (
        entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id, entity_subtype, title, body, tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      params.entityKey,
      params.workspaceId,
      params.entityType,
      params.entityId,
      params.scopeRootId,
      params.spaceId,
      entitySubtype,
      params.title,
      params.body,
      tokens,
    );
  sqlite
    .query(
      `INSERT INTO search_fts_rowid_map (entity_key, fts_rowid, workspace_id, entity_type, entity_id, scope_root_id)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_key) DO UPDATE SET
         fts_rowid = excluded.fts_rowid,
         workspace_id = excluded.workspace_id,
         entity_type = excluded.entity_type,
         entity_id = excluded.entity_id,
         scope_root_id = excluded.scope_root_id`,
    )
    .run(
      params.entityKey,
      Number(insertResult.lastInsertRowid),
      params.workspaceId,
      params.entityType,
      params.entityId,
      params.scopeRootId,
    );
}

/** Enqueues or refreshes an asynchronous FTS5 indexing job for a large entity version. */
export function enqueuePendingIndexJobSync(
  sqlite: Database,
  params: EnqueuePendingIndexJobParams,
): void {
  const nextRetryAt = params.nextRetryAt ?? params.updatedAt;
  sqlite
    .query(
      `INSERT INTO pending_index_jobs (
        entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id,
        target_version, trashed_at, updated_at, status, attempts, last_error,
        enqueued_at, next_retry_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, NULL, ?, ?)
      ON CONFLICT(entity_key) DO UPDATE SET
        workspace_id = excluded.workspace_id,
        entity_type = excluded.entity_type,
        entity_id = excluded.entity_id,
        scope_root_id = excluded.scope_root_id,
        space_id = excluded.space_id,
        target_version = excluded.target_version,
        trashed_at = excluded.trashed_at,
        updated_at = excluded.updated_at,
        status = 'pending',
        attempts = 0,
        last_error = NULL,
        enqueued_at = excluded.enqueued_at,
        next_retry_at = excluded.next_retry_at,
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL
      WHERE excluded.target_version >= pending_index_jobs.target_version`,
    )
    .run(
      params.entityKey,
      params.workspaceId,
      params.entityType,
      params.entityId,
      params.scopeRootId,
      params.spaceId,
      params.targetVersion,
      params.trashedAt ?? null,
      params.updatedAt,
      params.updatedAt,
      nextRetryAt,
    );
}

export function deletePendingIndexJobSync(sqlite: Database, entityKey: string): void {
  sqlite.query("DELETE FROM pending_index_jobs WHERE entity_key = ?").run(entityKey);
}

export function upsertSearchIndexAndFtsSync(
  sqlite: Database,
  params: UpsertSearchIndexAndFtsParams,
  precomputedTokens?: string,
): void {
  upsertSearchIndexOnlySync(sqlite, params);
  upsertFtsRowSync(sqlite, params, precomputedTokens);
  deletePendingIndexJobSync(sqlite, params.entityKey);
}

/**
 * Routes document indexing synchronously for `< 64 KiB` (clearing stale pending jobs) and
 * defers `>= 64 KiB` active non-outline bodies to `pending_index_jobs` with immediate metadata sync.
 * When `precomputedTokens` is provided, writes `search_fts` directly using those tokens without
 * re-tokenizing or deferring.
 */
export function upsertDocumentSearchIndexEntrySync(
  sqlite: Database,
  params: {
    readonly entityKey: string;
    readonly workspaceId: string;
    readonly entitySubtype: string;
    readonly entityId: string;
    readonly scopeRootId: string;
    readonly spaceId: string;
    readonly trustTier: ContentTrustTier;
    readonly trashedAt: string | null;
    readonly updatedAt: string;
    readonly version: number;
    readonly title: string;
    readonly body: string;
    readonly isOutline: boolean;
    readonly precomputedTokens?: string | undefined;
  },
): void {
  if (
    params.precomputedTokens === undefined &&
    !params.isOutline &&
    params.trashedAt === null &&
    params.body.length >= ASYNC_FTS_THRESHOLD_CHARS
  ) {
    upsertSearchIndexOnlySync(sqlite, {
      entityKey: params.entityKey,
      workspaceId: params.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: params.entitySubtype,
      entityId: params.entityId,
      scopeRootId: params.scopeRootId,
      spaceId: params.spaceId,
      trustTier: params.trustTier,
      trashedAt: null,
      updatedAt: params.updatedAt,
    });
    enqueuePendingIndexJobSync(sqlite, {
      entityKey: params.entityKey,
      workspaceId: params.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: params.entityId,
      scopeRootId: params.scopeRootId,
      spaceId: params.spaceId,
      targetVersion: params.version,
      trashedAt: null,
      updatedAt: params.updatedAt,
      nextRetryAt: params.updatedAt,
    });
    return;
  }
  upsertSearchIndexAndFtsSync(
    sqlite,
    {
      entityKey: params.entityKey,
      workspaceId: params.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: params.entitySubtype,
      entityId: params.entityId,
      scopeRootId: params.scopeRootId,
      spaceId: params.spaceId,
      trustTier: params.trustTier,
      trashedAt: params.trashedAt,
      updatedAt: params.updatedAt,
      title: params.title,
      body: params.body,
    },
    params.precomputedTokens,
  );
}

export function deleteSearchIndexByWorkspaceSync(sqlite: Database, workspaceId: string): void {
  const mappedRows = sqlite
    .query<SearchFtsRowidMapRow, [string]>(
      "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE workspace_id = ?",
    )
    .all(workspaceId);
  deleteSearchFtsByMappedRows(sqlite, mappedRows);
  sqlite.query("DELETE FROM pending_index_jobs WHERE workspace_id = ?").run(workspaceId);
  sqlite.query("DELETE FROM search_index WHERE workspace_id = ?").run(workspaceId);
}

export function deleteEntitySearchIndexSync(
  sqlite: Database,
  entityType: OpenEntityType,
  entityId: string,
): void {
  const mappedRows = sqlite
    .query<SearchFtsRowidMapRow, [string, string]>(
      "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE entity_type = ? AND entity_id = ?",
    )
    .all(entityType, entityId);
  deleteSearchFtsByMappedRows(sqlite, mappedRows);
  sqlite
    .query("DELETE FROM pending_index_jobs WHERE entity_type = ? AND entity_id = ?")
    .run(entityType, entityId);
  sqlite
    .query("DELETE FROM search_index WHERE entity_type = ? AND entity_id = ?")
    .run(entityType, entityId);
}

export function deleteSearchIndexByScopeRootSync(sqlite: Database, scopeRootId: string): void {
  const mappedRows = sqlite
    .query<SearchFtsRowidMapRow, [string]>(
      "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE scope_root_id = ?",
    )
    .all(scopeRootId);
  deleteSearchFtsByMappedRows(sqlite, mappedRows);
  sqlite.query("DELETE FROM pending_index_jobs WHERE scope_root_id = ?").run(scopeRootId);
  sqlite.query("DELETE FROM search_index WHERE scope_root_id = ?").run(scopeRootId);
}

export function deleteSearchIndexByScopeRootAndTypeSync(
  sqlite: Database,
  scopeRootId: string,
  entityType: OpenEntityType,
): void {
  const mappedRows = sqlite
    .query<SearchFtsRowidMapRow, [string, string]>(
      "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE scope_root_id = ? AND entity_type = ?",
    )
    .all(scopeRootId, entityType);
  deleteSearchFtsByMappedRows(sqlite, mappedRows);
  sqlite
    .query("DELETE FROM pending_index_jobs WHERE scope_root_id = ? AND entity_type = ?")
    .run(scopeRootId, entityType);
  sqlite
    .query("DELETE FROM search_index WHERE scope_root_id = ? AND entity_type = ?")
    .run(scopeRootId, entityType);
}

export function deleteSearchIndexByPrefixSync(sqlite: Database, prefix: string): void {
  if (!prefix) return;
  const upperBound = nextPrefixUpperBound(prefix);
  if (upperBound !== null) {
    const mappedRows = sqlite
      .query<SearchFtsRowidMapRow, [string, string]>(
        "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE entity_key >= ? AND entity_key < ?",
      )
      .all(prefix, upperBound);
    deleteSearchFtsByMappedRows(sqlite, mappedRows);
    sqlite
      .query("DELETE FROM pending_index_jobs WHERE entity_key >= ? AND entity_key < ?")
      .run(prefix, upperBound);
    sqlite
      .query("DELETE FROM search_index WHERE entity_key >= ? AND entity_key < ?")
      .run(prefix, upperBound);
    return;
  }
  const escaped = escapeSqlLike(prefix);
  const mappedRows = sqlite
    .query<SearchFtsRowidMapRow, [string]>(
      "SELECT entity_key, fts_rowid FROM search_fts_rowid_map WHERE entity_key LIKE ? ESCAPE '\\'",
    )
    .all(`${escaped}%`);
  deleteSearchFtsByMappedRows(sqlite, mappedRows);
  sqlite
    .query("DELETE FROM pending_index_jobs WHERE entity_key LIKE ? ESCAPE '\\'")
    .run(`${escaped}%`);
  sqlite.query("DELETE FROM search_index WHERE entity_key LIKE ? ESCAPE '\\'").run(`${escaped}%`);
}

interface SearchFtsBackfillRow {
  readonly rowid: number;
  readonly entity_key: string;
  readonly workspace_id: string;
  readonly entity_type: string;
  readonly entity_id: string;
  readonly scope_root_id: string;
  readonly space_id: string;
  readonly entity_subtype: string | null;
  readonly title: string;
  readonly body: string;
  readonly tokens: string;
}

const FTS_TOKENIZER_BACKFILL_BATCH_SIZE = 200;

/**
 * Checks the persisted FTS tokenizer version (stored outside frozen Drizzle migrations) and
 * incrementally refreshes `search_fts.tokens` only for rows whose output changed (e.g. Emoji).
 */
export function ensureSearchFtsTokenizerVersionSync(sqlite: Database): number {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS search_fts_meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);",
  );
  const current = sqlite
    .query<{ value: string }, []>("SELECT value FROM search_fts_meta WHERE key = 'tokenizer_version'")
    .get();
  if (Number(current?.value ?? 0) >= FTS_TOKENIZER_VERSION) {
    return 0;
  }

  let updated = 0;
  const hasAny = sqlite.query<{ ok: number }, []>("SELECT 1 AS ok FROM search_fts LIMIT 1").get();
  if (hasAny) {
    let lastRowid = 0;
    const selectBatch = sqlite.prepare<SearchFtsBackfillRow, [number, number]>(
      `SELECT rowid, entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id,
              entity_subtype, title, body, tokens
       FROM search_fts
       WHERE rowid > ?
       ORDER BY rowid ASC
       LIMIT ?`,
    );
    const deleteStmt = sqlite.prepare("DELETE FROM search_fts WHERE rowid = ?");
    const insertStmt = sqlite.prepare(
      `INSERT INTO search_fts (
         entity_key, workspace_id, entity_type, entity_id, scope_root_id, space_id,
         entity_subtype, title, body, tokens
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const mapStmt = sqlite.prepare(
      `INSERT INTO search_fts_rowid_map (
         entity_key, fts_rowid, workspace_id, entity_type, entity_id, scope_root_id
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(entity_key) DO UPDATE SET fts_rowid = excluded.fts_rowid`,
    );
    try {
      for (;;) {
        const rows = selectBatch.all(lastRowid, FTS_TOKENIZER_BACKFILL_BATCH_SIZE);
        if (rows.length === 0) break;
        const maxRowidInBatch = rows[rows.length - 1]?.rowid ?? lastRowid;
        lastRowid = maxRowidInBatch;
        const changed: Array<{ readonly row: SearchFtsBackfillRow; readonly nextTokens: string }> = [];
        for (const row of rows) {
          const nextTokens = tokenizeForFtsIndex(`${row.title} ${row.body}`);
          if (nextTokens !== row.tokens) {
            changed.push({ row, nextTokens });
          }
        }
        if (changed.length === 0) continue;
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          for (const item of changed) {
            const { row, nextTokens } = item;
            deleteStmt.run(row.rowid);
            const res = insertStmt.run(
              row.entity_key,
              row.workspace_id,
              row.entity_type,
              row.entity_id,
              row.scope_root_id,
              row.space_id,
              row.entity_subtype,
              row.title,
              row.body,
              nextTokens,
            );
            mapStmt.run(
              row.entity_key,
              Number(res.lastInsertRowid),
              row.workspace_id,
              row.entity_type,
              row.entity_id,
              row.scope_root_id,
            );
            updated += 1;
          }
          sqlite.exec("COMMIT");
        } catch (err) {
          sqlite.exec("ROLLBACK");
          throw err;
        }
      }
    } finally {
      selectBatch.finalize();
      deleteStmt.finalize();
      insertStmt.finalize();
      mapStmt.finalize();
    }
  }

  sqlite
    .query("INSERT OR REPLACE INTO search_fts_meta (key, value) VALUES ('tokenizer_version', ?)")
    .run(String(FTS_TOKENIZER_VERSION));
  return updated;
}
