import { formatUtcIsoDate, parseIsoCalendarDate } from "./dates.ts";
import { TASK_BUCKETS, type TaskBucket } from "./domain-constants-pure.ts";
import type {
  TaskDeadlineStatus,
  TaskScheduleQuadrant,
} from "./task-schemas.ts";

const MS_PER_DAY = 86_400_000;

function addUtcCalendarDays(baseUtcDate: Date, deltaDays: number): string {
  return formatUtcIsoDate(
    new Date(
      Date.UTC(
        baseUtcDate.getUTCFullYear(),
        baseUtcDate.getUTCMonth(),
        baseUtcDate.getUTCDate() + deltaDays,
      ),
    ),
  );
}

function diffUtcCalendarDays(fromUtcDate: Date, toUtcDate: Date): number {
  return Math.round((toUtcDate.getTime() - fromUtcDate.getTime()) / MS_PER_DAY);
}

export interface TaskTimingInput {
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
}

/**
 * Returns the canonical scheduled ISO date (`YYYY-MM-DD`) or `null` for unscheduled backlog tasks.
 */
export function resolveEffectiveScheduledDate(
  task: { readonly scheduledDate?: string | null | undefined },
  fallbackDate?: string | null,
): string | null {
  if (task.scheduledDate !== undefined) {
    return task.scheduledDate;
  }
  return fallbackDate ?? null;
}

export function isTaskCompleted(task: Pick<TaskTimingInput, "completedAt" | "canceledAt">): boolean {
  return Boolean(task.completedAt) || Boolean(task.canceledAt);
}

/**
 * Evaluates Schedule × Deadline quadrant state, bucket, and deadline countdown days relative to `todayIso`.
 */
export function analyzeTaskTiming(
  task: TaskTimingInput,
  todayIso: string,
): {
  readonly bucket: TaskBucket;
  readonly deadlineStatus: TaskDeadlineStatus;
  readonly daysUntilDue: number | null;
  readonly quadrant: TaskScheduleQuadrant;
} {
  const sched = task.scheduledDate ?? null;
  const due = task.dueDate ?? null;
  const quadrant: TaskScheduleQuadrant =
    sched && due
      ? "scheduled_and_due"
      : sched
        ? "scheduled_only"
        : due
          ? "due_only"
          : "unscheduled";

  let deadlineStatus: TaskDeadlineStatus = "none";
  let daysUntilDue: number | null = null;
  const dueDate = due ? parseIsoCalendarDate(due) : null;
  const todayDate = dueDate ? parseIsoCalendarDate(todayIso) : null;
  if (dueDate && todayDate) {
    daysUntilDue = diffUtcCalendarDays(todayDate, dueDate);
    if (!isTaskCompleted(task)) {
      if (daysUntilDue < 0) deadlineStatus = "overdue";
      else if (daysUntilDue === 0) deadlineStatus = "due_today";
      else if (daysUntilDue <= 3) deadlineStatus = "due_soon";
      else deadlineStatus = "upcoming";
    }
  }

  return {
    bucket: classifyTaskBucket(task, todayIso),
    deadlineStatus,
    daysUntilDue,
    quadrant,
  };
}

/**
 * Classifies a task item into Things/Amie-style enterprise buckets relative to `todayIso`,
 * factoring both `scheduledDate` and unscheduled urgent `dueDate` deadlines.
 */
export function classifyTaskBucket(task: TaskTimingInput, todayIso: string): TaskBucket {
  if (isTaskCompleted(task)) {
    return TASK_BUCKETS.byKey.Completed;
  }
  const effectiveTarget = task.scheduledDate ?? task.dueDate ?? null;
  if (!effectiveTarget) {
    return TASK_BUCKETS.byKey.Anytime;
  }
  if (effectiveTarget < todayIso) {
    return TASK_BUCKETS.byKey.Overdue;
  }
  if (effectiveTarget === todayIso) {
    return TASK_BUCKETS.byKey.Today;
  }
  const todayDate = parseIsoCalendarDate(todayIso);
  if (todayDate) {
    const tomorrowIso = addUtcCalendarDays(todayDate, 1);
    if (effectiveTarget === tomorrowIso) {
      return TASK_BUCKETS.byKey.Tomorrow;
    }
    const endOfWeekIso = addUtcCalendarDays(todayDate, 7);
    if (effectiveTarget <= endOfWeekIso) {
      return TASK_BUCKETS.byKey.Week;
    }
  }
  return TASK_BUCKETS.byKey.Upcoming;
}
