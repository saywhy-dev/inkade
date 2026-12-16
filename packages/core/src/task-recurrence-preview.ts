import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";

import type { TaskId } from "./ids.ts";
import type { TaskRecord } from "./types/task.ts";
import { normalizeTaskRecurrenceRruleBody } from "./task-quick-syntax.ts";

/** Hard ceiling per task so an unbounded `RRULE` can never expand without limit. */
export const MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK = 64;

/** Absolute step guard for the clamped monthly walk (100 years of month steps). */
const MAX_MONTHLY_STEPS = 1_200;

const ISO_CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A non-materialized, read-only projection of a recurring task occurrence.
 * `task` is the source `TaskRecord` (never a copy mutation target); the UI renders it with a
 * dashed preview treatment and routes clicks back to `sourceTaskId`.
 */
export interface VirtualTaskRecurrenceInstance {
  readonly id: string;
  readonly kind: "task_recurrence_preview";
  readonly sourceTaskId: TaskId;
  readonly task: TaskRecord;
  readonly occurrenceDate: string;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
}

export interface ProjectVirtualRecurrencesOptions {
  /** Per-task cap; defaults to `MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK`. */
  readonly maxPerTask?: number | undefined;
}

function parseCalendarDate(raw: unknown): Temporal.PlainDate | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 10);
  if (!ISO_CALENDAR_DATE_REGEX.test(trimmed)) return null;
  try {
    return Temporal.PlainDate.from(trimmed);
  } catch {
    // intentional-fallback: unparsable calendar dates are treated as absent
    return null;
  }
}

function isLiveRecurringTask(task: TaskRecord): boolean {
  return !task.completedAt && !task.canceledAt && Boolean(task.recurrenceRule);
}

function resolveAnchorDate(task: TaskRecord): Temporal.PlainDate | null {
  return parseCalendarDate(task.scheduledDate) ?? parseCalendarDate(task.dueDate);
}

/**
 * Expands the `"monthly"` preset with Temporal month clamping so previews match
 * `computeNextRecurrenceDate` (Jan 31 → Feb 28/29 instead of skipping February).
 */
function expandMonthlyClamped(
  anchor: Temporal.PlainDate,
  rangeStart: Temporal.PlainDate,
  rangeEnd: Temporal.PlainDate,
  maxPerTask: number,
): string[] {
  const dates: string[] = [];
  for (let step = 1; step <= MAX_MONTHLY_STEPS && dates.length < maxPerTask; step += 1) {
    const occurrence = anchor.add({ months: step });
    if (Temporal.PlainDate.compare(occurrence, rangeEnd) > 0) break;
    if (Temporal.PlainDate.compare(occurrence, rangeStart) < 0) continue;
    dates.push(occurrence.toString());
  }
  return dates;
}

/**
 * Walks an RFC 5545 rule body occurrence by occurrence (strictly after the anchor date) so the
 * cost is bounded by `maxPerTask` rather than by the requested range width.
 */
function expandRruleBody(
  body: string,
  anchor: Temporal.PlainDate,
  rangeStart: Temporal.PlainDate,
  rangeEnd: Temporal.PlainDate,
  maxPerTask: number,
): string[] {
  const rule = new RRuleTemporal({
    rruleString: `DTSTART;TZID=UTC:${anchor.toString().replace(/-/g, "")}T000000\nRRULE:${body}`,
  });
  const dates: string[] = [];
  // Start one day before the window (or on the anchor) so the first `next()` lands on the first
  // occurrence at/after `rangeStart` without spending the instance budget on skipped days.
  const cursorAnchor = Temporal.PlainDate.compare(rangeStart, anchor) > 0 ? rangeStart : anchor;
  let cursor = cursorAnchor
    .subtract({ days: cursorAnchor.equals(anchor) ? 0 : 1 })
    .toPlainDateTime({ hour: 0, minute: 0, second: 1 })
    .toZonedDateTime("UTC");

  for (let emitted = 0; emitted < maxPerTask; emitted += 1) {
    const nextOccurrence = rule.next(cursor);
    if (!nextOccurrence) break;
    const plain = nextOccurrence.toPlainDate();
    if (Temporal.PlainDate.compare(plain, rangeEnd) > 0) break;
    if (Temporal.PlainDate.compare(plain, rangeStart) >= 0) {
      dates.push(plain.toString());
    }
    cursor = nextOccurrence;
  }
  return dates;
}

function expandTaskOccurrences(
  task: TaskRecord,
  anchor: Temporal.PlainDate,
  rangeStart: Temporal.PlainDate,
  rangeEnd: Temporal.PlainDate,
  maxPerTask: number,
): string[] {
  const rawRule = task.recurrenceRule;
  if (!rawRule) return [];
  const body = normalizeTaskRecurrenceRruleBody(rawRule);
  if (!body) return [];
  try {
    if (rawRule.trim().toLowerCase() === "monthly") {
      return expandMonthlyClamped(anchor, rangeStart, rangeEnd, maxPerTask);
    }
    return expandRruleBody(body, anchor, rangeStart, rangeEnd, maxPerTask);
  } catch {
    // intentional-fallback: malformed rules simply yield no virtual previews
    return [];
  }
}

/**
 * Pure, zero-IO projection of upcoming virtual occurrences for recurring tasks inside the
 * inclusive `[rangeStart, rangeEnd]` (`YYYY-MM-DD`) calendar window.
 *
 * Rules:
 * - completed / canceled / trashed / non-recurring / anchorless tasks are skipped;
 * - the anchor day itself is never emitted (the real `TaskRecord` already renders there);
 * - only dates strictly after the anchor (`scheduledDate ?? dueDate`) are expanded;
 * - per task expansion is capped to prevent unbounded `RRULE` growth.
 */
export function projectVirtualRecurrences(
  tasks: readonly TaskRecord[],
  rangeStart: string,
  rangeEnd: string,
  options?: ProjectVirtualRecurrencesOptions,
): readonly VirtualTaskRecurrenceInstance[] {
  const start = parseCalendarDate(rangeStart);
  const end = parseCalendarDate(rangeEnd);
  if (!start || !end || Temporal.PlainDate.compare(start, end) > 0) return [];

  const requestedMax = options?.maxPerTask ?? MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK;
  const maxPerTask = Number.isFinite(requestedMax)
    ? Math.max(0, Math.min(Math.floor(requestedMax), MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK))
    : MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK;
  if (maxPerTask === 0) return [];

  const instances: VirtualTaskRecurrenceInstance[] = [];
  for (const task of tasks) {
    if (task.trashedAt || !isLiveRecurringTask(task)) continue;
    const anchor = resolveAnchorDate(task);
    if (!anchor) continue;

    for (const occurrenceDate of expandTaskOccurrences(
      task,
      anchor,
      start,
      end,
      maxPerTask,
    )) {
      instances.push({
        id: `recurrence:${task.id}:${occurrenceDate}`,
        kind: "task_recurrence_preview",
        sourceTaskId: task.id,
        task,
        occurrenceDate,
        scheduledStartMin: task.scheduledStartMin,
        durationMin: task.durationMin,
      });
    }
  }

  return instances.sort(
    (a, b) =>
      a.occurrenceDate.localeCompare(b.occurrenceDate) ||
      (a.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) -
        (b.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );
}
