import {
  compileObjectQueryToSql,
  encodeObjectQueryCursor,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
  type ObjectQuerySortField,
  type OpenEntityType,
  type QueryCursorValue,
  type SpaceId,
  type SyncChecksumBucket,
} from "@inkade/core";
import type {
  EntityDeleteRef,
  LocalReplicaStore,
  ObjectQueryIdPage,
  ObjectQueryResult,
  ReplicaQueryEntity,
  ReplicaSyncMeta,
  SqliteExecutor,
  StoredSyncEntity,
} from "../types/index.ts";
import {
  resolveAppliedReplicaSyncSeq,
  shouldApplyIncomingReplicaEntity,
} from "../core/replica-consistency.ts";
import { buildSqliteFtsQueryPlan } from "./fts-tokenizer.ts";
import { resolveCascadeDeleteKeysInTx } from "./replica-cascade.ts";
import { deleteSqliteFtsDocumentRows, upsertSqliteFtsDocumentRow } from "./fts-search.ts";
import {
  deletePropertyAndTagIndexesForKeysInTx,
  extractReplicaEntityProperties,
  extractSchemaTargetEntityType,
  loadReplicaSchemaCatalogInTx,
  rebuildEntityPropertyIndexInTx,
  reconcileSchemaAndSpaceDriftInTx,
  syncReplicaEntityTagsInTx,
  type ReplicaSchemaCatalog,
} from "./property-index.ts";
import {
  aggregateSqliteChecksumBuckets,
  assembleLoadedSearchChunks,
  buildReplicaEntityUpsertParams,
  DEFAULT_REPLICA_META,
  extractDocumentFtsPayload,
  makeReplicaEntityKey,
  mapReplicaEntityRow,
  mapReplicaQueryEntityRow,
  readReplicaSortFieldValue,
  SELECT_REPLICA_ENTITY_COLUMNS,
  UPSERT_REPLICA_ENTITY_SQL,
  type ReplicaChecksumRow,
  type ReplicaEntityRow,
  type ReplicaVersionRow,
  type SearchChunkRow,
} from "./replica-mappers.ts";

const REPLICA_ID_PAGE_SELECT_COLS =
  "e.entity_key, e.entity_id, e.updated_at, e.created_at, e.title, e.order_key, e.due_date, e.scheduled_date, e.pinned, e.task_key";
const REPLICA_SELECT_PREFIX_RE = /^SELECT\s+[\s\S]*?\s+FROM\s+local_replica_entities\s+e\b/;

interface ReplicaIdPageRow {
  readonly entity_key: string;
  readonly entity_id: string;
  readonly updated_at: string;
  readonly created_at: string | null;
  readonly title: string | null;
  readonly order_key: string | null;
  readonly due_date: string | null;
  readonly scheduled_date: string | null;
  readonly pinned: number | null;
  readonly task_key: string | null;
}

function readIdPageSortFieldValue(
  row: ReplicaIdPageRow,
  field: ObjectQuerySortField,
): QueryCursorValue {
  switch (field) {
    case "id":
      return row.entity_id;
    case "updated_at":
      return row.updated_at;
    case "created_at":
      return row.created_at ?? row.updated_at;
    case "title":
      return row.title ?? "";
    case "order_key":
      return row.order_key;
    case "due_date":
      return row.due_date;
    case "scheduled_date":
      return row.scheduled_date;
    case "pinned":
      return Number(row.pinned ?? 0) === 1 ? 1 : 0;
    case "task_key":
      return row.task_key;
  }
}
import { ensureSqliteSyncSchema, resetReplicaZoneSchema } from "./schema.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

export interface SqliteReplicaStoreOptions {
  readonly enableFts?: boolean | undefined;
}

/**
 * Replica Zone SQLite store implementing `LocalReplicaStore` with monotonic version guards,
 * cascade deletion, materialized hot columns, `local_replica_property_index`, checksum bucket
 * parity with server, and live `local_replica_fts` syncing.
 */
export class SqliteReplicaStore implements LocalReplicaStore {
  readonly namespace: string;
  private readonly enableFts: boolean;

  constructor(
    private readonly executor: SqliteExecutor,
    namespace = "default",
    options?: SqliteReplicaStoreOptions,
  ) {
    this.namespace = namespace;
    this.enableFts = options?.enableFts ?? true;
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
    entityType: OpenEntityType,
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
    entityType: OpenEntityType,
    filter?: {
      readonly spaceId?: SpaceId | undefined;
      readonly scopeRootType?: OpenEntityType | undefined;
      readonly scopeRootId?: string | undefined;
    },
  ): Promise<StoredSyncEntity<T>[]> {
    await ensureSqliteSyncSchema(this.executor);
    const clauses: string[] = ["entity_type = ?"];
    const params: unknown[] = [entityType];

    if (filter?.spaceId !== undefined) {
      clauses.push("space_id = ?");
      params.push(filter.spaceId);
    }
    if (filter?.scopeRootType !== undefined) {
      clauses.push("scope_root_type = ?");
      params.push(filter.scopeRootType);
    }
    if (filter?.scopeRootId !== undefined) {
      clauses.push("scope_root_id = ?");
      params.push(filter.scopeRootId);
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

  async queryEntitiesByAst(
    ast: ObjectQueryAST,
    scopeFilter: ObjectQueryScopeFilter,
  ): Promise<ObjectQueryResult<ReplicaQueryEntity>> {
    await ensureSqliteSyncSchema(this.executor);
    const compiled = compileObjectQueryToSql(ast, scopeFilter, "replica", {
      supportsFts: this.enableFts,
      buildFtsMatchExpr: (q) => buildSqliteFtsQueryPlan(q)?.matchExpr ?? null,
      overfetchOne: true,
    });
    if (compiled.isEmpty) {
      return { items: [], totalCount: 0, hasMore: false, nextCursor: null };
    }

    const totalRow = await this.executor.get<{ readonly total: number }>(
      compiled.countSql,
      compiled.countParams,
    );
    const rows = await this.executor.all<ReplicaEntityRow>(compiled.sql, compiled.params);
    const hasMore = rows.length > compiled.limit;
    if (hasMore) rows.pop();

    const items = rows.map(mapReplicaQueryEntityRow);
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeObjectQueryCursor({
            v: 1,
            sort: [...compiled.effectiveSort],
            values: compiled.effectiveSort.map((s) => readReplicaSortFieldValue(last, s.field)),
            id: last.entityId,
          })
        : null;

    return {
      items,
      totalCount: Number(totalRow?.total ?? 0),
      hasMore,
      nextCursor,
    };
  }

  /**
   * Executes `ast` returning only `entityKeys`, totals, and keyset cursor without loading
   * or structured-cloning full `data_json` payloads across Worker or Tab boundaries.
   */
  async queryEntityIdsByAst(
    ast: ObjectQueryAST,
    scopeFilter: ObjectQueryScopeFilter,
  ): Promise<ObjectQueryIdPage> {
    await ensureSqliteSyncSchema(this.executor);
    const compiled = compileObjectQueryToSql(ast, scopeFilter, "replica", {
      supportsFts: this.enableFts,
      buildFtsMatchExpr: (q) => buildSqliteFtsQueryPlan(q)?.matchExpr ?? null,
      overfetchOne: true,
    });
    if (compiled.isEmpty) {
      return { entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null };
    }
    if (!REPLICA_SELECT_PREFIX_RE.test(compiled.sql)) {
      throw new Error("Compiled replica query SQL did not start with expected projection");
    }
    const idSql = compiled.sql.replace(
      REPLICA_SELECT_PREFIX_RE,
      `SELECT ${REPLICA_ID_PAGE_SELECT_COLS} FROM local_replica_entities e`,
    );

    const totalRow = await this.executor.get<{ readonly total: number }>(
      compiled.countSql,
      compiled.countParams,
    );
    const rows = await this.executor.all<ReplicaIdPageRow>(idSql, compiled.params);
    const hasMore = rows.length > compiled.limit;
    if (hasMore) rows.pop();

    const last = rows[rows.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeObjectQueryCursor({
            v: 1,
            sort: [...compiled.effectiveSort],
            values: compiled.effectiveSort.map((s) => readIdPageSortFieldValue(last, s.field)),
            id: last.entity_id,
          })
        : null;

    return {
      entityKeys: rows.map((row) => row.entity_key),
      totalCount: Number(totalRow?.total ?? 0),
      hasMore,
      nextCursor,
    };
  }

  /** Hydrates full entity records in the requested `entityKeys` order. */
  async getEntitiesByKeys<T = unknown>(
    entityKeys: readonly string[],
  ): Promise<StoredSyncEntity<T>[]> {
    if (entityKeys.length === 0) return [];
    await ensureSqliteSyncSchema(this.executor);

    const byKey = new Map<string, StoredSyncEntity<T>>();
    const CHUNK_SIZE = 400;
    for (let i = 0; i < entityKeys.length; i += CHUNK_SIZE) {
      const slice = entityKeys.slice(i, i + CHUNK_SIZE);
      const placeholders = slice.map(() => "?").join(", ");
      const rows = await this.executor.all<ReplicaEntityRow>(
        `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
         FROM local_replica_entities
         WHERE entity_key IN (${placeholders})`,
        slice,
      );
      for (const row of rows) {
        const mapped = mapReplicaEntityRow<T>(row);
        byKey.set(mapped.key, mapped);
      }
    }

    const ordered: StoredSyncEntity<T>[] = [];
    for (const key of entityKeys) {
      const found = byKey.get(key);
      if (found) ordered.push(found);
    }
    return ordered;
  }

  async applyEntriesMonotonic(
    entries: readonly (StoredSyncEntity | ReplicaQueryEntity)[],
    deletes?: readonly EntityDeleteRef[],
    metaUpdate?: Partial<ReplicaSyncMeta>,
  ): Promise<{ readonly appliedCount: number; readonly skippedStaleCount: number }> {
    await ensureSqliteSyncSchema(this.executor);

    return runInSqliteTransaction(this.executor, async (tx) => {
      let appliedCount = 0;
      let skippedStaleCount = 0;
      let catalog: ReplicaSchemaCatalog | null = null;
      const touchedSchemaTargetTypes = new Set<string>();
      const touchedSpaceIds = new Set<string>();
      const reindexedKeys = new Set<string>();

      for (const entry of entries) {
        const entityKey = makeReplicaEntityKey(entry.entityType, entry.entityId);
        const existingRow = await tx.get<ReplicaVersionRow>(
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
        const normalizedEntry: ReplicaQueryEntity =
          appliedSeq === entry.syncSeq ? entry : { ...entry, syncSeq: appliedSeq };

        await tx.run(
          UPSERT_REPLICA_ENTITY_SQL,
          buildReplicaEntityUpsertParams(entityKey, normalizedEntry),
        );

        await syncReplicaEntityTagsInTx(tx, normalizedEntry);

        if (normalizedEntry.entityType === "entity_property_schema") {
          touchedSchemaTargetTypes.add(extractSchemaTargetEntityType(normalizedEntry));
          catalog = null;
          reindexedKeys.clear();
        } else if (normalizedEntry.entityType === "space") {
          touchedSpaceIds.add(normalizedEntry.entityId);
          catalog = null;
          reindexedKeys.clear();
        } else {
          const props = extractReplicaEntityProperties(normalizedEntry);
          if (props && Object.keys(props).length > 0) {
            if (!catalog) {
              catalog = await loadReplicaSchemaCatalogInTx(tx);
            }
            await rebuildEntityPropertyIndexInTx(tx, normalizedEntry, catalog);
            reindexedKeys.add(entityKey);
          } else if (existingRow !== null) {
            await tx.run("DELETE FROM local_replica_property_index WHERE entity_key = ?", [
              entityKey,
            ]);
          }
        }

        if (normalizedEntry.entityType === "document") {
          const ftsDoc = extractDocumentFtsPayload(normalizedEntry);
          if (ftsDoc) {
            await upsertSqliteFtsDocumentRow(tx, ftsDoc);
          } else {
            await deleteSqliteFtsDocumentRows(tx, [normalizedEntry.entityId]);
          }
        }

        appliedCount += 1;
      }

      if (deletes && deletes.length > 0) {
        for (const del of deletes) {
          if (del.entityType === "entity_property_schema") {
            const schemaRow = await tx.get<ReplicaEntityRow>(
              `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities WHERE entity_key = ?`,
              [makeReplicaEntityKey(del.entityType, del.entityId)],
            );
            touchedSchemaTargetTypes.add(
              schemaRow ? extractSchemaTargetEntityType(mapReplicaQueryEntityRow(schemaRow)) : "*",
            );
            catalog = null;
            reindexedKeys.clear();
          } else if (del.entityType === "space") {
            touchedSpaceIds.add(del.entityId);
            catalog = null;
            reindexedKeys.clear();
          }
          await this.deleteEntityInTx(tx, del.entityType, del.entityId);
        }
      }

      await reconcileSchemaAndSpaceDriftInTx(
        tx,
        touchedSchemaTargetTypes,
        touchedSpaceIds,
        reindexedKeys,
      );

      if (metaUpdate) {
        const existingMetaRow = await tx.get<{ readonly meta_json: string }>(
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
        await tx.run(
          `INSERT INTO local_replica_meta (key, meta_json)
           VALUES ('primary', ?)
           ON CONFLICT(key) DO UPDATE SET meta_json = excluded.meta_json`,
          [JSON.stringify(merged)],
        );
      }

      return { appliedCount, skippedStaleCount };
    });
  }

  /** Resolves a tombstone's full key set from indexed candidate rows only (see `replica-cascade.ts`). */
  private collectDeleteKeysInTx(
    tx: SqliteExecutor,
    del: EntityDeleteRef,
  ): Promise<Set<string>> {
    return resolveCascadeDeleteKeysInTx(tx, del);
  }

  private async deleteKeysInTx(tx: SqliteExecutor, keys: ReadonlySet<string>): Promise<number> {
    const keyList = [...keys];
    await deletePropertyAndTagIndexesForKeysInTx(tx, keyList);
    let deleted = 0;
    for (let offset = 0; offset < keyList.length; offset += 400) {
      const chunk = keyList.slice(offset, offset + 400);
      if (chunk.length === 0) continue;
      const placeholders = chunk.map(() => "?").join(", ");
      const res = await tx.run(
        `DELETE FROM local_replica_entities WHERE entity_key IN (${placeholders})`,
        chunk,
      );
      deleted += Number(res.changes ?? 0);
    }
    return deleted;
  }

  private async deleteEntityInTx(
    tx: SqliteExecutor,
    entityType: OpenEntityType,
    entityId: string,
  ): Promise<number> {
    const keysToDelete = await this.collectDeleteKeysInTx(tx, { entityType, entityId });
    const deletedDocIds: string[] = [];
    for (const key of keysToDelete) {
      if (key.startsWith("document:")) {
        deletedDocIds.push(key.slice("document:".length));
      }
    }
    if (deletedDocIds.length > 0) {
      await deleteSqliteFtsDocumentRows(tx, deletedDocIds);
    }
    return this.deleteKeysInTx(tx, keysToDelete);
  }

  async deleteByRoot(entityType: OpenEntityType, entityId: string): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, async (tx) => {
      if (entityType === "entity_property_schema") {
        const schemaRow = await tx.get<ReplicaEntityRow>(
          `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities WHERE entity_key = ?`,
          [makeReplicaEntityKey(entityType, entityId)],
        );
        const deleted = await this.deleteEntityInTx(tx, entityType, entityId);
        const targetType = schemaRow
          ? extractSchemaTargetEntityType(mapReplicaQueryEntityRow(schemaRow))
          : "*";
        await reconcileSchemaAndSpaceDriftInTx(tx, new Set([targetType]), new Set(), new Set());
        return deleted;
      }
      if (entityType === "space") {
        const deleted = await this.deleteEntityInTx(tx, entityType, entityId);
        await reconcileSchemaAndSpaceDriftInTx(tx, new Set(), new Set([entityId]), new Set());
        return deleted;
      }
      return this.deleteEntityInTx(tx, entityType, entityId);
    });
  }

  async deleteEntity(entityType: OpenEntityType, entityId: string): Promise<void> {
    await this.deleteByRoot(entityType, entityId);
  }

  async computeLocalBucketChecksums(
    entityTypes?: readonly OpenEntityType[],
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

    await runInSqliteTransaction(this.executor, async (tx) => {
      await tx.run("DELETE FROM local_replica_search_chunks");
      for (let i = 0; i < totalChunks; i += 1) {
        const data = chunks[i];
        if (data === undefined) continue;
        await tx.run(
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
    await runInSqliteTransaction(this.executor, async (tx) => {
      await tx.run("DELETE FROM local_replica_fts_rowid_map");
      await tx.run("DELETE FROM local_replica_fts");
      await tx.run("DELETE FROM local_replica_property_index");
      await tx.run("DELETE FROM local_replica_tags");
      await tx.run("DELETE FROM local_replica_search_chunks");
      await tx.run("DELETE FROM local_replica_entities");
      await tx.run("DELETE FROM local_replica_meta");
    });
  }

  async selfHealReset(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, (tx) => resetReplicaZoneSchema(tx));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
