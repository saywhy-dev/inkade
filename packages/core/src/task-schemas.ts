import { z } from "zod";
import type { OutlineNodeId } from "./ids.ts";

export const TASK_PRIORITIES = ["p1", "p2", "p3", "p4", "none"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const taskPrioritySchema = z.enum(TASK_PRIORITIES);

export const TASK_RECURRENCE_RULES = ["daily", "weekdays", "weekly", "monthly"] as const;
export type TaskRecurrencePreset = (typeof TASK_RECURRENCE_RULES)[number];
export type TaskRecurrenceRule = TaskRecurrencePreset | (string & {});

export const RRULE_STRING_REGEX =
  /^(?:RRULE:)?FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;[A-Z0-9_]+=[A-Z0-9_,+-]+)*$/i;

export const taskRecurrenceRuleSchema = z.union([
  z.enum(TASK_RECURRENCE_RULES),
  z.string().trim().regex(RRULE_STRING_REGEX, {
    message: "Invalid RFC 5545 recurrence rule string",
  }),
]) as unknown as z.ZodType<TaskRecurrenceRule, TaskRecurrenceRule>;

export const TASK_BUCKETS = [
  "overdue",
  "today",
  "tomorrow",
  "week",
  "upcoming",
  "anytime",
  "completed",
] as const;
export type TaskBucket = (typeof TASK_BUCKETS)[number];
export const taskBucketSchema = z.enum(TASK_BUCKETS);

export type TaskDeadlineStatus = "overdue" | "due_today" | "due_soon" | "upcoming" | "none";
export type TaskScheduleQuadrant =
  | "scheduled_and_due"
  | "scheduled_only"
  | "due_only"
  | "unscheduled";

export interface WorkspaceTaskSubtask {
  readonly id: OutlineNodeId;
  readonly contentMarkdown: string;
  readonly contentText: string;
  readonly checked: boolean;
}
