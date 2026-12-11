import {
  classifyTaskBucket,
  formatLocalIsoDate,
  groupProjectionTasksByBucket,
  isTaskCompleted,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  shiftLocalCalendarDate,
  TASK_PRIORITIES,
  type ProjectId,
  type ProjectRecord,
  type TaskPriority,
  type TaskRecord,
  type TaskScheduleSlot,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import {
  getTaskPriorityLabelKey,
  getWorkflowStateCategoryStyle,
  TASK_PRIORITY_STYLES,
} from "../shared/task-presenters.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import type { ExtendedTasksBoardGroupMode } from "./types.ts";

export interface BoardColumnDef {
  readonly id: string;
  readonly title: string;
  readonly accentClass: string;
  readonly items: readonly TaskRecord[];
  readonly droppable: boolean;
  readonly targetScheduledDate?: string | null | undefined;
  readonly targetPriority?: TaskPriority | undefined;
  readonly targetStatusId?: WorkflowStateId | undefined;
  readonly targetProjectId?: ProjectId | null | undefined;
}

function buildStatusBoardColumns(tasks: readonly TaskRecord[], workflowStates: readonly WorkflowStateRecord[]): readonly BoardColumnDef[] {
  const sortedStates = [...workflowStates].sort((a, b) => a.position - b.position);
  const byStatus = new Map<WorkflowStateId, TaskRecord[]>();
  for (const st of sortedStates) byStatus.set(st.id, []);
  for (const task of tasks) byStatus.get(task.statusId)?.push(task);
  return sortedStates.map((st) => ({
    id: `status:${st.id}`,
    title: st.name,
    accentClass: getWorkflowStateCategoryStyle(st.category).dotClass,
    items: byStatus.get(st.id) ?? [],
    droppable: true,
    targetStatusId: st.id,
  }));
}

function buildProjectBoardColumns(
  tasks: readonly TaskRecord[],
  projects: readonly ProjectRecord[],
  t: SharedI18nTranslateFn,
): readonly BoardColumnDef[] {
  const byProj = new Map<string, TaskRecord[]>();
  for (const p of projects) byProj.set(p.id, []);
  const unassigned: TaskRecord[] = [];
  for (const task of tasks) {
    const bucket = task.projectId ? byProj.get(task.projectId) : undefined;
    if (bucket) bucket.push(task);
    else unassigned.push(task);
  }
  return [
    ...projects.filter((p) => p.archivedAt === null).map((p) => ({
      id: `project:${p.id}`,
      title: `${p.keyPrefix} · ${p.name}`,
      accentClass: "bg-indigo-500",
      items: byProj.get(p.id) ?? [],
      droppable: true,
      targetProjectId: p.id,
    })),
    {
      id: "project:none",
      title: t("tasks.noProjectOption"),
      accentClass: "bg-muted-foreground/50",
      items: unassigned,
      droppable: true,
      targetProjectId: null,
    },
  ];
}

export function buildTasksBoardColumns({
  tasks,
  groupBy,
  todayDate,
  t,
  workflowStates = [],
  projects = [],
}: {
  readonly tasks: readonly TaskRecord[];
  readonly groupBy: ExtendedTasksBoardGroupMode;
  readonly todayDate: string;
  readonly t: SharedI18nTranslateFn;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
}): readonly BoardColumnDef[] {
  if (groupBy === "status") return buildStatusBoardColumns(tasks, workflowStates);
  if (groupBy === "project") return buildProjectBoardColumns(tasks, projects, t);
  if (groupBy === "priority") {
    const buckets: Record<TaskPriority, TaskRecord[]> = { p1: [], p2: [], p3: [], p4: [], none: [] };
    for (const task of tasks) buckets[task.priority].push(task);
    return TASK_PRIORITIES.map((priority) => ({
      id: `priority:${priority}`,
      title: t(getTaskPriorityLabelKey(priority, false)),
      accentClass: TASK_PRIORITY_STYLES[priority].dotClass,
      items: buckets[priority],
      droppable: true,
      targetPriority: priority,
    }));
  }

  const buckets = groupProjectionTasksByBucket(tasks, todayDate);
  const upcomingCombined = [...buckets.tomorrow, ...buckets.week, ...buckets.upcoming];
  const tomorrowDate = shiftDailyDate(todayDate, 1);
  const scheduleCols: BoardColumnDef[] = [];
  if (buckets.overdue.length > 0) {
    scheduleCols.push({ id: "schedule:overdue", title: t("tasks.bucketOverdue"), accentClass: "bg-red-500", items: buckets.overdue, droppable: false });
  }
  scheduleCols.push(
    { id: "schedule:today", title: t("tasks.bucketToday"), accentClass: "bg-warning", items: buckets.today, droppable: true, targetScheduledDate: todayDate },
    { id: "schedule:upcoming", title: t("tasks.boardUpcomingCombined"), accentClass: "bg-sky-500", items: upcomingCombined, droppable: true, targetScheduledDate: tomorrowDate },
    { id: "schedule:anytime", title: t("tasks.bucketAnytime"), accentClass: "bg-muted-foreground/60", items: buckets.anytime, droppable: true, targetScheduledDate: null },
  );
  return scheduleCols;
}

const UPCOMING_COMBINED_BUCKETS = new Set(["tomorrow", "week", "upcoming"]);

export function computeBoardDropSchedulePatch(
  task: TaskRecord,
  column: BoardColumnDef,
  groupBy: ExtendedTasksBoardGroupMode,
  todayDate: string,
): TaskSchedulePatch | null {
  if (groupBy === "status" && column.targetStatusId) {
    if (task.statusId === column.targetStatusId) return null;
    return { statusId: column.targetStatusId };
  }
  if (groupBy === "project" && column.targetProjectId !== undefined) {
    if (task.projectId === column.targetProjectId) return null;
    return { projectId: column.targetProjectId };
  }
  if (groupBy === "priority" && column.targetPriority) {
    if (task.priority === column.targetPriority) return null;
    return { priority: column.targetPriority };
  }
  if (groupBy === "schedule" && column.targetScheduledDate !== undefined) {
    const currentBucket = classifyTaskBucket(
      {
        completedAt: isTaskCompleted(task) ? (task.completedAt ?? task.updatedAt) : null,
        canceledAt: task.canceledAt,
        scheduledDate: task.scheduledDate,
        dueDate: task.dueDate,
      },
      todayDate,
    );
    const colBucket = column.id.replace("schedule:", "");
    if (colBucket === "upcoming" && UPCOMING_COMBINED_BUCKETS.has(currentBucket)) return null;
    if (currentBucket === colBucket) return null;
    return column.targetScheduledDate === null
      ? { scheduledDate: null, scheduledSlot: null }
      : { scheduledDate: column.targetScheduledDate };
  }
  return null;
}

export function resolveScopedQuickAddOptions(options: {
  readonly rawText: string;
  readonly todayDate: string;
  readonly defaultScheduledDate?: string | null | undefined;
  readonly defaultScheduledSlot?: TaskScheduleSlot | undefined;
  readonly defaultPriority?: TaskPriority | undefined;
  readonly defaultStatusId?: WorkflowStateId | undefined;
  readonly defaultProjectId?: ProjectId | null | undefined;
}): {
  readonly rawText: string;
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly projectId?: ProjectId | null | undefined;
} {
  const {
    rawText,
    todayDate,
    defaultScheduledDate,
    defaultScheduledSlot,
    defaultPriority,
    defaultStatusId,
    defaultProjectId,
  } = options;
  const refDate = parseIsoToLocalCalendarDate(todayDate);
  const parsed = parseQuickTaskSyntax(rawText, refDate);
  let hasExplicitDate = parsed.scheduledDate !== undefined;

  if (
    parsed.scheduledDate === todayDate &&
    (parsed.scheduledSlot !== undefined ||
      parsed.scheduledStartMin !== undefined ||
      parsed.recurrenceRule !== undefined)
  ) {
    const shiftedRef = shiftLocalCalendarDate(refDate, 1);
    const shiftedParsed = parseQuickTaskSyntax(rawText, shiftedRef);
    const hasExplicitTodayKeyword =
      /(?:^|\s)@?(?:today|今天|今日)(?=\s|$)/i.test(rawText) || /(?:今天|今日)/.test(rawText);
    if (
      shiftedParsed.scheduledDate === formatLocalIsoDate(shiftedRef) &&
      !hasExplicitTodayKeyword
    ) {
      hasExplicitDate = false;
    }
  }

  return {
    rawText,
    ...(!hasExplicitDate && defaultScheduledDate !== undefined
      ? { scheduledDate: defaultScheduledDate }
      : {}),
    ...(parsed.scheduledSlot === undefined && defaultScheduledSlot !== undefined
      ? { scheduledSlot: defaultScheduledSlot }
      : {}),
    ...(parsed.priority === undefined && defaultPriority !== undefined
      ? { priority: defaultPriority }
      : {}),
    ...(defaultStatusId !== undefined ? { statusId: defaultStatusId } : {}),
    ...(defaultProjectId !== undefined ? { projectId: defaultProjectId } : {}),
  };
}

export function resolveQuickAddColumnOptions(
  column: BoardColumnDef,
  text: string,
  todayDate: string,
): {
  readonly rawText: string;
  readonly scheduledDate?: string | null | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly statusId?: WorkflowStateId | undefined;
  readonly projectId?: ProjectId | null | undefined;
} {
  const { scheduledSlot: _ignored, ...rest } = resolveScopedQuickAddOptions({
    rawText: text,
    todayDate,
    defaultScheduledDate: column.targetScheduledDate,
    defaultPriority: column.targetPriority,
    defaultStatusId: column.targetStatusId,
    defaultProjectId: column.targetProjectId,
  });
  return rest;
}
