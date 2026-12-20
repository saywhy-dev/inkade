import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";
import { parseIsoCalendarDate } from "./dates.ts";
import { TASK_SCHEDULE_SLOTS, type TaskScheduleSlot } from "./schedule.ts";
import type {
  TaskBucket,
  TaskDeadlineStatus,
  TaskRecurrenceRule,
  TaskScheduleQuadrant,
} from "./task-schemas.ts";
import { normalizeTaskRecurrenceRruleBody } from "./task-quick-syntax.ts";

export * from "./task-schedule-span.ts";
export * from "./task-quick-syntax.ts";
export * from "./task-recurrence-preview.ts";

export interface TaskTimingInput {
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
  readonly scheduledDate?: string | null | undefined;
  readonly dueDate?: string | null | undefined;
}

/**
 * Computes the next scheduled ISO date (`YYYY-MM-DD`) when a recurring task is completed.
 * Uses `rrule-temporal` + `temporal-polyfill` for arbitrary RFC 5545 rules while preserving
 * month-end clamping for the preset `"monthly"` rule (e.g. Jan 31 -> Feb 28/29).
 */
export function computeNextRecurrenceDate(
  baseIsoDate: string,
  rule: TaskRecurrenceRule,
): string {
  const validIso = parseIsoCalendarDate(baseIsoDate)
    ? baseIsoDate
    : Temporal.Now.plainDateISO().toString();
  const basePlain = Temporal.PlainDate.from(validIso);

  if (rule === "monthly") {
    return basePlain.add({ months: 1 }).toString();
  }

  const rruleBody = normalizeTaskRecurrenceRruleBody(rule);
  if (!rruleBody) {
    return basePlain.add({ days: 1 }).toString();
  }

  const dtstartStamp = `${validIso.replace(/-/g, "")}T000000`;
  const rrule = new RRuleTemporal({
    rruleString: `DTSTART;TZID=UTC:${dtstartStamp}\nRRULE:${rruleBody}`,
  });
  const after = basePlain.toPlainDateTime({ hour: 0, minute: 0, second: 1 }).toZonedDateTime("UTC");
  const nextOccurrence = rrule.next(after);
  if (nextOccurrence) {
    return nextOccurrence.toPlainDate().toString();
  }
  return basePlain.add({ days: 1 }).toString();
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
  if (due && parseIsoCalendarDate(due) && parseIsoCalendarDate(todayIso)) {
    const duePlain = Temporal.PlainDate.from(due);
    const todayPlain = Temporal.PlainDate.from(todayIso);
    daysUntilDue = todayPlain.until(duePlain, { largestUnit: "days" }).days;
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
    return "completed";
  }
  const effectiveTarget = task.scheduledDate ?? task.dueDate ?? null;
  if (!effectiveTarget) {
    return "anytime";
  }
  if (effectiveTarget < todayIso) {
    return "overdue";
  }
  if (effectiveTarget === todayIso) {
    return "today";
  }
  if (parseIsoCalendarDate(todayIso)) {
    const todayPlain = Temporal.PlainDate.from(todayIso);
    const tomorrowIso = todayPlain.add({ days: 1 }).toString();
    if (effectiveTarget === tomorrowIso) {
      return "tomorrow";
    }
    const endOfWeekIso = todayPlain.add({ days: 7 }).toString();
    if (effectiveTarget <= endOfWeekIso) {
      return "week";
    }
  }
  return "upcoming";
}

export const TASK_SLOT_SET = new Set<string>(TASK_SCHEDULE_SLOTS.values);
export type { TaskScheduleSlot };
