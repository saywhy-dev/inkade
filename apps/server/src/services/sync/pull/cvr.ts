import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  InkadeError,
  SYNC_CHANGELOG_OPS,
  SYNC_PULL_MODES,
  type OpenEntityType,
  type SyncPullCvrRoots,
  type SyncPullRequest,
  type SyncPullResponse,
  type WorkspaceId,
} from "@inkade/core";
import type { SyncWorkspaceStateRecord } from "@inkade/db";
import type { Principal } from "../../../types.ts";
import type {
  BootstrapCaches,
  PullPlanItem,
  PullRequestContext,
  SyncPullCursor,
  SyncPullServiceDeps,
} from "./types.ts";
import { PLAN_TTL_MS, buildCvrCacheKey, compareEntityKey } from "./types.ts";
import {
  cvrPutTierRank,
  decodeCursor,
  encodeCursor,
  isEmptySyncScope,
  setBoundedCacheEntry,
  shouldForceCvrRebootstrapForScope,
} from "./scope.ts";
import { buildRebootstrapResponse, packPlanItems } from "./helpers.ts";

function buildRootIdMap(
  slices: readonly { readonly entityType: OpenEntityType; readonly entityIds: readonly string[] }[],
): Map<OpenEntityType, Set<string>> {
  const byType = new Map<OpenEntityType, Set<string>>();
  for (const rootType of CVR_ROOT_ENTITY_TYPES) {
    byType.set(rootType, new Set<string>());
  }
  for (const slice of slices) {
    const existing = byType.get(slice.entityType) ?? new Set<string>();
    for (const id of slice.entityIds) existing.add(id);
    byType.set(slice.entityType, existing);
  }
  return byType;
}

interface CvrKeysetAnchor {
  readonly phase: PullPlanItem["op"];
  readonly tier: number;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}

function cvrPhaseRank(phase: PullPlanItem["op"]): number {
  return phase === SYNC_CHANGELOG_OPS.byKey.Del ? 0 : 1;
}

function compareCvrPlanKey(
  a: { readonly phase: PullPlanItem["op"]; readonly tier?: number | undefined; readonly entityType: string; readonly entityId: string },
  b: { readonly phase: PullPlanItem["op"]; readonly tier?: number | undefined; readonly entityType: string; readonly entityId: string },
): number {
  const phaseDiff = cvrPhaseRank(a.phase) - cvrPhaseRank(b.phase);
  if (phaseDiff !== 0) return phaseDiff;
  return compareEntityKey(a, b);
}

function extractCvrKeysetAnchor(
  cursor: Extract<SyncPullCursor, { readonly kind: "cvr" }>,
): CvrKeysetAnchor | null {
  if (
    cursor.afterPhase !== undefined &&
    cursor.afterTier !== undefined &&
    cursor.afterEntityType !== undefined &&
    cursor.afterEntityId !== undefined
  ) {
    return {
      phase: cursor.afterPhase,
      tier: cursor.afterTier,
      entityType: cursor.afterEntityType,
      entityId: cursor.afterEntityId,
    };
  }
  return null;
}

function findCvrKeysetResumeIndex(
  sorted: readonly PullPlanItem[],
  anchor: CvrKeysetAnchor,
): number {
  let lo = 0;
  let hi = sorted.length;
  for (; lo < hi; ) {
    const mid = (lo + hi) >>> 1;
    const cand = sorted[mid];
    if (!cand) break;
    const cmp = compareCvrPlanKey(
      { phase: cand.op, entityType: cand.entityType, entityId: cand.entityId },
      anchor,
    );
    if (cmp <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

async function buildCvrPlanItemsCore(
  deps: SyncPullServiceDeps,
  wsId: WorkspaceId,
  scopeFilter: PullRequestContext["scopeFilter"],
  snapshotSeq: number,
  cvrRoots: SyncPullCvrRoots,
): Promise<PullPlanItem[]> {
  const serverRoots = isEmptySyncScope(scopeFilter)
    ? { spaceIds: [], roots: [] }
    : await deps.kernel.syncAudit.listVisibleRootIds(wsId, scopeFilter);
  const serverByType = buildRootIdMap(serverRoots.roots);
  const clientByType = buildRootIdMap(cvrRoots.roots);
  const allRootTypes = new Set<OpenEntityType>([...serverByType.keys(), ...clientByType.keys()]);

  const delItems: PullPlanItem[] = [];
  const addedByType = new Map<OpenEntityType, Set<string>>();
  let hasAnyAdded = false;

  for (const rootType of allRootTypes) {
    const serverSet = serverByType.get(rootType) ?? new Set<string>();
    const clientSet = clientByType.get(rootType) ?? new Set<string>();
    for (const entityId of clientSet) {
      if (serverSet.has(entityId)) continue;
      delItems.push({
        op: "del",
        entityType: rootType,
        entityId,
        syncSeq: snapshotSeq,
        scopeRootType: rootType,
        scopeRootId: entityId,
        spaceId: rootType === CORE_ENTITY_TYPES.byKey.Space ? asSpaceId(entityId) : null,
      });
    }
    const addedSet = new Set<string>([...serverSet].filter((id) => !clientSet.has(id)));
    addedByType.set(rootType, addedSet);
    if (addedSet.size > 0) hasAnyAdded = true;
  }

  delItems.sort(compareEntityKey);
  const putItems: PullPlanItem[] = [];
  const addedSpaceSet = addedByType.get("space") ?? new Set<string>();
  if (hasAnyAdded) {
    const snapshot = await deps.kernel.syncAudit.getBootstrapSnapshot(wsId, scopeFilter, {
      mode: SYNC_PULL_MODES.byKey.BootstrapFull,
    });
    const addedCandidates = snapshot.candidates
      .filter((cand) => {
        if (addedByType.get(cand.entityType)?.has(cand.entityId)) return true;
        if (addedByType.get(cand.scopeRootType)?.has(cand.scopeRootId)) return true;
        if (cand.spaceId !== null && addedSpaceSet.has(cand.spaceId)) {
          return (
            cand.entityType === CORE_ENTITY_TYPES.byKey.WorkflowState ||
            cand.entityType === CORE_ENTITY_TYPES.byKey.EntityPropertySchema ||
            cand.entityType === CORE_ENTITY_TYPES.byKey.SavedView ||
            cand.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone
          );
        }
        return false;
      })
      .sort(compareEntityKey);
    for (const cand of addedCandidates) {
      putItems.push({ op: "put", entityType: cand.entityType, entityId: cand.entityId, syncSeq: cand.syncSeq });
    }
  }
  return [...delItems, ...putItems];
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
  wsId: WorkspaceId,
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
        req.cvrRoots ?? { roots: [] },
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
  const resumeAnchor = extractCvrKeysetAnchor(cursor);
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
      startOffset:
        resumeAnchor !== null
          ? findCvrKeysetResumeIndex(cached.items, resumeAnchor)
          : cursor.offset,
      planItems: cached.items,
      rebootstrap: false,
    };
  }
  if (!req.cvrRoots) {
    throw new InkadeError("VALIDATION_ERROR", "CVR pagination plan expired; retry without cursor");
  }
  const rebuiltItems = await buildCvrPlanItemsCore(
    deps,
    wsId,
    ctx.scopeFilter,
    cursor.snapshotSeq,
    req.cvrRoots,
  );
  // Mirror bootstrap.ts: a pre-keyset (offset-only) or partial-anchor cursor on cache miss
  // must restart from 0 because rebuiltItems uses the deterministic compareEntityKey order;
  // slicing with a bare offset could silently skip entities, whereas re-delivering del/put is idempotent.
  const startOffset =
    resumeAnchor !== null ? findCvrKeysetResumeIndex(rebuiltItems, resumeAnchor) : 0;
  return {
    planId: cursor.planId,
    planCacheKey,
    snapshotSeq: cursor.snapshotSeq,
    startOffset,
    planItems: rebuiltItems,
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
  const state = await deps.kernel.syncAudit.ensureWorkspaceState(wsId);
  if (req.lastSyncEpoch && req.lastSyncEpoch !== state.syncEpoch) {
    return buildRebootstrapResponse(ctx, state, "epoch_mismatch");
  }
  if (
    shouldForceCvrRebootstrapForScope(principal.scope) ||
    req.lastScopeHash?.startsWith("nr:")
  ) {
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
    const lastConsumed = setup.planItems[packed.nextOffset - 1];
    return {
      protocolVersion: ctx.protocolVersion,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      workspaceSchemaVersion: state.schemaVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: state.currentSeq,
      bootstrapStartSeq: null,
      scopeHash: ctx.scopeHash,
      rebootstrapRequired: false,
      rebootstrapReason: null,
      entries: packed.entries,
      hasMore: true,
      nextCursor: encodeCursor({
        kind: "cvr",
        planId: setup.planId,
        syncEpoch: state.syncEpoch,
        snapshotSeq: setup.snapshotSeq,
        offset: packed.nextOffset,
        ...(lastConsumed !== undefined
          ? {
              afterPhase: lastConsumed.op,
              afterTier: cvrPutTierRank(lastConsumed.entityType),
              afterEntityType: lastConsumed.entityType,
              afterEntityId: lastConsumed.entityId,
            }
          : {}),
      }),
      appliedSeq: req.lastSyncSeq,
    };
  }

  caches.cvrPlanCache.delete(setup.planCacheKey);
  return {
    protocolVersion: ctx.protocolVersion,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: state.schemaVersion,
    serverInstanceId: ctx.serverInstanceId,
    syncEpoch: state.syncEpoch,
    serverCurrentSeq: state.currentSeq,
    bootstrapStartSeq: null,
    scopeHash: ctx.scopeHash,
    rebootstrapRequired: false,
    rebootstrapReason: null,
    entries: packed.entries,
    hasMore: false,
    nextCursor: null,
    // Preserve lastSyncSeq so subsequent Mode B pulls catch concurrent root updates.
    appliedSeq: req.lastSyncSeq,
  };
}
