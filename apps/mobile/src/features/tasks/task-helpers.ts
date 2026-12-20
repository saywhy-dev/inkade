import {
  classifyTaskDateTone,
  formatLocalIsoDate,
  getTaskEffectiveDate,
  getTaskProjectionRowKey,
  groupProjectionTasks,
  isTaskOverdue,
  parseLocalIsoDate,
  resolveTaskSchedulePresetDate,
  shiftLocalCalendarDate,
  slotForScheduledStartMin,
  todayLocalDateString,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STATE_CATEGORIES,
  type AdeThreadBinding,
  type GroupProjectionTasksOptions,
  type ProjectId,
  type ProjectRecord,
  type SpaceId,
  type TaskDateVisualTone,
  type TaskId,
  type TaskPriority,
  type TaskProjectionItem,
  type TaskProjectionSectionKey,
  type TaskRecord,
  type TaskScheduleSlot,
  type UpdateTaskInput,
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
  task: Pick<TaskRecord, "scheduledStartMin" | "durationMin"> & {
    readonly scheduledDate?: string | null | undefined;
    readonly scheduledEndDate?: string | null | undefined;
    readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  },
  scheduledDate: string | null,
): {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null;
  readonly scheduledSlot?: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
} {
  if (scheduledDate === null) {
    return {
      scheduledDate: null,
      ...(task.scheduledEndDate !== undefined ? { scheduledEndDate: null } : {}),
      ...(task.scheduledSlot !== undefined ? { scheduledSlot: null } : {}),
      scheduledStartMin: null,
      durationMin: null,
    };
  }
  const shiftedEnd = shiftTaskScheduledEndDate(
    task.scheduledDate,
    task.scheduledEndDate,
    scheduledDate,
  );
  return {
    scheduledDate,
    ...(task.scheduledEndDate !== undefined ? { scheduledEndDate: shiftedEnd } : {}),
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
  };
}

/** Resolves the device's active IANA timezone, falling back cleanly to `"UTC"`. */
export function resolveDeviceTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!zone) return "UTC";
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    /* intentional-fallback: invalid or stripped runtime Intl timezone defaults safely to UTC. */
    return "UTC";
  }
}

/**
 * Converts an inclusive `[startIsoDate, endIsoDate]` local calendar-date window into half-open
 * `[startUtcIso, endExclusiveUtcIso)` UTC instant strings matching the device's local midnight.
 */
export function localIsoDateRangeToUtcBounds(
  startIsoDate: string,
  endIsoDate: string,
): { readonly start: string; readonly end: string } {
  const startDate = parseLocalIsoDate(startIsoDate) ?? new Date();
  const endDate = parseLocalIsoDate(endIsoDate) ?? startDate;
  const startInstant = new Date(
    startDate.getFullYear(),
    startDate.getMonth(),
    startDate.getDate(),
    0,
    0,
    0,
    0,
  );
  const endNextDay = shiftLocalCalendarDate(endDate, 1);
  const endInstant = new Date(
    endNextDay.getFullYear(),
    endNextDay.getMonth(),
    endNextDay.getDate(),
    0,
    0,
    0,
    0,
  );
  return {
    start: startInstant.toISOString(),
    end: endInstant.toISOString(),
  };
}

/** Shifts a multi-day task's `scheduledEndDate` by the same local calendar delta as `scheduledDate`. */
function shiftTaskScheduledEndDate(
  prevStartDate: string | null | undefined,
  prevEndDate: string | null | undefined,
  nextStartDate: string | null,
): string | null {
  if (nextStartDate === null || !prevEndDate) return null;
  if (!prevStartDate) {
    return prevEndDate >= nextStartDate ? prevEndDate : nextStartDate;
  }
  const prevStart = parseLocalIsoDate(prevStartDate);
  const nextStart = parseLocalIsoDate(nextStartDate);
  const prevEnd = parseLocalIsoDate(prevEndDate);
  if (!prevStart || !nextStart || !prevEnd) {
    return prevEndDate >= nextStartDate ? prevEndDate : nextStartDate;
  }
  const deltaDays = Math.round(
    (Date.UTC(nextStart.getFullYear(), nextStart.getMonth(), nextStart.getDate()) -
      Date.UTC(prevStart.getFullYear(), prevStart.getMonth(), prevStart.getDate())) /
      86_400_000,
  );
  const shifted = formatLocalIsoDate(shiftLocalCalendarDate(prevEnd, deltaDays));
  return shifted >= nextStartDate ? shifted : nextStartDate;
}

export interface NormalizedScheduleUpdate {
  readonly patch: UpdateTaskInput;
  readonly previousPatch: UpdateTaskInput;
}

/**
 * Normalizes schedule patches so clearing `scheduledDate` always clears `scheduledEndDate`,
 * `scheduledSlot`, `scheduledStartMin`, and `durationMin`, while moving dates shifts multi-day
 * spans and updates `scheduledSlot` consistently when a start minute changes.
 */
export function normalizeTaskSchedulePatch(
  task: Pick<
    TaskRecord,
    "scheduledDate" | "scheduledEndDate" | "scheduledSlot" | "scheduledStartMin" | "durationMin"
  >,
  rawPatch: {
    readonly scheduledDate?: string | null | undefined;
    readonly scheduledEndDate?: string | null | undefined;
    readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
    readonly scheduledStartMin?: number | null | undefined;
    readonly durationMin?: number | null | undefined;
  },
): NormalizedScheduleUpdate {
  const previousPatch: {
    scheduledDate: string | null;
    scheduledEndDate: string | null;
    scheduledSlot: TaskScheduleSlot | null;
    scheduledStartMin: number | null;
    durationMin: number | null;
  } = {
    scheduledDate: task.scheduledDate,
    scheduledEndDate: task.scheduledEndDate ?? null,
    scheduledSlot: task.scheduledSlot,
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
  };

  if (rawPatch.scheduledDate === null) {
    return {
      patch: {
        scheduledDate: null,
        scheduledEndDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
      },
      previousPatch,
    };
  }

  const nextScheduledDate =
    rawPatch.scheduledDate !== undefined ? rawPatch.scheduledDate : task.scheduledDate;
  let nextEndDate = rawPatch.scheduledEndDate;
  if (
    nextEndDate === undefined &&
    rawPatch.scheduledDate !== undefined &&
    task.scheduledEndDate != null
  ) {
    nextEndDate = shiftTaskScheduledEndDate(
      task.scheduledDate,
      task.scheduledEndDate,
      rawPatch.scheduledDate,
    );
  }

  let nextSlot = rawPatch.scheduledSlot;
  if (nextSlot === undefined && rawPatch.scheduledStartMin !== undefined) {
    nextSlot =
      rawPatch.scheduledStartMin === null
        ? null
        : slotForScheduledStartMin(rawPatch.scheduledStartMin);
  }

  return {
    patch: {
      ...(rawPatch.scheduledDate !== undefined ? { scheduledDate: nextScheduledDate } : {}),
      ...(nextEndDate !== undefined ? { scheduledEndDate: nextEndDate } : {}),
      ...(nextSlot !== undefined ? { scheduledSlot: nextSlot } : {}),
      ...(rawPatch.scheduledStartMin !== undefined
        ? { scheduledStartMin: rawPatch.scheduledStartMin }
        : {}),
      ...(rawPatch.durationMin !== undefined ? { durationMin: rawPatch.durationMin } : {}),
    },
    previousPatch,
  };
}

/** Filters workflow states to only those applicable to a task's `(spaceId, projectId)` scope. */
export function filterWorkflowStatesForTaskScope(
  workflowStates: readonly WorkflowStateRecord[],
  spaceId: SpaceId | null | undefined,
  projectId: ProjectId | null | undefined,
): readonly WorkflowStateRecord[] {
  return workflowStates.filter((state) => {
    if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return true;
    if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) return Boolean(spaceId && state.scopeId === spaceId);
    if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project) return Boolean(projectId && state.scopeId === projectId);
    return false;
  });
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
  return cat === WORKFLOW_STATE_CATEGORIES.byKey.Completed || cat === WORKFLOW_STATE_CATEGORIES.byKey.Canceled;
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
