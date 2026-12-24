import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";
import { parseIsoCalendarDate } from "./dates.ts";
import {
  normalizeTaskRecurrenceRruleBody,
  type TaskRecurrenceRule,
} from "./task-schedule-pure.ts";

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
