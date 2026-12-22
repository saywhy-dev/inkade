import type { EventInput } from "@fullcalendar/react";
import {
  isTaskCompleted,
  slotForScheduledStartMin,
  type AgendaColorMode,
  type CalendarEventInstance,
  type CalendarScheduledTaskItem,
  type CalendarSubscription,
  type ProjectId,
  type SpaceId,
  type TaskId,
  type TaskPriority,
  type TaskRecord,
  type TaskRecurrenceRule,
  type TaskScheduleSlot,
  type VirtualTaskRecurrenceInstance,
} from "@inkade/core";
import { dedupeTaskInstances, resolveTaskInstanceKey } from "@inkade/core/pure";
import { clampAgendaDurationMin, resolveTaskDisplayTitle } from "../../shared/task-presenters.ts";
import { shiftDailyDate } from "../../shell/dates.ts";
import { resolveAgendaAccent } from "./agenda-event-colors.ts";
import { resolveAgendaEventClassNames } from "./agenda-view-config.ts";
import { zonedWallClockToInstant } from "./agenda-timezone.ts";

/**
 * One projected Agenda task. Local `TaskRecord`s win over the server projection so optimistic
 * schedule edits paint instantly; range items the local page does not carry stay display-only.
 */
export interface AgendaProjectionTask {
  readonly taskId: TaskId;
  readonly task: TaskRecord | null;
  readonly taskKey: string | null;
  readonly title: string;
  readonly spaceId: SpaceId;
  readonly projectId: ProjectId | null;
  readonly priority: TaskPriority;
  readonly scheduledDate: string | null;
  readonly scheduledEndDate: string | null;
  readonly scheduledStartMin: number | null;
  readonly scheduledSlot: TaskScheduleSlot | null;
  readonly durationMin: number | null;
  readonly timezone: string;
  readonly completed: boolean;
  readonly recurrenceRule: TaskRecurrenceRule | null;
}

export interface AgendaTaskEventExt {
  readonly kind: "task";
  readonly task: TaskRecord | null;
  readonly priority: TaskPriority;
  readonly projection: AgendaProjectionTask;
}

export interface AgendaExternalEventExt {
  readonly kind: "external";
  readonly instance: CalendarEventInstance;
  readonly subscriptionName: string;
}

export interface AgendaRecurrencePreviewExt {
  readonly kind: "task_recurrence_preview";
  readonly task: TaskRecord;
  readonly occurrenceDate: string;
}

export type AgendaEventExt =
  | AgendaTaskEventExt
  | AgendaExternalEventExt
  | AgendaRecurrencePreviewExt;

const ISO_YMD_PREFIX_RE = /^\d{4}-\d{2}-\d{2}/;

/** Calendar range boundaries arrive as ISO strings; the Agenda only ever needs the calendar day. */
export function toAgendaBoundaryYmd(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  return ISO_YMD_PREFIX_RE.test(trimmed) ? trimmed.slice(0, 10) : "";
}

function projectLocalTask(task: TaskRecord): AgendaProjectionTask {
  return {
    taskId: task.id,
    task,
    taskKey: task.taskKey,
    title: resolveTaskDisplayTitle({ title: task.title }, ""),
    spaceId: task.spaceId,
    projectId: task.projectId,
    priority: task.priority,
    scheduledDate: task.scheduledDate ?? null,
    scheduledEndDate: task.scheduledEndDate ?? null,
    scheduledStartMin: task.scheduledStartMin ?? null,
    scheduledSlot: task.scheduledSlot ?? null,
    durationMin: task.durationMin ?? null,
    timezone: task.timezone,
    completed: isTaskCompleted(task),
    recurrenceRule: task.recurrenceRule,
  };
}

function projectSummaryTask(
  item: CalendarScheduledTaskItem,
  userTimeZone: string,
): AgendaProjectionTask {
  return {
    taskId: item.taskId,
    task: null,
    taskKey: item.taskKey,
    title: item.title,
    spaceId: item.spaceId,
    projectId: item.projectId,
    priority: item.priority,
    scheduledDate: item.scheduledDate,
    scheduledEndDate: item.scheduledEndDate ?? null,
    scheduledStartMin: item.scheduledStartMin,
    scheduledSlot: item.scheduledSlot,
    durationMin: item.durationMin,
    timezone: userTimeZone,
    completed: Boolean(item.completedAt) || Boolean(item.canceledAt),
    recurrenceRule: item.recurrenceRule,
  };
}

/**
 * Merges the authoritative local task list with the server range projection: local records
 * override their summary, and summary-only tasks fill dates the local page never fetched.
 */
export function resolveAgendaProjectionTasks(options: {
  readonly tasks: readonly TaskRecord[];
  readonly overviewTasks: readonly CalendarScheduledTaskItem[];
  readonly userTimeZone: string;
}): readonly AgendaProjectionTask[] {
  const byId = new Map<TaskId, AgendaProjectionTask>();
  for (const task of options.tasks) byId.set(task.id, projectLocalTask(task));
  for (const item of options.overviewTasks) {
    if (byId.has(item.taskId)) continue;
    byId.set(item.taskId, projectSummaryTask(item, options.userTimeZone));
  }
  return [...byId.values()];
}

export interface AgendaEventTiming {
  readonly allDay: boolean;
  readonly start: Date | string;
  readonly end?: Date | string | undefined;
}

/** Multi-day spans and untimed tasks render as all-day chips; timed blocks convert tz → instant. */
export function resolveAgendaEventTiming(
  task: AgendaProjectionTask,
): AgendaEventTiming | null {
  const date = task.scheduledDate;
  if (!date) return null;
  const spanEnd =
    task.scheduledEndDate && task.scheduledEndDate > date ? task.scheduledEndDate : null;
  if (spanEnd) {
    return { allDay: true, start: date, end: shiftDailyDate(spanEnd, 1) };
  }
  if (task.scheduledStartMin === null) {
    return { allDay: true, start: date };
  }
  const start = zonedWallClockToInstant(date, task.scheduledStartMin, task.timezone);
  if (Number.isNaN(start.getTime())) return { allDay: true, start: date };
  const durationMin = clampAgendaDurationMin(task.durationMin);
  return {
    allDay: false,
    start,
    end: new Date(start.getTime() + durationMin * 60_000),
  };
}

function buildAccent(task: AgendaProjectionTask, colorMode: AgendaColorMode): string {
  return resolveAgendaAccent({
    mode: colorMode,
    taskId: task.taskId,
    spaceId: task.spaceId,
    projectId: task.projectId,
    priority: task.priority,
  });
}

function buildTaskEventInput(
  task: AgendaProjectionTask,
  timing: AgendaEventTiming,
  options: { readonly readonly: boolean; readonly colorMode: AgendaColorMode },
): EventInput {
  const mediaEditable = !options.readonly && task.task !== null;
  return {
    id: `task:${task.taskId}`,
    title: task.title,
    start: timing.start,
    ...(timing.end === undefined ? {} : { end: timing.end }),
    allDay: timing.allDay,
    editable: mediaEditable,
    startEditable: mediaEditable,
    durationEditable: mediaEditable && !timing.allDay,
    className: resolveAgendaEventClassNames({
      kind: "task",
      allDay: timing.allDay,
      completed: task.completed,
    }),
    color: buildAccent(task, options.colorMode),
    extendedProps: {
      kind: "task",
      task: task.task,
      priority: task.priority,
      projection: task,
    } satisfies AgendaTaskEventExt,
  };
}

/**
 * Virtual recurrence occurrences share the source task's accent so a preview reads as "this task,
 * later" while the dashed `.inkade-fc-recurrence-preview` treatment keeps it visibly unmaterialized.
 */
function buildRecurrencePreviewInput(
  instance: VirtualTaskRecurrenceInstance,
  options: { readonly colorMode: AgendaColorMode },
): EventInput | null {
  const task = projectLocalTask(instance.task);
  const preview: AgendaProjectionTask = {
    ...task,
    scheduledDate: instance.occurrenceDate,
    scheduledStartMin: instance.scheduledStartMin,
    durationMin: instance.durationMin,
  };
  const timing = resolveAgendaEventTiming(preview);
  if (!timing) return null;
  return {
    id: instance.id,
    title: preview.title,
    start: timing.start,
    ...(timing.end === undefined ? {} : { end: timing.end }),
    allDay: timing.allDay,
    editable: false,
    startEditable: false,
    durationEditable: false,
    className: resolveAgendaEventClassNames({ kind: "task_recurrence_preview" }),
    color: buildAccent(preview, options.colorMode),
    extendedProps: {
      kind: "task_recurrence_preview",
      task: instance.task,
      occurrenceDate: instance.occurrenceDate,
    } satisfies AgendaRecurrencePreviewExt,
  };
}

function buildExternalEventInputs(
  events: readonly CalendarEventInstance[],
  subscriptionMetaById: ReadonlyMap<string, { readonly name: string; readonly color: string }>,
): EventInput[] {
  return events.map((instance) => {
    const meta = subscriptionMetaById.get(instance.subscriptionId);
    return {
      id: `ext:${instance.id}`,
      title: instance.title,
      start: instance.startAt,
      end: instance.endAt,
      allDay: instance.allDay,
      editable: false,
      startEditable: false,
      durationEditable: false,
      color: instance.color ?? meta?.color ?? "var(--muted-foreground)",
      className: resolveAgendaEventClassNames({ kind: "external", allDay: instance.allDay }),
      extendedProps: {
        kind: "external",
        instance,
        subscriptionName: meta?.name ?? "",
      } satisfies AgendaExternalEventExt,
    };
  });
}

export interface BuildAgendaEventsOptions {
  readonly projectionTasks: readonly AgendaProjectionTask[];
  readonly virtualRecurrences: readonly VirtualTaskRecurrenceInstance[];
  readonly externalEvents: readonly CalendarEventInstance[];
  readonly subscriptionMetaById: ReadonlyMap<string, { readonly name: string; readonly color: string }>;
  readonly colorMode: AgendaColorMode;
  readonly readonly: boolean;
  readonly showCompleted: boolean;
}

/** Single projection into FullCalendar `EventInput`s (tasks, virtual previews, external meetings). */
export function buildAgendaEventInputs(options: BuildAgendaEventsOptions): EventInput[] {
  const result: EventInput[] = [];
  const materializedKeys = new Set<string>();
  const dedupedTasks = dedupeTaskInstances(
    options.projectionTasks,
    (task) => ({ taskId: task.taskId, instanceDate: task.scheduledDate }),
    { prefer: (candidate, existing) => candidate.task !== null && existing.task === null },
  );
  for (const task of dedupedTasks) {
    if (!task.scheduledDate) continue;
    materializedKeys.add(resolveTaskInstanceKey(task.taskId, task.scheduledDate));
    if (task.completed && !options.showCompleted) continue;
    const timing = resolveAgendaEventTiming(task);
    if (!timing) continue;
    result.push(
      buildTaskEventInput(task, timing, {
        readonly: options.readonly,
        colorMode: options.colorMode,
      }),
    );
  }
  const dedupedRecurrences = dedupeTaskInstances(
    options.virtualRecurrences,
    (instance) => ({ taskId: instance.task.id, instanceDate: instance.occurrenceDate }),
  );
  for (const instance of dedupedRecurrences) {
    if (materializedKeys.has(resolveTaskInstanceKey(instance.task.id, instance.occurrenceDate))) {
      continue;
    }
    const input = buildRecurrencePreviewInput(instance, { colorMode: options.colorMode });
    if (input) result.push(input);
  }
  result.push(...buildExternalEventInputs(options.externalEvents, options.subscriptionMetaById));
  return result;
}

export function buildSubscriptionMetaMap(
  subscriptions: readonly CalendarSubscription[],
): ReadonlyMap<string, { readonly name: string; readonly color: string }> {
  const map = new Map<string, { readonly name: string; readonly color: string }>();
  for (const sub of subscriptions) map.set(sub.id, { name: sub.name, color: sub.color });
  return map;
}

/** `scheduledSlot` fallback for a projected start minute (composer locked slot). */
export function resolveAgendaProjectedSlot(startMin: number): TaskScheduleSlot {
  return slotForScheduledStartMin(startMin);
}
