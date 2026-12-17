import {
  isCustomEntityType,
  isPlainRecord,
  resolveSyncOpMetadata,
  sha256Hex,
  type OpenEntityType,
  type SyncMutationOp,
} from "@inkade/core";
import type { DeadLetterRecord, OutboxMutationRecord } from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import { projectDocumentMarkdownToReplicaAndSearch } from "./conflict-resolution-helpers.ts";
import type { DiscardDeadLetterOptions, EngineRuntimeContext } from "./engine-types.ts";

const ROOT_DELETE_ENTITY_TYPES = new Set<OpenEntityType>(["document", "space", "project", "task"]);

async function pruneDiscardedOptimisticEntity(
  ctx: EngineRuntimeContext,
  op: SyncMutationOp,
): Promise<boolean> {
  if (op.op === "object.upsert" && op.entityType === "document") {
    const existing = await ctx.replicaStore.getEntity("document", op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteByRoot("document", op.entityId);
      if (ctx.searchIndex) {
        await ctx.searchIndex.removeDocuments([op.entityId]);
      }
      return true;
    }
    return false;
  }
  if (op.op === "object.upsert" && op.entityType === "space") {
    const existing = await ctx.replicaStore.getEntity("space", op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteByRoot("space", op.entityId);
      return true;
    }
    return false;
  }
  if (op.op === "daily.append") {
    const existing = await ctx.replicaStore.getEntity("outline_node", op.nodeId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteEntity("outline_node", op.nodeId);
      return true;
    }
    return false;
  }
  if (
    op.op === "relation.mutate" &&
    (op.action === "create" || op.action === "attach" || op.action === "bind")
  ) {
    const existing = await ctx.replicaStore.getEntity(op.relation, op.entityId);
    if (existing && existing.syncSeq === 0) {
      await ctx.replicaStore.deleteEntity(op.relation, op.entityId);
      return true;
    }
    return false;
  }
  const metadata = resolveSyncOpMetadata(op);
  const entityType = metadata.entityType;
  if (metadata.optimisticCreatePrune && op.op !== "prose.patch" && op.op !== "outline.batch") {
    const existing = await ctx.replicaStore.getEntity(entityType, op.entityId);
    if (existing && existing.syncSeq === 0) {
      if (ROOT_DELETE_ENTITY_TYPES.has(entityType) || isCustomEntityType(entityType)) {
        await ctx.replicaStore.deleteByRoot(entityType, op.entityId);
      } else {
        await ctx.replicaStore.deleteEntity(entityType, op.entityId);
      }
      return true;
    }
  }
  return false;
}

async function scheduleChecksumRepairForDiscardedMutation(
  ctx: EngineRuntimeContext,
  op: SyncMutationOp,
): Promise<void> {
  const pruned = await pruneDiscardedOptimisticEntity(ctx, op);
  if (pruned) return;
  const meta = await ctx.replicaStore.getMeta();
  if (meta && meta.lastChecksumAt !== null) {
    await ctx.replicaStore.putMeta({ ...meta, lastChecksumAt: null });
  }
  if (ctx.state.started && ctx.state.online && ctx.state.isLeader && ctx.canHitNetwork()) {
    ctx.schedulePushOrPoke();
  }
}

function collectTransitiveMutationClosure(
  all: readonly OutboxMutationRecord[],
  seedIds: ReadonlySet<string>,
  seedGroupIds: ReadonlySet<string>,
): Set<string> {
  const affectedIds = new Set<string>(seedIds);
  const affectedGroups = new Set<string>(seedGroupIds);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const m of all) {
      if (affectedIds.has(m.mutationId)) continue;
      const inGroup = Boolean(m.groupId && affectedGroups.has(m.groupId));
      const linked =
        inGroup ||
        m.dependsOn.some((depId) => affectedIds.has(depId)) ||
        (m.derivedFromMutationId != null && affectedIds.has(m.derivedFromMutationId));
      if (linked) {
        affectedIds.add(m.mutationId);
        if (m.groupId) affectedGroups.add(m.groupId);
        expanded = true;
      }
    }
  }
  return affectedIds;
}

function computeStillBlockedIds(
  all: readonly OutboxMutationRecord[],
  remainingDeadLetters: readonly DeadLetterRecord[],
  candidateIds: ReadonlySet<string>,
): Set<string> {
  const blockerIds = new Set<string>();
  const blockerGroups = new Set<string>();
  for (const dl of remainingDeadLetters) {
    blockerIds.add(dl.mutationId);
    if (dl.groupId) blockerGroups.add(dl.groupId);
  }
  for (const m of all) {
    const isExternalBlocker =
      m.status === "conflict" ||
      (m.status === "blocked_by_dependency" &&
        (!candidateIds.has(m.mutationId) || m.lastErrorCode === "CONFLICT_DISCARDED_DEPENDENCY"));
    if (isExternalBlocker) {
      blockerIds.add(m.mutationId);
      if (m.groupId) blockerGroups.add(m.groupId);
    }
  }
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const m of all) {
      if (blockerIds.has(m.mutationId)) continue;
      const inBlockedGroup = Boolean(m.groupId && blockerGroups.has(m.groupId));
      const blockedByEdge =
        inBlockedGroup ||
        m.dependsOn.some((depId) => blockerIds.has(depId)) ||
        (m.derivedFromMutationId != null && blockerIds.has(m.derivedFromMutationId));
      if (blockedByEdge) {
        blockerIds.add(m.mutationId);
        if (m.groupId) blockerGroups.add(m.groupId);
        expanded = true;
      }
    }
  }
  return blockerIds;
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
    const nowIso = ctx.nowIso();

    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.deleteDeadLetter(mutationId);
      const retriedRecord: OutboxMutationRecord = {
        mutationId: target.mutationId,
        clientId: target.clientId,
        clientSeq: target.clientSeq,
        partitionKey: target.partitionKey,
        ...(target.groupId !== undefined ? { groupId: target.groupId } : {}),
        dependsOn: [...target.dependsOn],
        ...(target.derivedFromMutationId !== undefined
          ? { derivedFromMutationId: target.derivedFromMutationId }
          : {}),
        op: target.op,
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: target.failedAt,
        updatedAt: nowIso,
        lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        lastErrorMessage: "Waiting for remaining dead-lettered group/upstream dependency",
      };
      await tx.putMutation(retriedRecord);

      const all = await tx.getAllMutations();
      const seedGroups = new Set<string>(target.groupId ? [target.groupId] : []);
      const affectedIds = collectTransitiveMutationClosure(all, new Set([mutationId]), seedGroups);
      const stillBlocked = computeStillBlockedIds(all, remainingDeadList, affectedIds);

      for (const m of all) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        if (!stillBlocked.has(m.mutationId)) {
          await tx.putMutation({
            ...m,
            status: "pending",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: nowIso,
          });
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
    const remainingDeadList = deadLetters.filter((d) => d.mutationId !== mutationId);
    const nowIso = ctx.nowIso();

    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.deleteDeadLetter(mutationId);
      const all = await tx.getAllMutations();
      const seedGroups = new Set<string>(target.groupId ? [target.groupId] : []);
      const affectedIds = collectTransitiveMutationClosure(all, new Set([mutationId]), seedGroups);
      affectedIds.delete(mutationId);

      if (dependentAction === "drop") {
        for (const m of all) {
          if (!affectedIds.has(m.mutationId)) continue;
          const isGroupSibling = Boolean(target.groupId && m.groupId === target.groupId);
          if (m.status === "blocked_by_dependency" || (isGroupSibling && m.status === "pending")) {
            await tx.deleteMutation(m.mutationId);
          }
        }
        return;
      }

      const sanitizedAll = all.map((m) => {
        if (!affectedIds.has(m.mutationId)) return m;
        return {
          ...m,
          dependsOn: m.dependsOn.filter((dep) => dep !== mutationId),
          ...(m.derivedFromMutationId === mutationId ? { derivedFromMutationId: null } : {}),
        };
      });
      const stillBlocked = computeStillBlockedIds(sanitizedAll, remainingDeadList, affectedIds);
      for (const m of sanitizedAll) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        if (stillBlocked.has(m.mutationId)) {
          await tx.putMutation({ ...m, updatedAt: nowIso });
        } else {
          await tx.putMutation({
            ...m,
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
    await scheduleChecksumRepairForDiscardedMutation(ctx, discardedTarget.op);
  }
  await ctx.refreshState();
}

export async function listBlockedMutations(
  ctx: EngineRuntimeContext,
): Promise<OutboxMutationRecord[]> {
  const all = await ctx.outboxStore.listMutations();
  return all.filter((m) => m.status === "blocked_by_dependency");
}

function collectUpstreamBlockers(
  all: readonly OutboxMutationRecord[],
  deadLetters: readonly DeadLetterRecord[],
  start: OutboxMutationRecord,
): { readonly hasDeadLetter: boolean; readonly hasConflict: boolean } {
  const byId = new Map(all.map((m) => [m.mutationId, m]));
  const deadIds = new Set(deadLetters.map((d) => d.mutationId));
  const deadGroups = new Set(
    deadLetters.map((d) => d.groupId).filter((g): g is string => typeof g === "string"),
  );
  const conflictGroups = new Set(
    all
      .filter((m) => m.status === "conflict" && typeof m.groupId === "string")
      .map((m) => m.groupId as string),
  );
  const hasConflictUpstream = Boolean(
    start.groupId && conflictGroups.has(start.groupId),
  );
  const hasDeadUpstream = Boolean(start.groupId && deadGroups.has(start.groupId));
  let hasConflict = hasConflictUpstream;
  let hasDeadLetter = hasDeadUpstream;

  const visited = new Set<string>([start.mutationId]);
  const queue: string[] = [...start.dependsOn];
  if (start.derivedFromMutationId) queue.push(start.derivedFromMutationId);
  while (queue.length > 0) {
    const depId = queue.pop();
    if (!depId || visited.has(depId)) continue;
    visited.add(depId);
    if (deadIds.has(depId)) hasDeadLetter = true;
    const dep = byId.get(depId);
    if (!dep) continue;
    if (dep.status === "conflict") hasConflict = true;
    for (const parentId of dep.dependsOn) queue.push(parentId);
    if (dep.derivedFromMutationId) queue.push(dep.derivedFromMutationId);
  }
  return { hasDeadLetter, hasConflict };
}

export async function retryBlockedMutation(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const nowIso = ctx.nowIso();
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "blocked_by_dependency") {
        throw new Error(`Blocked mutation ${mutationId} not found`);
      }
      const upstream = collectUpstreamBlockers(all, deadLetters, target);
      if (upstream.hasDeadLetter || upstream.hasConflict) {
        throw new Error(
          `Blocked mutation ${mutationId} still depends on an unresolved upstream conflict or dead letter`,
        );
      }
      const deadIds = new Set(deadLetters.map((d) => d.mutationId));
      const sanitizedTarget: OutboxMutationRecord = {
        ...target,
        dependsOn: target.dependsOn.filter((dep) => {
          const depRec = all.find((m) => m.mutationId === dep);
          return depRec !== undefined && !deadIds.has(dep);
        }),
        derivedFromMutationId: null,
        status: "pending",
        retryCount: 0,
        nextRetryAt: 0,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: nowIso,
      };
      await tx.putMutation(sanitizedTarget);

      const nextAll = all.map((m) => (m.mutationId === mutationId ? sanitizedTarget : m));
      const affectedIds = collectTransitiveMutationClosure(nextAll, new Set([mutationId]), new Set());
      affectedIds.delete(mutationId);
      const stillBlocked = computeStillBlockedIds(nextAll, deadLetters, affectedIds);
      for (const m of nextAll) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        if (!stillBlocked.has(m.mutationId)) {
          await tx.putMutation({
            ...m,
            status: "pending",
            lastErrorCode: null,
            lastErrorMessage: null,
            updatedAt: nowIso,
          });
        }
      }
    });
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function discardBlockedMutation(
  ctx: EngineRuntimeContext,
  mutationId: string,
): Promise<void> {
  const discarded = await ctx.serializeOutboxOp(async () => {
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    return ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "blocked_by_dependency") {
        return null;
      }
      await tx.deleteMutation(mutationId);
      const affectedIds = collectTransitiveMutationClosure(all, new Set([mutationId]), new Set());
      affectedIds.delete(mutationId);
      for (const m of all) {
        if (!affectedIds.has(m.mutationId) || m.status !== "blocked_by_dependency") continue;
        const stillBlocked = computeStillBlockedIds(
          all.filter((entry) => entry.mutationId !== mutationId),
          deadLetters,
          new Set([m.mutationId]),
        );
        if (!stillBlocked.has(m.mutationId)) {
          await tx.deleteMutation(m.mutationId);
        }
      }
      return target;
    });
  });
  if (discarded) {
    await scheduleChecksumRepairForDiscardedMutation(ctx, discarded.op);
    await ctx.recordDiagnostic(
      "info",
      "push",
      `Discarded blocked dependent mutation ${mutationId}`,
      { entityId: discarded.op.op === "prose.patch" ? discarded.op.documentId : discarded.op.entityId },
    );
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
  const replicaContentSha =
    replicaDoc?.oversize === true &&
    isPlainRecord(replicaDoc.data) &&
    typeof replicaDoc.data.contentMarkdown === "string"
      ? sha256Hex(replicaDoc.data.contentMarkdown)
      : typeof replicaDoc?.contentSha256 === "string" && replicaDoc.contentSha256.length > 0
        ? replicaDoc.contentSha256
        : isPlainRecord(replicaDoc?.data) && typeof replicaDoc.data.contentSha256 === "string"
          ? replicaDoc.data.contentSha256
          : sha256Hex(review.mergedContentMarkdown);
  const refs = extractReferencedAttachmentIds(review.baseContentMarkdown);

  const mutation = await ctx.enqueueMutation({
    op: "prose.patch",
    documentId: review.documentId,
    baseVersion: currentVersion,
    baseContentSha256: replicaContentSha,
    contentMarkdown: review.baseContentMarkdown,
    contentSha256: sha256Hex(review.baseContentMarkdown),
    referencedAttachmentIds: refs,
  });
  await projectDocumentMarkdownToReplicaAndSearch(ctx, {
    documentId: review.documentId,
    version: currentVersion,
    contentMarkdown: review.baseContentMarkdown,
    includeExcerpt: true,
    nowIso: ctx.nowIso(),
    forceMonotonicZeroSeq: true,
  });
  await ctx.outboxStore.dismissMergeReview(reviewId);
  await ctx.refreshState();
  await ctx.emitLocalProjection({
    kind: "merge_review_rollback",
    action: "rollback_merge_review",
    documentIds: [review.documentId],
  });
  return mutation;
}
