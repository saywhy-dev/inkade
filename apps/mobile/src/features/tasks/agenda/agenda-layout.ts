/**
 * Pure projection layer for the native Mobile Agenda.
 *
 * Turns first-class tasks + read-only external calendar events into per-day buckets:
 * minute-accurate timed blocks with conflict lanes, an untimed/all-day strip, and the
 * unscheduled backlog pool. No React Native imports, so the whole contract is unit tested.
 */
import { dedupeTaskInstances } from "@inkade/core/pure";
import {
  AGENDA_DEFAULT_DURATION_MIN,
  assignAgendaLanes,
  type AgendaRangeMode,
} from "./agenda-geometry.ts";
import {
  buildEventTimedEntry,
  buildEventUntimedEntry,
  buildTaskTimedEntry,
  buildTaskUntimedEntry,
  compareAgendaTasks,
  resolveAgendaWeekdayIndex,
  resolveAllDayEventDates,
  resolveTimedEventBlocks,
  shiftAgendaIsoDate,
  sortTimedEntries,
  sortUntimedEntries,
  type AgendaDayBucket,
  type AgendaExternalEventInput,
  type AgendaTaskInput,
  type AgendaTimedEntry,
  type AgendaUntimedEntry,
  type EventBlockInput,
  type TaskBlockInput,
} from "./agenda-entries.ts";

export interface AgendaDateRange {
  readonly mode: AgendaRangeMode;
  readonly focusDate: string;
  readonly dates: readonly string[];
  readonly startDate: string;
  readonly endDate: string;
}

export interface AgendaProjection {
  readonly mode: AgendaRangeMode;
  readonly focusDate: string;
  readonly range: AgendaDateRange;
  readonly days: readonly AgendaDayBucket[];
  readonly pool: readonly AgendaTaskInput[];
}

export interface BuildAgendaProjectionInput {
  readonly focusDate: string;
  readonly mode: AgendaRangeMode;
  readonly todayIso: string;
  readonly tasks: readonly AgendaTaskInput[];
  readonly events: readonly AgendaExternalEventInput[];
}

/** Builds the continuous date range rendered by Day (1) or 3-Day mode. */
export function resolveAgendaDateRange(
  focusDate: string,
  mode: AgendaRangeMode,
): AgendaDateRange {
  const spanDays = mode === "three-day" ? 3 : 1;
  const dates = Array.from({ length: spanDays }, (_, index) =>
    shiftAgendaIsoDate(focusDate, index),
  );
  const lastDate = dates[dates.length - 1] ?? focusDate;
  return { mode, focusDate, dates, startDate: focusDate, endDate: lastDate };
}

/** Steps the focused range by one Day or one 3-Day page. */
export function stepAgendaFocusDate(
  focusDate: string,
  mode: AgendaRangeMode,
  direction: -1 | 1,
): string {
  return shiftAgendaIsoDate(focusDate, (mode === "three-day" ? 3 : 1) * direction);
}

function createDayBuckets(
  dates: readonly string[],
  todayIso: string,
): ReadonlyMap<string, AgendaDayBucket> {
  return new Map(
    dates.map((date) => {
      const weekdayIndex = resolveAgendaWeekdayIndex(date);
      const bucket: AgendaDayBucket = {
        date,
        weekdayIndex,
        isToday: date === todayIso,
        isWeekend: weekdayIndex === 0 || weekdayIndex === 6,
        timed: [],
        untimed: [],
      };
      return [date, bucket];
    }),
  );
}

function collectTaskBlocks(
  tasks: readonly AgendaTaskInput[],
  visibleDates: ReadonlySet<string>,
): {
  readonly blocksByDate: ReadonlyMap<string, TaskBlockInput[]>;
  readonly untimedByDate: ReadonlyMap<string, AgendaUntimedEntry[]>;
} {
  const blocksByDate = new Map<string, TaskBlockInput[]>();
  const untimedByDate = new Map<string, AgendaUntimedEntry[]>();

  for (const task of tasks) {
    if (!task.scheduledDate || !visibleDates.has(task.scheduledDate)) continue;
    if (task.scheduledStartMin === null) {
      const bucket = untimedByDate.get(task.scheduledDate) ?? [];
      bucket.push(buildTaskUntimedEntry(task, task.scheduledDate));
      untimedByDate.set(task.scheduledDate, bucket);
      continue;
    }
    const duration = task.durationMin ?? AGENDA_DEFAULT_DURATION_MIN;
    const blocks = blocksByDate.get(task.scheduledDate) ?? [];
    blocks.push({
      key: `task:${task.id}`,
      task,
      startMin: task.scheduledStartMin,
      endMin: task.scheduledStartMin + duration,
    });
    blocksByDate.set(task.scheduledDate, blocks);
  }
  return { blocksByDate, untimedByDate };
}

function collectEventBlocks(
  events: readonly AgendaExternalEventInput[],
  visibleDates: ReadonlySet<string>,
): {
  readonly blocksByDate: ReadonlyMap<string, EventBlockInput[]>;
  readonly untimedByDate: ReadonlyMap<string, AgendaUntimedEntry[]>;
} {
  const blocksByDate = new Map<string, EventBlockInput[]>();
  const untimedByDate = new Map<string, AgendaUntimedEntry[]>();

  for (const event of events) {
    if (event.allDay) {
      for (const date of resolveAllDayEventDates(event, visibleDates)) {
        const bucket = untimedByDate.get(date) ?? [];
        bucket.push(buildEventUntimedEntry(event, date));
        untimedByDate.set(date, bucket);
      }
      continue;
    }
    for (const block of resolveTimedEventBlocks(event, visibleDates)) {
      const bucket = blocksByDate.get(block.date) ?? [];
      bucket.push(block);
      blocksByDate.set(block.date, bucket);
    }
  }
  return { blocksByDate, untimedByDate };
}

function mergeUntimed(
  primary: ReadonlyMap<string, AgendaUntimedEntry[]>,
  secondary: ReadonlyMap<string, AgendaUntimedEntry[]>,
  date: string,
): readonly AgendaUntimedEntry[] {
  return sortUntimedEntries([...(primary.get(date) ?? []), ...(secondary.get(date) ?? [])]);
}

function projectDayTimed(
  date: string,
  taskBlocks: readonly TaskBlockInput[],
  eventBlocks: readonly EventBlockInput[],
): readonly AgendaTimedEntry[] {
  const taskEntries = taskBlocks.map((block) => buildTaskTimedEntry(block, date));
  const eventEntries = eventBlocks.map((block) => buildEventTimedEntry(block, date));
  const laneInputs = [...taskEntries, ...eventEntries].map((entry) => ({
    entry,
    startMin: entry.startMin,
    endMin: entry.endMin,
  }));
  const placed = assignAgendaLanes(laneInputs).map(({ entry, ...placement }) => ({
    ...entry,
    laneIndex: placement.laneIndex,
    laneCount: placement.laneCount,
  }));
  return sortTimedEntries(placed);
}

/**
 * Projects tasks and external events onto Day / 3-Day columns, splitting untimed and
 * all-day items away from the minute-accurate timeline and collecting the backlog pool.
 */
export function buildAgendaProjection(input: BuildAgendaProjectionInput): AgendaProjection {
  const uniqueTasks = dedupeTaskInstances(input.tasks, (task) => ({
    taskId: task.id,
    instanceDate: task.scheduledDate,
  }));
  const range = resolveAgendaDateRange(input.focusDate, input.mode);
  const visibleDates = new Set(range.dates);
  const days = createDayBuckets(range.dates, input.todayIso);
  const taskBlocks = collectTaskBlocks(uniqueTasks, visibleDates);
  const eventBlocks = collectEventBlocks(input.events, visibleDates);

  const projectedDays = range.dates.map((date): AgendaDayBucket => {
    const day = days.get(date);
    const timed = projectDayTimed(
      date,
      taskBlocks.blocksByDate.get(date) ?? [],
      eventBlocks.blocksByDate.get(date) ?? [],
    );
    return {
      date,
      weekdayIndex: day?.weekdayIndex ?? resolveAgendaWeekdayIndex(date),
      isToday: day?.isToday ?? date === input.todayIso,
      isWeekend: day?.isWeekend ?? false,
      timed,
      untimed: mergeUntimed(taskBlocks.untimedByDate, eventBlocks.untimedByDate, date),
    };
  });

  const pool = uniqueTasks
    .filter((task) => task.scheduledDate === null && !task.completed)
    .sort(compareAgendaTasks);

  return {
    mode: input.mode,
    focusDate: input.focusDate,
    range,
    days: projectedDays,
    pool,
  };
}

/** Counts timed blocks across all visible columns (drives the quiet empty hint). */
export function countAgendaTimedEntries(projection: AgendaProjection): number {
  return projection.days.reduce((total, day) => total + day.timed.length, 0);
}
