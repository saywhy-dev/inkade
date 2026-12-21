import type { QueryCacheNotifyEvent, QueryClient, QueryKey } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../query-keys.ts";

export const DEFAULT_QUERY_GC_TIME_MS = 5 * 60_000;
export const DOCUMENT_DETAIL_GC_TIME_MS = 2 * 60_000;
export const DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS = 20;

const DOCUMENT_DETAIL_PREFIX = inkadeQueryKeys.documentPrefix();

export interface BoundedDocumentDetailCacheOptions {
  readonly maxInactiveDocuments?: number | undefined;
}

export interface BoundedDocumentDetailCacheController {
  readonly unsubscribe: () => void;
  readonly getTrackedCount: () => number;
}

function isDocumentDetailQueryKey(queryKey: unknown): queryKey is QueryKey {
  if (!Array.isArray(queryKey) || queryKey.length !== DOCUMENT_DETAIL_PREFIX.length + 1) {
    return false;
  }
  for (let i = 0; i < DOCUMENT_DETAIL_PREFIX.length; i += 1) {
    if (queryKey[i] !== DOCUMENT_DETAIL_PREFIX[i]) {
      return false;
    }
  }
  const documentId: unknown = queryKey[DOCUMENT_DETAIL_PREFIX.length];
  return typeof documentId === "string" && documentId.length > 0;
}

function shouldCheckEviction(eventType: QueryCacheNotifyEvent["type"]): boolean {
  return eventType === "added" || eventType === "updated" || eventType === "observerRemoved";
}

/**
 * Installs a zero-DOM LRU cap over inactive single-document detail entries in a TanStack
 * `QueryClient`. Active queries (with observers or `fetchStatus === "fetching"`) and all
 * non-detail queries (lists, search, outline, revisions, spaces, etc.) are never evicted.
 */
export function createBoundedDocumentDetailCacheController(
  queryClient: QueryClient,
  options?: BoundedDocumentDetailCacheOptions,
): BoundedDocumentDetailCacheController {
  const rawMax = options?.maxInactiveDocuments ?? DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS;
  const maxInactiveDocuments = Math.max(0, Math.floor(rawMax));
  const lru = new Map<string, QueryKey>();
  const cache = queryClient.getQueryCache();
  let evicting = false;

  const touch = (queryHash: string, queryKey: QueryKey): void => {
    lru.delete(queryHash);
    lru.set(queryHash, queryKey);
  };

  const evictExcessInactive = (): void => {
    if (evicting) return;
    evicting = true;
    try {
      const inactiveKeys: QueryKey[] = [];
      const staleHashes: string[] = [];
      for (const [hash, key] of lru) {
        const query = cache.get(hash);
        if (!query) {
          staleHashes.push(hash);
          continue;
        }
        if (query.getObserversCount() === 0 && query.state.fetchStatus !== "fetching") {
          inactiveKeys.push(key);
        }
      }
      for (const hash of staleHashes) {
        lru.delete(hash);
      }
      const overflow = inactiveKeys.length - maxInactiveDocuments;
      for (let i = 0; i < overflow; i += 1) {
        const key = inactiveKeys[i];
        if (key) {
          queryClient.removeQueries({ queryKey: key, exact: true });
        }
      }
    } finally {
      evicting = false;
    }
  };

  for (const existing of cache.getAll()) {
    if (isDocumentDetailQueryKey(existing.queryKey)) {
      touch(existing.queryHash, existing.queryKey);
    }
  }
  evictExcessInactive();

  const unsubscribe = cache.subscribe((event) => {
    const { query } = event;
    const queryKey: unknown = query.queryKey;
    if (!isDocumentDetailQueryKey(queryKey)) {
      return;
    }
    if (event.type === "removed") {
      lru.delete(query.queryHash);
      return;
    }
    if (event.type === "observerAdded" || shouldCheckEviction(event.type)) {
      touch(query.queryHash, queryKey);
    }
    if (shouldCheckEviction(event.type)) {
      evictExcessInactive();
    }
  });

  return {
    unsubscribe: () => {
      unsubscribe();
      lru.clear();
    },
    getTrackedCount: () => lru.size,
  };
}

/**
 * Installs a bounded LRU cache for inactive document detail queries on `queryClient`.
 * Returns an unsubscribe function that detaches the listener and clears internal tracking.
 */
export function installBoundedDocumentDetailCache(
  queryClient: QueryClient,
  options?: BoundedDocumentDetailCacheOptions,
): () => void {
  return createBoundedDocumentDetailCacheController(queryClient, options).unsubscribe;
}
