import {
  Calendar,
  type CalendarRef,
  type DatesSetInfo,
  type EventClickInfo,
  type EventDisplayInfo,
} from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import zhCnLocale from "@fullcalendar/react/locales/zh-cn";
import classicTheme from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import {
  formatLocalIsoDate,
  formatScheduledStartMin,
  type Space,
  type TaskScheduleSlot,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  INKADE_MEDIA_QUERIES,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { AltArrowLeftIcon } from "@solar-icons/react/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { LockIcon } from "@solar-icons/react/linear/lock";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { formatAgendaWeekRange, formatDailyHeading, shiftDailyDate } from "../shell/dates.ts";
import { AgendaAnytimeRail } from "./AgendaAnytimeRail.tsx";
import { CalendarSubscriptionsPopover } from "./CalendarSubscriptionsPopover.tsx";
import type { TaskSchedulePatch } from "./TaskSchedulePopover.tsx";
import { useAgendaDragDrop } from "./useAgendaDragDrop.ts";
import {
  type AgendaCalendarViewType,
  type AgendaEventExt,
  useAgendaEventProjection,
} from "./useAgendaEventProjection.ts";

function renderAgendaEventContent(info: EventDisplayInfo): React.ReactElement {
  const ext = info.event.extendedProps as Partial<AgendaEventExt>;
  if (ext.kind === "external") {
    return (
      <div className="flex min-w-0 items-center gap-1 px-1 py-0.5 text-[11px]">
        <LockIcon className="size-2.5 shrink-0 opacity-70" />
        <span className="min-w-0 flex-1 truncate font-medium">{info.event.title}</span>
      </div>
    );
  }
  const item = "item" in ext ? ext.item : undefined;
  const isCompleted = item?.node.checked === true;
  const isWeekView = info.view.type === "timeGridWeek";
  return (
    <div className={cn("flex min-w-0 gap-1 px-1 py-0.5 text-[11px]", isWeekView ? "flex-col items-start justify-start" : "items-center justify-between")}>
      <span className={cn("min-w-0 truncate font-medium", isWeekView ? "w-full" : "flex-1", isCompleted && "line-through opacity-65")}>{info.event.title}</span>
      {info.timeText && (
        <span className={cn("font-mono text-[10px] opacity-75", isWeekView ? "w-full truncate" : "hidden shrink-0 sm:inline")}>{info.timeText}</span>
      )}
    </div>
  );
}

interface SelectedExternalEvent {
  readonly title: string;
  readonly calendarName: string;
  readonly location: string | null;
  readonly timeText: string;
}

function SelectedExternalEventBanner({
  selectedExternal,
  onClose,
}: {
  readonly selectedExternal: SelectedExternalEvent | null;
  readonly onClose: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!selectedExternal) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3.5 py-2 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <LockIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate font-semibold text-foreground">{selectedExternal.title}</span>
        <Badge size="sm" variant="secondary">
          {t("tasks.agendaExternalEventMeta", { calendar: selectedExternal.calendarName || t("tasks.agendaCalendarsButton") })}
        </Badge>
        <span className="font-mono text-[11px] text-muted-foreground">{selectedExternal.timeText}</span>
        {selectedExternal.location && <span className="truncate text-muted-foreground">· {selectedExternal.location}</span>}
      </div>
      <Button aria-label={t("common.close")} onClick={onClose} size="icon-xs" variant="ghost">
        <CloseIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function AgendaCalendarToolbar({
  calendarView,
  activeDate,
  todayDate,
  visibleRange,
  plannedCount,
  totalPlannedMin,
  externalCount,
  readonly,
  onSwitchView,
  onPrev,
  onToday,
  onNext,
}: {
  readonly calendarView: AgendaCalendarViewType;
  readonly activeDate: string;
  readonly todayDate: string;
  readonly visibleRange: { readonly start: string; readonly end: string };
  readonly plannedCount: number;
  readonly totalPlannedMin: number;
  readonly externalCount: number;
  readonly readonly: boolean;
  readonly onSwitchView: (nextView: AgendaCalendarViewType) => void;
  readonly onPrev: () => void;
  readonly onToday: () => void;
  readonly onNext: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();

  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <CalendarIcon className="size-4 shrink-0 text-muted-foreground" />
        <h3 className="truncate text-sm font-semibold text-foreground">
          {calendarView === "timeGridWeek" ? formatAgendaWeekRange(visibleRange.start, visibleRange.end, locale) : formatDailyHeading(activeDate, locale)}
        </h3>
        <Badge className="hidden font-mono tabular-nums sm:inline-flex" size="sm" variant="secondary">
          {t("tasks.agendaPlannedSummary", { count: plannedCount, minutes: totalPlannedMin })}
        </Badge>
        {externalCount > 0 && (
          <Badge className="hidden font-mono tabular-nums md:inline-flex" size="sm" variant="outline">
            {t("tasks.agendaExternalCount", { count: externalCount })}
          </Badge>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => onSwitchView("timeGridDay")} pressed={calendarView === "timeGridDay"}>{t("tasks.agendaDayView")}</SegmentedControlItem>
          <SegmentedControlItem onClick={() => onSwitchView("timeGridWeek")} pressed={calendarView === "timeGridWeek"}>{t("tasks.agendaWeekView")}</SegmentedControlItem>
        </SegmentedControl>
        <CalendarSubscriptionsPopover readonly={readonly} />
        <div className="flex items-center gap-0.5">
          <Button aria-label={t("tasks.agendaPrevDay")} onClick={onPrev} size="icon-xs" variant="ghost"><AltArrowLeftIcon /></Button>
          <Button onClick={onToday} size="xs" variant={activeDate === todayDate ? "secondary" : "ghost"}>{t("tasks.agendaToday")}</Button>
          <Button aria-label={t("tasks.agendaNextDay")} onClick={onNext} size="icon-xs" variant="ghost"><AltArrowRightIcon /></Button>
        </div>
      </div>
    </header>
  );
}

export interface TasksAgendaViewProps {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<Space["id"], Space>;
  readonly readonly?: boolean | undefined;
  readonly schedulePendingNodeId?: WorkspaceTaskItem["node"]["id"] | null | undefined;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onUpdateSchedule: (item: WorkspaceTaskItem, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onQuickAddToSlot?: ((options: { readonly rawText: string; readonly scheduledDate?: string | null; readonly scheduledSlot?: TaskScheduleSlot | null; readonly scheduledStartMin?: number | null }) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
}

export function TasksAgendaView({
  tasks,
  todayDate,
  readonly = false,
  schedulePendingNodeId = null,
  onToggleComplete,
  onUpdateSchedule,
  onQuickAddToSlot,
  onOpenDetail,
}: TasksAgendaViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const calendarRef = useRef<CalendarRef | null>(null);
  const calendarContainerRef = useRef<HTMLDivElement | null>(null);
  const anytimeRef = useRef<HTMLDivElement | null>(null);
  const [activeDate, setActiveDate] = useState(todayDate);
  const [calendarView, setCalendarView] = useState<AgendaCalendarViewType>("timeGridDay");
  const [visibleRange, setVisibleRange] = useState<{ readonly start: string; readonly end: string }>(() => ({
    start: `${shiftDailyDate(todayDate, -1)}T00:00:00Z`,
    end: `${shiftDailyDate(todayDate, 7)}T23:59:59Z`,
  }));
  const [selectedExternal, setSelectedExternal] = useState<SelectedExternalEvent | null>(null);

  const projection = useAgendaEventProjection({ tasks, activeDate, calendarView, visibleRange, readonly });
  const dnd = useAgendaDragDrop({ anytimeRef, readonly, tasksByTargetId: projection.tasksByTargetId, onUpdateSchedule });

  const handleDatesSet = (info: DatesSetInfo): void => {
    const nextCurrentDate = formatLocalIsoDate(info.view.currentStart);
    setActiveDate((prev) => (prev === nextCurrentDate ? prev : nextCurrentDate));
    setVisibleRange((prev) => (prev.start === info.startStr && prev.end === info.endStr ? prev : { start: info.startStr, end: info.endStr }));
  };

  const handleEventClick = (info: EventClickInfo): void => {
    const ext = info.event.extendedProps as Partial<AgendaEventExt>;
    if (ext.kind === "task" && ext.item) return void onOpenDetail?.(ext.item);
    if (ext.kind === "external" && ext.instance) {
      setSelectedExternal({
        title: ext.instance.title,
        calendarName: ext.subscriptionName ?? "",
        location: ext.instance.location ?? null,
        timeText: info.event.start ? formatScheduledStartMin(info.event.start.getHours() * 60 + info.event.start.getMinutes()) : t("tasks.agendaUnscheduledForDay"),
      });
    }
  };

  useEffect(() => {
    const container = calendarContainerRef.current;
    if (!container) return;
    const ensureFocusableScrollers = () => {
      for (const el of container.querySelectorAll<HTMLElement>("div")) {
        const style = window.getComputedStyle(el);
        const scrollable =
          ((style.overflowY === "auto" || style.overflowY === "scroll") &&
            el.scrollHeight > el.clientHeight) ||
          ((style.overflowX === "auto" || style.overflowX === "scroll") &&
            el.scrollWidth > el.clientWidth);
        if (scrollable && el.tabIndex < 0) {
          const existingFocusable = el.querySelector<HTMLElement>(
            'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          );
          if (!existingFocusable) {
            const cell = el.querySelector<HTMLElement>('[role="cell"], [role="gridcell"], td, th');
            if (cell) {
              cell.tabIndex = 0;
            } else if (!el.closest('[role="grid"], [role="rowgroup"], [role="table"]')) {
              el.tabIndex = 0;
            }
          }
        }
      }
    };
    const rafId = window.requestAnimationFrame(ensureFocusableScrollers);
    return () => window.cancelAnimationFrame(rafId);
  }, [calendarView, isLgUp, isMdUp, activeDate]);

  return (
    <div
      className="flex min-w-0 flex-col gap-3 lg:min-h-0 lg:flex-1 lg:flex-row lg:items-stretch"
      data-testid="tasks-agenda-view"
    >
      <AgendaAnytimeRail
        anytimeRef={anytimeRef}
        anytimeTasks={projection.anytimeTasks}
        isMdUp={isMdUp}
        onOpenDetail={onOpenDetail}
        onQuickAdd={onQuickAddToSlot ? (rawText) => onQuickAddToSlot({ rawText, scheduledDate: null, scheduledSlot: null }) : undefined}
        onToggleComplete={onToggleComplete}
        onUpdateSchedule={onUpdateSchedule}
        readonly={readonly}
        schedulePendingNodeId={schedulePendingNodeId}
        todayDate={todayDate}
      />
      <div className="order-1 flex min-w-0 flex-1 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-border bg-card lg:order-2 lg:min-h-0">
        <AgendaCalendarToolbar
          activeDate={activeDate}
          calendarView={calendarView}
          externalCount={projection.externalEvents.length}
          onNext={() => calendarRef.current?.getApi().next() ?? setActiveDate((d) => shiftDailyDate(d, 1))}
          onPrev={() => calendarRef.current?.getApi().prev() ?? setActiveDate((d) => shiftDailyDate(d, -1))}
          onSwitchView={(nextView) => { setCalendarView(nextView); calendarRef.current?.getApi().changeView(nextView); }}
          onToday={() => calendarRef.current?.getApi().today() ?? setActiveDate(todayDate)}
          plannedCount={projection.activeDayTasks.filter((item) => item.node.checked === false).length}
          readonly={readonly}
          todayDate={todayDate}
          totalPlannedMin={projection.totalPlannedMin}
          visibleRange={visibleRange}
        />
        {!isMdUp && <p className="border-b border-border/60 bg-muted/20 px-3.5 py-1.5 text-[11px] text-muted-foreground">{t("tasks.agendaTapHint")}</p>}
        <SelectedExternalEventBanner onClose={() => setSelectedExternal(null)} selectedExternal={selectedExternal} />
        <div
          className="inkade-fc-container min-w-0 p-2 sm:p-3 lg:min-h-0 lg:flex-1"
          ref={calendarContainerRef}
        >
          <Calendar
            allDaySlot
            allDayText={t("tasks.agendaAllDayShort")}
            datesSet={handleDatesSet}
            dayHeaderContent={(info) => {
              const datePart = info.monthText && info.dayNumberText ? `${info.monthText}${info.dayNumberText}` : info.dayNumberText;
              return info.weekdayText ? (
                <span className="inline-flex items-center gap-1.5 font-medium tabular-nums"><span>{info.weekdayText}</span>{datePart ? <span className="text-muted-foreground">{datePart}</span> : null}</span>
              ) : <span>{info.text}</span>;
            }}
            droppable={!readonly}
            editable={!readonly}
            eventClick={handleEventClick}
            eventContent={renderAgendaEventContent}
            eventDrop={dnd.handleEventDrop}
            eventReceive={dnd.handleEventReceive}
            eventResize={dnd.handleEventResize}
            events={projection.calendarEvents}
            headerToolbar={false}
            height={isLgUp ? "100%" : isMdUp ? 620 : "auto"}
            initialDate={todayDate}
            initialView={calendarView}
            locale={locale === "zh-CN" ? { ...zhCnLocale, timedText: t("tasks.agendaTimedSlot") } : { code: "en", timedText: t("tasks.agendaTimedSlot") }}
            nowIndicator
            plugins={[timeGridPlugin, dayGridPlugin, interactionPlugin, classicTheme]}
            ref={calendarRef}
            scrollTime="08:00:00"
            slotDuration="00:15:00"
            slotHeaderFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
            slotMaxTime="22:30:00"
            slotMinTime="06:00:00"
            snapDuration="00:15:00"
          />
        </div>
      </div>
    </div>
  );
}
