import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DocumentKind,
  OpenEntityType,
  ProjectId,
  SearchHit,
  SpaceId,
  UnifiedSearchHitInput,
  UnifiedSearchResultItem,
} from "@inkade/core";
import { mergeUnifiedSearchHits, SEMANTIC_SEARCH_MODES } from "@inkade/core/pure";
import type {
  LocalReplicaStore,
  SyncEngineState,
  SyncSearchIndex,
} from "@inkade/sync-engine";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { InkadeClient } from "../../client.ts";
import { inkadeQueryKeys, type UnifiedSearchQueryFilter } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  useOptionalSyncEngine,
  useSyncEngineSelector,
  type SyncEngineContextValue,
} from "../sync-provider.tsx";
import { applyBaseOptions, type BaseQueryOptions } from "./query-helpers.ts";
import {
  attachMatchSourceToMergedItems,
  buildActiveSearchIdentity,
  buildLocalSearchIdentity,
  createAbortError,
  createLinkedController,
  EMPTY_LOCAL_HITS,
  EMPTY_REMOTE_HITS,
  fallbackErrorByRemoteError,
  isAbortError,
  runLocalSearchQuery,
  runRemoteSearchQuery,
  type InstantHybridRemoteHit,
  type InstantHybridRemoteMode,
  type InstantHybridSearchResultItem,
  type InstantSearchLocalStores,
  type LocalSearchOutcome,
  type LocalUnifiedSearchFn,
  type RemoteSearchOutcome,
} from "./unified-search-executors.ts";

export type {
  InstantHybridRemoteHit,
  InstantHybridRemoteMode,
  InstantHybridSearchResultItem,
  InstantSearchLocalStores,
  LocalUnifiedSearchFn,
} from "./unified-search-executors.ts";

export interface UseInkadeUnifiedSearchParams {
  readonly query: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly matchingSpaceIds?: ReadonlySet<SpaceId> | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly entityType?: OpenEntityType | undefined;
  readonly kind?: DocumentKind | "all" | undefined;
  readonly tag?: string | undefined;
  readonly limit?: number | undefined;
}

export type UseInstantHybridSearchParams = UseInkadeUnifiedSearchParams;

export interface UseInkadeUnifiedSearchOptions extends BaseQueryOptions {
  readonly minQueryLength?: number | undefined;
  readonly searchLocal?: LocalUnifiedSearchFn | undefined;
  readonly enableRemote?: boolean | undefined;
}

export interface UseInstantHybridSearchOptions extends UseInkadeUnifiedSearchOptions {
  readonly remoteMode?: InstantHybridRemoteMode | undefined;
  readonly debounceMs?: number | undefined;
  readonly isOnline?: boolean | undefined;
  readonly searchIndex?: SyncSearchIndex | null | undefined;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly resolveLocalStores?: (() => Promise<InstantSearchLocalStores | null>) | undefined;
  readonly checkHasSyncedEntities?: boolean | undefined;
  readonly onSemanticFallback?: ((error: unknown, activeSearchIdentity: string) => void) | undefined;
  readonly onRemoteError?: ((error: unknown, activeSearchIdentity: string) => void) | undefined;
}

export interface UseInkadeUnifiedSearchResult {
  readonly items: readonly UnifiedSearchResultItem[];
  readonly localHits: readonly UnifiedSearchHitInput[];
  readonly remoteHits: readonly SearchHit[];
  readonly isLocalLoading: boolean;
  readonly isRemoteLoading: boolean;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
  readonly refetch: () => Promise<void>;
}

export interface UseInstantHybridSearchResult extends UseInkadeUnifiedSearchResult {
  readonly items: readonly InstantHybridSearchResultItem[];
  readonly remoteHits: readonly InstantHybridRemoteHit[];
  readonly semanticFallbackError: unknown;
  readonly hasSyncedEntities: boolean;
  readonly activeSearchIdentity: string;
}

const DEFAULT_REMOTE_DEBOUNCE_MS = 150;
const selectSyncOnline = (state: SyncEngineState | null): boolean => state?.online ?? true;

function useDebouncedRemoteTarget(args: {
  readonly queryClient: ReturnType<typeof useQueryClient>;
  readonly remoteEnabled: boolean;
  readonly activeSearchIdentity: string;
  readonly keyFilter: UnifiedSearchQueryFilter;
  readonly remoteMode: InstantHybridRemoteMode;
  readonly debounceMs: number;
  readonly cancelInFlight: () => void;
}): {
  readonly debouncedIdentity: string;
  readonly debouncedFilter: UnifiedSearchQueryFilter;
  readonly debouncedMode: InstantHybridRemoteMode;
  readonly flushNow: () => void;
} {
  const {
    queryClient,
    remoteEnabled,
    activeSearchIdentity,
    keyFilter,
    remoteMode,
    debounceMs,
    cancelInFlight,
  } = args;

  const [settled, setSettled] = useState<{
    readonly identity: string;
    readonly filter: UnifiedSearchQueryFilter;
    readonly mode: InstantHybridRemoteMode;
  } | null>(() =>
    remoteEnabled && debounceMs === 0
      ? { identity: activeSearchIdentity, filter: keyFilter, mode: remoteMode }
      : null,
  );

  const remoteQueryKeyForCleanup = useMemo(
    () => [...inkadeQueryKeys.unifiedSearch(keyFilter), "remote", remoteMode],
    [keyFilter, remoteMode],
  );

  useEffect(() => {
    if (!remoteEnabled || !activeSearchIdentity) {
      setSettled(null);
      return;
    }
    if (debounceMs === 0) {
      setSettled({ identity: activeSearchIdentity, filter: keyFilter, mode: remoteMode });
      return () => {
        cancelInFlight();
        void queryClient
          .cancelQueries({ queryKey: remoteQueryKeyForCleanup })
          .catch(() => { /* best-effort cancel on superseded search identity */ });
      };
    }

    const timer = setTimeout(() => {
      setSettled({ identity: activeSearchIdentity, filter: keyFilter, mode: remoteMode });
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      cancelInFlight();
      void queryClient
        .cancelQueries({ queryKey: remoteQueryKeyForCleanup })
        .catch(() => { /* best-effort cancel on superseded search identity */ });
    };
  }, [
    activeSearchIdentity,
    cancelInFlight,
    debounceMs,
    keyFilter,
    queryClient,
    remoteEnabled,
    remoteMode,
    remoteQueryKeyForCleanup,
  ]);

  const flushNow = useCallback(() => {
    if (remoteEnabled && activeSearchIdentity) {
      setSettled({ identity: activeSearchIdentity, filter: keyFilter, mode: remoteMode });
    }
  }, [activeSearchIdentity, keyFilter, remoteEnabled, remoteMode]);

  if (remoteEnabled && debounceMs === 0 && activeSearchIdentity) {
    return {
      debouncedIdentity: activeSearchIdentity,
      debouncedFilter: keyFilter,
      debouncedMode: remoteMode,
      flushNow,
    };
  }
  if (!remoteEnabled || !activeSearchIdentity || !settled || settled.identity !== activeSearchIdentity) {
    return {
      debouncedIdentity: "",
      debouncedFilter: keyFilter,
      debouncedMode: remoteMode,
      flushNow,
    };
  }
  return {
    debouncedIdentity: settled.identity,
    debouncedFilter: settled.filter,
    debouncedMode: settled.mode,
    flushNow,
  };
}

function useNormalizedInstantSearchInput(
  params: UseInstantHybridSearchParams,
  options: UseInstantHybridSearchOptions | undefined,
): {
  readonly trimmedQuery: string;
  readonly isActive: boolean;
  readonly remoteMode: InstantHybridRemoteMode;
  readonly debounceMs: number;
  readonly keyFilter: UnifiedSearchQueryFilter;
  readonly localSearchIdentity: string;
  readonly activeSearchIdentity: string;
} {
  const trimmedQuery = params.query.trim();
  const minQueryLength = Math.max(1, options?.minQueryLength ?? 1);
  const kindFilter = params.kind && params.kind !== "all" ? params.kind : undefined;
  const spaceIdFilter = params.spaceId ?? undefined;
  const projectIdFilter = params.projectId ?? undefined;
  const entityTypeFilter = params.entityType;
  const tagFilter = params.tag?.trim() || undefined;
  const limitFilter = params.limit;
  const isActive = (options?.enabled ?? true) && trimmedQuery.length >= minQueryLength;
  const remoteMode: InstantHybridRemoteMode = options?.remoteMode ?? "keyword";
  const debounceMs = Math.max(0, options?.debounceMs ?? DEFAULT_REMOTE_DEBOUNCE_MS);

  const keyFilter = useMemo<UnifiedSearchQueryFilter>(
    () => ({
      query: trimmedQuery,
      ...(spaceIdFilter ? { spaceId: spaceIdFilter } : {}),
      ...(projectIdFilter ? { projectId: projectIdFilter } : {}),
      ...(entityTypeFilter ? { entityType: entityTypeFilter } : {}),
      ...(kindFilter ? { kind: kindFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(limitFilter !== undefined ? { limit: limitFilter } : {}),
    }),
    [entityTypeFilter, kindFilter, limitFilter, projectIdFilter, spaceIdFilter, tagFilter, trimmedQuery],
  );

  const localSearchIdentity = useMemo(
    () => (isActive ? buildLocalSearchIdentity(keyFilter) : ""),
    [isActive, keyFilter],
  );
  const activeSearchIdentity = useMemo(
    () => (isActive ? buildActiveSearchIdentity(remoteMode, keyFilter) : ""),
    [isActive, keyFilter, remoteMode],
  );

  return {
    trimmedQuery,
    isActive,
    remoteMode,
    debounceMs,
    keyFilter,
    localSearchIdentity,
    activeSearchIdentity,
  };
}

function resolveSemanticFallbackError(
  isRemoteActive: boolean,
  activeRemoteData: RemoteSearchOutcome | null,
  activeRemoteError: Error | null,
  remoteMode: InstantHybridRemoteMode,
): unknown {
  if (!isRemoteActive) return null;
  if (activeRemoteData?.semanticFallbackError) {
    return activeRemoteData.semanticFallbackError;
  }
  if (activeRemoteError && (remoteMode === SEMANTIC_SEARCH_MODES.byKey.Hybrid || remoteMode === SEMANTIC_SEARCH_MODES.byKey.Semantic)) {
    return fallbackErrorByRemoteError.get(activeRemoteError) ?? activeRemoteError;
  }
  return null;
}

function useSearchNotificationDedup(args: {
  readonly activeSearchIdentity: string;
  readonly semanticFallbackError: unknown;
  readonly activeRemoteError: Error | null;
  readonly onSemanticFallback: ((error: unknown, activeSearchIdentity: string) => void) | undefined;
  readonly onRemoteError: ((error: unknown, activeSearchIdentity: string) => void) | undefined;
}): void {
  const {
    activeSearchIdentity,
    semanticFallbackError,
    activeRemoteError,
    onSemanticFallback,
    onRemoteError,
  } = args;
  const onSemanticFallbackRef = useRef(onSemanticFallback);
  const onRemoteErrorRef = useRef(onRemoteError);
  const lastObservedIdentityRef = useRef(activeSearchIdentity);
  const notifiedFallbackIdentityRef = useRef<string | null>(null);
  const notifiedErrorIdentityRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    onSemanticFallbackRef.current = onSemanticFallback;
    onRemoteErrorRef.current = onRemoteError;
  }, [onRemoteError, onSemanticFallback]);

  useEffect(() => {
    if (lastObservedIdentityRef.current !== activeSearchIdentity) {
      lastObservedIdentityRef.current = activeSearchIdentity;
      notifiedFallbackIdentityRef.current = null;
      notifiedErrorIdentityRef.current = null;
    }
    if (!activeSearchIdentity) return;

    if (semanticFallbackError !== null && notifiedFallbackIdentityRef.current !== activeSearchIdentity) {
      notifiedFallbackIdentityRef.current = activeSearchIdentity;
      onSemanticFallbackRef.current?.(semanticFallbackError, activeSearchIdentity);
    }
    if (activeRemoteError !== null && notifiedErrorIdentityRef.current !== activeSearchIdentity) {
      notifiedErrorIdentityRef.current = activeSearchIdentity;
      onRemoteErrorRef.current?.(activeRemoteError, activeSearchIdentity);
    }
  }, [activeRemoteError, activeSearchIdentity, semanticFallbackError]);
}

function useRemoteSearchPhase(args: {
  readonly isActive: boolean;
  readonly activeSearchIdentity: string;
  readonly keyFilter: UnifiedSearchQueryFilter;
  readonly remoteMode: InstantHybridRemoteMode;
  readonly debounceMs: number;
  readonly client: InkadeClient | null;
  readonly syncCtx: SyncEngineContextValue | null;
  readonly hasLocalSource: boolean;
  readonly options: UseInstantHybridSearchOptions | undefined;
}) {
  const {
    isActive,
    activeSearchIdentity,
    keyFilter,
    remoteMode,
    debounceMs,
    client,
    syncCtx,
    hasLocalSource,
    options,
  } = args;
  const queryClient = useQueryClient();
  const syncOnline = useSyncEngineSelector(selectSyncOnline);
  const isOnline = options?.isOnline ?? syncOnline;
  const remoteEnabled = isActive && (options?.enableRemote ?? true) && Boolean(client) && isOnline;

  const inFlightAbortRef = useRef<AbortController | null>(null);
  const activeIdentityRef = useRef(activeSearchIdentity);
  useLayoutEffect(() => {
    activeIdentityRef.current = activeSearchIdentity;
  }, [activeSearchIdentity]);

  const isIdentityCurrent = useCallback(
    (requestIdentity: string): boolean => activeIdentityRef.current === requestIdentity,
    [],
  );
  const cancelInFlight = useCallback(() => {
    inFlightAbortRef.current?.abort(createAbortError());
  }, []);

  const {
    debouncedIdentity,
    debouncedFilter,
    debouncedMode,
    flushNow,
  } = useDebouncedRemoteTarget({
    queryClient,
    remoteEnabled,
    activeSearchIdentity,
    keyFilter,
    remoteMode,
    debounceMs,
    cancelInFlight,
  });

  const isRemoteActive = remoteEnabled && debouncedIdentity === activeSearchIdentity;
  const remoteQueryKey = useMemo(
    () => [...inkadeQueryKeys.unifiedSearch(debouncedFilter), "remote", debouncedMode],
    [debouncedFilter, debouncedMode],
  );

  const remoteQuery = useQuery<RemoteSearchOutcome, Error>({
    queryKey: remoteQueryKey,
    queryFn: async ({ signal }) => {
      const { controller, cleanup } = createLinkedController(signal);
      inFlightAbortRef.current = controller;
      try {
        return await runRemoteSearchQuery({
          identity: debouncedIdentity,
          client,
          syncCtx,
          hasLocalSource,
          remoteMode: debouncedMode,
          filter: debouncedFilter,
          signal: controller.signal,
          isIdentityCurrent,
        });
      } finally {
        cleanup();
        if (inFlightAbortRef.current === controller) {
          inFlightAbortRef.current = null;
        }
      }
    },
    retry: false,
    ...applyBaseOptions(options, isRemoteActive),
  });

  const activeRemoteData =
    isRemoteActive && remoteQuery.data?.identity === activeSearchIdentity ? remoteQuery.data : null;
  const activeRemoteError =
    isRemoteActive && remoteQuery.error && !isAbortError(remoteQuery.error, undefined)
      ? remoteQuery.error
      : null;
  const isRemoteDebouncing = remoteEnabled && debouncedIdentity !== activeSearchIdentity;
  const isRemoteLoading =
    remoteEnabled && (isRemoteDebouncing || remoteQuery.isLoading || remoteQuery.isFetching);

  return {
    remoteEnabled,
    isRemoteActive,
    isRemoteLoading,
    activeRemoteData,
    remoteHits: activeRemoteData?.hits ?? EMPTY_REMOTE_HITS,
    activeRemoteError,
    isRemoteError: isRemoteActive && remoteQuery.isError,
    semanticFallbackError: resolveSemanticFallbackError(
      isRemoteActive,
      activeRemoteData,
      activeRemoteError,
      remoteMode,
    ),
    flushNow,
    refetchRemote: () => remoteQuery.refetch(),
  };
}

function useLocalSearchPhase(args: {
  readonly isActive: boolean;
  readonly localSearchIdentity: string;
  readonly keyFilter: UnifiedSearchQueryFilter;
  readonly syncCtx: SyncEngineContextValue | null;
  readonly options: UseInstantHybridSearchOptions | undefined;
}) {
  const { isActive, localSearchIdentity, keyFilter, syncCtx, options } = args;
  const replicaStore =
    options?.replicaStore !== undefined ? options.replicaStore : (syncCtx?.replicaStore ?? null);
  const searchIndex = options?.searchIndex ?? null;
  const resolveLocalStores = options?.resolveLocalStores;
  const searchLocal = options?.searchLocal;
  const checkHasSyncedEntities = options?.checkHasSyncedEntities ?? true;
  const hasLocalSource = Boolean(searchLocal || searchIndex || replicaStore || resolveLocalStores);

  const localQueryKey = useMemo(
    () => [...inkadeQueryKeys.unifiedSearch(keyFilter), "local"],
    [keyFilter],
  );

  const localQuery = useQuery<LocalSearchOutcome, Error>({
    queryKey: localQueryKey,
    queryFn: ({ signal }) =>
      runLocalSearchQuery({
        identity: localSearchIdentity,
        searchLocal,
        resolveLocalStores,
        searchIndex,
        replicaStore,
        filter: keyFilter,
        checkHasSyncedEntities,
        signal,
      }),
    retry: false,
    ...applyBaseOptions(options, isActive && hasLocalSource),
  });

  const activeLocalData =
    isActive && localQuery.data?.identity === localSearchIdentity ? localQuery.data : null;

  return {
    hasLocalSource,
    localHits: activeLocalData?.hits ?? EMPTY_LOCAL_HITS,
    hasSyncedEntities:
      !isActive || activeLocalData === null ? true : activeLocalData.hasSyncedEntities,
    isLocalLoading:
      isActive && hasLocalSource && (localQuery.isLoading || (activeLocalData === null && localQuery.isFetching)),
    isLocalFetching: isActive && hasLocalSource && localQuery.isFetching,
    localError: isActive ? localQuery.error : null,
    isLocalError: isActive && localQuery.isError,
    refetchLocal: () => localQuery.refetch(),
  };
}

/**
 * Isomorphic two-phase instant hybrid search hook shared across Web Command Palette and Mobile Search:
 * - Phase 1 runs immediately (0ms debounce) against single-SQL `searchIndex.searchEnriched(...)` + local tasks/projects.
 * - Phase 2 debounces remote `/api/v1/search` (`keyword`) or `/api/v1/search/semantic` (`hybrid`/`semantic`)
 *   with `AbortSignal` cancellation, merging smoothly via `@inkade/core` `mergeUnifiedSearchHits` without wiping local hits,
 *   isolating stale `activeSearchIdentity` responses/errors, and deduplicating degraded fallback callbacks.
 */
export function useInstantHybridSearch(
  params: UseInstantHybridSearchParams,
  options?: UseInstantHybridSearchOptions,
): UseInstantHybridSearchResult {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const input = useNormalizedInstantSearchInput(params, options);

  const local = useLocalSearchPhase({
    isActive: input.isActive,
    localSearchIdentity: input.localSearchIdentity,
    keyFilter: input.keyFilter,
    syncCtx,
    options,
  });

  const remote = useRemoteSearchPhase({
    isActive: input.isActive,
    activeSearchIdentity: input.activeSearchIdentity,
    keyFilter: input.keyFilter,
    remoteMode: input.remoteMode,
    debounceMs: input.debounceMs,
    client: sdkCtx?.client ?? null,
    syncCtx,
    hasLocalSource: local.hasLocalSource,
    options,
  });

  const items = useMemo<readonly InstantHybridSearchResultItem[]>(() => {
    if (!input.isActive) return [];
    const merged = mergeUnifiedSearchHits({
      localHits: local.localHits,
      remoteHits: remote.remoteHits,
      query: input.trimmedQuery,
      entityTypeFilter: params.entityType ?? "all",
      kindFilter: params.kind ?? "all",
      projectIdFilter: params.projectId ?? null,
      spaceIdFilter: params.spaceId ?? null,
      matchingSpaceIds: params.matchingSpaceIds ?? null,
      limit: params.limit,
    });
    return attachMatchSourceToMergedItems(
      merged,
      remote.remoteHits,
      input.remoteMode,
      input.trimmedQuery,
    );
  }, [
    input.isActive,
    input.remoteMode,
    input.trimmedQuery,
    local.localHits,
    params.entityType,
    params.kind,
    params.limit,
    params.matchingSpaceIds,
    params.projectId,
    params.spaceId,
    remote.remoteHits,
  ]);

  useSearchNotificationDedup({
    activeSearchIdentity: input.activeSearchIdentity,
    semanticFallbackError: remote.semanticFallbackError,
    activeRemoteError: remote.activeRemoteError,
    onSemanticFallback: options?.onSemanticFallback,
    onRemoteError: options?.onRemoteError,
  });

  const error = remote.activeRemoteError ?? local.localError ?? null;
  const isError = Boolean(error) && items.length === 0 && (remote.isRemoteError || local.isLocalError);
  const { isActive } = input;
  const { hasLocalSource, refetchLocal } = local;
  const { remoteEnabled, flushNow, refetchRemote } = remote;

  const refetch = useCallback(async () => {
    flushNow();
    await Promise.all([
      hasLocalSource && isActive ? refetchLocal() : Promise.resolve(),
      remoteEnabled ? refetchRemote() : Promise.resolve(),
    ]);
  }, [flushNow, hasLocalSource, isActive, refetchLocal, refetchRemote, remoteEnabled]);

  return {
    items,
    localHits: local.localHits,
    remoteHits: remote.remoteHits,
    isLocalLoading: local.isLocalLoading,
    isRemoteLoading: remote.isRemoteLoading,
    isFetching: local.isLocalFetching || remote.isRemoteLoading,
    isError,
    error,
    semanticFallbackError: remote.semanticFallbackError,
    hasSyncedEntities: local.hasSyncedEntities,
    activeSearchIdentity: input.activeSearchIdentity,
    refetch,
  };
}

/**
 * Unified cross-platform search hook fusing remote `/api/v1/search` results with optional
 * first-frame/offline local FTS (`searchLocal`) or replica fallback via `@inkade/core`
 * `mergeUnifiedSearchHits`.
 */
export function useInkadeUnifiedSearch(
  params: UseInkadeUnifiedSearchParams,
  options?: UseInkadeUnifiedSearchOptions,
): UseInkadeUnifiedSearchResult {
  return useInstantHybridSearch(params, {
    ...options,
    remoteMode: SEMANTIC_SEARCH_MODES.byKey.Keyword,
    debounceMs: 0,
  });
}
