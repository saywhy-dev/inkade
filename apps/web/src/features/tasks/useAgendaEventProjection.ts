import type { WorkspaceTaskItem } from "@inkade/core";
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
  readonly tasks: readonly WorkspaceTaskItem[];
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

  const tasksByTargetId = useMemo(() => {
    const map = new Map<string, WorkspaceTaskItem>();
    for (const item of tasks) {
      map.set(item.taskId ?? item.node.id, item);
      map.set(item.node.id, item);
    }
    return map;
  }, [tasks]);

  const anytimeTasks = useMemo(
    () =>
      tasks.filter(
        (item) => (item.node.scheduledDate ?? null) === null && item.node.checked !== true,
      ),
    [tasks],
  );

  const activeDayTasks = useMemo(() => {
    if (calendarView === "timeGridWeek") {
      const startYmd = toAgendaBoundaryYmd(visibleRange.start);
      const endYmd = toAgendaBoundaryYmd(visibleRange.end);
      return tasks.filter((item) => {
        const scheduledDate = item.node.scheduledDate ?? null;
        return scheduledDate !== null && scheduledDate >= startYmd && scheduledDate < endYmd;
      });
    }
    return tasks.filter((item) => (item.node.scheduledDate ?? null) === activeDate);
  }, [activeDate, calendarView, tasks, visibleRange.end, visibleRange.start]);

  const totalPlannedMin = useMemo(
    () =>
      activeDayTasks.reduce(
        (acc, item) =>
          acc + (item.node.checked ? 0 : (item.node.durationMin ?? AGENDA_CONFIG.defaultDurationMin)),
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
    tasksByTargetId,
    anytimeTasks,
    activeDayTasks,
    totalPlannedMin,
    externalEvents,
    calendarEvents,
  };
}
