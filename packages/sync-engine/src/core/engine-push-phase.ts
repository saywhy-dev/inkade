import {
  classifyPushBatchAcks,
  CORE_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  evaluateSyncPushRequestBudget,
  isKnownSyncEntityType,
  isPermanentSyncRejectionCode,
  isPlainRecord,
  LOCAL_SYNC_STORAGE_VERSION,
  measureSyncPushRequestUtf8Bytes,
  PROTOCOL_VERSION_MISMATCH,
  resolveSyncOpMetadata,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  SYNC_PUSH_ERROR_CODES,
  type DocumentId,
  type LocalFirstAppliedOutcome,
  type SyncPushMutationResult,
  type SyncPushResponse,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { runTwoStageBootstrap } from "./engine-bootstrap.ts";
import {
  blockEngineForProtocolVersionMismatch,
  buildSearchDocInputFromRecord,
  createInitialMeta,
  extractErrorMessage,
  getSyncOpContainerEntityId,
  isPayloadTooLargeError,
  isProtocolVersionMismatchError,
  isSessionExpiredError,
  isTokenRevokedError,
  isValidationBadRequestError,
  SINGLE_MUTATION_413_DLQ_MIN_BYTES,
  UnknownSyncEntityTypeError,
  validateWorkspaceSchemaVersion,
} from "./engine-helpers.ts";
import {
  buildConfirmedEntityFromPushResult,
  collectAffectedEntityRefsForOp,
  readConfirmedBaselines,
  reconcileEntityProjectionsFromBaselines,
  replayOutboxOpsOnBaseline,
  type EntityTargetRef,
} from "./engine-baselines.ts";
import {
  markBatchInFlight,
  matchesFrozenMutationRecord,
  prepareWireEnvelopes,
  reassignRedirectedBlobs,
  revertInFlightBatch,
} from "./engine-push-wire.ts";
import type { ConfirmedBaselineSlot, EngineRuntimeContext } from "./engine-types.ts";
import {
  evaluatePushBatchFeasibility,
  findOversizedPushUnit,
  packPushBatch,
} from "./partitioner.ts";
import {
  reconcileRejectedReplica,
  settlePushBatch,
  type SettlePushBatchEntry,
} from "./rebase.ts";
import { blockTransitiveDependentsInTx } from "./rebase-outbox.ts";
import { isDeleteSyncMutationOp } from "./rebase-replica.ts";

function selectMatchingFrozenRoots(
  frozenBatch: readonly OutboxMutationRecord[],
  all: readonly OutboxMutationRecord[],
): OutboxMutationRecord[] {
  const byId = new Map(all.map((m) => [m.mutationId, m]));
  const frozenByGroup = new Map<string, OutboxMutationRecord[]>();
  const liveCountByGroup = new Map<string, number>();

  for (const row of all) {
    if (row.groupId) {
      const prevCount = liveCountByGroup.get(row.groupId);
      if (prevCount === undefined) liveCountByGroup.set(row.groupId, 1);
      else liveCountByGroup.set(row.groupId, prevCount + 1);
    }
  }
  for (const item of frozenBatch) {
    if (!item.groupId) continue;
    const list = frozenByGroup.get(item.groupId);
    if (list) list.push(item);
    else frozenByGroup.set(item.groupId, [item]);
  }

  const invalidGroups = new Set<string>();
  for (const [groupId, members] of frozenByGroup) {
    if (liveCountByGroup.get(groupId) !== members.length) {
      invalidGroups.add(groupId);
      continue;
    }
    if (
      members.some((item) => {
        const live = byId.get(item.mutationId);
        return !live || !matchesFrozenMutationRecord(live, item);
      })
    ) {
      invalidGroups.add(groupId);
    }
  }

  const roots: OutboxMutationRecord[] = [];
  const seenGroups = new Set<string>();
  for (const item of frozenBatch) {
    if (item.groupId) {
      if (invalidGroups.has(item.groupId) || seenGroups.has(item.groupId)) continue;
      seenGroups.add(item.groupId);
    }
    const live = byId.get(item.mutationId);
    if (!live || !matchesFrozenMutationRecord(live, item)) continue;
    roots.push(live);
  }
  return roots;
}

async function deadLetterBatchAsRejected(
  ctx: EngineRuntimeContext,
  frozenBatch: readonly OutboxMutationRecord[],
  errorCode: string,
  errorMessage: string,
  diagnosticMessage: string,
): Promise<number> {
  if (frozenBatch.length === 0) return 0;
  const nowIso = ctx.nowIso();
  const retryable = !isPermanentSyncRejectionCode(errorCode);
  const outcome = await ctx.serializeOutboxOp(async () => {
    const deadLetteredRoots = await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const roots = selectMatchingFrozenRoots(frozenBatch, all);
      if (roots.length === 0) return [];
      for (const root of roots) {
        await tx.deleteMutation(root.mutationId);
        await tx.putDeadLetter({
          mutationId: root.mutationId,
          clientId: root.clientId,
          clientSeq: root.clientSeq,
          partitionKey: root.partitionKey,
          ...(root.groupId !== undefined ? { groupId: root.groupId } : {}),
          dependsOn: root.dependsOn,
          ...(root.derivedFromMutationId !== undefined
            ? { derivedFromMutationId: root.derivedFromMutationId }
            : {}),
          op: root.op,
          errorCode,
          errorMessage,
          failedAt: nowIso,
          retryable,
        });
      }
      const rootIds = new Set(roots.map((r) => r.mutationId));
      const remaining = all.filter((m) => !rootIds.has(m.mutationId));
      await blockTransitiveDependentsInTx(tx, remaining, {
        seeds: roots,
        nowIso,
        errorCode: "DEPENDENCY_DEAD_LETTERED",
        errorMessage: "Blocked by dead-lettered upstream dependency",
        includeInFlight: true,
      });
      return roots;
    });
    if (deadLetteredRoots.length === 0) {
      return null;
    }

    const targetRefs: EntityTargetRef[] = [];
    for (const root of deadLetteredRoots) {
      targetRefs.push(...collectAffectedEntityRefsForOp(root.op));
    }
    const recon = await reconcileEntityProjectionsFromBaselines(ctx, targetRefs, { nowIso });
    const searchDeleteDocIds: DocumentId[] = [...recon.searchDeleteDocIds];
    for (const root of deadLetteredRoots) {
      const refs = collectAffectedEntityRefsForOp(root.op);
      if (!refs.some((r) => recon.unbaselinedKeys.has(`${r.entityType}:${r.entityId}`))) {
        continue;
      }
      const rollback = await reconcileRejectedReplica({
        replicaStore: ctx.replicaStore,
        op: root.op,
        result: { mutationId: root.mutationId, status: "rejected", errorCode, errorMessage },
        nowIso,
      });
      if (rollback.searchDeleteDocId) searchDeleteDocIds.push(rollback.searchDeleteDocId);
      if (rollback.searchDeleteDocIds?.length) {
        searchDeleteDocIds.push(...rollback.searchDeleteDocIds);
      }
    }
    return {
      count: deadLetteredRoots.length,
      searchDeleteDocIds,
      searchUpsertDocs: recon.searchUpsertDocs,
    };
  });
  if (!outcome) {
    return 0;
  }
  if (ctx.searchIndex) {
    if (outcome.searchDeleteDocIds.length > 0) {
      await ctx.searchIndex.removeDocuments([...new Set(outcome.searchDeleteDocIds)]);
    }
    if (outcome.searchUpsertDocs.length > 0) {
      await ctx.searchIndex.upsertDocuments([...outcome.searchUpsertDocs]);
    }
  }

  ctx.state.lastError = errorMessage;
  await ctx.recordDiagnostic("error", "push", diagnosticMessage);
  await ctx.refreshState();
  return outcome.count;
}

async function handlePushTransportError(
  ctx: EngineRuntimeContext,
  err: unknown,
  frozenBatch: readonly OutboxMutationRecord[],
  cycleOnlineSignal: AbortSignal,
  preparedPayloadBytes: number,
): Promise<"continue_loop" | "rethrow"> {
  if (isTokenRevokedError(err) || isSessionExpiredError(err)) {
    await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
    return "rethrow";
  }
  if (isProtocolVersionMismatchError(err)) {
    // Keep every queued mutation pending (never dead-letter a protocol mismatch as a 400
    // VALIDATION_ERROR) and fail closed until the client/server versions are reconciled.
    await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false, error: err });
    await blockEngineForProtocolVersionMismatch(ctx, "push", err);
    return "continue_loop";
  }
  if (
    cycleOnlineSignal.aborted ||
    !ctx.state.online ||
    ctx.state.stopController.signal.aborted
  ) {
    await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
    return "rethrow";
  }
  if (isPayloadTooLargeError(err)) {
    const effectiveBatchSize = Math.min(ctx.state.currentPushBatchSize, frozenBatch.length);
    if (effectiveBatchSize > 1) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      ctx.state.currentPushBatchSize = Math.max(1, Math.floor(effectiveBatchSize / 2));
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `HTTP 413 Payload Too Large: reduced push batch size to ${ctx.state.currentPushBatchSize}`,
      );
      return "continue_loop";
    }
    if (preparedPayloadBytes < SINGLE_MUTATION_413_DLQ_MIN_BYTES) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: true, error: err });
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `HTTP 413 on tiny ${preparedPayloadBytes}B single-mutation request (likely edge/proxy limit); retained in outbox for retry`,
      );
      return "rethrow";
    }
    const errorMessage = extractErrorMessage(err);
    await deadLetterBatchAsRejected(
      ctx,
      frozenBatch,
      "PAYLOAD_TOO_LARGE",
      errorMessage,
      `HTTP 413 Payload Too Large at batch size 1; moved ${frozenBatch.length} mutation(s) to dead-letter queue: ${errorMessage}`,
    );
    return "continue_loop";
  }
  if (isValidationBadRequestError(err)) {
    const effectiveBatchSize = Math.min(ctx.state.currentPushBatchSize, frozenBatch.length);
    if (effectiveBatchSize > 1) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      ctx.state.currentPushBatchSize = Math.max(1, Math.floor(effectiveBatchSize / 2));
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `HTTP 400 Validation Error: reduced push batch size to ${ctx.state.currentPushBatchSize} to isolate offending mutation`,
      );
      return "continue_loop";
    }
    const errorMessage = extractErrorMessage(err);
    await deadLetterBatchAsRejected(
      ctx,
      frozenBatch,
      "VALIDATION_ERROR",
      errorMessage,
      `HTTP 400 Validation Error at batch size 1; moved ${frozenBatch.length} mutation(s) to dead-letter queue: ${errorMessage}`,
    );
    return "continue_loop";
  }

  await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: true, error: err });
  await ctx.recordDiagnostic(
    "warn",
    "push",
    `Push failed (retry backoff applied): ${extractErrorMessage(err)}`,
  );
  return "rethrow";
}

async function resetAndRebootstrapFromPush(
  ctx: EngineRuntimeContext,
  remainingInFlight: readonly OutboxMutationRecord[],
  reason: string,
): Promise<void> {
  if (remainingInFlight.length > 0) {
    await revertInFlightBatch(ctx, remainingInFlight, { incrementRetry: false });
  }
  await ctx.recordDiagnostic("warn", "push", reason);
  await ctx.replicaStore.selfHealReset();
  await ctx.searchIndex?.clear();
  await runTwoStageBootstrap(ctx, 0);
  await ctx.refreshState();
}

function recordAppliedMutationObservations(
  ctx: EngineRuntimeContext,
  settledItems: readonly Awaited<ReturnType<typeof settlePushBatch>>[number][],
): void {
  for (const item of settledItems) {
    const { mutation, result: res, outcome, cascadeBlockedWithoutSettle } = item;
    if (cascadeBlockedWithoutSettle) continue;
    if (
      outcome.status === SYNC_MUTATION_STATUSES.byKey.Applied ||
      outcome.status === SYNC_MUTATION_STATUSES.byKey.Merged ||
      outcome.status === SYNC_MUTATION_STATUSES.byKey.Redirected
    ) {
      const appliedOutcome: LocalFirstAppliedOutcome = outcome.status;
      ctx.onAppliedMutationObservation?.({
        namespace: ctx.namespace,
        entityType: resolveSyncOpMetadata(mutation.op).entityType,
        entityId: getSyncOpContainerEntityId(mutation.op),
        mutationId: mutation.mutationId,
        outcome: appliedOutcome,
        ...(typeof res.newVersion === "number" ? { serverVersion: res.newVersion } : {}),
        ...(res.canonicalEntityId !== undefined
          ? { canonicalEntityId: res.canonicalEntityId }
          : {}),
      });
    }
  }
}

async function applySettledMutationSideEffects(
  ctx: EngineRuntimeContext,
  item: Awaited<ReturnType<typeof settlePushBatch>>[number],
  searchDeleteDocIds: DocumentId[],
  searchUpsertDocs: NonNullable<ReturnType<typeof buildSearchDocInputFromRecord>>[],
): Promise<void> {
  const { mutation, result: res, outcome, cascadeBlockedWithoutSettle } = item;
  if (cascadeBlockedWithoutSettle) return;

  if (outcome.redirectAlias?.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    await reassignRedirectedBlobs(ctx, outcome.redirectAlias.oldId, outcome.redirectAlias.canonicalId);
  }
  if (ctx.searchIndex) {
    if (outcome.searchDeleteDocId) searchDeleteDocIds.push(outcome.searchDeleteDocId);
    if (outcome.searchDeleteDocIds?.length) searchDeleteDocIds.push(...outcome.searchDeleteDocIds);
    const searchInput = outcome.searchUpsertDoc
      ? buildSearchDocInputFromRecord(outcome.searchUpsertDoc)
      : null;
    if (searchInput) searchUpsertDocs.push(searchInput);
  }

  if (outcome.status === SYNC_MUTATION_STATUSES.byKey.Conflict) {
    await ctx.recordDiagnostic("warn", "push", `Conflict detected on ${mutation.op.op} (${getSyncOpContainerEntityId(mutation.op)})`);
  } else if (outcome.status === SYNC_MUTATION_STATUSES.byKey.Rejected) {
    await ctx.recordDiagnostic(
      "error",
      "push",
      `Mutation ${mutation.mutationId} rejected -> dead letter (${res.errorCode ?? "UNKNOWN"})`,
      { errorCode: res.errorCode, blockedMutationIds: outcome.blockedMutationIds ?? [] },
    );
  } else if (outcome.status === SYNC_MUTATION_STATUSES.byKey.Merged) {
    await ctx.recordDiagnostic("info", "rebase", `Auto-merged ${getSyncOpContainerEntityId(mutation.op)} to v${res.newVersion ?? "?"}`);
  }

  if (outcome.editorRebase && ctx.editorRebaseBridge) {
    try {
      await ctx.editorRebaseBridge.applyNonDestructiveRebase(outcome.editorRebase);
    } catch (bridgeErr) {
      await ctx.recordDiagnostic(
        "warn",
        "rebase",
        `Active editor rebase bridge rejected/failed: ${extractErrorMessage(bridgeErr)}`,
      );
    }
  }
}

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
      entityType: "outline_node",
      entityId: nodeId,
      spaceId: existingNode ? existingNode.spaceId : null,
      scopeRootType: "document",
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
    if (originalRes.status === SYNC_MUTATION_STATUSES.byKey.Redirected && originalRes.canonicalEntityId && originalRes.canonicalEntityId !== ref.entityId) {
      collector.dropBaselineKeys.add(entityKey);
      const canonRef: EntityTargetRef = { entityType: ref.entityType, entityId: originalRes.canonicalEntityId };
      collector.targetRefs.push(canonRef);
      await recordConfirmedBaselineUpdate(collector, canonRef, originalRes);
      collector.skipReplayWhenNoMutation.add(`${canonRef.entityType}:${canonRef.entityId}`);
      return;
    }
    const restoredDoc = ref.entityType === CORE_ENTITY_TYPES.byKey.Document && rawEntity !== null && rawEntity.trashedAt === null;
    const isActualDelete = (isDeleteSyncMutationOp(mutation.op) && !restoredDoc) || isTrashedDoc;
    if (isActualDelete) collector.baselineUpdates.set(entityKey, { kind: "absent" });
    else if (rawEntity !== null || isPlainRecord(originalRes.assignedFields)) {
      await recordConfirmedBaselineUpdate(collector, ref, originalRes);
    }
    collector.skipReplayWhenNoMutation.add(entityKey);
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

async function reconcileSettledBatchProjections(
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

async function settlePushBatchResults(
  ctx: EngineRuntimeContext,
  frozenBatch: readonly OutboxMutationRecord[],
  pushRes: SyncPushResponse,
): Promise<"ok" | "rebootstrapped"> {
  const aliases = await ctx.outboxStore.listAliases();
  const knownAliases = new Map<string, string>();
  for (const alias of aliases) {
    knownAliases.set(`${alias.entityType}:${alias.clientEntityId}`, alias.canonicalEntityId);
  }
  const classified = classifyPushBatchAcks(frozenBatch, pushRes.results, knownAliases);
  const originalResults = new Map<string, SyncPushMutationResult>();
  const entries: SettlePushBatchEntry[] = classified.settled.map(({ mutation, result }) => {
    originalResults.set(mutation.mutationId, result);
    return {
      mutation,
      result,
      deferredGroupAborted:
        result.status === SYNC_MUTATION_STATUSES.byKey.Rejected &&
        result.errorCode === SYNC_PUSH_ERROR_CODES.byKey.GroupAborted,
    };
  });
  const nowIso = ctx.nowIso();

  const searchDeleteDocIds: DocumentId[] = [];
  const searchUpsertDocs: NonNullable<ReturnType<typeof buildSearchDocInputFromRecord>>[] = [];
  let settledItems: Awaited<ReturnType<typeof settlePushBatch>> = [];
  try {
    settledItems = await ctx.serializeOutboxOp(async () => {
      const settled =
        entries.length > 0
          ? await settlePushBatch({ replicaStore: ctx.replicaStore, outboxStore: ctx.outboxStore, entries, nowIso })
          : [];
      await reconcileSettledBatchProjections(
        ctx,
        settled,
        originalResults,
        nowIso,
        searchDeleteDocIds,
        searchUpsertDocs,
      );
      recordAppliedMutationObservations(ctx, settled);
      return settled;
    });
  } catch (err) {
    if (err instanceof UnknownSyncEntityTypeError) {
      await resetAndRebootstrapFromPush(
        ctx,
        frozenBatch,
        `Push settlement encountered unknown entity type "${err.entityType}"; resetting replica`,
      );
      return "rebootstrapped";
    }
    throw err;
  }

  for (const item of settledItems) {
    await applySettledMutationSideEffects(ctx, item, searchDeleteDocIds, searchUpsertDocs);
  }
  if (ctx.searchIndex) {
    if (searchDeleteDocIds.length > 0) await ctx.searchIndex.removeDocuments([...new Set(searchDeleteDocIds)]);
    if (searchUpsertDocs.length > 0) await ctx.searchIndex.upsertDocuments(searchUpsertDocs);
  }
  if (classified.deferred.length > 0) {
    await revertInFlightBatch(
      ctx,
      classified.deferred,
      { incrementRetry: true },
    );
  }
  if (
    classified.missingMutationIds.length > 0 ||
    classified.duplicateMutationIds.length > 0 ||
    classified.unknownMutationIds.length > 0 ||
    classified.mismatchedTargetMutationIds.length > 0
  ) {
    await ctx.recordDiagnostic(
      "warn",
      "push",
      "Push response contained missing, duplicate, unknown, or mismatched-target ACK entries; ambiguous units retained for retry",
      {
        missingMutationIds: classified.missingMutationIds,
        duplicateMutationIds: classified.duplicateMutationIds,
        unknownMutationIds: classified.unknownMutationIds,
        mismatchedTargetMutationIds: classified.mismatchedTargetMutationIds,
      },
    );
  }
  return "ok";
}

const MAX_NO_PROGRESS_PUSH_RETRIES = 8;

async function recordNoProgressAndShouldStop(
  ctx: EngineRuntimeContext,
  retries: number,
  reason: string,
): Promise<{ readonly nextRetries: number; readonly stop: boolean }> {
  const nextRetries = retries + 1;
  if (nextRetries >= MAX_NO_PROGRESS_PUSH_RETRIES) {
    await ctx.recordDiagnostic("warn", "push", `${reason} (${nextRetries}x); deferring push cycle`);
    return { nextRetries, stop: true };
  }
  return { nextRetries, stop: false };
}

export async function runPushPhase(ctx: EngineRuntimeContext): Promise<void> {
  let noProgressRetries = 0;
  while (ctx.canHitNetwork() && !ctx.state.stopController.signal.aborted) {
    const allMutations = await ctx.outboxStore.listMutations();
    const packOptions = {
      now: ctx.now(),
      maxItems: ctx.state.currentPushBatchSize,
      clientId: ctx.clientId,
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    };
    const batch = packPushBatch(allMutations, packOptions);
    if (batch.length === 0) {
      const oversizedUnit = findOversizedPushUnit(allMutations, packOptions.now, {
        clientId: ctx.clientId,
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      });
      if (oversizedUnit) {
        const removed = await deadLetterBatchAsRejected(
          ctx,
          oversizedUnit.records,
          "PAYLOAD_TOO_LARGE",
          oversizedUnit.message,
          `Push unit ${oversizedUnit.records[0]?.groupId ?? oversizedUnit.records[0]?.mutationId ?? "unknown"} (${oversizedUnit.records.length} ops) exceeds hard protocol limits (${oversizedUnit.reason}); moved to dead-letter queue`,
        );
        if (removed > 0) {
          noProgressRetries = 0;
          continue;
        }
        const guard = await recordNoProgressAndShouldStop(
          ctx,
          noProgressRetries,
          "Oversized push unit changed before dead-lettering",
        );
        noProgressRetries = guard.nextRetries;
        if (guard.stop) break;
        continue;
      }
      break;
    }

    const frozenBatch = await markBatchInFlight(ctx, batch);
    if (frozenBatch.length === 0) {
      const guard = await recordNoProgressAndShouldStop(
        ctx,
        noProgressRetries,
        "Outbox selection changed before freeze",
      );
      noProgressRetries = guard.nextRetries;
      if (guard.stop) break;
      continue;
    }

    const frozenFeasibility = evaluatePushBatchFeasibility(frozenBatch, {
      clientId: ctx.clientId,
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    });
    if (!frozenFeasibility.ok) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      const guard = await recordNoProgressAndShouldStop(
        ctx,
        noProgressRetries,
        `Frozen push batch violated protocol feasibility (${frozenFeasibility.reason})`,
      );
      noProgressRetries = guard.nextRetries;
      if (guard.stop) break;
      continue;
    }

    const cycleOnlineSignal = ctx.state.onlineController.signal;
    let pushRes: SyncPushResponse;
    let preparedPayloadBytes = 0;
    try {
      const envelopes = await prepareWireEnvelopes(ctx, frozenBatch);
      const pushReq = {
        clientId: ctx.clientId,
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mutations: envelopes,
      };
      preparedPayloadBytes = measureSyncPushRequestUtf8Bytes(pushReq);
      const finalWireBudget = evaluateSyncPushRequestBudget({
        mutationCount: pushReq.mutations.length,
        wireBytes: preparedPayloadBytes,
      });
      if (!finalWireBudget.ok) {
        await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
        const guard = await recordNoProgressAndShouldStop(
          ctx,
          noProgressRetries,
          `Prepared push request violated wire budget (${finalWireBudget.reason})`,
        );
        noProgressRetries = guard.nextRetries;
        if (guard.stop) break;
        continue;
      }
      pushRes = await ctx.callWithTimeout((signal) =>
        ctx.transport.push(pushReq, { signal }),
      );
    } catch (err) {
      const disposition = await handlePushTransportError(
        ctx,
        err,
        frozenBatch,
        cycleOnlineSignal,
        preparedPayloadBytes,
      );
      if (disposition === "continue_loop") {
        noProgressRetries = 0;
        continue;
      }
      throw err;
    }
    noProgressRetries = 0;

    const rawProtocolVersion: unknown = pushRes?.protocolVersion;
    if (
      typeof rawProtocolVersion !== "number" ||
      !Number.isInteger(rawProtocolVersion) ||
      rawProtocolVersion < SYNC_MIN_PROTOCOL_VERSION ||
      rawProtocolVersion > SYNC_MAX_PROTOCOL_VERSION
    ) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "push",
        Object.assign(
          new Error(
            `Server returned unsupported sync protocolVersion ${String(rawProtocolVersion)} during push`,
          ),
          {
            code: PROTOCOL_VERSION_MISMATCH,
            details: { protocolVersion: rawProtocolVersion },
          },
        ),
      );
      return;
    }

    const rawResults: unknown = pushRes.results;
    if (!Array.isArray(rawResults)) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "push",
        "Push response missing results array",
      );
      return;
    }

    const pushResults = pushRes.results;

    const protocolMismatchResult = pushResults.find(
      (r) => r.status === SYNC_MUTATION_STATUSES.byKey.Rejected && r.errorCode === SYNC_PUSH_ERROR_CODES.byKey.ProtocolVersionMismatch,
    );
    if (protocolMismatchResult) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "push",
        protocolMismatchResult.errorMessage ?? "Sync protocol version mismatch reported by server",
      );
      return;
    }

    const metaBeforeSettle = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
    const schemaIssue = validateWorkspaceSchemaVersion(
      pushRes.workspaceSchemaVersion,
      metaBeforeSettle.workspaceSchemaVersion,
    );
    if (schemaIssue !== null) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "push",
        schemaIssue,
        "workspace_schema_regression",
        {
          expectedWorkspaceSchemaVersion: metaBeforeSettle.workspaceSchemaVersion ?? null,
          actualWorkspaceSchemaVersion: pushRes.workspaceSchemaVersion,
        },
      );
      return;
    }

    const unknownEntity = pushResults.find(
      (r) => r.entityType !== undefined && !isKnownSyncEntityType(r.entityType),
    );
    if (
      pushRes.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH ||
      unknownEntity !== undefined
    ) {
      await resetAndRebootstrapFromPush(
        ctx,
        frozenBatch,
        unknownEntity
          ? `Push response contained unknown entity type "${unknownEntity.entityType}"; resetting replica`
          : `Push response manifest mismatch (${pushRes.entityTypeManifestHash}); resetting replica`,
      );
      return;
    }

    const settleStatus = await settlePushBatchResults(ctx, frozenBatch, pushRes);
    if (settleStatus === "rebootstrapped") {
      return;
    }

    const rotatedEpochs = await ctx.serializeOutboxOp(async () => {
      const meta = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
      const epochRotatedDuringPush =
        meta.syncEpoch !== null && pushRes.syncEpoch !== meta.syncEpoch;
      await ctx.replicaStore.putMeta({
        ...meta,
        syncEpoch: epochRotatedDuringPush ? meta.syncEpoch : pushRes.syncEpoch,
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        ...(pushRes.workspaceSchemaVersion !== undefined
          ? { workspaceSchemaVersion: pushRes.workspaceSchemaVersion }
          : {}),
        lastPushAt: ctx.now(),
      });
      return epochRotatedDuringPush ? { from: meta.syncEpoch, to: pushRes.syncEpoch } : null;
    });
    if (rotatedEpochs) {
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `Server syncEpoch changed during push (${rotatedEpochs.from} -> ${rotatedEpochs.to}); preserving local epoch so pull phase triggers rebootstrap`,
      );
    }
    await ctx.refreshState();
  }

  if (ctx.state.currentPushBatchSize < SYNC_MAX_PUSH_BATCH_SIZE) {
    ctx.state.currentPushBatchSize = Math.min(
      SYNC_MAX_PUSH_BATCH_SIZE,
      ctx.state.currentPushBatchSize * 2,
    );
  }
}
