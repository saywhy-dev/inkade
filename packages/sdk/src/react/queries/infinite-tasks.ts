import {
  keepPreviousData,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type { PaginatedTaskListResponse, TaskId, TaskRecord } from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useMemo } from "react";
import type { ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeQueryWithReplicaFallback,
  requireInkadeClient,
  usePrimeQueryFromReplica,
} from "../replica/replica-fallback.ts";
import { readReplicaTasks } from "../replica/replica-tasks.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  applyBaseOptions,
  pickDefinedTaskFilter,
  type BaseQueryOptions,
} from "./query-helpers.ts";

export const DEFAULT_INFINITE_TASKS_PAGE_SIZE = 100;

export interface UseInfiniteInkadeTasksOptions extends BaseQueryOptions {
  readonly pageSize?: number | undefined;
  readonly keepPreviousData?: boolean | undefined;
}

export interface UseInfiniteInkadeTasksResult {
  readonly query: UseInfiniteQueryResult<InfiniteData<PaginatedTaskListResponse, number>, Error>;
  readonly tasks: readonly TaskRecord[];
  readonly total: number;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: UseInfiniteQueryResult<
    InfiniteData<PaginatedTaskListResponse, number>,
    Error
  >["fetchNextPage"];
  readonly isPending: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
  readonly refetch: UseInfiniteQueryResult<
    InfiniteData<PaginatedTaskListResponse, number>,
    Error
  >["refetch"];
}

async function readReplicaTaskPage(
  replicaStore: LocalReplicaStore,
  filter: ListTasksParams,
  offset: number,
  pageSize: number,
): Promise<PaginatedTaskListResponse | null> {
  const allMatched = await readReplicaTasks(replicaStore, filter);
  if (allMatched === null) return null;
  const slice = allMatched.slice(offset, offset + pageSize);
  return {
    tasks: slice,
    total: allMatched.length,
    hasMore: offset + slice.length < allMatched.length,
  };
}

/**
 * Shared offset-paginated task list with seamless offline replica fallback. Project details use
 * this to keep loading past any historical client-side sample limit until `hasMore` is false.
 */
export function useInfiniteInkadeTasks(
  params: ListTasksParams = {},
  options?: UseInfiniteInkadeTasksOptions,
): UseInfiniteInkadeTasksResult {
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const client = sdkCtx?.client ?? null;
  if (!client && !syncCtx?.replicaStore) {
    requireInkadeClient(client);
  }

  const pageSize = Math.max(
    1,
    Math.floor(options?.pageSize ?? params.limit ?? DEFAULT_INFINITE_TASKS_PAGE_SIZE),
  );
  const {
    limit: _ignoredLimit,
    offset: _ignoredOffset,
    cursor: _ignoredCursor,
    ...filterWithoutPaging
  } = pickDefinedTaskFilter(params);
  const queryKey = inkadeQueryKeys.infiniteTasks({ ...filterWithoutPaging, limit: pageSize });
  const enabled = options?.enabled ?? true;

  usePrimeQueryFromReplica<InfiniteData<PaginatedTaskListResponse, number>>({
    queryKey,
    enabled,
    syncCtx,
    readReplica: async (replicaStore) => {
      const page0 = await readReplicaTaskPage(replicaStore, filterWithoutPaging, 0, pageSize);
      if (!page0) return null;
      return { pages: [page0], pageParams: [0] };
    },
    shouldSeed: (data, hasBootstrap) => hasBootstrap || (data.pages[0]?.tasks.length ?? 0) > 0,
  });

  const query = useInfiniteQuery<
    PaginatedTaskListResponse,
    Error,
    InfiniteData<PaginatedTaskListResponse, number>,
    readonly unknown[],
    number
  >({
    queryKey,
    initialPageParam: 0,
    ...(options?.keepPreviousData === false ? {} : { placeholderData: keepPreviousData }),
    queryFn: ({ pageParam }) => {
      const offset = Number(pageParam ?? 0);
      return executeQueryWithReplicaFallback<PaginatedTaskListResponse>({
        syncCtx,
        fetchRemote: () =>
          requireInkadeClient(client).tasks.listPage({
            ...filterWithoutPaging,
            limit: pageSize,
            offset,
          }),
        readReplica: (replicaStore) =>
          readReplicaTaskPage(replicaStore, filterWithoutPaging, offset, pageSize),
        emptyErrorMessage: "Tasks are not available offline yet",
      });
    },
    getNextPageParam: (lastPage, allPages) => {
      if (!lastPage.hasMore) return undefined;
      return allPages.reduce((sum, page) => sum + page.tasks.length, 0);
    },
    ...applyBaseOptions(options),
  });

  const tasks = useMemo(() => {
    const deduped = new Map<TaskId, TaskRecord>();
    for (const page of query.data?.pages ?? []) {
      for (const task of page.tasks) {
        if (!deduped.has(task.id)) deduped.set(task.id, task);
      }
    }
    return [...deduped.values()];
  }, [query.data]);

  const pages = query.data?.pages;
  const total = pages && pages.length > 0 ? (pages[pages.length - 1]?.total ?? tasks.length) : 0;

  return {
    query,
    tasks,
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
