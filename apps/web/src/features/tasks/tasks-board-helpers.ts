import {
  classifyTaskBucket,
  compareOrderKeys,
  createOrderKeyBetween,
  groupProjectionTasksByBucket,
  isTaskCompleted,
  SAVED_VIEW_BOARD_GROUPS,
  TASK_BUCKETS,
  TASK_PRIORITIES,
  type ProjectId,
  type ProjectRecord,
  type TaskCreateContextDefaults,
  type TaskPriority,
  type TaskRecord,
  type TaskId,
  type WorkflowStateId,
  type WorkflowStateRecord,
} from "@inkade/core";
import { buildClearTaskSchedulePatch } from "@inkade/core/pure";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import type { PragmaticDropEdge } from "../shared/pragmatic-dnd.ts";
import {
  getTaskPriorityLabelKey,
  getWorkflowStateCategoryStyle,
  TASK_PRIORITY_STYLES,
} from "../shared/task-presenters.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import type { ExtendedTasksBoardGroupMode } from "./types.ts";

/** Board order is the global fractional orderKey, never array insertion order. */
export function sortTasksByOrderKey(tasks: readonly TaskRecord[]): readonly TaskRecord[] {
  return [...tasks].sort((a, b) => compareOrderKeys(a.orderKey, b.orderKey));
}

/**
 * Fractional orderKey for dropping `sourceTaskId` at `edge` of `targetTaskId` in a column.
 * `targetTaskId === null` means the tail of the column. Returns null for a no-op move.
 */
export function resolveBoardReorderOrderKey({
  items,
  sourceTaskId,
  targetTaskId,
  edge,
}: {
  readonly items: readonly TaskRecord[];
  readonly sourceTaskId: TaskId;
  readonly targetTaskId: TaskId | null;
  readonly edge: PragmaticDropEdge;
}): string | null {
  const ordered = sortTasksByOrderKey(items);
  const sourceIndex = ordered.findIndex((task) => task.id === sourceTaskId);
  const remaining = ordered.filter((task) => task.id !== sourceTaskId);
  let insertAt = remaining.length;
  if (targetTaskId !== null) {
    const targetIndex = remaining.findIndex((task) => task.id === targetTaskId);
    if (targetIndex === -1) return null;
    insertAt = targetIndex + (edge === "bottom" ? 1 : 0);
  }
  if (sourceIndex >= 0 && insertAt === sourceIndex) return null;
  const prevTask = insertAt > 0 ? remaining[insertAt - 1] : undefined;
  const nextTask = insertAt < remaining.length ? remaining[insertAt] : undefined;
  const prevKey = prevTask?.orderKey ?? null;
  const nextKey = nextTask?.orderKey ?? null;
  if (prevKey !== null && nextKey !== null && prevKey >= nextKey) return null;
  return createOrderKeyBetween(prevKey, nextKey);
}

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
    items: sortTasksByOrderKey(byStatus.get(st.id) ?? []),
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
      items: sortTasksByOrderKey(byProj.get(p.id) ?? []),
      droppable: true,
      targetProjectId: p.id,
    })),
    {
      id: "project:none",
      title: t("tasks.noProjectOption"),
      accentClass: "bg-muted-foreground/50",
      items: sortTasksByOrderKey(unassigned),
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
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Status) return buildStatusBoardColumns(tasks, workflowStates);
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Project) return buildProjectBoardColumns(tasks, projects, t);
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Priority) {
    const buckets: Record<TaskPriority, TaskRecord[]> = { p1: [], p2: [], p3: [], p4: [], none: [] };
    for (const task of tasks) buckets[task.priority].push(task);
    return TASK_PRIORITIES.values.map((priority) => ({
      id: `priority:${priority}`,
      title: t(getTaskPriorityLabelKey(priority, false)),
      accentClass: TASK_PRIORITY_STYLES[priority].dotClass,
      items: sortTasksByOrderKey(buckets[priority]),
      droppable: true,
      targetPriority: priority,
    }));
  }

  const buckets = groupProjectionTasksByBucket(tasks, todayDate);
  const upcomingCombined = [...buckets.tomorrow, ...buckets.week, ...buckets.upcoming];
  const tomorrowDate = shiftDailyDate(todayDate, 1);
  const scheduleCols: BoardColumnDef[] = [];
  if (buckets.overdue.length > 0) {
    scheduleCols.push({ id: "schedule:overdue", title: t("tasks.bucketOverdue"), accentClass: "bg-red-500", items: sortTasksByOrderKey(buckets.overdue), droppable: false });
  }
  scheduleCols.push(
    { id: "schedule:today", title: t("tasks.bucketToday"), accentClass: "bg-warning", items: sortTasksByOrderKey(buckets.today), droppable: true, targetScheduledDate: todayDate },
    { id: "schedule:upcoming", title: t("tasks.boardUpcomingCombined"), accentClass: "bg-sky-500", items: sortTasksByOrderKey(upcomingCombined), droppable: true, targetScheduledDate: tomorrowDate },
    { id: "schedule:anytime", title: t("tasks.bucketAnytime"), accentClass: "bg-muted-foreground/60", items: sortTasksByOrderKey(buckets.anytime), droppable: true, targetScheduledDate: null },
  );
  return scheduleCols;
}

const UPCOMING_COMBINED_BUCKETS = new Set<string>([
  TASK_BUCKETS.byKey.Tomorrow,
  TASK_BUCKETS.byKey.Week,
  TASK_BUCKETS.byKey.Upcoming,
]);

export interface BoardDropPlan {
  readonly patch: TaskSchedulePatch | null;
  readonly orderKey: string | null;
}

/** Single decision point for a card drop: column patch + fractional order key. */
export function computeBoardDropPlan({
  task,
  column,
  groupBy,
  todayDate,
  edge,
  targetTaskId,
}: {
  readonly task: TaskRecord;
  readonly column: BoardColumnDef;
  readonly groupBy: ExtendedTasksBoardGroupMode;
  readonly todayDate: string;
  readonly edge: PragmaticDropEdge;
  readonly targetTaskId: TaskId | null;
}): BoardDropPlan {
  return {
    patch: computeBoardDropSchedulePatch(task, column, groupBy, todayDate),
    orderKey: resolveBoardReorderOrderKey({
      items: column.items,
      sourceTaskId: task.id,
      targetTaskId,
      edge,
    }),
  };
}

export function computeBoardDropSchedulePatch(
  task: TaskRecord,
  column: BoardColumnDef,
  groupBy: ExtendedTasksBoardGroupMode,
  todayDate: string,
): TaskSchedulePatch | null {
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Status && column.targetStatusId) {
    if (task.statusId === column.targetStatusId) return null;
    return { statusId: column.targetStatusId };
  }
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Project && column.targetProjectId !== undefined) {
    if (task.projectId === column.targetProjectId) return null;
    return { projectId: column.targetProjectId };
  }
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Priority && column.targetPriority) {
    if (task.priority === column.targetPriority) return null;
    return { priority: column.targetPriority };
  }
  if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Schedule && column.targetScheduledDate !== undefined) {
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
      ? buildClearTaskSchedulePatch()
      : { scheduledDate: column.targetScheduledDate };
  }
  return null;
}

/** Column-scoped creation context (Board date / priority / status / project lanes). */
export function resolveQuickAddColumnContextDefaults(
  column: BoardColumnDef,
): Partial<TaskCreateContextDefaults> {
  return {
    ...(column.targetScheduledDate !== undefined ? { scheduledDate: column.targetScheduledDate } : {}),
    ...(column.targetPriority !== undefined ? { priority: column.targetPriority } : {}),
    ...(column.targetStatusId !== undefined ? { workflowStateId: column.targetStatusId } : {}),
    ...(column.targetProjectId !== undefined ? { projectId: column.targetProjectId } : {}),
  };
}
