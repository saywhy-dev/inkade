import { AGENDA_VIEW_MODES, type AgendaPreferences, type SupportedLocale } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  PaneHeader,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import {
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LayersIcon,
  PanelLeftIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatAgendaWeekRange, formatDailyHeading, shiftDailyDate } from "../../shell/dates.ts";
import {
  AGENDA_VIEW_LABEL_KEYS,
  isSingleDayAgendaView,
  type AgendaCalendarViewType,
} from "../agenda/agenda-view-config.ts";
import { AgendaCalendarLayers } from "../agenda/AgendaCalendarLayers.tsx";
import { AgendaViewOptionsPopover } from "../agenda/AgendaViewOptionsPopover.tsx";

const PRIMARY_AGENDA_VIEWS: readonly AgendaCalendarViewType[] = [
  AGENDA_VIEW_MODES.byKey.TimeGridDay,
  AGENDA_VIEW_MODES.byKey.TimeGridWeek,
  AGENDA_VIEW_MODES.byKey.DayGridMonth,
];

const SECONDARY_AGENDA_VIEWS: readonly AgendaCalendarViewType[] = [
  AGENDA_VIEW_MODES.byKey.TimeGridThreeDay,
  AGENDA_VIEW_MODES.byKey.TimeGridWorkWeek,
  AGENDA_VIEW_MODES.byKey.ListWeek,
];

export interface AgendaToolbarProps {
  readonly calendarView: AgendaCalendarViewType;
  readonly activeDate: string;
  readonly todayDate: string;
  readonly visibleRange: { readonly start: string; readonly end: string };
  readonly plannedCount: number;
  readonly totalPlannedMin: number;
  readonly externalCount: number;
  readonly sidebarCollapsed: boolean;
  readonly readonly?: boolean | undefined;
  readonly showCompletedOverride?: boolean | undefined;
  readonly statusFilterOverridesCompleted?: boolean | undefined;
  readonly agenda: AgendaPreferences;
  readonly onPatchAgenda: (patch: Partial<AgendaPreferences>) => void;
  readonly onToggleSidebar: () => void;
  readonly onSwitchView: (view: AgendaCalendarViewType) => void;
  readonly onPrev: () => void;
  readonly onToday: () => void;
  readonly onNext: () => void;
}

/** Month views name the month; single-day views name the day; everything else names its range. */
export function resolveAgendaToolbarTitle(options: {
  readonly calendarView: AgendaCalendarViewType;
  readonly activeDate: string;
  readonly visibleRange: { readonly start: string; readonly end: string };
  readonly locale: SupportedLocale;
}): string {
  const { calendarView, activeDate, visibleRange, locale } = options;
  if (calendarView === AGENDA_VIEW_MODES.byKey.DayGridMonth) {
    const [year, month] = activeDate.split("-").map((part) => Number.parseInt(part, 10));
    const anchor = new Date(year ?? 2026, (month ?? 1) - 1, 1, 12, 0, 0, 0);
    return new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(anchor);
  }
  if (isSingleDayAgendaView(calendarView)) return formatDailyHeading(activeDate, locale);
  const start = visibleRange.start.slice(0, 10);
  const end = visibleRange.end.slice(0, 10);
  if (!start || !end) return formatDailyHeading(activeDate, locale);
  // `visibleRange` is an inclusive [start, end] calendar window, whereas `formatAgendaWeekRange`
  // delegates to `formatDailyWeekRange` which expects an exclusive end date.
  return formatAgendaWeekRange(start, shiftDailyDate(end, 1), locale);
}

/**
 * Agenda subheader: exactly 40px, single row, never wrapping. The left group owns identity and
 * the plan summary; the right group is a fixed-size cluster (six views, options, range paging)
 * that stays inside 1280px because every label is short and the title truncates.
 */
export function AgendaCalendarToolbar({
  calendarView,
  activeDate,
  todayDate,
  visibleRange,
  plannedCount,
  totalPlannedMin,
  externalCount,
  sidebarCollapsed,
  readonly = false,
  showCompletedOverride,
  statusFilterOverridesCompleted = false,
  agenda,
  onPatchAgenda,
  onToggleSidebar,
  onSwitchView,
  onPrev,
  onToday,
  onNext,
}: AgendaToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const title = resolveAgendaToolbarTitle({ calendarView, activeDate, visibleRange, locale });

  const activeSecondaryView = SECONDARY_AGENDA_VIEWS.includes(calendarView)
    ? calendarView
    : null;

  return (
    <PaneHeader
      actions={
        <>
          <SegmentedControl size="sm">
            {PRIMARY_AGENDA_VIEWS.map((view) => (
              <SegmentedControlItem
                data-agenda-view-option={view}
                key={view}
                onClick={() => onSwitchView(view)}
                pressed={calendarView === view}
              >
                {t(AGENDA_VIEW_LABEL_KEYS[view])}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  aria-label={t("entities.agendaMoreViews")}
                  data-testid="agenda-more-views-trigger"
                  size="xs"
                  type="button"
                  variant={activeSecondaryView ? "secondary" : "ghost"}
                >
                  <span className="max-w-20 truncate">
                    {activeSecondaryView
                      ? t(AGENDA_VIEW_LABEL_KEYS[activeSecondaryView])
                      : t("entities.agendaMoreViews")}
                  </span>
                  <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
                </Button>
              }
            />
            <MenuPopup align="end">
              {SECONDARY_AGENDA_VIEWS.map((view) => (
                <MenuItem
                  data-agenda-view-option={view}
                  key={view}
                  onClick={() => onSwitchView(view)}
                >
                  <span className="min-w-0 flex-1 truncate">{t(AGENDA_VIEW_LABEL_KEYS[view])}</span>
                  {calendarView === view ? <CheckIcon className="size-3.5 shrink-0 text-primary" /> : null}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  aria-label={t("tasks.agendaLayersTitle")}
                  data-testid="agenda-layers-trigger"
                  size="icon-xs"
                  title={t("tasks.agendaLayersTitle")}
                  type="button"
                  variant="ghost"
                />
              }
            >
              <LayersIcon className="size-3.5 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverPopup
              align="end"
              className="max-h-[75vh] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto p-1"
            >
              <AgendaCalendarLayers
                colorMode={agenda.colorMode}
                onColorModeChange={(mode) => onPatchAgenda({ colorMode: mode })}
                readonly={readonly}
              />
            </PopoverPopup>
          </Popover>
          <AgendaViewOptionsPopover
            agenda={agenda}
            onPatch={onPatchAgenda}
            showCompletedOverride={showCompletedOverride}
            statusFilterOverridesCompleted={statusFilterOverridesCompleted}
          />
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              aria-label={t("tasks.agendaPrevRange")}
              onClick={onPrev}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              onClick={onToday}
              size="xs"
              type="button"
              variant={activeDate === todayDate ? "secondary" : "ghost"}
            >
              {t("tasks.agendaToday")}
            </Button>
            <Button
              aria-label={t("tasks.agendaNextRange")}
              onClick={onNext}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </>
      }
      aria-label={t("tasks.agendaToolbarAria")}
      data-testid="agenda-toolbar"
      seamGroup="tasks-agenda"
    >
      {sidebarCollapsed ? (
        <Button
          aria-label={t("tasks.agendaSidebarExpand")}
          onClick={onToggleSidebar}
          size="icon-xs"
          title={t("tasks.agendaSidebarExpand")}
          type="button"
          variant="ghost"
        >
          <PanelLeftIcon className="size-3.5 text-muted-foreground" />
        </Button>
      ) : null}
      <CalendarIcon className="size-4 shrink-0 text-muted-foreground" />
      <h3 className="max-w-52 truncate text-sm font-semibold text-foreground" title={title}>
        {title}
      </h3>
      <Badge className="hidden tabular-nums sm:inline-flex" size="sm" variant="secondary">
        {t("tasks.agendaPlannedSummary", { count: plannedCount, minutes: totalPlannedMin })}
      </Badge>
      {externalCount > 0 ? (
        <Badge className="hidden tabular-nums xl:inline-flex" size="sm" variant="outline">
          {t("tasks.agendaExternalCount", { count: externalCount })}
        </Badge>
      ) : null}
    </PaneHeader>
  );
}
