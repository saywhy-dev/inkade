import type { EventDisplayInfo } from "@fullcalendar/react";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { AltArrowLeftIcon } from "@solar-icons/react/linear/alt-arrow-left";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { LockIcon } from "@solar-icons/react/linear/lock";
import type React from "react";
import { formatAgendaWeekRange, formatDailyHeading } from "../../shell/dates.ts";
import { CalendarSubscriptionsPopover } from "../CalendarSubscriptionsPopover.tsx";
import type { AgendaCalendarViewType, AgendaEventExt } from "../agenda-projection-helpers.ts";

export interface SelectedExternalEvent {
  readonly title: string;
  readonly calendarName: string;
  readonly location: string | null;
  readonly timeText: string;
}

export function renderAgendaEventContent(info: EventDisplayInfo): React.ReactElement {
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

export function SelectedExternalEventBanner({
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

export function AgendaCalendarToolbar({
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
