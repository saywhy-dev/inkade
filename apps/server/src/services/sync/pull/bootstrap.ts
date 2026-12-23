import {
  ENTITY_TYPE_MANIFEST_HASH,
  getEntitySyncMetadata,
  InkadeError,
  type SyncBootstrapPullMode,
  type SyncPullRequest,
  type SyncPullResponse,
  type WorkspaceId,
} from "@inkade/core";
import type { SyncBootstrapCandidate, SyncWorkspaceStateRecord } from "@inkade/db";
import type { Principal } from "../../../types.ts";
import type {
  BootstrapCaches,
  EntityKeysetAnchor,
  PullPlanItem,
  PullRequestContext,
  SyncPullServiceDeps,
} from "./types.ts";
import {
  PLAN_TTL_MS,
  buildBootstrapCacheKey,
  compareEntityKey,
  findKeysetResumeIndex,
} from "./types.ts";
import { decodeCursor, encodeCursor, isEmptySyncScope, setBoundedCacheEntry } from "./scope.ts";
import { buildRebootstrapResponse, packPlanItems } from "./helpers.ts";

interface BootstrapSnapshot {
  readonly state: SyncWorkspaceStateRecord;
  readonly snapshotSeq: number;
  readonly candidates: readonly SyncBootstrapCandidate[];
  readonly resumeAnchor: EntityKeysetAnchor | null;
  readonly epochMismatch: boolean;
}

async function resolveBootstrapSnapshot(
  deps: SyncPullServiceDeps,
  caches: BootstrapCaches,
  wsId: WorkspaceId,
  req: SyncPullRequest,
  mode: SyncBootstrapPullMode,
  ctx: PullRequestContext,
): Promise<BootstrapSnapshot> {
  const nowMs = Date.now();
  if (!req.cursor) {
    const snapshot = await deps.kernel.syncAudit.getBootstrapSnapshot(wsId, ctx.scopeFilter, {
      mode,
      bucketFilter: req.bucketFilter,
    });
    return {
      state: snapshot.state,
      snapshotSeq: snapshot.state.currentSeq,
      candidates: snapshot.candidates,
      resumeAnchor: null,
      epochMismatch: false,
    };
  }

  const cursor = decodeCursor(req.cursor);
  if (cursor.kind !== "bootstrap" || cursor.mode !== mode) {
    throw new InkadeError("VALIDATION_ERROR", "Cursor does not match bootstrap mode");
  }
  const state = await deps.kernel.syncAudit.ensureWorkspaceState(wsId);
  const cacheKey = buildBootstrapCacheKey(
    wsId,
    ctx.scopeFilter.principalKey,
    ctx.scopeHash,
    mode,
    cursor.snapshotSeq,
    cursor.syncEpoch,
  );
  if (state.syncEpoch !== cursor.syncEpoch) {
    caches.bootstrapCache.delete(cacheKey);
    return {
      state,
      snapshotSeq: cursor.snapshotSeq,
      candidates: [],
      resumeAnchor: null,
      epochMismatch: true,
    };
  }

  const resumeAnchor: EntityKeysetAnchor | null =
    cursor.afterEntityType !== undefined && cursor.afterEntityId !== undefined
      ? {
          ...(cursor.afterTier !== undefined ? { tier: cursor.afterTier } : {}),
          entityType: cursor.afterEntityType,
          entityId: cursor.afterEntityId,
        }
      : null;
  const cached = caches.bootstrapCache.get(cacheKey);
  if (
    cached &&
    cached.principalKey === ctx.scopeFilter.principalKey &&
    cached.scopeHash === ctx.scopeHash &&
    nowMs - cached.createdAt <= PLAN_TTL_MS
  ) {
    return { state, snapshotSeq: cursor.snapshotSeq, candidates: cached.candidates, resumeAnchor, epochMismatch: false };
  }

  // Plan cache miss (server restart, multi-replica LB, 15 min TTL, 32-entry eviction): rebuild
  // the snapshot and resume from the stable keyset anchor, never a raw offset that could skip
  // entities re-sequenced by concurrent writes.
  const snapshot = await deps.kernel.syncAudit.getBootstrapSnapshot(wsId, ctx.scopeFilter, {
    mode,
    bucketFilter: req.bucketFilter,
  });
  return {
    state,
    snapshotSeq: cursor.snapshotSeq,
    candidates: snapshot.candidates,
    resumeAnchor,
    epochMismatch: false,
  };
}

export async function pullBootstrapCore(
  deps: SyncPullServiceDeps,
  caches: BootstrapCaches,
  principal: Principal,
  req: SyncPullRequest,
  mode: SyncBootstrapPullMode,
  ctx: PullRequestContext,
): Promise<SyncPullResponse> {
  const wsId = principal.workspaceId;
  if (isEmptySyncScope(ctx.scopeFilter)) {
    const state = await deps.kernel.syncAudit.ensureWorkspaceState(wsId);
    return {
      protocolVersion: ctx.protocolVersion,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      workspaceSchemaVersion: state.schemaVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      bootstrapStartSeq: state.currentSeq,
      scopeHash: ctx.scopeHash,
      rebootstrapRequired: false,
      rebootstrapReason: null,
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: 0,
    };
  }

  const snapshot = await resolveBootstrapSnapshot(deps, caches, wsId, req, mode, ctx);
  if (snapshot.epochMismatch) {
    return buildRebootstrapResponse(ctx, snapshot.state, "epoch_mismatch");
  }
  const { state, snapshotSeq, resumeAnchor, candidates } = snapshot;
  const nowMs = Date.now();
  const orderedCandidates = [...candidates].sort(compareEntityKey);
  // A pre-keyset cursor restarts at the beginning: re-delivered puts are idempotent, whereas
  // a raw offset could silently skip entities re-sequenced between snapshots.
  const startOffset =
    resumeAnchor !== null ? findKeysetResumeIndex(orderedCandidates, resumeAnchor) : 0;
  const planItems: PullPlanItem[] = orderedCandidates.map((c) => ({
    op: "put",
    entityType: c.entityType,
    entityId: c.entityId,
    syncSeq: c.syncSeq,
  }));
  const packed = await packPlanItems(deps, wsId, ctx.scopeFilter, planItems, startOffset, ctx.maxBytes);
  const cacheKey = buildBootstrapCacheKey(
    wsId,
    ctx.scopeFilter.principalKey,
    ctx.scopeHash,
    mode,
    snapshotSeq,
    state.syncEpoch,
  );

  if (packed.hasMore) {
    setBoundedCacheEntry(
      caches.bootstrapCache,
      cacheKey,
      {
        createdAt: nowMs,
        principalKey: ctx.scopeFilter.principalKey,
        scopeHash: ctx.scopeHash,
        candidates: orderedCandidates,
      },
      nowMs,
    );
    const lastConsumed = planItems[packed.nextOffset - 1];
    return {
      protocolVersion: ctx.protocolVersion,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      workspaceSchemaVersion: state.schemaVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      bootstrapStartSeq: snapshotSeq,
      scopeHash: ctx.scopeHash,
      rebootstrapRequired: false,
      rebootstrapReason: null,
      entries: packed.entries,
      hasMore: true,
      nextCursor: encodeCursor({
        kind: "bootstrap",
        mode,
        snapshotSeq,
        syncEpoch: state.syncEpoch,
        offset: packed.nextOffset,
        ...(lastConsumed !== undefined
          ? {
              afterTier: getEntitySyncMetadata(lastConsumed.entityType)?.dependencyTier ?? 6,
              afterEntityType: lastConsumed.entityType,
              afterEntityId: lastConsumed.entityId,
            }
          : {}),
      }),
      appliedSeq: 0,
    };
  }

  caches.bootstrapCache.delete(cacheKey);
  return {
    protocolVersion: ctx.protocolVersion,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: state.schemaVersion,
    serverInstanceId: ctx.serverInstanceId,
    syncEpoch: state.syncEpoch,
    serverCurrentSeq: state.currentSeq,
    bootstrapStartSeq: snapshotSeq,
    scopeHash: ctx.scopeHash,
    rebootstrapRequired: false,
    rebootstrapReason: null,
    entries: packed.entries,
    hasMore: false,
    nextCursor: null,
    appliedSeq: snapshotSeq,
  };
}
