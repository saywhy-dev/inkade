import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  type SyncPullCvrRoots,
  type SyncPullRequest,
  type SyncPullResponse,
} from "@inkade/core";
import type { SyncWorkspaceStateRecord } from "@inkade/db";
import type { Principal } from "../../../types.ts";
import type {
  BootstrapCaches,
  PullPlanItem,
  PullRequestContext,
  SyncPullServiceDeps,
} from "./types.ts";
import { PLAN_TTL_MS, buildCvrCacheKey, isZeroSpaceScope } from "./types.ts";
import {
  decodeCursor,
  encodeCursor,
  setBoundedCacheEntry,
  cvrPutTierRank,
} from "./scope.ts";
import { buildRebootstrapResponse, packPlanItems } from "./helpers.ts";

export async function buildCvrPlanItemsCore(
  deps: SyncPullServiceDeps,
  wsId: string,
  scopeFilter: PullRequestContext["scopeFilter"],
  snapshotSeq: number,
  cvrRoots: SyncPullCvrRoots,
): Promise<PullPlanItem[]> {
  const serverRoots = isZeroSpaceScope(scopeFilter)
    ? { spaceIds: [], documentIds: [] }
    : await deps.syncRepo.listVisibleRootIds(wsId, scopeFilter);
  const serverSpaceSet = new Set(serverRoots.spaceIds);
  const serverDocSet = new Set(serverRoots.documentIds);
  const clientSpaceSet = new Set(cvrRoots.spaceIds);
  const clientDocSet = new Set(cvrRoots.documentIds);

  const revokedSpaceIds = [...clientSpaceSet].filter((id) => !serverSpaceSet.has(id)).sort();
  const revokedDocIds = [...clientDocSet].filter((id) => !serverDocSet.has(id)).sort();
  const items: PullPlanItem[] = [];
  for (const spaceId of revokedSpaceIds) {
    items.push({ op: "del", entityType: "space", entityId: spaceId, syncSeq: snapshotSeq, spaceId, documentId: null });
  }
  for (const documentId of revokedDocIds) {
    items.push({ op: "del", entityType: "document", entityId: documentId, syncSeq: snapshotSeq, spaceId: null, documentId });
  }

  const addedSpaceSet = new Set(serverRoots.spaceIds.filter((id) => !clientSpaceSet.has(id)));
  const addedDocSet = new Set(serverRoots.documentIds.filter((id) => !clientDocSet.has(id)));
  if (addedSpaceSet.size > 0 || addedDocSet.size > 0) {
    const snapshot = await deps.syncRepo.getBootstrapSnapshot(wsId, scopeFilter, {
      mode: "bootstrap_full",
    });
    const addedCandidates = snapshot.candidates
      .filter((cand) => {
        if (cand.entityType === "space" && addedSpaceSet.has(asSpaceId(cand.entityId))) return true;
        if (
          cand.entityType === "space_property_schema" &&
          cand.spaceId !== null &&
          addedSpaceSet.has(asSpaceId(cand.spaceId))
        ) return true;
        if (cand.entityType === "document" && addedDocSet.has(asDocumentId(cand.entityId))) return true;
        return cand.documentId !== null && addedDocSet.has(asDocumentId(cand.documentId));
      })
      .sort((a, b) => {
        const rankDiff = cvrPutTierRank(a.entityType) - cvrPutTierRank(b.entityType);
        if (rankDiff !== 0) return rankDiff;
        if (a.syncSeq !== b.syncSeq) return a.syncSeq - b.syncSeq;
        return a.entityId.localeCompare(b.entityId);
      });
    for (const cand of addedCandidates) {
      items.push({ op: "put", entityType: cand.entityType, entityId: cand.entityId, syncSeq: cand.syncSeq });
    }
  }
  return items;
}

interface CvrPlanSetup {
  readonly planId: string;
  readonly planCacheKey: string;
  readonly snapshotSeq: number;
  readonly startOffset: number;
  readonly planItems: readonly PullPlanItem[];
  readonly rebootstrap: boolean;
}

async function resolveCvrPlan(
  deps: SyncPullServiceDeps,
  caches: BootstrapCaches,
  wsId: string,
  req: SyncPullRequest,
  state: SyncWorkspaceStateRecord,
  ctx: PullRequestContext,
): Promise<CvrPlanSetup> {
  const nowMs = Date.now();
  if (!req.cursor) {
    const planId = createClientDeterministicId(ID_PREFIXES.event);
    const planCacheKey = buildCvrCacheKey(
      wsId,
      ctx.scopeFilter.principalKey,
      ctx.scopeHash,
      state.syncEpoch,
      planId,
    );
    return {
      planId,
      planCacheKey,
      snapshotSeq: state.currentSeq,
      startOffset: 0,
      planItems: await buildCvrPlanItemsCore(
        deps,
        wsId,
        ctx.scopeFilter,
        state.currentSeq,
        req.cvrRoots ?? { spaceIds: [], documentIds: [] },
      ),
      rebootstrap: false,
    };
  }

  const cursor = decodeCursor(req.cursor);
  if (cursor.kind !== "cvr") {
    throw new InkadeError("VALIDATION_ERROR", "Cursor does not match cvr_reconcile mode");
  }
  const planCacheKey = buildCvrCacheKey(
    wsId,
    ctx.scopeFilter.principalKey,
    ctx.scopeHash,
    state.syncEpoch,
    cursor.planId,
  );
  if (cursor.syncEpoch !== state.syncEpoch) {
    caches.cvrPlanCache.delete(planCacheKey);
    return { planId: cursor.planId, planCacheKey, snapshotSeq: cursor.snapshotSeq, startOffset: 0, planItems: [], rebootstrap: true };
  }
  const cached = caches.cvrPlanCache.get(planCacheKey);
  if (
    cached &&
    cached.workspaceId === wsId &&
    cached.principalKey === ctx.scopeFilter.principalKey &&
    cached.scopeHash === ctx.scopeHash &&
    cached.syncEpoch === state.syncEpoch &&
    nowMs - cached.createdAt <= PLAN_TTL_MS
  ) {
    return {
      planId: cursor.planId,
      planCacheKey,
      snapshotSeq: cursor.snapshotSeq,
      startOffset: cursor.offset,
      planItems: cached.items,
      rebootstrap: false,
    };
  }
  if (!req.cvrRoots) {
    throw new InkadeError("VALIDATION_ERROR", "CVR pagination plan expired; retry without cursor");
  }
  return {
    planId: cursor.planId,
    planCacheKey,
    snapshotSeq: cursor.snapshotSeq,
    startOffset: cursor.offset,
    planItems: await buildCvrPlanItemsCore(deps, wsId, ctx.scopeFilter, cursor.snapshotSeq, req.cvrRoots),
    rebootstrap: false,
  };
}

export async function pullCvrReconcileCore(
  deps: SyncPullServiceDeps,
  caches: BootstrapCaches,
  principal: Principal,
  req: SyncPullRequest,
  ctx: PullRequestContext,
): Promise<SyncPullResponse> {
  const wsId = principal.workspaceId;
  const state = await deps.syncRepo.ensureWorkspaceState(wsId);
  if (req.lastSyncEpoch && req.lastSyncEpoch !== state.syncEpoch) {
    return buildRebootstrapResponse(ctx, state, "epoch_mismatch");
  }

  const setup = await resolveCvrPlan(deps, caches, wsId, req, state, ctx);
  if (setup.rebootstrap) {
    return buildRebootstrapResponse(ctx, state, "epoch_mismatch");
  }
  const nowMs = Date.now();
  const packed = await packPlanItems(
    deps,
    wsId,
    ctx.scopeFilter,
    setup.planItems,
    setup.startOffset,
    ctx.maxBytes,
  );

  if (packed.hasMore) {
    setBoundedCacheEntry(
      caches.cvrPlanCache,
      setup.planCacheKey,
      {
        createdAt: nowMs,
        workspaceId: wsId,
        principalKey: ctx.scopeFilter.principalKey,
        scopeHash: ctx.scopeHash,
        syncEpoch: state.syncEpoch,
        items: setup.planItems,
      },
      nowMs,
    );
    return {
      protocolVersion: ctx.protocolVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      scopeHash: ctx.scopeHash,
      entries: packed.entries,
      hasMore: true,
      nextCursor: encodeCursor({
        kind: "cvr",
        planId: setup.planId,
        syncEpoch: state.syncEpoch,
        snapshotSeq: setup.snapshotSeq,
        offset: packed.nextOffset,
      }),
      appliedSeq: req.lastSyncSeq,
    };
  }

  caches.cvrPlanCache.delete(setup.planCacheKey);
  return {
    protocolVersion: ctx.protocolVersion,
    serverInstanceId: ctx.serverInstanceId,
    syncEpoch: state.syncEpoch,
    serverCurrentSeq: state.currentSeq,
    scopeHash: ctx.scopeHash,
    entries: packed.entries,
    hasMore: false,
    nextCursor: null,
    // Preserve lastSyncSeq so subsequent Mode B pulls catch concurrent root updates.
    appliedSeq: req.lastSyncSeq,
  };
}
