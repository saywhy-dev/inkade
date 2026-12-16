import {
  CVR_ROOT_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  isCustomEntityType,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type OpenEntityType,
  type SyncPullCvrRootSlice,
  type SyncPullCvrRoots,
  type SyncPullResponse,
} from "@inkade/core";
import type { ReplicaSyncMeta } from "../types/index.ts";
import { runTwoStageBootstrap } from "./engine-bootstrap.ts";
import {
  blockEngineForProtocolVersionMismatch,
  createInitialMeta,
  isProtocolVersionMismatchError,
  UnknownSyncEntityTypeError,
  validateWorkspaceSchemaVersion,
} from "./engine-helpers.ts";
import { applyHydratedPullBatch, hydratePullEntries } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

/**
 * Bounded guard against a pull cycle that can never reach a consistent page. A scope hash that
 * keeps disagreeing with the reconciled meta, or a delta page carrying a foreign `syncEpoch`,
 * means the in-flight response was produced before the CVR reconcile (or the server is
 * inconsistent). Such a page is fail-closed: it is discarded, never applied, and the cycle
 * restarts from the durable meta at most this many times before the next sync cycle takes over.
 */
const MAX_PULL_CYCLE_RESTARTS = 3;

/**
 * Mode C root-container reconciliation after a scope-hash change.
 *
 * Returns the post-CVR authoritative meta (durable watermark, rotated `syncEpoch`, new
 * `scopeHash`) or `null` when the server demanded a full rebootstrap instead.
 */
function checkPullResponseCompatibility(res: SyncPullResponse): string | null {
  if (res.rebootstrapRequired) {
    return res.rebootstrapReason ?? "rebootstrap_required";
  }
  if (res.protocolVersion < SYNC_MIN_PROTOCOL_VERSION) {
    return `protocol_version_mismatch:${res.protocolVersion}`;
  }
  if (res.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
    return "manifest_mismatch";
  }
  return null;
}

async function resetAndRebootstrapFromPull(
  ctx: EngineRuntimeContext,
  reason: string,
): Promise<null> {
  await ctx.recordDiagnostic("warn", "pull", `Resetting replica for rebootstrap (${reason})`);
  await ctx.replicaStore.selfHealReset();
  await ctx.searchIndex?.clear();
  await runTwoStageBootstrap(ctx, 0);
  return null;
}

async function pullWithProtocolMismatchGuard(
  ctx: EngineRuntimeContext,
  request: Parameters<EngineRuntimeContext["transport"]["pull"]>[0],
): Promise<SyncPullResponse | null> {
  try {
    return await ctx.callWithTimeout((signal) => ctx.transport.pull(request, { signal }));
  } catch (err) {
    if (isProtocolVersionMismatchError(err)) {
      await blockEngineForProtocolMismatchError(ctx, "pull", err);
      return null;
    }
    throw err;
  }
}

async function blockEngineForProtocolMismatchError(
  ctx: EngineRuntimeContext,
  source: "push" | "pull",
  err: unknown,
): Promise<void> {
  await blockEngineForProtocolVersionMismatch(ctx, source, err);
}

function validatePullSchemaVersion(
  ctx: EngineRuntimeContext,
  incoming: unknown,
  localVersion: number | null | undefined,
): string | null {
  return validateWorkspaceSchemaVersion(incoming, localVersion);
}

async function buildCvrRootSlices(ctx: EngineRuntimeContext): Promise<SyncPullCvrRootSlice[]> {
  const staticRoots: SyncPullCvrRootSlice[] = await Promise.all(
    CVR_ROOT_ENTITY_TYPES.map(async (entityType) => ({
      entityType,
      entityIds: (await ctx.replicaStore.listEntities(entityType)).map((entity) => entity.entityId),
    })),
  );
  const allEntities = await ctx.replicaStore.listAllEntities();
  const customIdsByType = new Map<OpenEntityType, string[]>();
  for (const entity of allEntities) {
    if (!isCustomEntityType(entity.entityType)) continue;
    const ids = customIdsByType.get(entity.entityType);
    if (ids) ids.push(entity.entityId);
    else customIdsByType.set(entity.entityType, [entity.entityId]);
  }
  const customTypes = [...customIdsByType.keys()].sort();
  for (const customType of customTypes) {
    staticRoots.push({
      entityType: customType,
      entityIds: customIdsByType.get(customType) ?? [],
    });
  }
  return staticRoots;
}

async function runCvrReconcile(
  ctx: EngineRuntimeContext,
  currentMeta: ReplicaSyncMeta,
): Promise<ReplicaSyncMeta | null> {
  const roots = await buildCvrRootSlices(ctx);
  const cvrRoots: SyncPullCvrRoots = { roots };

  let cursor: string | null = null;
  let watermark = currentMeta.lastSeq;
  let expectedEpoch: string | null = currentMeta.syncEpoch;
  let expectedScopeHash: string | null = null;

  while (true) {
    const res = await pullWithProtocolMismatchGuard(ctx, {
      clientId: ctx.clientId,
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: watermark,
      ...(currentMeta.syncEpoch ? { lastSyncEpoch: currentMeta.syncEpoch } : {}),
      cvrRoots,
      ...(cursor !== null ? { cursor } : {}),
    });
    if (res === null) return null;
    const schemaIssue = validatePullSchemaVersion(
      ctx,
      res.workspaceSchemaVersion,
      currentMeta.workspaceSchemaVersion,
    );
    if (schemaIssue !== null) {
      await blockEngineForProtocolMismatchError(ctx, "pull", schemaIssue);
      return null;
    }

    const compatReason = checkPullResponseCompatibility(res);
    if (compatReason !== null) {
      return resetAndRebootstrapFromPull(ctx, `cvr:${compatReason}`);
    }
    if (expectedEpoch !== null && res.syncEpoch !== expectedEpoch) {
      return resetAndRebootstrapFromPull(ctx, "cvr:epoch_mismatch");
    }
    if (expectedScopeHash !== null && res.scopeHash !== expectedScopeHash) {
      return resetAndRebootstrapFromPull(ctx, "cvr:scope_hash_mismatch");
    }
    expectedEpoch = res.syncEpoch;
    expectedScopeHash = res.scopeHash;

    let hydrated;
    try {
      hydrated = await hydratePullEntries(ctx, res.entries);
    } catch (err) {
      if (err instanceof UnknownSyncEntityTypeError) {
        return resetAndRebootstrapFromPull(ctx, `cvr:unknown_entity:${err.entityType}`);
      }
      throw err;
    }
    watermark = Math.max(watermark, res.appliedSeq);
    const isFinalPage = !res.hasMore || res.nextCursor === null;
    await applyHydratedPullBatch(ctx, hydrated, {
      serverInstanceId: res.serverInstanceId,
      protocolVersion: res.protocolVersion,
      workspaceSchemaVersion: res.workspaceSchemaVersion,
      lastPullAt: ctx.now(),
      ...(isFinalPage
        ? {
            syncEpoch: res.syncEpoch,
            scopeHash: res.scopeHash,
            lastSeq: watermark,
          }
        : {}),
    });

    if (isFinalPage) {
      break;
    }
    cursor = res.nextCursor;
  }

  await ctx.recordDiagnostic(
    "info",
    "pull",
    "Completed Mode C root-container CVR reconciliation after scope change",
  );
  const postCvrMeta = await ctx.replicaStore.getMeta();
  return postCvrMeta ?? { ...currentMeta, lastSeq: watermark };
}

export async function runPullPhase(ctx: EngineRuntimeContext): Promise<void> {
  let cursor: string | null = null;
  let cvrReconciledThisCycle = false;
  let restarts = 0;

  /**
   * Drops the current (stale) page and restarts the delta pull from the durable meta.
   * Returns `false` once the bounded restart budget is exhausted.
   */
  const restartFromAuthoritativeWatermark = async (reason: string): Promise<boolean> => {
    if (restarts >= MAX_PULL_CYCLE_RESTARTS) {
      await ctx.recordDiagnostic(
        "error",
        "pull",
        `Discarded an inconsistent pull page after ${restarts} bounded restarts (${reason})`,
      );
      await ctx.refreshState();
      return false;
    }
    restarts += 1;
    cursor = null;
    await ctx.recordDiagnostic(
      "warn",
      "pull",
      `Discarded a stale pull page and restarted the delta pull from the authoritative watermark (${reason})`,
    );
    await ctx.refreshState();
    return true;
  };

  while (ctx.canHitNetwork() && !ctx.state.stopController.signal.aborted) {
    const meta = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
    const prevScopeHash = meta.scopeHash;
    const prevScopeEpoch = meta.syncEpoch;
    const res = await pullWithProtocolMismatchGuard(ctx, {
      clientId: ctx.clientId,
      minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: meta.lastSeq,
      ...(meta.syncEpoch ? { lastSyncEpoch: meta.syncEpoch } : {}),
      ...(prevScopeHash ? { lastScopeHash: prevScopeHash } : {}),
      ...(cursor !== null ? { cursor } : {}),
    });
    if (res === null) return;
    const schemaIssue = validatePullSchemaVersion(
      ctx,
      res.workspaceSchemaVersion,
      meta.workspaceSchemaVersion,
    );
    if (schemaIssue !== null) {
      await blockEngineForProtocolMismatchError(ctx, "pull", schemaIssue);
      return;
    }

    const compatReason = checkPullResponseCompatibility(res);
    if (compatReason !== null) {
      await resetAndRebootstrapFromPull(ctx, `delta:${compatReason}`);
      return;
    }

    // Scope changed: this page was produced against the previous scope, so its entries and
    // cursor are pre-CVR and must never be applied or persisted.
    if (prevScopeHash !== null && res.scopeHash !== prevScopeHash) {
      if (cvrReconciledThisCycle) {
        if (!(await restartFromAuthoritativeWatermark("scope_hash_mismatch_after_cvr"))) return;
        continue;
      }
      cvrReconciledThisCycle = true;
      const postCvrMeta = await runCvrReconcile(ctx, meta);
      if (postCvrMeta === null) {
        return;
      }
      if (!(await restartFromAuthoritativeWatermark("cvr_reconcile_completed"))) return;
      continue;
    }

    // The server signals an epoch rotation exclusively through `rebootstrapRequired`, so a normal
    // page carrying a different epoch than the one we requested is a stale pre-CVR response:
    // applying it would regress `meta.syncEpoch` and replay already revoked entries.
    if (prevScopeEpoch !== null && res.syncEpoch !== prevScopeEpoch) {
      if (!(await restartFromAuthoritativeWatermark("stale_sync_epoch"))) return;
      continue;
    }

    let hydrated;
    try {
      hydrated = await hydratePullEntries(ctx, res.entries, {
        appliedSeqFloor: meta.lastSeq,
      });
    } catch (err) {
      if (err instanceof UnknownSyncEntityTypeError) {
        await resetAndRebootstrapFromPull(ctx, `delta:unknown_entity:${err.entityType}`);
        return;
      }
      throw err;
    }
    const isFinalPage = !res.hasMore || res.nextCursor === null;
    await applyHydratedPullBatch(ctx, hydrated, {
      syncEpoch: res.syncEpoch,
      scopeHash: res.scopeHash,
      serverInstanceId: res.serverInstanceId,
      protocolVersion: res.protocolVersion,
      workspaceSchemaVersion: res.workspaceSchemaVersion,
      lastPullAt: ctx.now(),
      ...(isFinalPage ? { lastSeq: Math.max(meta.lastSeq, res.appliedSeq) } : {}),
    });
    await ctx.refreshState();

    if (isFinalPage) {
      break;
    }
    if (res.nextCursor === null) {
      break;
    }
    cursor = res.nextCursor;
  }
}
