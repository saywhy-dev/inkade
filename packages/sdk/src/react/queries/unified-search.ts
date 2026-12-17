import { useQuery } from "@tanstack/react-query";
import {
  mergeUnifiedSearchHits,
  type DocumentKind,
  type OpenEntityType,
  type ProjectId,
  type SearchHit,
  type SpaceId,
  type UnifiedSearchHitInput,
  type UnifiedSearchResultItem,
} from "@inkade/core";
import type { LocalReplicaStore, SyncEngineState } from "@inkade/sync-engine";
import { useCallback, useMemo } from "react";
import type { InkadeClient } from "../../client.ts";
import { inkadeQueryKeys, type UnifiedSearchQueryFilter } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { isOfflineOrNetworkFailure } from "../replica/replica-fallback.ts";
import { readReplicaDocuments } from "../replica/replica-readers.ts";
import { readReplicaTasks } from "../replica/replica-tasks.ts";
import {
  useOptionalSyncEngine,
  useSyncEngineSelector,
  type SyncEngineContextValue,
} from "../sync-provider.tsx";
import { applyBaseOptions, type BaseQueryOptions } from "./query-helpers.ts";

export type LocalUnifiedSearchFn = (
  query: string,
  context: {
    readonly entityType?: OpenEntityType | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly spaceId?: SpaceId | undefined;
    readonly tag?: string | undefined;
    readonly limit?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  },
) => Promise<readonly UnifiedSearchHitInput[]> | readonly UnifiedSearchHitInput[];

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

export interface UseInkadeUnifiedSearchOptions extends BaseQueryOptions {
  readonly minQueryLength?: number | undefined;
  readonly searchLocal?: LocalUnifiedSearchFn | undefined;
  readonly enableRemote?: boolean | undefined;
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

const EMPTY_LOCAL_HITS: readonly UnifiedSearchHitInput[] = [];
const EMPTY_REMOTE_HITS: readonly SearchHit[] = [];
const selectSyncOnline = (state: SyncEngineState | null): boolean => state?.online ?? true;

async function runLocalSearchQuery(args: {
  readonly searchLocal: LocalUnifiedSearchFn | undefined;
  readonly replicaStore: LocalReplicaStore | null;
  readonly filter: UnifiedSearchQueryFilter;
  readonly signal: AbortSignal | undefined;
}): Promise<readonly UnifiedSearchHitInput[]> {
  const { searchLocal, replicaStore, filter, signal } = args;
  if (searchLocal) {
    return searchLocal(filter.query, {
      entityType: filter.entityType,
      projectId: filter.projectId,
      kind: filter.kind,
      spaceId: filter.spaceId,
      tag: filter.tag,
      limit: filter.limit,
      signal,
    });
  }
  if (!replicaStore) return EMPTY_LOCAL_HITS;

  const includeDocs =
    (filter.entityType === undefined || filter.entityType === "document") &&
    !filter.projectId;
  const includeTasks =
    (filter.entityType === undefined || filter.entityType === "task") &&
    !filter.kind;

  const [docs, tasks] = await Promise.all([
    includeDocs
      ? readReplicaDocuments(replicaStore, {
          q: filter.query,
          ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
          ...(filter.kind ? { kind: filter.kind } : {}),
          ...(filter.tag ? { tag: filter.tag } : {}),
          ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
        })
      : Promise.resolve([]),
    includeTasks
      ? readReplicaTasks(replicaStore, {
          q: filter.query,
          ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
          ...(filter.projectId ? { projectId: filter.projectId } : {}),
          ...(filter.tag ? { tag: filter.tag } : {}),
          ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
        }).then((list) => list ?? [])
      : Promise.resolve([]),
  ]);

  const docHits: UnifiedSearchHitInput[] = docs.map((doc) => ({
    entityType: "document",
    entityId: doc.id,
    documentId: doc.id,
    title: doc.title,
    kind: doc.kind,
    excerpt: doc.excerpt,
    spaceId: doc.spaceId,
    tags: doc.tags,
    updatedAt: doc.updatedAt,
    score: 1,
  }));
  const taskHits: UnifiedSearchHitInput[] = tasks.map((task) => ({
    entityType: "task",
    entityId: task.id,
    projectId: task.projectId,
    title: task.title,
    excerpt: task.descriptionText,
    spaceId: task.spaceId,
    tags: task.tags,
    updatedAt: task.updatedAt,
    score: 1,
  }));
  return [...docHits, ...taskHits];
}

async function runRemoteSearchQuery(args: {
  readonly client: InkadeClient | null;
  readonly syncCtx: SyncEngineContextValue | null;
  readonly hasLocalSource: boolean;
  readonly filter: UnifiedSearchQueryFilter;
  readonly signal: AbortSignal | undefined;
}): Promise<readonly SearchHit[]> {
  const { client, syncCtx, hasLocalSource, filter, signal } = args;
  if (!client) return EMPTY_REMOTE_HITS;
  try {
    return await client.search.query(
      {
        q: filter.query,
        ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.entityType ? { entityType: filter.entityType } : {}),
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.tag ? { tag: filter.tag } : {}),
        ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
      },
      { signal },
    );
  } catch (err) {
    if (hasLocalSource && isOfflineOrNetworkFailure(err, syncCtx?.engine ?? null)) {
      return EMPTY_REMOTE_HITS;
    }
    throw err;
  }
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
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  const replicaStore = syncCtx?.replicaStore ?? null;

  const trimmedQuery = params.query.trim();
  const minQueryLength = Math.max(1, options?.minQueryLength ?? 1);
  const kindFilter = params.kind && params.kind !== "all" ? params.kind : undefined;
  const spaceIdFilter = params.spaceId ?? undefined;
  const projectIdFilter = params.projectId ?? undefined;
  const entityTypeFilter = params.entityType;
  const tagFilter = params.tag?.trim() || undefined;
  const isActive = (options?.enabled ?? true) && trimmedQuery.length >= minQueryLength;

  const keyFilter = useMemo<UnifiedSearchQueryFilter>(
    () => ({
      query: trimmedQuery,
      ...(spaceIdFilter ? { spaceId: spaceIdFilter } : {}),
      ...(projectIdFilter ? { projectId: projectIdFilter } : {}),
      ...(entityTypeFilter ? { entityType: entityTypeFilter } : {}),
      ...(kindFilter ? { kind: kindFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(params.limit !== undefined ? { limit: params.limit } : {}),
    }),
    [entityTypeFilter, kindFilter, params.limit, projectIdFilter, spaceIdFilter, tagFilter, trimmedQuery],
  );

  const searchLocal = options?.searchLocal;
  const hasLocalSource = Boolean(searchLocal || replicaStore);
  const localQuery = useQuery<readonly UnifiedSearchHitInput[], Error>({
    queryKey: [...inkadeQueryKeys.unifiedSearch(keyFilter), "local"],
    queryFn: ({ signal }) =>
      runLocalSearchQuery({ searchLocal, replicaStore, filter: keyFilter, signal }),
    ...applyBaseOptions(options, isActive && hasLocalSource),
  });

  const isOnline = useSyncEngineSelector(selectSyncOnline);
  const remoteEnabled = isActive && (options?.enableRemote ?? true) && Boolean(client) && isOnline;
  const remoteQuery = useQuery<readonly SearchHit[], Error>({
    queryKey: inkadeQueryKeys.unifiedSearch(keyFilter),
    queryFn: ({ signal }) =>
      runRemoteSearchQuery({ client, syncCtx, hasLocalSource, filter: keyFilter, signal }),
    ...applyBaseOptions(options, remoteEnabled),
  });

  const localHits = localQuery.data ?? EMPTY_LOCAL_HITS;
  const remoteHits = remoteQuery.data ?? EMPTY_REMOTE_HITS;
  const items = useMemo(() => {
    if (!isActive) return [];
    return mergeUnifiedSearchHits({
      localHits,
      remoteHits,
      query: trimmedQuery,
      entityTypeFilter: params.entityType ?? "all",
      kindFilter: params.kind ?? "all",
      projectIdFilter: params.projectId ?? null,
      spaceIdFilter: params.spaceId ?? null,
      matchingSpaceIds: params.matchingSpaceIds ?? null,
      limit: params.limit,
    });
  }, [
    isActive,
    localHits,
    params.entityType,
    params.kind,
    params.limit,
    params.matchingSpaceIds,
    params.projectId,
    params.spaceId,
    remoteHits,
    trimmedQuery,
  ]);

  const refetch = useCallback(async () => {
    await Promise.all([
      hasLocalSource && isActive ? localQuery.refetch() : Promise.resolve(),
      remoteEnabled ? remoteQuery.refetch() : Promise.resolve(),
    ]);
  }, [hasLocalSource, isActive, localQuery, remoteEnabled, remoteQuery]);

  const error = remoteQuery.error ?? localQuery.error ?? null;
  const isError =
    Boolean(error) && items.length === 0 && (remoteQuery.isError || localQuery.isError);

  return {
    items,
    localHits,
    remoteHits,
    isLocalLoading: localQuery.isLoading,
    isRemoteLoading: remoteQuery.isLoading,
    isFetching: localQuery.isFetching || remoteQuery.isFetching,
    isError,
    error,
    refetch,
  };
}
