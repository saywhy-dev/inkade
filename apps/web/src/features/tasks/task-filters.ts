import {
  TASK_RECURRENCE_RULES,
  type SavedViewTaskFilter,
  type SpaceId,
  type TaskPriority,
  type TasksStatusFilter,
  type TaskSourceEngine,
} from "@inkade/core";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  buildTaskSeedRules,
  deriveTaskRuleScalars,
  fromSavedViewFilterRules,
  normalizeTaskRules,
  toSavedViewFilterRules,
} from "./tasks-filter-rules.ts";
import type {
  TaskGroupFilter,
  TasksBoardGroupMode,
  TaskStatusFilter,
  TasksViewUrlState,
  TasksWorkspaceMode,
} from "./types.ts";

export interface TaskFilterState {
  readonly status: TaskStatusFilter;
  readonly priority: TaskPriority | null;
  readonly sourceEngine: TaskSourceEngine | null;
  readonly spaceId: SpaceId | null;
  readonly tag: string | null;
  readonly query: string;
}

export const DEFAULT_TASK_FILTER_STATE: TaskFilterState = {
  status: "open",
  priority: null,
  sourceEngine: null,
  spaceId: null,
  tag: null,
  query: "",
};

export function countActiveTaskFilters(filters: TaskFilterState): number {
  return (
    (filters.priority !== null ? 1 : 0) +
    (filters.sourceEngine !== null ? 1 : 0) +
    (filters.spaceId !== null ? 1 : 0) +
    (filters.tag !== null ? 1 : 0)
  );
}

export function serializeTaskFilterToUrl(
  filters: TaskFilterState,
): Pick<TasksViewUrlState, "priority" | "engine" | "space" | "tag" | "q"> {
  return {
    priority: filters.priority ?? undefined,
    engine: filters.sourceEngine ?? undefined,
    space: filters.spaceId ?? undefined,
    tag: filters.tag ?? undefined,
    q: filters.query.length > 0 ? filters.query : undefined,
  };
}

export function serializeTaskFilterToSavedView(
  filters: TaskFilterState,
  options: {
    readonly viewMode: TasksWorkspaceMode;
    readonly boardGroupBy: TasksBoardGroupMode;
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
    ...(scalars.priorityFilter !== null ? { priority: scalars.priorityFilter } : {}),
    ...(scalars.sourceEngineFilter !== null ? { sourceEngine: scalars.sourceEngineFilter } : {}),
    ...(scalars.spaceFilter !== null ? { spaceId: scalars.spaceFilter } : {}),
    ...(scalars.tagFilter ? { tag: scalars.tagFilter } : {}),
    ...(cleanQuery ? { query: cleanQuery } : {}),
    ...(savedRules.length > 0 ? { rules: savedRules } : {}),
  };
}

export function deserializeSavedViewTaskFilter(tf: SavedViewTaskFilter): {
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroup: TasksBoardGroupMode;
  readonly group: TaskGroupFilter;
  readonly resolvedStatus: TasksStatusFilter;
  readonly filterState: TaskFilterState;
  readonly filterRules: readonly ActiveFilterRule[];
} {
  const hasExplicitRules = Boolean(tf.rules && tf.rules.length > 0);
  if (hasExplicitRules) {
    const filterRules = fromSavedViewFilterRules(tf.rules);
    const scalars = deriveTaskRuleScalars(filterRules);
    const hasStatusRule = filterRules.some((r) => r.dimensionId === "status" && r.values.length > 0);
    const rawStatus: TaskStatusFilter = hasStatusRule
      ? scalars.statusFilter
      : (tf.status ?? "open");
    const resolvedStatus: TasksStatusFilter =
      rawStatus === "completed" ? "done" : rawStatus;

    return {
      viewMode: tf.viewMode ?? "list",
      boardGroup: tf.boardGroup ?? "schedule",
      group: tf.group ?? "all",
      resolvedStatus,
      filterState: {
        status: resolvedStatus === "done" ? "completed" : resolvedStatus,
        priority: scalars.priorityFilter,
        sourceEngine: scalars.sourceEngineFilter,
        spaceId: scalars.spaceFilter,
        tag: scalars.tagFilter ? scalars.tagFilter : null,
        query: tf.query ?? "",
      },
      filterRules,
    };
  }

  const resolvedStatus: TasksStatusFilter =
    tf.status === "completed" ? "done" : (tf.status ?? "all");
  const filterState: TaskFilterState = {
    status: resolvedStatus === "done" ? "completed" : resolvedStatus,
    priority: tf.priority ?? null,
    sourceEngine: tf.sourceEngine && tf.sourceEngine !== "all" ? tf.sourceEngine : null,
    spaceId: tf.spaceId ?? null,
    tag: tf.tag ?? null,
    query: tf.query ?? "",
  };
  return {
    viewMode: tf.viewMode ?? "list",
    boardGroup: tf.boardGroup ?? "schedule",
    group: tf.group ?? "all",
    resolvedStatus,
    filterState,
    filterRules: normalizeTaskRules(buildTaskSeedRules(filterState)),
  };
}

export function findPresetRecurrenceRule(
  rule: string,
): (typeof TASK_RECURRENCE_RULES)[number] | null {
  for (const preset of TASK_RECURRENCE_RULES) {
    if (preset === rule) return preset;
  }
  return null;
}
