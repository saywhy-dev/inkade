import {
  asDocumentId,
  asSpaceId,
  computeSyncEntityChecksum,
  type DocumentId,
  type SpaceId,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import type {
  EntityDeleteRef,
  LocalReplicaStore,
  ReplicaSyncMeta,
  SqliteExecutor,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types.ts";
import { deleteSqliteFtsDocumentRows, upsertSqliteFtsDocumentRow } from "./fts-search.ts";
import { ensureSqliteSyncSchema, resetReplicaZoneSchema } from "./schema.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

interface ReplicaEntityRow {
  readonly entity_key: string;
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly space_id: string | null;
  readonly document_id: string | null;
  readonly sync_seq: number;
  readonly version: number | null;
  readonly updated_at: string;
  readonly data_json: string;
  readonly oversize: number;
  readonly content_sha256: string | null;
  readonly byte_size: number | null;
}

interface ReplicaVersionRow {
  readonly sync_seq: number;
  readonly version: number | null;
}

interface ReplicaChecksumRow {
  readonly entity_type: SyncEntityType;
  readonly entity_id: string;
  readonly sync_seq: number;
}

interface SearchChunkRow {
  readonly generation: string;
  readonly seq: number;
  readonly chunk_index: number;
  readonly total_chunks: number;
  readonly data: string;
}

const DEFAULT_REPLICA_META: ReplicaSyncMeta = {
  key: "primary",
  syncEpoch: null,
  lastSeq: 0,
  scopeHash: null,
  bootstrapComplete: false,
  bootstrapPhase: "idle",
  bootstrapStartSeq: null,
  bootstrapCursor: null,
  lastChecksumAt: null,
  lastPullAt: null,
  lastPushAt: null,
  serverInstanceId: null,
};

function makeEntityKey(entityType: SyncEntityType, entityId: string): string {
  return `${entityType}:${entityId}`;
}

function mapReplicaEntityRow<T>(row: ReplicaEntityRow): StoredSyncEntity<T> {
  return {
    key: row.entity_key,
    entityType: row.entity_type,
    entityId: row.entity_id,
    spaceId: row.space_id !== null ? asSpaceId(row.space_id) : null,
    documentId: row.document_id !== null ? asDocumentId(row.document_id) : null,
    syncSeq: Number(row.sync_seq),
    version: row.version !== null ? Number(row.version) : null,
    updatedAt: row.updated_at,
    data: parseJsonUnknown(row.data_json) as T,
    ...(row.oversize !== 0 ? { oversize: true } : {}),
    ...(row.content_sha256 !== null ? { contentSha256: row.content_sha256 } : {}),
    ...(row.byte_size !== null ? { byteSize: Number(row.byte_size) } : {}),
  };
}

function isStaleIncomingEntity(
  existing: { readonly version: number | null; readonly syncSeq: number },
  incoming: StoredSyncEntity,
): boolean {
  if (existing.version !== null && incoming.version !== null) {
    if (incoming.version < existing.version) {
      return true;
    }
    if (incoming.version === existing.version && incoming.syncSeq < existing.syncSeq) {
      return true;
    }
    return false;
  }
  return incoming.syncSeq < existing.syncSeq;
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" ? val : null;
}

function readStringArrayField(record: Record<string, unknown>, key: string): string[] {
  const val = record[key];
  if (!Array.isArray(val)) return [];
  return val.filter((item): item is string => typeof item === "string");
}

function extractDocumentFtsPayload(entry: StoredSyncEntity): SyncSearchDocInput | null {
  if (!isSqlitePlainRecord(entry.data)) {
    return null;
  }
  const data = entry.data;
  const trashedAt = readStringField(data, "trashedAt");
  const visibility = readStringField(data, "visibility");
  if (trashedAt !== null || visibility === "system_hidden") {
    return null;
  }

  const spaceIdRaw = entry.spaceId ?? readStringField(data, "spaceId") ?? "";
  const title = readStringField(data, "title") ?? "";
  const contentText =
    readStringField(data, "contentText") ??
    readStringField(data, "contentMarkdown") ??
    readStringField(data, "excerpt") ??
    "";
  const tags = readStringArrayField(data, "tags");
  const updatedAt = entry.updatedAt || readStringField(data, "updatedAt") || "";

  return {
    id: asDocumentId(entry.entityId),
    spaceId: asSpaceId(spaceIdRaw || "spc_unknown"),
    title,
    contentText,
    tags,
    updatedAt,
  };
}

/**
 * Replica Zone SQLite store implementing `LocalReplicaStore` with monotonic version guards,
 * cascade deletion, checksum bucket parity with server, and live `local_replica_fts` syncing.
 */
export class SqliteReplicaStore implements LocalReplicaStore {
  readonly namespace: string;

  constructor(
    private readonly executor: SqliteExecutor,
    namespace = "default",
  ) {
    this.namespace = namespace;
  }

  async getMeta(): Promise<ReplicaSyncMeta | null> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<{ readonly meta_json: string }>(
      "SELECT meta_json FROM local_replica_meta WHERE key = 'primary'",
    );
    if (!row) return null;
    const parsed = parseJsonUnknown(row.meta_json);
    if (!isSqlitePlainRecord(parsed)) return null;
    return parsed as unknown as ReplicaSyncMeta;
  }

  async putMeta(meta: ReplicaSyncMeta): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await this.executor.run(
      `INSERT INTO local_replica_meta (key, meta_json)
       VALUES ('primary', ?)
       ON CONFLICT(key) DO UPDATE SET meta_json = excluded.meta_json`,
      [JSON.stringify({ ...meta, key: "primary" })],
    );
  }

  async getEntity<T = unknown>(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<StoredSyncEntity<T> | null> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<ReplicaEntityRow>(
      `SELECT entity_key, entity_type, entity_id, space_id, document_id, sync_seq,
              version, updated_at, data_json, oversize, content_sha256, byte_size
       FROM local_replica_entities
       WHERE entity_key = ?`,
      [makeEntityKey(entityType, entityId)],
    );
    return row ? mapReplicaEntityRow<T>(row) : null;
  }

  async listEntities<T = unknown>(
    entityType: SyncEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly documentId?: DocumentId | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]> {
    await ensureSqliteSyncSchema(this.executor);
    const clauses: string[] = ["entity_type = ?"];
    const params: unknown[] = [entityType];

    if (filter?.spaceId !== undefined) {
      clauses.push("space_id = ?");
      params.push(filter.spaceId);
    }
    if (filter?.documentId !== undefined) {
      clauses.push("document_id = ?");
      params.push(filter.documentId);
    }

    const rows = await this.executor.all<ReplicaEntityRow>(
      `SELECT entity_key, entity_type, entity_id, space_id, document_id, sync_seq,
              version, updated_at, data_json, oversize, content_sha256, byte_size
       FROM local_replica_entities
       WHERE ${clauses.join(" AND ")}
       ORDER BY sync_seq ASC, entity_id ASC`,
      params,
    );
    return rows.map((row) => mapReplicaEntityRow<T>(row));
  }

  async listAllEntities(): Promise<StoredSyncEntity[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<ReplicaEntityRow>(
      `SELECT entity_key, entity_type, entity_id, space_id, document_id, sync_seq,
              version, updated_at, data_json, oversize, content_sha256, byte_size
       FROM local_replica_entities
       ORDER BY sync_seq ASC, entity_key ASC`,
    );
    return rows.map((row) => mapReplicaEntityRow(row));
  }

  async applyEntriesMonotonic(
    entries: readonly StoredSyncEntity[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }> {
    await ensureSqliteSyncSchema(this.executor);

    return runInSqliteTransaction(this.executor, async () => {
      let appliedCount = 0;
      let skippedStaleCount = 0;

      for (const entry of entries) {
        const entityKey = makeEntityKey(entry.entityType, entry.entityId);
        const existingRow = await this.executor.get<ReplicaVersionRow>(
          "SELECT sync_seq, version FROM local_replica_entities WHERE entity_key = ?",
          [entityKey],
        );

        if (
          existingRow &&
          isStaleIncomingEntity(
            {
              version: existingRow.version !== null ? Number(existingRow.version) : null,
              syncSeq: Number(existingRow.sync_seq),
            },
            entry,
          )
        ) {
          skippedStaleCount += 1;
          continue;
        }

        await this.executor.run(
          `INSERT INTO local_replica_entities (
             entity_key, entity_type, entity_id, space_id, document_id, sync_seq,
             version, updated_at, data_json, oversize, content_sha256, byte_size
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(entity_key) DO UPDATE SET
             entity_type = excluded.entity_type,
             entity_id = excluded.entity_id,
             space_id = excluded.space_id,
             document_id = excluded.document_id,
             sync_seq = excluded.sync_seq,
             version = excluded.version,
             updated_at = excluded.updated_at,
             data_json = excluded.data_json,
             oversize = excluded.oversize,
             content_sha256 = excluded.content_sha256,
             byte_size = excluded.byte_size`,
          [
            entityKey,
            entry.entityType,
            entry.entityId,
            entry.spaceId,
            entry.documentId,
            entry.syncSeq,
            entry.version,
            entry.updatedAt,
            JSON.stringify(entry.data),
            entry.oversize === true ? 1 : 0,
            entry.contentSha256 ?? null,
            entry.byteSize ?? null,
          ],
        );

        if (entry.entityType === "document") {
          const ftsDoc = extractDocumentFtsPayload(entry);
          if (ftsDoc) {
            await upsertSqliteFtsDocumentRow(this.executor, ftsDoc);
          } else {
            await deleteSqliteFtsDocumentRows(this.executor, [entry.entityId]);
          }
        }

        appliedCount += 1;
      }

      if (deletes && deletes.length > 0) {
        for (const del of deletes) {
          await this.deleteEntityInTx(del.entityType, del.entityId);
        }
      }

      if (metaUpdate) {
        const existingMetaRow = await this.executor.get<{ readonly meta_json: string }>(
          "SELECT meta_json FROM local_replica_meta WHERE key = 'primary'",
        );
        const existingMeta = existingMetaRow
          ? (parseJsonUnknown(existingMetaRow.meta_json) as ReplicaSyncMeta)
          : DEFAULT_REPLICA_META;
        const merged: ReplicaSyncMeta = {
          ...existingMeta,
          ...metaUpdate,
          key: "primary",
        };
        await this.executor.run(
          `INSERT INTO local_replica_meta (key, meta_json)
           VALUES ('primary', ?)
           ON CONFLICT(key) DO UPDATE SET meta_json = excluded.meta_json`,
          [JSON.stringify(merged)],
        );
      }

      return { appliedCount, skippedStaleCount };
    });
  }

  private async deleteEntityInTx(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<void> {
    if (entityType === "document") {
      await deleteSqliteFtsDocumentRows(this.executor, [entityId]);
      await this.executor.run(
        "DELETE FROM local_replica_entities WHERE entity_key = ? OR document_id = ?",
        [makeEntityKey("document", entityId), entityId],
      );
      return;
    }

    if (entityType === "space") {
      await this.executor.run(
        `DELETE FROM local_replica_fts
         WHERE space_id = ?
            OR doc_id IN (
              SELECT entity_id FROM local_replica_entities
              WHERE entity_type = 'document' AND space_id = ?
            )`,
        [entityId, entityId],
      );
      await this.executor.run(
        "DELETE FROM local_replica_entities WHERE entity_key = ? OR space_id = ?",
        [makeEntityKey("space", entityId), entityId],
      );
      return;
    }

    await this.executor.run(
      "DELETE FROM local_replica_entities WHERE entity_key = ?",
      [makeEntityKey(entityType, entityId)],
    );
  }

  async deleteByRoot(entityType: "space" | "document", entityId: string): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, async () => {
      if (entityType === "document") {
        await deleteSqliteFtsDocumentRows(this.executor, [entityId]);
        const res = await this.executor.run(
          `DELETE FROM local_replica_entities
           WHERE (entity_type = 'document' AND entity_id = ?)
              OR document_id = ?`,
          [entityId, entityId],
        );
        return Number(res.changes ?? 0);
      }

      await this.executor.run(
        `DELETE FROM local_replica_fts
         WHERE space_id = ?
            OR doc_id IN (
              SELECT entity_id FROM local_replica_entities
              WHERE entity_type = 'document' AND space_id = ?
            )`,
        [entityId, entityId],
      );
      const res = await this.executor.run(
        `DELETE FROM local_replica_entities
         WHERE (entity_type = 'space' AND entity_id = ?)
            OR space_id = ?`,
        [entityId, entityId],
      );
      return Number(res.changes ?? 0);
    });
  }

  async deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async () => {
      if (entityType === "document") {
        await deleteSqliteFtsDocumentRows(this.executor, [entityId]);
      }
      await this.executor.run(
        "DELETE FROM local_replica_entities WHERE entity_key = ?",
        [makeEntityKey(entityType, entityId)],
      );
    });
  }

  async computeLocalBucketChecksums(
    entityTypes?: readonly SyncEntityType[],
  ): Promise<SyncChecksumBucket[]> {
    await ensureSqliteSyncSchema(this.executor);

    if (entityTypes !== undefined && entityTypes.length === 0) {
      return [];
    }

    let sql = "SELECT entity_type, entity_id, sync_seq FROM local_replica_entities";
    const params: unknown[] = [];
    if (entityTypes !== undefined && entityTypes.length > 0) {
      const placeholders = entityTypes.map(() => "?").join(", ");
      sql += ` WHERE entity_type IN (${placeholders})`;
      params.push(...entityTypes);
    }

    const rows = await this.executor.all<ReplicaChecksumRow>(sql, params);
    const buckets = new Map<
      string,
      {
        readonly entityType: SyncEntityType;
        readonly bucket: number;
        count: number;
        hashHiSum: number;
        hashLoSum: number;
      }
    >();

    for (const row of rows) {
      const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(
        row.entity_id,
        Number(row.sync_seq),
      );
      const mapKey = `${row.entity_type}:${bucket}`;
      const acc = buckets.get(mapKey);
      if (acc) {
        acc.count += 1;
        acc.hashHiSum += hashHi;
        acc.hashLoSum += hashLo;
      } else {
        buckets.set(mapKey, {
          entityType: row.entity_type,
          bucket,
          count: 1,
          hashHiSum: hashHi,
          hashLoSum: hashLo,
        });
      }
    }

    return Array.from(buckets.values()).sort((a, b) => {
      const cmp = a.entityType.localeCompare(b.entityType);
      return cmp !== 0 ? cmp : a.bucket - b.bucket;
    });
  }

  async saveSearchIndexChunks(
    generation: string,
    seq: number,
    chunks: readonly string[],
  ): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    const updatedAt = new Date().toISOString();
    const totalChunks = chunks.length;

    await runInSqliteTransaction(this.executor, async () => {
      await this.executor.run("DELETE FROM local_replica_search_chunks");
      for (let i = 0; i < totalChunks; i += 1) {
        const data = chunks[i];
        if (data === undefined) continue;
        await this.executor.run(
          `INSERT INTO local_replica_search_chunks (
             chunk_id, generation, seq, chunk_index, total_chunks, data, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [`${generation}:${i}`, generation, seq, i, totalChunks, data, updatedAt],
        );
      }
    });
  }

  async loadSearchIndexChunks(): Promise<{
    readonly generation: string;
    readonly seq: number;
    readonly chunks: readonly string[];
  } | null> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<SearchChunkRow>(
      `SELECT generation, seq, chunk_index, total_chunks, data
       FROM local_replica_search_chunks
       ORDER BY chunk_index ASC`,
    );
    const first = rows[0];
    if (!first) return null;
    const expectedTotal = Number(first.total_chunks);
    if (expectedTotal <= 0 || rows.length !== expectedTotal) {
      return null;
    }

    const chunks: string[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (
        !row ||
        Number(row.chunk_index) !== i ||
        row.generation !== first.generation ||
        Number(row.seq) !== Number(first.seq)
      ) {
        return null;
      }
      chunks.push(row.data);
    }

    return {
      generation: first.generation,
      seq: Number(first.seq),
      chunks,
    };
  }

  async clearSearchIndexChunks(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await this.executor.run("DELETE FROM local_replica_search_chunks");
  }

  async clearAll(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async () => {
      await this.executor.run("DELETE FROM local_replica_fts");
      await this.executor.run("DELETE FROM local_replica_search_chunks");
      await this.executor.run("DELETE FROM local_replica_entities");
      await this.executor.run("DELETE FROM local_replica_meta");
    });
  }

  async selfHealReset(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, () => resetReplicaZoneSchema(this.executor));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
