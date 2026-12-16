import { InkadeError } from "./errors.ts";

export interface TaskScheduleSpan {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate: string | null;
}

/**
 * Cross-field invariant for a task's scheduled span: a trailing end date may never precede the
 * scheduled start date. Omitted / `null` bounds always pass; unscheduled tasks cannot span days.
 *
 * Shared by every REST, sync-push, and local-first write schema so validation stays single-sourced.
 */
export function isTaskScheduleSpanValid(span: {
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
}): boolean {
  if (span.scheduledDate == null || span.scheduledEndDate == null) return true;
  return span.scheduledEndDate >= span.scheduledDate;
}

/**
 * Normalizes a persisted task's scheduled span: clearing `scheduledDate` also clears
 * `scheduledEndDate`, and a multi-day span may never end before it starts.
 *
 * Throws `VALIDATION_ERROR` (HTTP 400) instead of silently storing an inverted span.
 */
export function resolveTaskScheduleSpan(input: {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null | undefined;
}): TaskScheduleSpan {
  const scheduledEndDate = input.scheduledDate === null ? null : (input.scheduledEndDate ?? null);
  if (!isTaskScheduleSpanValid({ scheduledDate: input.scheduledDate, scheduledEndDate })) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `scheduledEndDate "${scheduledEndDate}" must be on or after scheduledDate "${input.scheduledDate}"`,
      { field: "scheduledEndDate", scheduledDate: input.scheduledDate, scheduledEndDate },
    );
  }
  return { scheduledDate: input.scheduledDate, scheduledEndDate };
}
