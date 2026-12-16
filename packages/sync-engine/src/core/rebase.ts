import {
  markdownToPlainText,
  type DocumentId,
  type OpenEntityType,
  type SyncPushMutationResult,
} from "@inkade/core";
import type {
  ActiveEditorRebaseEvent,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
} from "../types/index.ts";
import { settleConflictInTx, settleMergedInTx } from "./rebase-merge.ts";
import {
  settleAppliedInTx,
  settleRedirectedInTx,
  settleRejectedInTx,
} from "./rebase-outbox.ts";
import { applySettledEntityToReplica, isDeleteSyncMutationOp } from "./rebase-replica.ts";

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
      case "rejected":
        blockedMutationIds = await settleRejectedInTx(tx, all, mutation, result, nowIso);
        return;
    }
  });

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
