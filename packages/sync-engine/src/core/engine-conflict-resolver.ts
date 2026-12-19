import {
  markdownToPlainText,
  outlineBaselineFromNode,
  resolveSyncOpMetadata,
  sha256Hex,
  type OutlineBatchConflict,
  type OutlineNode,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord, OutboxTxContext } from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import {
  applyConflictDocumentToReplicaAndSearch,
  applyConflictServerEntityToReplica,
  applyConflictServerEntityToReplicaAndSearch,
  duplicateAsNewInTx,
  findPendingFollowupUpdate,
} from "./conflict-resolution-helpers.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";
import {
  isConflictDuplicateProjected,
  projectConflictDuplicateRecord,
} from "./conflict-duplicate-projection.ts";
import { createResolutionMutationId, getSyncOpEntityId } from "./engine-helpers.ts";
import type { DiscardedMutationIdentity } from "./engine-dead-letters.ts";
import type {
  EngineRuntimeContext,
  ResolveConflictDuplicateInput,
} from "./engine-types.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";

async function applyConflictOutlineNodeToReplica(
  ctx: EngineRuntimeContext,
  target: { documentId: string; nodeId: string; node: OutlineNode },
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
      data: target.node,
    },
  ]);
}

function withRebasedOutlineBaselines(
  op: SyncMutationOp,
  conflict: OutlineBatchConflict,
): SyncMutationOp {
  if (op.op !== "outline.batch") return op;
  const baseline = outlineBaselineFromNode(conflict.serverNode);
  return {
    ...op,
    operations: op.operations.map((subOp) => {
      if (subOp.op !== "update" && subOp.op !== "delete") return subOp;
      if (subOp.nodeId !== conflict.nodeId) return subOp;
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
    const referencesTargetDep = other.dependsOn.includes(target.mutationId);
    const derivedFromTarget = other.derivedFromMutationId === target.mutationId;
    if (
      other.mutationId === target.mutationId ||
      other.mutationId === followup?.mutationId ||
      (!referencesTargetDep && !derivedFromTarget)
    ) {
      continue;
    }
    await tx.putMutation({
      ...other,
      dependsOn: referencesTargetDep
        ? other.dependsOn.map((dep) => (dep === target.mutationId ? freshMutationId : dep))
        : other.dependsOn,
      ...(derivedFromTarget ? { derivedFromMutationId: freshMutationId } : {}),
      updatedAt: nowIso,
    });
  }
}

export async function resolveConflictKeepLocal(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  const resolved = await ctx.serializeOutboxOp(async () => {
    const nowIso = ctx.nowIso();
    return ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const detail = target.conflictDetail;
      const followup =
        target.op.op === "prose.patch"
          ? findPendingFollowupUpdate(all, target.mutationId, detail.entityId)
          : undefined;
      const localMarkdown =
        followup && followup.op.op === "prose.patch"
          ? (followup.op.contentMarkdown ?? detail.localContentMarkdown)
          : detail.localContentMarkdown;

      let nextOp = target.op;
      const outlineConflict =
        detail.outline && nextOp.op === "outline.batch" ? detail.outline : null;
      if (outlineConflict) {
        nextOp = withRebasedOutlineBaselines(nextOp, outlineConflict);
      } else if (nextOp.op === "prose.patch") {
        const mergedRefs =
          followup && followup.op.op === "prose.patch"
            ? [
                ...new Set([
                  ...nextOp.referencedAttachmentIds,
                  ...followup.op.referencedAttachmentIds,
                ]),
              ]
            : [...nextOp.referencedAttachmentIds];
        nextOp = {
          op: "prose.patch",
          documentId: nextOp.documentId,
          baseVersion: detail.serverVersion,
          baseContentSha256: sha256Hex(detail.serverContentMarkdown),
          contentMarkdown: localMarkdown,
          contentSha256: sha256Hex(localMarkdown),
          referencedAttachmentIds: mergedRefs,
        };
      } else if (nextOp.op === "object.patch" || nextOp.op === "object.lifecycle") {
        nextOp = {
          ...nextOp,
          expectedVersion: detail.serverVersion,
        };
      }

      await replaceConflictWithPendingMutation(tx, all, target, followup, nextOp, nowIso);
      return detail;
    });
  });
  await ctx.refreshState();
  await ctx.emitLocalProjection({
    kind: "conflict_resolution",
    action: "keep_local",
    documentIds: [resolved.entityId],
    ...(resolved.outline
      ? { outlineNode: { documentId: resolved.entityId, nodeId: resolved.outline.nodeId } }
      : {}),
  });
  ctx.schedulePushOrPoke();
}

export async function resolveConflictAcceptServer(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<readonly DiscardedMutationIdentity[]> {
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
      const followup =
        target.op.op === "prose.patch"
          ? findPendingFollowupUpdate(all, mutationId, detailSnapshot.entityId)
          : undefined;
      const preservedPendingProse =
        target.op.op !== "prose.patch"
          ? findPendingFollowupUpdate(all, mutationId, detailSnapshot.entityId)
          : undefined;
      if (followup) {
        await tx.deleteMutation(followup.mutationId);
      }
      const removedSeeds = followup ? [target, followup] : [target];
      const discardedIdentities: DiscardedMutationIdentity[] = removedSeeds.map((seed) => ({
        entityType: resolveSyncOpMetadata(seed.op).entityType,
        entityId: getSyncOpEntityId(seed.op),
        mutationId: seed.mutationId,
      }));
      const removedIds = new Set(removedSeeds.map((s) => s.mutationId));
      const remainingAll = all.filter((m) => !removedIds.has(m.mutationId));
      const blockedIds = await blockTransitiveDependentsInTx(tx, remainingAll, {
        seeds: removedSeeds,
        nowIso,
        errorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        errorMessage: `Blocked because upstream conflict mutation ${mutationId} was discarded in favor of server version`,
        includeInFlight: true,
      });
      const preservedContentMarkdown =
        preservedPendingProse &&
        preservedPendingProse.op.op === "prose.patch" &&
        preservedPendingProse.op.contentMarkdown !== undefined
          ? preservedPendingProse.op.contentMarkdown
          : undefined;
      const hasPendingAfterAccept = remainingAll.some(
        (m) =>
          m.status === "pending" &&
          !blockedIds.includes(m.mutationId) &&
          (m.op.op === "prose.patch"
            ? m.op.documentId === detailSnapshot.entityId
            : m.op.entityId === detailSnapshot.entityId),
      );
      const targetEntityType = inferSyncEntityTypeFromOp(target.op);
      return {
        detail: detailSnapshot,
        entityType: targetEntityType,
        blockedIds,
        discardedIdentities,
        preservedContentMarkdown,
        hasPendingAfterAccept,
      };
    });
    return {
      detail: res.detail,
      entityType: res.entityType,
      blockedIds: res.blockedIds,
      discardedIdentities: res.discardedIdentities,
      preservedContentMarkdown: res.preservedContentMarkdown,
      hasPendingAfterAccept: res.hasPendingAfterAccept,
      nowIso,
    };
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
          node: { ...appliedDoc.detail.outline.serverNode },
        },
        appliedDoc.nowIso,
      );
    } else if (appliedDoc.entityType !== "document") {
      if (appliedDoc.detail.serverEntity) {
        await applyConflictServerEntityToReplica(
          ctx,
          appliedDoc.entityType,
          appliedDoc.detail,
          appliedDoc.nowIso,
        );
      }
    } else if (appliedDoc.detail.serverEntity) {
      await applyConflictServerEntityToReplicaAndSearch(
        ctx,
        appliedDoc.detail,
        appliedDoc.nowIso,
        appliedDoc.preservedContentMarkdown,
      );
    } else {
      await applyConflictDocumentToReplicaAndSearch(
        ctx,
        appliedDoc.detail,
        appliedDoc.preservedContentMarkdown ?? appliedDoc.detail.serverContentMarkdown,
        false,
        appliedDoc.nowIso,
      );
    }
  }

  await ctx.refreshState();
  if (appliedDoc.detail) {
    await ctx.emitLocalProjection({
      kind: "conflict_resolution",
      action: "accept_server",
      documentIds: [appliedDoc.detail.entityId],
      ...(appliedDoc.detail.outline
        ? {
            outlineNode: {
              documentId: appliedDoc.detail.entityId,
              nodeId: appliedDoc.detail.outline.nodeId,
            },
          }
        : {}),
    });
  }
  if (appliedDoc.hasPendingAfterAccept) {
    ctx.schedulePushOrPoke();
  }
  return appliedDoc.discardedIdentities;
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
      if (target.op.op === "object.patch" || target.op.op === "object.lifecycle") {
        throw new Error("Manual merge is not supported for metadata/patch/lifecycle conflicts");
      }
      const followup =
        target.op.op === "prose.patch"
          ? findPendingFollowupUpdate(all, target.mutationId, conflictDetail.entityId)
          : undefined;

      let nextOp: SyncMutationOp = target.op;
      if (target.op.op === "outline.batch" && conflictDetail.outline) {
        const outlineConflict = conflictDetail.outline;
        const rebased = withRebasedOutlineBaselines(target.op, outlineConflict);
        if (rebased.op === "outline.batch") {
          nextOp = {
            ...rebased,
            operations: rebased.operations.map((subOp) => {
              if (subOp.op !== "update" && subOp.op !== "delete") return subOp;
              if (subOp.nodeId !== outlineConflict.nodeId) return subOp;
              if (subOp.op === "update") return { ...subOp, contentMarkdown: mergedMarkdown };
              return {
                op: "update" as const,
                nodeId: subOp.nodeId,
                contentMarkdown: mergedMarkdown,
                ...outlineBaselineFromNode(outlineConflict.serverNode),
              };
            }),
          };
        }
      } else if (target.op.op === "prose.patch") {
        // Only a document conflict persists Markdown, so only it can reference attachments.
        const refs = extractReferencedAttachmentIds(mergedMarkdown);
        nextOp = {
          op: "prose.patch",
          documentId: target.op.documentId,
          baseVersion: conflictDetail.serverVersion,
          baseContentSha256: sha256Hex(conflictDetail.serverContentMarkdown),
          contentMarkdown: mergedMarkdown,
          contentSha256: sha256Hex(mergedMarkdown),
          referencedAttachmentIds: refs,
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
          node: {
            ...resolved.detail.outline.serverNode,
            contentMarkdown: mergedMarkdown,
            contentText: markdownToPlainText(mergedMarkdown),
            deletedAt: null,
            updatedAt: resolved.nowIso,
          },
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
  if (resolved.detail) {
    await ctx.emitLocalProjection({
      kind: "conflict_resolution",
      action: "manual_merge",
      documentIds: [resolved.detail.entityId],
      ...(resolved.detail.outline
        ? {
            outlineNode: {
              documentId: resolved.detail.entityId,
              nodeId: resolved.detail.outline.nodeId,
            },
          }
        : {}),
    });
  }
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
  const duplicateDocId =
    outcome.record.op.op === "object.upsert" ? outcome.record.op.entityId : undefined;
  const projectedDocIds = [outcome.detail?.entityId, duplicateDocId].filter(
    (id): id is string => typeof id === "string" && id.length > 0,
  );
  if (projectedDocIds.length > 0) {
    await ctx.emitLocalProjection({
      kind: "conflict_resolution",
      action: "duplicate_as_new",
      documentIds: projectedDocIds,
    });
  }
  ctx.schedulePushOrPoke();

  if (projectionErrors.length > 0 && !(await isConflictDuplicateProjected(ctx, outcome.record))) {
    throw projectionErrors[0];
  }
  return outcome.record;
}
