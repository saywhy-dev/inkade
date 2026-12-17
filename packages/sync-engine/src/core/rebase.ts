import {
  isKnownSyncEntityType,
  isPlainRecord,
  markdownToPlainText,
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
} from "../types/index.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";
import { settleConflictInTx, settleMergedInTx } from "./rebase-merge.ts";
import {
  settleAppliedInTx,
  settleRedirectedInTx,
  settleRejectedInTx,
} from "./rebase-outbox.ts";
import {
  applySettledEntityToReplica,
  isDeleteSyncMutationOp,
  pruneDiscardedDailyAppendOptimistic,
  pruneDiscardedNonDailyOptimistic,
} from "./rebase-replica.ts";

async function reconcileRejectedReplica(input: {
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
          : (result.entityId ?? (op.op === "prose.patch" ? op.documentId : op.entityId)));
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

  if (op.op === "daily.append") {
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
    (result.status === "applied" ||
      result.status === "merged" ||
      result.status === "redirected") &&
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
      case "applied":
        await settleAppliedInTx(tx, all, mutation, result, nowIso);
        return;
      case "redirected":
        redirectAlias = await settleRedirectedInTx(tx, all, mutation, result, nowIso);
        return;
      case "merged":
        editorRebase = await settleMergedInTx(tx, all, mutation, result, nowIso);
        return;
      case "conflict":
        await settleConflictInTx(tx, all, mutation, result, nowIso);
        return;
      case "rejected": {
        const rejectedOutcome = await settleRejectedInTx(tx, all, mutation, result, nowIso);
        blockedMutationIds = rejectedOutcome.blockedMutationIds;
        rejectedDidRebase = rejectedOutcome.rebased;
        return;
      }
    }
  });

  if (result.status === "rejected" && !rejectedDidRebase) {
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
