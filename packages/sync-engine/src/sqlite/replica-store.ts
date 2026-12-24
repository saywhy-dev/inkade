import {
  compileObjectQueryToSql,
  CORE_ENTITY_TYPES,
  encodeObjectQueryCursor,
  OBJECT_QUERY_SORT_FIELDS,
  type EntityRef,
  type ObjectQueryAST,
  type ObjectQueryScopeFilter,
  type ObjectQuerySortField,
  type OpenEntityType,
  type QueryCursorValue,
  type SpaceId,
  type SyncChecksumBucket,
} from "@inkade/core";
import type {
  ApplyEntriesMonotonicOptions,
  ApplyEntriesMonotonicResult,
  AtomicSyncWriteTxContext,
  EntityDeleteRef,
  LocalReplicaStore,
  ObjectQueryIdPage,
  ObjectQueryResult,
  ReplicaQueryEntity,
  ReplicaSyncMeta,
  SqliteBatchStatement,
  SqliteExecutor,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import { createTxScopedOutboxStore } from "./outbox-store.ts";
import {
  resolveAppliedReplicaSyncSeq,
  shouldApplyIncomingReplicaEntity,
} from "../core/replica-consistency.ts";
import {
  appendInlineOutlineFtsStatements,
  buildOutlinePreloadStatements,
  collectOutlineNodeBodyRows,
  collectOutlineParentDocIdsFromKeysInTx,
  collectOutlinePreloadIds,
  createOutlineApplyState,
  finalizePostBatchOutlineFtsInTx,
  parseOutlineParentDocRow,
  recordAppliedDocumentForFts,
  recordAppliedOutlineNodeForFts,
  syncOutlineDocumentFtsInTx,
  type LiveOutlineParentDoc,
} from "./outline-fts-sync.ts";
import { buildSqliteFtsQueryPlan } from "./fts-tokenizer.ts";
import {
  resolveCascadeDeleteKeysInTx,
  type ResolvedCascadeDeleteSet,
} from "./replica-cascade.ts";
import {
  buildSqliteFtsDeleteStatementsForMappedRows,
  buildSqliteFtsRowidLookupStatements,
  buildSqliteFtsUpsertStatements,
  deleteSqliteFtsDocumentRows,
} from "./fts-search.ts";
import {
  buildRebuildEntityPropertyIndexStatements,
  buildReplicaSchemaCatalog,
  buildSyncReplicaEntityTagsStatements,
  deletePropertyAndTagIndexesForKeysInTx,
  extractReplicaEntityProperties,
  extractSchemaTargetEntityType,
  loadReplicaSchemaCatalogInTx,
  reconcileSchemaAndSpaceDriftInTx,
  REPLICA_SCHEMA_CATALOG_QUERIES,
  type ReplicaSchemaCatalog,
} from "./property-index.ts";
import {
  aggregateSqliteChecksumBuckets,
  buildReplicaEntityUpsertParams,
  DEFAULT_REPLICA_META,
  extractDocumentFtsPayload,
  makeReplicaEntityKey,
  mapReplicaEntityRow,
  mapReplicaQueryEntityRow,
  parseReplicaSyncMetaJson,
  readReplicaSortFieldValue,
  SELECT_REPLICA_ENTITY_COLUMNS,
  UPSERT_REPLICA_ENTITY_SQL,
  type ReplicaChecksumRow,
  type ReplicaEntityRow,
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
    case OBJECT_QUERY_SORT_FIELDS.byKey.Id:
      return row.entity_id;
    case OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt:
      return row.updated_at;
    case OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt:
      return row.created_at ?? row.updated_at;
    case OBJECT_QUERY_SORT_FIELDS.byKey.Title:
      return row.title ?? "";
    case OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey:
      return row.order_key;
    case OBJECT_QUERY_SORT_FIELDS.byKey.DueDate:
      return row.due_date;
    case OBJECT_QUERY_SORT_FIELDS.byKey.ScheduledDate:
      return row.scheduled_date;
    case OBJECT_QUERY_SORT_FIELDS.byKey.Pinned:
      return Number(row.pinned ?? 0) === 1 ? 1 : 0;
    case OBJECT_QUERY_SORT_FIELDS.byKey.TaskKey:
      return row.task_key;
  }
}
import { ensureSqliteSyncSchema, resetReplicaZoneSchema } from "./schema.ts";
import { runInSqliteTransaction, runSqliteBatchInTx } from "./tx.ts";

const REPLICA_BATCH_READ_CHUNK_SIZE = 500;

interface ExistingVersionSnapshot {
  readonly version: number | null;
  readonly syncSeq: number;
  readonly scopeRootType: OpenEntityType | null;
  readonly scopeRootId: string | null;
}

interface PreloadedApplyContext {
  readonly existingByKey: Map<string, ExistingVersionSnapshot>;
  readonly ftsRowidByDocId: Map<string, number | bigint>;
  readonly outlineParentDocsById: Map<string, LiveOutlineParentDoc>;
  readonly outlineNodesByDocId: Map<string, Map<string, Record<string, unknown>>>;
  catalog: ReplicaSchemaCatalog | null;
  readonly baseMeta: ReplicaSyncMeta;
}

function hasReplicaEntityProperties(entry: ReplicaQueryEntity): boolean {
  const props = extractReplicaEntityProperties(entry);
  return props !== null && Object.keys(props).length > 0;
}

async function preloadApplyContextInTx(
  tx: SqliteExecutor,
  entries: readonly ReplicaQueryEntity[],
  includeMeta: boolean,
): Promise<PreloadedApplyContext> {
  const existingByKey = new Map<string, ExistingVersionSnapshot>();
  const ftsRowidByDocId = new Map<string, number | bigint>();
  const outlineParentDocsById = new Map<string, LiveOutlineParentDoc>();
  const outlineNodesByDocId = new Map<string, Map<string, Record<string, unknown>>>();

  const uniqueKeys = new Set<string>();
  let needsCatalogPreload = false;
  for (const entry of entries) {
    uniqueKeys.add(makeReplicaEntityKey(entry.entityType, entry.entityId));
    if (hasReplicaEntityProperties(entry)) {
      needsCatalogPreload = true;
    }
  }
  const { uniqueDocIds, missingOutlineParentIds, candidateOutlineDocIds } =
    collectOutlinePreloadIds(entries);

  const keyList = [...uniqueKeys];
  const readStmts: SqliteBatchStatement[] = [];
  for (let i = 0; i < keyList.length; i += REPLICA_BATCH_READ_CHUNK_SIZE) {
    const chunk = keyList.slice(i, i + REPLICA_BATCH_READ_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");
    readStmts.push({
      kind: "all",
      sql: `SELECT entity_key, sync_seq, version, scope_root_type, scope_root_id FROM local_replica_entities WHERE entity_key IN (${placeholders})`,
      params: chunk,
    });
  }
  const versionEndIdx = readStmts.length;

  const ftsLookupStmts = buildSqliteFtsRowidLookupStatements([...uniqueDocIds]);
  readStmts.push(...ftsLookupStmts);
  const ftsEndIdx = readStmts.length;

  const catalogStartIdx = needsCatalogPreload ? readStmts.length : -1;
  if (needsCatalogPreload) {
    readStmts.push(
      { kind: "all", sql: REPLICA_SCHEMA_CATALOG_QUERIES[0] },
      { kind: "all", sql: REPLICA_SCHEMA_CATALOG_QUERIES[1] },
    );
  }

  const metaIdx = includeMeta ? readStmts.length : -1;
  if (includeMeta) {
    readStmts.push({
      kind: "get",
      sql: "SELECT meta_json FROM local_replica_meta WHERE key = 'primary'",
    });
  }

  const outlineStartIdx = readStmts.length;
  const outlinePreload = buildOutlinePreloadStatements(
    missingOutlineParentIds,
    candidateOutlineDocIds,
  );
  readStmts.push(...outlinePreload.statements);
  const outlineParentEndIdx = outlineStartIdx + outlinePreload.parentEndOffset;
  const outlineNodesEndIdx = outlineStartIdx + outlinePreload.statements.length;

  if (readStmts.length === 0) {
    return {
      existingByKey,
      ftsRowidByDocId,
      outlineParentDocsById,
      outlineNodesByDocId,
      catalog: null,
      baseMeta: DEFAULT_REPLICA_META,
    };
  }

  const results = await runSqliteBatchInTx(tx, readStmts);

  for (let i = 0; i < versionEndIdx; i += 1) {
    for (const row of results[i]?.rows ?? []) {
      const entityKey = row["entity_key"];
      if (typeof entityKey !== "string") continue;
      const version = row["version"];
      existingByKey.set(entityKey, {
        version: typeof version === "number" ? version : null,
        syncSeq: Number(row["sync_seq"]),
        scopeRootType:
          typeof row["scope_root_type"] === "string"
            ? (row["scope_root_type"] as OpenEntityType)
            : null,
        scopeRootId: typeof row["scope_root_id"] === "string" ? row["scope_root_id"] : null,
      });
    }
  }

  for (let i = versionEndIdx; i < ftsEndIdx; i += 1) {
    for (const row of results[i]?.rows ?? []) {
      const docId = row["doc_id"];
      if (typeof docId === "string") {
        ftsRowidByDocId.set(docId, Number(row["fts_rowid"]));
      }
    }
  }

  const catalog =
    catalogStartIdx >= 0
      ? buildReplicaSchemaCatalog(
          results[catalogStartIdx]?.rows ?? [],
          results[catalogStartIdx + 1]?.rows ?? [],
        )
      : null;

  const baseMeta =
    (metaIdx >= 0 ? parseReplicaSyncMetaJson(results[metaIdx]?.row?.["meta_json"]) : null) ??
    DEFAULT_REPLICA_META;

  for (let i = outlineStartIdx; i < outlineParentEndIdx; i += 1) {
    for (const row of results[i]?.rows ?? []) {
      const parsed = parseOutlineParentDocRow(row);
      if (parsed) outlineParentDocsById.set(parsed.docId, parsed);
    }
  }

  for (let i = outlineParentEndIdx; i < outlineNodesEndIdx; i += 1) {
    collectOutlineNodeBodyRows(results[i]?.rows ?? [], outlineNodesByDocId);
  }

  return {
    existingByKey,
    ftsRowidByDocId,
    outlineParentDocsById,
    outlineNodesByDocId,
    catalog,
    baseMeta,
  };
}

function appendPendingDocumentFtsStatements(
  writeStmts: SqliteBatchStatement[],
  pendingDocFts: ReadonlyMap<string, SyncSearchDocInput | null>,
  ftsRowidByDocId: ReadonlyMap<string, number | bigint>,
): void {
  for (const [docId, ftsDoc] of pendingDocFts.entries()) {
    const existingRowid = ftsRowidByDocId.get(docId) ?? null;
    if (ftsDoc !== null) {
      writeStmts.push(...buildSqliteFtsUpsertStatements(ftsDoc, existingRowid));
    } else if (existingRowid !== null) {
      writeStmts.push(
        ...buildSqliteFtsDeleteStatementsForMappedRows([
          { doc_id: docId, fts_rowid: existingRowid },
        ]),
      );
    }
  }
}

function buildMetaUpsertStatement(
  baseMeta: ReplicaSyncMeta,
  metaUpdate: Partial<ReplicaSyncMeta>,
): SqliteBatchStatement {
  const merged: ReplicaSyncMeta = {
    ...baseMeta,
    ...metaUpdate,
    key: "primary",
  };
  return {
    kind: "run",
    sql: `INSERT INTO local_replica_meta (key, meta_json)
          VALUES ('primary', ?)
          ON CONFLICT(key) DO UPDATE SET meta_json = excluded.meta_json`,
    params: [JSON.stringify(merged)],
  };
}

async function getReplicaEntityInTx<T = unknown>(
  tx: SqliteExecutor,
  entityType: OpenEntityType,
  entityId: string,
): Promise<StoredSyncEntity<T> | null> {
  const row = await tx.get<ReplicaEntityRow>(
    `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
     FROM local_replica_entities
     WHERE entity_key = ?`,
    [makeReplicaEntityKey(entityType, entityId)],
  );
  return row ? mapReplicaEntityRow<T>(row) : null;
}

async function listReplicaEntitiesInTx<T = unknown>(
  tx: SqliteExecutor,
  entityType: OpenEntityType,
  filter?: {
    readonly spaceId?: SpaceId | undefined;
    readonly scopeRootType?: OpenEntityType | undefined;
    readonly scopeRootId?: string | undefined;
  },
): Promise<StoredSyncEntity<T>[]> {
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

  const rows = await tx.all<ReplicaEntityRow>(
    `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS}
     FROM local_replica_entities
     WHERE ${clauses.join(" AND ")}
     ORDER BY sync_seq ASC, entity_id ASC`,
    params,
  );
  return rows.map((row) => mapReplicaEntityRow<T>(row));
}

async function deleteReplicaKeysInTx(
  tx: SqliteExecutor,
  rootDel: EntityDeleteRef,
  resolved: ResolvedCascadeDeleteSet,
): Promise<EntityRef[]> {
  const { keysToDelete, loadedEntityRefs, queriedCandidates } = resolved;
  const keyList = [...keysToDelete];
  await deletePropertyAndTagIndexesForKeysInTx(tx, keyList);
  const deleteStmts: SqliteBatchStatement[] = [];
  for (let offset = 0; offset < keyList.length; offset += 400) {
    const chunk = keyList.slice(offset, offset + 400);
    const placeholders = chunk.map(() => "?").join(", ");
    deleteStmts.push({
      kind: "run",
      sql: `DELETE FROM local_replica_entities WHERE entity_key IN (${placeholders})`,
      params: chunk,
    });
  }
  const batchResults = await runSqliteBatchInTx(tx, deleteStmts);
  let deletedChanges = 0;
  for (const res of batchResults) {
    deletedChanges += Number(res.changes ?? 0);
  }
  if (deletedChanges === 0) {
    return [];
  }
  if (!queriedCandidates) {
    return [{ entityType: rootDel.entityType, entityId: rootDel.entityId }];
  }
  const deletedRefs: EntityRef[] = [];
  for (const key of keyList) {
    const existingRef = loadedEntityRefs.get(key);
    if (existingRef) {
      deletedRefs.push(existingRef);
    }
  }
  return deletedRefs;
}

async function deleteReplicaEntityInTx(
  tx: SqliteExecutor,
  entityType: OpenEntityType,
  entityId: string,
  pendingOutlineDocIds?: Set<string>,
): Promise<EntityRef[]> {
  const rootDel: EntityDeleteRef = { entityType, entityId };
  const resolved = await resolveCascadeDeleteKeysInTx(tx, rootDel);
  const localOutlineDocIds = pendingOutlineDocIds ?? new Set<string>();
  if (entityType !== CORE_ENTITY_TYPES.byKey.Document && entityType !== CORE_ENTITY_TYPES.byKey.Space) {
    await collectOutlineParentDocIdsFromKeysInTx(
      tx,
      [...resolved.keysToDelete],
      localOutlineDocIds,
    );
  }
  const deletedRefs = await deleteReplicaKeysInTx(tx, rootDel, resolved);
  const deletedDocIds: string[] = [];
  for (const ref of deletedRefs) {
    if (ref.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      deletedDocIds.push(ref.entityId);
      localOutlineDocIds.delete(ref.entityId);
    }
  }
  if (deletedDocIds.length > 0) {
    await deleteSqliteFtsDocumentRows(tx, deletedDocIds);
  }
  if (!pendingOutlineDocIds && localOutlineDocIds.size > 0) {
    await syncOutlineDocumentFtsInTx(tx, localOutlineDocIds);
  }
  return deletedRefs;
}

async function deleteReplicaByRootInTx(
  tx: SqliteExecutor,
  entityType: OpenEntityType,
  entityId: string,
): Promise<number> {
  if (entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema) {
    const schemaRow = await tx.get<ReplicaEntityRow>(
      `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities WHERE entity_key = ?`,
      [makeReplicaEntityKey(entityType, entityId)],
    );
    const deleted = (await deleteReplicaEntityInTx(tx, entityType, entityId)).length;
    const targetType = schemaRow
      ? extractSchemaTargetEntityType(mapReplicaQueryEntityRow(schemaRow))
      : "*";
    await reconcileSchemaAndSpaceDriftInTx(tx, new Set([targetType]), new Set(), new Set());
    return deleted;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const deleted = (await deleteReplicaEntityInTx(tx, entityType, entityId)).length;
    await reconcileSchemaAndSpaceDriftInTx(tx, new Set(), new Set([entityId]), new Set());
    return deleted;
  }
  return (await deleteReplicaEntityInTx(tx, entityType, entityId)).length;
}

async function applyEntriesMonotonicInTx(
  tx: SqliteExecutor,
  entries: readonly (StoredSyncEntity | ReplicaQueryEntity)[],
  deletes?: readonly EntityDeleteRef[],
  metaUpdate?: Partial<ReplicaSyncMeta>,
  options?: ApplyEntriesMonotonicOptions,
): Promise<ApplyEntriesMonotonicResult> {
  const preload = await preloadApplyContextInTx(tx, entries, metaUpdate !== undefined);
  let appliedCount = 0;
  let skippedStaleCount = 0;
  let catalog = preload.catalog;
  let catalogStaleFromBatch = false;
  const touchedSchemaTargetTypes = new Set<string>();
  const touchedSpaceIds = new Set<string>();
  const reindexedKeys = new Set<string>();
  const appliedByKey = new Map<string, EntityRef>();
  const deletedByKey = new Map<string, EntityRef>();
  const pendingDocFts = new Map<string, SyncSearchDocInput | null>();
  const outlineState = createOutlineApplyState(
    preload.outlineParentDocsById,
    preload.outlineNodesByDocId,
  );
  const writeStmts: SqliteBatchStatement[] = [];

  for (const entry of entries) {
    const entityKey = makeReplicaEntityKey(entry.entityType, entry.entityId);
    const existingSnapshot = preload.existingByKey.get(entityKey) ?? null;

    if (!options?.authoritative && !shouldApplyIncomingReplicaEntity(existingSnapshot, entry)) {
      skippedStaleCount += 1;
      if (entry.entityType === CORE_ENTITY_TYPES.byKey.Document) outlineState.skippedDocIds.add(entry.entityId);
      continue;
    }

    const appliedSeq = options?.authoritative ? entry.syncSeq : resolveAppliedReplicaSyncSeq(entry, existingSnapshot);
    const normalizedEntry: ReplicaQueryEntity =
      appliedSeq === entry.syncSeq ? entry : { ...entry, syncSeq: appliedSeq };

    writeStmts.push(
      {
        kind: "run",
        sql: UPSERT_REPLICA_ENTITY_SQL,
        params: buildReplicaEntityUpsertParams(entityKey, normalizedEntry),
      },
      ...buildSyncReplicaEntityTagsStatements(normalizedEntry),
    );

    if (normalizedEntry.entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema) {
      touchedSchemaTargetTypes.add(extractSchemaTargetEntityType(normalizedEntry));
      catalog = null;
      catalogStaleFromBatch = true;
      reindexedKeys.clear();
    } else if (normalizedEntry.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      touchedSpaceIds.add(normalizedEntry.entityId);
      catalog = null;
      catalogStaleFromBatch = true;
      reindexedKeys.clear();
    } else if (hasReplicaEntityProperties(normalizedEntry)) {
      if (!catalog) {
        if (catalogStaleFromBatch) {
          await runSqliteBatchInTx(tx, writeStmts);
          writeStmts.length = 0;
          catalogStaleFromBatch = false;
        }
        catalog = await loadReplicaSchemaCatalogInTx(tx);
      }
      writeStmts.push(...buildRebuildEntityPropertyIndexStatements(normalizedEntry, catalog));
      reindexedKeys.add(entityKey);
    } else if (existingSnapshot !== null) {
      writeStmts.push({
        kind: "run",
        sql: "DELETE FROM local_replica_property_index WHERE entity_key = ?",
        params: [entityKey],
      });
    }

    if (normalizedEntry.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      recordAppliedDocumentForFts(
        normalizedEntry,
        pendingDocFts,
        outlineState,
        extractDocumentFtsPayload,
      );
    } else if (normalizedEntry.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      recordAppliedOutlineNodeForFts(normalizedEntry, existingSnapshot, outlineState);
    }

    preload.existingByKey.set(entityKey, {
      version: normalizedEntry.version,
      syncSeq: appliedSeq,
      scopeRootType: normalizedEntry.scopeRootType,
      scopeRootId: normalizedEntry.scopeRootId,
    });
    appliedByKey.set(entityKey, {
      entityType: normalizedEntry.entityType,
      entityId: normalizedEntry.entityId,
    });
    appliedCount += 1;
  }

  appendPendingDocumentFtsStatements(writeStmts, pendingDocFts, preload.ftsRowidByDocId);

  const hasDeletes = Boolean(deletes?.length);
  const hasDrift = Boolean(touchedSchemaTargetTypes.size || touchedSpaceIds.size);
  const metaStmt = metaUpdate ? buildMetaUpsertStatement(preload.baseMeta, metaUpdate) : null;

  if (!hasDeletes && !hasDrift) {
    appendInlineOutlineFtsStatements(writeStmts, outlineState, preload.ftsRowidByDocId);
    if (metaStmt) writeStmts.push(metaStmt);
    await runSqliteBatchInTx(tx, writeStmts);
    if (outlineState.postBatchDocIds.size > 0) {
      await syncOutlineDocumentFtsInTx(tx, outlineState.postBatchDocIds);
    }
    return {
      appliedCount,
      skippedStaleCount,
      appliedEntities: [...appliedByKey.values()],
      deletedEntities: [],
    };
  }

  await runSqliteBatchInTx(tx, writeStmts);

  if (deletes) {
    for (const del of deletes) {
      if (del.entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema) {
        const schemaRow = await tx.get<ReplicaEntityRow>(
          `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities WHERE entity_key = ?`,
          [makeReplicaEntityKey(del.entityType, del.entityId)],
        );
        touchedSchemaTargetTypes.add(
          schemaRow ? extractSchemaTargetEntityType(mapReplicaQueryEntityRow(schemaRow)) : "*",
        );
        reindexedKeys.clear();
      } else if (del.entityType === CORE_ENTITY_TYPES.byKey.Space) {
        touchedSpaceIds.add(del.entityId);
        reindexedKeys.clear();
      }
      const deletedRefs = await deleteReplicaEntityInTx(
        tx,
        del.entityType,
        del.entityId,
        outlineState.affectedDocIds,
      );
      for (const ref of deletedRefs) {
        const delKey = makeReplicaEntityKey(ref.entityType, ref.entityId);
        deletedByKey.set(delKey, ref);
        appliedByKey.delete(delKey);
      }
    }
  }

  await finalizePostBatchOutlineFtsInTx(tx, outlineState, deletedByKey);

  await reconcileSchemaAndSpaceDriftInTx(
    tx,
    touchedSchemaTargetTypes,
    touchedSpaceIds,
    reindexedKeys,
  );

  if (metaStmt) {
    await tx.run(metaStmt.sql, metaStmt.params);
  }

  return {
    appliedCount,
    skippedStaleCount,
    appliedEntities: [...appliedByKey.values()],
    deletedEntities: [...deletedByKey.values()],
  };
}

/**
 * Transaction-scoped replica adapter used inside an already-open exclusive SQLite transaction
 * (never calling `ensureSqliteSyncSchema` or opening a nested transaction).
 */
export function createTxScopedReplicaStore(
  tx: SqliteExecutor,
): AtomicSyncWriteTxContext["replica"] {
  return {
    getEntity: (entityType, entityId) => getReplicaEntityInTx(tx, entityType, entityId),
    listEntities: (entityType, filter) => listReplicaEntitiesInTx(tx, entityType, filter),
    applyEntriesMonotonic: (entries, deletes, metaUpdate, options) =>
      applyEntriesMonotonicInTx(tx, entries, deletes, metaUpdate, options),
    deleteByRoot: (entityType, entityId) => deleteReplicaByRootInTx(tx, entityType, entityId),
    deleteEntity: async (entityType, entityId) => {
      await deleteReplicaByRootInTx(tx, entityType, entityId);
    },
  };
}

/**
 * Runs an atomic Outbox + Replica callback inside ONE exclusive SQLite transaction handle so
 * FIFO non-reentrant mutexes never deadlock and partial failures roll back both zones together.
 */
export async function runSqliteAtomicWriteTx<T>(
  executor: SqliteExecutor,
  fn: (tx: AtomicSyncWriteTxContext) => Promise<T>,
  options?: { readonly assertWriteAllowed?: (() => void) | undefined },
): Promise<T> {
  options?.assertWriteAllowed?.();
  await ensureSqliteSyncSchema(executor);
  return runInSqliteTransaction(executor, (tx) =>
    fn({
      outbox: createTxScopedOutboxStore(tx),
      replica: createTxScopedReplicaStore(tx),
    }),
  );
}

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
    return row ? parseReplicaSyncMetaJson(row.meta_json) : null;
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
    return getReplicaEntityInTx<T>(this.executor, entityType, entityId);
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
    return listReplicaEntitiesInTx<T>(this.executor, entityType, filter);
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
    options?: ApplyEntriesMonotonicOptions,
  ): Promise<ApplyEntriesMonotonicResult> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, (tx) =>
      applyEntriesMonotonicInTx(tx, entries, deletes, metaUpdate, options),
    );
  }

  async hasAnyEntities(entityTypes?: readonly OpenEntityType[]): Promise<boolean> {
    await ensureSqliteSyncSchema(this.executor);
    if (entityTypes?.length === 0) {
      return false;
    }
    if (!entityTypes) {
      const row = await this.executor.get<{ readonly ok: number }>(
        "SELECT 1 AS ok FROM local_replica_entities LIMIT 1",
      );
      return Boolean(row);
    }
    const placeholders = entityTypes.map(() => "?").join(", ");
    const row = await this.executor.get<{ readonly ok: number }>(
      `SELECT 1 AS ok FROM local_replica_entities WHERE entity_type IN (${placeholders}) LIMIT 1`,
      [...entityTypes],
    );
    return Boolean(row);
  }

  async deleteByRoot(entityType: OpenEntityType, entityId: string): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, (tx) =>
      deleteReplicaByRootInTx(tx, entityType, entityId),
    );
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

  async clearSearchIndex(): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, async (tx) => {
      const row = await tx.get<{ readonly cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM local_replica_fts",
      );
      const docCount = Number(row?.cnt ?? 0);
      await runSqliteBatchInTx(tx, [
        { kind: "run", sql: "DELETE FROM local_replica_fts" },
        { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
      ]);
      return docCount;
    });
  }

  async clearAll(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, (tx) =>
      runSqliteBatchInTx(tx, [
        { kind: "run", sql: "DELETE FROM local_replica_fts_rowid_map" },
        { kind: "run", sql: "DELETE FROM local_replica_fts" },
        { kind: "run", sql: "DELETE FROM local_replica_property_index" },
        { kind: "run", sql: "DELETE FROM local_replica_tags" },
        { kind: "run", sql: "DELETE FROM local_replica_entities" },
        { kind: "run", sql: "DELETE FROM local_replica_meta" },
      ]).then(() => undefined),
    );
  }

  async selfHealReset(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, (tx) => resetReplicaZoneSchema(tx));
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
