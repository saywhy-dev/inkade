import { formatMinutesAsHm, parseClockTimeHm } from "./dates.ts";
import { assertNever } from "./domain-literals.ts";
import {
  TASK_SCHEDULE_SLOTS,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskScheduleSlot,
} from "./domain-constants-pure.ts";
import type {
  ProjectId,
  ProjectMilestoneId,
  SpaceId,
  TaskId,
  WorkflowStateId,
} from "./ids-pure.ts";
import type { TaskRecord } from "./types/task.ts";

export { TASK_SCHEDULE_SLOTS, type TaskScheduleSlot };

export const TASK_DURATION_MINUTES = [15, 30, 45, 60, 90, 120] as const;

export type TaskDurationMinutes = (typeof TASK_DURATION_MINUTES)[number];

/** Hard ceiling per task so an unbounded `RRULE` can never expand without limit. */
export const MAX_VIRTUAL_RECURRENCE_INSTANCES_PER_TASK = 64;

export type TaskRecurrenceRule = TaskRecurrencePreset | (string & {});

export const TASK_RRULE_STRING_REGEX =
  /^(?:RRULE:)?FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z0-9_]+=[A-Z0-9_,+-]+)*$/i;

export function slotForScheduledStartMin(startMin: number): TaskScheduleSlot {
  if (startMin < 12 * 60) return TASK_SCHEDULE_SLOTS.byKey.Morning;
  if (startMin < 18 * 60) return TASK_SCHEDULE_SLOTS.byKey.Afternoon;
  return TASK_SCHEDULE_SLOTS.byKey.Evening;
}

export function defaultStartMinForSlot(slot: TaskScheduleSlot): number {
  switch (slot) {
    case TASK_SCHEDULE_SLOTS.byKey.Morning:
      return 9 * 60;
    case TASK_SCHEDULE_SLOTS.byKey.Afternoon:
      return 14 * 60;
    case TASK_SCHEDULE_SLOTS.byKey.Evening:
      return 19 * 60 + 30;
    default:
      return assertNever(slot, "TaskScheduleSlot");
  }
}

export function formatScheduledStartMin(startMin: number): string {
  if (!Number.isFinite(startMin)) return "00:00";
  const clamped = Math.max(0, Math.min(1439, Math.round(startMin)));
  return formatMinutesAsHm(clamped);
}

export function parseScheduledTimeHm(hm: string): number | null {
  return parseClockTimeHm(hm, { allowSingleDigitHour: false, allow2400: false });
}

export function normalizeTaskRecurrenceRruleBody(rule: string): string | null {
  const trimmed = rule.trim();
  if (!trimmed) return null;
  switch (trimmed.toLowerCase()) {
    case "daily":
      return "FREQ=DAILY";
    case "weekdays":
      return "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
    case "weekly":
      return "FREQ=WEEKLY";
    case "monthly":
      return "FREQ=MONTHLY";
    default: {
      if (!TASK_RRULE_STRING_REGEX.test(trimmed)) return null;
      return trimmed.replace(/^RRULE:/i, "").toUpperCase();
    }
  }
}

export type QuickTaskSyntaxTokenKind =
  | "priority"
  | "tag"
  | "scheduledDate"
  | "scheduledSlot"
  | "scheduledStartMin"
  | "durationMin"
  | "dueDate"
  | "dueTimeMin"
  | "recurrenceRule";

/**
 * One recognized quick-syntax phrase with its source character span and resolved value.
 * `id` is stable for the same phrase position (`kind:start:end`) so composers can dismiss it.
 */
export interface QuickTaskSyntaxToken {
  readonly id: string;
  readonly kind: QuickTaskSyntaxTokenKind;
  readonly raw: string;
  readonly start: number;
  readonly end: number;
  readonly value: string | number | null;
}

export interface ParseQuickTaskSyntaxOptions {
  /** Reference day used to resolve relative phrases such as `明天` / `tomorrow`. */
  readonly referenceDate?: Date;
  /** Token IDs the caller dismissed; their phrases stay verbatim inside `title`. */
  readonly dismissedTokenIds?: readonly string[];
}

export interface ParsedQuickTaskSyntax {
  readonly title: string;
  readonly priority?: TaskPriority | undefined;
  /** `null` when explicitly targeted at Anytime; `undefined` when unspecified in text. */
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledStartMin?: number | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | undefined;
  readonly durationMin?: number | undefined;
  readonly dueDate?: string | null | undefined;
  readonly dueTimeMin?: number | undefined;
  readonly recurrenceRule?: TaskRecurrenceRule | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tokens: readonly QuickTaskSyntaxToken[];
  readonly activeTokens: readonly QuickTaskSyntaxToken[];
  readonly dismissedTokens: readonly QuickTaskSyntaxToken[];
}

/** Creation-time defaults supplied by the surrounding surface (Daily date, Project, Board column, Agenda slot). */
export interface TaskCreateContextDefaults {
  readonly spaceId?: SpaceId;
  readonly projectId?: ProjectId | null;
  readonly milestoneId?: ProjectMilestoneId | null;
  readonly workflowStateId?: WorkflowStateId | null;
  readonly parentTaskId?: TaskId | null;
  readonly scheduledDate?: string | null;
  readonly scheduledSlot?: TaskScheduleSlot | null;
  readonly scheduledStartMin?: number | null;
  readonly durationMin?: number | null;
  readonly dueDate?: string | null;
  readonly dueTimeMin?: number | null;
  readonly priority?: TaskPriority;
  readonly recurrenceRule?: TaskRecurrenceRule | null;
  readonly tags?: readonly string[];
}

/** Fully resolved task fields produced by `resolveTaskCreateIntent`. */
export interface TaskCreateIntentFields {
  readonly spaceId?: SpaceId;
  readonly projectId?: ProjectId | null;
  readonly milestoneId?: ProjectMilestoneId | null;
  readonly workflowStateId?: WorkflowStateId | null;
  readonly parentTaskId?: TaskId | null;
  readonly scheduledDate: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly dueTimeMin: number | null;
  readonly priority: TaskPriority;
  readonly recurrenceRule: TaskRecurrenceRule | null;
  readonly tags: readonly string[];
}

export interface ResolveTaskCreateIntentInput {
  readonly rawText: string;
  /** Caller-local today (`YYYY-MM-DD`) used to resolve relative dates. */
  readonly referenceDate: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults>;
  readonly explicitOverrides?: Partial<TaskCreateContextDefaults>;
  readonly dismissedTokenIds?: readonly string[];
}

export interface ResolvedTaskCreateIntent {
  readonly title: string;
  readonly fields: TaskCreateIntentFields;
  readonly tokens: readonly QuickTaskSyntaxToken[];
  readonly activeTokens: readonly QuickTaskSyntaxToken[];
  readonly dismissedTokens: readonly QuickTaskSyntaxToken[];
}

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
