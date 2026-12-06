import { useEffect, useState } from "react";
import { getActiveMobileSyncStores } from "../api/client.ts";
import {
  queryMobileOfflineSearch,
  type MobileOfflineSearchResult,
} from "../storage/sync-sqlite-store.ts";

/**
 * Queries the local SQLite FTS5 index (`SqliteFtsSearchIndex`) synchronously/locally with
 * 0ms network dependency so offline mobile search returns CJK, English, and camelCase hits.
 */
export function useOfflineSearch(query: string, limit = 15): {
  readonly results: readonly MobileOfflineSearchResult[];
  readonly searching: boolean;
} {
  const [state, setState] = useState<{
    readonly results: readonly MobileOfflineSearchResult[];
    readonly searching: boolean;
  }>({
    results: [],
    searching: false,
  });

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setState({ results: [], searching: false });
      return;
    }

    let cancelled = false;
    setState((prev) => ({ ...prev, searching: true }));

    void getActiveMobileSyncStores()
      .then((stores) => queryMobileOfflineSearch(stores, trimmed, { limit }))
      .then((hits) => {
        if (!cancelled) {
          setState({ results: hits, searching: false });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({ results: [], searching: false });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [query, limit]);

  return state;
}
