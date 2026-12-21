import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";
import { parseIsoCalendarDate } from "./dates.ts";
import { TASK_SCHEDULE_SLOTS, type TaskScheduleSlot } from "./schedule.ts";
import type { TaskRecurrenceRule } from "./task-schemas.ts";
import { normalizeTaskRecurrenceRruleBody } from "./task-quick-syntax.ts";

export * from "./task-schedule-span.ts";
export * from "./task-quick-syntax.ts";
export * from "./task-recurrence-preview.ts";
export {
  analyzeTaskTiming,
  classifyTaskBucket,
  isTaskCompleted,
  resolveEffectiveScheduledDate,
  type TaskTimingInput,
} from "./task-timing-pure.ts";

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

export const TASK_SLOT_SET = new Set<string>(TASK_SCHEDULE_SLOTS.values);
export type { TaskScheduleSlot };
