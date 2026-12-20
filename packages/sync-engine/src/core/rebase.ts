import {
  isKnownSyncEntityType,
  isPlainRecord,
  markdownToPlainText,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  type DocumentId,
  type OpenEntityType,
  type SyncMutationOp,
  type SyncPushMutationResult,
} from "@inkade/core";
import type {
  ActiveEditorRebaseEvent,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
  OutboxTxContext,
} from "../types/index.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";
import { settleConflictInTx, settleMergedInTx } from "./rebase-merge.ts";
import {
  settleAppliedInTx,
  settleRedirectedInTx,
  settleRejectedInTx,
} from "./rebase-outbox.ts";
import {
  applySettledBatchToReplica,
  applySettledEntityToReplica,
  isDeleteSyncMutationOp,
  pruneDiscardedDailyAppendOptimistic,
  pruneDiscardedNonDailyOptimistic,
} from "./rebase-replica.ts";

export async function reconcileRejectedReplica(input: {
  readonly replicaStore: LocalReplicaStore;
  readonly op: SyncMutationOp;
  readonly result: SyncPushMutationResult;
  readonly nowIso: string;
}): Promise<{
  readonly searchUpsertDoc?: Record<string, unknown> | undefined;
  readonly searchDeleteDocId?: DocumentId | undefined;
  readonly searchDeleteDocIds?: readonly DocumentId[] | undefined;
}> {
  const { replicaStore, op, result, nowIso } = input;
  const meta = await replicaStore.getMeta();

  if (result.entity !== undefined && isPlainRecord(result.entity)) {
    const entityType = result.entityType ?? inferSyncEntityTypeFromOp(op);
    if (isKnownSyncEntityType(entityType)) {
      const entityId =
        result.canonicalEntityId ??
        (typeof result.entity.id === "string"
          ? result.entity.id
          : (result.entityId ?? (op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId)));
      const existing = await replicaStore.getEntity(entityType, entityId);
      // Clear stale optimistic entry with higher local updatedAt before writing authoritative server state.
      if (existing) {
        await replicaStore.deleteEntity(entityType, entityId);
      }
      const fallbackSeq = Math.max(1, meta?.lastSeq ?? 0, existing?.syncSeq ?? 0);
      return applySettledEntityToReplica(
        replicaStore,
        op,
        { ...result, syncSeq: result.syncSeq ?? fallbackSeq },
        nowIso,
      );
    }
  }

  if (op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    const dailyPrune = await pruneDiscardedDailyAppendOptimistic(replicaStore, op);
    if (dailyPrune.pruned) {
      return dailyPrune.deletedDocIds.length > 0
        ? { searchDeleteDocIds: dailyPrune.deletedDocIds }
        : {};
    }
  } else {
    const nonDailyPrune = await pruneDiscardedNonDailyOptimistic(replicaStore, op);
    if (nonDailyPrune.pruned) {
      return nonDailyPrune.deletedDocId ? { searchDeleteDocId: nonDailyPrune.deletedDocId } : {};
    }
  }

  // Optimistic mutation on an existing server entity rejected without payload: force checksum repair
  // in the active sync cycle to restore authoritative server state.
  if (meta && meta.lastChecksumAt !== null) {
    await replicaStore.putMeta({ ...meta, lastChecksumAt: null });
  }
  return {};
}

export interface SettlePushResultInput {
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly mutation: OutboxMutationRecord;
  readonly result: SyncPushMutationResult;
  readonly nowIso: string;
}

export interface SettlePushResultOutcome {
  readonly status: SyncPushMutationResult["status"];
  readonly editorRebase?: ActiveEditorRebaseEvent | undefined;
  readonly redirectAlias?:
    | {
        readonly entityType: OpenEntityType;
        readonly oldId: string;
        readonly canonicalId: string;
      }
    | undefined;
  readonly searchUpsertDoc?: Record<string, unknown> | undefined;
  readonly searchDeleteDocId?: DocumentId | undefined;
  readonly searchDeleteDocIds?: readonly DocumentId[] | undefined;
  readonly blockedMutationIds?: readonly string[] | undefined;
}

/**
 * Settles one in-flight mutation result using strict cross-DB crash ordering:
 * Step 1 applies the server entity monotonically to `replicaStore`,
 * Step 2 atomically updates/removes/rebases `outboxStore` in a single transaction.
 */
export async function settlePushResult(
  input: SettlePushResultInput,
): Promise<SettlePushResultOutcome> {
  const { replicaStore, outboxStore, mutation, result, nowIso } = input;
  let searchUpsertDoc: Record<string, unknown> | undefined;
  let searchDeleteDocId: DocumentId | undefined;
  let searchDeleteDocIds: DocumentId[] | undefined;

  // STEP 1: Write Replica FIRST with monotonic guard before mutating Outbox.
  const shouldApplyReplica =
    (result.status === SYNC_MUTATION_STATUSES.byKey.Applied ||
      result.status === SYNC_MUTATION_STATUSES.byKey.Merged ||
      result.status === SYNC_MUTATION_STATUSES.byKey.Redirected) &&
    (result.entity !== undefined ||
      result.assignedFields !== undefined ||
      isDeleteSyncMutationOp(mutation.op));

  if (shouldApplyReplica) {
    const replicaOutcome = await applySettledEntityToReplica(
      replicaStore,
      mutation.op,
      result,
      nowIso,
    );
    searchUpsertDoc = replicaOutcome.searchUpsertDoc;
    searchDeleteDocId = replicaOutcome.searchDeleteDocId;
    if (replicaOutcome.searchDeleteDocIds?.length) {
      searchDeleteDocIds = [...replicaOutcome.searchDeleteDocIds];
    }
  }

  let editorRebase: ActiveEditorRebaseEvent | undefined;
  let redirectAlias: SettlePushResultOutcome["redirectAlias"];
  let blockedMutationIds: string[] | undefined;
  let rejectedDidRebase = false;

  // STEP 2: Atomic single-tx Outbox settlement.
  await outboxStore.runAtomicOutboxTx(async (tx) => {
    const all = (await tx.getAllMutations()).sort((a, b) => a.clientSeq - b.clientSeq);
    switch (result.status) {
      case SYNC_MUTATION_STATUSES.byKey.Applied:
        await settleAppliedInTx(tx, all, mutation, result, nowIso);
        return;
      case SYNC_MUTATION_STATUSES.byKey.Redirected:
        redirectAlias = await settleRedirectedInTx(tx, all, mutation, result, nowIso);
        return;
      case SYNC_MUTATION_STATUSES.byKey.Merged:
        editorRebase = await settleMergedInTx(tx, all, mutation, result, nowIso);
        return;
      case SYNC_MUTATION_STATUSES.byKey.Conflict:
        await settleConflictInTx(tx, all, mutation, result, nowIso);
        return;
      case SYNC_MUTATION_STATUSES.byKey.Rejected: {
        const rejectedOutcome = await settleRejectedInTx(tx, all, mutation, result, nowIso);
        blockedMutationIds = rejectedOutcome.blockedMutationIds;
        rejectedDidRebase = rejectedOutcome.rebased;
        return;
      }
    }
  });

  if (result.status === SYNC_MUTATION_STATUSES.byKey.Rejected && !rejectedDidRebase) {
    const rollbackOutcome = await reconcileRejectedReplica({
      replicaStore,
      op: mutation.op,
      result,
      nowIso,
    });
    searchUpsertDoc = rollbackOutcome.searchUpsertDoc ?? searchUpsertDoc;
    searchDeleteDocId = rollbackOutcome.searchDeleteDocId ?? searchDeleteDocId;
    if (rollbackOutcome.searchDeleteDocIds?.length) {
      searchDeleteDocIds = [...(searchDeleteDocIds ?? []), ...rollbackOutcome.searchDeleteDocIds];
    }
  }

  if (
    searchUpsertDoc &&
    typeof searchUpsertDoc.contentText !== "string" &&
    typeof searchUpsertDoc.contentMarkdown === "string"
  ) {
    searchUpsertDoc = {
      ...searchUpsertDoc,
      contentText: markdownToPlainText(searchUpsertDoc.contentMarkdown),
    };
  }

  return {
    status: result.status,
    ...(editorRebase !== undefined ? { editorRebase } : {}),
    ...(redirectAlias !== undefined ? { redirectAlias } : {}),
    ...(searchUpsertDoc !== undefined ? { searchUpsertDoc } : {}),
    ...(searchDeleteDocId !== undefined ? { searchDeleteDocId } : {}),
    ...(searchDeleteDocIds !== undefined ? { searchDeleteDocIds } : {}),
    ...(blockedMutationIds !== undefined ? { blockedMutationIds } : {}),
  };
}

export interface SettlePushBatchEntry {
  readonly mutation: OutboxMutationRecord;
  readonly result: SyncPushMutationResult;
  readonly deferredGroupAborted?: boolean | undefined;
}

export interface SettlePushBatchItemOutcome {
  readonly mutation: OutboxMutationRecord;
  readonly result: SyncPushMutationResult;
  readonly outcome: SettlePushResultOutcome;
  readonly cascadeBlockedWithoutSettle: boolean;
}

function shouldApplyResultToReplica(
  mutation: OutboxMutationRecord,
  result: SyncPushMutationResult,
): boolean {
  return (
    (result.status === SYNC_MUTATION_STATUSES.byKey.Applied ||
      result.status === SYNC_MUTATION_STATUSES.byKey.Merged ||
      result.status === SYNC_MUTATION_STATUSES.byKey.Redirected) &&
    (result.entity !== undefined ||
      result.assignedFields !== undefined ||
      isDeleteSyncMutationOp(mutation.op))
  );
}

function normalizeSearchUpsertDoc(
  searchUpsertDoc: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (
    searchUpsertDoc &&
    typeof searchUpsertDoc.contentText !== "string" &&
    typeof searchUpsertDoc.contentMarkdown === "string"
  ) {
    return {
      ...searchUpsertDoc,
      contentText: markdownToPlainText(searchUpsertDoc.contentMarkdown),
    };
  }
  return searchUpsertDoc;
}

function createCachedOutboxTx(tx: OutboxTxContext, initialAll: readonly OutboxMutationRecord[]) {
  const byId = new Map(initialAll.map((m) => [m.mutationId, m]));
  const pendingDeletes = new Set<string>();
  let sortedCache = [...initialAll].sort((a, b) => a.clientSeq - b.clientSeq);
  let dirty = false;

  const getAll = (): OutboxMutationRecord[] => {
    if (dirty) {
      sortedCache = [...byId.values()].sort((a, b) => a.clientSeq - b.clientSeq);
      dirty = false;
    }
    return sortedCache;
  };

  const proxy: OutboxTxContext = {
    nextClientSeq: () => tx.nextClientSeq(),
    getAllMutations: () => Promise.resolve(getAll()),
    putMutation: async (record) => {
      pendingDeletes.delete(record.mutationId);
      byId.set(record.mutationId, record);
      dirty = true;
      await tx.putMutation(record);
    },
    deleteMutation: (mutationId) => {
      pendingDeletes.add(mutationId);
      byId.delete(mutationId);
      dirty = true;
      return Promise.resolve();
    },
    deleteMutations: (mutationIds) => {
      for (const id of mutationIds) {
        pendingDeletes.add(id);
        byId.delete(id);
      }
      dirty = true;
      return Promise.resolve();
    },
    putDeadLetter: (record) => tx.putDeadLetter(record),
    deleteDeadLetter: (mutationId) => tx.deleteDeadLetter(mutationId),
    putAlias: (entityType, clientEntityId, canonicalEntityId) =>
      tx.putAlias(entityType, clientEntityId, canonicalEntityId),
    putMergeReview: (review) => tx.putMergeReview(review),
  };

  return {
    proxy,
    getAll,
    getMutationById: (id: string) => byId.get(id),
    flushDeletes: async (): Promise<void> => {
      if (pendingDeletes.size === 0) return;
      const ids = [...pendingDeletes];
      pendingDeletes.clear();
      if (typeof tx.deleteMutations === "function") {
        await tx.deleteMutations(ids);
        return;
      }
      for (const id of ids) {
        await tx.deleteMutation(id);
      }
    },
  };
}

async function settleOneEntryInCachedTx(args: {
  readonly cachedTx: ReturnType<typeof createCachedOutboxTx>;
  readonly entry: SettlePushBatchEntry;
  readonly cascadeBlockedInBatch: Set<string>;
  readonly conflictBlockedByGroup: Map<string, string>;
  readonly rebasedGroups: Set<string>;
  readonly nowIso: string;
}): Promise<{
  readonly editorRebase?: ActiveEditorRebaseEvent | undefined;
  readonly redirectAlias?: SettlePushResultOutcome["redirectAlias"];
  readonly blockedMutationIds?: readonly string[] | undefined;
  readonly rejectedDidRebase: boolean;
  readonly cascadeBlockedWithoutSettle: boolean;
}> {
  const {
    cachedTx,
    entry,
    cascadeBlockedInBatch,
    conflictBlockedByGroup,
    rebasedGroups,
    nowIso,
  } = args;
  const liveMutation = cachedTx.getMutationById(entry.mutation.mutationId) ?? entry.mutation;
  if (
    cascadeBlockedInBatch.has(entry.mutation.mutationId) &&
    entry.result.status === SYNC_MUTATION_STATUSES.byKey.Rejected
  ) {
    await cachedTx.proxy.putMutation({
      ...liveMutation,
      status: "blocked_by_dependency",
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      lastErrorMessage: "Blocked by dead-lettered upstream dependency",
      updatedAt: nowIso,
    });
    return { rejectedDidRebase: false, cascadeBlockedWithoutSettle: true };
  }
  const conflictRootId =
    entry.deferredGroupAborted && liveMutation.groupId
      ? conflictBlockedByGroup.get(liveMutation.groupId)
      : undefined;
  if (conflictRootId !== undefined && entry.result.status === SYNC_MUTATION_STATUSES.byKey.Rejected) {
    await cachedTx.proxy.putMutation({
      ...liveMutation,
      status: "blocked_by_dependency",
      lastErrorCode: "DEPENDENCY_CONFLICT",
      lastErrorMessage: `Blocked by conflicting group mutation ${conflictRootId}`,
      updatedAt: nowIso,
    });
    return { rejectedDidRebase: false, cascadeBlockedWithoutSettle: true };
  }
  if (
    entry.deferredGroupAborted &&
    liveMutation.groupId &&
    rebasedGroups.has(liveMutation.groupId) &&
    entry.result.status === SYNC_MUTATION_STATUSES.byKey.Rejected
  ) {
    await cachedTx.proxy.putMutation({
      ...liveMutation,
      status: "pending",
      retryCount: 0,
      lastErrorCode: null,
      lastErrorMessage: null,
      nextRetryAt: 0,
      updatedAt: nowIso,
    });
    return { rejectedDidRebase: true, cascadeBlockedWithoutSettle: true };
  }

  const all = cachedTx.getAll();
  switch (entry.result.status) {
    case SYNC_MUTATION_STATUSES.byKey.Applied:
      await settleAppliedInTx(cachedTx.proxy, all, liveMutation, entry.result, nowIso);
      return { rejectedDidRebase: false, cascadeBlockedWithoutSettle: false };
    case SYNC_MUTATION_STATUSES.byKey.Redirected: {
      const redirectAlias = await settleRedirectedInTx(
        cachedTx.proxy,
        all,
        liveMutation,
        entry.result,
        nowIso,
      );
      return {
        ...(redirectAlias !== undefined ? { redirectAlias } : {}),
        rejectedDidRebase: false,
        cascadeBlockedWithoutSettle: false,
      };
    }
    case SYNC_MUTATION_STATUSES.byKey.Merged: {
      const editorRebase = await settleMergedInTx(
        cachedTx.proxy,
        all,
        liveMutation,
        entry.result,
        nowIso,
      );
      return { editorRebase, rejectedDidRebase: false, cascadeBlockedWithoutSettle: false };
    }
    case SYNC_MUTATION_STATUSES.byKey.Conflict:
      await settleConflictInTx(cachedTx.proxy, all, liveMutation, entry.result, nowIso);
      if (liveMutation.groupId) {
        conflictBlockedByGroup.set(liveMutation.groupId, liveMutation.mutationId);
      }
      return { rejectedDidRebase: false, cascadeBlockedWithoutSettle: false };
    case SYNC_MUTATION_STATUSES.byKey.Rejected: {
      const rejectedOutcome = await settleRejectedInTx(
        cachedTx.proxy,
        all,
        liveMutation,
        entry.result,
        nowIso,
      );
      for (const blockedId of rejectedOutcome.blockedMutationIds) {
        cascadeBlockedInBatch.add(blockedId);
      }
      if (rejectedOutcome.rebased && liveMutation.groupId) {
        rebasedGroups.add(liveMutation.groupId);
      }
      return {
        blockedMutationIds: rejectedOutcome.blockedMutationIds,
        rejectedDidRebase: rejectedOutcome.rebased,
        cascadeBlockedWithoutSettle: false,
      };
    }
  }
}

/**
 * Settles an entire push batch using strict cross-DB crash ordering in O(1) SQLite transactions:
 * Step 1 applies all authoritative server entities monotonically to `replicaStore` in one batch,
 * Step 2 settles all outbox entries (non-deferred first, then `GROUP_ABORTED`) in one atomic tx
 * with a batched delete, and Step 3 reconciles any non-rebased rejections against `replicaStore`.
 */
export async function settlePushBatch(input: {
  readonly replicaStore: LocalReplicaStore;
  readonly outboxStore: LocalOutboxStore;
  readonly entries: readonly SettlePushBatchEntry[];
  readonly nowIso: string;
}): Promise<SettlePushBatchItemOutcome[]> {
  const { replicaStore, outboxStore, entries, nowIso } = input;
  if (entries.length === 0) return [];

  const nonDeferred = entries.filter((entry) => !entry.deferredGroupAborted);
  const deferred = entries.filter((entry) => entry.deferredGroupAborted);
  const replicaItems = nonDeferred
    .filter((entry) => shouldApplyResultToReplica(entry.mutation, entry.result))
    .map((entry) => ({
      mutationId: entry.mutation.mutationId,
      op: entry.mutation.op,
      result: entry.result,
    }));

  // STEP 1: Write Replica FIRST with monotonic guard before mutating Outbox.
  const replicaBatchOutcome = await applySettledBatchToReplica(replicaStore, replicaItems, nowIso);

  // STEP 2: Atomic single-tx Outbox settlement for the entire batch.
  const txResults: Array<{
    readonly entry: SettlePushBatchEntry;
    readonly editorRebase?: ActiveEditorRebaseEvent | undefined;
    readonly redirectAlias?: SettlePushResultOutcome["redirectAlias"];
    readonly blockedMutationIds?: readonly string[] | undefined;
    readonly rejectedDidRebase: boolean;
    readonly cascadeBlockedWithoutSettle: boolean;
  }> = [];
  const cascadeBlockedInBatch = new Set<string>();
  const conflictBlockedByGroup = new Map<string, string>();
  const rebasedGroups = new Set<string>();

  await outboxStore.runAtomicOutboxTx(async (tx) => {
    const initialAll = await tx.getAllMutations();
    const cachedTx = createCachedOutboxTx(tx, initialAll);
    for (const entry of [...nonDeferred, ...deferred]) {
      const settled = await settleOneEntryInCachedTx({
        cachedTx,
        entry,
        cascadeBlockedInBatch,
        conflictBlockedByGroup,
        rebasedGroups,
        nowIso,
      });
      txResults.push({ entry, ...settled });
    }
    await cachedTx.flushDeletes();
  });

  // STEP 3: Reconcile any non-rebased rejections against Replica after Outbox commits.
  const outcomes: SettlePushBatchItemOutcome[] = [];
  for (const item of txResults) {
    const mutId = item.entry.mutation.mutationId;
    let searchUpsertDoc = replicaBatchOutcome.searchUpsertByMutationId.get(mutId);
    let searchDeleteDocId = replicaBatchOutcome.searchDeleteDocIdByMutationId.get(mutId);
    const batchDeleteIds = replicaBatchOutcome.searchDeleteDocIdsByMutationId.get(mutId);
    let searchDeleteDocIds: DocumentId[] | undefined = batchDeleteIds
      ? [...batchDeleteIds]
      : undefined;

    if (
      !item.cascadeBlockedWithoutSettle &&
      item.entry.result.status === SYNC_MUTATION_STATUSES.byKey.Rejected &&
      !item.rejectedDidRebase
    ) {
      const rollbackOutcome = await reconcileRejectedReplica({
        replicaStore,
        op: item.entry.mutation.op,
        result: item.entry.result,
        nowIso,
      });
      searchUpsertDoc = rollbackOutcome.searchUpsertDoc ?? searchUpsertDoc;
      searchDeleteDocId = rollbackOutcome.searchDeleteDocId ?? searchDeleteDocId;
      if (rollbackOutcome.searchDeleteDocIds?.length) {
        searchDeleteDocIds = [...(searchDeleteDocIds ?? []), ...rollbackOutcome.searchDeleteDocIds];
      }
    }

    const normalizedUpsert = normalizeSearchUpsertDoc(searchUpsertDoc);
    outcomes.push({
      mutation: item.entry.mutation,
      result: item.entry.result,
      cascadeBlockedWithoutSettle: item.cascadeBlockedWithoutSettle,
      outcome: {
        status: item.entry.result.status,
        ...(item.editorRebase !== undefined ? { editorRebase: item.editorRebase } : {}),
        ...(item.redirectAlias !== undefined ? { redirectAlias: item.redirectAlias } : {}),
        ...(normalizedUpsert !== undefined ? { searchUpsertDoc: normalizedUpsert } : {}),
        ...(searchDeleteDocId !== undefined ? { searchDeleteDocId } : {}),
        ...(searchDeleteDocIds !== undefined ? { searchDeleteDocIds } : {}),
        ...(item.blockedMutationIds !== undefined
          ? { blockedMutationIds: item.blockedMutationIds }
          : {}),
      },
    });
  }
  return outcomes;
}
