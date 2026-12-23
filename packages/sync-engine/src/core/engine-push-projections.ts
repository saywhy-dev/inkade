import type { DocumentId, SyncPushMutationResult } from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  isPlainRecord,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type { OutboxMutationRecord } from "../types/index.ts";
import {
  buildConfirmedEntityFromPushResult,
  collectAffectedEntityRefsForOp,
  readConfirmedBaselines,
  reconcileEntityProjectionsFromBaselines,
  replayOutboxOpsOnBaseline,
  type EntityTargetRef,
} from "./engine-baselines.ts";
import type { buildSearchDocInputFromRecord } from "./engine-helpers.ts";
import type { ConfirmedBaselineSlot, EngineRuntimeContext } from "./engine-types.ts";
import type { settlePushBatch } from "./rebase.ts";
import { isDeleteSyncMutationOp } from "./rebase-replica.ts";

interface SettledProjectionCollector {
  readonly ctx: EngineRuntimeContext;
  readonly fallbackSeq: number;
  readonly nowIso: string;
  readonly existingBaselines: Readonly<Record<string, ConfirmedBaselineSlot>>;
  readonly targetRefs: EntityTargetRef[];
  readonly baselineUpdates: Map<string, ConfirmedBaselineSlot>;
  readonly dropBaselineKeys: Set<string>;
  readonly skipReplayWhenNoMutation: Set<string>;
  readonly mustReconcileKeys: Set<string>;
}

async function recordConfirmedBaselineUpdate(
  collector: SettledProjectionCollector,
  ref: EntityTargetRef,
  result: SyncPushMutationResult,
): Promise<void> {
  const existing = await collector.ctx.replicaStore.getEntity(ref.entityType, ref.entityId);
  const built = buildConfirmedEntityFromPushResult({
    entityType: ref.entityType,
    entityId: ref.entityId,
    result,
    existing,
    fallbackSeq: collector.fallbackSeq,
    nowIso: collector.nowIso,
  });
  if (built) {
    collector.baselineUpdates.set(`${ref.entityType}:${ref.entityId}`, { kind: "present", entity: built });
  }
}

async function recordOutlineConflictBaseline(
  collector: SettledProjectionCollector,
  documentId: string,
  originalRes: SyncPushMutationResult,
  outlineConflict: NonNullable<NonNullable<SyncPushMutationResult["conflict"]>["outline"]>,
): Promise<void> {
  const nodeId = outlineConflict.nodeId;
  const nodeKey = `outline_node:${nodeId}`;
  collector.mustReconcileKeys.add(nodeKey);
  const existingNode = await collector.ctx.replicaStore.getEntity("outline_node", nodeId);
  const serverNodeData: Record<string, unknown> = { ...outlineConflict.serverNode };
  const updatedAt = typeof serverNodeData.updatedAt === "string" ? serverNodeData.updatedAt : collector.nowIso;
  const syncSeq = typeof originalRes.syncSeq === "number" && originalRes.syncSeq > 0
    ? originalRes.syncSeq
    : collector.fallbackSeq;
  collector.baselineUpdates.set(nodeKey, {
    kind: "present",
    entity: {
      key: nodeKey,
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entityId: nodeId,
      spaceId: existingNode ? existingNode.spaceId : null,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: documentId,
      syncSeq,
      version: null,
      updatedAt,
      data: serverNodeData,
    },
  });
}

async function reconcileSingleEntityOutcome(
  collector: SettledProjectionCollector,
  mutation: OutboxMutationRecord,
  ref: EntityTargetRef,
  originalRes: SyncPushMutationResult,
  cascadeBlockedWithoutSettle: boolean,
): Promise<void> {
  const entityKey = `${ref.entityType}:${ref.entityId}`;
  const rawEntity = isPlainRecord(originalRes.entity) ? originalRes.entity : null;
  const isTrashedDoc =
    ref.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    rawEntity !== null &&
    typeof rawEntity.trashedAt === "string" &&
    rawEntity.trashedAt.length > 0;
  const isAppliedOrRedirect =
    originalRes.status === SYNC_MUTATION_STATUSES.byKey.Applied ||
    originalRes.status === SYNC_MUTATION_STATUSES.byKey.Merged ||
    originalRes.status === SYNC_MUTATION_STATUSES.byKey.Redirected;

  if (isAppliedOrRedirect) {
    let targetRef = ref;
    if (
      originalRes.status === SYNC_MUTATION_STATUSES.byKey.Redirected &&
      originalRes.canonicalEntityId &&
      originalRes.canonicalEntityId !== ref.entityId
    ) {
      collector.dropBaselineKeys.add(entityKey);
      targetRef = { entityType: ref.entityType, entityId: originalRes.canonicalEntityId };
      collector.targetRefs.push(targetRef);
    }
    const targetKey = `${targetRef.entityType}:${targetRef.entityId}`;
    const restoredDoc =
      targetRef.entityType === CORE_ENTITY_TYPES.byKey.Document &&
      rawEntity !== null &&
      rawEntity.trashedAt === null;
    const isActualDelete = (isDeleteSyncMutationOp(mutation.op) && !restoredDoc) || isTrashedDoc;
    if (isActualDelete) {
      collector.baselineUpdates.set(targetKey, { kind: "absent" });
    } else if (rawEntity !== null || isPlainRecord(originalRes.assignedFields)) {
      await recordConfirmedBaselineUpdate(collector, targetRef, originalRes);
    }
    collector.skipReplayWhenNoMutation.add(targetKey);
    return;
  }
  if (originalRes.status === SYNC_MUTATION_STATUSES.byKey.Conflict && rawEntity !== null) {
    collector.mustReconcileKeys.add(entityKey);
    await recordConfirmedBaselineUpdate(collector, ref, originalRes);
    return;
  }
  if (originalRes.status === SYNC_MUTATION_STATUSES.byKey.Rejected && !cascadeBlockedWithoutSettle) {
    collector.mustReconcileKeys.add(entityKey);
    return;
  }
}

function resolveDailyCanonicalDocId(
  op: OutboxMutationRecord["op"],
  originalRes: SyncPushMutationResult,
): string | null {
  if (op.op !== SYNC_OP_NAMES.byKey.DailyAppend || originalRes.entityType !== CORE_ENTITY_TYPES.byKey.Document) return null;
  if (typeof originalRes.canonicalEntityId === "string" && originalRes.canonicalEntityId.length > 0) {
    return originalRes.canonicalEntityId;
  }
  if (typeof originalRes.entityId === "string" && originalRes.entityId.length > 0) {
    return originalRes.entityId;
  }
  return null;
}

async function advanceOutlineOrDailyBaseline(
  collector: SettledProjectionCollector,
  op: OutboxMutationRecord["op"],
  refs: readonly EntityTargetRef[],
  originalRes: SyncPushMutationResult,
): Promise<void> {
  const syncSeq = typeof originalRes.syncSeq === "number" && originalRes.syncSeq > 0
    ? originalRes.syncSeq
    : Math.max(1, collector.fallbackSeq);
  const resolvedDocId = resolveDailyCanonicalDocId(op, originalRes);
  for (const ref of refs) {
    const key = `${ref.entityType}:${ref.entityId}`;
    if (
      op.op === SYNC_OP_NAMES.byKey.DailyAppend &&
      ref.entityType === CORE_ENTITY_TYPES.byKey.Document
    ) {
      if (resolvedDocId !== null && resolvedDocId !== ref.entityId) {
        collector.dropBaselineKeys.add(key);
        continue;
      }
      if (isPlainRecord(originalRes.entity)) {
        await recordConfirmedBaselineUpdate(collector, ref, originalRes);
      }
      collector.skipReplayWhenNoMutation.add(key);
      continue;
    }
    const currentSlot = collector.baselineUpdates.get(key) ?? collector.existingBaselines[key];
    if (currentSlot !== undefined) {
      const baseEntity = currentSlot.kind === "present" ? currentSlot.entity : null;
      const replayed = replayOutboxOpsOnBaseline(
        ref.entityType,
        ref.entityId,
        baseEntity,
        [op],
        collector.nowIso,
      );
      if (replayed === null) {
        collector.baselineUpdates.set(key, { kind: "absent" });
      } else {
        const nextEntity =
          resolvedDocId !== null && ref.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && isPlainRecord(replayed.data)
            ? {
                ...replayed,
                scopeRootType: "document" as const,
                scopeRootId: resolvedDocId,
                syncSeq,
                data: { ...replayed.data, documentId: resolvedDocId },
              }
            : { ...replayed, syncSeq };
        collector.baselineUpdates.set(key, { kind: "present", entity: nextEntity });
      }
    }
    collector.skipReplayWhenNoMutation.add(key);
  }
}

async function reconcileSingleSettledItem(
  collector: SettledProjectionCollector,
  item: Awaited<ReturnType<typeof settlePushBatch>>[number],
  originalRes: SyncPushMutationResult,
): Promise<void> {
  const refs = collectAffectedEntityRefsForOp(item.mutation.op);
  collector.targetRefs.push(...refs);
  if (originalRes.status === SYNC_MUTATION_STATUSES.byKey.Conflict && item.mutation.op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    const outlineConflict = originalRes.conflict?.outline;
    if (outlineConflict) {
      await recordOutlineConflictBaseline(collector, item.mutation.op.entityId, originalRes, outlineConflict);
      return;
    }
  }
  if (item.mutation.op.op === SYNC_OP_NAMES.byKey.DailyAppend || item.mutation.op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
    const isAppliedOrRedirect =
      originalRes.status === SYNC_MUTATION_STATUSES.byKey.Applied ||
      originalRes.status === SYNC_MUTATION_STATUSES.byKey.Merged ||
      originalRes.status === SYNC_MUTATION_STATUSES.byKey.Redirected;
    if (isAppliedOrRedirect) {
      await advanceOutlineOrDailyBaseline(collector, item.mutation.op, refs, originalRes);
    } else if (originalRes.status === SYNC_MUTATION_STATUSES.byKey.Rejected && !item.cascadeBlockedWithoutSettle) {
      for (const r of refs) collector.mustReconcileKeys.add(`${r.entityType}:${r.entityId}`);
    }
    return;
  }
  if (refs.length !== 1 || !refs[0]) return;
  await reconcileSingleEntityOutcome(
    collector,
    item.mutation,
    refs[0],
    originalRes,
    Boolean(item.cascadeBlockedWithoutSettle),
  );
}

export async function reconcileSettledBatchProjections(
  ctx: EngineRuntimeContext,
  settledItems: Awaited<ReturnType<typeof settlePushBatch>>,
  originalResults: ReadonlyMap<string, SyncPushMutationResult>,
  nowIso: string,
  searchDeleteDocIds: DocumentId[],
  searchUpsertDocs: NonNullable<ReturnType<typeof buildSearchDocInputFromRecord>>[],
): Promise<void> {
  const meta = await ctx.replicaStore.getMeta();
  const collector: SettledProjectionCollector = {
    ctx,
    fallbackSeq: Math.max(1, meta ? meta.lastSeq : 0),
    nowIso,
    existingBaselines: readConfirmedBaselines(meta),
    targetRefs: [],
    baselineUpdates: new Map<string, ConfirmedBaselineSlot>(),
    dropBaselineKeys: new Set<string>(),
    skipReplayWhenNoMutation: new Set<string>(),
    mustReconcileKeys: new Set<string>(),
  };
  for (const item of settledItems) {
    const mappedRes = originalResults.get(item.mutation.mutationId);
    await reconcileSingleSettledItem(collector, item, mappedRes ? mappedRes : item.result);
  }
  for (const key of collector.mustReconcileKeys) {
    collector.skipReplayWhenNoMutation.delete(key);
  }
  const recon = await reconcileEntityProjectionsFromBaselines(ctx, collector.targetRefs, {
    nowIso,
    baselineUpdates: collector.baselineUpdates,
    dropBaselineKeys: collector.dropBaselineKeys,
    skipReplayWhenNoMutation: collector.skipReplayWhenNoMutation,
  });
  searchDeleteDocIds.push(...recon.searchDeleteDocIds);
  searchUpsertDocs.push(...recon.searchUpsertDocs);
}
