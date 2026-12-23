import type { SyncPullResponse } from "@inkade/core";
import {
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  PROTOCOL_VERSION_MISMATCH,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_PULL_MODES,
} from "@inkade/core/pure";
import type { ReplicaSyncMeta } from "../types/index.ts";
import {
  blockEngineForProtocolVersionMismatch,
  createInitialMeta,
  MAX_BOOTSTRAP_RESTARTS,
  UnknownSyncEntityTypeError,
  validateWorkspaceSchemaVersion,
} from "./engine-helpers.ts";
import { applyHydratedPullBatch, hydratePullEntries } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

/**
 * Keeps the watermark locked by the first bootstrap page for the whole two-stage bootstrap.
 * A later full-stage page may report a newer `bootstrapStartSeq`; adopting it would silently
 * skip every tombstone committed in the hot-to-full gap. The clamp also guarantees that the
 * durable watermark can never exceed the server's reported sequence counter.
 */
function lockBootstrapStartSeq(
  lockedSeq: number | null,
  res: SyncPullResponse,
): number {
  const serverSeq = Math.max(0, Math.floor(res.serverCurrentSeq));
  const candidate = lockedSeq ?? res.bootstrapStartSeq ?? serverSeq;
  return Math.max(0, Math.min(Math.floor(candidate), serverSeq));
}

async function resetReplicaForBootstrapRetry(
  ctx: EngineRuntimeContext,
  stageLabel: string,
  reason: string | null | undefined,
): Promise<void> {
  await ctx.recordDiagnostic(
    "warn",
    "bootstrap",
    `${stageLabel} bootstrap interrupted (${reason ?? "reset"}); resetting replica`,
  );
  await ctx.replicaStore.selfHealReset();
  await ctx.searchIndex?.clear();
}

function createBootstrapProtocolMismatchError(
  stageLabel: "hot" | "full",
  protocolVersion: number,
): Error {
  return Object.assign(
    new Error(
      `Server returned unsupported sync protocolVersion ${protocolVersion} during ${stageLabel} bootstrap`,
    ),
    {
      code: PROTOCOL_VERSION_MISMATCH,
      details: { protocolVersion },
    },
  );
}

async function runHotBootstrapStage(
  ctx: EngineRuntimeContext,
  existingMeta: ReplicaSyncMeta,
): Promise<"completed" | "rebootstrap" | "blocked"> {
  let hotCursor: string | null =
    existingMeta.bootstrapPhase === "hot" ? existingMeta.bootstrapCursor : null;
  let lockedHotSeq = existingMeta.bootstrapStartSeq;
  let expectedEpoch: string | null =
    existingMeta.bootstrapPhase === "hot" ? existingMeta.syncEpoch : null;
  let expectedScopeHash: string | null =
    existingMeta.bootstrapPhase === "hot" ? existingMeta.scopeHash : null;
  let expectedWorkspaceSchemaVersion: number | null =
    existingMeta.workspaceSchemaVersion ?? null;

  while (true) {
    const res: SyncPullResponse = await ctx.callWithTimeout((signal) =>
      ctx.transport.pull(
        {
          clientId: ctx.clientId,
          minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          mode: SYNC_PULL_MODES.byKey.BootstrapHot,
          lastSyncSeq: 0,
          ...(hotCursor !== null ? { cursor: hotCursor } : {}),
        },
        { signal },
      ),
    );

    if (
      res.protocolVersion < SYNC_MIN_PROTOCOL_VERSION ||
      res.protocolVersion > SYNC_MAX_PROTOCOL_VERSION
    ) {
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "bootstrap",
        createBootstrapProtocolMismatchError("hot", res.protocolVersion),
      );
      return "blocked";
    }
    const schemaIssue = validateWorkspaceSchemaVersion(
      res.workspaceSchemaVersion,
      expectedWorkspaceSchemaVersion,
    );
    if (schemaIssue !== null) {
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "bootstrap",
        schemaIssue,
        "workspace_schema_regression",
        {
          expectedWorkspaceSchemaVersion,
          actualWorkspaceSchemaVersion: res.workspaceSchemaVersion,
        },
      );
      return "blocked";
    }
    if (res.rebootstrapRequired) {
      await resetReplicaForBootstrapRetry(ctx, "Hot", res.rebootstrapReason);
      return "rebootstrap";
    }
    expectedWorkspaceSchemaVersion = res.workspaceSchemaVersion;
    if (res.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
      await resetReplicaForBootstrapRetry(ctx, "Hot", "manifest_mismatch");
      return "rebootstrap";
    }

    if (expectedEpoch !== null && res.syncEpoch !== expectedEpoch) {
      await resetReplicaForBootstrapRetry(ctx, "Hot", "epoch_changed_mid_bootstrap");
      return "rebootstrap";
    }
    if (expectedScopeHash !== null && res.scopeHash !== expectedScopeHash) {
      await resetReplicaForBootstrapRetry(ctx, "Hot", "scope_changed_mid_bootstrap");
      return "rebootstrap";
    }
    expectedEpoch = res.syncEpoch;
    expectedScopeHash = res.scopeHash;

    lockedHotSeq = lockBootstrapStartSeq(lockedHotSeq, res);
    let hydrated;
    try {
      hydrated = await hydratePullEntries(ctx, res.entries);
    } catch (err) {
      if (err instanceof UnknownSyncEntityTypeError) {
        await resetReplicaForBootstrapRetry(ctx, "Hot", `unknown_entity:${err.entityType}`);
        return "rebootstrap";
      }
      throw err;
    }
    await applyHydratedPullBatch(ctx, hydrated, {
      syncEpoch: res.syncEpoch,
      scopeHash: res.scopeHash,
      serverInstanceId: res.serverInstanceId,
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: res.workspaceSchemaVersion,
      bootstrapComplete: false,
      bootstrapPhase: res.hasMore ? "hot" : "full",
      bootstrapStartSeq: lockedHotSeq,
      bootstrapCursor: res.hasMore ? res.nextCursor : null,
    });
    await ctx.refreshState();

    if (!res.hasMore || res.nextCursor === null) {
      return "completed";
    }
    hotCursor = res.nextCursor;
  }
}

async function runFullBootstrapStage(
  ctx: EngineRuntimeContext,
): Promise<
  | { readonly status: "completed"; readonly lockedStartSeq: number | null }
  | { readonly status: "rebootstrap" }
  | { readonly status: "blocked" }
> {
  const metaBeforeFull = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
  let fullCursor: string | null =
    metaBeforeFull.bootstrapPhase === "full" ? metaBeforeFull.bootstrapCursor : null;
  // The hot stage already locked the watermark at its snapshot seq. The full stage must keep
  // that earlier value (including when it starts a fresh page sequence) so the immediately
  // following delta pull replays every tombstone from the hot-to-full gap.
  let lockedStartSeq: number | null = metaBeforeFull.bootstrapStartSeq;
  let expectedEpoch: string | null = metaBeforeFull.syncEpoch;
  let expectedScopeHash: string | null = metaBeforeFull.scopeHash;
  let expectedWorkspaceSchemaVersion: number | null =
    metaBeforeFull.workspaceSchemaVersion ?? null;

  while (true) {
    const res: SyncPullResponse = await ctx.callWithTimeout((signal) =>
      ctx.transport.pull(
        {
          clientId: ctx.clientId,
          minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          mode: SYNC_PULL_MODES.byKey.BootstrapFull,
          lastSyncSeq: 0,
          ...(fullCursor !== null ? { cursor: fullCursor } : {}),
        },
        { signal },
      ),
    );

    if (
      res.protocolVersion < SYNC_MIN_PROTOCOL_VERSION ||
      res.protocolVersion > SYNC_MAX_PROTOCOL_VERSION
    ) {
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "bootstrap",
        createBootstrapProtocolMismatchError("full", res.protocolVersion),
      );
      return { status: "blocked" };
    }
    const schemaIssue = validateWorkspaceSchemaVersion(
      res.workspaceSchemaVersion,
      expectedWorkspaceSchemaVersion,
    );
    if (schemaIssue !== null) {
      await blockEngineForProtocolVersionMismatch(
        ctx,
        "bootstrap",
        schemaIssue,
        "workspace_schema_regression",
        {
          expectedWorkspaceSchemaVersion,
          actualWorkspaceSchemaVersion: res.workspaceSchemaVersion,
        },
      );
      return { status: "blocked" };
    }
    if (res.rebootstrapRequired) {
      await resetReplicaForBootstrapRetry(ctx, "Full", res.rebootstrapReason);
      return { status: "rebootstrap" };
    }
    expectedWorkspaceSchemaVersion = res.workspaceSchemaVersion;
    if (res.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
      await resetReplicaForBootstrapRetry(ctx, "Full", "manifest_mismatch");
      return { status: "rebootstrap" };
    }

    if (expectedEpoch !== null && res.syncEpoch !== expectedEpoch) {
      await resetReplicaForBootstrapRetry(ctx, "Full", "epoch_changed_between_stages");
      return { status: "rebootstrap" };
    }
    if (expectedScopeHash !== null && res.scopeHash !== expectedScopeHash) {
      await resetReplicaForBootstrapRetry(ctx, "Full", "scope_changed_between_stages");
      return { status: "rebootstrap" };
    }
    expectedEpoch = res.syncEpoch;
    expectedScopeHash = res.scopeHash;

    lockedStartSeq = lockBootstrapStartSeq(lockedStartSeq, res);

    let hydrated;
    try {
      hydrated = await hydratePullEntries(ctx, res.entries);
    } catch (err) {
      if (err instanceof UnknownSyncEntityTypeError) {
        await resetReplicaForBootstrapRetry(ctx, "Full", `unknown_entity:${err.entityType}`);
        return { status: "rebootstrap" };
      }
      throw err;
    }
    const isFinalPage = !res.hasMore || res.nextCursor === null;
    await applyHydratedPullBatch(ctx, hydrated, {
      syncEpoch: res.syncEpoch,
      scopeHash: res.scopeHash,
      serverInstanceId: res.serverInstanceId,
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: res.workspaceSchemaVersion,
      bootstrapStartSeq: lockedStartSeq,
      bootstrapCursor: isFinalPage ? null : res.nextCursor,
      bootstrapPhase: isFinalPage ? "ready" : "full",
      bootstrapComplete: isFinalPage,
      ...(isFinalPage
        ? { lastSeq: lockedStartSeq, lastPullAt: ctx.now(), lastChecksumAt: ctx.now() }
        : {}),
    });
    await ctx.refreshState();

    if (isFinalPage) {
      return { status: "completed", lockedStartSeq };
    }
    if (res.nextCursor === null) {
      throw new Error("Bootstrap page reported hasMore without a nextCursor");
    }
    fullCursor = res.nextCursor;
  }
}

export async function runTwoStageBootstrap(
  ctx: EngineRuntimeContext,
  attempt: number,
): Promise<boolean> {
  if (attempt > MAX_BOOTSTRAP_RESTARTS) {
    throw new Error("Exceeded maximum bootstrap restart attempts");
  }
  const existingMeta = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();

  if (existingMeta.bootstrapPhase !== "full") {
    const hotOutcome = await runHotBootstrapStage(ctx, existingMeta);
    if (hotOutcome === "blocked") {
      return false;
    }
    if (hotOutcome === "rebootstrap") {
      return runTwoStageBootstrap(ctx, attempt + 1);
    }
  }

  const fullOutcome = await runFullBootstrapStage(ctx);
  if (fullOutcome.status === "blocked") {
    return false;
  }
  if (fullOutcome.status === "rebootstrap") {
    return runTwoStageBootstrap(ctx, attempt + 1);
  }

  await ctx.recordDiagnostic(
    "info",
    "bootstrap",
    `Two-stage bootstrap completed at bootstrapStartSeq=${fullOutcome.lockedStartSeq ?? 0}`,
  );
  return true;
}
