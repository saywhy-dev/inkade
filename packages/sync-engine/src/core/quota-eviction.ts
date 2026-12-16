import type { LocalReplicaStore, StoredSyncEntity } from "../types/index.ts";

export const DEFAULT_MAX_WARM_DOCS = 200 as const;

export interface ColdDocumentEvictionDeps {
  readonly replicaStore: LocalReplicaStore;
  readonly maxWarmDocs?: number | undefined;
}

export interface ColdDocumentEvictionResult {
  readonly evictedDocumentIds: readonly string[];
}

function isPinnedDocument(entry: StoredSyncEntity): boolean {
  const data = entry.data;
  if (typeof data === "object" && data !== null && "pinned" in data) {
    return data.pinned === true;
  }
  return false;
}

function getDocumentUpdatedMs(entry: StoredSyncEntity): number {
  const parsed = Date.parse(entry.updatedAt);
  if (Number.isFinite(parsed)) {
    return parsed;
  }
  if (typeof entry.data === "object" && entry.data !== null && "updatedAt" in entry.data) {
    const dataUpdatedAt = entry.data.updatedAt;
    if (typeof dataUpdatedAt === "string") {
      const fallback = Date.parse(dataUpdatedAt);
      if (Number.isFinite(fallback)) {
        return fallback;
      }
    }
  }
  return entry.syncSeq;
}

function compareColdDocsOldestFirst(a: StoredSyncEntity, b: StoredSyncEntity): number {
  const timeDiff = getDocumentUpdatedMs(a) - getDocumentUpdatedMs(b);
  if (timeDiff !== 0) {
    return timeDiff;
  }
  if (a.syncSeq !== b.syncSeq) {
    return a.syncSeq - b.syncSeq;
  }
  if (a.entityId < b.entityId) return -1;
  if (a.entityId > b.entityId) return 1;
  return 0;
}

/**
 * Quota-degradation level 2: evict the oldest unpinned document subtrees until the replica keeps at
 * most `maxWarmDocs` warm documents.
 *
 * Pinned documents are never evicted and the Outbox Zone is never touched (the replica store is a
 * separate database/table), so unsynced local work survives. Shared by the engine's real
 * degradation ladder (`engine-pull-apply.ts`) and the public `runQuotaDegradationChain`
 * (`idb/quota.ts`) so both evict identically.
 */
export async function evictColdReplicaDocuments(
  deps: ColdDocumentEvictionDeps,
): Promise<ColdDocumentEvictionResult> {
  const maxWarmDocs = Math.max(0, Math.floor(deps.maxWarmDocs ?? DEFAULT_MAX_WARM_DOCS));
  const docs = await deps.replicaStore.listEntities("document");
  const coldDocs = docs.filter((doc) => !isPinnedDocument(doc));
  if (coldDocs.length <= maxWarmDocs) {
    return { evictedDocumentIds: [] };
  }

  coldDocs.sort(compareColdDocsOldestFirst);
  const toEvict = coldDocs.slice(0, coldDocs.length - maxWarmDocs);
  for (const doc of toEvict) {
    await deps.replicaStore.deleteByRoot("document", doc.entityId);
  }
  return { evictedDocumentIds: toEvict.map((doc) => doc.entityId) };
}
