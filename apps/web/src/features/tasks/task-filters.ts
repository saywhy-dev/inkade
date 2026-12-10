import {
  TASK_RECURRENCE_RULES,
  type SavedViewTaskFilter,
  type SpaceId,
  type TaskPriority,
  type TasksStatusFilter,
  type TaskSourceEngine,
} from "@inkade/core";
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
  },
): SavedViewTaskFilter {
  const cleanQuery = filters.query.trim();
  return {
    viewMode: options.viewMode,
    boardGroup: options.boardGroupBy,
    group: options.groupFilter,
    status: options.statusFilter,
    ...(filters.priority !== null ? { priority: filters.priority } : {}),
    ...(filters.sourceEngine !== null ? { sourceEngine: filters.sourceEngine } : {}),
    ...(filters.spaceId !== null ? { spaceId: filters.spaceId } : {}),
    ...(filters.tag !== null ? { tag: filters.tag } : {}),
    ...(cleanQuery ? { query: cleanQuery } : {}),
  };
}

export function deserializeSavedViewTaskFilter(tf: SavedViewTaskFilter): {
  readonly viewMode: TasksWorkspaceMode;
  readonly boardGroup: TasksBoardGroupMode;
  readonly group: TaskGroupFilter;
  readonly resolvedStatus: TasksStatusFilter;
  readonly filterState: TaskFilterState;
} {
  const resolvedStatus: TasksStatusFilter =
    tf.status === "completed" ? "done" : (tf.status ?? "all");
  return {
    viewMode: tf.viewMode ?? "list",
    boardGroup: tf.boardGroup ?? "schedule",
    group: tf.group ?? "all",
    resolvedStatus,
    filterState: {
      status: resolvedStatus === "done" ? "completed" : resolvedStatus,
      priority: tf.priority ?? null,
      sourceEngine:
        tf.sourceEngine && tf.sourceEngine !== "all" ? tf.sourceEngine : null,
      spaceId: tf.spaceId ?? null,
      tag: tf.tag ?? null,
      query: tf.query ?? "",
    },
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
