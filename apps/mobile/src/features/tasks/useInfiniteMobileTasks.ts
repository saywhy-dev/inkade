import type { TaskRecord } from "@inkade/core";
import { dedupeTaskInstances } from "@inkade/core/pure";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys, type ListTasksParams } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  readReplicaTaskPage,
  resolveReplicaFirstStaleTime,
  useOptionalSyncEngine,
  useRealtimeReplicaFresh,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";

const MOBILE_TASKS_PAGE_SIZE = 200;

export interface UseInfiniteMobileTasksOptions {
  readonly enabled?: boolean | undefined;
  readonly pageSize?: number | undefined;
}

/**
 * Keyset-paginated infinite first-class tasks hook backed by `client.tasks.listPage` with
 * seamless `LocalReplicaStore` offline fallback (including `scheduledState` filtering).
 */
export function useInfiniteMobileTasks(
  params: Omit<ListTasksParams, "limit" | "offset" | "cursor"> = {},
  options?: UseInfiniteMobileTasksOptions,
) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const pageSize = Math.max(1, Math.floor(options?.pageSize ?? MOBILE_TASKS_PAGE_SIZE));
  const queryKey =
    pageSize === MOBILE_TASKS_PAGE_SIZE
      ? ([...inkadeQueryKeys.tasks(params), "infinite"] as const)
      : ([...inkadeQueryKeys.tasks(params), "infinite", pageSize] as const);

  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: null as string | null,
    placeholderData: keepPreviousData,
    staleTime: resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    enabled: options?.enabled ?? true,
    queryFn: ({ pageParam }) => {
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      return executeReplicaFirstQuery({
        syncCtx,
        entityType: "task",
        fetchRemote: () =>
          client.tasks.listPage({
            ...params,
            limit: pageSize,
            ...(cursor ? { cursor } : {}),
          }),
        readReplica: (replicaStore) =>
          readReplicaTaskPage(replicaStore, {
            ...params,
            limit: pageSize,
            ...(cursor ? { cursor } : {}),
          }),
        emptyErrorMessage: t("mobile.inbox.offlineTasksUnavailable"),
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });

  const tasks = useMemo<readonly TaskRecord[]>(() => {
    const raw: TaskRecord[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const item of page.tasks) {
        raw.push(item);
      }
    }
    return dedupeTaskInstances(raw, (item) => ({
      taskId: item.id,
      instanceDate: item.scheduledDate,
    }));
  }, [query.data]);

  const pages = query.data?.pages;
  const lastPage = pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
  const total = lastPage?.total ?? tasks.length;
  const nextCursor = lastPage?.nextCursor ?? null;

  return useMemo(
    () => ({
      tasks,
      total,
      nextCursor,
      hasNextPage: query.hasNextPage,
      isFetchingNextPage: query.isFetchingNextPage,
      fetchNextPage: query.fetchNextPage,
      isPending: query.isPending,
      isError: query.isError,
      error: query.error,
      refetch: query.refetch,
    }),
    [
      nextCursor,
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
