import { isTaskCompleted, type TaskRecord } from "@inkade/core";
import {
  useInkadeCalendarEvents,
  useInkadeCalendarSubscriptions,
} from "@inkade/sdk/react";
import { useMemo } from "react";
import { AGENDA_CONFIG } from "../shared/task-presenters.ts";
import {
  buildAgendaCalendarEvents,
  buildSubscriptionMetaMap,
  toAgendaBoundaryYmd,
  type AgendaCalendarViewType,
} from "./agenda-projection-helpers.ts";

export interface UseAgendaEventProjectionOptions {
  readonly tasks: readonly TaskRecord[];
  readonly activeDate: string;
  readonly calendarView: AgendaCalendarViewType;
  readonly visibleRange: { readonly start: string; readonly end: string };
  readonly readonly: boolean;
}

export function useAgendaEventProjection({
  tasks,
  activeDate,
  calendarView,
  visibleRange,
  readonly,
}: UseAgendaEventProjectionOptions) {
  const subscriptionsQuery = useInkadeCalendarSubscriptions();
  const eventsQuery = useInkadeCalendarEvents({
    start: visibleRange.start,
    end: visibleRange.end,
  });

  const subscriptionMetaById = useMemo(
    () => buildSubscriptionMetaMap(subscriptionsQuery.data ?? []),
    [subscriptionsQuery.data],
  );

  const tasksById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const task of tasks) map.set(task.id, task);
    return map;
  }, [tasks]);

  const anytimeTasks = useMemo(
    () =>
      tasks.filter(
        (task) => task.scheduledDate === null && !isTaskCompleted(task),
      ),
    [tasks],
  );

  const activeDayTasks = useMemo(() => {
    if (calendarView === "timeGridWeek") {
      const startYmd = toAgendaBoundaryYmd(visibleRange.start);
      const endYmd = toAgendaBoundaryYmd(visibleRange.end);
      return tasks.filter((task) => {
        const scheduledDate = task.scheduledDate ?? null;
        return scheduledDate !== null && scheduledDate >= startYmd && scheduledDate < endYmd;
      });
    }
    return tasks.filter((task) => task.scheduledDate === activeDate);
  }, [activeDate, calendarView, tasks, visibleRange.end, visibleRange.start]);

  const totalPlannedMin = useMemo(
    () =>
      activeDayTasks.reduce(
        (acc, task) =>
          acc + (isTaskCompleted(task) ? 0 : (task.durationMin ?? AGENDA_CONFIG.defaultDurationMin)),
        0,
      ),
    [activeDayTasks],
  );

  const externalEvents = useMemo(() => eventsQuery.data ?? [], [eventsQuery.data]);

  const calendarEvents = useMemo(
    () =>
      buildAgendaCalendarEvents({
        tasks,
        externalEvents,
        subscriptionMetaById,
        readonly,
      }),
    [externalEvents, readonly, subscriptionMetaById, tasks],
  );

  return {
    tasksById,
    anytimeTasks,
    activeDayTasks,
    totalPlannedMin,
    externalEvents,
    calendarEvents,
  };
}
