import { getTaskProjectionRowKey, type TaskRecord } from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys, type ListTasksParams } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  readReplicaTasks,
  resolveReplicaFirstStaleTime,
  useInkadeClient,
  useOptionalSyncEngine,
  useRealtimeReplicaFresh,
} from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";

const MOBILE_TASKS_PAGE_SIZE = 200;

export interface UseInfiniteMobileTasksOptions {
  readonly enabled?: boolean | undefined;
  readonly pageSize?: number | undefined;
}

/**
 * Paginated infinite first-class tasks hook backed by `client.tasks.listPage` with seamless
 * `LocalReplicaStore` offline fallback.
 */
export function useInfiniteMobileTasks(
  params: Omit<ListTasksParams, "limit" | "offset"> = {},
  options?: UseInfiniteMobileTasksOptions,
) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const pageSize = Math.max(1, Math.floor(options?.pageSize ?? MOBILE_TASKS_PAGE_SIZE));

  const query = useInfiniteQuery({
    queryKey: [...inkadeQueryKeys.tasks(params), "infinite"] as const,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    staleTime: resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    enabled: options?.enabled ?? true,
    queryFn: ({ pageParam }) => {
      const offset = Number(pageParam ?? 0);
      return executeReplicaFirstQuery({
        syncCtx,
        entityType: "task",
        fetchRemote: () => client.tasks.listPage({ ...params, limit: pageSize, offset }),
        readReplica: async (replicaStore) => {
          const allLocal = await readReplicaTasks(replicaStore, params);
          if (allLocal === null) return null;
          const slice = allLocal.slice(offset, offset + pageSize);
          return {
            tasks: slice,
            total: allLocal.length,
            hasMore: offset + slice.length < allLocal.length,
          };
        },
        emptyErrorMessage: t("mobile.inbox.offlineTasksUnavailable"),
      });
    },
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.reduce((sum, page) => sum + page.tasks.length, 0) : undefined,
  });

  const tasks = useMemo<readonly TaskRecord[]>(() => {
    const deduped = new Map<string, TaskRecord>();
    for (const page of query.data?.pages ?? []) {
      for (const item of page.tasks) {
        const key = getTaskProjectionRowKey(item);
        if (!deduped.has(key)) deduped.set(key, item);
      }
    }
    return [...deduped.values()];
  }, [query.data]);

  const pages = query.data?.pages;
  const total = pages && pages.length > 0 ? (pages[pages.length - 1]?.total ?? tasks.length) : 0;

  return useMemo(
    () => ({
      tasks,
      total,
      hasNextPage: query.hasNextPage,
      isFetchingNextPage: query.isFetchingNextPage,
      fetchNextPage: query.fetchNextPage,
      isPending: query.isPending,
      isError: query.isError,
      error: query.error,
      refetch: query.refetch,
    }),
    [
      query.error,
      query.fetchNextPage,
      query.hasNextPage,
      query.isError,
      query.isFetchingNextPage,
      query.isPending,
      query.refetch,
      tasks,
      total,
    ],
  );
}
