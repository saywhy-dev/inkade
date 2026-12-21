import type { CalendarEventInstance, CalendarScheduledTaskItem, TaskRecord } from "@inkade/core";
import { isPlainRecord } from "@inkade/core/pure";

const ISO_YMD_RE = /^\d{4}-\d{2}-\d{2}/;

export interface CalendarScheduleOverviewShape {
  readonly events: readonly CalendarEventInstance[];
  readonly tasks: readonly CalendarScheduledTaskItem[];
}

export function toCalendarYmd(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return ISO_YMD_RE.test(trimmed) ? trimmed.slice(0, 10) : null;
}

export function toCalendarScheduledTaskItem(task: TaskRecord): CalendarScheduledTaskItem {
  return {
    taskId: task.id,
    taskKey: task.taskKey,
    spaceId: task.spaceId,
    projectId: task.projectId,
    statusId: task.statusId,
    priority: task.priority,
    title: task.title,
    scheduledDate: task.scheduledDate,
    scheduledEndDate: task.scheduledEndDate ?? null,
    scheduledSlot: task.scheduledSlot,
    scheduledStartMin: task.scheduledStartMin,
    durationMin: task.durationMin,
    dueDate: task.dueDate,
    dueTimeMin: task.dueTimeMin,
    recurrenceRule: task.recurrenceRule,
    completedAt: task.completedAt,
    canceledAt: task.canceledAt,
  };
}

export function sortCalendarScheduledTaskItems(
  items: readonly CalendarScheduledTaskItem[],
): CalendarScheduledTaskItem[] {
  return [...items].sort((a, b) => {
    const da = a.scheduledDate ?? a.dueDate ?? "";
    const db = b.scheduledDate ?? b.dueDate ?? "";
    return (
      da.localeCompare(db) ||
      (a.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) -
        (b.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) ||
      a.taskId.localeCompare(b.taskId)
    );
  });
}

export function taskMatchesCalendarWindow(
  task: Pick<CalendarScheduledTaskItem, "scheduledDate" | "scheduledEndDate" | "dueDate">,
  startKey: string | null,
  endKey: string | null,
): boolean {
  const primaryDate = task.scheduledDate ?? task.dueDate;
  if (!primaryDate) return false;
  if (!startKey || !endKey) return true;
  const spanEnd =
    task.scheduledEndDate && task.scheduledDate && task.scheduledEndDate > task.scheduledDate
      ? task.scheduledEndDate
      : task.scheduledDate;
  const inScheduledRange =
    task.scheduledDate !== null &&
    task.scheduledDate <= endKey &&
    spanEnd !== null &&
    spanEnd >= startKey;
  const inDueRange =
    task.dueDate !== null && task.dueDate >= startKey && task.dueDate <= endKey;
  return inScheduledRange || inDueRange;
}

export function buildProjectedCalendarTasks(
  tasks: readonly TaskRecord[],
  filter: { readonly start?: unknown; readonly end?: unknown },
): CalendarScheduledTaskItem[] {
  const startKey = toCalendarYmd(filter.start);
  const endKey = toCalendarYmd(filter.end);
  const projected: CalendarScheduledTaskItem[] = [];
  for (const task of tasks) {
    if (task.trashedAt) continue;
    if (!taskMatchesCalendarWindow(task, startKey, endKey)) continue;
    projected.push(toCalendarScheduledTaskItem(task));
  }
  return sortCalendarScheduledTaskItems(projected);
}

export function resolveCalendarOverviewTarget(
  data: unknown,
): CalendarScheduleOverviewShape | null {
  if (!isPlainRecord(data)) return null;
  if (!Array.isArray(data.events) || !Array.isArray(data.tasks)) return null;
  return data as unknown as CalendarScheduleOverviewShape;
}
