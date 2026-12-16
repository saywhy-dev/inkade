import type {
  AutoMergeReviewRecord,
  DeadLetterRecord,
  EntityDeleteRef,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalReplicaStore,
  OutboxMutationRecord,
  OutboxTxContext,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncDiagnosticEntry,
} from "@inkade/sync-engine";
import type { ObjectQueryAST, ObjectQueryScopeFilter, OpenEntityType } from "@inkade/core";

export interface ReplicaChangeNotification {
  readonly upserts?: readonly {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
    readonly spaceId?: StoredSyncEntity["spaceId"];
    readonly scopeRootId?: StoredSyncEntity["scopeRootId"];
  }[];
  readonly deletes?: readonly {
    readonly entityType: OpenEntityType;
    readonly entityId: string;
  }[];
  readonly reset?: boolean | undefined;
}

function attachPrototype<T extends object>(wrapper: T, raw: T): T {
  const proto: unknown = Object.getPrototypeOf(raw);
  if (proto !== null && typeof proto === "object") {
    Object.setPrototypeOf(wrapper, proto);
  }
  return wrapper;
}

function runFencedAsync<T>(assertAllowed: () => void, exec: () => Promise<T>): Promise<T> {
  try {
    assertAllowed();
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  return exec();
}

export function createFencedReplicaStoreWrapper(
  raw: LocalReplicaStore,
  hooks: {
    readonly assertAllowed: () => void;
    readonly onReplicaChange?: ((delta: ReplicaChangeNotification) => void) | undefined;
  },
): LocalReplicaStore {
  const { assertAllowed, onReplicaChange } = hooks;
  const wrapper: LocalReplicaStore = {
    get namespace() {
      return raw.namespace;
    },
    getMeta: () => raw.getMeta(),
    putMeta: (meta: ReplicaSyncMeta) => runFencedAsync(assertAllowed, () => raw.putMeta(meta)),
    getEntity: <T = unknown>(entityType: OpenEntityType, entityId: string) =>
      raw.getEntity<T>(entityType, entityId),
    listEntities: <T = unknown>(
      entityType: OpenEntityType,
      filter?: Parameters<LocalReplicaStore["listEntities"]>[1],
    ) => raw.listEntities<T>(entityType, filter),
    listAllEntities: () => raw.listAllEntities(),
    applyEntriesMonotonic: (
      entries: readonly StoredSyncEntity[],
      deletes?: readonly EntityDeleteRef[],
      metaUpdate?: Partial<ReplicaSyncMeta>,
    ) =>
      runFencedAsync(assertAllowed, async () => {
        const res = await raw.applyEntriesMonotonic(entries, deletes, metaUpdate);
        const settledUpserts = entries.filter((entry) => entry.syncSeq > 0);
        if (
          onReplicaChange &&
          ((res.appliedCount > 0 && settledUpserts.length > 0) || (deletes?.length ?? 0) > 0)
        ) {
          onReplicaChange({
            ...(settledUpserts.length > 0
              ? {
                  upserts: settledUpserts.map((entry) => ({
                    entityType: entry.entityType,
                    entityId: entry.entityId,
                    ...(entry.spaceId ? { spaceId: entry.spaceId } : {}),
                    ...(entry.scopeRootId ? { scopeRootId: entry.scopeRootId } : {}),
                  })),
                }
              : {}),
            deletes: (deletes ?? []).map((del) => ({
              entityType: del.entityType,
              entityId: del.entityId,
            })),
          });
        }
        return res;
      }),
    deleteByRoot: (entityType: OpenEntityType, entityId: string) =>
      runFencedAsync(assertAllowed, async () => {
        const count = await raw.deleteByRoot(entityType, entityId);
        onReplicaChange?.({ deletes: [{ entityType, entityId }] });
        return count;
      }),
    deleteEntity: (entityType: OpenEntityType, entityId: string) =>
      runFencedAsync(assertAllowed, async () => {
        await raw.deleteEntity(entityType, entityId);
        onReplicaChange?.({ deletes: [{ entityType, entityId }] });
      }),
    computeLocalBucketChecksums: (entityTypes?: readonly OpenEntityType[]) =>
      raw.computeLocalBucketChecksums(entityTypes),
    saveSearchIndexChunks: (generation: string, seq: number, chunks: readonly string[]) =>
      runFencedAsync(assertAllowed, () => raw.saveSearchIndexChunks(generation, seq, chunks)),
    loadSearchIndexChunks: () => raw.loadSearchIndexChunks(),
    clearSearchIndexChunks: () => runFencedAsync(assertAllowed, () => raw.clearSearchIndexChunks()),
    clearAll: async () => {
      await raw.clearAll();
      onReplicaChange?.({ reset: true });
    },
    selfHealReset: () =>
      runFencedAsync(assertAllowed, async () => {
        await raw.selfHealReset();
        onReplicaChange?.({ reset: true });
      }),
    close: () => raw.close(),
    ...(raw.queryEntitiesByAst
      ? {
          queryEntitiesByAst: (ast: ObjectQueryAST, scopeFilter: ObjectQueryScopeFilter) =>
            raw.queryEntitiesByAst?.(ast, scopeFilter) ??
            Promise.reject(new Error("queryEntitiesByAst unavailable")),
        }
      : {}),
    ...(raw.queryEntityIdsByAst
      ? {
          queryEntityIdsByAst: (ast: ObjectQueryAST, scopeFilter: ObjectQueryScopeFilter) =>
            raw.queryEntityIdsByAst?.(ast, scopeFilter) ??
            Promise.reject(new Error("queryEntityIdsByAst unavailable")),
        }
      : {}),
    ...(raw.getEntitiesByKeys
      ? {
          getEntitiesByKeys: (keys: readonly string[]) =>
            raw.getEntitiesByKeys?.(keys) ??
            Promise.reject(new Error("getEntitiesByKeys unavailable")),
        }
      : {}),
  };
  return attachPrototype(wrapper, raw);
}

export function createFencedOutboxStoreWrapper(
  raw: LocalOutboxStore,
  hooks: {
    readonly assertAllowed: () => void;
    readonly onOutboxMutated?: (() => void) | undefined;
  },
): LocalOutboxStore {
  const { assertAllowed, onOutboxMutated } = hooks;
  const runAndNotify = <T>(exec: () => Promise<T>): Promise<T> =>
    runFencedAsync(assertAllowed, async () => {
      const result = await exec();
      onOutboxMutated?.();
      return result;
    });

  const wrapper: LocalOutboxStore = {
    get namespace() {
      return raw.namespace;
    },
    enqueue: (record: OutboxMutationRecord) => runAndNotify(() => raw.enqueue(record)),
    listMutations: (filter?: Parameters<LocalOutboxStore["listMutations"]>[0]) =>
      raw.listMutations(filter),
    getMutation: (mutationId: string) => raw.getMutation(mutationId),
    updateMutation: (
      mutationId: string,
      updater: (prev: OutboxMutationRecord) => OutboxMutationRecord,
    ) => runAndNotify(() => raw.updateMutation(mutationId, updater)),
    runAtomicOutboxTx: <T>(fn: (tx: OutboxTxContext) => Promise<T>) =>
      runAndNotify(() => raw.runAtomicOutboxTx(fn)),
    listDeadLetters: () => raw.listDeadLetters(),
    putDeadLetter: (record: DeadLetterRecord) =>
      runFencedAsync(assertAllowed, () => raw.putDeadLetter(record)),
    deleteDeadLetter: (mutationId: string) => runAndNotify(() => raw.deleteDeadLetter(mutationId)),
    putPendingBlob: (blob: LocalPendingBlobRecord) =>
      runFencedAsync(assertAllowed, () => raw.putPendingBlob(blob)),
    getPendingBlob: (attachmentId) => raw.getPendingBlob(attachmentId),
    listPendingBlobs: () => raw.listPendingBlobs(),
    listPendingBlobSummaries: () => raw.listPendingBlobSummaries(),
    updatePendingBlob: (attachmentId, patch) =>
      runFencedAsync(assertAllowed, () => raw.updatePendingBlob(attachmentId, patch)),
    deletePendingBlob: (attachmentId) =>
      runFencedAsync(assertAllowed, () => raw.deletePendingBlob(attachmentId)),
    appendDiagnostic: (entry: SyncDiagnosticEntry) => raw.appendDiagnostic(entry),
    listDiagnostics: () => raw.listDiagnostics(),
    putMergeReview: (review: AutoMergeReviewRecord) =>
      runFencedAsync(assertAllowed, () => raw.putMergeReview(review)),
    listMergeReviews: () => raw.listMergeReviews(),
    listMergeReviewSummaries: () => raw.listMergeReviewSummaries(),
    dismissMergeReview: (reviewId: string) => runAndNotify(() => raw.dismissMergeReview(reviewId)),
    putAlias: (entityType: OpenEntityType, clientEntityId: string, canonicalEntityId: string) =>
      runAndNotify(() => raw.putAlias(entityType, clientEntityId, canonicalEntityId)),
    listAliases: () => raw.listAliases(),
    nextClientSeq: () => runFencedAsync(assertAllowed, () => raw.nextClientSeq()),
    getPendingCount: () => raw.getPendingCount(),
    exportEscapeBundle: () => raw.exportEscapeBundle(),
    clearAll: () => raw.clearAll(),
    close: () => raw.close(),
  };
  return attachPrototype(wrapper, raw);
}
