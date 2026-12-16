import type { CalendarScheduleOverview } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

const EMPTY_OVERVIEW: CalendarScheduleOverview = { events: [], tasks: [] };

function normalizeOverview(raw: Partial<CalendarScheduleOverview> | undefined): CalendarScheduleOverview {
  return {
    events: Array.isArray(raw?.events) ? raw.events : [],
    tasks: Array.isArray(raw?.tasks) ? raw.tasks : [],
  };
}

export interface UseAgendaScheduleOverviewResult {
  readonly overview: CalendarScheduleOverview;
  readonly isLoading: boolean;
  readonly isError: boolean;
}

/**
 * Range projection for the Agenda grid.
 *
 * `GET /api/v1/calendar/schedule-overview` returns both tasks and enabled external ICS events in
 * one scoped query, so the Agenda no longer depends on a paginated local task page or a second
 * calendar-events round trip. The query key shares the SDK's `calendar-events` collection family so
 * existing `calendarChanged` invalidations refresh the overview for free.
 */
export function useAgendaScheduleOverview(
  start: string,
  end: string,
): UseAgendaScheduleOverviewResult {
  const client = useInkadeClient();
  const enabled = Boolean(start && end);
  const query = useQuery({
    queryKey: inkadeQueryKeys.calendarEvents({ start, end }),
    queryFn: () => client.calendar.getScheduleOverview({ start, end }),
    enabled,
    placeholderData: (previous) => previous ?? EMPTY_OVERVIEW,
  });
  // Identity-stable: FullCalendar re-creates event DOM whenever the `events` array identity
  // changes, so a fresh normalization object per render would make every pill flicker and
  // become un-clickable for real users (and Playwright).
  const overview = useMemo(() => normalizeOverview(query.data), [query.data]);
  return {
    overview,
    isLoading: query.isLoading,
    isError: query.isError,
  };
}
