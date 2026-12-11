import {
  getTaskProjectionRowKey,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskSourceEngine,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys, type ListTasksParams } from "@inkade/sdk";
import {
  executeQueryWithReplicaFallback,
  readReplicaTasks,
  useInkadeClient,
  useInkadeDocuments,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { SharedI18nTranslateFn } from "../../shared/formatters.ts";
import {
  buildTaskKpiGroups,
  buildVisibleOrderedTasks,
  collectTaskAvailableTags,
  computeTasksStats,
  filterWorkspaceTasks,
  groupTasksIntoBuckets,
} from "../tasks-list-selectors.ts";
import type {
  TaskGroupFilter,
  TasksBoardGroupMode,
  TaskStatusFilter,
  TasksWorkspaceMode,
} from "../types.ts";

const TASKS_PAGE_SIZE = 200;

export interface UseTasksListModelOptions {
  readonly t: SharedI18nTranslateFn;
  readonly todayStr: string;
  readonly spaces: readonly Space[];
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroupBy?: TasksBoardGroupMode | undefined;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly showCompletedInAll: boolean;
  readonly priorityFilter: TaskPriority | null;
  readonly sourceEngineFilter: TaskSourceEngine | null;
  readonly spaceFilter: SpaceId | null;
  readonly tagFilter: string;
  readonly searchQuery: string;
  readonly recentlyCompletedIds: ReadonlySet<OutlineNodeId>;
}

function useInfiniteTasksPages(taskFilter: ListTasksParams) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();

  const tasksQuery = useInfiniteQuery({
    queryKey: [...inkadeQueryKeys.tasks(taskFilter), "infinite"] as const,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => {
      const offset = Number(pageParam ?? 0);
      return executeQueryWithReplicaFallback({
        syncCtx,
        fetchRemote: () =>
          client.tasks.listPage({ ...taskFilter, limit: TASKS_PAGE_SIZE, offset }),
        readReplica: async (replicaStore) => {
          const allLocal = await readReplicaTasks(replicaStore, taskFilter);
          if (allLocal === null) return null;
          const slice = allLocal.slice(offset, offset + TASKS_PAGE_SIZE);
          return {
            tasks: slice,
            total: allLocal.length,
            hasMore: offset + slice.length < allLocal.length,
          };
        },
        emptyErrorMessage: t("inbox.offlineTasksUnavailable"),
      });
    },
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.reduce((sum, page) => sum + page.tasks.length, 0) : undefined,
  });

  const allTasks = useMemo(() => {
    const pages = tasksQuery.data?.pages ?? [];
    const deduped = new Map<string, WorkspaceTaskItem>();
    for (const page of pages) {
      for (const item of page.tasks) {
        const key = getTaskProjectionRowKey(item);
        if (!deduped.has(key)) deduped.set(key, item);
      }
    }
    return [...deduped.values()];
  }, [tasksQuery.data]);

  const totalTasksCount = useMemo(() => {
    const pages = tasksQuery.data?.pages;
    if (!pages || pages.length === 0) return allTasks.length;
    return pages[pages.length - 1]?.total ?? allTasks.length;
  }, [allTasks.length, tasksQuery.data]);

  return { tasksQuery, allTasks, totalTasksCount };
}

export function useTasksListModel({
  t,
  todayStr,
  spaces,
  viewMode,
  boardGroupBy,
  groupFilter,
  statusFilter,
  showCompletedInAll,
  priorityFilter,
  sourceEngineFilter,
  spaceFilter,
  tagFilter,
  searchQuery,
  recentlyCompletedIds,
}: UseTasksListModelOptions) {
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const docsQuery = useInkadeDocuments({ limit: 150 });
  const workspaceDocs = useMemo(
    () => (docsQuery.data ?? []).filter((d) => d.trashedAt === null),
    [docsQuery.data],
  );

  const taskFilter = useMemo<ListTasksParams>(
    () => ({
      status: "all",
      ...(spaceFilter !== null ? { spaceId: spaceFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
    }),
    [spaceFilter, tagFilter],
  );

  const { tasksQuery, allTasks, totalTasksCount } = useInfiniteTasksPages(taskFilter);

  const stats = useMemo(() => computeTasksStats(allTasks, todayStr), [allTasks, todayStr]);
  const kpiGroups = useMemo(() => buildTaskKpiGroups(stats, t), [stats, t]);
  const availableTags = useMemo(() => collectTaskAvailableTags(allTasks), [allTasks]);

  const filteredTasks = useMemo(
    () =>
      filterWorkspaceTasks({
        allTasks,
        todayStr,
        groupFilter,
        statusFilter,
        priorityFilter,
        sourceEngineFilter,
        searchQuery,
        recentlyCompletedIds,
      }),
    [allTasks, groupFilter, priorityFilter, recentlyCompletedIds, searchQuery, sourceEngineFilter, statusFilter, todayStr],
  );

  const bucketedGroups = useMemo(
    () => groupTasksIntoBuckets({ filteredTasks, recentlyCompletedIds, statusFilter, todayStr }),
    [filteredTasks, recentlyCompletedIds, statusFilter, todayStr],
  );

  const visibleOrderedTasks = useMemo(
    () =>
      buildVisibleOrderedTasks({
        viewMode,
        boardGroupBy,
        todayDate: todayStr,
        t,
        groupFilter,
        statusFilter,
        showCompletedInAll,
        filteredTasks,
        bucketedGroups,
      }),
    [boardGroupBy, bucketedGroups, filteredTasks, groupFilter, showCompletedInAll, statusFilter, t, todayStr, viewMode],
  );

  return {
    tasksQuery,
    isTasksPending: tasksQuery.isPending,
    allTasks,
    allTasksCount: allTasks.length,
    totalTasksCount,
    hasMoreTasks: Boolean(tasksQuery.hasNextPage),
    spaces,
    spaceById,
    workspaceDocs,
    stats,
    kpiGroups,
    availableTags,
    filteredTasks,
    bucketedGroups,
    visibleOrderedTasks,
  };
}
