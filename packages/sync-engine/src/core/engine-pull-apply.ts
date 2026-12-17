import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  isKnownSyncEntityType,
  isPlainRecord,
  sha256Hex,
  type DocumentId,
  type SyncPullEntityRecord,
} from "@inkade/core";
import type {
  EntityDeleteRef,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncSearchDocInput,
} from "../types/index.ts";
import {
  buildSearchDocInputFromRecord,
  extractErrorMessage,
  isQuotaExceededError,
  isSessionExpiredError,
  isTokenRevokedError,
  UnknownSyncEntityTypeError,
} from "./engine-helpers.ts";
import { resolveScopeRootForRecord } from "./rebase-replica.ts";
import { isReplicaEntrySupersededByPullWatermark } from "./replica-consistency.ts";
import type { EngineHydratedPullBatch, EngineRuntimeContext } from "./engine-types.ts";
import { evictColdReplicaDocuments } from "./quota-eviction.ts";

export interface HydratePullEntriesOptions {
  /**
   * Exclusive durable server-sequence watermark the page was requested from (`lastSyncSeq`).
   * Entries at or below it are stale replays of already superseded changes.
   */
  readonly appliedSeqFloor?: number | null | undefined;
}

async function collectDeletePullEntry(
  ctx: EngineRuntimeContext,
  entry: Extract<SyncPullEntityRecord, { op: "del" }>,
  deletes: EntityDeleteRef[],
  searchDeletes: DocumentId[],
): Promise<void> {
  const existing = await ctx.replicaStore.getEntity(entry.entityType, entry.entityId);
  if (
    existing &&
    entry.syncSeq > 0 &&
    existing.syncSeq > 0 &&
    entry.syncSeq < existing.syncSeq
  ) {
    return;
  }
  deletes.push({ entityType: entry.entityType, entityId: entry.entityId });
  if (entry.entityType === "document") {
    searchDeletes.push(asDocumentId(entry.entityId));
  } else if (entry.entityType === "space") {
    const docsInSpace = await ctx.replicaStore.listEntities("document", {
      spaceId: asSpaceId(entry.entityId),
    });
    for (const d of docsInSpace) {
      searchDeletes.push(asDocumentId(d.entityId));
    }
  }
}

async function fetchAndVerifyOversizeEntity(
  ctx: EngineRuntimeContext,
  entry: Extract<SyncPullEntityRecord, { op: "put"; oversize: true }>,
): Promise<unknown> {
  const oversizePayload = await ctx.callWithTimeout((signal) =>
    ctx.transport.getOversizeEntity(entry.entityType, entry.entityId, { signal }),
  );
  const serialized = JSON.stringify(oversizePayload.data) ?? "null";
  const computedSha = sha256Hex(serialized).toLowerCase();
  const expectedSha = entry.contentSha256.toLowerCase();
  if (
    computedSha !== expectedSha ||
    oversizePayload.contentSha256.toLowerCase() !== expectedSha
  ) {
    throw new Error(
      `Oversize entity SHA-256 mismatch for ${entry.entityType}:${entry.entityId}`,
    );
  }
  return oversizePayload.data;
}

interface PullHydrationCollectors {
  readonly puts: StoredSyncEntity[];
  readonly deletes: EntityDeleteRef[];
  readonly searchUpserts: SyncSearchDocInput[];
  readonly searchDeletes: DocumentId[];
  readonly pulledDailyDocs: Array<{ readonly entityId: string; readonly dailyDate: string }>;
}

async function resolvePullPutPayload(
  ctx: EngineRuntimeContext,
  entry: Extract<SyncPullEntityRecord, { op: "put" }>,
): Promise<{
  readonly resolvedData: unknown;
  readonly oversizeFlag: boolean | undefined;
  readonly contentSha256: string | undefined;
  readonly byteSize: number | undefined;
}> {
  let resolvedData: unknown;
  let oversizeFlag: boolean | undefined;
  let contentSha256: string | undefined;
  let byteSize: number | undefined;

  if (entry.oversize === true) {
    resolvedData = await fetchAndVerifyOversizeEntity(ctx, entry);
    oversizeFlag = true;
    contentSha256 = entry.contentSha256;
    byteSize = entry.byteSize;
  } else {
    resolvedData = entry.data;
  }

  const dataRec = isPlainRecord(resolvedData) ? resolvedData : null;
  if (
    entry.oversize === true &&
    entry.entityType === "document" &&
    dataRec &&
    typeof dataRec.contentMarkdown === "string"
  ) {
    // `entry.contentSha256` hashes the serialized oversize JSON payload for download integrity;
    // stored document `contentSha256` must hash `contentMarkdown` so `prose.patch` matches server push.
    contentSha256 = sha256Hex(dataRec.contentMarkdown);
  }
  return { resolvedData, oversizeFlag, contentSha256, byteSize };
}

async function hydratePutPullEntry(
  ctx: EngineRuntimeContext,
  entry: Extract<SyncPullEntityRecord, { op: "put" }>,
  nowIso: string,
  collectors: PullHydrationCollectors,
): Promise<void> {
  const { resolvedData, oversizeFlag, contentSha256, byteSize } = await resolvePullPutPayload(
    ctx,
    entry,
  );
  const dataRec = isPlainRecord(resolvedData) ? resolvedData : null;
  const version = dataRec && typeof dataRec.version === "number" ? dataRec.version : null;
  const updatedAt = dataRec && typeof dataRec.updatedAt === "string" ? dataRec.updatedAt : nowIso;
  const spaceId =
    entry.spaceId ??
    (dataRec && typeof dataRec.spaceId === "string" ? asSpaceId(dataRec.spaceId) : null);
  const inferredScope = resolveScopeRootForRecord(
    entry.entityType,
    entry.entityId,
    dataRec ?? {},
  );
  const scopeRootType = entry.scopeRootType ?? inferredScope.scopeRootType;
  const scopeRootId = entry.scopeRootId ?? inferredScope.scopeRootId;

  collectors.puts.push({
    key: `${entry.entityType}:${entry.entityId}`,
    entityType: entry.entityType,
    entityId: entry.entityId,
    spaceId,
    scopeRootType,
    scopeRootId,
    syncSeq: entry.syncSeq,
    version,
    updatedAt,
    data: resolvedData,
    ...(oversizeFlag !== undefined ? { oversize: oversizeFlag } : {}),
    ...(contentSha256 !== undefined ? { contentSha256 } : {}),
    ...(byteSize !== undefined ? { byteSize } : {}),
  });

  if (entry.entityType === "document" && dataRec) {
    if (typeof dataRec.dailyDate === "string" && dataRec.dailyDate.length > 0) {
      collectors.pulledDailyDocs.push({ entityId: entry.entityId, dailyDate: dataRec.dailyDate });
    }
    const docInput = buildSearchDocInputFromRecord(dataRec);
    if (docInput) {
      collectors.searchUpserts.push(docInput);
    }
  }
}

async function reconcileDailyPlaceholders(
  ctx: EngineRuntimeContext,
  collectors: PullHydrationCollectors,
  nowIso: string,
): Promise<void> {
  const { puts, deletes, searchDeletes, pulledDailyDocs } = collectors;
  const existingDocs = await ctx.replicaStore.listEntities("document");
  const canonicalByDate = new Map(pulledDailyDocs.map((d) => [d.dailyDate, d.entityId]));
  const evictedPlaceholders = new Map<string, string>();
  for (const d of existingDocs) {
    if (d.syncSeq !== 0 || !isPlainRecord(d.data)) continue;
    const dailyDate = d.data.dailyDate;
    if (typeof dailyDate !== "string") continue;
    const canonicalId = canonicalByDate.get(dailyDate);
    if (!canonicalId || canonicalId === d.entityId) continue;
    evictedPlaceholders.set(d.entityId, canonicalId);
    deletes.push({ entityType: "document", entityId: d.entityId });
    searchDeletes.push(asDocumentId(d.entityId));
  }
  if (evictedPlaceholders.size === 0) return;

  const putKeys = new Set(puts.map((p) => p.key));
  const existingNodes = await ctx.replicaStore.listEntities("outline_node");
  for (const node of existingNodes) {
    if (node.syncSeq !== 0 || putKeys.has(node.key)) continue;
    const nodeData = isPlainRecord(node.data) ? node.data : null;
    const placeholderRef =
      (node.scopeRootId && evictedPlaceholders.has(node.scopeRootId) ? node.scopeRootId : null) ??
      (nodeData &&
      typeof nodeData.documentId === "string" &&
      evictedPlaceholders.has(nodeData.documentId)
        ? nodeData.documentId
        : null);
    if (!placeholderRef) continue;
    const canonicalId = evictedPlaceholders.get(placeholderRef);
    if (!canonicalId) continue;
    puts.push({
      ...node,
      scopeRootType: "document",
      scopeRootId: canonicalId,
      updatedAt: node.updatedAt || nowIso,
      data: nodeData ? { ...nodeData, documentId: canonicalId } : node.data,
    });
  }
}

export async function hydratePullEntries(
  ctx: EngineRuntimeContext,
  entries: readonly SyncPullEntityRecord[],
  options?: HydratePullEntriesOptions,
): Promise<EngineHydratedPullBatch> {
  const collectors: PullHydrationCollectors = {
    puts: [],
    deletes: [],
    searchUpserts: [],
    searchDeletes: [],
    pulledDailyDocs: [],
  };
  const nowIso = ctx.nowIso();

  for (const entry of entries) {
    if (!isKnownSyncEntityType(entry.entityType)) {
      throw new UnknownSyncEntityTypeError(entry.entityType, entry.entityId);
    }
    if (isReplicaEntrySupersededByPullWatermark(entry.syncSeq, options?.appliedSeqFloor)) {
      continue;
    }
    if (entry.op === "del") {
      await collectDeletePullEntry(ctx, entry, collectors.deletes, collectors.searchDeletes);
      continue;
    }
    await hydratePutPullEntry(ctx, entry, nowIso, collectors);
  }

  if (collectors.pulledDailyDocs.length > 0) {
    await reconcileDailyPlaceholders(ctx, collectors, nowIso);
  }

  return {
    puts: collectors.puts,
    deletes: collectors.deletes,
    searchUpserts: collectors.searchUpserts,
    searchDeletes: collectors.searchDeletes,
  };
}

export async function applyWithQuotaDegradation(
  ctx: EngineRuntimeContext,
  fn: () => Promise<void>,
): Promise<void> {
  try {
    await fn();
    return;
  } catch (err1) {
    if (!isQuotaExceededError(err1)) throw err1;
    ctx.state.quotaDegradedLevel = 1;
    await ctx.replicaStore.clearSearchIndexChunks();
    if (ctx.searchIndex) {
      await ctx.searchIndex.clear();
    }
    await ctx.onQuotaDegraded?.(1, err1);
    await ctx.recordDiagnostic("warn", "storage", "Quota exceeded at level 1: cleared search index");

    try {
      await fn();
      return;
    } catch (err2) {
      if (!isQuotaExceededError(err2)) throw err2;
      ctx.state.quotaDegradedLevel = 2;
      // Level 2 is the documented cold-document eviction rung: clearing the search index alone did
      // not free enough space, so evict the oldest unpinned document subtrees while never touching
      // the Outbox Zone. Without this the engine stayed stuck in `degraded_quota` forever.
      const eviction = await evictColdReplicaDocuments({ replicaStore: ctx.replicaStore });
      await ctx.onQuotaDegraded?.(2, err2);
      await ctx.recordDiagnostic(
        "warn",
        "storage",
        `Quota exceeded at level 2: evicted ${eviction.evictedDocumentIds.length} cold document(s)`,
      );

      try {
        await fn();
        return;
      } catch (err3) {
        if (!isQuotaExceededError(err3)) throw err3;
        ctx.state.quotaDegradedLevel = 3;
        ctx.state.phase = "degraded_quota";
        ctx.state.lastError = extractErrorMessage(err3);
        await ctx.onQuotaDegraded?.(3, err3);
        await ctx.recordDiagnostic("error", "storage", "Quota exceeded at level 3: entered degraded_quota mode");
        throw err3;
      }
    }
  }
}

export async function applyHydratedPullBatch(
  ctx: EngineRuntimeContext,
  hydrated: EngineHydratedPullBatch,
  metaUpdate?: Partial<ReplicaSyncMeta>,
): Promise<void> {
  await applyWithQuotaDegradation(ctx, async () => {
    // Replica application writes the same SQLite/IndexedDB executor as outbox mutations, so it must
    // take the outbox lane: otherwise a concurrent outbox transaction can be adopted by (or adopt)
    // the replica transaction and be discarded by its rollback. Staying inside the degradation
    // wrapper keeps every level 1/2 cleanup + retry on a fresh lane slot instead of deadlocking.
    await ctx.serializeOutboxOp(() =>
      ctx.replicaStore.applyEntriesMonotonic(hydrated.puts, hydrated.deletes, metaUpdate),
    );
  });
  if (ctx.searchIndex) {
    if (hydrated.searchDeletes.length > 0) {
      await ctx.searchIndex.removeDocuments(hydrated.searchDeletes);
    }
    if (hydrated.searchUpserts.length > 0) {
      await ctx.searchIndex.upsertDocuments(hydrated.searchUpserts);
    }
  }
  if (ctx.onAttachmentMetaReady) {
    for (const put of hydrated.puts) {
      if (put.entityType === "attachment_meta") {
        ctx.onAttachmentMetaReady(asAttachmentId(put.entityId));
      }
    }
  }
}

export async function handleAuthError(
  ctx: EngineRuntimeContext,
  err: unknown,
): Promise<boolean> {
  const message = extractErrorMessage(err);
  if (isTokenRevokedError(err)) {
    ctx.state.phase = "revoked";
    ctx.state.lastError = message;
    ctx.clearTimers();
    await ctx.replicaStore.clearAll();
    if (ctx.searchIndex) {
      await ctx.searchIndex.clear();
    }
    await ctx.onRevokedCleanup?.();
    await ctx.recordDiagnostic("error", "auth", `Token revoked: ${message}`);
    await ctx.onAuthAction?.({ kind: "token_revoked", message });
    await ctx.refreshState();
    return true;
  }

  if (isSessionExpiredError(err)) {
    ctx.state.phase = "paused_session_expired";
    ctx.state.lastError = message;
    ctx.stopFallbackPullTimer();
    await ctx.recordDiagnostic("warn", "auth", `Session expired: ${message}`);
    await ctx.onAuthAction?.({ kind: "session_expired", message });
    await ctx.refreshState();
    return true;
  }

  return false;
}
