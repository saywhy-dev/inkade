import {
  asTaskId,
  getTaskProjectionRowKey,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskPriority,
  type TaskRecord,
  type UserId,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys, type ListTasksParams } from "@inkade/sdk";
import {
  executeQueryWithReplicaFallback,
  readReplicaTasks,
  useInkadeClient,
  useInkadeDocuments,
  useInkadeProjects,
  useInkadeThreadBindings,
  useInkadeWhoami,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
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
  ExtendedTasksBoardGroupMode,
  TaskGroupFilter,
  TaskStatusFilter,
  TasksWorkspaceMode,
} from "../types.ts";

const TASKS_PAGE_SIZE = 200;

export interface UseTasksListModelOptions {
  readonly t: SharedI18nTranslateFn;
  readonly todayStr: string;
  readonly spaces: readonly Space[];
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroupBy?: ExtendedTasksBoardGroupMode | undefined;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly showCompletedInAll: boolean;
  readonly statusIdFilter: WorkflowStateId | null;
  readonly priorityFilter: TaskPriority | null;
  readonly projectFilter: ProjectId | null;
  readonly spaceFilter: SpaceId | null;
  readonly tagFilter: string;
  readonly searchQuery: string;
  readonly recentlyCompletedIds: ReadonlySet<TaskId>;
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
    const deduped = new Map<string, TaskRecord>();
    for (const page of pages) {
      for (const task of page.tasks) {
        const key = getTaskProjectionRowKey(task);
        if (!deduped.has(key)) deduped.set(key, task);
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

function buildBindingsByTaskIdMap(
  allTasks: readonly TaskRecord[],
  bindings: readonly AdeThreadBinding[] | undefined,
): Map<TaskId, AdeThreadBinding[]> {
  const map = new Map<TaskId, AdeThreadBinding[]>();
  const byBindingId = new Map<string, AdeThreadBinding>();
  for (const b of bindings ?? []) {
    byBindingId.set(b.id, b);
    if (b.target.entityType === "task") {
      const tid = asTaskId(b.target.entityId);
      const list = map.get(tid) ?? [];
      list.push(b);
      map.set(tid, list);
    }
  }
  for (const task of allTasks) {
    if (!task.delegatedBindingId) continue;
    const delegated = byBindingId.get(task.delegatedBindingId);
    if (!delegated) continue;
    const existing = map.get(task.id) ?? [];
    if (!existing.some((b) => b.id === delegated.id)) {
      map.set(task.id, [delegated, ...existing]);
    }
  }
  return map;
}

function buildSubtasksByTaskIdMap(allTasks: readonly TaskRecord[]): Map<TaskId, TaskRecord[]> {
  const map = new Map<TaskId, TaskRecord[]>();
  for (const task of allTasks) {
    if (!task.parentTaskId) continue;
    const list = map.get(task.parentTaskId) ?? [];
    list.push(task);
    map.set(task.parentTaskId, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.orderKey.localeCompare(b.orderKey));
  }
  return map;
}

function useTaskWorkspaceEntities(spaces: readonly Space[]) {
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  const docsQuery = useInkadeDocuments({ limit: 150 });
  const workflowStatesQuery = useInkadeWorkflowStates();
  const projectsQuery = useInkadeProjects();
  const bindingsQuery = useInkadeThreadBindings({});
  const whoamiQuery = useInkadeWhoami();
  const membersQuery = useInkadeWorkspaceMembers(whoamiQuery.data?.workspaceId);

  const workspaceDocs = useMemo(() => (docsQuery.data ?? []).filter((d) => d.trashedAt === null), [docsQuery.data]);
  const workflowStates = useMemo<readonly WorkflowStateRecord[]>(() => [...(workflowStatesQuery.data ?? [])].sort((a, b) => a.position - b.position), [workflowStatesQuery.data]);
  const workflowStateById = useMemo(() => new Map<WorkflowStateId, WorkflowStateRecord>(workflowStates.map((w) => [w.id, w])), [workflowStates]);
  const projects = useMemo<readonly ProjectRecord[]>(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const projectById = useMemo(() => new Map<ProjectId, ProjectRecord>(projects.map((p) => [p.id, p])), [projects]);
  const members = useMemo<readonly WorkspaceMember[]>(() => membersQuery.data?.members ?? [], [membersQuery.data?.members]);
  const memberById = useMemo(() => new Map<UserId, WorkspaceMember>(members.map((m) => [m.userId, m])), [members]);
  return { spaceById, bindingsQuery, workspaceDocs, workflowStates, workflowStateById, projects, projectById, members, memberById };
}

export function useTasksListModel(opts: UseTasksListModelOptions) {
  const { t, todayStr, spaces, viewMode, boardGroupBy, groupFilter, statusFilter, showCompletedInAll, statusIdFilter, priorityFilter, projectFilter, spaceFilter, tagFilter, searchQuery, recentlyCompletedIds } = opts;
  const entities = useTaskWorkspaceEntities(spaces);
  const taskFilter = useMemo<ListTasksParams>(
    () => ({ includeCompleted: true, ...(spaceFilter !== null ? { spaceId: spaceFilter } : {}), ...(projectFilter !== null ? { projectId: projectFilter } : {}), ...(tagFilter ? { tag: tagFilter } : {}) }),
    [projectFilter, spaceFilter, tagFilter],
  );
  const { tasksQuery, allTasks, totalTasksCount } = useInfiniteTasksPages(taskFilter);
  const bindingsByTaskId = useMemo(() => buildBindingsByTaskIdMap(allTasks, entities.bindingsQuery.data), [allTasks, entities.bindingsQuery.data]);
  const subtasksByTaskId = useMemo(() => buildSubtasksByTaskIdMap(allTasks), [allTasks]);
  const topLevelTasks = useMemo(() => allTasks.filter((tItem) => tItem.parentTaskId === null), [allTasks]);
  const stats = useMemo(() => computeTasksStats(topLevelTasks, todayStr, entities.workflowStateById, bindingsByTaskId), [bindingsByTaskId, entities.workflowStateById, todayStr, topLevelTasks]);
  const kpiGroups = useMemo(() => buildTaskKpiGroups(stats, t), [stats, t]);
  const availableTags = useMemo(() => collectTaskAvailableTags(allTasks), [allTasks]);
  const filteredTasks = useMemo(
    () => filterWorkspaceTasks({ allTasks: topLevelTasks, todayStr, groupFilter, statusFilter, statusIdFilter, priorityFilter, projectFilter, searchQuery, recentlyCompletedIds, workflowStateById: entities.workflowStateById, bindingsByTaskId, projectById: entities.projectById }),
    [bindingsByTaskId, entities.projectById, entities.workflowStateById, groupFilter, priorityFilter, projectFilter, recentlyCompletedIds, searchQuery, statusFilter, statusIdFilter, todayStr, topLevelTasks],
  );
  const bucketedGroups = useMemo(
    () => groupTasksIntoBuckets({ filteredTasks, recentlyCompletedIds, statusFilter, todayStr, workflowStateById: entities.workflowStateById }),
    [entities.workflowStateById, filteredTasks, recentlyCompletedIds, statusFilter, todayStr],
  );
  const visibleOrderedTasks = useMemo(
    () => buildVisibleOrderedTasks({ viewMode, boardGroupBy, todayDate: todayStr, t, workflowStates: entities.workflowStates, projects: entities.projects, groupFilter, statusFilter, showCompletedInAll, filteredTasks, bucketedGroups }),
    [boardGroupBy, bucketedGroups, entities.projects, entities.workflowStates, filteredTasks, groupFilter, showCompletedInAll, statusFilter, t, todayStr, viewMode],
  );

  return {
    tasksQuery, isTasksPending: tasksQuery.isPending, allTasks, topLevelTasks, allTasksCount: allTasks.length,
    totalTasksCount, hasMoreTasks: Boolean(tasksQuery.hasNextPage), spaces, ...entities,
    bindingsByTaskId, subtasksByTaskId, stats, kpiGroups, availableTags, filteredTasks, bucketedGroups, visibleOrderedTasks,
  };
}
