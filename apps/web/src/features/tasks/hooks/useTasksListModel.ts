import {
  asTaskId,
  AUDIT_PRINCIPAL_KINDS,
  CORE_ENTITY_TYPES,
  encodeFilterRulesToParam,
  getTaskProjectionRowKey,
  normalizeFilterRules,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASKS_GROUP_FILTERS,
  TASKS_VIEW_MODES,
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
  FILTER_RULE_OPERATORS,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { inkadeQueryKeys, type ListTasksParams } from "@inkade/sdk";
import {
  executeReplicaFirstQuery,
  readReplicaTaskPage,
  readReplicaTasks,
  resolveReplicaFirstStaleTime,
  useInkadeDocuments,
  useInkadeProjects,
  useInkadeWhoami,
  useInkadeWorkflowStates,
  useInkadeWorkspaceMembers,
  useOptionalSyncEngine,
  useRealtimeReplicaFresh,
  useSyncEngineSelector,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspaceThreadBindings } from "../../../lib/useWorkspaceThreadBindings.ts";
import { useMemo } from "react";
import { toCanonicalFilterRules, type FilterRuleInput } from "../../shell/use-view-filter-controller.ts";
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
  readonly filterRules: readonly FilterRuleInput[];
  readonly recentlyCompletedIds: ReadonlySet<TaskId>;
}

interface TaskListPage {
  readonly tasks: readonly TaskRecord[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor?: string | null | undefined;
  readonly complete?: boolean | undefined;
}

interface TaskListFilterInput {
  readonly todayStr: string;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly statusIdFilter: WorkflowStateId | null;
  readonly priorityFilter: TaskPriority | null;
  readonly projectFilter: ProjectId | null;
  readonly spaceFilter: SpaceId | null;
  readonly tagFilter: string;
  readonly searchQuery: string;
  readonly filterRules: readonly FilterRuleInput[];
}

function buildTaskListFilter(input: TaskListFilterInput): ListTasksParams {
  const rules = [...toCanonicalFilterRules(input.filterRules)];
  if (input.statusFilter !== SAVED_VIEW_TASK_STATUS_FILTERS.byKey.All && !rules.some((rule) => rule.dimId === "status")) {
    rules.push({ dimId: "status", operator: FILTER_RULE_OPERATORS.byKey.Is, values: [input.statusFilter] });
  }
  const dateBucket =
    input.groupFilter === TASKS_GROUP_FILTERS.byKey.Today ||
    input.groupFilter === TASKS_GROUP_FILTERS.byKey.Overdue ||
    input.groupFilter === TASKS_GROUP_FILTERS.byKey.Anytime
      ? input.groupFilter
      : null;
  if (dateBucket && !rules.some((rule) => rule.dimId === "date")) {
    rules.push({ dimId: "date", operator: FILTER_RULE_OPERATORS.byKey.Is, values: [dateBucket] });
  }
  if (input.groupFilter === TASKS_GROUP_FILTERS.byKey.Ade && !rules.some((rule) => rule.dimId === "ade")) {
    rules.push({ dimId: "ade", operator: FILTER_RULE_OPERATORS.byKey.Is, values: ["true"] });
  }
  const encodedRules = encodeFilterRulesToParam(normalizeFilterRules(rules));
  const query = input.searchQuery.trim();
  return {
    includeCompleted: true,
    ...(input.spaceFilter !== null ? { spaceId: input.spaceFilter } : {}),
    ...(input.projectFilter !== null ? { projectId: input.projectFilter } : {}),
    ...(input.statusIdFilter !== null ? { statusId: input.statusIdFilter } : {}),
    ...(input.priorityFilter !== null ? { priority: input.priorityFilter } : {}),
    ...(input.tagFilter ? { tag: input.tagFilter } : {}),
    ...(query ? { q: query } : {}),
    ...(encodedRules ? { filterRules: encodedRules } : {}),
    ...(dateBucket ? { dateBucket, today: input.todayStr } : {}),
  };
}

const selectIsBootstrapIncompleteOffline = (
  state: { readonly bootstrapComplete: boolean; readonly online: boolean } | null,
): boolean => Boolean(state && state.bootstrapComplete === false && state.online === false);

function useInfiniteTasksPages(taskFilter: ListTasksParams) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);

  const tasksQuery = useInfiniteQuery({
    queryKey: [...inkadeQueryKeys.tasks(taskFilter), "infinite"] as const,
    initialPageParam: null as string | null,
    placeholderData: keepPreviousData,
    staleTime: resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    queryFn: async ({ pageParam, signal }): Promise<TaskListPage> => {
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : undefined;
      const page = await executeReplicaFirstQuery<TaskListPage>({
        syncCtx,
        entityType: "task",
        fetchRemote: () =>
          client.tasks.listPage(
            { ...taskFilter, limit: TASKS_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
            { signal },
          ),
        readReplica: async (replicaStore) => {
          const local = await readReplicaTaskPage(replicaStore, {
            ...taskFilter,
            limit: TASKS_PAGE_SIZE,
            ...(cursor ? { cursor } : {}),
          });
          if (local === null) return null;
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          return { ...local, complete: local.complete };
        },
        emptyErrorMessage: t("inbox.offlineTasksUnavailable"),
      });
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return page;
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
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

  const isBootstrapIncompleteOffline = useSyncEngineSelector(selectIsBootstrapIncompleteOffline);
  const replicaIsPartial = Boolean(syncCtx?.replicaStore && isBootstrapIncompleteOffline);
  const isTasksPartiallyScanned =
    tasksQuery.hasNextPage === true ||
    tasksQuery.isFetchingNextPage ||
    replicaIsPartial ||
    (tasksQuery.data?.pages.some((page) => page.complete === false) ?? false);

  return { tasksQuery, allTasks, totalTasksCount, isTasksPartiallyScanned };
}

function useDecoupledKpiTasks(
  kpiTaskFilter: ListTasksParams,
  enabled: boolean,
): readonly TaskRecord[] | undefined {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const isReplicaFresh = useRealtimeReplicaFresh(syncCtx);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: inkadeQueryKeys.tasks(kpiTaskFilter),
    enabled,
    staleTime: resolveReplicaFirstStaleTime(isReplicaFresh, "task"),
    placeholderData: keepPreviousData,
    initialData: () => {
      const cachedInfinite = queryClient.getQueryData<{
        readonly pages?: readonly TaskListPage[];
      }>([...inkadeQueryKeys.tasks(kpiTaskFilter), "infinite"]);
      if (!cachedInfinite?.pages?.length) return undefined;
      const deduped = new Map<string, TaskRecord>();
      for (const page of cachedInfinite.pages) {
        for (const task of page.tasks) {
          const key = getTaskProjectionRowKey(task);
          if (!deduped.has(key)) deduped.set(key, task);
        }
      }
      return [...deduped.values()];
    },
    queryFn: async ({ signal }): Promise<readonly TaskRecord[]> => {
      const tasks = await executeReplicaFirstQuery<readonly TaskRecord[]>({
        syncCtx,
        entityType: "task",
        fetchRemote: async () =>
          (
            await client.tasks.listPage(
              { ...kpiTaskFilter, limit: TASKS_PAGE_SIZE },
              { signal },
            )
          ).tasks,
        readReplica: async (replicaStore) => {
          const local = await readReplicaTasks(replicaStore, kpiTaskFilter);
          if (local === null) return null;
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          return local;
        },
        emptyErrorMessage: t("inbox.offlineTasksUnavailable"),
      });
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      return tasks;
    },
  });

  return enabled ? query.data : undefined;
}

function buildBindingsByTaskIdMap(
  allTasks: readonly TaskRecord[],
  bindings: readonly AdeThreadBinding[] | undefined,
): Map<TaskId, AdeThreadBinding[]> {
  const map = new Map<TaskId, AdeThreadBinding[]>();
  const byBindingId = new Map<string, AdeThreadBinding>();
  for (const b of bindings ?? []) {
    byBindingId.set(b.id, b);
    if (b.target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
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
  const bindingsQuery = useWorkspaceThreadBindings({});
  const whoamiQuery = useInkadeWhoami();
  const memberWorkspaceId =
    whoamiQuery.data?.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User ? whoamiQuery.data.workspaceId : undefined;
  const membersQuery = useInkadeWorkspaceMembers(memberWorkspaceId);

  const workspaceDocs = useMemo(() => (docsQuery.data ?? []).filter((d) => d.trashedAt === null), [docsQuery.data]);
  const workflowStates = useMemo<readonly WorkflowStateRecord[]>(() => [...(workflowStatesQuery.data ?? [])].sort((a, b) => a.position - b.position), [workflowStatesQuery.data]);
  const workflowStateById = useMemo(() => new Map<WorkflowStateId, WorkflowStateRecord>(workflowStates.map((w) => [w.id, w])), [workflowStates]);
  const projects = useMemo<readonly ProjectRecord[]>(() => projectsQuery.data ?? [], [projectsQuery.data]);
  const projectById = useMemo(() => new Map<ProjectId, ProjectRecord>(projects.map((p) => [p.id, p])), [projects]);
  const members = useMemo<readonly WorkspaceMember[]>(() => membersQuery.data?.members ?? [], [membersQuery.data?.members]);
  const memberById = useMemo(() => new Map<UserId, WorkspaceMember>(members.map((m) => [m.userId, m])), [members]);
  const membersLoaded = membersQuery.isSuccess;
  return { spaceById, bindingsQuery, workspaceDocs, workflowStates, workflowStateById, projects, projectById, members, membersLoaded, memberById };
}

export function useTasksListModel(opts: UseTasksListModelOptions) {
  const { t, todayStr, spaces, viewMode, boardGroupBy, groupFilter, statusFilter, showCompletedInAll, statusIdFilter, priorityFilter, projectFilter, spaceFilter, tagFilter, searchQuery, filterRules, recentlyCompletedIds } = opts;
  const entities = useTaskWorkspaceEntities(spaces);
  const taskFilter = useMemo<ListTasksParams>(
    () =>
      buildTaskListFilter({
        todayStr,
        groupFilter,
        statusFilter,
        statusIdFilter,
        priorityFilter,
        projectFilter,
        spaceFilter,
        tagFilter,
        searchQuery,
        filterRules,
      }),
    [
      filterRules,
      groupFilter,
      priorityFilter,
      projectFilter,
      searchQuery,
      spaceFilter,
      statusFilter,
      statusIdFilter,
      tagFilter,
      todayStr,
    ],
  );
  const kpiTaskFilter = useMemo<ListTasksParams>(
    () =>
      buildTaskListFilter({
        todayStr,
        groupFilter: TASKS_GROUP_FILTERS.byKey.All,
        statusFilter,
        statusIdFilter,
        priorityFilter,
        projectFilter,
        spaceFilter,
        tagFilter,
        searchQuery,
        filterRules,
      }),
    [
      filterRules,
      priorityFilter,
      projectFilter,
      searchQuery,
      spaceFilter,
      statusFilter,
      statusIdFilter,
      tagFilter,
      todayStr,
    ],
  );
  const { tasksQuery, allTasks, totalTasksCount, isTasksPartiallyScanned } = useInfiniteTasksPages(taskFilter);
  const decoupledKpiTasks = useDecoupledKpiTasks(
    kpiTaskFilter,
    groupFilter !== TASKS_GROUP_FILTERS.byKey.All && viewMode !== TASKS_VIEW_MODES.byKey.Agenda,
  );
  const bindingsByTaskId = useMemo(() => buildBindingsByTaskIdMap(allTasks, entities.bindingsQuery.data), [allTasks, entities.bindingsQuery.data]);
  const subtasksByTaskId = useMemo(() => buildSubtasksByTaskIdMap(allTasks), [allTasks]);
  const topLevelTasks = useMemo(() => allTasks.filter((tItem) => tItem.parentTaskId === null), [allTasks]);
  const kpiTopLevelTasks = useMemo(
    () =>
      decoupledKpiTasks
        ? decoupledKpiTasks.filter((tItem) => tItem.parentTaskId === null)
        : topLevelTasks,
    [decoupledKpiTasks, topLevelTasks],
  );
  const stats = useMemo(
    () => computeTasksStats(kpiTopLevelTasks, todayStr, entities.workflowStateById, bindingsByTaskId),
    [bindingsByTaskId, entities.workflowStateById, kpiTopLevelTasks, todayStr],
  );
  const kpiGroups = useMemo(() => buildTaskKpiGroups(stats, t), [stats, t]);
  const availableTags = useMemo(() => collectTaskAvailableTags(allTasks), [allTasks]);
  const filteredTasks = useMemo(
    () =>
      filterWorkspaceTasks({
        allTasks: topLevelTasks,
        todayStr,
        groupFilter,
        statusFilter,
        statusIdFilter,
        priorityFilter,
        projectFilter,
        spaceFilter,
        tagFilter,
        searchQuery,
        recentlyCompletedIds,
        workflowStateById: entities.workflowStateById,
        bindingsByTaskId,
        projectById: entities.projectById,
      }),
    [
      bindingsByTaskId,
      entities.projectById,
      entities.workflowStateById,
      groupFilter,
      priorityFilter,
      projectFilter,
      recentlyCompletedIds,
      searchQuery,
      spaceFilter,
      statusFilter,
      statusIdFilter,
      tagFilter,
      todayStr,
      topLevelTasks,
    ],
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
    totalTasksCount, isTasksPartiallyScanned, hasMoreTasks: Boolean(tasksQuery.hasNextPage), spaces, ...entities,
    bindingsByTaskId, subtasksByTaskId, stats, kpiGroups, availableTags, filteredTasks, bucketedGroups, visibleOrderedTasks,
  };
}
