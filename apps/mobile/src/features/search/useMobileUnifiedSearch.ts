import { CORE_ENTITY_TYPES, type ProjectId, type SpaceId, SEMANTIC_SEARCH_MODES } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInstantHybridSearch,
  useOptionalSyncEngine,
  type InstantSearchLocalStores,
} from "@inkade/client-runtime";
import { useCallback, useMemo } from "react";
import { getActiveMobileSyncStores } from "../../api/client.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import {
  resolveSearchFilterTarget,
  toMobileSearchResultItem,
  type MobileSearchResultItem,
  type SearchKindFilter,
} from "./search-helpers.ts";

export interface UseMobileUnifiedSearchInput {
  readonly query: string;
  readonly kindFilter: SearchKindFilter;
  readonly spaceId?: SpaceId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly pinnedDocIds?: ReadonlySet<string> | undefined;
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
 * Two-phase instant search hook on Mobile backed by `@inkade/sdk/react` `useInstantHybridSearch`:
 * - Phase 1 immediately executes single-SQL `searchIndex.searchEnriched` + local task/project
 *   lookup (0ms debounce, zero N+1 `getEntity`), and uses O(1) `hasAnyEntities` on empty hits.
 * - Phase 2 debounces remote `/api/v1/search` (`remoteMode: "keyword"`) with `AbortSignal`
 *   isolation and merges hits smoothly without wiping local Phase 1 results.
 */
export function useMobileUnifiedSearch({
  query,
  kindFilter,
  spaceId,
  projectId,
  tag,
  pinnedOnly = false,
  pinnedDocIds,
  isConnected,
  isOnline,
  limit = 30,
}: UseMobileUnifiedSearchInput): UseMobileUnifiedSearchResult {
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const rawQuery = query.trim();
  const contextReplicaStore = syncCtx?.replicaStore ?? null;

  const resolveLocalStores = useCallback(async (): Promise<InstantSearchLocalStores> => {
    const stores = await getActiveMobileSyncStores();
    return {
      searchIndex: stores.searchIndex,
      replicaStore: stores.replicaStore,
      ...(contextReplicaStore && contextReplicaStore !== stores.replicaStore
        ? { extraReplicaStores: [contextReplicaStore] }
        : {}),
    };
  }, [contextReplicaStore]);

  const filterTarget = resolveSearchFilterTarget(kindFilter);
  const normalizedTag = tag?.trim() || undefined;
  const instant = useInstantHybridSearch(
    {
      query: rawQuery,
      ...(filterTarget.entityType ? { entityType: filterTarget.entityType } : {}),
      ...(spaceId ? { spaceId } : {}),
      ...(projectId ? { projectId } : {}),
      ...(normalizedTag ? { tag: normalizedTag } : {}),
      kind: filterTarget.kind ?? "all",
      limit,
    },
    {
      enabled: rawQuery.length > 0,
      remoteMode: SEMANTIC_SEARCH_MODES.byKey.Keyword,
      debounceMs: 150,
      enableRemote: isConnected && isOnline,
      isOnline,
      resolveLocalStores,
    },
  );

  const results = useMemo(() => {
    const mapped = instant.items.map(toMobileSearchResultItem);
    if (!pinnedOnly) return mapped;
    return mapped.filter(
      (item) =>
        item.entityType === CORE_ENTITY_TYPES.byKey.Document &&
        Boolean(pinnedDocIds?.has(item.entityId)),
    );
  }, [instant.items, pinnedDocIds, pinnedOnly]);

  const isSearching =
    rawQuery.length > 0 &&
    results.length === 0 &&
    (instant.isLocalLoading || (isConnected && isOnline && instant.isRemoteLoading));

  const errorMessage =
    instant.isError && instant.error ? formatErrorMessage(instant.error, t) : null;

  return {
    results,
    isSearching,
    hasSyncedDocs: instant.hasSyncedEntities,
    errorMessage,
  };
}
