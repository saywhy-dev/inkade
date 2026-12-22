import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  isPlainRecord,
  stripTagPrefix,
  type OpenEntityType,
} from "@inkade/core";
import type { SyncSearchEnrichedHit, SyncSearchEnrichedQueryOptions } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema, type SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { readLocalVaultRegistry } from "./local-vault-registry.ts";
import { resolveLocalVaultDbName, type LocalVaultId } from "./local-vault-id.ts";
import {
  collectOutlineTextInTx,
  deleteDocumentFtsInTx,
  deleteEntityRowsInTx,
  LOCAL_VAULT_COMMIT_SEQ_META_KEY,
  readExistingVersionInTx,
  readStr,
  readStrOrEmpty,
  readTagsFromData,
  runInLocalVaultTx,
  upsertDocumentFtsInTx,
  upsertLocalEntityRowInTx,
} from "./local-vault-sqlite-ops.ts";
import { applyMobileSqlitePragmas } from "./sync-sqlite-maintenance.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  MOBILE_SYNC_SCHEMA_CONTRACT_KEY,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "./sync-sqlite-store.ts";

export { LOCAL_VAULT_COMMIT_SEQ_META_KEY };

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

interface ExpoSqliteOpenModule {
  openDatabaseAsync(dbName: string): Promise<ExpoSqliteDatabaseLike>;
}

function isExpoSqliteOpenModule(value: unknown): value is ExpoSqliteOpenModule {
  if (!value || typeof value !== "object") return false;
  return typeof (value as { readonly openDatabaseAsync?: unknown }).openDatabaseAsync === "function";
}

async function openExpoSqliteDatabase(dbName: string): Promise<ExpoSqliteDatabaseLike> {
  const loaded: unknown = await import("expo-sqlite");
  if (!isExpoSqliteOpenModule(loaded)) {
    throw new Error("expo-sqlite runtime unavailable");
  }
  return loaded.openDatabaseAsync(dbName);
}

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
 * and never runs `DROP_REPLICA_ZONE_SQL`.
 */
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
  const registryState = readLocalVaultRegistry();
  const registryEntry =
    registryState.status === "ok"
      ? registryState.value.vaults.find((entry) => entry.vaultId === vaultId)
      : undefined;
  const initiallyFrozen =
    registryEntry?.status === "migrated_snapshot" || registryEntry?.status === "archived";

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

export interface LocalVaultSpaceInput {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly parentId?: string | null | undefined;
  readonly icon?: string | null | undefined;
  readonly color?: string | null | undefined;
  readonly defaultKind?: "outline" | "article" | "clip" | null | undefined;
  readonly sortOrder?: number | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultDocumentInput {
  readonly id: string;
  readonly spaceId: string;
  readonly kind: "outline" | "article" | "clip";
  readonly title: string;
  readonly slug?: string | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly contentText?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly aliases?: readonly string[] | undefined;
  readonly docStatus?: string | null | undefined;
  readonly dailyDate?: string | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly icon?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly visibility?: "user" | "system_hidden" | undefined;
  readonly properties?: Readonly<Record<string, unknown>> | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultOutlineNodeInput {
  readonly id: string;
  readonly parentNodeId?: string | null | undefined;
  readonly orderKey: string;
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export type LocalOutlineNodePatchOp =
  | { readonly op: "upsert"; readonly node: LocalVaultOutlineNodeInput }
  | { readonly op: "delete"; readonly nodeId: string };

export interface LocalVaultTaskInput {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly statusId?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly priority?: string | undefined;
  readonly orderKey?: string | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly completedAt?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultProjectInput {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly statusId?: string | undefined;
  readonly summary?: string | undefined;
  readonly orderKey?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultCustomObjectInput {
  readonly entityType: OpenEntityType;
  readonly id: string;
  readonly spaceId: string | null;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly data: Readonly<Record<string, unknown>>;
  readonly tags?: readonly string[] | undefined;
  readonly coverBlobId?: string | null | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
}

export interface LocalVaultEntityLinkInput {
  readonly id: string;
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: string;
  readonly dstType: OpenEntityType;
  readonly dstId: string | null;
  readonly dstSpaceId?: string | null | undefined;
  readonly relationKind: string;
  readonly label?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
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
      const prevData = existing ? existing.data : {};
      const data: Record<string, unknown> = {
        id: input.id,
        slug: input.slug,
        name: input.name,
        parentId: input.parentId ?? null,
        icon: input.icon ?? null,
        color: input.color ?? null,
        defaultKind: input.defaultKind ?? null,
        sortOrder: input.sortOrder ?? 0,
        createdAt: input.createdAt ?? readStr(prevData, "createdAt") ?? nowIso,
        updatedAt: nowIso,
      };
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
      const prev = existing ? existing.data : {};
      const markdown = input.contentMarkdown ?? readStrOrEmpty(prev, "contentMarkdown");
      const text = input.contentText ?? markdown;
      const tags = input.tags ? [...input.tags] : readTagsFromData(prev);
      const trashedAt = input.trashedAt !== undefined ? input.trashedAt : readStr(prev, "trashedAt");
      const visibility = input.visibility ?? readStr(prev, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User;
      const prevAliases = Array.isArray(prev["aliases"]) ? (prev["aliases"] as unknown[]) : [];
      const data: Record<string, unknown> = {
        ...prev,
        id: input.id,
        spaceId: input.spaceId,
        kind: input.kind,
        title: input.title,
        slug: input.slug ?? readStr(prev, "slug") ?? input.id,
        contentMarkdown: markdown,
        contentText: text,
        tags,
        aliases: input.aliases ? [...input.aliases] : prevAliases,
        docStatus: input.docStatus !== undefined ? input.docStatus : readStr(prev, "docStatus"),
        dailyDate: input.dailyDate !== undefined ? input.dailyDate : readStr(prev, "dailyDate"),
        sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : readStr(prev, "sourceUrl"),
        icon: input.icon !== undefined ? input.icon : readStr(prev, "icon"),
        pinned: input.pinned ?? prev["pinned"] === true,
        visibility,
        trustTier: "owner_authored",
        properties: input.properties ?? (isPlainRecord(prev["properties"]) ? prev["properties"] : {}),
        trashedAt,
        createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
        updatedAt: nowIso,
      };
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
      const outlineText =
        input.kind === DOCUMENT_KINDS.byKey.Outline ? await collectOutlineTextInTx(tx, input.id) : "";
      await upsertDocumentFtsInTx(tx, {
        id: input.id,
        spaceId: input.spaceId,
        updatedAt: nowIso,
        title: input.title,
        tags,
        body: outlineText ? `${text}\n${outlineText}` : text,
        trashedAt,
        visibility,
      });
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
      const outlineText =
        readStr(nextData, "kind") === DOCUMENT_KINDS.byKey.Outline
          ? await collectOutlineTextInTx(tx, documentId)
          : "";
      const body = readStr(nextData, "contentText") ?? readStrOrEmpty(nextData, "contentMarkdown");
      await upsertDocumentFtsInTx(tx, {
        id: documentId,
        spaceId: spaceId ?? "spc_unknown",
        updatedAt: nowIso,
        title: readStrOrEmpty(nextData, "title"),
        tags: readTagsFromData(nextData),
        body: outlineText ? `${body}\n${outlineText}` : body,
        trashedAt,
        visibility: readStr(nextData, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User,
      });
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
    await runInLocalVaultTx(this.executor, async (tx) => {
      await deleteDocumentFtsInTx(tx, documentId);
      const outlineRows = await tx.all<{ readonly entity_id: string }>(
        "SELECT entity_id FROM local_replica_entities WHERE entity_type = ? AND scope_root_id = ?",
        [OUTLINE_NODE_TYPE, documentId],
      );
      for (const row of outlineRows) {
        await deleteEntityRowsInTx(tx, OUTLINE_NODE_TYPE, row.entity_id);
      }
      await deleteEntityRowsInTx(tx, DOC_TYPE, documentId);
    });
    this.onReplicaChange?.({
      deletes: [{ entityType: DOC_TYPE, entityId: documentId }],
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
    let docSpaceId: string | null = null;
    await runInLocalVaultTx(this.executor, async (tx) => {
      const parentDoc = await readExistingVersionInTx(tx, DOC_TYPE, documentId);
      docSpaceId = parentDoc ? readStr(parentDoc.data, "spaceId") : null;

      for (const op of operations) {
        if (op.op === "delete") {
          const existing = await readExistingVersionInTx(tx, OUTLINE_NODE_TYPE, op.nodeId);
          if (!existing) continue;
          await upsertLocalEntityRowInTx(tx, {
            entityType: OUTLINE_NODE_TYPE,
            entityId: op.nodeId,
            spaceId: docSpaceId,
            scopeRootType: DOC_TYPE,
            scopeRootId: documentId,
            version: existing.version + 1,
            updatedAt: nowIso,
            data: { ...existing.data, deletedAt: nowIso, updatedAt: nowIso },
          });
          continue;
        }
        const existing = await readExistingVersionInTx(tx, OUTLINE_NODE_TYPE, op.node.id);
        const existingData = existing ? existing.data : {};
        const nodeUpdatedAt = op.node.updatedAt ?? nowIso;
        await upsertLocalEntityRowInTx(tx, {
          entityType: OUTLINE_NODE_TYPE,
          entityId: op.node.id,
          spaceId: docSpaceId,
          scopeRootType: DOC_TYPE,
          scopeRootId: documentId,
          version: (existing?.version ?? 0) + 1,
          updatedAt: nodeUpdatedAt,
          data: {
            ...existingData,
            id: op.node.id,
            documentId,
            parentNodeId: op.node.parentNodeId ?? null,
            orderKey: op.node.orderKey,
            contentMarkdown: op.node.contentMarkdown,
            contentText: op.node.contentMarkdown,
            noteMarkdown: op.node.noteMarkdown !== undefined ? op.node.noteMarkdown : "",
            checked: op.node.checked ?? null,
            collapsed: op.node.collapsed ?? false,
            deletedAt: null,
            createdAt:
              op.node.createdAt ?? readStr(existingData, "createdAt") ?? nodeUpdatedAt,
            updatedAt: nodeUpdatedAt,
          },
        });
      }

      if (parentDoc) {
        const outlineText = await collectOutlineTextInTx(tx, documentId);
        const baseBody =
          readStr(parentDoc.data, "contentText") ?? readStrOrEmpty(parentDoc.data, "contentMarkdown");
        await upsertDocumentFtsInTx(tx, {
          id: documentId,
          spaceId: docSpaceId ?? "spc_unknown",
          updatedAt: nowIso,
          title: readStrOrEmpty(parentDoc.data, "title"),
          tags: readTagsFromData(parentDoc.data),
          body: outlineText ? `${baseBody}\n${outlineText}` : baseBody,
          trashedAt: readStr(parentDoc.data, "trashedAt"),
          visibility: readStr(parentDoc.data, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User,
        });
      }
    });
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
      const prev = existing ? existing.data : {};
      await upsertLocalEntityRowInTx(tx, {
        entityType: TASK_TYPE,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: TASK_TYPE,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data: {
          ...prev,
          id: input.id,
          spaceId: input.spaceId,
          title: input.title,
          statusId: input.statusId ?? readStr(prev, "statusId") ?? "todo",
          projectId: input.projectId !== undefined ? input.projectId : readStr(prev, "projectId"),
          dueDate: input.dueDate !== undefined ? input.dueDate : readStr(prev, "dueDate"),
          scheduledDate:
            input.scheduledDate !== undefined ? input.scheduledDate : readStr(prev, "scheduledDate"),
          priority: input.priority ?? readStr(prev, "priority") ?? "none",
          orderKey: input.orderKey ?? readStr(prev, "orderKey") ?? "a0",
          descriptionMarkdown:
            input.descriptionMarkdown ?? readStrOrEmpty(prev, "descriptionMarkdown"),
          descriptionText: input.descriptionMarkdown ?? readStrOrEmpty(prev, "descriptionText"),
          tags: input.tags ? [...input.tags] : readTagsFromData(prev),
          completedAt:
            input.completedAt !== undefined ? input.completedAt : readStr(prev, "completedAt"),
          trashedAt: input.trashedAt !== undefined ? input.trashedAt : readStr(prev, "trashedAt"),
          createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
          updatedAt: nowIso,
        },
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
      const prev = existing ? existing.data : {};
      await upsertLocalEntityRowInTx(tx, {
        entityType: PROJECT_TYPE,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: PROJECT_TYPE,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data: {
          ...prev,
          id: input.id,
          spaceId: input.spaceId,
          title: input.title,
          statusId: input.statusId ?? readStr(prev, "statusId") ?? "active",
          summary: input.summary ?? readStrOrEmpty(prev, "summary"),
          orderKey: input.orderKey ?? readStr(prev, "orderKey") ?? "a0",
          tags: input.tags ? [...input.tags] : readTagsFromData(prev),
          trashedAt: input.trashedAt !== undefined ? input.trashedAt : readStr(prev, "trashedAt"),
          createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
          updatedAt: nowIso,
        },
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
      const prev = existing ? existing.data : {};
      await upsertLocalEntityRowInTx(tx, {
        entityType: input.entityType,
        entityId: input.id,
        spaceId: input.spaceId,
        scopeRootType: input.entityType,
        scopeRootId: input.id,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data: {
          ...prev,
          id: input.id,
          typeId: input.entityType,
          spaceId: input.spaceId,
          title: input.title,
          summary: input.summary ?? readStrOrEmpty(prev, "summary"),
          icon: input.icon !== undefined ? input.icon : readStr(prev, "icon"),
          data: input.data,
          tags: input.tags ? [...input.tags] : readTagsFromData(prev),
          coverBlobId: input.coverBlobId ?? readStr(prev, "coverBlobId"),
          trustTier: "owner_authored",
          visibility: DOCUMENT_VISIBILITIES.byKey.User,
          trashedAt: input.trashedAt !== undefined ? input.trashedAt : readStr(prev, "trashedAt"),
          createdAt: input.createdAt ?? readStr(prev, "createdAt") ?? nowIso,
          updatedAt: nowIso,
        },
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
      const prevLinkData = existing ? existing.data : {};
      await upsertLocalEntityRowInTx(tx, {
        entityType: LINK_TYPE,
        entityId: input.id,
        spaceId: input.srcSpaceId,
        scopeRootType: input.srcType,
        scopeRootId: input.srcId,
        version: (existing?.version ?? 0) + 1,
        updatedAt: nowIso,
        data: {
          id: input.id,
          srcType: input.srcType,
          srcId: input.srcId,
          srcSpaceId: input.srcSpaceId,
          dstType: input.dstType,
          dstId: input.dstId,
          dstSpaceId: input.dstSpaceId ?? null,
          relationKind: input.relationKind,
          ...(input.label !== undefined ? { label: input.label } : {}),
          createdAt: input.createdAt ?? readStr(prevLinkData, "createdAt") ?? nowIso,
          updatedAt: nowIso,
        },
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
        const outlineText =
          readStr(nextData, "kind") === DOCUMENT_KINDS.byKey.Outline
            ? await collectOutlineTextInTx(tx, entityId)
            : "";
        const body = readStr(nextData, "contentText") ?? readStrOrEmpty(nextData, "contentMarkdown");
        await upsertDocumentFtsInTx(tx, {
          id: entityId,
          spaceId: spaceId ?? "spc_unknown",
          updatedAt: nowIso,
          title: readStrOrEmpty(nextData, "title"),
          tags: cleanedTags,
          body: outlineText ? `${body}\n${outlineText}` : body,
          trashedAt: readStr(nextData, "trashedAt"),
          visibility: readStr(nextData, "visibility") ?? DOCUMENT_VISIBILITIES.byKey.User,
        });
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
