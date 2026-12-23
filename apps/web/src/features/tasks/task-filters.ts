import {
  SAVED_VIEW_BOARD_GROUPS,
  SAVED_VIEW_TASK_STATUS_FILTERS,
  TASK_RECURRENCE_RULES,
  TASKS_STATUS_FILTERS,
  type ProjectId,
  type SavedViewTaskFilter,
  type SpaceId,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TasksStatusFilter,
  type WorkflowStateId,
} from "@inkade/core";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  buildTaskSeedRules,
  deriveTaskRuleScalars,
  fromSavedViewFilterRules,
  hasTopBarStatusFilter,
  normalizeTaskRules,
  toSavedViewFilterRules,
} from "./tasks-filter-rules.ts";
import type {
  ExtendedTasksBoardGroupMode,
  TaskGroupFilter,
  TaskStatusFilter,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "./types.ts";

export interface TaskFilterState {
  readonly status: TaskStatusFilter;
  readonly statusId: WorkflowStateId | null;
  readonly priority: TaskPriority | null;
  readonly projectId: ProjectId | null;
  readonly spaceId: SpaceId | null;
  readonly tag: string | null;
  readonly query: string;
}

export const DEFAULT_TASK_FILTER_STATE: TaskFilterState = {
  status: SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Open,
  statusId: null,
  priority: null,
  projectId: null,
  spaceId: null,
  tag: null,
  query: "",
};

export function countActiveTaskFilters(filters: TaskFilterState): number {
  return (
    (filters.statusId !== null ? 1 : 0) +
    (filters.priority !== null ? 1 : 0) +
    (filters.projectId !== null ? 1 : 0) +
    (filters.spaceId !== null ? 1 : 0) +
    (filters.tag !== null ? 1 : 0)
  );
}

export function serializeTaskFilterToUrl(
  filters: TaskFilterState,
): Pick<TasksViewUrlState, "statusId" | "priority" | "project" | "space" | "tag" | "q"> {
  return {
    statusId: filters.statusId ?? undefined,
    priority: filters.priority ?? undefined,
    project: filters.projectId ?? undefined,
    space: filters.spaceId ?? undefined,
    tag: filters.tag ?? undefined,
    q: filters.query.length > 0 ? filters.query : undefined,
  };
}

export function serializeTaskFilterToSavedView(
  filters: TaskFilterState,
  options: {
    readonly viewMode: TasksWorkspaceMode;
    readonly boardGroupBy: ExtendedTasksBoardGroupMode;
    readonly groupFilter: TaskGroupFilter;
    readonly statusFilter: TaskStatusFilter;
    readonly filterRules?: readonly ActiveFilterRule[] | undefined;
  },
): SavedViewTaskFilter {
  const cleanQuery = filters.query.trim();
  const normalizedRules = options.filterRules
    ? normalizeTaskRules(options.filterRules)
    : normalizeTaskRules(buildTaskSeedRules({ ...filters, status: options.statusFilter }));
  const scalars = deriveTaskRuleScalars(normalizedRules);
  const savedRules = toSavedViewFilterRules(normalizedRules);
  const resolvedStatus = options.filterRules ? scalars.statusFilter : options.statusFilter;

  return {
    viewMode: options.viewMode,
    boardGroup: options.boardGroupBy,
    group: options.groupFilter,
    status: resolvedStatus,
    ...(scalars.statusIdFilter !== null ? { statusId: scalars.statusIdFilter } : {}),
    ...(scalars.priorityFilter !== null ? { priority: scalars.priorityFilter } : {}),
    ...(scalars.projectFilter !== null ? { projectId: scalars.projectFilter } : {}),
    ...(scalars.spaceFilter !== null ? { spaceId: scalars.spaceFilter } : {}),
    ...(scalars.tagFilter ? { tag: scalars.tagFilter } : {}),
    ...(cleanQuery ? { query: cleanQuery } : {}),
    ...(savedRules.length > 0 ? { rules: savedRules } : {}),
  };
}

function toExtendedBoardGroupMode(
  raw: SavedViewTaskFilter["boardGroup"],
): ExtendedTasksBoardGroupMode {
  return raw === SAVED_VIEW_BOARD_GROUPS.byKey.Priority ||
    raw === SAVED_VIEW_BOARD_GROUPS.byKey.Status ||
    raw === SAVED_VIEW_BOARD_GROUPS.byKey.Project
    ? raw
    : SAVED_VIEW_BOARD_GROUPS.byKey.Schedule;
}

export function deserializeSavedViewTaskFilter(tf: SavedViewTaskFilter): {
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroup: ExtendedTasksBoardGroupMode;
  readonly group: TaskGroupFilter;
  readonly resolvedStatus: TasksStatusFilter;
  readonly filterState: TaskFilterState;
  readonly filterRules: readonly ActiveFilterRule[];
} {
  const hasExplicitRules = Boolean(tf.rules && tf.rules.length > 0);
  if (hasExplicitRules) {
    const filterRules = fromSavedViewFilterRules(tf.rules);
    const scalars = deriveTaskRuleScalars(filterRules);
    const hasStatusRule = hasTopBarStatusFilter(filterRules);
    const rawStatus: TaskStatusFilter = hasStatusRule
      ? scalars.statusFilter
      : (tf.status ?? "open");
    const resolvedStatus: TasksStatusFilter =
      rawStatus === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed
        ? TASKS_STATUS_FILTERS.byKey.Done
        : rawStatus;

    return {
      viewMode: tf.viewMode ?? "list",
      boardGroup: toExtendedBoardGroupMode(tf.boardGroup),
      group: tf.group ?? "all",
      resolvedStatus,
      filterState: {
        status:
          resolvedStatus === TASKS_STATUS_FILTERS.byKey.Done
            ? SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed
            : resolvedStatus,
        statusId: scalars.statusIdFilter,
        priority: scalars.priorityFilter,
        projectId: scalars.projectFilter,
        spaceId: scalars.spaceFilter,
        tag: scalars.tagFilter || null,
        query: tf.query ?? "",
      },
      filterRules,
    };
  }

  const resolvedStatus: TasksStatusFilter =
    tf.status === SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed
      ? TASKS_STATUS_FILTERS.byKey.Done
      : (tf.status ?? TASKS_STATUS_FILTERS.byKey.All);
  const filterState: TaskFilterState = {
    status:
      resolvedStatus === TASKS_STATUS_FILTERS.byKey.Done
        ? SAVED_VIEW_TASK_STATUS_FILTERS.byKey.Completed
        : resolvedStatus,
    statusId: tf.statusId ?? null,
    priority: tf.priority ?? null,
    projectId: tf.projectId ?? null,
    spaceId: tf.spaceId ?? null,
    tag: tf.tag ?? null,
    query: tf.query ?? "",
  };
  return {
    viewMode: tf.viewMode ?? "list",
    boardGroup: toExtendedBoardGroupMode(tf.boardGroup),
    group: tf.group ?? "all",
    resolvedStatus,
    filterState,
    filterRules: normalizeTaskRules(buildTaskSeedRules(filterState)),
  };
}

export function findPresetRecurrenceRule(
  rule: string,
): TaskRecurrencePreset | null {
  for (const preset of TASK_RECURRENCE_RULES.values) {
    if (preset === rule) return preset;
  }
  return null;
}
