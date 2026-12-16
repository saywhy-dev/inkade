import type {
  AgendaColorMode,
  TaskId,
  TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, PaneHeader } from "@inkade/ui";
import { ChevronDownIcon, InboxIcon, PanelLeftIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import { AgendaBacklogSection } from "./AgendaBacklogSection.tsx";
import { AgendaCalendarLayers } from "./AgendaCalendarLayers.tsx";
import { AgendaMiniMonth } from "./AgendaMiniMonth.tsx";

export interface AgendaPlanningSidebarProps {
  readonly collapsed: boolean;
  readonly todayDate: string;
  readonly activeDate: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly busyDates: ReadonlySet<string>;
  readonly backlogTasks: readonly TaskRecord[];
  readonly readonly: boolean;
  readonly plannedMin: number;
  readonly workHoursStart: string;
  readonly workHoursEnd: string;
  readonly colorMode: AgendaColorMode;
  readonly locale: "zh-CN" | "en-US";
  readonly weekStartsOn: 0 | 1;
  /** Backlog container; FullCalendar's `Draggable` mounts here and drops back to unschedule. */
  readonly unscheduleDropZoneRef: React.RefObject<HTMLElement | null>;
  readonly dragActive: boolean;
  readonly schedulePendingTaskId?: TaskId | null | undefined;
  readonly onToggleCollapsed: () => void;
  readonly onSelectDate: (date: string) => void;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onQuickAdd?:
    | ((draft: {
        readonly rawText: string;
        readonly dismissedTokenIds: readonly string[];
        readonly contextDefaults?: { readonly scheduledDate: null; readonly scheduledSlot: null };
      }) => void)
    | undefined;
  readonly onColorModeChange: (mode: AgendaColorMode) => void;
}

const COLLAPSED_RAIL_STYLE = { paddingLeft: 2, paddingRight: 2 } as const;

/** Keeps the Mini Month on the viewed month while still allowing free month browsing. */
function useAgendaMonthAnchor(activeDate: string): [string, (next: string) => void] {
  const [monthAnchor, setMonthAnchor] = useState(activeDate);
  useEffect(() => {
    setMonthAnchor((previous) =>
      previous.slice(0, 7) === activeDate.slice(0, 7) ? previous : activeDate,
    );
  }, [activeDate]);
  return [monthAnchor, setMonthAnchor];
}

/**
 * Enterprise planning sidebar: Mini Month, filterable unscheduled+overdue pool with the daily
 * capacity meter, and Calendar Layers. The pane header is the shared 40px `PaneHeader`, so its
 * bottom seam is pixel-identical to the Agenda toolbar.
 */
export function AgendaPlanningSidebar({
  collapsed,
  todayDate,
  activeDate,
  rangeStart,
  rangeEnd,
  busyDates,
  backlogTasks,
  readonly,
  plannedMin,
  workHoursStart,
  workHoursEnd,
  colorMode,
  locale,
  weekStartsOn,
  unscheduleDropZoneRef,
  dragActive,
  schedulePendingTaskId,
  onToggleCollapsed,
  onSelectDate,
  onToggleComplete,
  onUpdateSchedule,
  onOpenDetail,
  onQuickAdd,
  onColorModeChange,
}: AgendaPlanningSidebarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [monthAnchor, setMonthAnchor] = useAgendaMonthAnchor(activeDate);
  const [layersOpen, setLayersOpen] = useState(false);

  if (collapsed) {
    return (
      <aside
        className="flex w-12 shrink-0 flex-col overflow-hidden border-r border-[var(--inkade-divider)] bg-muted/15"
        data-agenda-sidebar-state="collapsed"
        data-testid="agenda-anytime-rail"
      >
        <PaneHeader
          aria-label={t("tasks.agendaAnytimeRail")}
          actions={
            <Button
              aria-label={t("tasks.agendaSidebarExpand")}
              onClick={onToggleCollapsed}
              size="icon-xs"
              title={t("tasks.agendaSidebarExpand")}
              type="button"
              variant="ghost"
            >
              <PanelLeftIcon />
            </Button>
          }
          data-agenda-sidebar-state="collapsed"
          seamGroup="tasks-agenda"
          style={COLLAPSED_RAIL_STYLE}
        />
        <div className="flex flex-1 flex-col items-center gap-2 pt-2">
          <Badge className="px-1 text-[11px] tabular-nums" size="sm" variant="secondary">
            {backlogTasks.length}
          </Badge>
          <InboxIcon className="size-3.5 text-muted-foreground" />
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={cn(
        "flex min-h-0 shrink-0 flex-col overflow-hidden border-t border-[var(--inkade-divider)] bg-muted/15 transition-shadow duration-[var(--duration-micro)] lg:w-72 lg:border-t-0 lg:border-r",
        dragActive && "shadow-[inset_0_0_0_2px_var(--primary)]",
      )}
      data-agenda-sidebar-state="expanded"
      data-unschedule-active={dragActive ? "true" : "false"}
      data-testid="agenda-anytime-rail"
      ref={(node) => {
        unscheduleDropZoneRef.current = node;
      }}
    >
      <PaneHeader
        actions={
          <>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {backlogTasks.length}
            </span>
            <Button
              aria-label={t("tasks.agendaSidebarCollapse")}
              onClick={onToggleCollapsed}
              size="icon-xs"
              title={t("tasks.agendaSidebarCollapse")}
              type="button"
              variant="ghost"
            >
              <PanelLeftIcon />
            </Button>
          </>
        }
        aria-label={t("tasks.agendaAnytimeRail")}
        seamGroup="tasks-agenda"
      >
        <InboxIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 className="truncate text-xs font-semibold tracking-tight text-foreground">
          {t("tasks.agendaAnytimeRail")}
        </h3>
      </PaneHeader>
      {dragActive ? (
        <p
          className="shrink-0 border-b border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary"
          data-agenda-unschedule-hint=""
        >
          {t("tasks.agendaUnscheduleDropHint")}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <AgendaMiniMonth
          activeDate={activeDate}
          busyDates={busyDates}
          locale={locale}
          monthAnchor={monthAnchor}
          onMonthChange={setMonthAnchor}
          onSelectDate={onSelectDate}
          rangeEnd={rangeEnd}
          rangeStart={rangeStart}
          todayDate={todayDate}
          weekStartsOn={weekStartsOn}
        />
        <div
          className="flex min-h-0 flex-1 flex-col border-t border-[var(--inkade-divider)]"
          data-testid="agenda-backlog-section-host"
        >
          <AgendaBacklogSection
            onOpenDetail={onOpenDetail}
            onQuickAdd={onQuickAdd}
            onToggleComplete={onToggleComplete}
            onUpdateSchedule={onUpdateSchedule}
            plannedMin={plannedMin}
            readonly={readonly}
            schedulePendingTaskId={schedulePendingTaskId}
            tasks={backlogTasks}
            todayDate={todayDate}
            workHoursEnd={workHoursEnd}
            workHoursStart={workHoursStart}
          />
        </div>
        <div className="shrink-0 border-t border-[var(--inkade-divider)]">
          <Button
            aria-expanded={layersOpen}
            className="flex h-7 w-full items-center justify-between rounded-none px-2 text-[11px] font-medium text-muted-foreground"
            onClick={() => setLayersOpen((previous) => !previous)}
            size="xs"
            type="button"
            variant="ghost"
          >
            <span>{t("tasks.agendaLayersTitle")}</span>
            <ChevronDownIcon className={cn("size-3 transition-transform", layersOpen && "rotate-180")} />
          </Button>
          {layersOpen ? (
            <div className="max-h-72 overflow-y-auto border-t border-[var(--inkade-divider)]">
              <AgendaCalendarLayers
                colorMode={colorMode}
                onColorModeChange={onColorModeChange}
                readonly={readonly}
              />
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
}
