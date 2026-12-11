import { isPlainRecord, sha256Hex, type SyncEntityType, type SyncMutationOp } from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import type { DiscardDeadLetterOptions, EngineRuntimeContext } from "./engine-types.ts";

const OPTIMISTIC_CREATE_ENTITY_TYPES: Partial<Record<SyncMutationOp["kind"], SyncEntityType>> = {
  "project.create": "project",
  "project_milestone.upsert": "project_milestone",
  "workflow_state.upsert": "workflow_state",
  "task.create": "task",
  "entity_comment.create": "entity_comment",
  "entity_link.create": "entity_link",
  "tag.attach": "entity_tag",
  "attachment.bind_entity": "entity_attachment",
  "entity_property_schema.upsert": "entity_property_schema",
  "document_template.upsert": "document_template",
  "saved_view.upsert": "saved_view",
};

const ROOT_DELETE_ENTITY_TYPES = new Set<SyncEntityType>(["document", "space", "project", "task"]);

async function pruneDiscardedOptimisticEntity(
  ctx: EngineRuntimeContext,
  op: SyncMutationOp,
): Promise<void> {
  if (op.kind === "document.create") {
    const existing = await ctx.replicaStore.getEntity("document", op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteByRoot("document", op.entityId);
      if (ctx.searchIndex) {
        await ctx.searchIndex.removeDocuments([op.entityId]);
      }
    }
    return;
  }
  if (op.kind === "space.upsert") {
    const existing = await ctx.replicaStore.getEntity("space", op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteByRoot("space", op.entityId);
    }
    return;
  }
  if (op.kind === "daily.append") {
    const existing = await ctx.replicaStore.getEntity("outline_node", op.nodeId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteEntity("outline_node", op.nodeId);
    }
    return;
  }
  const entityType = OPTIMISTIC_CREATE_ENTITY_TYPES[op.kind];
  if (entityType && "entityId" in op) {
    const existing = await ctx.replicaStore.getEntity(entityType, op.entityId);
    if (existing && existing.syncSeq === 0) {
      if (ROOT_DELETE_ENTITY_TYPES.has(entityType)) {
        await ctx.replicaStore.deleteByRoot(entityType, op.entityId);
      } else {
        await ctx.replicaStore.deleteEntity(entityType, op.entityId);
      }
    }
  }
}

export async function retryDeadLetter(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const target = deadLetters.find((d) => d.mutationId === mutationId);
    if (!target) {
      throw new Error(`Dead letter ${mutationId} not found`);
    }
    const remainingDeadList = deadLetters.filter((d) => d.mutationId !== mutationId);
    const remainingDeadIds = new Set(remainingDeadList.map((d) => d.mutationId));
    const remainingDeadGroupIds = target.groupId
      ? remainingDeadList.filter((d) => d.groupId === target.groupId).map((d) => d.mutationId)
      : [];
    const nowIso = ctx.nowIso();

    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.deleteDeadLetter(mutationId);
      const mergedDependsOn = [...new Set([...target.dependsOn, ...remainingDeadGroupIds])];
      const hasDeadBlocker = mergedDependsOn.some((depId) => remainingDeadIds.has(depId));
      const retriedRecord: OutboxMutationRecord = {
        mutationId: target.mutationId,
        clientId: target.clientId,
        clientSeq: target.clientSeq,
        partitionKey: target.partitionKey,
        ...(target.groupId !== undefined ? { groupId: target.groupId } : {}),
        dependsOn: mergedDependsOn,
        ...(target.derivedFromMutationId !== undefined
          ? { derivedFromMutationId: target.derivedFromMutationId }
          : {}),
        op: target.op,
        status: hasDeadBlocker ? "blocked_by_dependency" : "pending",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: target.failedAt,
        updatedAt: nowIso,
        lastErrorCode: hasDeadBlocker ? "DEPENDENCY_DEAD_LETTERED" : null,
        lastErrorMessage: hasDeadBlocker
          ? "Waiting for remaining dead-lettered group/upstream dependency"
          : null,
      };
      await tx.putMutation(retriedRecord);

      const all = await tx.getAllMutations();
      const blockedSet = new Set<string>();
      for (const m of all) {
        if (m.status === "blocked_by_dependency") {
          blockedSet.add(m.mutationId);
        }
      }
      // Unblock dependents iteratively if none of their dependencies remain dead/blocked.
      let changed = true;
      while (changed) {
        changed = false;
        for (const m of all) {
          if (!blockedSet.has(m.mutationId)) continue;
          const stillBlocked =
            m.dependsOn.some((depId) => remainingDeadIds.has(depId) || blockedSet.has(depId)) ||
            (m.derivedFromMutationId != null &&
              (remainingDeadIds.has(m.derivedFromMutationId) ||
                blockedSet.has(m.derivedFromMutationId)));
          if (!stillBlocked) {
            blockedSet.delete(m.mutationId);
            await tx.putMutation({
              ...m,
              status: "pending",
              lastErrorCode: null,
              lastErrorMessage: null,
              updatedAt: nowIso,
            });
            changed = true;
          }
        }
      }
    });
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function discardDeadLetter(
  ctx: EngineRuntimeContext,
  mutationId: string,
  options?: DiscardDeadLetterOptions,
): Promise<void> {
  const dependentAction = options?.dependentAction ?? "drop";
  const discardedTarget = await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const target = deadLetters.find((d) => d.mutationId === mutationId);
    if (!target) {
      return null;
    }
    const nowIso = ctx.nowIso();

    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.deleteDeadLetter(mutationId);
      const all = await tx.getAllMutations();
      const affectedIds = new Set<string>([mutationId]);
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const m of all) {
          if (affectedIds.has(m.mutationId)) continue;
          if (m.dependsOn.some((dep) => affectedIds.has(dep))) {
            affectedIds.add(m.mutationId);
            expanded = true;
          }
        }
      }
      affectedIds.delete(mutationId);

      for (const m of all) {
        if (!affectedIds.has(m.mutationId)) continue;
        if (m.status !== "blocked_by_dependency") continue;
        if (dependentAction === "drop") {
          await tx.deleteMutation(m.mutationId);
        } else {
          const nextDeps = m.dependsOn.filter((dep) => dep !== mutationId);
          await tx.putMutation({
            ...m,
            dependsOn: nextDeps,
            status: "pending",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: nowIso,
          });
        }
      }
    });
    return target;
  });

  if (discardedTarget) {
    await pruneDiscardedOptimisticEntity(ctx, discardedTarget.op);
  }
  await ctx.refreshState();
}

export async function rollbackMergeReview(
  ctx: EngineRuntimeContext,
  reviewId: string,
): Promise<OutboxMutationRecord> {
  const reviews = await ctx.outboxStore.listMergeReviews();
  const review = reviews.find((r) => r.id === reviewId);
  if (!review) {
    throw new Error(`Merge review ${reviewId} not found`);
  }
  const replicaDoc = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    review.documentId,
  );
  const replicaVersion =
    replicaDoc?.version ??
    (isPlainRecord(replicaDoc?.data) && typeof replicaDoc.data.version === "number"
      ? replicaDoc.data.version
      : undefined);
  const currentVersion = replicaVersion ?? review.mergedVersion;
  const refs = extractReferencedAttachmentIds(review.baseContentMarkdown);

  const mutation = await ctx.enqueueMutation({
    kind: "document.update_content",
    entityId: review.documentId,
    baseVersion: currentVersion,
    contentMarkdown: review.baseContentMarkdown,
    contentSha256: sha256Hex(review.baseContentMarkdown),
    ...(refs.length > 0 ? { referencedAttachmentIds: refs } : {}),
  });
  await ctx.outboxStore.dismissMergeReview(reviewId);
  await ctx.refreshState();
  return mutation;
}
