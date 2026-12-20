import {
  classifyTaskBucket,
  extractInlineTags,
  groupProjectionTasksByBucket,
  isTaskCompleted,
  tagMatchesHierarchyFilter,
  TASK_BUCKETS,
  WORKFLOW_STATE_CATEGORIES,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type TaskId,
  type TaskPriority,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import { buildTasksBoardColumns } from "./tasks-board-helpers.ts";
import { matchesTaskFilterRules } from "./tasks-filter-rules.ts";
import type {
  ExtendedTasksBoardGroupMode,
  TaskGroupFilter,
  TaskKpiGroup,
  TasksBucketedGroups,
  TasksStats,
  TaskStatusFilter,
  TasksWorkspaceMode,
} from "./types.ts";

function isTaskOverdueRecord(
  task: TaskRecord,
  todayStr: string,
  workflowState?: WorkflowStateRecord,
): boolean {
  if (task.trashedAt !== null) return false;
  if (
    isTaskCompleted(task) ||
    workflowState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed ||
    workflowState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled
  ) {
    return false;
  }
  return (
    classifyTaskBucket(
      {
        completedAt: task.completedAt,
        canceledAt: task.canceledAt,
        scheduledDate: task.scheduledDate,
        dueDate: task.dueDate,
      },
      todayStr,
    ) === TASK_BUCKETS.byKey.Overdue
  );
}

function isTaskDoneRecord(
  task: TaskRecord,
  workflowState?: WorkflowStateRecord,
): boolean {
  return (
    isTaskCompleted(task) ||
    workflowState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed ||
    workflowState?.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled
  );
}

function hasTaskAdeBinding(
  task: TaskRecord,
  bindingsByTaskId: ReadonlyMap<TaskId, readonly AdeThreadBinding[]>,
): boolean {
  if (task.delegatedBindingId !== null) return true;
  const list = bindingsByTaskId.get(task.id);
  return Boolean(list && list.length > 0);
}

export function computeTasksStats(
  allTasks: readonly TaskRecord[],
  todayStr: string,
  workflowStateById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
  bindingsByTaskId: ReadonlyMap<TaskId, readonly AdeThreadBinding[]>,
): TasksStats {
  let open = 0;
  let completed = 0;
  let today = 0;
  let overdue = 0;
  let anytime = 0;
  let ade = 0;

  for (const task of allTasks) {
    if (task.trashedAt !== null) continue;
    const wf = workflowStateById.get(task.statusId);
    const done = isTaskDoneRecord(task, wf);
    if (!done) {
      open += 1;
      if (task.scheduledDate === todayStr) today += 1;
      if (task.scheduledDate === null) anytime += 1;
      if (isTaskOverdueRecord(task, todayStr, wf)) overdue += 1;
    } else {
      completed += 1;
    }
    if (hasTaskAdeBinding(task, bindingsByTaskId)) ade += 1;
  }
  const total = open + completed;
  const completionPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { open, completed, total, completionPercent, today, overdue, anytime, ade };
}

export function collectTaskAvailableTags(
  allTasks: readonly TaskRecord[],
): ReadonlyArray<readonly [string, number]> {
  const counts = new Map<string, number>();
  for (const task of allTasks) {
    const tags = new Set([
      ...task.tags,
      ...extractInlineTags(task.title),
      ...extractInlineTags(task.descriptionMarkdown),
    ]);
    for (const tag of tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 14);
}

export function filterWorkspaceTasks(options: {
  readonly allTasks: readonly TaskRecord[];
  readonly todayStr: string;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly statusIdFilter: WorkflowStateId | null;
  readonly priorityFilter: TaskPriority | null;
  readonly projectFilter: ProjectId | null;
  readonly spaceFilter?: TaskRecord["spaceId"] | null | undefined;
  readonly tagFilter?: string | undefined;
  readonly searchQuery: string;
  readonly recentlyCompletedIds: ReadonlySet<TaskId>;
  readonly workflowStateById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>;
  readonly bindingsByTaskId: ReadonlyMap<TaskId, readonly AdeThreadBinding[]>;
  readonly projectById?: ReadonlyMap<ProjectId, ProjectRecord> | undefined;
  readonly filterRules?: readonly ActiveFilterRule[] | undefined;
}): readonly TaskRecord[] {
  const {
    allTasks,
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
    workflowStateById,
    bindingsByTaskId,
    projectById,
    filterRules = [],
  } = options;
  const q = searchQuery.trim().toLowerCase();
  const normalizedTag = (tagFilter ?? "").trim().replace(/^#+/u, "");

  return allTasks.filter((task) => {
    if (task.trashedAt !== null) return false;
    const wf = workflowStateById.get(task.statusId);
    const done = isTaskDoneRecord(task, wf);

    if (statusFilter === "open" && done && !recentlyCompletedIds.has(task.id)) return false;
    if (statusFilter === "completed" && !done) return false;

    if (groupFilter === "today" && task.scheduledDate !== todayStr) return false;
    if (groupFilter === "overdue" && !isTaskOverdueRecord(task, todayStr, wf)) return false;
    if (groupFilter === "anytime" && (done || task.scheduledDate !== null)) return false;
    if (groupFilter === "ade" && !hasTaskAdeBinding(task, bindingsByTaskId)) return false;

    if (statusIdFilter !== null && task.statusId !== statusIdFilter) return false;
    if (priorityFilter !== null && task.priority !== priorityFilter) return false;
    if (projectFilter !== null && task.projectId !== projectFilter) return false;
    if (spaceFilter && task.spaceId !== spaceFilter) return false;
    if (normalizedTag) {
      const tags = [...new Set([...task.tags, ...extractInlineTags(task.descriptionMarkdown)])];
      if (!tags.some((tag) => tagMatchesHierarchyFilter(tag, normalizedTag))) return false;
    }
    if (filterRules.length > 0 && !matchesTaskFilterRules(task, filterRules)) return false;

    if (q) {
      const projectName = task.projectId ? (projectById?.get(task.projectId)?.name ?? "") : "";
      const inlineTags = extractInlineTags(task.descriptionMarkdown).join(" ");
      const hay = `${task.taskKey ?? ""} ${task.title} ${task.descriptionText} ${task.descriptionMarkdown} ${task.tags.join(" ")} ${inlineTags} ${projectName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function groupTasksIntoBuckets(options: {
  readonly filteredTasks: readonly TaskRecord[];
  readonly recentlyCompletedIds: ReadonlySet<TaskId>;
  readonly statusFilter: TaskStatusFilter;
  readonly todayStr: string;
  readonly workflowStateById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>;
}): TasksBucketedGroups {
  const { filteredTasks, recentlyCompletedIds, statusFilter, todayStr, workflowStateById } = options;

  const projectedItems = filteredTasks.map((task) => {
    const wf = workflowStateById.get(task.statusId);
    const forceOpen = statusFilter === "open" && recentlyCompletedIds.has(task.id);
    return {
      ...task,
      ...(forceOpen ? { completedAt: null, canceledAt: null } : {}),
      statusCategory: forceOpen ? ("unstarted" as const) : wf?.category,
    };
  });

  const originalById = new Map<TaskId, TaskRecord>(filteredTasks.map((t) => [t.id, t]));
  const projected = groupProjectionTasksByBucket(projectedItems, todayStr);
  const unwrap = (list: readonly { readonly id: TaskId }[]): TaskRecord[] =>
    list.map((entry) => originalById.get(entry.id) ?? (entry as TaskRecord));

  return {
    overdue: unwrap(projected.overdue),
    today: unwrap(projected.today),
    tomorrow: unwrap(projected.tomorrow),
    week: unwrap(projected.week),
    upcoming: unwrap(projected.upcoming),
    anytime: unwrap(projected.anytime),
    completed: unwrap(projected.completed),
  };
}

export function buildVisibleOrderedTasks(options: {
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroupBy?: ExtendedTasksBoardGroupMode | undefined;
  readonly todayDate?: string | undefined;
  readonly t?: SharedI18nTranslateFn | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly showCompletedInAll: boolean;
  readonly filteredTasks: readonly TaskRecord[];
  readonly bucketedGroups: TasksBucketedGroups;
}): readonly TaskRecord[] {
  const {
    viewMode,
    boardGroupBy,
    todayDate,
    t,
    workflowStates,
    projects,
    groupFilter,
    statusFilter,
    showCompletedInAll,
    filteredTasks,
    bucketedGroups,
  } = options;
  if (viewMode === "board" && todayDate && t) {
    return buildTasksBoardColumns({
      tasks: filteredTasks,
      groupBy: boardGroupBy ?? "schedule",
      todayDate,
      t,
      workflowStates,
      projects,
    }).flatMap((column) => column.items);
  }
  if (viewMode !== "list" || groupFilter !== "all" || statusFilter === "completed") {
    return filteredTasks;
  }
  const order: TaskRecord[] = [
    ...bucketedGroups.overdue,
    ...bucketedGroups.today,
    ...bucketedGroups.tomorrow,
    ...bucketedGroups.week,
    ...bucketedGroups.upcoming,
    ...bucketedGroups.anytime,
  ];
  if (statusFilter === "all" && showCompletedInAll) order.push(...bucketedGroups.completed);
  return order;
}

export function buildTaskKpiGroups(
  stats: TasksStats,
  t: SharedI18nTranslateFn,
): readonly TaskKpiGroup[] {
  return [
    { key: "all", label: t("tasks.groupAll"), count: stats.open },
    { key: "today", label: t("tasks.groupToday"), count: stats.today },
    { key: "overdue", label: t("tasks.groupOverdue"), count: stats.overdue, tone: "warning" },
    { key: "anytime", label: t("tasks.groupAnytime"), count: stats.anytime },
    { key: "ade", label: t("tasks.groupAde"), count: stats.ade, tone: "primary" },
  ];
}
