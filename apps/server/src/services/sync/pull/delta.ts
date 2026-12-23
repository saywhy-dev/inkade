import {
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  InkadeError,
  SYNC_CHANGELOG_OPS,
  type SyncPullEntityRecord,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncRebootstrapReason,
  type WorkspaceId,
  SYNC_REBOOTSTRAP_REASONS,
} from "@inkade/core";
import type { SyncWorkspaceStateRecord } from "@inkade/db";
import type { Principal } from "../../../types.ts";
import { CHANGELOG_CHUNK_LIMIT } from "./types.ts";
import { compareEntityKey as compareKey, findKeysetResumeIndex } from "./types.ts";
import {
  decodeCursor,
  encodeCursor,
  entityLookupKey,
  isChangelogDeleteVisible,
  isEmptySyncScope,
  isScopeRestrictedEntityPutTombstoneVisible,
  isScopeRevokedEntityPut,
  measureRecordBytes,
  needsScopedDeleteRebootstrap,
  needsScopedPutRebootstrap,
  toHydratedPullRecord,
} from "./scope.ts";
import { buildRebootstrapResponse, indexHydratedPuts, packPlanItems } from "./helpers.ts";
import type { PullPlanItem, PullRequestContext, SyncPullServiceDeps } from "./types.ts";

type DeltaRebootstrapReason = Exclude<SyncRebootstrapReason, "manifest_mismatch">;

interface DeltaStart {
  readonly scanSeq: number;
  readonly rebootstrapReason?: DeltaRebootstrapReason;
}

function resolveStartStateChecks(
  req: SyncPullRequest,
  state: SyncWorkspaceStateRecord,
): DeltaRebootstrapReason | null {
  if (req.lastSyncEpoch && req.lastSyncEpoch !== state.syncEpoch) return SYNC_REBOOTSTRAP_REASONS.byKey.EpochMismatch;
  if (req.lastSyncSeq > state.currentSeq) return SYNC_REBOOTSTRAP_REASONS.byKey.SeqAheadOfServer;
  if (req.lastSyncSeq < state.minRetainedSeq) return SYNC_REBOOTSTRAP_REASONS.byKey.SeqPruned;
  return null;
}

function resolveDeltaStart(
  req: SyncPullRequest,
  state: SyncWorkspaceStateRecord,
): DeltaStart {
  const basicReason = resolveStartStateChecks(req, state);
  if (basicReason) return { scanSeq: req.lastSyncSeq, rebootstrapReason: basicReason };
  if (!req.cursor) return { scanSeq: req.lastSyncSeq };

  const cursor = decodeCursor(req.cursor);
  if (cursor.kind !== "delta") {
    throw new InkadeError("VALIDATION_ERROR", "Cursor does not match delta mode");
  }
  if (cursor.syncEpoch !== state.syncEpoch) {
    return { scanSeq: req.lastSyncSeq, rebootstrapReason: SYNC_REBOOTSTRAP_REASONS.byKey.EpochMismatch };
  }
  if (cursor.afterSeq > state.currentSeq) {
    return { scanSeq: cursor.afterSeq, rebootstrapReason: SYNC_REBOOTSTRAP_REASONS.byKey.SeqAheadOfServer };
  }
  if (cursor.afterSeq < state.minRetainedSeq) {
    return { scanSeq: cursor.afterSeq, rebootstrapReason: SYNC_REBOOTSTRAP_REASONS.byKey.SeqPruned };
  }
  return { scanSeq: cursor.afterSeq };
}

export async function pullDeltaCore(
  deps: SyncPullServiceDeps,
  principal: Principal,
  req: SyncPullRequest,
  ctx: PullRequestContext,
): Promise<SyncPullResponse> {
  const wsId = principal.workspaceId;
  const state = await deps.kernel.syncAudit.ensureWorkspaceState(wsId);
  const basicReason = resolveStartStateChecks(req, state);
  if (basicReason) {
    return buildRebootstrapResponse(ctx, state, basicReason);
  }
  if (req.bucketFilter) {
    return pullBucketFilterCore(deps, wsId, req, state, ctx);
  }
  const start = resolveDeltaStart(req, state);
  if (start.rebootstrapReason) {
    return buildRebootstrapResponse(ctx, state, start.rebootstrapReason);
  }

  let scanSeq = start.scanSeq;
  if (isEmptySyncScope(ctx.scopeFilter)) {
    const finalSeq = Math.max(state.currentSeq, scanSeq);
    return {
      protocolVersion: ctx.protocolVersion,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      workspaceSchemaVersion: state.schemaVersion,
      serverInstanceId: ctx.serverInstanceId,
      syncEpoch: state.syncEpoch,
      serverCurrentSeq: finalSeq,
      bootstrapStartSeq: null,
      scopeHash: ctx.scopeHash,
      rebootstrapRequired: false,
      rebootstrapReason: null,
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: finalSeq,
    };
  }

  const entries: SyncPullEntityRecord[] = [];
  let accumulatedBytes = 0;

  while (true) {
    const rows = await deps.kernel.syncAudit.listChangelogSince(wsId, scanSeq, {
      limit: CHANGELOG_CHUNK_LIMIT,
    });
    if (rows.length === 0) break;

    const putItems = rows
      .filter((row) => row.op === SYNC_CHANGELOG_OPS.byKey.Put)
      .map((row) => ({ entityType: row.entityType, entityId: row.entityId, syncSeq: row.syncSeq }));
    const hydratedMap = await indexHydratedPuts(deps, wsId, ctx.scopeFilter, putItems);

    for (const row of rows) {
      if (needsScopedDeleteRebootstrap(row, ctx.scopeFilter)) {
        // The row predates the metadata snapshot migration: fail closed and let the client
        // rebuild through CVR rather than retaining an entity we cannot prove is out of scope.
        return buildRebootstrapResponse(ctx, state, "seq_pruned");
      }
      let record: SyncPullEntityRecord | null = null;
      if (row.op === SYNC_CHANGELOG_OPS.byKey.Del) {
        if (isChangelogDeleteVisible(row, ctx.scopeFilter)) {
          record = {
            entityType: row.entityType,
            entityId: row.entityId,
            op: "del",
            syncSeq: row.syncSeq,
            scopeRootType: row.scopeRootType,
            scopeRootId: row.scopeRootId,
            spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
          };
        }
      } else {
        const item = hydratedMap.get(entityLookupKey(row.entityType, row.entityId));
        if (item) {
          record = toHydratedPullRecord(item, ctx.scopeFilter);
        } else if (needsScopedPutRebootstrap(row, ctx.scopeFilter)) {
          // An un-hydratable `put` predating trust-tier snapshots cannot be classified without
          // risking either a stale trusted entity or an existence oracle: fail closed to CVR.
          return buildRebootstrapResponse(ctx, state, "seq_pruned");
        } else if (
          isScopeRevokedEntityPut(row, ctx.scopeFilter) ||
          isScopeRestrictedEntityPutTombstoneVisible(row, ctx.scopeFilter)
        ) {
          // A `put` for a Class A entity that no longer hydrates for this principal is a revocation:
          // either it left the token's space scope, or its tags / entityTypes no longer match. Emit a
          // content-free `del` tombstone immediately so the device purges it without waiting for CVR.
          record = {
            entityType: row.entityType,
            entityId: row.entityId,
            op: "del",
            syncSeq: row.syncSeq,
            scopeRootType: row.scopeRootType,
            scopeRootId: row.scopeRootId,
            spaceId: null,
          };
        }
      }

      if (!record) {
        scanSeq = row.syncSeq;
        continue;
      }

      const recordBytes = measureRecordBytes(record);
      if (entries.length > 0 && accumulatedBytes + recordBytes > ctx.maxBytes) {
        return {
          protocolVersion: ctx.protocolVersion,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: state.schemaVersion,
          serverInstanceId: ctx.serverInstanceId,
          syncEpoch: state.syncEpoch,
          serverCurrentSeq: Math.max(state.currentSeq, scanSeq),
          bootstrapStartSeq: null,
          scopeHash: ctx.scopeHash,
          rebootstrapRequired: false,
          rebootstrapReason: null,
          entries,
          hasMore: true,
          nextCursor: encodeCursor({ kind: "delta", syncEpoch: state.syncEpoch, afterSeq: scanSeq }),
          appliedSeq: scanSeq,
        };
      }

      entries.push(record);
      accumulatedBytes += recordBytes;
      scanSeq = row.syncSeq;
    }

    if (rows.length < CHANGELOG_CHUNK_LIMIT) break;
  }

  const finalSeq = Math.max(state.currentSeq, scanSeq);
  return {
    protocolVersion: ctx.protocolVersion,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: state.schemaVersion,
    serverInstanceId: ctx.serverInstanceId,
    syncEpoch: state.syncEpoch,
    serverCurrentSeq: finalSeq,
    bootstrapStartSeq: null,
    scopeHash: ctx.scopeHash,
    rebootstrapRequired: false,
    rebootstrapReason: null,
    entries,
    hasMore: false,
    nextCursor: null,
    appliedSeq: finalSeq,
  };
}

interface BucketStart {
  readonly resumeAfterEntityId: string | null;
  readonly rebootstrapReason?: "epoch_mismatch";
}

function resolveBucketStart(req: SyncPullRequest, state: SyncWorkspaceStateRecord): BucketStart {
  if (!req.cursor) return { resumeAfterEntityId: null };
  const bucketFilter = req.bucketFilter;
  if (!bucketFilter) throw new InkadeError("VALIDATION_ERROR", "bucketFilter is required");
  const cursor = decodeCursor(req.cursor);
  if (cursor.kind !== "bucket" || cursor.entityType !== bucketFilter.entityType) {
    throw new InkadeError("VALIDATION_ERROR", "Cursor does not match bucketFilter");
  }
  if (cursor.syncEpoch !== state.syncEpoch) {
    return { resumeAfterEntityId: null, rebootstrapReason: "epoch_mismatch" };
  }
  return { resumeAfterEntityId: cursor.afterEntityId ?? null };
}

async function pullBucketFilterCore(
  deps: SyncPullServiceDeps,
  wsId: WorkspaceId,
  req: SyncPullRequest,
  state: SyncWorkspaceStateRecord,
  ctx: PullRequestContext,
): Promise<SyncPullResponse> {
  const start = resolveBucketStart(req, state);
  if (start.rebootstrapReason) {
    return buildRebootstrapResponse(ctx, state, start.rebootstrapReason);
  }
  const filter = req.bucketFilter;
  if (!filter) throw new InkadeError("VALIDATION_ERROR", "bucketFilter is required");
  if (isEmptySyncScope(ctx.scopeFilter)) {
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
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: Math.max(req.lastSyncSeq, state.currentSeq),
    };
  }

  const candidates = await deps.kernel.syncAudit.listEntityIdsInBuckets(wsId, ctx.scopeFilter, filter);
  const orderedCandidates = [...candidates].sort(compareKey);
  const bucketStartOffset =
    start.resumeAfterEntityId !== null
      ? findKeysetResumeIndex(orderedCandidates, {
          entityType: filter.entityType,
          entityId: start.resumeAfterEntityId,
        })
      : 0;
  const planItems: PullPlanItem[] = orderedCandidates.map((c) => ({
    op: "put",
    entityType: c.entityType,
    entityId: c.entityId,
    syncSeq: c.syncSeq,
  }));
  const packed = await packPlanItems(
    deps,
    wsId,
    ctx.scopeFilter,
    planItems,
    bucketStartOffset,
    ctx.maxBytes,
  );

  if (packed.hasMore) {
    const lastConsumed = planItems[packed.nextOffset - 1];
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
        kind: "bucket",
        syncEpoch: state.syncEpoch,
        entityType: filter.entityType,
        offset: packed.nextOffset,
        ...(lastConsumed !== undefined ? { afterEntityId: lastConsumed.entityId } : {}),
      }),
      appliedSeq: req.lastSyncSeq,
    };
  }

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
    appliedSeq: Math.max(req.lastSyncSeq, state.currentSeq),
  };
}
