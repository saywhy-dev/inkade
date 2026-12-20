import {
  asDocumentId,
  computeSyncEntityChecksum,
  CORE_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_CHANGELOG_OPS,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type DocumentId,
  type OpenEntityType,
  type SyncPullResponse,
} from "@inkade/core";
import type { EntityDeleteRef, ReplicaSyncMeta } from "../types/index.ts";
import {
  blockEngineForProtocolVersionMismatch,
  createInitialMeta,
  extractBucketDrift,
  extractErrorCode,
  extractErrorMessage,
  extractErrorStatus,
  isProtocolVersionMismatchError,
  SyncEngineOperationError,
  UnknownSyncEntityTypeError,
} from "./engine-helpers.ts";
import {
  applyHydratedPullBatch,
  handleAuthError,
  hydratePullEntries,
} from "./engine-pull-apply.ts";
import { runTwoStageBootstrap } from "./engine-bootstrap.ts";
import { runPullPhase } from "./engine-pull-phase.ts";
import { runPushPhase } from "./engine-push-phase.ts";
import { runAttachmentUploadPhase } from "./engine-push-wire.ts";
import type { EngineRuntimeContext, VerifyReplicaResult } from "./engine-types.ts";

async function removePhantomBucketEntities(
  ctx: EngineRuntimeContext,
  entityType: OpenEntityType,
  bucketSet: ReadonlySet<number>,
  serverSeenIds: ReadonlySet<string>,
): Promise<void> {
  const localEntities = await ctx.replicaStore.listEntities(entityType);
  const phantomDeletes: EntityDeleteRef[] = [];
  const phantomDocIds: DocumentId[] = [];
  for (const entity of localEntities) {
    const { bucket } = computeSyncEntityChecksum(entity.entityId, entity.syncSeq);
    if (bucketSet.has(bucket) && !serverSeenIds.has(entity.entityId)) {
      phantomDeletes.push({ entityType, entityId: entity.entityId });
      if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
        phantomDocIds.push(asDocumentId(entity.entityId));
      }
    }
  }
  if (phantomDeletes.length > 0) {
    await ctx.replicaStore.applyEntriesMonotonic([], phantomDeletes);
    if (ctx.searchIndex && phantomDocIds.length > 0) {
      await ctx.searchIndex.removeDocuments(phantomDocIds);
    }
  }
}

async function resetAndRebootstrapFromChecksum(
  ctx: EngineRuntimeContext,
  reason: string,
): Promise<{ readonly rebootstrapped: true }> {
  await ctx.recordDiagnostic("warn", "checksum", reason);
  await ctx.replicaStore.selfHealReset();
  await ctx.searchIndex?.clear();
  await runTwoStageBootstrap(ctx, 0);
  return { rebootstrapped: true };
}

async function repairDriftedEntityTypeBuckets(
  ctx: EngineRuntimeContext,
  meta: ReplicaSyncMeta,
  checksumEpoch: string,
  entityType: OpenEntityType,
  buckets: readonly number[],
): Promise<{ readonly rebootstrapped: boolean }> {
  const bucketSet = new Set(buckets);
  const serverSeenIds = new Set<string>();
  let cursor: string | null = null;

  while (true) {
    const pullRes: SyncPullResponse = await ctx.callWithTimeout((signal) =>
      ctx.transport.pull(
        {
          clientId: ctx.clientId,
          minProtocolVersion: SYNC_MIN_PROTOCOL_VERSION,
          maxProtocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          mode: "delta",
          lastSyncSeq: meta.lastSeq,
          lastSyncEpoch: checksumEpoch,
          bucketFilter: { entityType, buckets: [...buckets] },
          ...(cursor !== null ? { cursor } : {}),
        },
        { signal },
      ),
    );

    if (
      pullRes.rebootstrapRequired ||
      pullRes.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH ||
      pullRes.protocolVersion < SYNC_MIN_PROTOCOL_VERSION ||
      pullRes.syncEpoch !== checksumEpoch ||
      (meta.scopeHash !== null && pullRes.scopeHash !== meta.scopeHash)
    ) {
      return resetAndRebootstrapFromChecksum(
        ctx,
        "Checksum bucket pull invalidated by rebootstrap/epoch/scope/manifest drift; resetting replica",
      );
    }

    for (const entry of pullRes.entries) {
      if (entry.op === SYNC_CHANGELOG_OPS.byKey.Put) {
        serverSeenIds.add(entry.entityId);
      }
    }

    let hydrated;
    try {
      hydrated = await hydratePullEntries(ctx, pullRes.entries);
    } catch (err) {
      if (err instanceof UnknownSyncEntityTypeError) {
        return resetAndRebootstrapFromChecksum(ctx, `${err.message}; resetting replica`);
      }
      throw err;
    }
    await applyHydratedPullBatch(ctx, hydrated);

    if (!pullRes.hasMore || pullRes.nextCursor === null) {
      break;
    }
    cursor = pullRes.nextCursor;
  }

  await removePhantomBucketEntities(ctx, entityType, bucketSet, serverSeenIds);
  await ctx.recordDiagnostic(
    "warn",
    "checksum",
    `Repaired drifted ${entityType} buckets [${buckets.join(", ")}]`,
  );
  return { rebootstrapped: false };
}

export async function runChecksumRepairPhase(
  ctx: EngineRuntimeContext,
  phaseOptions?: {
    readonly force?: boolean;
    readonly allowPullRetry?: boolean;
  },
): Promise<{ readonly driftedBuckets: number }> {
  const force = phaseOptions?.force === true;
  const meta = await ctx.replicaStore.getMeta();
  if (!meta || !meta.bootstrapComplete || meta.syncEpoch === null) {
    if (force) {
      throw new SyncEngineOperationError(
        "REPLICA_NOT_BOOTSTRAPPED",
        "Cannot verify the replica before the initial bootstrap completes",
      );
    }
    return { driftedBuckets: 0 };
  }

  const activeMutations = await ctx.outboxStore.listMutations();
  if (activeMutations.length > 0) {
    if (force) {
      throw new SyncEngineOperationError(
        "PENDING_MUTATIONS",
        "Sync or resolve pending local mutations and conflicts before verifying the replica",
      );
    }
    return { driftedBuckets: 0 };
  }

  const currentNow = ctx.now();
  if (
    !force &&
    meta.lastChecksumAt !== null &&
    currentNow - meta.lastChecksumAt < ctx.checksumCooldownMs
  ) {
    return { driftedBuckets: 0 };
  }

  const checksumEpoch = meta.syncEpoch;
  const checksumRes = await ctx.callWithTimeout((signal) =>
    ctx.transport.checksums(
      {
        clientId: ctx.clientId,
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        clientSyncSeq: meta.lastSeq,
        syncEpoch: checksumEpoch,
      },
      { signal },
    ),
  );

  if (checksumRes.stale) {
    if (force) {
      if (phaseOptions?.allowPullRetry) {
        await runPullPhase(ctx);
        return runChecksumRepairPhase(ctx, { force: true, allowPullRetry: false });
      }
      throw new SyncEngineOperationError(
        "REPLICA_STALE",
        "Local replica is still behind the server after pulling updates",
      );
    }
    return { driftedBuckets: 0 };
  }

  if (!checksumRes.stale && checksumRes.syncEpoch !== checksumEpoch) {
    await resetAndRebootstrapFromChecksum(
      ctx,
      `Checksum syncEpoch changed (${checksumEpoch} -> ${checksumRes.syncEpoch}); resetting replica`,
    );
    return { driftedBuckets: 0 };
  }

  const localBuckets = await ctx.replicaStore.computeLocalBucketChecksums();
  const driftedByType = extractBucketDrift(localBuckets, checksumRes.buckets);
  let totalDriftedBuckets = 0;

  for (const [entityType, buckets] of driftedByType) {
    totalDriftedBuckets += buckets.length;
    const repairOutcome = await repairDriftedEntityTypeBuckets(
      ctx,
      meta,
      checksumEpoch,
      entityType,
      buckets,
    );
    if (repairOutcome.rebootstrapped) {
      return { driftedBuckets: totalDriftedBuckets };
    }
  }

  const latestMeta = (await ctx.replicaStore.getMeta()) ?? meta;
  await ctx.replicaStore.putMeta({
    ...latestMeta,
    lastChecksumAt: currentNow,
  });
  return { driftedBuckets: totalDriftedBuckets };
}

export async function handleChecksumPhaseError(
  ctx: EngineRuntimeContext,
  err: unknown,
): Promise<void> {
  if (isProtocolVersionMismatchError(err)) {
    await blockEngineForProtocolVersionMismatch(ctx, "checksum", err);
    return;
  }
  if (await handleAuthError(ctx, err)) return;
  const message = extractErrorMessage(err);
  if (extractErrorStatus(err) === 429 || extractErrorCode(err) === "RATE_LIMITED") {
    const latest = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
    await ctx.replicaStore.putMeta({ ...latest, lastChecksumAt: ctx.now() });
    await ctx.recordDiagnostic(
      "warn",
      "checksum",
      `Checksum verification rate limited; backing off for ${Math.round(ctx.checksumCooldownMs / 60_000)} min`,
    );
    return;
  }
  await ctx.recordDiagnostic("warn", "checksum", `Checksum phase skipped: ${message}`);
}

export async function verifyAndRepairReplica(
  ctx: EngineRuntimeContext,
): Promise<VerifyReplicaResult> {
  if (!ctx.state.online || !ctx.canHitNetwork()) {
    throw new SyncEngineOperationError("OFFLINE", "Cannot verify the replica while offline");
  }
  if (!ctx.state.isLeader) {
    throw new SyncEngineOperationError(
      "NOT_LEADER",
      "Only the active leader tab can verify and repair the replica",
    );
  }
  await ctx.flushLocalDraftsNow();
  const initialMeta = await ctx.replicaStore.getMeta();
  if (!initialMeta || !initialMeta.bootstrapComplete) {
    throw new SyncEngineOperationError(
      "REPLICA_NOT_BOOTSTRAPPED",
      "Cannot verify the replica before the initial bootstrap completes",
    );
  }
  if (initialMeta.syncEpoch === null) {
    throw new SyncEngineOperationError(
      "REPLICA_NOT_BOOTSTRAPPED",
      "Replica has no sync epoch; run Sync Now first",
    );
  }

  const activeMutations = await ctx.outboxStore.listMutations();
  if (activeMutations.length > 0) {
    await runPushPhase(ctx);
    await runAttachmentUploadPhase(ctx);
    await runPullPhase(ctx);
    const remaining = await ctx.outboxStore.listMutations();
    if (remaining.length > 0) {
      throw new SyncEngineOperationError(
        "PENDING_MUTATIONS",
        "Sync or resolve pending local mutations and conflicts before verifying the replica",
      );
    }
  }

  try {
    const outcome = await runChecksumRepairPhase(ctx, { force: true, allowPullRetry: true });
    const verifiedMeta = (await ctx.replicaStore.getMeta()) ?? initialMeta;
    ctx.state.lastError = null;
    await ctx.refreshState();
    return {
      verifiedAt: ctx.nowIso(),
      lastSeq: verifiedMeta.lastSeq,
      syncEpoch: verifiedMeta.syncEpoch ?? initialMeta.syncEpoch,
      driftedBuckets: outcome.driftedBuckets,
      repaired: outcome.driftedBuckets > 0,
    };
  } catch (err) {
    if (isProtocolVersionMismatchError(err)) {
      await blockEngineForProtocolVersionMismatch(ctx, "checksum", err);
      throw err;
    }
    await handleAuthError(ctx, err);
    if (extractErrorStatus(err) === 429 || extractErrorCode(err) === "RATE_LIMITED") {
      const latest = (await ctx.replicaStore.getMeta()) ?? initialMeta;
      await ctx.replicaStore.putMeta({ ...latest, lastChecksumAt: ctx.now() });
      await ctx.recordDiagnostic(
        "warn",
        "checksum",
        "Manual replica verification rate limited (429); cooldown restarted",
      );
      await ctx.refreshState();
      throw new SyncEngineOperationError("RATE_LIMITED", extractErrorMessage(err));
    }
    await ctx.refreshState();
    throw err;
  }
}
