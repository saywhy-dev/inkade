/**
 * Entry builders for the native Agenda projection: task / external-event intervals,
 * untimed chips, cross-day event clipping, and deterministic ordering.
 */
import {
  formatLocalIsoDate,
  formatUtcIsoDate,
  parseLocalIsoDate,
  shiftLocalCalendarDate,
  type ProjectId,
  type SpaceId,
  type TaskPriority,
  type WorkflowStateId,
} from "@inkade/core";
import {
  AGENDA_DAY_END_MIN,
  AGENDA_DAY_START_MIN,
  AGENDA_DEFAULT_DURATION_MIN,
  computeAgendaBlockFrame,
  type AgendaBlockFrame,
  type AgendaLaneInterval,
  type AgendaLanePlacement,
} from "./agenda-geometry.ts";

export type AgendaEntryKind = "task" | "external";

export interface AgendaTaskInput {
  readonly id: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly title: string;
  readonly priority: TaskPriority;
  readonly completed: boolean;
  readonly statusId?: WorkflowStateId | null | undefined;
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
}

export interface AgendaExternalEventInput {
  readonly id: string;
  readonly title: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly allDay: boolean;
  readonly color: string;
  readonly calendarName: string;
}

export interface AgendaTimedEntry extends AgendaBlockFrame, AgendaLanePlacement {
  readonly key: string;
  readonly kind: AgendaEntryKind;
  readonly taskId: string | null;
  readonly eventId: string | null;
  readonly title: string;
  readonly priority: TaskPriority | null;
  readonly completed: boolean;
  readonly readOnly: boolean;
  readonly color: string;
  readonly calendarName: string | null;
  readonly continuesBefore: boolean;
  readonly continuesAfter: boolean;
}

export interface AgendaUntimedEntry {
  readonly key: string;
  readonly kind: AgendaEntryKind;
  readonly taskId: string | null;
  readonly eventId: string | null;
  readonly title: string;
  readonly priority: TaskPriority | null;
  readonly completed: boolean;
  readonly readOnly: boolean;
  readonly color: string;
  readonly calendarName: string | null;
  readonly allDay: boolean;
}

export interface AgendaDayBucket {
  readonly date: string;
  readonly weekdayIndex: number;
  readonly isToday: boolean;
  readonly isWeekend: boolean;
  readonly timed: readonly AgendaTimedEntry[];
  readonly untimed: readonly AgendaUntimedEntry[];
}

export interface EventBlockInput extends AgendaLaneInterval {
  readonly date: string;
  readonly event: AgendaExternalEventInput;
  readonly key: string;
  readonly continuesBefore: boolean;
  readonly continuesAfter: boolean;
}

export interface TaskBlockInput extends AgendaLaneInterval {
  readonly task: AgendaTaskInput;
  readonly key: string;
}

const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
  p1: 0,
  p2: 1,
  p3: 2,
  p4: 3,
  none: 4,
};

export function shiftAgendaIsoDate(isoDate: string, deltaDays: number): string {
  const parsed = parseLocalIsoDate(isoDate);
  const base = parsed ?? new Date();
  return formatLocalIsoDate(shiftLocalCalendarDate(base, deltaDays));
}

export function resolveAgendaWeekdayIndex(isoDate: string): number {
  return parseLocalIsoDate(isoDate)?.getDay() ?? 0;
}

export function compareAgendaTasks(a: AgendaTaskInput, b: AgendaTaskInput): number {
  const rank = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (rank !== 0) return rank;
  return a.title.localeCompare(b.title);
}

export function buildTaskTimedEntry(block: TaskBlockInput, date: string): AgendaTimedEntry {
  const task = block.task;
  const duration = task.durationMin ?? AGENDA_DEFAULT_DURATION_MIN;
  const frame = computeAgendaBlockFrame(block.startMin, duration);
  return {
    ...frame,
    key: `${block.key}:${date}`,
    kind: "task",
    taskId: task.id,
    eventId: null,
    title: task.title,
    priority: task.priority,
    completed: task.completed,
    readOnly: false,
    color: "",
    calendarName: null,
    continuesBefore: frame.clippedBefore,
    continuesAfter: frame.clippedAfter,
    laneIndex: 0,
    laneCount: 1,
  };
}

export function buildEventTimedEntry(block: EventBlockInput, date: string): AgendaTimedEntry {
  const event = block.event;
  const frame = computeAgendaBlockFrame(
    block.startMin,
    Math.max(1, block.endMin - block.startMin),
  );
  return {
    ...frame,
    key: `${block.key}:${date}`,
    kind: "external",
    taskId: null,
    eventId: event.id,
    title: event.title,
    priority: null,
    completed: false,
    readOnly: true,
    color: event.color,
    calendarName: event.calendarName,
    continuesBefore: block.continuesBefore,
    continuesAfter: block.continuesAfter,
    laneIndex: 0,
    laneCount: 1,
  };
}

export function buildTaskUntimedEntry(task: AgendaTaskInput, date: string): AgendaUntimedEntry {
  return {
    key: `task:${task.id}:${date}`,
    kind: "task",
    taskId: task.id,
    eventId: null,
    title: task.title,
    priority: task.priority,
    completed: task.completed,
    readOnly: false,
    color: "",
    calendarName: null,
    allDay: false,
  };
}

export function buildEventUntimedEntry(
  event: AgendaExternalEventInput,
  date: string,
): AgendaUntimedEntry {
  return {
    key: `event:${event.id}:${date}`,
    kind: "external",
    taskId: null,
    eventId: event.id,
    title: event.title,
    priority: null,
    completed: false,
    readOnly: true,
    color: event.color,
    calendarName: event.calendarName,
    allDay: event.allDay,
  };
}

function readEventInstant(raw: string): Date | null {
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Splits a timed external event across every visible day it touches. */
export function resolveTimedEventBlocks(
  event: AgendaExternalEventInput,
  visibleDates: ReadonlySet<string>,
): readonly EventBlockInput[] {
  const start = readEventInstant(event.startAt);
  const end = readEventInstant(event.endAt);
  if (!start || !end) return [];
  const startDate = formatLocalIsoDate(start);
  const endDate = formatLocalIsoDate(end);
  const blocks: EventBlockInput[] = [];

  for (const date of visibleDates) {
    if (date < startDate || date > endDate) continue;
    const startMin =
      date === startDate ? start.getHours() * 60 + start.getMinutes() : AGENDA_DAY_START_MIN;
    const endMin =
      date === endDate ? end.getHours() * 60 + end.getMinutes() : AGENDA_DAY_END_MIN;
    if (date !== startDate && endMin === 0) continue;
    if (endMin <= startMin) continue;
    blocks.push({
      key: `event:${event.id}`,
      date,
      event,
      startMin,
      endMin,
      continuesBefore: startDate < date,
      continuesAfter: endDate > date,
    });
  }
  return blocks;
}

/** Resolves the visible dates covered by an all-day event (end date exclusive). */
export function resolveAllDayEventDates(
  event: AgendaExternalEventInput,
  visibleDates: ReadonlySet<string>,
): readonly string[] {
  const start = readEventInstant(event.startAt);
  if (!start) return [];
  const end = readEventInstant(event.endAt);
  const startDay = formatUtcIsoDate(start);
  const endDay = end ? formatUtcIsoDate(end) : startDay;
  const rangeEndExclusive = endDay > startDay ? endDay : shiftAgendaIsoDate(startDay, 1);
  return [...visibleDates].filter((date) => date >= startDay && date < rangeEndExclusive);
}

export function sortTimedEntries(
  entries: readonly AgendaTimedEntry[],
): readonly AgendaTimedEntry[] {
  return [...entries].sort((a, b) => {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin;
    if (a.laneIndex !== b.laneIndex) return a.laneIndex - b.laneIndex;
    return a.title.localeCompare(b.title);
  });
}

export function sortUntimedEntries(
  entries: readonly AgendaUntimedEntry[],
): readonly AgendaUntimedEntry[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "task" ? -1 : 1;
    if (a.completed !== b.completed) return a.completed ? 1 : -1;
    return a.title.localeCompare(b.title);
  });
}
