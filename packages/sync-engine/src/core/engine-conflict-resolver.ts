import {
  outlineBaselineFromNode,
  sha256Hex,
  type OutlineBatchConflict,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord, OutboxTxContext } from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import {
  applyConflictDocumentToReplicaAndSearch,
  duplicateAsNewInTx,
  findPendingFollowupUpdate,
} from "./conflict-resolution-helpers.ts";
import {
  isConflictDuplicateProjected,
  projectConflictDuplicateRecord,
} from "./conflict-duplicate-projection.ts";
import { createResolutionMutationId } from "./engine-helpers.ts";
import type {
  EngineRuntimeContext,
  ResolveConflictDuplicateInput,
} from "./engine-types.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";

async function applyConflictOutlineNodeToReplica(
  ctx: EngineRuntimeContext,
  target: { documentId: string; nodeId: string; serverNode: Record<string, unknown> },
  nowIso: string,
): Promise<void> {
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "outline_node",
    target.nodeId,
  );
  await ctx.replicaStore.applyEntriesMonotonic([
    {
      key: `outline_node:${target.nodeId}`,
      entityType: "outline_node",
      entityId: target.nodeId,
      spaceId: existing?.spaceId ?? null,
      scopeRootType: "document",
      scopeRootId: target.documentId,
      syncSeq: existing?.syncSeq ?? 0,
      version: existing?.version ?? null,
      updatedAt: nowIso,
      data: target.serverNode,
    },
  ]);
}

function withRebasedOutlineBaselines(
  op: SyncMutationOp,
  conflict: OutlineBatchConflict,
): SyncMutationOp {
  if (op.kind !== "outline.batch") return op;
  const baseline = outlineBaselineFromNode(conflict.serverNode);
  return {
    ...op,
    operations: op.operations.map((subOp) => {
      if (subOp.op !== "update" && subOp.op !== "delete") return subOp;
      if (subOp.nodeId !== conflict.nodeId) return subOp;
      if (subOp.op === "update" && conflict.serverNode.deletedAt !== null) {
        return { op: "delete" as const, nodeId: subOp.nodeId, ...baseline };
      }
      return { ...subOp, ...baseline };
    }),
  };
}

async function replaceConflictWithPendingMutation(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  target: OutboxMutationRecord,
  followup: OutboxMutationRecord | undefined,
  nextOp: SyncMutationOp,
  nowIso: string,
): Promise<void> {
  if (followup) {
    await tx.deleteMutation(followup.mutationId);
  }
  const freshMutationId = createResolutionMutationId();
  await tx.deleteMutation(target.mutationId);
  await tx.putMutation({
    ...target,
    mutationId: freshMutationId,
    status: "pending",
    op: nextOp,
    retryCount: 0,
    nextRetryAt: 0,
    derivedFromMutationId: target.mutationId,
    conflictDetail: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    updatedAt: nowIso,
  });
  for (const other of all) {
    if (
      other.mutationId === target.mutationId ||
      other.mutationId === followup?.mutationId ||
      !other.dependsOn.includes(target.mutationId)
    ) {
      continue;
    }
    await tx.putMutation({
      ...other,
      dependsOn: other.dependsOn.map((dep) =>
        dep === target.mutationId ? freshMutationId : dep,
      ),
      updatedAt: nowIso,
    });
  }
}

export async function resolveConflictKeepLocal(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const detail = target.conflictDetail;
      const followup = findPendingFollowupUpdate(all, target.mutationId, detail.entityId);
      const localMarkdown =
        followup && followup.op.kind === "document.update_content"
          ? (followup.op.contentMarkdown ?? detail.localContentMarkdown)
          : detail.localContentMarkdown;

      let nextOp = target.op;
      const outlineConflict =
        detail.outline && nextOp.kind === "outline.batch" ? detail.outline : null;
      if (outlineConflict) {
        nextOp = withRebasedOutlineBaselines(nextOp, outlineConflict);
      } else if (nextOp.kind === "document.update_content") {
        const mergedRefs =
          followup && followup.op.kind === "document.update_content"
            ? [
                ...new Set([
                  ...(nextOp.referencedAttachmentIds ?? []),
                  ...(followup.op.referencedAttachmentIds ?? []),
                ]),
              ]
            : nextOp.referencedAttachmentIds;
        nextOp = {
          kind: "document.update_content",
          entityId: nextOp.entityId,
          baseVersion: detail.serverVersion,
          contentMarkdown: localMarkdown,
          contentSha256: sha256Hex(localMarkdown),
          ...(mergedRefs && mergedRefs.length > 0 ? { referencedAttachmentIds: mergedRefs } : {}),
        };
      }

      await replaceConflictWithPendingMutation(tx, all, target, followup, nextOp, nowIso);
    });
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function resolveConflictAcceptServer(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  const appliedDoc = await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    const res = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const detailSnapshot = target.conflictDetail;
      await tx.deleteMutation(mutationId);
      const followup = findPendingFollowupUpdate(all, mutationId, detailSnapshot.entityId);
      if (followup) {
        await tx.deleteMutation(followup.mutationId);
      }
      const removedSeeds = followup ? [target, followup] : [target];
      const removedIds = new Set(removedSeeds.map((s) => s.mutationId));
      const remainingAll = all.filter((m) => !removedIds.has(m.mutationId));
      const blockedIds = await blockTransitiveDependentsInTx(tx, remainingAll, {
        seeds: removedSeeds,
        nowIso,
        errorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        errorMessage: `Blocked because upstream conflict mutation ${mutationId} was discarded in favor of server version`,
        includeInFlight: true,
      });
      return { detail: detailSnapshot, blockedIds };
    });
    return { detail: res.detail, blockedIds: res.blockedIds, nowIso };
  });

  if (appliedDoc.blockedIds.length > 0) {
    await ctx.recordDiagnostic(
      "warn",
      "push",
      `Blocked ${appliedDoc.blockedIds.length} downstream/group mutation(s) after discarding conflict ${mutationId}`,
      { blockedMutationIds: appliedDoc.blockedIds },
    );
  }

  if (appliedDoc.detail) {
    if (appliedDoc.detail.outline) {
      await applyConflictOutlineNodeToReplica(
        ctx,
        {
          documentId: appliedDoc.detail.entityId,
          nodeId: appliedDoc.detail.outline.nodeId,
          serverNode: { ...appliedDoc.detail.outline.serverNode },
        },
        appliedDoc.nowIso,
      );
    } else {
      await applyConflictDocumentToReplicaAndSearch(
        ctx,
        appliedDoc.detail,
        appliedDoc.detail.serverContentMarkdown,
        false,
        appliedDoc.nowIso,
      );
    }
  }

  await ctx.refreshState();
}

export async function resolveConflictManualMerge(
  ctx: EngineRuntimeContext,
  mutationId: string,
  mergedMarkdown: string,
): Promise<void> {
  const resolved = await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    const detail = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const conflictDetail = target.conflictDetail;
      const followup = findPendingFollowupUpdate(all, target.mutationId, conflictDetail.entityId);

      const refs = extractReferencedAttachmentIds(mergedMarkdown);
      let nextOp: SyncMutationOp = target.op;
      if (target.op.kind === "outline.batch" && conflictDetail.outline) {
        nextOp = withRebasedOutlineBaselines(target.op, conflictDetail.outline);
        if (nextOp.kind === "outline.batch") {
          nextOp = {
            ...nextOp,
            operations: nextOp.operations.map((subOp) =>
              subOp.op === "update" && subOp.nodeId === conflictDetail.outline?.nodeId
                ? { ...subOp, contentMarkdown: mergedMarkdown }
                : subOp,
            ),
          };
        }
      } else if (target.op.kind === "document.update_content") {
        nextOp = {
              kind: "document.update_content",
              entityId: target.op.entityId,
              baseVersion: conflictDetail.serverVersion,
              contentMarkdown: mergedMarkdown,
              contentSha256: sha256Hex(mergedMarkdown),
              ...(refs.length > 0 ? { referencedAttachmentIds: refs } : {}),
            };
      }

      await replaceConflictWithPendingMutation(tx, all, target, followup, nextOp, nowIso);
      return conflictDetail;
    });
    return { detail, nowIso };
  });

  if (resolved.detail) {
    if (resolved.detail.outline) {
      await applyConflictOutlineNodeToReplica(
        ctx,
        {
          documentId: resolved.detail.entityId,
          nodeId: resolved.detail.outline.nodeId,
          serverNode: { ...resolved.detail.outline.serverNode },
        },
        resolved.nowIso,
      );
    } else {
      await applyConflictDocumentToReplicaAndSearch(
        ctx,
        resolved.detail,
        mergedMarkdown,
        true,
        resolved.nowIso,
      );
    }
  }

  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function resolveConflictDuplicateAsNew(
  ctx: EngineRuntimeContext,
  mutationId: string,
  input: ResolveConflictDuplicateInput,
): Promise<OutboxMutationRecord> {
  const outcome = await ctx.serializeOutboxOp(async () => {
    // Sequence numbers may be burned when the transaction rolls back; ordering only needs monotonicity.
    const allocatedSeq = await ctx.outboxStore.nextClientSeq();
    const nowIso = ctx.nowIso();
    return ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      return duplicateAsNewInTx({
        ctx,
        tx,
        all,
        mutationId,
        input,
        allocatedSeq,
        nowIso,
      });
    });
  });

  if (outcome.blockedIds.length > 0) {
    await ctx.recordDiagnostic(
      "warn",
      "push",
      `Blocked ${outcome.blockedIds.length} downstream/group mutation(s) after saving conflict ${mutationId} as a new duplicate`,
      { blockedMutationIds: outcome.blockedIds },
    );
  }

  // The outbox commit above is the durability boundary. Projections run afterwards and are
  // replayable from the committed `document.create`, so a projection failure can never lose the copy.
  const projectionErrors: unknown[] = [];
  if (outcome.detail) {
    try {
      await applyConflictDocumentToReplicaAndSearch(
        ctx,
        outcome.detail,
        outcome.detail.serverContentMarkdown,
        false,
        outcome.nowIso,
      );
    } catch (err) {
      projectionErrors.push(err);
    }
  }
  try {
    await projectConflictDuplicateRecord(ctx, outcome.record, outcome.nowIso);
  } catch (err) {
    projectionErrors.push(err);
  }

  // `refreshState` also replays unfinished duplicate projections from the outbox.
  await ctx.refreshState();
  ctx.schedulePushOrPoke();

  if (projectionErrors.length > 0 && !(await isConflictDuplicateProjected(ctx, outcome.record))) {
    throw projectionErrors[0];
  }
  return outcome.record;
}
