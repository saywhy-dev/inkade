import { z } from "zod";
import {
  calendarSubIdSchema,
  projectIdSchema,
  spaceIdSchema,
  workspaceIdSchema,
  type CalendarEventId,
  type CalendarSubId,
  type ProjectId,
  type SpaceId,
  type TaskId,
  type WorkspaceId,
  type WorkflowStateId,
} from "../ids.ts";
import type { TaskPriority, TaskRecurrenceRule } from "./task.ts";
import type { TaskScheduleSlot } from "../task-schedule-pure.ts";

export interface CalendarSubscription {
  readonly id: CalendarSubId;
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly url: string;
  readonly color: string;
  readonly enabled: boolean;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CalendarEventCacheRecord {
  readonly id: CalendarEventId;
  readonly subscriptionId: CalendarSubId;
  readonly workspaceId: WorkspaceId;
  readonly uid: string;
  readonly title: string;
  readonly description: string | null;
  readonly location: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay: boolean;
  readonly timezone: string | null;
  readonly rrule: string | null;
  readonly exdates: readonly string[];
  readonly updatedAt: string;
}

export interface CalendarEventInstance {
  readonly id: string;
  readonly eventId: CalendarEventId;
  readonly subscriptionId: CalendarSubId;
  readonly subscriptionName: string;
  readonly color: string;
  readonly uid: string;
  readonly title: string;
  readonly description: string | null;
  readonly location: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay: boolean;
  readonly timezone: string | null;
  readonly recurring: boolean;
  readonly readOnly: true;
}

const calendarColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, { message: "Color must be a #RRGGBB hex string" });

const calendarFeedUrlSchema = z
  .string()
  .trim()
  .url()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "webcal:";
      } catch {
        // intentional-fallback: best-effort check failed; treat as false
        return false;
      }
    },
    { message: "Subscription URL must use http, https, or webcal protocol" },
  );

export const createCalendarSubscriptionInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  url: calendarFeedUrlSchema,
  color: calendarColorSchema.default("#3b82f6"),
  enabled: z.boolean().default(true),
});
export type CreateCalendarSubscriptionInput = z.input<typeof createCalendarSubscriptionInputSchema>;
export type ParsedCreateCalendarSubscriptionInput = z.infer<
  typeof createCalendarSubscriptionInputSchema
>;

export const updateCalendarSubscriptionInputSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  url: calendarFeedUrlSchema.optional(),
  color: calendarColorSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateCalendarSubscriptionInput = z.input<typeof updateCalendarSubscriptionInputSchema>;
export type ParsedUpdateCalendarSubscriptionInput = z.infer<
  typeof updateCalendarSubscriptionInputSchema
>;

export const listCalendarEventsQuerySchema = z.object({
  start: z.string().trim().min(1),
  end: z.string().trim().min(1),
  subscriptionId: calendarSubIdSchema.optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
});
export type ListCalendarEventsQuery = z.input<typeof listCalendarEventsQuerySchema>;
export type ParsedListCalendarEventsQuery = z.infer<typeof listCalendarEventsQuerySchema>;

export const calendarSubscriptionSchema = z.object({
  id: calendarSubIdSchema,
  workspaceId: workspaceIdSchema,
  name: z.string(),
  url: z.string(),
  color: z.string(),
  enabled: z.boolean(),
  etag: z.string().nullable(),
  lastModified: z.string().nullable(),
  lastSyncedAt: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** Inclusive `YYYY-MM-DD` (or ISO datetime) calendar range boundary. */
export const calendarRangeDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}(?:$|T)/, { message: "Expected a YYYY-MM-DD calendar date" });

/** Inclusive `YYYY-MM-DD` range query for the schedule/task projection. */
export const listScheduledTasksQuerySchema = z.object({
  start: calendarRangeDateSchema,
  end: calendarRangeDateSchema,
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  includeCompleted: z.boolean().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
});
export type ListScheduledTasksQuery = z.input<typeof listScheduledTasksQuerySchema>;

/**
 * Principal-scoped scheduled task projection.
 * `recurrenceRule` / `canceledAt` are carried so outbound ICS feeds can emit `RRULE` and
 * `STATUS:CANCELLED` without a second read path around the fail-closed scope pushdown.
 */
export interface CalendarScheduledTaskItem {
  readonly taskId: TaskId;
  readonly taskKey: string | null;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly statusId: WorkflowStateId;
  readonly priority: TaskPriority;
  readonly title: string;
  readonly scheduledDate: string | null;
  /** Multi-day span end (`YYYY-MM-DD`); `null`/omitted means a single-day task. */
  readonly scheduledEndDate?: string | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
  readonly dueDate: string | null;
  readonly dueTimeMin: number | null;
  readonly recurrenceRule: TaskRecurrenceRule | null;
  readonly completedAt: string | null;
  readonly canceledAt: string | null;
}

export interface CalendarScheduleOverview {
  readonly events: readonly CalendarEventInstance[];
  readonly tasks: readonly CalendarScheduledTaskItem[];
}

/** Query accepted by `GET /api/v1/calendar/feed.ics` (scope still enforced server-side). */
export const calendarIcsFeedQuerySchema = z.object({
  start: calendarRangeDateSchema.optional(),
  end: calendarRangeDateSchema.optional(),
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  includeCompleted: z.enum(["true", "false"]).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  token: z.string().trim().min(1).max(256).optional(),
});
export type CalendarIcsFeedQuery = z.input<typeof calendarIcsFeedQuerySchema>;

/** Query for the unified range projection (`GET /api/v1/calendar/schedule-overview`). */
export const calendarScheduleOverviewQuerySchema = listScheduledTasksQuerySchema.extend({
  includeCompleted: z.enum(["true", "false"]).optional(),
  subscriptionId: calendarSubIdSchema.optional(),
});
export type CalendarScheduleOverviewWireQuery = z.input<typeof calendarScheduleOverviewQuerySchema>;
