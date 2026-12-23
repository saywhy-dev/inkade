import {
  markdownToPlainText,
  type DocumentId,
  type OpenEntityType,
  type OutlineBatchConflict,
  type OutlineNode,
  type SyncMutationOp,
} from "@inkade/core";
import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  isPlainRecord,
  outlineBaselineFromNode,
  resolveSyncOpMetadata,
  sha256Hex,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type {
  OutboxMutationRecord,
  OutboxTxContext,
  StoredSyncEntity,
  SyncConflictDetail,
} from "../types/index.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import {
  applyConflictDocumentToReplicaAndSearch,
  duplicateAsNewInTx,
  findPendingFollowupUpdate,
} from "./conflict-resolution-helpers.ts";
import { inferSyncEntityTypeFromOp } from "./alias-rewriter.ts";
import {
  isConflictDuplicateProjected,
  projectConflictDuplicateRecord,
} from "./conflict-duplicate-projection.ts";
import {
  reconcileEntityProjectionsFromBaselines,
  type EntityTargetRef,
} from "./engine-baselines.ts";
import { createResolutionMutationId, getSyncOpContainerEntityId } from "./engine-helpers.ts";
import type { DiscardedMutationIdentity } from "./engine-dead-letters.ts";
import type {
  ConfirmedBaselineSlot,
  EngineRuntimeContext,
  ResolveConflictDuplicateInput,
} from "./engine-types.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";
import { resolveScopeRootForRecord } from "./rebase-replica.ts";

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
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entityId: target.nodeId,
      spaceId: existing?.spaceId ?? null,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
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
  if (op.op !== SYNC_OP_NAMES.byKey.OutlineBatch) return op;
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

function hasOtherConflictOrDeadLetterBlocker(
  candidate: OutboxMutationRecord,
  all: readonly OutboxMutationRecord[],
  deadLetters: readonly { readonly mutationId: string; readonly groupId?: string | null | undefined }[],
  resolvedIds: ReadonlySet<string>,
): boolean {
  const groupId = candidate.groupId;
  if (groupId) {
    if (deadLetters.some((dl) => dl.groupId === groupId)) return true;
    if (
      all.some(
        (m) =>
          !resolvedIds.has(m.mutationId) &&
          m.status === "conflict" &&
          m.groupId === groupId,
      )
    ) {
      return true;
    }
  }
  const byId = new Map(all.map((m) => [m.mutationId, m]));
  const deadIds = new Set(deadLetters.map((dl) => dl.mutationId));
  const visited = new Set<string>([candidate.mutationId]);
  const queue = [...candidate.dependsOn];
  if (candidate.derivedFromMutationId) queue.push(candidate.derivedFromMutationId);
  while (queue.length > 0) {
    const depId = queue.pop();
    if (!depId || visited.has(depId) || resolvedIds.has(depId)) continue;
    visited.add(depId);
    if (deadIds.has(depId)) return true;
    const dep = byId.get(depId);
    if (!dep) continue;
    if (dep.status === "conflict") return true;
    if (dep.status === "blocked_by_dependency") {
      const isSameGroupConflictBlock =
        Boolean(groupId) &&
        dep.groupId === groupId &&
        dep.lastErrorCode === "DEPENDENCY_CONFLICT";
      if (!isSameGroupConflictBlock) return true;
      // Penetrate same-group DEPENDENCY_CONFLICT hops to check whether any real upstream blocker
      // (dead-letter, unresolved conflict, cross-group block, or discarded dependency) remains.
    }
    for (const parentId of dep.dependsOn) queue.push(parentId);
    if (dep.derivedFromMutationId) queue.push(dep.derivedFromMutationId);
  }
  return false;
}

async function replaceConflictWithPendingMutation(
  tx: OutboxTxContext,
  all: readonly OutboxMutationRecord[],
  deadLetters: readonly { readonly mutationId: string; readonly groupId?: string | null | undefined }[],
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
  const resolvedIds = new Set<string>([target.mutationId]);
  if (followup) resolvedIds.add(followup.mutationId);
  for (const other of all) {
    if (resolvedIds.has(other.mutationId)) continue;
    const referencesTargetDep = other.dependsOn.includes(target.mutationId);
    const derivedFromTarget = other.derivedFromMutationId === target.mutationId;
    const releaseConflictBlock =
      other.status === "blocked_by_dependency" &&
      other.lastErrorCode === "DEPENDENCY_CONFLICT" &&
      Boolean(target.groupId && other.groupId === target.groupId) &&
      !hasOtherConflictOrDeadLetterBlocker(other, all, deadLetters, resolvedIds);
    if (!referencesTargetDep && !derivedFromTarget && !releaseConflictBlock) {
      continue;
    }
    await tx.putMutation({
      ...other,
      dependsOn: referencesTargetDep
        ? other.dependsOn.map((dep) => (dep === target.mutationId ? freshMutationId : dep))
        : other.dependsOn,
      ...(derivedFromTarget ? { derivedFromMutationId: freshMutationId } : {}),
      ...(releaseConflictBlock
        ? {
            status: "pending" as const,
            lastErrorCode: null,
            lastErrorMessage: null,
          }
        : {}),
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
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    return ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const detail = target.conflictDetail;
      const followup =
        target.op.op === SYNC_OP_NAMES.byKey.ProsePatch
          ? findPendingFollowupUpdate(all, target.mutationId, detail.entityId)
          : undefined;
      const localMarkdown =
        followup && followup.op.op === SYNC_OP_NAMES.byKey.ProsePatch
          ? (followup.op.contentMarkdown ?? detail.localContentMarkdown)
          : detail.localContentMarkdown;

      let nextOp = target.op;
      const outlineConflict =
        detail.outline && nextOp.op === SYNC_OP_NAMES.byKey.OutlineBatch ? detail.outline : null;
      if (outlineConflict) {
        nextOp = withRebasedOutlineBaselines(nextOp, outlineConflict);
      } else if (nextOp.op === SYNC_OP_NAMES.byKey.ProsePatch) {
        const mergedRefs =
          followup && followup.op.op === SYNC_OP_NAMES.byKey.ProsePatch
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
      } else if (nextOp.op === SYNC_OP_NAMES.byKey.ObjectPatch || nextOp.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
        nextOp = {
          ...nextOp,
          expectedVersion: detail.serverVersion,
        };
      }

      await replaceConflictWithPendingMutation(tx, all, deadLetters, target, followup, nextOp, nowIso);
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

async function buildAcceptedServerBaseline(
  ctx: EngineRuntimeContext,
  entityType: OpenEntityType,
  detail: SyncConflictDetail,
  nowIso: string,
): Promise<{ readonly ref: EntityTargetRef; readonly entity: StoredSyncEntity } | null> {
  if (detail.outline) {
    const nodeId = detail.outline.nodeId;
    const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
      "outline_node",
      nodeId,
    );
    const serverNode = { ...detail.outline.serverNode };
    const updatedAt =
      typeof serverNode.updatedAt === "string" && serverNode.updatedAt.length > 0
        ? serverNode.updatedAt
        : nowIso;
    return {
      ref: { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: nodeId },
      entity: {
        key: `outline_node:${nodeId}`,
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        entityId: nodeId,
        spaceId: existing?.spaceId ?? null,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: detail.entityId,
        syncSeq: detail.serverSyncSeq ?? existing?.syncSeq ?? 0,
        version: existing?.version ?? null,
        updatedAt,
        data: serverNode,
      },
    };
  }
  if (entityType !== CORE_ENTITY_TYPES.byKey.Document) {
    if (!isPlainRecord(detail.serverEntity)) return null;
    const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
      entityType,
      detail.entityId,
    );
    const entity = detail.serverEntity;
    const spaceId =
      typeof entity.spaceId === "string" && entity.spaceId.length > 0
        ? asSpaceId(entity.spaceId)
        : (existing?.spaceId ?? null);
    const version =
      typeof entity.version === "number" ? entity.version : detail.serverVersion;
    const updatedAt =
      typeof entity.updatedAt === "string" && entity.updatedAt.length > 0
        ? entity.updatedAt
        : nowIso;
    const scopeRoot = resolveScopeRootForRecord(
      entityType,
      detail.entityId,
      entity,
      existing
        ? { scopeRootType: existing.scopeRootType, scopeRootId: existing.scopeRootId }
        : null,
    );
    return {
      ref: { entityType, entityId: detail.entityId },
      entity: {
        key: `${entityType}:${detail.entityId}`,
        entityType,
        entityId: detail.entityId,
        spaceId,
        scopeRootType: scopeRoot.scopeRootType,
        scopeRootId: scopeRoot.scopeRootId,
        syncSeq: detail.serverSyncSeq ?? existing?.syncSeq ?? 0,
        version,
        updatedAt,
        data: { ...entity, id: detail.entityId, version, updatedAt },
      },
    };
  }
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    detail.entityId,
  );
  if (isPlainRecord(detail.serverEntity)) {
    const entity = detail.serverEntity;
    const contentMarkdown =
      typeof entity.contentMarkdown === "string"
        ? entity.contentMarkdown
        : detail.serverContentMarkdown;
    const spaceId =
      typeof entity.spaceId === "string" && entity.spaceId.length > 0
        ? asSpaceId(entity.spaceId)
        : (existing?.spaceId ?? null);
    const version =
      typeof entity.version === "number" ? entity.version : detail.serverVersion;
    const updatedAt =
      typeof entity.updatedAt === "string" && entity.updatedAt.length > 0
        ? entity.updatedAt
        : nowIso;
    return {
      ref: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: detail.entityId },
      entity: {
        key: `document:${detail.entityId}`,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: detail.entityId,
        spaceId,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: detail.entityId,
        syncSeq: detail.serverSyncSeq ?? existing?.syncSeq ?? 0,
        version,
        updatedAt,
        data: { ...entity, id: detail.entityId, contentMarkdown, version, updatedAt },
        ...(existing?.oversize ? { oversize: true } : {}),
        contentSha256: sha256Hex(contentMarkdown),
      },
    };
  }
  const baseData = isPlainRecord(existing?.data)
    ? existing.data
    : { id: detail.entityId, kind: "article", title: "", tags: [] };
  const nextData: Record<string, unknown> = {
    ...baseData,
    contentMarkdown: detail.serverContentMarkdown,
    contentText: markdownToPlainText(detail.serverContentMarkdown),
    version: detail.serverVersion,
    updatedAt: nowIso,
  };
  return {
    ref: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: detail.entityId },
    entity: {
      key: `document:${detail.entityId}`,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: detail.entityId,
      spaceId: existing?.spaceId ?? null,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: detail.entityId,
      syncSeq: detail.serverSyncSeq ?? existing?.syncSeq ?? 0,
      version: detail.serverVersion,
      updatedAt: nowIso,
      data: nextData,
      ...(existing?.oversize ? { oversize: true } : {}),
      contentSha256: sha256Hex(detail.serverContentMarkdown),
    },
  };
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
        target.op.op === SYNC_OP_NAMES.byKey.ProsePatch
          ? findPendingFollowupUpdate(all, mutationId, detailSnapshot.entityId)
          : undefined;
      if (followup) {
        await tx.deleteMutation(followup.mutationId);
      }
      const removedSeeds = followup ? [target, followup] : [target];
      const discardedIdentities: DiscardedMutationIdentity[] = removedSeeds.map((seed) => ({
        entityType: resolveSyncOpMetadata(seed.op).entityType,
        entityId: getSyncOpContainerEntityId(seed.op),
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
      const hasPendingAfterAccept = remainingAll.some(
        (m) =>
          m.status === "pending" &&
          !blockedIds.includes(m.mutationId) &&
          (m.op.op === SYNC_OP_NAMES.byKey.ProsePatch
            ? m.op.documentId === detailSnapshot.entityId
            : m.op.entityId === detailSnapshot.entityId),
      );
      const targetEntityType = inferSyncEntityTypeFromOp(target.op);
      return {
        detail: detailSnapshot,
        entityType: targetEntityType,
        blockedIds,
        discardedIdentities,
        hasPendingAfterAccept,
      };
    });

    const accepted = await buildAcceptedServerBaseline(ctx, res.entityType, res.detail, nowIso);
    let searchDeleteDocIds: readonly DocumentId[] = [];
    let searchUpsertDocs: Parameters<NonNullable<EngineRuntimeContext["searchIndex"]>["upsertDocuments"]>[0] = [];
    if (accepted) {
      const baselineUpdates = new Map<string, ConfirmedBaselineSlot>([
        [`${accepted.ref.entityType}:${accepted.ref.entityId}`, { kind: "present", entity: accepted.entity }],
      ]);
      const recon = await reconcileEntityProjectionsFromBaselines(ctx, [accepted.ref], {
        nowIso,
        baselineUpdates,
      });
      searchDeleteDocIds = recon.searchDeleteDocIds;
      searchUpsertDocs = [...recon.searchUpsertDocs];
    }
    return {
      detail: res.detail,
      blockedIds: res.blockedIds,
      discardedIdentities: res.discardedIdentities,
      hasPendingAfterAccept: res.hasPendingAfterAccept,
      searchDeleteDocIds,
      searchUpsertDocs,
    };
  });

  if (ctx.searchIndex) {
    if (appliedDoc.searchDeleteDocIds.length > 0) {
      await ctx.searchIndex.removeDocuments([...new Set(appliedDoc.searchDeleteDocIds)]);
    }
    if (appliedDoc.searchUpsertDocs.length > 0) {
      await ctx.searchIndex.upsertDocuments(appliedDoc.searchUpsertDocs);
    }
  }

  if (appliedDoc.blockedIds.length > 0) {
    await ctx.recordDiagnostic(
      "warn",
      "push",
      `Blocked ${appliedDoc.blockedIds.length} downstream/group mutation(s) after discarding conflict ${mutationId}`,
      { blockedMutationIds: appliedDoc.blockedIds },
    );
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
    const deadLetters = await ctx.outboxStore.listDeadLetters();
    const detail = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const target = all.find((m) => m.mutationId === mutationId);
      if (!target || target.status !== "conflict" || !target.conflictDetail) {
        throw new Error(`Conflict mutation ${mutationId} not found`);
      }
      const conflictDetail = target.conflictDetail;
      if (target.op.op === SYNC_OP_NAMES.byKey.ObjectPatch || target.op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
        throw new Error("Manual merge is not supported for metadata/patch/lifecycle conflicts");
      }
      const followup =
        target.op.op === SYNC_OP_NAMES.byKey.ProsePatch
          ? findPendingFollowupUpdate(all, target.mutationId, conflictDetail.entityId)
          : undefined;

      let nextOp: SyncMutationOp = target.op;
      if (target.op.op === SYNC_OP_NAMES.byKey.OutlineBatch && conflictDetail.outline) {
        const outlineConflict = conflictDetail.outline;
        const rebased = withRebasedOutlineBaselines(target.op, outlineConflict);
        if (rebased.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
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
      } else if (target.op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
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

      await replaceConflictWithPendingMutation(tx, all, deadLetters, target, followup, nextOp, nowIso);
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
    outcome.record.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert ? outcome.record.op.entityId : undefined;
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
