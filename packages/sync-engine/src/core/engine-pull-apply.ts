import type { DocumentId, SyncPullEntityRecord } from "@inkade/core";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  isKnownSyncEntityType,
  isPlainRecord,
  sha256Hex,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core/pure";
import type {
  ApplyEntriesMonotonicOptions,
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
import {
  readConfirmedBaselines,
  reconcileEntityProjectionsFromBaselines,
  type EntityTargetRef,
} from "./engine-baselines.ts";
import {
  aggregateOutlineNodesPlainText,
  isDocumentHiddenFromSearch,
  MAX_OUTLINE_FTS_BYTES,
  resolveOutlineNodeDocumentId,
  resolveScopeRootForRecord,
} from "./rebase-replica.ts";
import { isReplicaEntrySupersededByPullWatermark } from "./replica-consistency.ts";
import type { ConfirmedBaselineSlot, EngineHydratedPullBatch, EngineRuntimeContext } from "./engine-types.ts";
import { evictColdReplicaDocuments } from "./quota-eviction.ts";

export { MAX_OUTLINE_FTS_BYTES };

export interface HydratePullEntriesOptions {
  /**
   * Exclusive durable server-sequence watermark the page was requested from (`lastSyncSeq`).
   * Entries at or below it are stale replays of already superseded changes.
   */
  readonly appliedSeqFloor?: number | null | undefined;
  /** Bypass stale-delete and watermark guards for server-authoritative checksum repair pulls. */
  readonly authoritative?: boolean | undefined;
}

async function collectDeletePullEntry(
  ctx: EngineRuntimeContext,
  entry: Extract<SyncPullEntityRecord, { op: "del" }>,
  collectors: PullHydrationCollectors,
  authoritative?: boolean,
): Promise<void> {
  const existing = await ctx.replicaStore.getEntity(entry.entityType, entry.entityId);
  if (
    !authoritative &&
    existing &&
    entry.syncSeq > 0 &&
    existing.syncSeq > 0 &&
    entry.syncSeq < existing.syncSeq
  ) {
    return;
  }
  collectors.deletes.push({ entityType: entry.entityType, entityId: entry.entityId });
  if (entry.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    collectors.deletedDocIds.add(entry.entityId);
    collectors.searchDeletes.push(asDocumentId(entry.entityId));
  } else if (entry.entityType === CORE_ENTITY_TYPES.byKey.Space) {
    const docsInSpace = await ctx.replicaStore.listEntities("document", {
      spaceId: asSpaceId(entry.entityId),
    });
    for (const d of docsInSpace) {
      collectors.deletedDocIds.add(d.entityId);
      collectors.searchDeletes.push(asDocumentId(d.entityId));
    }
  } else if (entry.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    collectors.deletedOutlineNodeIds.add(entry.entityId);
    const existingData = existing && isPlainRecord(existing.data) ? existing.data : null;
    const docId =
      resolveOutlineNodeDocumentId(entry.scopeRootType, entry.scopeRootId, null) ??
      resolveOutlineNodeDocumentId(existing?.scopeRootType, existing?.scopeRootId, existingData);
    if (docId) {
      collectors.affectedOutlineDocIds.add(docId);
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
  readonly affectedOutlineDocIds: Set<string>;
  readonly deletedDocIds: Set<string>;
  readonly deletedOutlineNodeIds: Set<string>;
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
    entry.entityType === CORE_ENTITY_TYPES.byKey.Document &&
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

  if (entry.entityType === CORE_ENTITY_TYPES.byKey.Document && dataRec) {
    if (typeof dataRec.dailyDate === "string" && dataRec.dailyDate.length > 0) {
      collectors.pulledDailyDocs.push({ entityId: entry.entityId, dailyDate: dataRec.dailyDate });
    }
    if (DOCUMENT_KINDS.is(dataRec.kind) && dataRec.kind === DOCUMENT_KINDS.byKey.Outline) {
      collectors.affectedOutlineDocIds.add(entry.entityId);
    } else {
      const docInput = buildSearchDocInputFromRecord(dataRec);
      if (docInput) {
        collectors.searchUpserts.push(docInput);
      }
    }
  } else if (entry.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const docId = resolveOutlineNodeDocumentId(scopeRootType, scopeRootId, dataRec);
    if (docId) {
      collectors.affectedOutlineDocIds.add(docId);
    }
  }
}

async function loadMissingOutlineParents(
  ctx: EngineRuntimeContext,
  missingDocIds: readonly string[],
): Promise<Map<string, StoredSyncEntity>> {
  const loadedById = new Map<string, StoredSyncEntity>();
  if (missingDocIds.length === 1 && missingDocIds[0]) {
    const found = await ctx.replicaStore.getEntity("document", missingDocIds[0]);
    if (found) loadedById.set(found.entityId, found);
    return loadedById;
  }
  if (missingDocIds.length > 1) {
    if (typeof ctx.replicaStore.getEntitiesByKeys === "function") {
      const loaded = await ctx.replicaStore.getEntitiesByKeys(
        missingDocIds.map((docId) => `document:${docId}`),
      );
      for (const entity of loaded) {
        loadedById.set(entity.entityId, entity);
      }
    } else {
      const loaded = await Promise.all(
        missingDocIds.map((docId) => ctx.replicaStore.getEntity("document", docId)),
      );
      for (const entity of loaded) {
        if (entity) loadedById.set(entity.entityId, entity);
      }
    }
  }
  return loadedById;
}

async function aggregateOutlineFtsUpserts(
  ctx: EngineRuntimeContext,
  collectors: PullHydrationCollectors,
): Promise<void> {
  if (collectors.affectedOutlineDocIds.size === 0) return;

  const docPutById = new Map<string, StoredSyncEntity>();
  const nodePutsByDocId = new Map<string, StoredSyncEntity[]>();
  for (const put of collectors.puts) {
    if (put.entityType === CORE_ENTITY_TYPES.byKey.Document) {
      docPutById.set(put.entityId, put);
    } else if (put.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
      const dataRec = isPlainRecord(put.data) ? put.data : null;
      const docId = resolveOutlineNodeDocumentId(put.scopeRootType, put.scopeRootId, dataRec);
      if (!docId) continue;
      const list = nodePutsByDocId.get(docId) ?? [];
      list.push(put);
      nodePutsByDocId.set(docId, list);
    }
  }

  const missingDocIds = [...collectors.affectedOutlineDocIds].filter(
    (docId) => !collectors.deletedDocIds.has(docId) && !docPutById.has(docId),
  );
  const loadedDocById = await loadMissingOutlineParents(ctx, missingDocIds);

  const searchDeleteSet = new Set<DocumentId>(collectors.searchDeletes);
  const hiddenDocIds = new Set<string>();
  const liveOutlineDocs: Array<{ readonly docId: string; readonly docData: Record<string, unknown> }> = [];
  for (const docId of collectors.affectedOutlineDocIds) {
    if (collectors.deletedDocIds.has(docId)) continue;
    const docEntity = docPutById.get(docId) ?? loadedDocById.get(docId);
    if (!docEntity || !isPlainRecord(docEntity.data)) continue;
    const docData = docEntity.data;
    if (docData.kind !== DOCUMENT_KINDS.byKey.Outline) continue;
    if (isDocumentHiddenFromSearch(docData)) {
      hiddenDocIds.add(docId);
      const typedId = asDocumentId(docId);
      if (!searchDeleteSet.has(typedId)) {
        searchDeleteSet.add(typedId);
        collectors.searchDeletes.push(typedId);
      }
      continue;
    }
    liveOutlineDocs.push({ docId, docData });
  }

  if (hiddenDocIds.size > 0) {
    for (let i = collectors.searchUpserts.length - 1; i >= 0; i -= 1) {
      const item = collectors.searchUpserts[i];
      if (item && hiddenDocIds.has(item.id)) {
        collectors.searchUpserts.splice(i, 1);
      }
    }
  }

  if (liveOutlineDocs.length === 0) return;

  const existingNodesLists = await Promise.all(
    liveOutlineDocs.map(({ docId }) =>
      ctx.replicaStore.listEntities("outline_node", {
        scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
        scopeRootId: docId,
      }),
    ),
  );

  const upsertIndexById = new Map<string, number>();
  for (let i = 0; i < collectors.searchUpserts.length; i += 1) {
    const item = collectors.searchUpserts[i];
    if (item) upsertIndexById.set(item.id, i);
  }

  for (let i = 0; i < liveOutlineDocs.length; i += 1) {
    const liveDoc = liveOutlineDocs[i];
    const existingNodes = existingNodesLists[i] ?? [];
    if (!liveDoc) continue;
    const mergedById = new Map<string, Record<string, unknown>>();
    for (const node of existingNodes) {
      if (collectors.deletedOutlineNodeIds.has(node.entityId)) continue;
      if (isPlainRecord(node.data)) {
        mergedById.set(node.entityId, node.data);
      }
    }
    for (const put of nodePutsByDocId.get(liveDoc.docId) ?? []) {
      if (isPlainRecord(put.data)) {
        mergedById.set(put.entityId, put.data);
      }
    }

    const aggregatedText = aggregateOutlineNodesPlainText(mergedById);
    const searchDoc = buildSearchDocInputFromRecord({
      ...liveDoc.docData,
      contentText: aggregatedText,
    });
    if (!searchDoc) continue;
    const existingIdx = upsertIndexById.get(searchDoc.id);
    if (existingIdx !== undefined) {
      collectors.searchUpserts[existingIdx] = searchDoc;
    } else {
      upsertIndexById.set(searchDoc.id, collectors.searchUpserts.length);
      collectors.searchUpserts.push(searchDoc);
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
    collectors.deletedDocIds.add(d.entityId);
    deletes.push({ entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: d.entityId });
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
    collectors.affectedOutlineDocIds.add(canonicalId);
    puts.push({
      ...node,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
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
    affectedOutlineDocIds: new Set<string>(),
    deletedDocIds: new Set<string>(),
    deletedOutlineNodeIds: new Set<string>(),
  };
  const nowIso = ctx.nowIso();

  for (const entry of entries) {
    if (!isKnownSyncEntityType(entry.entityType)) {
      throw new UnknownSyncEntityTypeError(entry.entityType, entry.entityId);
    }
    if (
      !options?.authoritative &&
      isReplicaEntrySupersededByPullWatermark(entry.syncSeq, options?.appliedSeqFloor)
    ) {
      continue;
    }
    if (entry.op === SYNC_CHANGELOG_OPS.byKey.Del) {
      await collectDeletePullEntry(ctx, entry, collectors, options?.authoritative);
      continue;
    }
    await hydratePutPullEntry(ctx, entry, nowIso, collectors);
  }

  if (collectors.pulledDailyDocs.length > 0) {
    await reconcileDailyPlaceholders(ctx, collectors, nowIso);
  }

  await aggregateOutlineFtsUpserts(ctx, collectors);
  if (collectors.deletedDocIds.size > 0 && collectors.searchUpserts.length > 0) {
    for (let i = collectors.searchUpserts.length - 1; i >= 0; i -= 1) {
      const item = collectors.searchUpserts[i];
      if (item && collectors.deletedDocIds.has(item.id)) {
        collectors.searchUpserts.splice(i, 1);
      }
    }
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
    if (ctx.searchIndex) {
      await ctx.searchIndex.clear();
    } else {
      await ctx.replicaStore.clearSearchIndex?.();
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
  options?: ApplyEntriesMonotonicOptions,
): Promise<{ readonly skippedStaleCount: number }> {
  let searchDeletes = [...hydrated.searchDeletes];
  let searchUpserts = [...hydrated.searchUpserts];
  let skippedStaleCount = 0;
  await applyWithQuotaDegradation(ctx, async () => {
    searchDeletes = [...hydrated.searchDeletes];
    searchUpserts = [...hydrated.searchUpserts];
    skippedStaleCount = 0;
    // Replica application, baseline reads, and baseline reconciliation share the outbox lane so
    // concurrent enqueueMutationWithProjection writes never lose confirmedBaselines updates or
    // interleave with SQLite/IDB transactions. Staying inside the degradation wrapper keeps every
    // level 1/2 cleanup + retry on a fresh lane slot instead of deadlocking.
    await ctx.serializeOutboxOp(async () => {
      const preMeta = await ctx.replicaStore.getMeta();
      const dirtyBaselines = readConfirmedBaselines(preMeta);
      const dirtyKeys = Object.keys(dirtyBaselines);
      const applyRes = await ctx.replicaStore.applyEntriesMonotonic(
        hydrated.puts,
        hydrated.deletes,
        metaUpdate,
        options,
      );
      skippedStaleCount = applyRes.skippedStaleCount;
      if (dirtyKeys.length === 0) return;
      const affectedRefs: EntityTargetRef[] = [];
      const baselineUpdates = new Map<string, ConfirmedBaselineSlot>();
      for (const put of hydrated.puts) {
        const slot = dirtyBaselines[put.key];
        if (slot === undefined) continue;
        if (!options?.authoritative && slot.kind === "present" && put.syncSeq < slot.entity.syncSeq) continue;
        affectedRefs.push({ entityType: put.entityType, entityId: put.entityId });
        baselineUpdates.set(put.key, { kind: "present", entity: put });
      }
      for (const del of hydrated.deletes) {
        const k = `${del.entityType}:${del.entityId}`;
        if (dirtyBaselines[k] === undefined) continue;
        affectedRefs.push({ entityType: del.entityType, entityId: del.entityId });
        baselineUpdates.set(k, { kind: "absent" });
      }
      if (affectedRefs.length === 0) return;
      const recon = await reconcileEntityProjectionsFromBaselines(ctx, affectedRefs, {
        nowIso: ctx.nowIso(),
        baselineUpdates,
      });
      if (recon.searchDeleteDocIds.length > 0) {
        searchDeletes.push(...recon.searchDeleteDocIds);
      }
      if (recon.searchUpsertDocs.length > 0) {
        searchUpserts.push(...recon.searchUpsertDocs);
      }
    });
  });
  if (ctx.searchIndex) {
    if (searchDeletes.length > 0) {
      await ctx.searchIndex.removeDocuments([...new Set(searchDeletes)]);
    }
    if (searchUpserts.length > 0) {
      await ctx.searchIndex.upsertDocuments(searchUpserts);
    }
  }
  if (ctx.onAttachmentMetaReady) {
    for (const put of hydrated.puts) {
      if (put.entityType === CORE_ENTITY_TYPES.byKey.AttachmentMeta) {
        ctx.onAttachmentMetaReady(asAttachmentId(put.entityId));
      }
    }
  }
  return { skippedStaleCount };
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
