import {
  keepPreviousData,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { DocumentId, DocumentSummary, PaginatedDocumentListResponse } from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useMemo } from "react";
import type { ListDocumentsParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import { hasBootstrappedReplica, readReplicaDocuments } from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyBaseOptions,
  pickDefinedDocumentFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

export const DEFAULT_INFINITE_DOCUMENTS_PAGE_SIZE = 50;

export interface UseInfiniteInkadeDocumentsOptions extends BaseQueryOptions {
  readonly pageSize?: number | undefined;
  readonly keepPreviousData?: boolean | undefined;
}

export interface UseInfiniteInkadeDocumentsResult {
  readonly query: UseInfiniteQueryResult<InfiniteData<PaginatedDocumentListResponse, number>, Error>;
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: UseInfiniteQueryResult<
    InfiniteData<PaginatedDocumentListResponse, number>,
    Error
  >["fetchNextPage"];
  readonly isPending: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
  readonly refetch: UseInfiniteQueryResult<
    InfiniteData<PaginatedDocumentListResponse, number>,
    Error
  >["refetch"];
}

async function readReplicaDocumentPage(
  replicaStore: LocalReplicaStore,
  filter: ListDocumentsParams,
  offset: number,
  pageSize: number,
  engineBootstrapped = false,
): Promise<PaginatedDocumentListResponse | null> {
  const [meta, allMatched] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaDocuments(replicaStore, filter),
  ]);
  if (!engineBootstrapped && !hasBootstrappedReplica(meta) && allMatched.length === 0) {
    return null;
  }
  const slice = allMatched.slice(offset, offset + pageSize);
  return {
    documents: slice,
    total: allMatched.length,
    hasMore: offset + slice.length < allMatched.length,
  };
}

/**
 * Shared paginated infinite document list hook with seamless `LocalReplicaStore` offline fallback.
 * Replaces ad-hoc `limit: 300` fetches and manual `useInfiniteQuery` wrappers across Web and Mobile.
 */
export function useInfiniteInkadeDocuments(
  params: ListDocumentsParams = {},
  options?: UseInfiniteInkadeDocumentsOptions,
): UseInfiniteInkadeDocumentsResult {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const pageSize = Math.max(
    1,
    Math.floor(options?.pageSize ?? params.limit ?? DEFAULT_INFINITE_DOCUMENTS_PAGE_SIZE),
  );
  const { limit: _ignoredLimit, offset: _ignoredOffset, ...filterWithoutPaging } =
    pickDefinedDocumentFilter(params);
  const queryKey = inkadeQueryKeys.infiniteDocuments(filterWithoutPaging);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica<InfiniteData<PaginatedDocumentListResponse, number>>({
    queryKey,
    enabled,
    syncCtx,
    readReplica: async (replicaStore) => {
      const page0 = await readReplicaDocumentPage(
        replicaStore,
        filterWithoutPaging,
        0,
        pageSize,
        syncCtx?.engine?.getState().bootstrapComplete === true,
      );
      if (!page0) return null;
      return { pages: [page0], pageParams: [0] };
    },
    shouldSeed: (data, hasBootstrap) => hasBootstrap || (data.pages[0]?.documents.length ?? 0) > 0,
  });

  const query = useInfiniteQuery<
    PaginatedDocumentListResponse,
    Error,
    InfiniteData<PaginatedDocumentListResponse, number>,
    readonly unknown[],
    number
  >({
    queryKey,
    initialPageParam: 0,
    ...(options?.keepPreviousData === false ? {} : { placeholderData: keepPreviousData }),
    queryFn: ({ pageParam }) => {
      const offset = Number(pageParam ?? 0);
      return executeReplicaFirstQuery<PaginatedDocumentListResponse>({
        syncCtx,
        entityType: "document",
        fetchRemote: () =>
          requireInkadeClient(client).documents.listPage({
            ...filterWithoutPaging,
            limit: pageSize,
            offset,
          }),
        readReplica: (replicaStore) =>
          readReplicaDocumentPage(
            replicaStore,
            filterWithoutPaging,
            offset,
            pageSize,
            syncCtx?.engine?.getState().bootstrapComplete === true,
          ),
        emptyErrorMessage: "Documents are not available offline yet",
      });
    },
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.hasMore) return undefined;
      return allPages.reduce((sum, page) => sum + page.documents.length, 0);
    },
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "document"),
    ),
  });

  const documents = useMemo(() => {
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const page of query.data?.pages ?? []) {
      for (const doc of page.documents) {
        if (!deduped.has(doc.id)) deduped.set(doc.id, doc);
      }
    }
    return [...deduped.values()];
  }, [query.data]);

  const pages = query.data?.pages;
  const total = pages && pages.length > 0 ? (pages[pages.length - 1]?.total ?? documents.length) : 0;

  return {
    query,
    documents,
    total,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    fetchNextPage: query.fetchNextPage,
    isPending: query.isPending,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  };
}
