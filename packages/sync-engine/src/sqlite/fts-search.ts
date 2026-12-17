import {
  asDocumentId,
  asSpaceId,
  stripTagPrefix,
  type DocumentId,
  type DocumentKind,
} from "@inkade/core";
import type {
  SqliteBatchStatement,
  SqliteExecutor,
  SyncSearchDocInput,
  SyncSearchEnrichedHit,
  SyncSearchEnrichedQueryOptions,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "../types/index.ts";
import { augmentTextForSqliteFts, buildSqliteFtsQueryPlan } from "./fts-tokenizer.ts";
import { ensureSqliteSyncSchema } from "./schema.ts";
import {
  createSqliteAbortError,
  isSqlitePlainRecord,
  parseJsonUnknown,
  runInSqliteTransaction,
  runSqliteBatchInTx,
  splitSqliteUtf8SafeChunks,
} from "./tx.ts";

const DEFAULT_SEARCH_LIMIT = 20;
const DEFAULT_MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const SQLITE_IN_CHUNK_SIZE = 500;
const FTS_EXCERPT_FALLBACK_MAX_CHARS = 240;

interface FtsSearchRow {
  readonly doc_id: string;
  readonly space_id: string;
  readonly updated_at: string;
  readonly rank: number;
}

interface FtsEnrichedSearchRow {
  readonly doc_id: string;
  readonly space_id: string | null;
  readonly updated_at: string;
  readonly title: string | null;
  readonly kind: string | null;
  readonly summary: string | null;
  readonly data_json: string;
  readonly rank: number;
}

interface FtsRowidMapRow {
  readonly doc_id: string;
  readonly fts_rowid: number | bigint;
}

interface FtsExportRow {
  readonly doc_id: string;
  readonly space_id: string;
  readonly updated_at: string;
  readonly title: string;
  readonly tags: string;
  readonly body: string;
}

interface FtsStatsRow {
  readonly doc_count: number;
  readonly text_bytes: number;
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw createSqliteAbortError();
  }
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function readStringArray(record: Record<string, unknown>, key: string): readonly string[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function parseDataRecord(rawJson: string): Record<string, unknown> {
  if (!rawJson) return {};
  try {
    const parsed = parseJsonUnknown(rawJson);
    return isSqlitePlainRecord(parsed) ? parsed : {};
  } catch {
    // intentional-fallback: corrupt data_json on a single row still surfaces indexed entity columns.
    return {};
  }
}

function resolveDocumentKind(rawKind: string | null, data: Record<string, unknown>): DocumentKind {
  const candidate = rawKind ?? readOptionalString(data, "kind");
  if (candidate === "outline" || candidate === "article" || candidate === "clip") {
    return candidate;
  }
  return "article";
}

function resolveDocumentExcerpt(
  summaryCol: string | null,
  data: Record<string, unknown>,
): string {
  const explicit =
    readOptionalString(data, "excerpt") ??
    summaryCol ??
    readOptionalString(data, "summary");
  if (explicit !== null) return explicit;
  const body =
    readOptionalString(data, "contentText") ??
    readOptionalString(data, "contentMarkdown") ??
    "";
  return body.slice(0, FTS_EXCERPT_FALLBACK_MAX_CHARS);
}

/**
 * Builds parameterized FTS rowid lookup statements in chunks respecting SQLite bind limits.
 */
export function buildSqliteFtsRowidLookupStatements(docIds: readonly string[]): SqliteBatchStatement[] {
  if (docIds.length === 0) return [];
  const stmts: SqliteBatchStatement[] = [];
  for (let i = 0; i < docIds.length; i += SQLITE_IN_CHUNK_SIZE) {
    const chunk = docIds.slice(i, i + SQLITE_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push({
      kind: "all",
      sql: `SELECT doc_id, fts_rowid FROM local_replica_fts_rowid_map WHERE doc_id IN (${placeholders})`,
      params: chunk,
    });
  }
  return stmts;
}

/**
 * Builds parameterized statements deleting FTS rows by integer `rowid` plus their rowid-map rows.
 */
export function buildSqliteFtsDeleteStatementsForMappedRows(
  mappedRows: readonly FtsRowidMapRow[],
): SqliteBatchStatement[] {
  if (mappedRows.length === 0) return [];
  const stmts: SqliteBatchStatement[] = [];
  for (const row of mappedRows) {
    stmts.push({
      kind: "run",
      sql: "DELETE FROM local_replica_fts WHERE rowid = ?",
      params: [Number(row.fts_rowid)],
    });
  }
  for (let i = 0; i < mappedRows.length; i += SQLITE_IN_CHUNK_SIZE) {
    const chunk = mappedRows.slice(i, i + SQLITE_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push({
      kind: "run",
      sql: `DELETE FROM local_replica_fts_rowid_map WHERE doc_id IN (${placeholders})`,
      params: chunk.map((row) => row.doc_id),
    });
  }
  return stmts;
}

/**
 * Builds parameterized FTS upsert statements for a single document using `last_insert_rowid()`
 * so multi-document batches complete in a single transaction round-trip.
 */
export function buildSqliteFtsUpsertStatements(
  doc: SyncSearchDocInput,
  existingFtsRowid?: number | bigint | null,
): SqliteBatchStatement[] {
  const stmts: SqliteBatchStatement[] = [];
  if (existingFtsRowid !== undefined && existingFtsRowid !== null) {
    stmts.push({
      kind: "run",
      sql: "DELETE FROM local_replica_fts WHERE rowid = ?",
      params: [Number(existingFtsRowid)],
    });
  }
  stmts.push(
    {
      kind: "run",
      sql: `INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body)
            VALUES (?, ?, ?, ?, ?, ?)`,
      params: [
        doc.id,
        doc.spaceId,
        doc.updatedAt,
        augmentTextForSqliteFts(doc.title),
        augmentTextForSqliteFts(doc.tags.join(" ")),
        augmentTextForSqliteFts(doc.contentText),
      ],
    },
    {
      kind: "run",
      sql: `INSERT INTO local_replica_fts_rowid_map (doc_id, fts_rowid)
            VALUES (?, last_insert_rowid())
            ON CONFLICT(doc_id) DO UPDATE SET fts_rowid = excluded.fts_rowid`,
      params: [doc.id],
    },
  );
  return stmts;
}

async function fetchSqliteFtsRowids(
  executor: SqliteExecutor,
  docIds: readonly string[],
): Promise<readonly FtsRowidMapRow[]> {
  if (docIds.length === 0) return [];
  const lookupStmts = buildSqliteFtsRowidLookupStatements(docIds);
  if (lookupStmts.length === 1 && lookupStmts[0]) {
    return executor.all<FtsRowidMapRow>(lookupStmts[0].sql, lookupStmts[0].params);
  }
  const results = await runSqliteBatchInTx(executor, lookupStmts);
  const rows: FtsRowidMapRow[] = [];
  for (const res of results) {
    for (const raw of res.rows ?? []) {
      const docId = raw["doc_id"];
      const ftsRowid = raw["fts_rowid"];
      if (typeof docId === "string" && (typeof ftsRowid === "number" || typeof ftsRowid === "bigint")) {
        rows.push({ doc_id: docId, fts_rowid: ftsRowid });
      }
    }
  }
  return rows;
}

function deduplicateDocsById(docs: readonly SyncSearchDocInput[]): SyncSearchDocInput[] {
  const byId = new Map<DocumentId, SyncSearchDocInput>();
  for (const doc of docs) {
    byId.set(doc.id, doc);
  }
  return [...byId.values()];
}

export async function deleteSqliteFtsDocumentRows(
  executor: SqliteExecutor,
  docIds: readonly string[],
): Promise<void> {
  if (docIds.length === 0) return;
  const mapped = await fetchSqliteFtsRowids(executor, docIds);
  const stmts = buildSqliteFtsDeleteStatementsForMappedRows(mapped);
  if (stmts.length > 0) {
    await runSqliteBatchInTx(executor, stmts);
  }
}

/**
 * Native SQLite FTS5 implementation of `SyncSearchIndex` backed by `local_replica_fts`
 * with `bm25(local_replica_fts, 0.0, 0.0, 0.0, 4.0, 2.0, 1.0)` ranking.
 */
export class SqliteFtsSearchIndex implements SyncSearchIndex {
  constructor(private readonly executor: SqliteExecutor) {}

  async upsertDocuments(docs: readonly SyncSearchDocInput[]): Promise<void> {
    if (docs.length === 0) return;
    const deduped = deduplicateDocsById(docs);
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      const mapped = await fetchSqliteFtsRowids(
        tx,
        deduped.map((doc) => doc.id),
      );
      const rowidByDocId = new Map<string, number | bigint>();
      for (const row of mapped) {
        rowidByDocId.set(row.doc_id, row.fts_rowid);
      }
      const stmts: SqliteBatchStatement[] = [];
      for (const doc of deduped) {
        stmts.push(...buildSqliteFtsUpsertStatements(doc, rowidByDocId.get(doc.id)));
      }
      await runSqliteBatchInTx(tx, stmts);
    });
  }

  async removeDocuments(docIds: readonly DocumentId[]): Promise<void> {
    if (docIds.length === 0) return;
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      await deleteSqliteFtsDocumentRows(tx, docIds);
    });
  }

  async replaceAll(docs: readonly SyncSearchDocInput[]): Promise<void> {
    const deduped = deduplicateDocsById(docs);
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      const stmts: SqliteBatchStatement[] = [
        { kind: "run", sql: "DELETE FROM local_replica_fts" },
        { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
      ];
      for (const doc of deduped) {
        stmts.push(...buildSqliteFtsUpsertStatements(doc));
      }
      await runSqliteBatchInTx(tx, stmts);
    });
  }

  async search(query: string, options?: SyncSearchQueryOptions): Promise<SyncSearchHit[]> {
    assertNotAborted(options?.signal);
    await ensureSqliteSyncSchema(this.executor);
    assertNotAborted(options?.signal);

    if (options?.spaceIds !== undefined && options.spaceIds.length === 0) {
      return [];
    }

    const limit = Math.max(0, Math.floor(options?.limit ?? DEFAULT_SEARCH_LIMIT));
    if (limit === 0) {
      return [];
    }

    const plan = buildSqliteFtsQueryPlan(query);
    if (!plan) {
      return [];
    }

    const whereClauses: string[] = ["local_replica_fts MATCH ?"];
    const params: unknown[] = [plan.matchExpr];

    if (options?.spaceIds !== undefined && options.spaceIds.length > 0) {
      const placeholders = options.spaceIds.map(() => "?").join(", ");
      whereClauses.push(`space_id IN (${placeholders})`);
      params.push(...options.spaceIds);
    }

    params.push(limit);

    const rows = await this.executor.all<FtsSearchRow>(
      `SELECT doc_id, space_id, updated_at,
              bm25(local_replica_fts, 0.0, 0.0, 0.0, 4.0, 2.0, 1.0) AS rank
       FROM local_replica_fts
       WHERE ${whereClauses.join(" AND ")}
       ORDER BY rank ASC
       LIMIT ?`,
      params,
    );

    assertNotAborted(options?.signal);

    return rows.map((row) => ({
      id: asDocumentId(row.doc_id),
      spaceId: asSpaceId(row.space_id),
      updatedAt: row.updated_at,
      score: Math.abs(Number(row.rank)),
      terms: plan.terms,
    }));
  }

  /**
   * Executes a single-SQL FTS5 + `local_replica_entities` JOIN returning rich display metadata
   * projected exclusively from entity hot columns and `data_json` (never from tokenized FTS text).
   */
  async searchEnriched(
    query: string,
    options?: SyncSearchEnrichedQueryOptions,
  ): Promise<SyncSearchEnrichedHit[]> {
    assertNotAborted(options?.signal);
    await ensureSqliteSyncSchema(this.executor);
    assertNotAborted(options?.signal);

    if (options?.spaceIds !== undefined && options.spaceIds.length === 0) {
      return [];
    }

    const limit = Math.max(0, Math.floor(options?.limit ?? DEFAULT_SEARCH_LIMIT));
    if (limit === 0) {
      return [];
    }

    const plan = buildSqliteFtsQueryPlan(query);
    if (!plan) {
      return [];
    }

    const whereClauses: string[] = [
      "local_replica_fts MATCH ?",
      "e.trashed_at IS NULL",
      "COALESCE(e.visibility, 'user') != 'system_hidden'",
    ];
    const params: unknown[] = [plan.matchExpr];

    if (options?.spaceIds !== undefined && options.spaceIds.length > 0) {
      const placeholders = options.spaceIds.map(() => "?").join(", ");
      whereClauses.push(`e.space_id IN (${placeholders})`);
      params.push(...options.spaceIds);
    }

    if (options?.kind !== undefined) {
      whereClauses.push("e.kind = ?");
      params.push(options.kind);
    }

    if (options?.tag !== undefined) {
      const normalizedTag = stripTagPrefix(options.tag).trim().toLowerCase();
      if (normalizedTag.length > 0) {
        whereClauses.push(
          `EXISTS (
            SELECT 1 FROM local_replica_tags lrt
            WHERE lrt.entity_type = e.entity_type
              AND lrt.entity_id = e.entity_id
              AND (LOWER(lrt.tag_key) = ? OR (LOWER(lrt.tag_key) >= ? AND LOWER(lrt.tag_key) < ?))
          )`,
        );
        params.push(normalizedTag, `${normalizedTag}/`, `${normalizedTag}0`);
      }
    }

    params.push(limit);

    const rows = await this.executor.all<FtsEnrichedSearchRow>(
      `SELECT local_replica_fts.doc_id, e.space_id, e.updated_at, e.title, e.kind, e.summary, e.data_json,
              bm25(local_replica_fts, 0.0, 0.0, 0.0, 4.0, 2.0, 1.0) AS rank
       FROM local_replica_fts
       JOIN local_replica_entities e ON e.entity_key = ('document:' || local_replica_fts.doc_id)
       WHERE ${whereClauses.join(" AND ")}
       ORDER BY rank ASC
       LIMIT ?`,
      params,
    );

    assertNotAborted(options?.signal);

    return rows.map((row) => {
      const data = parseDataRecord(row.data_json);
      return {
        id: asDocumentId(row.doc_id),
        spaceId: asSpaceId(row.space_id ?? readOptionalString(data, "spaceId") ?? "spc_unknown"),
        updatedAt: row.updated_at || readOptionalString(data, "updatedAt") || "",
        score: Math.abs(Number(row.rank)),
        terms: plan.terms,
        title: readOptionalString(data, "title") ?? row.title ?? "",
        slug: readOptionalString(data, "slug") ?? "",
        kind: resolveDocumentKind(row.kind, data),
        excerpt: resolveDocumentExcerpt(row.summary, data),
        tags: readStringArray(data, "tags"),
      };
    });
  }

  async exportChunks(maxChunkBytes = DEFAULT_MAX_CHUNK_BYTES): Promise<readonly string[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<FtsExportRow>(
      "SELECT doc_id, space_id, updated_at, title, tags, body FROM local_replica_fts ORDER BY doc_id ASC",
    );
    const json = JSON.stringify({ version: 1, rows });
    return splitSqliteUtf8SafeChunks(json, maxChunkBytes);
  }

  async importChunks(chunks: readonly string[]): Promise<void> {
    if (chunks.length === 0) {
      throw new Error("Cannot import empty SQLite FTS chunks");
    }
    const json = chunks.join("");
    const parsed = parseJsonUnknown(json);
    if (!isSqlitePlainRecord(parsed) || !Array.isArray(parsed["rows"])) {
      throw new Error("Invalid SQLite FTS snapshot chunk payload");
    }

    const rows: FtsExportRow[] = [];
    for (const rawRow of parsed["rows"]) {
      if (!isSqlitePlainRecord(rawRow)) continue;
      if (
        typeof rawRow["doc_id"] !== "string" ||
        typeof rawRow["space_id"] !== "string" ||
        typeof rawRow["updated_at"] !== "string" ||
        typeof rawRow["title"] !== "string" ||
        typeof rawRow["tags"] !== "string" ||
        typeof rawRow["body"] !== "string"
      ) {
        continue;
      }
      rows.push({
        doc_id: rawRow["doc_id"],
        space_id: rawRow["space_id"],
        updated_at: rawRow["updated_at"],
        title: rawRow["title"],
        tags: rawRow["tags"],
        body: rawRow["body"],
      });
    }

    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      const stmts: SqliteBatchStatement[] = [
        { kind: "run", sql: "DELETE FROM local_replica_fts" },
        { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
      ];
      for (const row of rows) {
        stmts.push(
          {
            kind: "run",
            sql: `INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body)
                  VALUES (?, ?, ?, ?, ?, ?)`,
            params: [row.doc_id, row.space_id, row.updated_at, row.title, row.tags, row.body],
          },
          {
            kind: "run",
            sql: `INSERT INTO local_replica_fts_rowid_map (doc_id, fts_rowid)
                  VALUES (?, last_insert_rowid())
                  ON CONFLICT(doc_id) DO UPDATE SET fts_rowid = excluded.fts_rowid`,
            params: [row.doc_id],
          },
        );
      }
      await runSqliteBatchInTx(tx, stmts);
    });
  }

  async clear(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      await runSqliteBatchInTx(tx, [
        { kind: "run", sql: "DELETE FROM local_replica_fts" },
        { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
      ]);
    });
  }

  async getStats(): Promise<{ readonly docCount: number; readonly estimatedBytes: number }> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<FtsStatsRow>(
      `SELECT COUNT(*) AS doc_count,
              COALESCE(SUM(LENGTH(title) + LENGTH(tags) + LENGTH(body)), 0) AS text_bytes
       FROM local_replica_fts`,
    );
    return {
      docCount: Number(row?.doc_count ?? 0),
      estimatedBytes: Number(row?.text_bytes ?? 0),
    };
  }
}
