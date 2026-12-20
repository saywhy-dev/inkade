import {
  keepPreviousData,
  useInfiniteQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import type {
  PaginatedTaskListResponse,
  TaskId,
  TaskRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useMemo } from "react";
import type { ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import {
  executeReplicaFirstQuery,
  requireInkadeClient,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "../replica/replica-fallback.ts";
import { readReplicaTaskPage, sliceReplicaKeysetTaskPage } from "../replica/replica-tasks.ts";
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
  readonly query: UseInfiniteQueryResult<
    InfiniteData<PaginatedTaskListResponse, string | null>,
    Error
  >;
  readonly tasks: readonly TaskRecord[];
  readonly total: number;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly fetchNextPage: UseInfiniteQueryResult<
    InfiniteData<PaginatedTaskListResponse, string | null>,
    Error
  >["fetchNextPage"];
  readonly isPending: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly error: Error | null;
  readonly refetch: UseInfiniteQueryResult<
    InfiniteData<PaginatedTaskListResponse, string | null>,
    Error
  >["refetch"];
}

async function readReplicaKeysetTaskPage(
  replicaStore: LocalReplicaStore,
  filter: ListTasksParams,
  cursor: string | null | undefined,
  pageSize: number,
): Promise<PaginatedTaskListResponse | null> {
  const full = await readReplicaTaskPage(replicaStore, filter);
  if (!full) return null;
  return sliceReplicaKeysetTaskPage(full.tasks, filter, cursor, pageSize);
}

/**
 * Shared keyset-paginated task list with seamless offline replica fallback. Project details and
 * scheduled-state views use this to keep loading past any historical sample limit until `hasMore` is false.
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
    cursor: _ignoredCursor,
    ...filterWithoutPaging
  } = pickDefinedTaskFilter(params);
  const queryKey = inkadeQueryKeys.infiniteTasks({ ...filterWithoutPaging, limit: pageSize });
  const enabled = options?.enabled ?? true;
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  usePrimeQueryFromReplica<InfiniteData<PaginatedTaskListResponse, string | null>>({
    queryKey,
    enabled,
    syncCtx,
    readReplica: async (replicaStore) => {
      const page0 = await readReplicaKeysetTaskPage(replicaStore, filterWithoutPaging, null, pageSize);
      if (!page0) return null;
      return { pages: [page0], pageParams: [null] };
    },
    shouldSeed: (data, hasBootstrap) => hasBootstrap || (data.pages[0]?.tasks.length ?? 0) > 0,
  });

  const query = useInfiniteQuery<
    PaginatedTaskListResponse,
    Error,
    InfiniteData<PaginatedTaskListResponse, string | null>,
    readonly unknown[],
    string | null
  >({
    queryKey,
    initialPageParam: null,
    ...(options?.keepPreviousData === false ? {} : { placeholderData: keepPreviousData }),
    queryFn: ({ pageParam }) => {
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return executeReplicaFirstQuery<PaginatedTaskListResponse>({
        syncCtx,
        entityType: "task",
        fetchRemote: () =>
          requireInkadeClient(client).tasks.listPage({
            ...filterWithoutPaging,
            limit: pageSize,
            ...(cursor ? { cursor } : {}),
          }),
        readReplica: (replicaStore) =>
          readReplicaKeysetTaskPage(replicaStore, filterWithoutPaging, cursor, pageSize),
        emptyErrorMessage: "Tasks are not available offline yet",
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
    ...applyBaseOptions(
      options,
      true,
      resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    ),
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
