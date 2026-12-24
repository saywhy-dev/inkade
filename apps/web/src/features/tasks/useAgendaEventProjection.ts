import {
  isTaskCompleted,
  type AgendaColorMode,
  type CalendarEventInstance,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { projectVirtualRecurrences } from "@inkade/core/schedule-runtime";
import { useInkadeCalendarSubscriptions } from "@inkade/client-runtime";
import { useMemo } from "react";
import {
  buildAgendaEventInputs,
  buildSubscriptionMetaMap,
  resolveAgendaProjectionTasks,
  toAgendaBoundaryYmd,
  type AgendaProjectionTask,
} from "./agenda/agenda-event-projection.ts";
import {
  collectAgendaBusyDates,
  resolveAgendaCapacity,
  summarizeAgendaPlannedRange,
  sumAgendaPlannedMinutes,
  type AgendaCapacity,
  type AgendaPlannedRangeSummary,
} from "./agenda/agenda-planning-derivations.ts";
import { isSingleDayAgendaView, type AgendaCalendarViewType } from "./agenda/agenda-view-config.ts";
import { resolveUserTimeZone } from "./agenda/agenda-timezone.ts";
import { useAgendaScheduleOverview } from "./agenda/useAgendaScheduleOverview.ts";

export interface UseAgendaEventProjectionOptions {
  readonly tasks: readonly TaskRecord[];
  readonly activeDate: string;
  readonly calendarView: AgendaCalendarViewType;
  readonly visibleRange: { readonly start: string; readonly end: string };
  readonly readonly: boolean;
  readonly colorMode: AgendaColorMode;
  readonly showCompleted: boolean;
  /** When top-bar unified filters are active, only these task summaries may reach the grid. */
  readonly visibleTaskIds?: ReadonlySet<TaskId> | undefined;
  readonly workHoursStart?: string | null | undefined;
  readonly workHoursEnd?: string | null | undefined;
}

export interface AgendaEventProjection {
  readonly calendarEvents: ReturnType<typeof buildAgendaEventInputs>;
  readonly tasksById: ReadonlyMap<string, TaskRecord>;
  readonly anytimeTasks: readonly TaskRecord[];
  readonly dayTasks: readonly AgendaProjectionTask[];
  readonly rangeSummary: AgendaPlannedRangeSummary;
  readonly busyDates: ReadonlySet<string>;
  readonly capacity: AgendaCapacity;
  readonly externalEvents: readonly CalendarEventInstance[];
  readonly overviewLoading: boolean;
}

/**
 * Single projection pipeline for the Agenda grid.
 *
 * 1. `getScheduleOverview` supplies every task/meeting in the visible range (scoped server-side).
 * 2. Local `TaskRecord`s override summaries so optimistic scheduling paints immediately.
 * 3. Recurring tasks expand into dashed virtual previews for the visible window.
 * 4. Color mode resolves one accent per event; nothing downstream re-derives colors.
 */
export function useAgendaEventProjection({
  tasks,
  activeDate,
  calendarView,
  visibleRange,
  readonly,
  colorMode,
  showCompleted,
  visibleTaskIds,
  workHoursStart,
  workHoursEnd,
}: UseAgendaEventProjectionOptions): AgendaEventProjection {
  const userTimeZone = useMemo(() => resolveUserTimeZone(), []);
  const rangeStart = useMemo(() => toAgendaBoundaryYmd(visibleRange.start) || activeDate, [
    activeDate,
    visibleRange.start,
  ]);
  const rangeEnd = useMemo(() => toAgendaBoundaryYmd(visibleRange.end) || activeDate, [
    activeDate,
    visibleRange.end,
  ]);

  const overviewQuery = useAgendaScheduleOverview(rangeStart, rangeEnd);
  const subscriptionsQuery = useInkadeCalendarSubscriptions();

  const subscriptionMetaById = useMemo(
    () => buildSubscriptionMetaMap(subscriptionsQuery.data ?? []),
    [subscriptionsQuery.data],
  );

  const tasksById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const task of tasks) map.set(task.id, task);
    return map;
  }, [tasks]);

  const overviewTasks = useMemo(
    () =>
      visibleTaskIds
        ? overviewQuery.overview.tasks.filter((item) => visibleTaskIds.has(item.taskId))
        : overviewQuery.overview.tasks,
    [overviewQuery.overview.tasks, visibleTaskIds],
  );

  const projectionTasks = useMemo(
    () =>
      resolveAgendaProjectionTasks({
        tasks,
        overviewTasks,
        userTimeZone,
      }),
    [overviewTasks, tasks, userTimeZone],
  );

  const virtualRecurrences = useMemo(
    () => projectVirtualRecurrences(tasks, rangeStart, rangeEnd),
    [rangeEnd, rangeStart, tasks],
  );

  const calendarEvents = useMemo(
    () =>
      buildAgendaEventInputs({
        projectionTasks,
        virtualRecurrences,
        externalEvents: overviewQuery.overview.events,
        subscriptionMetaById,
        colorMode,
        readonly,
        showCompleted,
      }),
    [
      colorMode,
      overviewQuery.overview.events,
      projectionTasks,
      readonly,
      showCompleted,
      subscriptionMetaById,
      virtualRecurrences,
    ],
  );

  const anytimeTasks = useMemo(
    () => tasks.filter((task) => task.scheduledDate === null && !isTaskCompleted(task)),
    [tasks],
  );

  const dayTasks = useMemo(() => {
    if (isSingleDayAgendaView(calendarView)) {
      return projectionTasks.filter((task) => {
        const scheduledDate = task.scheduledDate ?? null;
        if (!scheduledDate) return false;
        if (scheduledDate === activeDate) return true;
        return Boolean(
          task.scheduledEndDate && scheduledDate <= activeDate && task.scheduledEndDate >= activeDate,
        );
      });
    }
    return projectionTasks.filter((task) => {
      const scheduledDate = task.scheduledDate ?? null;
      if (!scheduledDate) return false;
      if (scheduledDate >= rangeStart && scheduledDate <= rangeEnd) return true;
      return Boolean(
        task.scheduledEndDate && scheduledDate <= rangeEnd && task.scheduledEndDate >= rangeStart,
      );
    });
  }, [activeDate, calendarView, projectionTasks, rangeEnd, rangeStart]);

  const rangeSummary = useMemo(() => summarizeAgendaPlannedRange(dayTasks), [dayTasks]);

  const busyDates = useMemo(
    () =>
      collectAgendaBusyDates({
        projectionTasks,
        externalEvents: overviewQuery.overview.events,
      }),
    [overviewQuery.overview.events, projectionTasks],
  );

  const capacity = useMemo(
    () =>
      resolveAgendaCapacity({
        plannedMin: sumAgendaPlannedMinutes(projectionTasks, activeDate),
        workHoursStart,
        workHoursEnd,
      }),
    [activeDate, projectionTasks, workHoursEnd, workHoursStart],
  );

  return {
    calendarEvents,
    tasksById,
    anytimeTasks,
    dayTasks,
    rangeSummary,
    busyDates,
    capacity,
    externalEvents: overviewQuery.overview.events,
    overviewLoading: overviewQuery.isLoading,
  };
}
