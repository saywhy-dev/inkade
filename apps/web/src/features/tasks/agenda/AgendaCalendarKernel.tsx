import {
  Calendar,
  type CalendarRef,
  type DateClickInfo,
  type DateSelectInfo,
  type DatesSetInfo,
  type EventClickInfo,
  type EventDragStartInfo,
  type EventDragStopInfo,
  type EventDropInfo,
  type SlotHeaderInfo,
} from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import listPlugin from "@fullcalendar/react/list";
import zhCnLocale from "@fullcalendar/react/locales/zh-cn";
import multimonthPlugin from "@fullcalendar/react/multimonth";
import classicTheme from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import type { TaskId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AGENDA_CONFIG } from "../../shared/task-presenters.ts";
import {
  AGENDA_CALENDAR_VIEWS,
  buildAgendaBusinessHours,
  computeAgendaScrollTime,
  formatAgendaTimeZoneOffsetLabel,
  getAgendaSlotDensitySpec,
  resolveAgendaSlotDensity,
} from "./agenda-view-config.ts";
import {
  AGENDA_SELECT_MIN_DISTANCE_PX,
  ensureAgendaScrollersFocusable,
  readAgendaDraggedTask,
  readAgendaExtendedProps,
  isClientPointInsideRect,
  renderAgendaDayHeaderContent,
  renderAgendaEventCardContent,
  renderAgendaNowIndicatorPill,
  renderAgendaSlotHeaderContent,
  resolveAgendaBlankClickAction,
  resolveAgendaDateClickSelection,
  resolveAgendaSelection,
  type AgendaBlankClickState,
  useAgendaKernelHeight,
} from "./agenda-kernel-support.tsx";

/**
 * Engine boundary. Everything FullCalendar-specific lives in this file, so the
 * surrounding Agenda planning UX (sidebar, popovers, shortcuts, undo) never
 * imports `@fullcalendar/*`.
 */
const AGENDA_KERNEL_PLUGINS = [
  timeGridPlugin,
  dayGridPlugin,
  listPlugin,
  multimonthPlugin,
  interactionPlugin,
  classicTheme,
];

const AGENDA_KERNEL_DEFAULT_HEIGHT = 620;
const AGENDA_DBLCLICK_PAIR_WINDOW_MS = 400;
const AGENDA_DBLCLICK_PAIR_DISTANCE_PX = 12;
const BLANK_DBLCLICK_IGNORE_SELECTOR =
  '.inkade-fc-task-event, .inkade-fc-external-event, .inkade-fc-recurrence-preview, .inkade-fc-more-link, .inkade-fc-slot-header, .fc-col-header-cell, [data-inkade-ui-overlay="true"], button, a, input, textarea, select, [role="checkbox"], [role="button"], [contenteditable="true"]';

interface AgendaClientPoint {
  readonly clientX: number;
  readonly clientY: number;
}

interface AgendaTimedClientPoint extends AgendaClientPoint {
  readonly time: number;
}

function readFiniteClientPoint(ev: unknown): AgendaClientPoint | null {
  if (ev === null || typeof ev !== "object") return null;
  const candidate = ev as { readonly clientX?: unknown; readonly clientY?: unknown };
  if (
    typeof candidate.clientX !== "number" ||
    typeof candidate.clientY !== "number" ||
    !Number.isFinite(candidate.clientX) ||
    !Number.isFinite(candidate.clientY)
  ) {
    return null;
  }
  return { clientX: candidate.clientX, clientY: candidate.clientY };
}

function isWithinDblClickPair(
  timed: AgendaTimedClientPoint,
  point: AgendaClientPoint,
  now: number,
): boolean {
  return (
    now - timed.time <= AGENDA_DBLCLICK_PAIR_WINDOW_MS &&
    Math.abs(point.clientX - timed.clientX) <= AGENDA_DBLCLICK_PAIR_DISTANCE_PX &&
    Math.abs(point.clientY - timed.clientY) <= AGENDA_DBLCLICK_PAIR_DISTANCE_PX
  );
}

const ALL_DAY_RESIZER_CLASS =
  "inkade-fc-allday-resizer absolute inset-y-0 z-[2] flex w-2 cursor-ew-resize items-center justify-center after:h-3 after:w-[2px] after:rounded-full after:bg-foreground/45 after:opacity-0 after:transition-opacity hover:after:opacity-100";

function isAllDayResizableView(viewType: string): boolean {
  return viewType.startsWith("timeGrid") || viewType.startsWith("dayGrid");
}

export type {
  AgendaCalendarKernelProps,
  AgendaKernelDragState,
  AgendaKernelEventClick,
} from "./agenda-kernel-contract.ts";
import type {
  AgendaCalendarKernelProps,
  AgendaKernelDragState,
} from "./agenda-kernel-contract.ts";
import { SUPPORTED_LOCALES } from "@inkade/core";

export function AgendaCalendarKernel({
  events,
  viewType,
  initialDate,
  locale,
  readonly = false,
  slotDensity = "standard",
  workHoursStart,
  workHoursEnd,
  includeWeekends = false,
  secondaryTimezone = null,
  weekStartsOn = 1,
  height,
  fallbackHeight = AGENDA_KERNEL_DEFAULT_HEIGHT,
  className,
  unscheduleDropZoneRef,
  onDatesSet,
  onBlankClick,
  onSelectTimeRange,
  onEventClick,
  onOpenTaskSummary,
  onEventDrop,
  onEventResize,
  onEventReceive,
  onDragStateChange,
  onUnscheduleByDrop,
  onToggleComplete,
  onApiReady,
}: AgendaCalendarKernelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const calendarRef = useRef<CalendarRef | null>(null);
  const apiReadyRef = useRef(onApiReady);
  /** Task dropped on the backlog rail; its trailing `eventDrop` must be skipped. */
  const railDropTaskIdRef = useRef<TaskId | null>(null);
  /** Tracks the last single click on empty grid space to detect intentional double-click creation. */
  const lastBlankClickRef = useRef<AgendaBlankClickState | null>(null);
  const lastBlankClickInfoRef = useRef<{
    readonly time: number;
    readonly point: AgendaClientPoint;
    readonly info: DateClickInfo;
  } | null>(null);
  const pendingNativeDblClickRef = useRef<AgendaTimedClientPoint | null>(null);
  const lastConsumedCreateRef = useRef<AgendaTimedClientPoint | null>(null);

  const clearBlankClickState = (): void => {
    lastBlankClickRef.current = null;
    lastBlankClickInfoRef.current = null;
    pendingNativeDblClickRef.current = null;
    lastConsumedCreateRef.current = null;
  };

  const recordConsumedCreate = (point: AgendaClientPoint | null, now: number): void => {
    clearBlankClickState();
    if (point) {
      lastConsumedCreateRef.current = { time: now, clientX: point.clientX, clientY: point.clientY };
    }
  };
  const measuredHeight = useAgendaKernelHeight(containerRef, fallbackHeight);
  /**
   * Cold-load guard: reveal the grid only after two animation frames, once the engine has laid
   * out its axis, headers, and all-day tray. Painting earlier shifts the column by the axis width
   * and counts as a large cumulative layout shift on first load.
   */
  const [ready, setReady] = useState(false);
  const [dragState, setDragState] = useState<AgendaKernelDragState | null>(null);
  const density = resolveAgendaSlotDensity(slotDensity);
  const densitySpec = getAgendaSlotDensitySpec(density);

  const businessHours = useMemo(
    () => buildAgendaBusinessHours({ workHoursStart, workHoursEnd, includeWeekends }),
    [includeWeekends, workHoursEnd, workHoursStart],
  );
  const scrollTime = useMemo(
    () => computeAgendaScrollTime(workHoursStart ?? ""),
    [workHoursStart],
  );
  const secondaryTitle = useMemo(() => {
    if (!secondaryTimezone) return undefined;
    const offset = formatAgendaTimeZoneOffsetLabel(secondaryTimezone);
    return t("tasks.agendaSecondaryTimezoneTitle", { zone: offset ?? secondaryTimezone });
  }, [secondaryTimezone, t]);
  const calendarLocale = useMemo(
    () =>
      locale === SUPPORTED_LOCALES.byKey.ZhCn
        ? { ...zhCnLocale, timedText: t("tasks.agendaTimedSlot") }
        : { code: "en", timedText: t("tasks.agendaTimedSlot") },
    [locale, t],
  );

  useEffect(() => {
    apiReadyRef.current = onApiReady;
  }, [onApiReady]);

  useEffect(() => {
    const api = calendarRef.current?.getApi();
    if (api) apiReadyRef.current?.(api);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    ensureAgendaScrollersFocusable(container);
    let secondFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      ensureAgendaScrollersFocusable(container);
      secondFrame = window.requestAnimationFrame(() => {
        ensureAgendaScrollersFocusable(container);
        setReady(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
    };
  }, [events, measuredHeight, viewType]);

  const handleDatesSet = (info: DatesSetInfo): void => {
    clearBlankClickState();
    onDatesSet?.(info);
    ensureAgendaScrollersFocusable(containerRef.current);
  };

  const handleDateClick = (info: DateClickInfo): void => {
    if (readonly) {
      clearBlankClickState();
      onBlankClick?.();
      return;
    }
    const now = Date.now();
    const point = readFiniteClientPoint(info.jsEvent);
    const consumed = lastConsumedCreateRef.current;
    if (consumed) {
      if (point && isWithinDblClickPair(consumed, point, now)) {
        lastConsumedCreateRef.current = null;
        return;
      }
      if (now - consumed.time > AGENDA_DBLCLICK_PAIR_WINDOW_MS) {
        lastConsumedCreateRef.current = null;
      }
    }
    const pendingDbl = pendingNativeDblClickRef.current;
    const matchesPendingDbl =
      pendingDbl !== null && point !== null && isWithinDblClickPair(pendingDbl, point, now);
    const decision = resolveAgendaBlankClickAction({
      previous: lastBlankClickRef.current,
      key: `${info.allDay ? "allDay" : "timed"}:${info.dateStr}`,
      now,
      readonly: false,
    });
    if (decision.action === "create" || matchesPendingDbl) {
      recordConsumedCreate(point, now);
      info.jsEvent.preventDefault();
      info.jsEvent.stopPropagation();
      const containerRect = containerRef.current?.getBoundingClientRect() ?? null;
      onSelectTimeRange?.(resolveAgendaDateClickSelection(info, containerRect));
      return;
    }
    pendingNativeDblClickRef.current = null;
    lastBlankClickRef.current = decision.nextState;
    lastBlankClickInfoRef.current = point ? { time: now, point, info } : null;
    onBlankClick?.();
  };

  /**
   * FullCalendar v7's FeaturefulElementDragging can defer `dateClick` past the native `dblclick`
   * event and drop the second `pointerdown` during fast (<16ms) double-clicks, while slower
   * double-clicks (16ms < Δt <= 400ms) emit both `dblclick` and a trailing `dateClick`.
   * Pair `dblclick` and `dateClick` in either order and suppress the trailing counterpart after
   * creation so it neither dismisses the freshly opened popover nor re-arms the next click.
   */
  const handleContainerDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (readonly) {
      clearBlankClickState();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest(BLANK_DBLCLICK_IGNORE_SELECTOR)) {
      return;
    }
    const point = readFiniteClientPoint(event);
    if (!point) return;
    const now = Date.now();
    const consumed = lastConsumedCreateRef.current;
    if (consumed) {
      if (isWithinDblClickPair(consumed, point, now)) {
        lastConsumedCreateRef.current = null;
        return;
      }
      if (now - consumed.time > AGENDA_DBLCLICK_PAIR_WINDOW_MS) {
        lastConsumedCreateRef.current = null;
      }
    }
    const prev = lastBlankClickInfoRef.current;
    if (prev && isWithinDblClickPair({ time: prev.time, ...prev.point }, point, now)) {
      recordConsumedCreate(point, now);
      event.preventDefault();
      event.stopPropagation();
      const containerRect = containerRef.current?.getBoundingClientRect() ?? null;
      onSelectTimeRange?.(resolveAgendaDateClickSelection(prev.info, containerRect));
      return;
    }
    pendingNativeDblClickRef.current = { time: now, clientX: point.clientX, clientY: point.clientY };
  };

  const handleSelect = (info: DateSelectInfo): void => {
    clearBlankClickState();
    if (readonly) return;
    info.jsEvent?.preventDefault();
    info.jsEvent?.stopPropagation();
    const containerRect = containerRef.current?.getBoundingClientRect() ?? null;
    onSelectTimeRange?.(resolveAgendaSelection(info, containerRect));
  };

  const handleEventClick = (info: EventClickInfo): void => {
    clearBlankClickState();
    const extended = readAgendaExtendedProps(info.event);
    if (extended.kind === "external" && extended.instance) {
      onEventClick?.({
        kind: "external",
        instance: extended.instance,
        subscriptionName: extended.subscriptionName ?? "",
        anchorEl: info.el,
      });
      return;
    }
    if (extended.kind === "task_recurrence_preview" && extended.task) {
      onEventClick?.({
        kind: "recurrence_preview",
        task: extended.task,
        occurrenceDate: extended.occurrenceDate ?? "",
        anchorEl: info.el,
      });
      return;
    }
    if (extended.task) {
      onEventClick?.({ kind: "task", task: extended.task, anchorEl: info.el });
      return;
    }
    if (extended.kind === "task_summary" || extended.kind === "task") {
      const rawId = info.event.id;
      const fallbackId = rawId
        ? ((rawId.startsWith("task:") ? rawId.slice(5) : rawId) as TaskId)
        : undefined;
      const summaryTaskId = extended.projection?.taskId ?? extended.taskId ?? fallbackId;
      if (!summaryTaskId) return;
      onEventClick?.({
        kind: "task_summary",
        taskId: summaryTaskId,
        title: extended.projection?.title ?? info.event.title ?? "",
        anchorEl: info.el,
      });
      onOpenTaskSummary?.(summaryTaskId);
    }
  };

  const handleEventDragStart = (info: EventDragStartInfo): void => {
    clearBlankClickState();
    const task = readAgendaDraggedTask(info);
    if (!task) return;
    const next = { taskId: task.id, taskTitle: info.event.title };
    setDragState(next);
    onDragStateChange?.(next);
  };

  const handleEventDragStop = (info: EventDragStopInfo): void => {
    const task = readAgendaDraggedTask(info);
    setDragState(null);
    onDragStateChange?.(null);
    if (!task) return;
    const zone = unscheduleDropZoneRef?.current;
    const rect = zone ? zone.getBoundingClientRect() : null;
    if (!isClientPointInsideRect(info.jsEvent.clientX, info.jsEvent.clientY, rect)) return;
    railDropTaskIdRef.current = task.id;
    onUnscheduleByDrop?.(task);
  };

  const handleEventDrop = (info: EventDropInfo): void => {
    const extended = readAgendaExtendedProps(info.event);
    const droppedTaskId = railDropTaskIdRef.current;
    if (droppedTaskId !== null && extended.task?.id === droppedTaskId) {
      railDropTaskIdRef.current = null;
      info.revert();
      return;
    }
    onEventDrop?.(info);
  };

  const resolvedHeight = height ?? measuredHeight;

  return (
    <div
      className={cn(
        "inkade-fc-container relative min-w-0 overflow-hidden",
        ready ? "visible" : "invisible",
        className,
      )}
      data-agenda-density={density}
      data-agenda-kernel=""
      data-agenda-ready={ready ? "true" : "false"}
      onDoubleClick={handleContainerDoubleClick}
      ref={containerRef}
    >
      {dragState ? (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-[var(--z-raised)] flex justify-center">
          <span
            className="rounded-full border border-primary/40 bg-card/95 px-3 py-1 text-[11px] font-medium text-foreground shadow-sm"
            data-agenda-drag-hint=""
          >
            {t("tasks.agendaUnscheduleDropHint")}
          </span>
        </div>
      ) : null}
      <Calendar
        allDaySlot
        allDayText={t("tasks.agendaAllDayShort")}
        businessHours={businessHours}
        dateClick={handleDateClick}
        datesSet={handleDatesSet}
        dayHeaderContent={renderAgendaDayHeaderContent}
        dayMaxEvents={3}
        droppable={!readonly}
        editable={!readonly}
        eventMaxStack={3}
        eventAfterClass={(info) => {
          if (info.isMirror || !info.isEndResizable) return "";
          if (info.event.allDay && isAllDayResizableView(info.view.type)) {
            return `${ALL_DAY_RESIZER_CLASS} inkade-fc-allday-resizer-end right-0`;
          }
          return !info.event.allDay && info.view.type.startsWith("timeGrid")
            ? "inkade-fc-resizer inkade-fc-resizer-end"
            : "";
        }}
        eventBeforeClass={(info) => {
          if (info.isMirror || !info.isStartResizable) return "";
          if (info.event.allDay && isAllDayResizableView(info.view.type)) {
            return `${ALL_DAY_RESIZER_CLASS} inkade-fc-allday-resizer-start left-0`;
          }
          return !info.event.allDay && info.view.type.startsWith("timeGrid")
            ? "inkade-fc-resizer inkade-fc-resizer-start"
            : "";
        }}
        eventClick={handleEventClick}
        eventContent={(info) => renderAgendaEventCardContent(info, { readonly, onToggleComplete })}
        eventDragStart={handleEventDragStart}
        eventDragStop={handleEventDragStop}
        eventDrop={handleEventDrop}
        eventResizableFromStart={!readonly}
        events={events}
        firstDay={weekStartsOn}
        headerToolbar={false}
        height={resolvedHeight}
        highlightClass="inkade-fc-selection"
        initialDate={initialDate}
        initialView={viewType}
        locale={calendarLocale}
        moreLinkClass="inkade-fc-more-link"
        nonBusinessHoursClass="inkade-fc-non-business"
        nowIndicator
        nowIndicatorDotClass="inkade-fc-now-dot"
        nowIndicatorHeaderClass="inkade-fc-now-cell"
        nowIndicatorHeaderContent={renderAgendaNowIndicatorPill}
        nowIndicatorLineClass="inkade-fc-now-line"
        plugins={AGENDA_KERNEL_PLUGINS}
        ref={calendarRef}
        scrollTime={scrollTime}
        select={handleSelect}
        selectMinDistance={AGENDA_SELECT_MIN_DISTANCE_PX}
        selectMirror
        selectable={!readonly}
        slotDuration={densitySpec.slotDuration}
        slotHeaderClass="inkade-fc-slot-header"
        slotHeaderContent={(info: SlotHeaderInfo) =>
          renderAgendaSlotHeaderContent(info, {
            secondaryTimeZone: secondaryTimezone,
            ...(secondaryTitle ? { secondaryTitle } : {}),
          })
        }
        slotHeaderFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
        slotHeaderInterval="01:00:00"
        slotEventOverlap={false}
        slotLaneClass="inkade-fc-slot-lane"
        slotMaxTime={AGENDA_CONFIG.slotMaxTime}
        slotMinHeight={densitySpec.slotMinHeight}
        slotMinTime={AGENDA_CONFIG.slotMinTime}
        snapDuration={densitySpec.snapDuration}
        unselectAuto
        views={AGENDA_CALENDAR_VIEWS}
        {...(onEventReceive ? { eventReceive: onEventReceive } : {})}
        {...(onEventResize ? { eventResize: onEventResize } : {})}
      />
    </div>
  );
}
