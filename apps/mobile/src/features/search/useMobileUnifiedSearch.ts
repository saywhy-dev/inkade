import type { UnifiedSearchHitInput } from "@inkade/core";
import { useInkadeUnifiedSearch } from "@inkade/sdk/react";
import { useCallback, useMemo, useState } from "react";
import { getActiveMobileSyncStores } from "../../api/client.ts";
import { useDebouncedSearchQuery } from "../../lib/debounced-search-query.ts";
import { queryMobileOfflineSearch } from "../../storage/sync-sqlite-store.ts";
import {
  offlineSearchHitToUnifiedInput,
  resolveSearchFilterTarget,
  toMobileSearchResultItem,
  type MobileSearchResultItem,
  type SearchKindFilter,
} from "./search-helpers.ts";

export interface UseMobileUnifiedSearchInput {
  readonly query: string;
  readonly kindFilter: SearchKindFilter;
  readonly isConnected: boolean;
  readonly isOnline: boolean;
  readonly limit?: number | undefined;
}

export interface UseMobileUnifiedSearchResult {
  readonly results: readonly MobileSearchResultItem[];
  readonly isSearching: boolean;
  readonly hasSyncedDocs: boolean;
  readonly errorMessage: string | null;
}

/**
 * Fuses server `/api/v1/search` and local native SQLite FTS5 (`queryMobileOfflineSearch`)
 * via `@inkade/sdk/react` `useInkadeUnifiedSearch` + `@inkade/core` `mergeUnifiedSearchHits`.
 *
 * The query is debounced (`MOBILE_SEARCH_QUERY_DEBOUNCE_MS`) so a burst of keystrokes triggers a
 * single FTS5 lookup + remote request instead of one per character; clearing the input settles
 * immediately.
 */
export function useMobileUnifiedSearch({
  query,
  kindFilter,
  isConnected,
  isOnline,
  limit = 30,
}: UseMobileUnifiedSearchInput): UseMobileUnifiedSearchResult {
  const rawQuery = query.trim();
  const trimmedQuery = useDebouncedSearchQuery(query);
  const isDebouncing = rawQuery.length > 0 && trimmedQuery !== rawQuery;
  const [hasSyncedDocs, setHasSyncedDocs] = useState(true);

  const searchLocal = useCallback(
    async (
      q: string,
      ctx: { readonly limit?: number | undefined },
    ): Promise<readonly UnifiedSearchHitInput[]> => {
      const stores = await getActiveMobileSyncStores();
      const hits = await queryMobileOfflineSearch(stores, q, { limit: ctx.limit ?? limit });
      if (hits.length > 0) {
        setHasSyncedDocs(true);
      } else {
        const docs = await stores.replicaStore.listEntities("document");
        setHasSyncedDocs(docs.length > 0);
      }
      return hits.map(offlineSearchHitToUnifiedInput);
    },
    [limit],
  );

  const filterTarget = resolveSearchFilterTarget(kindFilter);
  const unified = useInkadeUnifiedSearch(
    {
      query: trimmedQuery,
      ...(filterTarget.entityType ? { entityType: filterTarget.entityType } : {}),
      kind: filterTarget.kind ?? "all",
      limit,
    },
    {
      enabled: trimmedQuery.length > 0,
      enableRemote: isConnected && isOnline,
      searchLocal,
    },
  );

  const results = useMemo(
    () => unified.items.map(toMobileSearchResultItem),
    [unified.items],
  );

  const isSearching =
    rawQuery.length > 0 &&
    results.length === 0 &&
    (isDebouncing || unified.isLocalLoading || (isOnline && unified.isRemoteLoading));

  const errorMessage =
    unified.isError && unified.error
      ? unified.error.message.trim() || "SQLite FTS"
      : null;

  return {
    results,
    isSearching,
    hasSyncedDocs,
    errorMessage,
  };
}
