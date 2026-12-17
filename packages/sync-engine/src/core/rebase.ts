import {
  isCustomEntityType,
  isKnownSyncEntityType,
  isPlainRecord,
  markdownToPlainText,
  resolveSyncOpMetadata,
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
import { applySettledEntityToReplica, isDeleteSyncMutationOp } from "./rebase-replica.ts";

const OPTIMISTIC_ROOT_DELETE_TYPES = new Set<OpenEntityType>([
  "document",
  "space",
  "project",
  "task",
]);

function isOptimisticRelationCreate(
  op: SyncMutationOp,
): op is Extract<SyncMutationOp, { readonly op: "relation.mutate" }> {
  return (
    op.op === "relation.mutate" &&
    (op.action === "create" || op.action === "attach" || op.action === "bind")
  );
}

async function reconcileRejectedReplica(input: {
  readonly replicaStore: LocalReplicaStore;
  readonly op: SyncMutationOp;
  readonly result: SyncPushMutationResult;
  readonly nowIso: string;
}): Promise<{
  readonly searchUpsertDoc?: Record<string, unknown> | undefined;
  readonly searchDeleteDocId?: DocumentId | undefined;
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
    const existing = await replicaStore.getEntity("outline_node", op.nodeId);
    if (existing && existing.syncSeq === 0) {
      await replicaStore.deleteEntity("outline_node", op.nodeId);
      return {};
    }
  } else if (isOptimisticRelationCreate(op)) {
    const existing = await replicaStore.getEntity(op.relation, op.entityId);
    if (existing && existing.syncSeq === 0) {
      await replicaStore.deleteEntity(op.relation, op.entityId);
      return {};
    }
  } else {
    const metadata = resolveSyncOpMetadata(op);
    const entityType = metadata.entityType;
    if (metadata.optimisticCreatePrune && op.op !== "prose.patch" && op.op !== "outline.batch") {
      const existing = await replicaStore.getEntity(entityType, op.entityId);
      if (existing && existing.syncSeq === 0) {
        if (OPTIMISTIC_ROOT_DELETE_TYPES.has(entityType) || isCustomEntityType(entityType)) {
          await replicaStore.deleteByRoot(entityType, op.entityId);
        } else {
          await replicaStore.deleteEntity(entityType, op.entityId);
        }
        return entityType === "document" ? { searchDeleteDocId: op.entityId as DocumentId } : {};
      }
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
        blockedMutationIds = await settleRejectedInTx(tx, all, mutation, result, nowIso);
        const updatedRows = await tx.getAllMutations();
        rejectedDidRebase = updatedRows.some(
          (m) => m.mutationId === mutation.mutationId && m.status === "pending",
        );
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
    ...(blockedMutationIds !== undefined ? { blockedMutationIds } : {}),
  };
}
