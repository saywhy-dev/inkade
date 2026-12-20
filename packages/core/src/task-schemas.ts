import { z } from "zod";
import type { TaskId } from "./ids.ts";
import {
  TASK_FILTER_DATE_BUCKETS,
  TASK_PRIORITIES,
  TASK_RECURRENCE_RULES,
  TASK_RRULE_STRING_REGEX,
  taskFilterDateBucketSchema,
  taskPrioritySchema,
  taskRecurrenceRuleSchema,
  type TaskFilterDateBucket,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskRecurrenceRule,
} from "./types/task.ts";
import { defineLiteralSet } from "./domain-literals.ts";

export {
  TASK_FILTER_DATE_BUCKETS,
  TASK_PRIORITIES,
  TASK_RECURRENCE_RULES,
  taskFilterDateBucketSchema,
  taskPrioritySchema,
  taskRecurrenceRuleSchema,
  type TaskFilterDateBucket,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskRecurrenceRule,
};

export const RRULE_STRING_REGEX = TASK_RRULE_STRING_REGEX;

export const TASK_BUCKETS = /*#__PURE__*/ defineLiteralSet([
  "overdue",
  "today",
  "tomorrow",
  "week",
  "upcoming",
  "anytime",
  "completed",
]);

export type TaskBucket = (typeof TASK_BUCKETS.values)[number];
export const taskBucketSchema = z.enum(TASK_BUCKETS.values);

export type TaskDeadlineStatus = "overdue" | "due_today" | "due_soon" | "upcoming" | "none";
export type TaskScheduleQuadrant =
  | "scheduled_and_due"
  | "scheduled_only"
  | "due_only"
  | "unscheduled";

export interface WorkspaceTaskSubtask {
  readonly id: TaskId;
  readonly title: string;
  readonly completedAt: string | null;
}
