import { z } from "zod";
import type { TaskId } from "./ids.ts";
import { TASK_RRULE_STRING_REGEX } from "./task-schedule-pure.ts";
import {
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
} from "./types/task.ts";
import { TASK_BUCKETS, type TaskBucket } from "./domain-constants-pure.ts";

export {
  TASK_BUCKETS,
  TASK_FILTER_DATE_BUCKETS,
  TASK_PRIORITIES,
  TASK_RECURRENCE_RULES,
  taskFilterDateBucketSchema,
  taskPrioritySchema,
  taskRecurrenceRuleSchema,
  type TaskBucket,
  type TaskFilterDateBucket,
  type TaskPriority,
  type TaskRecurrencePreset,
  type TaskRecurrenceRule,
};

export const RRULE_STRING_REGEX = TASK_RRULE_STRING_REGEX;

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
