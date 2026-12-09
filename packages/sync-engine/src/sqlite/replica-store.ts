import type { DocumentId, SpaceId, SyncChecksumBucket, SyncEntityType } from "@inkade/core";
import type {
  EntityDeleteRef,
  LocalReplicaStore,
  ReplicaSyncMeta,
  SqliteExecutor,
  StoredSyncEntity,
} from "../types/index.ts";
import {
  collectCascadeDeleteKeys,
  resolveAppliedReplicaSyncSeq,
  shouldApplyIncomingReplicaEntity,
} from "../core/replica-consistency.ts";
import { deleteSqliteFtsDocumentRows, upsertSqliteFtsDocumentRow } from "./fts-search.ts";
import {
  aggregateSqliteChecksumBuckets,
  assembleLoadedSearchChunks,
  buildReplicaEntityUpsertParams,
  DEFAULT_REPLICA_META,
  DELETE_SPACE_FTS_SQL,
  extractDocumentFtsPayload,
  makeReplicaEntityKey,
  mapReplicaEntityRow,
  SELECT_REPLICA_ENTITY_COLUMNS,
  UPSERT_REPLICA_ENTITY_SQL,
  type ReplicaChecksumRow,
  type ReplicaEntityRow,
  type ReplicaVersionRow,
  type SearchChunkRow,
} from "./replica-mappers.ts";
import { ensureSqliteSyncSchema, resetReplicaZoneSchema } from "./schema.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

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
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
       FROM local_replica_entities
       WHERE entity_key = ?`,
      [makeReplicaEntityKey(entityType, entityId)],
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
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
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
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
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
        const entityKey = makeReplicaEntityKey(entry.entityType, entry.entityId);
        const existingRow = await this.executor.get<ReplicaVersionRow>(
          "SELECT sync_seq, version FROM local_replica_entities WHERE entity_key = ?",
          [entityKey],
        );
        const existingSnapshot = existingRow
          ? {
              version: existingRow.version !== null ? Number(existingRow.version) : null,
              syncSeq: Number(existingRow.sync_seq),
            }
          : null;

        if (!shouldApplyIncomingReplicaEntity(existingSnapshot, entry)) {
          skippedStaleCount += 1;
          continue;
        }

        const appliedSeq = resolveAppliedReplicaSyncSeq(entry, existingSnapshot);
        const normalizedEntry = appliedSeq === entry.syncSeq ? entry : { ...entry, syncSeq: appliedSeq };

        await this.executor.run(
          UPSERT_REPLICA_ENTITY_SQL,
          buildReplicaEntityUpsertParams(entityKey, normalizedEntry),
        );

        if (normalizedEntry.entityType === "document") {
          const ftsDoc = extractDocumentFtsPayload(normalizedEntry);
          if (ftsDoc) {
            await upsertSqliteFtsDocumentRow(this.executor, ftsDoc);
          } else {
            await deleteSqliteFtsDocumentRows(this.executor, [normalizedEntry.entityId]);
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

  /** Loads the full replica entity set so the shared pure cascade resolver can run unchanged. */
  private async collectDeleteKeysInTx(del: EntityDeleteRef): Promise<Set<string>> {
    const rows = await this.executor.all<ReplicaEntityRow>(
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities`,
    );
    return collectCascadeDeleteKeys(del, rows.map((row) => mapReplicaEntityRow(row)));
  }

  private async deleteKeysInTx(keys: ReadonlySet<string>): Promise<number> {
    const keyList = [...keys];
    let deleted = 0;
    for (let offset = 0; offset < keyList.length; offset += 400) {
      const chunk = keyList.slice(offset, offset + 400);
      if (chunk.length === 0) continue;
      const placeholders = chunk.map(() => "?").join(", ");
      const res = await this.executor.run(
        `DELETE FROM local_replica_entities WHERE entity_key IN (${placeholders})`,
        chunk,
      );
      deleted += Number(res.changes ?? 0);
    }
    return deleted;
  }

  private async deleteEntityInTx(
    entityType: SyncEntityType,
    entityId: string,
  ): Promise<void> {
    const keysToDelete = await this.collectDeleteKeysInTx({ entityType, entityId });
    if (entityType === "document") {
      await deleteSqliteFtsDocumentRows(this.executor, [entityId]);
    } else if (entityType === "space") {
      await this.executor.run(DELETE_SPACE_FTS_SQL, [entityId, entityId]);
    }
    await this.deleteKeysInTx(keysToDelete);
  }

  async deleteByRoot(entityType: "space" | "document", entityId: string): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, async () => {
      const keysToDelete = await this.collectDeleteKeysInTx({ entityType, entityId });
      if (entityType === "document") {
        await deleteSqliteFtsDocumentRows(this.executor, [entityId]);
      } else {
        await this.executor.run(DELETE_SPACE_FTS_SQL, [entityId, entityId]);
      }
      return this.deleteKeysInTx(keysToDelete);
    });
  }

  async deleteEntity(entityType: SyncEntityType, entityId: string): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async () => {
      await this.deleteEntityInTx(entityType, entityId);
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
    return aggregateSqliteChecksumBuckets(rows);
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
    return assembleLoadedSearchChunks(rows);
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
