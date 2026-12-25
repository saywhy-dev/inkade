import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ENTITY_TYPE_MANIFEST_HASH,
  isPlainRecord,
  LOCAL_SYNC_STORAGE_VERSION,
  stripTagPrefix,
  type OpenEntityType,
} from "@inkade/core";
import type {
  LocalReplicaStore,
  StoredSyncEntity,
  SyncSearchEnrichedHit,
  SyncSearchEnrichedQueryOptions,
} from "@inkade/sync-engine";
import {
  ensureSqliteSyncSchema,
  type SqliteExecutor,
  type SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
import {
  openExpoSqliteDatabase,
  type ExpoSqliteDatabaseLike,
} from "./expo-sqlite-helpers.ts";
import {
  buildLocalVaultCustomObjectData,
  buildLocalVaultDocumentData,
  buildLocalVaultEntityLinkData,
  buildLocalVaultProjectData,
  buildLocalVaultSpaceData,
  buildLocalVaultTaskData,
  type LocalVaultCustomObjectInput,
  type LocalVaultDocumentInput,
  type LocalVaultEntityLinkInput,
  type LocalVaultProjectInput,
  type LocalVaultSpaceInput,
  type LocalVaultTaskInput,
} from "./local-vault-entity-builders.ts";
import { resolveLocalVaultDbName, type LocalVaultId } from "./local-vault-id.ts";
import {
  patchLocalVaultOutlineNodesInTx,
  type LocalOutlineNodePatchOp,
  type LocalVaultOutlineNodeInput,
} from "./local-vault-outline-ops.ts";
import { readStr } from "./local-vault-record-readers.ts";
import { readLocalVaultRegistry } from "./local-vault-registry.ts";
import {
  deleteDocumentFtsInTx,
  deleteEntityRowsInTx,
  LOCAL_VAULT_COMMIT_SEQ_META_KEY,
  LOCAL_VAULT_PROPERTY_INDEX_VERSION,
  LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY,
  readExistingVersionInTx,
  rebuildLocalVaultPropertyIndexIfNeeded,
  refreshDocumentFtsInTx,
  runInLocalVaultTx,
  upsertLocalEntityRowInTx,
} from "./local-vault-sqlite-ops.ts";
import { applyMobileSqlitePragmas } from "./sync-sqlite-maintenance.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
  type MobileSharedSyncStores,
} from "./sync-sqlite-store.ts";

export {
  LOCAL_VAULT_COMMIT_SEQ_META_KEY,
  LOCAL_VAULT_PROPERTY_INDEX_VERSION,
  LOCAL_VAULT_PROPERTY_INDEX_VERSION_META_KEY,
};
export type {
  LocalOutlineNodePatchOp,
  LocalVaultCustomObjectInput,
  LocalVaultDocumentInput,
  LocalVaultEntityLinkInput,
  LocalVaultOutlineNodeInput,
  LocalVaultProjectInput,
  LocalVaultSpaceInput,
  LocalVaultTaskInput,
};

const LOCAL_VAULT_CONTRACT_VALUE = `${LOCAL_SYNC_STORAGE_VERSION}:${ENTITY_TYPE_MANIFEST_HASH}`;

export class LocalVaultReadOnlyError extends Error {
  readonly code: "SCHEMA_MISMATCH_READ_ONLY" | "VAULT_FROZEN" | "VAULT_CLOSED" | "WRITE_FENCED";
  readonly vaultId: LocalVaultId;

  constructor(
    vaultId: LocalVaultId,
    code: "SCHEMA_MISMATCH_READ_ONLY" | "VAULT_FROZEN" | "VAULT_CLOSED" | "WRITE_FENCED",
    message: string,
  ) {
    super(message);
    this.name = "LocalVaultReadOnlyError";
    this.vaultId = vaultId;
    this.code = code;
  }
}

export interface LocalVaultReplicaChangeEvent {
  readonly upserts?: readonly {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
    readonly spaceId?: string | undefined;
    readonly scopeRootId?: string | undefined;
  }[] | undefined;
  readonly deletes?: readonly {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
  }[] | undefined;
  readonly reason: "replica_delta" | "replica_delete";
}

export interface LocalVaultStoreHandle {
  readonly vaultId: LocalVaultId;
  readonly dbName: string;
  readonly stores: MobileSharedSyncStores;
  readonly readOnlyDueToSchemaMismatch: boolean;
  readonly schemaMismatchDetail: string | null;
  isFrozen(): boolean;
  setFrozen(frozen: boolean): void;
  close(): Promise<void>;
}

interface CachedVaultHandle {
  readonly db: ExpoSqliteDatabaseLike | null;
  readonly handle: LocalVaultStoreHandle;
  closed: boolean;
  frozen: boolean;
}

const openedVaultHandles = new Map<LocalVaultId, CachedVaultHandle>();

async function ensureLocalVaultSchemaNonDestructive(executor: SqliteExecutor): Promise<{
  readonly readOnlyDueToSchemaMismatch: boolean;
  readonly schemaMismatchDetail: string | null;
}> {
  // Never call DROP_REPLICA_ZONE_SQL on a standalone local vault:
  // it is the authoritative source of truth, not a discardable cache.
  await ensureSqliteSyncSchema(executor);
  const existingContract = await executor.get<{ readonly value_text?: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = ?",
    [MOBILE_SYNC_SCHEMA_CONTRACT_KEY],
  );
  if (
    existingContract?.value_text &&
    existingContract.value_text !== LOCAL_VAULT_CONTRACT_VALUE
  ) {
    return {
      readOnlyDueToSchemaMismatch: true,
      schemaMismatchDetail: `Stored contract "${existingContract.value_text}" !== current "${LOCAL_VAULT_CONTRACT_VALUE}"`,
    };
  }
  if (!existingContract?.value_text) {
    await executor.run(
      "INSERT INTO local_outbox_meta (key, value_text) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text",
      [MOBILE_SYNC_SCHEMA_CONTRACT_KEY, LOCAL_VAULT_CONTRACT_VALUE],
    );
  }
  return { readOnlyDueToSchemaMismatch: false, schemaMismatchDetail: null };
}

/**
 * Opens (and caches per `vaultId`) an isolated standalone local vault SQLite database.
 * Deliberately never registers the DB inside `syncKnownNamespaces` / `known_sync_namespaces`
 * and never runs `DROP_REPLICA_ZONE_SQL`. Fails closed (frozen) when registry is corrupt (`H5`).
 */
const DOCUMENT_CODEC_NULL_DEFAULTS: Readonly<Record<string, null>> = {
  ownerAttestedAt: null,
  ownerAttestedBy: null,
  ownerAttestedHash: null,
  trashGeneration: null,
  triage: null,
};

function fillDocumentCodecDefaults(entity: StoredSyncEntity): StoredSyncEntity {
  if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Document || !isPlainRecord(entity.data)) {
    return entity;
  }
  const data = entity.data;
  let next: Record<string, unknown> | null = null;
  for (const [key, fallback] of Object.entries(DOCUMENT_CODEC_NULL_DEFAULTS)) {
    if (data[key] === undefined) {
      next ??= { ...data };
      next[key] = fallback;
    }
  }
  return next ? { ...entity, data: next } : entity;
}

/**
 * Non-lossy read override for the fresh `SqliteReplicaStore` created by `openLocalVaultStore`:
 * leaves raw SQLite rows free of `omitted_by_design` keys (Oracle 1 parity) and preserves every
 * local extension field (`Project.tags`, `Document.aliases`, etc.) while filling missing explicit
 * `DocumentRecord` fields with `null` so `parseStoredEntity("document")` / `readReplicaDocument`
 * accept them.
 */
function attachDocumentCodecDefaults(replica: SqliteReplicaStore): SqliteReplicaStore {
  const originalGetEntity = replica.getEntity.bind(replica);
  const originalListEntities = replica.listEntities.bind(replica);
  const originalListAllEntities = replica.listAllEntities.bind(replica);
  const originalQueryEntitiesByAst = replica.queryEntitiesByAst.bind(replica);
  replica.getEntity = async <T = unknown>(t: OpenEntityType, id: string) => {
    const e = await originalGetEntity<T>(t, id);
    return e ? (fillDocumentCodecDefaults(e) as StoredSyncEntity<T>) : null;
  };
  replica.listEntities = async <T = unknown>(
    t: OpenEntityType,
    f?: Parameters<LocalReplicaStore["listEntities"]>[1],
  ) => {
    const rows = await originalListEntities<T>(t, f);
    return rows.map((e) => fillDocumentCodecDefaults(e) as StoredSyncEntity<T>);
  };
  replica.listAllEntities = async () => {
    const rows = await originalListAllEntities();
    return rows.map(fillDocumentCodecDefaults);
  };
  replica.queryEntitiesByAst = async (ast, scope) => {
    const pg = await originalQueryEntitiesByAst(ast, scope);
    return { ...pg, items: pg.items.map(fillDocumentCodecDefaults) };
  };
  return replica;
}

export async function openLocalVaultStore(
  vaultId: LocalVaultId,
  options?: {
    readonly executor?: SqliteExecutor | undefined;
  },
): Promise<LocalVaultStoreHandle> {
  const existing = openedVaultHandles.get(vaultId);
  if (existing && !existing.closed && !options?.executor) {
    return existing.handle;
  }

  const dbName = resolveLocalVaultDbName(vaultId);
  let db: ExpoSqliteDatabaseLike | null = null;
  let executor: SqliteExecutor;
  if (options?.executor) {
    executor = options.executor;
  } else {
    db = await openExpoSqliteDatabase(dbName);
    executor = createExpoSqliteExecutor(db);
    await applyMobileSqlitePragmas(executor, dbName);
  }

  const schemaState = await ensureLocalVaultSchemaNonDestructive(executor);
  const stores = createMobileSharedSyncStores(executor, vaultId);
  attachDocumentCodecDefaults(stores.replicaStore);
  const registryState = readLocalVaultRegistry();
  const registryEntry =
    registryState.status === "ok"
      ? registryState.value.vaults.find((entry) => entry.vaultId === vaultId)
      : undefined;
  const initiallyFrozen =
    registryState.status === "corrupt" ||
    registryEntry?.status === "migrated_snapshot" ||
    registryEntry?.status === "archived";

  if (!schemaState.readOnlyDueToSchemaMismatch && !initiallyFrozen) {
    await rebuildLocalVaultPropertyIndexIfNeeded(executor);
  }

  const cached: CachedVaultHandle = {
    db,
    closed: false,
    frozen: initiallyFrozen,
    handle: {
      vaultId,
      dbName,
      stores,
      readOnlyDueToSchemaMismatch: schemaState.readOnlyDueToSchemaMismatch,
      schemaMismatchDetail: schemaState.schemaMismatchDetail,
      isFrozen: () => cached.frozen,
      setFrozen: (frozen: boolean) => {
        cached.frozen = frozen;
      },
      close: async () => {
        if (cached.closed) return;
        cached.closed = true;
        if (openedVaultHandles.get(vaultId) === cached) {
          openedVaultHandles.delete(vaultId);
        }
        if (db && typeof db.closeAsync === "function") {
          await db.closeAsync();
        }
      },
    },
  };

  if (!options?.executor) {
    openedVaultHandles.set(vaultId, cached);
  }
  return cached.handle;
}

export async function closeLocalVaultStore(vaultId: LocalVaultId): Promise<void> {
  const existing = openedVaultHandles.get(vaultId);
  if (existing) {
    await existing.handle.close();
  }
}

export function resetLocalVaultHandleCacheForTesting(): void {
  openedVaultHandles.clear();
}

export interface LocalVaultWriterOptions {
  readonly handle: LocalVaultStoreHandle;
  readonly isWriteAllowed?: (() => boolean) | undefined;
  readonly onReplicaChange?: ((event: LocalVaultReplicaChangeEvent) => void) | undefined;
}

const DOC_TYPE = CORE_ENTITY_TYPES.byKey.Document;
const SPACE_TYPE = CORE_ENTITY_TYPES.byKey.Space;
const OUTLINE_NODE_TYPE = CORE_ENTITY_TYPES.byKey.OutlineNode;
const TASK_TYPE = CORE_ENTITY_TYPES.byKey.Task;
const PROJECT_TYPE = CORE_ENTITY_TYPES.byKey.Project;
const LINK_TYPE = CORE_ENTITY_TYPES.byKey.EntityLink;

/**
 * Direct-to-replica local writer for standalone local vaults.
 * Writes straight into `local_replica_entities`, `local_replica_tags`,
 * `local_replica_property_index`, and `local_replica_fts` inside single SQLite
 * transactions using a monotonic `local_commit_seq`, without queuing remote
 * mutations into `local_outbox_mutations`.
 */
export class LocalVaultWriter {
  private readonly handle: LocalVaultStoreHandle;
  private readonly executor: SqliteExecutor;
  private readonly isWriteAllowed: (() => boolean) | undefined;
  private readonly onReplicaChange: ((event: LocalVaultReplicaChangeEvent) => void) | undefined;
  private closed = false;

  constructor(options: LocalVaultWriterOptions) {
    this.handle = options.handle;
    this.executor = options.handle.stores.executor;
    this.isWriteAllowed = options.isWriteAllowed;
    this.onReplicaChange = options.onReplicaChange;
  }

  markClosed(): void {
    this.closed = true;
  }

  private assertWritable(): void {
    if (this.closed) {
      throw new LocalVaultReadOnlyError(
        this.handle.vaultId,
        "VAULT_CLOSED",
        `Local vault "${this.handle.vaultId}" is closed`,
      );
    }
    if (this.handle.readOnlyDueToSchemaMismatch) {
      throw new LocalVaultReadOnlyError(
        this.handle.vaultId,
        "SCHEMA_MISMATCH_READ_ONLY",
        `Local vault "${this.handle.vaultId}" is read-only due to schema mismatch: ${this.handle.schemaMismatchDetail ?? "unknown"}`,
      );
    }
    if (this.handle.isFrozen()) {
      throw new LocalVaultReadOnlyError(
        this.handle.vaultId,
        "VAULT_FROZEN",
        `Local vault "${this.handle.vaultId}" is frozen during migration`,
      );
    }
    if (this.isWriteAllowed && !this.isWriteAllowed()) {
      throw new LocalVaultReadOnlyError(
        this.handle.vaultId,
        "WRITE_FENCED",
        `Local vault "${this.handle.vaultId}" write blocked by session fence`,
      );
    }
  }

  async upsertSpace(input: LocalVaultSpaceInput): Promise<void> {
    this.assertWritable();
    const nowIso = input.updatedAt ?? new Date().toISOString();
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, SPACE_TYPE, input.id);
      const data = buildLocalVaultSpaceData(existing ? existing.data : {}, input, nowIso);
      await upsertLocalEntityRowInTx(tx, {
        entityType: SPACE_TYPE,
        entityId: input.id,
        spaceId: input.id,
        scopeRootType: SPACE_TYPE,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data,
      });
    });
    this.onReplicaChange?.({
      upserts: [{ entityType: SPACE_TYPE, entityId: input.id, spaceId: input.id }],
      reason: "replica_delta",
    });
  }

  async deleteSpace(spaceId: string): Promise<void> {
    this.assertWritable();
    await this.deleteEntityHard(SPACE_TYPE, spaceId);
  }

  async upsertDocument(input: LocalVaultDocumentInput): Promise<void> {
    this.assertWritable();
    const nowIso = input.updatedAt ?? new Date().toISOString();
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, DOC_TYPE, input.id);
      const data = buildLocalVaultDocumentData(existing ? existing.data : {}, input, nowIso);
      await upsertLocalEntityRowInTx(tx, {
        entityType: DOC_TYPE,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: DOC_TYPE,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data,
      });
      await refreshDocumentFtsInTx(tx, input.id, data, input.spaceId, nowIso);
    });
    this.onReplicaChange?.({
      upserts: [{ entityType: DOC_TYPE, entityId: input.id, spaceId: input.spaceId }],
      reason: "replica_delta",
    });
  }

  async upsertDailyNote(input: {
    readonly id: string;
    readonly spaceId: string;
    readonly dailyDate: string;
    readonly title?: string | undefined;
    readonly contentMarkdown: string;
    readonly tags?: readonly string[] | undefined;
    readonly updatedAt?: string | undefined;
  }): Promise<void> {
    await this.upsertDocument({
      id: input.id,
      spaceId: input.spaceId,
      kind: DOCUMENT_KINDS.byKey.Article,
      title: input.title ?? input.dailyDate,
      dailyDate: input.dailyDate,
      contentMarkdown: input.contentMarkdown,
      tags: input.tags,
      updatedAt: input.updatedAt,
    });
  }

  async trashDocument(documentId: string, trashedAt = new Date().toISOString()): Promise<void> {
    await this.setDocumentTrashedAt(documentId, trashedAt);
  }

  async restoreDocument(documentId: string): Promise<void> {
    await this.setDocumentTrashedAt(documentId, null);
  }

  private async setDocumentTrashedAt(documentId: string, trashedAt: string | null): Promise<void> {
    this.assertWritable();
    const nowIso = new Date().toISOString();
    let spaceId: string | null = null;
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, DOC_TYPE, documentId);
      if (!existing) return;
      spaceId = readStr(existing.data, "spaceId");
      const nextData: Record<string, unknown> = { ...existing.data, trashedAt, updatedAt: nowIso };
      await upsertLocalEntityRowInTx(tx, {
        entityType: DOC_TYPE,
        entityId: documentId,
        spaceId,
        scopeRootType: DOC_TYPE,
        scopeRootId: documentId,
        version: existing.version + 1,
        updatedAt: nowIso,
        data: nextData,
      });
      await refreshDocumentFtsInTx(tx, documentId, nextData, spaceId, nowIso);
    });
    if (spaceId) {
      this.onReplicaChange?.({
        upserts: [{ entityType: DOC_TYPE, entityId: documentId, spaceId }],
        reason: "replica_delta",
      });
    }
  }

  async deleteDocument(documentId: string): Promise<void> {
    this.assertWritable();
    const deletes: { readonly entityType: OpenEntityType; readonly entityId: string }[] = [];
    await runInLocalVaultTx(this.executor, async (tx) => {
      await deleteDocumentFtsInTx(tx, documentId);
      const outlineRows = await tx.all<{ readonly entity_id: string }>(
        "SELECT entity_id FROM local_replica_entities WHERE entity_type = ? AND scope_root_type = ? AND scope_root_id = ?",
        [OUTLINE_NODE_TYPE, DOC_TYPE, documentId],
      );
      for (const row of outlineRows) {
        await deleteEntityRowsInTx(tx, OUTLINE_NODE_TYPE, row.entity_id);
        deletes.push({ entityType: OUTLINE_NODE_TYPE, entityId: row.entity_id });
      }
      const linkRows = await tx.all<{ readonly entity_id: string }>(
        "SELECT entity_id FROM local_replica_entities WHERE entity_type = ? AND scope_root_type = ? AND scope_root_id = ?",
        [LINK_TYPE, DOC_TYPE, documentId],
      );
      for (const row of linkRows) {
        await deleteEntityRowsInTx(tx, LINK_TYPE, row.entity_id);
        deletes.push({ entityType: LINK_TYPE, entityId: row.entity_id });
      }
      await deleteEntityRowsInTx(tx, DOC_TYPE, documentId);
      deletes.push({ entityType: DOC_TYPE, entityId: documentId });
    });
    this.onReplicaChange?.({
      deletes,
      reason: "replica_delete",
    });
  }

  /**
   * Incrementally mutates outline nodes by stable `nodeId`.
   * Untouched nodes keep their exact `nodeId`, order key, and payload intact.
   */
  async patchOutlineNodes(
    documentId: string,
    operations: readonly LocalOutlineNodePatchOp[],
  ): Promise<void> {
    this.assertWritable();
    if (operations.length === 0) return;
    const nowIso = new Date().toISOString();
    const { docSpaceId } = await runInLocalVaultTx(this.executor, (tx) =>
      patchLocalVaultOutlineNodesInTx(tx, documentId, operations, nowIso),
    );
    this.onReplicaChange?.({
      upserts: [
        {
          entityType: DOC_TYPE,
          entityId: documentId,
          ...(docSpaceId ? { spaceId: docSpaceId } : {}),
        },
      ],
      reason: "replica_delta",
    });
  }

  async upsertTask(input: LocalVaultTaskInput): Promise<void> {
    this.assertWritable();
    const nowIso = input.updatedAt ?? new Date().toISOString();
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, TASK_TYPE, input.id);
      const data = buildLocalVaultTaskData(existing ? existing.data : {}, input, nowIso);
      await upsertLocalEntityRowInTx(tx, {
        entityType: TASK_TYPE,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: TASK_TYPE,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data,
      });
    });
    this.onReplicaChange?.({
      upserts: [{ entityType: TASK_TYPE, entityId: input.id, spaceId: input.spaceId }],
      reason: "replica_delta",
    });
  }

  async toggleTaskCompleted(taskId: string, completed: boolean): Promise<void> {
    this.assertWritable();
    const nowIso = new Date().toISOString();
    let spaceId: string | null = null;
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, TASK_TYPE, taskId);
      if (!existing) return;
      spaceId = readStr(existing.data, "spaceId");
      await upsertLocalEntityRowInTx(tx, {
        entityType: TASK_TYPE,
        entityId: taskId,
        spaceId,
        scopeRootType: TASK_TYPE,
        scopeRootId: taskId,
        version: existing.version + 1,
        updatedAt: nowIso,
        data: {
          ...existing.data,
          statusId: completed ? "done" : "todo",
          completedAt: completed ? nowIso : null,
          updatedAt: nowIso,
        },
      });
    });
    if (spaceId) {
      this.onReplicaChange?.({
        upserts: [{ entityType: TASK_TYPE, entityId: taskId, spaceId }],
        reason: "replica_delta",
      });
    }
  }

  async deleteTask(taskId: string): Promise<void> {
    this.assertWritable();
    await this.deleteEntityHard(TASK_TYPE, taskId);
  }

  async upsertProject(input: LocalVaultProjectInput): Promise<void> {
    this.assertWritable();
    const nowIso = input.updatedAt ?? new Date().toISOString();
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, PROJECT_TYPE, input.id);
      const data = buildLocalVaultProjectData(existing ? existing.data : {}, input, nowIso);
      await upsertLocalEntityRowInTx(tx, {
        entityType: PROJECT_TYPE,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: PROJECT_TYPE,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data,
      });
    });
    this.onReplicaChange?.({
      upserts: [{ entityType: PROJECT_TYPE, entityId: input.id, spaceId: input.spaceId }],
      reason: "replica_delta",
    });
  }

  async deleteProject(projectId: string): Promise<void> {
    this.assertWritable();
    await this.deleteEntityHard(PROJECT_TYPE, projectId);
  }

  async upsertCustomObject(input: LocalVaultCustomObjectInput): Promise<void> {
    this.assertWritable();
    const nowIso = input.updatedAt ?? new Date().toISOString();
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, input.entityType, input.id);
      const data = buildLocalVaultCustomObjectData(existing ? existing.data : {}, input, nowIso);
      await upsertLocalEntityRowInTx(tx, {
        entityType: input.entityType,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: input.entityType,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data,
      });
    });
    this.onReplicaChange?.({
      upserts: [
        {
          entityType: input.entityType,
          entityId: input.id,
          ...(input.spaceId ? { spaceId: input.spaceId } : {}),
        },
      ],
      reason: "replica_delta",
    });
  }

  async deleteCustomObject(entityType: OpenEntityType, objectId: string): Promise<void> {
    this.assertWritable();
    await this.deleteEntityHard(entityType, objectId);
  }

  async upsertEntityLink(input: LocalVaultEntityLinkInput): Promise<void> {
    this.assertWritable();
    const nowIso = input.updatedAt ?? new Date().toISOString();
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, LINK_TYPE, input.id);
      const data = buildLocalVaultEntityLinkData(existing ? existing.data : {}, input, nowIso);
      await upsertLocalEntityRowInTx(tx, {
        entityType: LINK_TYPE,
        entityId: input.id,
        spaceId: input.srcSpaceId,
        scopeRootType: input.srcType,
        scopeRootId: input.srcId,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data,
      });
    });
    this.onReplicaChange?.({
      upserts: [{ entityType: LINK_TYPE, entityId: input.id, spaceId: input.srcSpaceId }],
      reason: "replica_delta",
    });
  }

  async deleteEntityLink(linkId: string): Promise<void> {
    this.assertWritable();
    await this.deleteEntityHard(LINK_TYPE, linkId);
  }

  async setEntityTags(
    entityType: OpenEntityType,
    entityId: string,
    tags: readonly string[],
  ): Promise<void> {
    this.assertWritable();
    const nowIso = new Date().toISOString();
    let spaceId: string | null = null;
    await runInLocalVaultTx(this.executor, async (tx) => {
      const existing = await readExistingVersionInTx(tx, entityType, entityId);
      if (!existing) return;
      spaceId = readStr(existing.data, "spaceId");
      const cleanedTags = [
        ...new Set(tags.map((t) => stripTagPrefix(t).trim().toLowerCase()).filter(Boolean)),
      ];
      const nextData = { ...existing.data, tags: cleanedTags, updatedAt: nowIso };
      await upsertLocalEntityRowInTx(tx, {
        entityType,
        entityId,
        spaceId,
        scopeRootType: entityType,
        scopeRootId: entityId,
        version: existing.version + 1,
        updatedAt: nowIso,
        data: nextData,
      });
      if (entityType === DOC_TYPE) {
        await refreshDocumentFtsInTx(tx, entityId, nextData, spaceId, nowIso);
      }
    });
    this.onReplicaChange?.({
      upserts: [{ entityType, entityId, ...(spaceId ? { spaceId } : {}) }],
      reason: "replica_delta",
    });
  }

  private async deleteEntityHard(entityType: OpenEntityType, entityId: string): Promise<void> {
    await runInLocalVaultTx(this.executor, async (tx) => {
      await deleteEntityRowsInTx(tx, entityType, entityId);
    });
    this.onReplicaChange?.({
      deletes: [{ entityType, entityId }],
      reason: "replica_delete",
    });
  }

  async searchLocal(
    query: string,
    options?: SyncSearchEnrichedQueryOptions,
  ): Promise<SyncSearchEnrichedHit[]> {
    return this.handle.stores.searchIndex.searchEnriched(query, options);
  }
}
