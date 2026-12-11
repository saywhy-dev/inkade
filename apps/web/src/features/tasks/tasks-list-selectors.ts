import {
  classifyTaskBucket,
  extractInlineTags,
  groupProjectionTasksByBucket,
  type OutlineNodeId,
  type TaskPriority,
  type TaskSourceEngine,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import { isMarkdownTaskItem } from "../shared/task-presenters.ts";
import { buildTasksBoardColumns } from "./tasks-board-helpers.ts";
import { matchesTaskFilterRules } from "./tasks-filter-rules.ts";
import type {
  TaskGroupFilter,
  TaskKpiGroup,
  TasksBoardGroupMode,
  TasksBucketedGroups,
  TasksStats,
  TaskStatusFilter,
  TasksWorkspaceMode,
} from "./types.ts";

function isOverdueTaskItem(item: WorkspaceTaskItem, todayStr: string): boolean {
  return (
    item.node.checked === false &&
    !item.node.rolledOverToDocId &&
    classifyTaskBucket(
      {
        checked: item.node.checked,
        scheduledDate: item.node.scheduledDate ?? null,
        dueDate: item.node.dueDate ?? null,
      },
      todayStr,
    ) === "overdue"
  );
}

export function computeTasksStats(
  allTasks: readonly WorkspaceTaskItem[],
  todayStr: string,
): TasksStats {
  let open = 0;
  let completed = 0;
  let today = 0;
  let overdue = 0;
  let anytime = 0;
  let ade = 0;
  for (const item of allTasks) {
    const scheduledDate = item.node.scheduledDate ?? null;
    if (item.node.checked === false) {
      open += 1;
      if (scheduledDate === todayStr) today += 1;
      if (scheduledDate === null) anytime += 1;
      if (isOverdueTaskItem(item, todayStr)) overdue += 1;
    } else if (item.node.checked === true) {
      completed += 1;
    }
    if (item.bindings.length > 0) ade += 1;
  }
  const total = allTasks.length;
  const completionPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
  return { open, completed, total, completionPercent, today, overdue, anytime, ade };
}

export function collectTaskAvailableTags(
  allTasks: readonly WorkspaceTaskItem[],
): ReadonlyArray<readonly [string, number]> {
  const counts = new Map<string, number>();
  for (const item of allTasks) {
    const tags = new Set([
      ...item.document.tags,
      ...extractInlineTags(item.node.contentMarkdown),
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
  readonly allTasks: readonly WorkspaceTaskItem[];
  readonly todayStr: string;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly priorityFilter: TaskPriority | null;
  readonly sourceEngineFilter: TaskSourceEngine | null;
  readonly searchQuery: string;
  readonly recentlyCompletedIds: ReadonlySet<OutlineNodeId>;
  /** Full multi-select / exclusion rule set (`is` / `is_any_of` / `is_not`). */
  readonly filterRules?: readonly ActiveFilterRule[] | undefined;
}): readonly WorkspaceTaskItem[] {
  const {
    allTasks,
    todayStr,
    groupFilter,
    statusFilter,
    priorityFilter,
    sourceEngineFilter,
    searchQuery,
    recentlyCompletedIds,
    filterRules = [],
  } = options;
  const q = searchQuery.trim().toLowerCase();
  return allTasks.filter((item) => {
    if (statusFilter === "open" && item.node.checked !== false && !recentlyCompletedIds.has(item.node.id)) {
      return false;
    }
    if (statusFilter === "completed" && item.node.checked !== true) return false;

    const scheduledDate = item.node.scheduledDate ?? null;
    if (groupFilter === "today" && scheduledDate !== todayStr) return false;
    if (groupFilter === "overdue" && !isOverdueTaskItem(item, todayStr)) return false;
    if (groupFilter === "anytime" && (item.node.checked !== false || scheduledDate !== null)) return false;
    if (groupFilter === "ade" && item.bindings.length === 0) return false;

    if (priorityFilter !== null && (item.node.priority ?? "none") !== priorityFilter) return false;
    if (sourceEngineFilter !== null) {
      const itemEngine: TaskSourceEngine = isMarkdownTaskItem(item) ? "markdown" : "outline";
      if (itemEngine !== sourceEngineFilter) return false;
    }
    if (filterRules.length > 0 && !matchesTaskFilterRules(item, filterRules)) return false;
    if (q) {
      const inlineTags = extractInlineTags(item.node.contentMarkdown).join(" ");
      const hay = `${item.node.contentText} ${item.node.contentMarkdown} ${item.document.title} ${item.document.tags.join(" ")} ${inlineTags}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function groupTasksIntoBuckets(options: {
  readonly filteredTasks: readonly WorkspaceTaskItem[];
  readonly recentlyCompletedIds: ReadonlySet<OutlineNodeId>;
  readonly statusFilter: TaskStatusFilter;
  readonly todayStr: string;
}): TasksBucketedGroups {
  const { filteredTasks, recentlyCompletedIds, statusFilter, todayStr } = options;
  if (statusFilter !== "open" || recentlyCompletedIds.size === 0) {
    const projected = groupProjectionTasksByBucket(filteredTasks, todayStr);
    return {
      overdue: [...projected.overdue],
      today: [...projected.today],
      tomorrow: [...projected.tomorrow],
      week: [...projected.week],
      upcoming: [...projected.upcoming],
      anytime: [...projected.anytime],
      completed: [...projected.completed],
    };
  }
  const originalByProxy = new Map<WorkspaceTaskItem, WorkspaceTaskItem>();
  const normalized = filteredTasks.map((item) => {
    if (!recentlyCompletedIds.has(item.node.id)) return item;
    const proxy: WorkspaceTaskItem = { ...item, node: { ...item.node, checked: false } };
    originalByProxy.set(proxy, item);
    return proxy;
  });
  const projected = groupProjectionTasksByBucket(normalized, todayStr);
  const unwrap = (list: readonly WorkspaceTaskItem[]): WorkspaceTaskItem[] =>
    list.map((entry) => originalByProxy.get(entry) ?? entry);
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
  readonly boardGroupBy?: TasksBoardGroupMode | undefined;
  readonly todayDate?: string | undefined;
  readonly t?: SharedI18nTranslateFn | undefined;
  readonly groupFilter: TaskGroupFilter;
  readonly statusFilter: TaskStatusFilter;
  readonly showCompletedInAll: boolean;
  readonly filteredTasks: readonly WorkspaceTaskItem[];
  readonly bucketedGroups: TasksBucketedGroups;
}): readonly WorkspaceTaskItem[] {
  const {
    viewMode,
    boardGroupBy,
    todayDate,
    t,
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
    }).flatMap((column) => column.items);
  }
  if (viewMode !== "list" || groupFilter !== "all" || statusFilter === "completed") {
    return filteredTasks;
  }
  const order: WorkspaceTaskItem[] = [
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
