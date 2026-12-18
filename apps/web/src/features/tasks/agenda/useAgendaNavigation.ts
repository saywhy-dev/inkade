import type { CalendarApi, DatesSetInfo } from "@fullcalendar/react";
import { formatLocalIsoDate } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { shiftDailyDate } from "../../shell/dates.ts";
import type { AgendaKernelDragState } from "./AgendaCalendarKernel.tsx";
import type { AgendaTimeRangeSelection } from "./agenda-kernel-support.tsx";
import type { AgendaCalendarViewType } from "./agenda-view-config.ts";
import { resolveUserTimeZone, zonedWallClockToInstant } from "./agenda-timezone.ts";
import { useAgendaKeyboard } from "./useAgendaKeyboard.ts";

export interface AgendaVisibleRange {
  readonly start: string;
  readonly end: string;
}

const AGENDA_VISIBLE_RANGE_DAYS = 7;

function initialVisibleRange(todayDate: string): AgendaVisibleRange {
  return {
    start: shiftDailyDate(todayDate, -1),
    end: shiftDailyDate(todayDate, AGENDA_VISIBLE_RANGE_DAYS),
  };
}

/** `C` opens the composer on the next quarter-hour of the focused day. */
function buildAgendaKeyboardSelection(
  date: string,
  todayDate: string,
  container: HTMLElement | null,
  now: Date = new Date(),
): AgendaTimeRangeSelection {
  const timeZone = resolveUserTimeZone();
  const startMin =
    date === todayDate
      ? Math.min(22 * 60, Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15)
      : 9 * 60;
  const durationMin = 30;
  const start = zonedWallClockToInstant(date, startMin, timeZone);
  const end = new Date(start.getTime() + durationMin * 60_000);
  const rect = container?.getBoundingClientRect() ?? null;
  const anchorRect = rect
    ? {
        top: rect.top + 80,
        left: rect.left + 120,
        right: rect.left + 120,
        bottom: rect.top + 80,
        width: 0,
        height: 0,
      }
    : { top: 120, left: 120, right: 120, bottom: 120, width: 0, height: 0 };
  return { scheduledDate: date, scheduledStartMin: startMin, durationMin, allDay: false, start, end, anchorRect };
}

export interface UseAgendaNavigationOptions {
  readonly todayDate: string;
  readonly initialDate?: string | undefined;
  readonly readonly: boolean;
  readonly onSwitchView: (view: AgendaCalendarViewType) => void;
  readonly onActiveDateChange?: ((nextDate: string | undefined) => void) | undefined;
  readonly onUndo: () => void;
  readonly onBeforeCreate?: (() => void) | undefined;
}

/**
 * Calendar navigation + grid interaction state: the FullCalendar API ref, the focus day, the
 * inclusive visible window, drag state, the anchored-create selection, and the keyboard map
 * (`D 3 5 W M A`, `T`, arrows, `C`, `Cmd/Ctrl+Z`).
 */
export function useAgendaNavigation({
  todayDate,
  initialDate,
  readonly,
  onSwitchView,
  onActiveDateChange,
  onUndo,
  onBeforeCreate,
}: UseAgendaNavigationOptions) {
  const resolvedInitialDate = initialDate ?? todayDate;
  const apiRef = useRef<CalendarApi | null>(null);
  const gridWrapRef = useRef<HTMLDivElement | null>(null);
  const anytimeRef = useRef<HTMLElement | null>(null);
  const [activeDate, setActiveDate] = useState(resolvedInitialDate);
  const activeDateRef = useRef(resolvedInitialDate);
  const didInitDatesRef = useRef(false);
  const [visibleRange, setVisibleRange] = useState<AgendaVisibleRange>(() =>
    initialVisibleRange(resolvedInitialDate),
  );
  const [dragState, setDragState] = useState<AgendaKernelDragState | null>(null);
  const [selection, setSelection] = useState<AgendaTimeRangeSelection | null>(null);

  useEffect(() => {
    if (!initialDate || initialDate === activeDateRef.current) return;
    activeDateRef.current = initialDate;
    setActiveDate(initialDate);
    apiRef.current?.gotoDate(initialDate);
  }, [initialDate]);

  const goToDate = useCallback(
    (date: string): void => {
      const target = date.slice(0, 10);
      if (!target) return;
      activeDateRef.current = target;
      setActiveDate(target);
      apiRef.current?.gotoDate(target);
      onActiveDateChange?.(target === todayDate ? undefined : target);
    },
    [onActiveDateChange, todayDate],
  );

  const handleDatesSet = useCallback(
    (info: DatesSetInfo): void => {
      const start = info.startStr.slice(0, 10);
      // FullCalendar ranges end exclusively; the Agenda keeps an inclusive calendar-day window.
      const inclusiveEnd = shiftDailyDate(info.endStr.slice(0, 10), -1);
      const rangeStart = formatLocalIsoDate(info.view.currentStart);
      const prevActive = activeDateRef.current;
      const nextActive = prevActive >= start && prevActive <= inclusiveEnd ? prevActive : rangeStart;
      activeDateRef.current = nextActive;
      setActiveDate(nextActive);
      setVisibleRange((previous) =>
        previous.start === start && previous.end === inclusiveEnd
          ? previous
          : { start, end: inclusiveEnd },
      );
      if (!didInitDatesRef.current) {
        didInitDatesRef.current = true;
        return;
      }
      if (nextActive !== prevActive) {
        onActiveDateChange?.(nextActive === todayDate ? undefined : nextActive);
      }
    },
    [onActiveDateChange, todayDate],
  );

  const handleStep = useCallback((direction: -1 | 1): void => {
    const api = apiRef.current;
    if (!api) return;
    if (direction < 0) api.prev();
    else api.next();
  }, []);

  const handleToday = useCallback((): void => {
    activeDateRef.current = todayDate;
    setActiveDate(todayDate);
    apiRef.current?.today();
    onActiveDateChange?.(undefined);
  }, [onActiveDateChange, todayDate]);

  const openCreatePopover = useCallback((): void => {
    if (readonly) return;
    onBeforeCreate?.();
    setSelection(buildAgendaKeyboardSelection(activeDate, todayDate, gridWrapRef.current));
  }, [activeDate, onBeforeCreate, readonly, todayDate]);

  useAgendaKeyboard({
    enabled: !readonly,
    onCreate: openCreatePopover,
    onSelectView: onSwitchView,
    onStep: handleStep,
    onToday: handleToday,
    onUndo,
  });

  return {
    apiRef,
    gridWrapRef,
    anytimeRef,
    activeDate,
    visibleRange,
    dragState,
    setDragState,
    selection,
    setSelection,
    goToDate,
    handleDatesSet,
    handleStep,
    handleToday,
    openCreatePopover,
  };
}
