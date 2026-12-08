import type { LocalReplicaStore, StoredSyncEntity } from "../types/index.ts";

export const DEFAULT_MAX_WARM_DOCS = 200 as const;

export interface QuotaDegradationDeps {
  readonly replicaStore: LocalReplicaStore;
  readonly clearAttachmentCache?: (() => Promise<boolean | number | void>) | undefined;
  readonly maxWarmDocs?: number | undefined;
  readonly currentLevel?: 0 | 1 | 2 | 3 | undefined;
  readonly probeSpace?: (() => Promise<boolean>) | undefined;
}

export interface PersistentStorageStatus {
  readonly persisted: boolean;
  readonly usageBytes?: number;
  readonly quotaBytes?: number;
}

const QUOTA_ERROR_NAMES = new Set(["QuotaExceededError", "NS_ERROR_DOM_QUOTA_REACHED"]);
const REPLICA_CORRUPTION_ERROR_NAMES = new Set([
  "UnknownError",
  "DataError",
  "InvalidStateError",
  "AbortError",
]);

function matchesErrorTree(
  err: unknown,
  matcher: (obj: Readonly<Record<string, unknown>>) => boolean,
  visited = new Set<unknown>(),
): boolean {
  if (err === null || err === undefined || typeof err !== "object") {
    return false;
  }
  if (visited.has(err)) {
    return false;
  }
  visited.add(err);

  const record = err as Readonly<Record<string, unknown>>;
  if (matcher(record)) {
    return true;
  }
  if ("inner" in record && matchesErrorTree(record.inner, matcher, visited)) {
    return true;
  }
  if ("cause" in record && matchesErrorTree(record.cause, matcher, visited)) {
    return true;
  }
  if ("failures" in record && Array.isArray(record.failures)) {
    for (const item of record.failures) {
      if (matchesErrorTree(item, matcher, visited)) {
        return true;
      }
    }
  }
  return false;
}

export function isQuotaExceededError(err: unknown): boolean {
  return matchesErrorTree(err, (record) => {
    const name = typeof record.name === "string" ? record.name : "";
    if (QUOTA_ERROR_NAMES.has(name)) {
      return true;
    }
    const code = typeof record.code === "number" ? record.code : -1;
    if (code === 22 || code === 1014) {
      return true;
    }
    const message = typeof record.message === "string" ? record.message : "";
    return name === "QuotaExceeded" || /QuotaExceededError|NS_ERROR_DOM_QUOTA_REACHED/i.test(message);
  });
}

export function isReplicaCorruptionError(err: unknown): boolean {
  if (isQuotaExceededError(err)) {
    return false;
  }
  return matchesErrorTree(err, (record) => {
    const name = typeof record.name === "string" ? record.name : "";
    return REPLICA_CORRUPTION_ERROR_NAMES.has(name);
  });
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

function didCacheClearFreeSpace(
  hasCallback: boolean,
  result: boolean | number | void,
): boolean {
  if (!hasCallback) {
    return false;
  }
  if (typeof result === "boolean") {
    return result;
  }
  if (typeof result === "number") {
    return result > 0;
  }
  return true;
}

/**
 * 3-Level `QuotaExceededError` degradation chain (R5):
 * - Level 1: Clears `search_index_chunks` and invokes `clearAttachmentCache()`.
 * - Level 2: Evicts oldest unpinned `document` subtrees beyond `maxWarmDocs` (default 200),
 *   never touching `inkade_outbox_${namespace}`.
 * - Level 3: Signals read-only degraded replica mode while protecting Outbox.
 */
export async function runQuotaDegradationChain(
  deps: QuotaDegradationDeps,
): Promise<1 | 2 | 3> {
  const startLevel = deps.currentLevel ?? 0;
  const maxWarmDocs = Math.max(0, Math.floor(deps.maxWarmDocs ?? DEFAULT_MAX_WARM_DOCS));

  if (startLevel < 1) {
    const existingChunks = await deps.replicaStore.loadSearchIndexChunks();
    await deps.replicaStore.clearSearchIndexChunks();
    const cacheResult = deps.clearAttachmentCache
      ? await deps.clearAttachmentCache()
      : undefined;
    const freedLevel1 =
      existingChunks !== null ||
      didCacheClearFreeSpace(deps.clearAttachmentCache !== undefined, cacheResult);

    if (freedLevel1) {
      if (deps.probeSpace === undefined || (await deps.probeSpace())) {
        return 1;
      }
    }
  }

  if (startLevel < 2) {
    const docs = await deps.replicaStore.listEntities("document");
    const coldDocs = docs.filter((doc) => !isPinnedDocument(doc));
    if (coldDocs.length > maxWarmDocs) {
      coldDocs.sort(compareColdDocsOldestFirst);
      const excessCount = coldDocs.length - maxWarmDocs;
      const toEvict = coldDocs.slice(0, excessCount);
      for (const doc of toEvict) {
        await deps.replicaStore.deleteByRoot("document", doc.entityId);
      }
      if (deps.probeSpace === undefined || (await deps.probeSpace())) {
        return 2;
      }
    }
  }

  return 3;
}

export async function requestPersistentStorage(): Promise<PersistentStorageStatus> {
  const storage =
    typeof navigator !== "undefined" && "storage" in navigator ? navigator.storage : undefined;
  if (storage === undefined) {
    return { persisted: false };
  }

  let persisted = false;
  if (typeof storage.persist === "function") {
    try {
      persisted = await storage.persist();
    } catch {
      // Fallback to storage.persisted() when persist() throws in restricted frames.
      persisted = false;
    }
  }
  if (!persisted && typeof storage.persisted === "function") {
    try {
      persisted = await storage.persisted();
    } catch {
      // Storage persistence query unavailable in restricted contexts.
      persisted = false;
    }
  }

  if (typeof storage.estimate === "function") {
    try {
      const estimate = await storage.estimate();
      const status: { persisted: boolean; usageBytes?: number; quotaBytes?: number } = {
        persisted,
      };
      if (typeof estimate.usage === "number") {
        status.usageBytes = estimate.usage;
      }
      if (typeof estimate.quota === "number") {
        status.quotaBytes = estimate.quota;
      }
      return status;
    } catch {
      // Storage quota estimation unavailable in this environment.
    }
  }

  return { persisted };
}
