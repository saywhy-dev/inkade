import {
  Calendar,
  type CalendarRef,
  type DatesSetInfo,
  type EventClickInfo,
} from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import zhCnLocale from "@fullcalendar/react/locales/zh-cn";
import classicTheme from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import {
  formatLocalIsoDate,
  formatScheduledStartMin,
  isTaskCompleted,
  type Space,
  type TaskId,
  type TaskRecord,
  type TaskScheduleSlot,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { cn, INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { AGENDA_CONFIG } from "../shared/task-presenters.ts";
import { shiftDailyDate } from "../shell/dates.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import { AgendaAnytimeRail } from "./AgendaAnytimeRail.tsx";
import type { AgendaCalendarViewType, AgendaEventExt } from "./agenda-projection-helpers.ts";
import {
  AgendaCalendarToolbar,
  renderAgendaEventContent,
  SelectedExternalEventBanner,
  type SelectedExternalEvent,
} from "./components/AgendaToolbar.tsx";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { useAgendaDragDrop } from "./useAgendaDragDrop.ts";
import { useAgendaEventProjection } from "./useAgendaEventProjection.ts";

export interface TasksAgendaViewProps {
  readonly tasks: readonly TaskRecord[];
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<Space["id"], Space>;
  readonly readonly?: boolean | undefined;
  readonly schedulePendingTaskId?: TaskId | null | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onQuickAddToSlot?:
    | ((options: {
        readonly rawText: string;
        readonly scheduledDate?: string | null;
        readonly scheduledSlot?: TaskScheduleSlot | null;
        readonly scheduledStartMin?: number | null;
      }) => void)
    | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
}

const AGENDA_PLUGINS = [timeGridPlugin, dayGridPlugin, interactionPlugin, classicTheme];

function ensureAgendaScrollersFocusable(container: HTMLDivElement | null): void {
  if (!container || !container.isConnected) return;
  for (const el of container.querySelectorAll<HTMLElement>("div")) {
    const style = window.getComputedStyle(el);
    const scrollable =
      ((style.overflowY === "auto" || style.overflowY === "scroll") && el.scrollHeight > el.clientHeight) ||
      ((style.overflowX === "auto" || style.overflowX === "scroll") && el.scrollWidth > el.clientWidth);
    if (scrollable && el.tabIndex < 0 && !el.querySelector('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')) {
      const cell = el.querySelector<HTMLElement>('[role="cell"], [role="gridcell"], td, th');
      if (cell) cell.tabIndex = 0;
      else el.tabIndex = 0;
    }
  }
}

function renderAgendaDayHeader(info: {
  readonly monthText?: string;
  readonly dayNumberText?: string;
  readonly weekdayText?: string;
  readonly text: string;
}): React.ReactElement {
  const datePart = info.monthText && info.dayNumberText ? `${info.monthText}${info.dayNumberText}` : info.dayNumberText;
  if (!info.weekdayText) return <span>{info.text}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">
      <span>{info.weekdayText}</span>
      {datePart ? <span className="text-muted-foreground">{datePart}</span> : null}
    </span>
  );
}

const AGENDA_FALLBACK_DESKTOP_HEIGHT = 620;
const AGENDA_MOBILE_HEIGHT = 540;
const AGENDA_MIN_DESKTOP_HEIGHT = 420;

function measureCalendarInnerHeight(container: HTMLElement): number | null {
  const cs = window.getComputedStyle(container);
  const padY =
    (Number.parseFloat(cs.paddingTop) || 0) +
    (Number.parseFloat(cs.paddingBottom) || 0);
  const inner = Math.floor(container.clientHeight - padY);
  return inner > 0 ? Math.max(AGENDA_MIN_DESKTOP_HEIGHT, inner) : null;
}

export function useAgendaCalendarHeight(
  calendarContainerRef: React.RefObject<HTMLDivElement | null>,
  isLgUp: boolean,
  isMdUp: boolean,
): number | null {
  const [measuredDesktopHeight, setMeasuredDesktopHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!isLgUp) {
      setMeasuredDesktopHeight(null);
      return;
    }
    const container = calendarContainerRef.current;
    if (!container) return;
    const syncHeight = (): void => {
      const next = measureCalendarInnerHeight(container) ?? AGENDA_FALLBACK_DESKTOP_HEIGHT;
      setMeasuredDesktopHeight((prev) => (prev === next ? prev : next));
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncHeight());
    observer.observe(container);
    return () => observer.disconnect();
  }, [calendarContainerRef, isLgUp]);

  if (isLgUp) return measuredDesktopHeight;
  return isMdUp ? AGENDA_FALLBACK_DESKTOP_HEIGHT : AGENDA_MOBILE_HEIGHT;
}

function useAgendaCalendarReady(
  calendarContainerRef: React.RefObject<HTMLDivElement | null>,
  calendarHeight: number | null,
  calendarView: AgendaCalendarViewType,
  isLgUp: boolean,
  isMdUp: boolean,
  activeDate: string,
): boolean {
  const [calendarReady, setCalendarReady] = useState(false);

  useEffect(() => {
    if (calendarHeight === null) return;
    const container = calendarContainerRef.current;
    if (!container) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      ensureAgendaScrollersFocusable(container);
      raf2 = window.requestAnimationFrame(() => {
        ensureAgendaScrollersFocusable(container);
        setCalendarReady(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [calendarContainerRef, calendarView, isLgUp, isMdUp, activeDate, calendarHeight]);

  return calendarReady;
}

function AgendaCalendarBody({
  calendarHeight,
  calendarReady,
  calendarContainerRef,
  calendarRef,
  todayDate,
  calendarView,
  locale,
  weekStartsOn,
  readonly,
  events,
  dnd,
  onDatesSet,
  onEventClick,
}: {
  readonly calendarHeight: number | null;
  readonly calendarReady: boolean;
  readonly calendarContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly calendarRef: React.RefObject<CalendarRef | null>;
  readonly todayDate: string;
  readonly calendarView: AgendaCalendarViewType;
  readonly locale: "zh-CN" | "en-US";
  readonly weekStartsOn: 0 | 1;
  readonly readonly: boolean;
  readonly events: ReturnType<typeof useAgendaEventProjection>["calendarEvents"];
  readonly dnd: ReturnType<typeof useAgendaDragDrop>;
  readonly onDatesSet: (info: DatesSetInfo) => void;
  readonly onEventClick: (info: EventClickInfo) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={cn(
        "inkade-fc-container h-[556px] min-w-0 overflow-hidden p-2 sm:h-[564px] sm:p-3 md:h-[644px] lg:h-auto lg:min-h-0 lg:flex-1",
        calendarReady ? "visible" : "invisible",
        "[&_[data-time$=':30:00']]:border-t-[color-mix(in_srgb,var(--border)_42%,transparent)]",
        "[&_[data-time$=':15:00']]:border-t-[color-mix(in_srgb,var(--border)_18%,transparent)]",
        "[&_[data-time$=':45:00']]:border-t-[color-mix(in_srgb,var(--border)_18%,transparent)]",
      )}
      ref={calendarContainerRef}
    >
      {calendarHeight !== null ? (
        <Calendar
          allDaySlot allDayText={t("tasks.agendaAllDayShort")} datesSet={onDatesSet} dayHeaderContent={renderAgendaDayHeader}
          droppable={!readonly} editable={!readonly} eventClick={onEventClick} eventContent={renderAgendaEventContent}
          eventDrop={dnd.handleEventDrop} eventReceive={dnd.handleEventReceive} eventResize={dnd.handleEventResize}
          events={events} firstDay={weekStartsOn} headerToolbar={false} height={calendarHeight} initialDate={todayDate}
          initialView={calendarView} locale={locale === "zh-CN" ? { ...zhCnLocale, timedText: t("tasks.agendaTimedSlot") } : { code: "en", timedText: t("tasks.agendaTimedSlot") }}
          nowIndicator plugins={AGENDA_PLUGINS} ref={calendarRef} scrollTime={AGENDA_CONFIG.scrollTime}
          slotDuration={AGENDA_CONFIG.slotDuration} slotHeaderFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
          slotHeaderInterval="01:00:00" slotMaxTime={AGENDA_CONFIG.slotMaxTime} slotMinHeight={22}
          slotMinTime={AGENDA_CONFIG.slotMinTime} snapDuration={AGENDA_CONFIG.snapDuration}
        />
      ) : null}
    </div>
  );
}

export function TasksAgendaView({
  tasks, todayDate, readonly = false, schedulePendingTaskId = null,
  onToggleComplete, onUpdateSchedule, onQuickAddToSlot, onOpenDetail,
}: TasksAgendaViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const calendarRef = useRef<CalendarRef | null>(null);
  const calendarContainerRef = useRef<HTMLDivElement | null>(null);
  const datesSetRafRef = useRef<number | null>(null);
  const anytimeRef = useRef<HTMLDivElement | null>(null);
  const [activeDate, setActiveDate] = useState(todayDate);
  const [calendarView, setCalendarView] = useState<AgendaCalendarViewType>("timeGridDay");
  const [visibleRange, setVisibleRange] = useState<{ readonly start: string; readonly end: string }>(() => ({
    start: `${shiftDailyDate(todayDate, -1)}T00:00:00Z`,
    end: `${shiftDailyDate(todayDate, 7)}T23:59:59Z`,
  }));
  const [selectedExternal, setSelectedExternal] = useState<SelectedExternalEvent | null>(null);
  const weekStartsOn = useUserPreferences().preferences.layout.weekStartDay === "sunday" ? 0 : 1;

  const projection = useAgendaEventProjection({ tasks, activeDate, calendarView, visibleRange, readonly });
  const dnd = useAgendaDragDrop({ anytimeRef, readonly, tasksById: projection.tasksById, onUpdateSchedule });
  const calendarHeight = useAgendaCalendarHeight(calendarContainerRef, isLgUp, isMdUp);
  const calendarReady = useAgendaCalendarReady(calendarContainerRef, calendarHeight, calendarView, isLgUp, isMdUp, activeDate);

  useEffect(() => () => {
    if (datesSetRafRef.current !== null) {
      window.cancelAnimationFrame(datesSetRafRef.current);
      datesSetRafRef.current = null;
    }
  }, []);

  const handleDatesSet = (info: DatesSetInfo): void => {
    const nextCurrentDate = formatLocalIsoDate(info.view.currentStart);
    setActiveDate((prev) => (prev === nextCurrentDate ? prev : nextCurrentDate));
    setVisibleRange((prev) => (prev.start === info.startStr && prev.end === info.endStr ? prev : { start: info.startStr, end: info.endStr }));
    if (datesSetRafRef.current !== null) {
      window.cancelAnimationFrame(datesSetRafRef.current);
    }
    datesSetRafRef.current = window.requestAnimationFrame(() => {
      datesSetRafRef.current = null;
      ensureAgendaScrollersFocusable(calendarContainerRef.current);
    });
  };
  const handleEventClick = (info: EventClickInfo): void => {
    const ext = info.event.extendedProps as Partial<AgendaEventExt>;
    if (ext.kind === "task" && ext.task) return void onOpenDetail?.(ext.task);
    if (ext.kind === "external" && ext.instance) {
      setSelectedExternal({
        title: ext.instance.title, calendarName: ext.subscriptionName ?? "", location: ext.instance.location ?? null,
        timeText: info.event.start ? formatScheduledStartMin(info.event.start.getHours() * 60 + info.event.start.getMinutes()) : t("tasks.agendaUnscheduledForDay"),
      });
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3 lg:min-h-0 lg:flex-1 lg:flex-row lg:items-stretch" data-testid="tasks-agenda-view">
      <AgendaAnytimeRail anytimeRef={anytimeRef} anytimeTasks={projection.anytimeTasks} isMdUp={isMdUp} onOpenDetail={onOpenDetail} onQuickAdd={onQuickAddToSlot ? (rawText) => onQuickAddToSlot({ rawText, scheduledDate: null, scheduledSlot: null }) : undefined} onToggleComplete={onToggleComplete} onUpdateSchedule={onUpdateSchedule} readonly={readonly} schedulePendingTaskId={schedulePendingTaskId} todayDate={todayDate} />
      <div className="order-1 flex min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-border bg-card lg:order-2 lg:min-h-0">
        <AgendaCalendarToolbar activeDate={activeDate} calendarView={calendarView} externalCount={projection.externalEvents.length} onNext={() => calendarRef.current?.getApi().next() ?? setActiveDate((d) => shiftDailyDate(d, 1))} onPrev={() => calendarRef.current?.getApi().prev() ?? setActiveDate((d) => shiftDailyDate(d, -1))} onSwitchView={(nextView) => { setCalendarView(nextView); calendarRef.current?.getApi().changeView(nextView); }} onToday={() => calendarRef.current?.getApi().today() ?? setActiveDate(todayDate)} plannedCount={projection.activeDayTasks.filter((task) => !isTaskCompleted(task)).length} readonly={readonly} todayDate={todayDate} totalPlannedMin={projection.totalPlannedMin} visibleRange={visibleRange} />
        {!isMdUp && <p className="border-b border-border/60 bg-muted/20 px-3.5 py-1.5 text-[11px] text-muted-foreground">{t("tasks.agendaTapHint")}</p>}
        <SelectedExternalEventBanner onClose={() => setSelectedExternal(null)} selectedExternal={selectedExternal} />
        <AgendaCalendarBody calendarContainerRef={calendarContainerRef} calendarHeight={calendarHeight} calendarReady={calendarReady} calendarRef={calendarRef} calendarView={calendarView} dnd={dnd} events={projection.calendarEvents} locale={locale} onDatesSet={handleDatesSet} onEventClick={handleEventClick} readonly={readonly} todayDate={todayDate} weekStartsOn={weekStartsOn} />
      </div>
    </div>
  );
}
