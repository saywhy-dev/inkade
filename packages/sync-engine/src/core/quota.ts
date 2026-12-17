import type { LocalReplicaStore } from "../types/index.ts";
import {
  DEFAULT_MAX_WARM_DOCS,
  evictColdReplicaDocuments,
} from "./quota-eviction.ts";

export { DEFAULT_MAX_WARM_DOCS } from "./quota-eviction.ts";

export interface QuotaDegradationDeps {
  readonly replicaStore: LocalReplicaStore;
  readonly clearAttachmentCache?: (() => Promise<boolean | number | void>) | undefined;
  readonly maxWarmDocs?: number | undefined;
  readonly currentLevel?: 0 | 1 | 2 | 3 | undefined;
  readonly probeSpace?: (() => Promise<boolean>) | undefined;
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
  matcher: (obj: object) => boolean,
  visited = new Set<unknown>(),
): boolean {
  if (err === null || err === undefined || typeof err !== "object") {
    return false;
  }
  if (visited.has(err)) {
    return false;
  }
  visited.add(err);

  if (matcher(err)) {
    return true;
  }
  if ("inner" in err && matchesErrorTree(err.inner, matcher, visited)) {
    return true;
  }
  if ("cause" in err && matchesErrorTree(err.cause, matcher, visited)) {
    return true;
  }
  if ("failures" in err && Array.isArray(err.failures)) {
    for (const item of err.failures) {
      if (matchesErrorTree(item, matcher, visited)) {
        return true;
      }
    }
  }
  return false;
}

const QUOTA_ERROR_CODES = new Set<string | number>([
  22,
  1014,
  13,
  -28,
  "QuotaExceededError",
  "SQLITE_FULL",
  "ENOSPC",
  "ERR_SQLITE_FULL",
]);

const QUOTA_ERROR_MESSAGE_RE =
  /QuotaExceededError|NS_ERROR_DOM_QUOTA_REACHED|SQLITE_FULL|database or disk is full|no space left on device|disk full|ENOSPC/i;

export function isQuotaExceededError(err: unknown): boolean {
  return matchesErrorTree(err, (record) => {
    const name = "name" in record && typeof record.name === "string" ? record.name : "";
    if (QUOTA_ERROR_NAMES.has(name) || name === "QuotaExceeded") {
      return true;
    }
    if ("code" in record && (typeof record.code === "string" || typeof record.code === "number")) {
      if (QUOTA_ERROR_CODES.has(record.code)) {
        return true;
      }
    }
    if ("errno" in record && (typeof record.errno === "string" || typeof record.errno === "number")) {
      if (record.errno === 13 || record.errno === -28 || QUOTA_ERROR_CODES.has(record.errno)) {
        return true;
      }
    }
    const message =
      "message" in record && typeof record.message === "string" ? record.message : "";
    return QUOTA_ERROR_MESSAGE_RE.test(message);
  });
}

export function isReplicaCorruptionError(err: unknown): boolean {
  if (isQuotaExceededError(err)) {
    return false;
  }
  return matchesErrorTree(err, (record) => {
    const name = "name" in record && typeof record.name === "string" ? record.name : "";
    return REPLICA_CORRUPTION_ERROR_NAMES.has(name);
  });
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
 *   never touching Outbox tables.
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
    const eviction = await evictColdReplicaDocuments({
      replicaStore: deps.replicaStore,
      maxWarmDocs,
    });
    if (eviction.evictedDocumentIds.length > 0) {
      if (deps.probeSpace === undefined || (await deps.probeSpace())) {
        return 2;
      }
    }
  }

  return 3;
}
