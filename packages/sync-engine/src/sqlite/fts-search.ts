import { asDocumentId, asSpaceId, type DocumentId } from "@inkade/core";
import type {
  SqliteExecutor,
  SyncSearchDocInput,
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
  splitSqliteUtf8SafeChunks,
} from "./tx.ts";

const DEFAULT_SEARCH_LIMIT = 20;
const DEFAULT_MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const SQLITE_IN_CHUNK_SIZE = 500;

interface FtsSearchRow {
  readonly doc_id: string;
  readonly space_id: string;
  readonly updated_at: string;
  readonly rank: number;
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

async function resolveLastInsertRowid(
  executor: SqliteExecutor,
  insertRes: { readonly lastInsertRowid?: number | bigint | undefined },
): Promise<number> {
  if (insertRes.lastInsertRowid !== undefined && insertRes.lastInsertRowid !== null) {
    return Number(insertRes.lastInsertRowid);
  }
  const fallback = await executor.get<{ readonly rid: number | bigint }>(
    "SELECT last_insert_rowid() AS rid",
  );
  return Number(fallback?.rid ?? 0);
}

export async function upsertSqliteFtsDocumentRow(
  executor: SqliteExecutor,
  doc: SyncSearchDocInput,
): Promise<void> {
  const existing = await executor.get<{ readonly fts_rowid: number | bigint }>(
    "SELECT fts_rowid FROM local_replica_fts_rowid_map WHERE doc_id = ?",
    [doc.id],
  );
  if (existing) {
    await executor.run("DELETE FROM local_replica_fts WHERE rowid = ?", [
      Number(existing.fts_rowid),
    ]);
  }
  const insertRes = await executor.run(
    `INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      doc.id,
      doc.spaceId,
      doc.updatedAt,
      augmentTextForSqliteFts(doc.title),
      augmentTextForSqliteFts(doc.tags.join(" ")),
      augmentTextForSqliteFts(doc.contentText),
    ],
  );
  const ftsRowid = await resolveLastInsertRowid(executor, insertRes);
  await executor.run(
    `INSERT INTO local_replica_fts_rowid_map (doc_id, fts_rowid)
     VALUES (?, ?)
     ON CONFLICT(doc_id) DO UPDATE SET fts_rowid = excluded.fts_rowid`,
    [doc.id, ftsRowid],
  );
}

export async function deleteSqliteFtsDocumentRows(
  executor: SqliteExecutor,
  docIds: readonly string[],
): Promise<void> {
  if (docIds.length === 0) return;
  for (let i = 0; i < docIds.length; i += SQLITE_IN_CHUNK_SIZE) {
    const chunk = docIds.slice(i, i + SQLITE_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    const mapped = await executor.all<{ readonly doc_id: string; readonly fts_rowid: number | bigint }>(
      `SELECT doc_id, fts_rowid FROM local_replica_fts_rowid_map WHERE doc_id IN (${placeholders})`,
      chunk,
    );
    for (const row of mapped) {
      await executor.run("DELETE FROM local_replica_fts WHERE rowid = ?", [
        Number(row.fts_rowid),
      ]);
    }
    if (mapped.length > 0) {
      await executor.run(
        `DELETE FROM local_replica_fts_rowid_map WHERE doc_id IN (${placeholders})`,
        chunk,
      );
    }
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
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      for (const doc of docs) {
        await upsertSqliteFtsDocumentRow(tx, doc);
      }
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
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      await tx.run("DELETE FROM local_replica_fts");
      await tx.run("DELETE FROM local_replica_fts_rowid_map");
      for (const doc of docs) {
        await upsertSqliteFtsDocumentRow(tx, doc);
      }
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
      await tx.run("DELETE FROM local_replica_fts");
      await tx.run("DELETE FROM local_replica_fts_rowid_map");
      for (const row of rows) {
        const insertRes = await tx.run(
          `INSERT INTO local_replica_fts (doc_id, space_id, updated_at, title, tags, body)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [row.doc_id, row.space_id, row.updated_at, row.title, row.tags, row.body],
        );
        const ftsRowid = await resolveLastInsertRowid(tx, insertRes);
        await tx.run(
          `INSERT INTO local_replica_fts_rowid_map (doc_id, fts_rowid)
           VALUES (?, ?)
           ON CONFLICT(doc_id) DO UPDATE SET fts_rowid = excluded.fts_rowid`,
          [row.doc_id, ftsRowid],
        );
      }
    });
  }

  async clear(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      await tx.run("DELETE FROM local_replica_fts");
      await tx.run("DELETE FROM local_replica_fts_rowid_map");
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
