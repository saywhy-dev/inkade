import {
  asDocumentId,
  asSpaceId,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type SyncPullCvrRoots,
  type SyncPullResponse,
} from "@inkade/core";
import type { ReplicaSyncMeta } from "../types/index.ts";
import { runTwoStageBootstrap } from "./engine-bootstrap.ts";
import { createInitialMeta } from "./engine-helpers.ts";
import { applyHydratedPullBatch, hydratePullEntries } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

export async function runCvrReconcile(
  ctx: EngineRuntimeContext,
  currentMeta: ReplicaSyncMeta,
): Promise<SyncPullResponse | null> {
  const [spaces, docs] = await Promise.all([
    ctx.replicaStore.listEntities("space"),
    ctx.replicaStore.listEntities("document"),
  ]);
  const cvrRoots: SyncPullCvrRoots = {
    spaceIds: spaces.map((s) => asSpaceId(s.entityId)),
    documentIds: docs.map((d) => asDocumentId(d.entityId)),
  };

  let cursor: string | null = null;
  let lastPage: SyncPullResponse | null = null;

  while (true) {
    const res: SyncPullResponse = await ctx.callWithTimeout((signal) =>
      ctx.transport.pull(
        {
          clientId: ctx.clientId,
          minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          mode: "cvr_reconcile",
          lastSyncSeq: currentMeta.lastSeq,
          ...(currentMeta.syncEpoch ? { lastSyncEpoch: currentMeta.syncEpoch } : {}),
          cvrRoots,
          ...(cursor !== null ? { cursor } : {}),
        },
        { signal },
      ),
    );
    lastPage = res;

    if (res.rebootstrapRequired) {
      await ctx.recordDiagnostic(
        "warn",
        "pull",
        `CVR reconcile requested rebootstrap (${res.rebootstrapReason ?? "unknown"})`,
      );
      await ctx.replicaStore.selfHealReset();
      await ctx.searchIndex?.clear();
      await runTwoStageBootstrap(ctx, 0);
      return null;
    }

    const hydrated = await hydratePullEntries(ctx, res.entries);
    await applyHydratedPullBatch(ctx, hydrated, {
      syncEpoch: res.syncEpoch,
      scopeHash: res.scopeHash,
      serverInstanceId: res.serverInstanceId,
      lastPullAt: ctx.now(),
    });

    if (!res.hasMore || res.nextCursor === null) {
      break;
    }
    cursor = res.nextCursor;
  }

  await ctx.recordDiagnostic(
    "info",
    "pull",
    "Completed Mode C root-container CVR reconciliation after scope change",
  );
  return lastPage;
}

export async function runPullPhase(ctx: EngineRuntimeContext): Promise<void> {
  let cursor: string | null = null;
  let cvrTriggeredThisCycle = false;

  while (ctx.canHitNetwork() && !ctx.state.stopController.signal.aborted) {
    const meta = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
    const prevScopeHash = meta.scopeHash;
    const res: SyncPullResponse = await ctx.callWithTimeout((signal) =>
      ctx.transport.pull(
        {
          clientId: ctx.clientId,
          minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          mode: "delta",
          lastSyncSeq: meta.lastSeq,
          ...(meta.syncEpoch ? { lastSyncEpoch: meta.syncEpoch } : {}),
          ...(prevScopeHash ? { lastScopeHash: prevScopeHash } : {}),
          ...(cursor !== null ? { cursor } : {}),
        },
        { signal },
      ),
    );

    if (res.rebootstrapRequired) {
      await ctx.recordDiagnostic(
        "warn",
        "pull",
        `Delta pull requested rebootstrap (${res.rebootstrapReason ?? "unknown"})`,
      );
      await ctx.replicaStore.selfHealReset();
      await ctx.searchIndex?.clear();
      await runTwoStageBootstrap(ctx, 0);
      return;
    }

    if (!cvrTriggeredThisCycle && prevScopeHash !== null && res.scopeHash !== prevScopeHash) {
      cvrTriggeredThisCycle = true;
      const cvrResult = await runCvrReconcile(ctx, meta);
      if (cvrResult === null) {
        return;
      }
    }

    const hydrated = await hydratePullEntries(ctx, res.entries);
    const isFinalPage = !res.hasMore || res.nextCursor === null;
    await applyHydratedPullBatch(ctx, hydrated, {
      syncEpoch: res.syncEpoch,
      scopeHash: res.scopeHash,
      serverInstanceId: res.serverInstanceId,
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
