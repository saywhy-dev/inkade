import { useEffect, useState } from "react";
import { getActiveMobileSyncStores } from "../api/client.ts";
import { useDebouncedSearchQuery } from "../lib/debounced-search-query.ts";
import {
  queryMobileOfflineSearch,
  type MobileOfflineSearchResult,
} from "../storage/sync-sqlite-store.ts";

/**
 * Queries the local SQLite FTS5 index (`SqliteFtsSearchIndex`) synchronously/locally with
 * 0ms network dependency so offline mobile search returns CJK, English, and camelCase hits.
 *
 * The query is debounced so each keystroke does not run its own FTS5 query plus up to `limit`
 * `replicaStore.getEntity` reads on the JS thread; clearing the input settles immediately.
 */
export function useOfflineSearch(query: string, limit = 15): {
  readonly results: readonly MobileOfflineSearchResult[];
  readonly searching: boolean;
  readonly hasSyncedDocs: boolean;
  readonly error: string | null;
} {
  const [state, setState] = useState<{
    readonly results: readonly MobileOfflineSearchResult[];
    readonly searching: boolean;
    readonly hasSyncedDocs: boolean;
    readonly error: string | null;
  }>({
    results: [],
    searching: false,
    hasSyncedDocs: true,
    error: null,
  });
  const debouncedQuery = useDebouncedSearchQuery(query);

  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setState({ results: [], searching: false, hasSyncedDocs: true, error: null });
      return;
    }

    let cancelled = false;
    setState((prev) => ({ ...prev, searching: true, error: null }));

    void getActiveMobileSyncStores()
      .then(async (stores) => {
        const hits = await queryMobileOfflineSearch(stores, trimmed, { limit });
        if (hits.length > 0) {
          return { hits, hasSyncedDocs: true };
        }
        const docs = await stores.replicaStore.listEntities("document");
        return { hits, hasSyncedDocs: docs.length > 0 };
      })
      .then(({ hits, hasSyncedDocs }) => {
        if (!cancelled) {
          setState({ results: hits, searching: false, hasSyncedDocs, error: null });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const message = err instanceof Error && err.message.trim() ? err.message.trim() : "SQLite FTS";
          setState({ results: [], searching: false, hasSyncedDocs: true, error: message });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, limit]);

  return state;
}
