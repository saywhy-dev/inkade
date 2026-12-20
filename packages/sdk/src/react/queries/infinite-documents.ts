import {
  keepPreviousData,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { DocumentId, DocumentSummary, PaginatedDocumentListResponse } from "@inkade/core";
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
import {
  isDocumentStrictlyAfterCursor,
  readReplicaDocumentPage,
  tryDecodeReplicaDocumentCursorKey,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyBaseOptions,
  pickDefinedDocumentFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

export const DEFAULT_INFINITE_DOCUMENTS_PAGE_SIZE = 50;
const MAX_REPLICA_CURSOR_BRIDGE_HOPS = 20;

/**
 * Fetches a remote document page, bridging a local `scopeHash: "replica"` cursor onto genuine
 * server-issued cursors so online pagination never sends a replica cursor (HTTP 400).
 */
export async function fetchServerDocumentPageBridgingReplicaCursor(
  client: {
    readonly documents: {
      readonly listPage: (input: ListDocumentsParams) => Promise<PaginatedDocumentListResponse>;
    };
  },
  filterWithoutPaging: ListDocumentsParams,
  cursor: string | undefined,
  pageSize: number,
): Promise<PaginatedDocumentListResponse> {
  const replicaCursor = cursor
    ? tryDecodeReplicaDocumentCursorKey(cursor, filterWithoutPaging)
    : null;
  if (!replicaCursor) {
    return client.documents.listPage({
      ...filterWithoutPaging,
      limit: pageSize,
      ...(cursor ? { cursor } : {}),
    });
  }
  let remoteCursor: string | undefined;
  let lastTotal = 0;
  for (let hop = 0; hop < MAX_REPLICA_CURSOR_BRIDGE_HOPS; hop += 1) {
    const page = await client.documents.listPage({
      ...filterWithoutPaging,
      limit: pageSize,
      ...(remoteCursor ? { cursor: remoteCursor } : {}),
    });
    lastTotal = page.total;
    const afterCursor = page.documents.filter((doc) =>
      isDocumentStrictlyAfterCursor(doc, replicaCursor.isTrash, replicaCursor.key),
    );
    if (afterCursor.length > 0) {
      const nextCursor = page.hasMore && page.nextCursor ? page.nextCursor : null;
      return {
        documents: afterCursor,
        total: page.total,
        hasMore: Boolean(nextCursor),
        nextCursor,
      };
    }
    if (!page.hasMore || !page.nextCursor) {
      return {
        documents: [],
        total: page.total,
        hasMore: false,
        nextCursor: null,
      };
    }
    remoteCursor = page.nextCursor;
  }
  return {
    documents: [],
    total: lastTotal,
    hasMore: Boolean(remoteCursor),
    nextCursor: remoteCursor ?? null,
  };
}

export interface UseInfiniteInkadeDocumentsOptions extends BaseQueryOptions {
  readonly pageSize?: number | undefined;
  readonly keepPreviousData?: boolean | undefined;
}

export interface UseInfiniteInkadeDocumentsResult {
  readonly query: UseInfiniteQueryResult<
    InfiniteData<PaginatedDocumentListResponse, string | null>,
    Error
  >;
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: UseInfiniteQueryResult<
    InfiniteData<PaginatedDocumentListResponse, string | null>,
    Error
  >["fetchNextPage"];
  readonly isPending: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
  readonly refetch: UseInfiniteQueryResult<
    InfiniteData<PaginatedDocumentListResponse, string | null>,
    Error
  >["refetch"];
}

/**
 * Shared keyset-paginated infinite document list hook with seamless `LocalReplicaStore` offline
 * fallback. Replaces ad-hoc `limit: 300` fetches and manual `useInfiniteQuery` wrappers.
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
  const { limit: _ignoredLimit, cursor: _ignoredCursor, ...filterWithoutPaging } =
    pickDefinedDocumentFilter(params);
  const queryKey = inkadeQueryKeys.infiniteDocuments(filterWithoutPaging);
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica<InfiniteData<PaginatedDocumentListResponse, string | null>>({
    queryKey,
    enabled,
    syncCtx,
    readReplica: async (replicaStore) => {
      const page0 = await readReplicaDocumentPage(
        replicaStore,
        filterWithoutPaging,
        null,
        pageSize,
        syncCtx?.engine?.getState().bootstrapComplete === true,
      );
      if (!page0) return null;
      return { pages: [page0], pageParams: [null] };
    },
    shouldSeed: (data, hasBootstrap) => hasBootstrap || (data.pages[0]?.documents.length ?? 0) > 0,
  });

  const query = useInfiniteQuery<
    PaginatedDocumentListResponse,
    Error,
    InfiniteData<PaginatedDocumentListResponse, string | null>,
    readonly unknown[],
    string | null
  >({
    queryKey,
    initialPageParam: null,
    ...(options?.keepPreviousData === false ? {} : { placeholderData: keepPreviousData }),
    queryFn: ({ pageParam }) => {
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return executeReplicaFirstQuery<PaginatedDocumentListResponse>({
        syncCtx,
        entityType: "document",
        fetchRemote: () =>
          fetchServerDocumentPageBridgingReplicaCursor(
            requireInkadeClient(client),
            filterWithoutPaging,
            cursor,
            pageSize,
          ),
        readReplica: (replicaStore) =>
          readReplicaDocumentPage(
            replicaStore,
            filterWithoutPaging,
            cursor,
            pageSize,
            syncCtx?.engine?.getState().bootstrapComplete === true,
          ),
        emptyErrorMessage: "Documents are not available offline yet",
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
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
