import {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  getTaskProjectionRowKey,
  groupProjectionTasks,
  isTaskOverdue,
  resolveTaskSchedulePresetDate,
  todayLocalDateString,
  type AdeThreadBinding,
  type GroupProjectionTasksOptions,
  type ProjectId,
  type ProjectRecord,
  type TaskDateVisualTone,
  type TaskId,
  type TaskPriority,
  type TaskProjectionItem,
  type TaskProjectionSectionKey,
  type TaskRecord,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";

export {
  classifyTaskDateTone,
  getTaskEffectiveDate,
  isTaskOverdue,
  type TaskDateVisualTone,
  type TaskProjectionItem,
};

export type MobileTaskSectionKey = TaskProjectionSectionKey;

export type MobileTaskSectionTitleKey =
  | "mobile.library.tasksToday"
  | "mobile.library.tasksUpcoming"
  | "mobile.library.tasksNoDate"
  | "mobile.library.tasksCompleted";

export interface MobileTaskSection {
  readonly key: MobileTaskSectionKey;
  readonly titleKey: MobileTaskSectionTitleKey;
  readonly items: readonly TaskProjectionItem[];
}

export type MobileTaskListRow =
  | {
      readonly kind: "header";
      readonly key: string;
      readonly sectionKey: MobileTaskSectionKey;
      readonly titleKey: MobileTaskSectionTitleKey;
      readonly count: number;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly sectionKey: MobileTaskSectionKey;
      readonly item: TaskProjectionItem;
    };

export type TaskPriorityShortKey =
  | "tasks.priorityShortP1"
  | "tasks.priorityShortP2"
  | "tasks.priorityShortP3"
  | "tasks.priorityShortP4";

const SECTION_TITLE_KEYS: Readonly<Record<MobileTaskSectionKey, MobileTaskSectionTitleKey>> = {
  today: "mobile.library.tasksToday",
  upcoming: "mobile.library.tasksUpcoming",
  no_date: "mobile.library.tasksNoDate",
  completed: "mobile.library.tasksCompleted",
};

const PRIORITY_SHORT_KEYS: Readonly<Record<TaskPriority, TaskPriorityShortKey | null>> = {
  p1: "tasks.priorityShortP1",
  p2: "tasks.priorityShortP2",
  p3: "tasks.priorityShortP3",
  p4: "tasks.priorityShortP4",
  none: null,
};

/** Computes tomorrow's local `YYYY-MM-DD` ISO date relative to `todayIso` (or today). */
export function computeTomorrowIsoDate(todayIso?: string): string {
  return resolveTaskSchedulePresetDate("tomorrow", todayIso ?? todayLocalDateString());
}

/** Computes next week's local `YYYY-MM-DD` ISO date (the coming Monday) for quick rescheduling. */
export function computeNextWeekIsoDate(todayIso?: string): string {
  return resolveTaskSchedulePresetDate("next_week", todayIso ?? todayLocalDateString());
}

/** Builds a schedule patch that only touches scheduling fields (never `dueDate`). */
export function buildQuickSchedulePatch(
  task: Pick<TaskRecord, "scheduledStartMin" | "durationMin">,
  scheduledDate: string | null,
): {
  readonly scheduledDate: string | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
} {
  if (scheduledDate === null) {
    return { scheduledDate: null, scheduledStartMin: null, durationMin: null };
  }
  return {
    scheduledDate,
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
  };
}

export type TaskRowMicroIndicatorKind = "note" | "recurrence" | "delegate";

/** Resolves up to 2 subtle 12px trailing micro-indicators for a Things 3-style task row. */
export function resolveTaskRowMicroIndicators(
  task: Pick<TaskRecord, "descriptionMarkdown" | "descriptionText" | "recurrenceRule" | "delegatedBindingId">,
): readonly TaskRowMicroIndicatorKind[] {
  const indicators: TaskRowMicroIndicatorKind[] = [];
  if (task.descriptionMarkdown.trim().length > 0 || task.descriptionText.trim().length > 0) {
    indicators.push("note");
  }
  if (task.recurrenceRule) {
    indicators.push("recurrence");
  }
  if (task.delegatedBindingId) {
    indicators.push("delegate");
  }
  return indicators.slice(0, 2);
}

/** Maps a task's optional priority to its symmetric `@inkade/i18n` short label key. */
export function resolveTaskPriorityLabelKey(
  priority: TaskPriority | null | undefined,
): TaskPriorityShortKey | null {
  if (!priority) return null;
  return PRIORITY_SHORT_KEYS[priority] ?? null;
}

/** Returns true when a first-class `TaskRecord` is completed or canceled by timestamp or workflow state category. */
export function isTaskRecordDone(
  task: Pick<TaskRecord, "completedAt" | "canceledAt" | "statusId"> & {
    readonly statusCategory?: WorkflowStateRecord["category"] | undefined;
  },
  workflowState?: Pick<WorkflowStateRecord, "category"> | null,
): boolean {
  if (task.completedAt !== null || task.canceledAt !== null) return true;
  const cat = workflowState?.category ?? task.statusCategory;
  return cat === "completed" || cat === "canceled";
}

/** Enriches `TaskRecord[]` with workflow state category and AI delegation counts for `@inkade/core` projection grouping. */
export function enrichTasksForProjection(
  tasks: readonly TaskRecord[],
  workflowStatesById: ReadonlyMap<WorkflowStateId, WorkflowStateRecord>,
): readonly TaskProjectionItem[] {
  return tasks.map((task) => {
    const state = workflowStatesById.get(task.statusId);
    return {
      ...task,
      ...(state ? { statusCategory: state.category } : {}),
      assignedBindingCount: task.delegatedBindingId ? 1 : 0,
    };
  });
}

export function resolveTaskBinding(
  task: Pick<TaskRecord, "delegatedBindingId">,
  bindingsById: ReadonlyMap<string, AdeThreadBinding>,
): AdeThreadBinding | null {
  if (!task.delegatedBindingId) return null;
  return bindingsById.get(task.delegatedBindingId) ?? null;
}

export function resolveTaskProject(
  task: Pick<TaskRecord, "projectId">,
  projectsById: ReadonlyMap<ProjectId, ProjectRecord>,
): ProjectRecord | null {
  if (!task.projectId) return null;
  return projectsById.get(task.projectId) ?? null;
}

export function resolveTaskById(
  tasks: readonly TaskRecord[],
  taskId: TaskId | string | null | undefined,
): TaskRecord | null {
  if (!taskId) return null;
  return tasks.find((t) => t.id === taskId) ?? null;
}

export type GroupMobileTasksOptions = Pick<
  GroupProjectionTasksOptions,
  "todayIso" | "spaceId" | "projectId" | "includeCompleted" | "query"
>;

/** Buckets first-class tasks into Today, Upcoming, No Date, and Completed using `@inkade/core`. */
export function groupMobileTasks(
  tasks: readonly TaskProjectionItem[],
  options?: GroupMobileTasksOptions,
): readonly MobileTaskSection[] {
  return groupProjectionTasks(tasks, options).map((section) => ({
    key: section.key,
    titleKey: SECTION_TITLE_KEYS[section.key],
    items: section.items,
  }));
}

/** Flattens grouped task sections into a single virtualized list array for `LegendList`. */
export function flattenTaskSections(
  sections: readonly MobileTaskSection[],
): readonly MobileTaskListRow[] {
  const rows: MobileTaskListRow[] = [];
  for (const section of sections) {
    rows.push({
      kind: "header",
      key: `section:${section.key}`,
      sectionKey: section.key,
      titleKey: section.titleKey,
      count: section.items.length,
    });
    for (const item of section.items) {
      rows.push({
        kind: "task",
        key: getTaskProjectionRowKey(item),
        sectionKey: section.key,
        item,
      });
    }
  }
  return rows;
}
