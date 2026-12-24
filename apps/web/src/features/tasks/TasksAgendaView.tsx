import {
  WEEK_START_DAYS,
  type AgendaColorMode,
  type AgendaPreferences,
  type TaskCreateContextDefaults,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { cn, INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import {
  AgendaCalendarKernel,
  type AgendaKernelEventClick,
} from "./agenda/AgendaCalendarKernel.tsx";
import { AgendaCreatePopover } from "./agenda/AgendaCreatePopover.tsx";
import {
  AgendaEventPopover,
  type AgendaEventPopoverTarget,
} from "./agenda/AgendaEventPopover.tsx";
import { AgendaPlanningSidebar } from "./agenda/AgendaPlanningSidebar.tsx";
import { selectAgendaBacklogTasks } from "./agenda/agenda-planning-derivations.ts";
import { resolveAgendaCalendarHeight } from "./agenda/agenda-responsive.ts";
import {
  isAgendaSchedulePatchEqual,
  resolveAgendaUnschedulePatch,
  taskScheduleSnapshot,
} from "./agenda/agenda-schedule-patch.ts";
import { resolveAgendaSlotDensity, type AgendaCalendarViewType } from "./agenda/agenda-view-config.ts";
import { useAgendaNavigation } from "./agenda/useAgendaNavigation.ts";
import { useAgendaTaskCompletion } from "./agenda/useAgendaTaskCompletion.ts";
import { createAgendaUndoNotifier, useAgendaUndo } from "./agenda/useAgendaUndo.ts";
import { AgendaCalendarToolbar } from "./components/AgendaToolbar.tsx";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import { useAgendaDragDrop } from "./useAgendaDragDrop.ts";
import { useAgendaEventProjection } from "./useAgendaEventProjection.ts";

export interface TasksAgendaQuickAddDraft {
  readonly rawText: string;
  readonly dismissedTokenIds: readonly string[];
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly scheduledEndDate?: string | null | undefined;
}

export interface TasksAgendaViewProps {
  readonly tasks: readonly TaskRecord[];
  readonly todayDate: string;
  readonly agendaDate?: string | undefined;
  readonly visibleTaskIds?: ReadonlySet<TaskId> | undefined;
  readonly showCompletedOverride?: boolean | undefined;
  readonly statusFilterOverridesCompleted?: boolean | undefined;
  readonly readonly?: boolean | undefined;
  readonly schedulePendingTaskId?: TaskId | null | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onUpdateSchedule: (
    task: TaskRecord,
    patch: TaskSchedulePatch,
    options?: { readonly suppressToast?: boolean },
  ) => void | Promise<void>;
  /** Title / non-schedule edits from the anchored quick-edit popover. */
  readonly onUpdateTask?:
    | ((task: TaskRecord, patch: UpdateTaskInput) => void | Promise<void>)
    | undefined;
  readonly onQuickAddToSlot?: ((draft: TasksAgendaQuickAddDraft) => void) | undefined;
  readonly onDuplicateTask?: ((task: TaskRecord) => void) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onSelectTaskId?: ((taskId: TaskId) => void) | undefined;
  readonly onAgendaDateChange?: ((nextDate: string | undefined) => void) | undefined;
}

/**
 * Full Agenda assembly: 6-view kernel + planning sidebar + anchored quick-edit / create popovers +
 * keyboard navigation + a 20-step undo ledger. Every schedule mutation (drag, resize, rail drop,
 * popover edit) records one undo entry and surfaces the Toast Undo / `Cmd/Ctrl+Z` contract.
 */
export function TasksAgendaView({
  tasks,
  todayDate,
  agendaDate,
  visibleTaskIds,
  showCompletedOverride,
  statusFilterOverridesCompleted = false,
  readonly = false,
  schedulePendingTaskId = null,
  onToggleComplete,
  onUpdateSchedule,
  onUpdateTask,
  onQuickAddToSlot,
  onDuplicateTask,
  onJumpToContext,
  onOpenDetail,
  onSelectTaskId,
  onAgendaDateChange,
}: TasksAgendaViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const { preferences, updatePreferences } = useUserPreferences();
  const agenda = preferences.agenda;
  const weekStartsOn =
    preferences.layout.weekStartDay === WEEK_START_DAYS.byKey.Sunday ? 0 : 1;
  const calendarView: AgendaCalendarViewType = agenda.defaultView;
  const calendarHeight = resolveAgendaCalendarHeight(isLgUp, isMdUp);
  const colorMode: AgendaColorMode = agenda.colorMode;

  const [popoverTarget, setPopoverTarget] = useState<AgendaEventPopoverTarget | null>(null);
  const completion = useAgendaTaskCompletion(tasks, onToggleComplete);

  const notifyUndo = useMemo(() => createAgendaUndoNotifier(inkadeNotifier), []);

  const undo = useAgendaUndo({
    onRestore: async (taskId, patch) => {
      const task = completion.findLatestTask(taskId);
      if (!task) return;
      await onUpdateSchedule(task, patch, { suppressToast: true });
    },
    notify: notifyUndo,
  });

  const applySchedule = useCallback(
    async (task: TaskRecord, patch: TaskSchedulePatch): Promise<void> => {
      const previous = taskScheduleSnapshot(task);
      const changed = !isAgendaSchedulePatchEqual(previous, patch);
      await onUpdateSchedule(task, patch, { suppressToast: true });
      // Record after the write lands: the Toast Undo must replay onto the *new* record version,
      // otherwise the local-first baseVersion guard rejects the restore.
      if (!changed) return;
      undo.recordScheduleChange({
        taskId: task.id,
        taskTitle: task.title,
        previousPatch: previous,
        nextPatch: patch,
      });
    },
    [onUpdateSchedule, undo],
  );

  const patchAgenda = useCallback(
    (patch: Partial<AgendaPreferences>): void => {
      updatePreferences({ agenda: patch });
    },
    [updatePreferences],
  );

  const handleSwitchView = useCallback(
    (nextView: AgendaCalendarViewType): void => {
      patchAgenda({ defaultView: nextView });
    },
    [patchAgenda],
  );

  const navigation = useAgendaNavigation({
    todayDate,
    initialDate: agendaDate,
    readonly,
    onSwitchView: handleSwitchView,
    onActiveDateChange: onAgendaDateChange,
    onUndo: () => {
      void undo.undoLast();
    },
    onBeforeCreate: () => setPopoverTarget(null),
  });

  const projection = useAgendaEventProjection({
    tasks: completion.tasks,
    activeDate: navigation.activeDate,
    calendarView,
    visibleRange: navigation.visibleRange,
    readonly,
    colorMode,
    showCompleted: showCompletedOverride ?? agenda.showCompleted,
    visibleTaskIds,
    workHoursStart: agenda.workHoursStart,
    workHoursEnd: agenda.workHoursEnd,
  });

  const backlogTasks = useMemo(
    () => selectAgendaBacklogTasks(completion.tasks, todayDate),
    [completion.tasks, todayDate],
  );

  // `initialView` only applies at mount, so later preference changes flow through the API.
  useEffect(() => {
    navigation.apiRef.current?.changeView(calendarView);
  }, [calendarView, navigation.apiRef]);

  const dnd = useAgendaDragDrop({
    anytimeRef: navigation.anytimeRef,
    readonly,
    tasksById: projection.tasksById,
    colorMode,
    onApplySchedule: ({ task, patch }) => applySchedule(task, patch),
    dragSourceKey: agenda.sidebarCollapsed ? "collapsed" : "expanded",
    notifySchedulePastDeadline: false,
  });

  const handleEventClick = (click: AgendaKernelEventClick): void => {
    navigation.setSelection(null);
    if (click.kind === "task_summary") {
      const live =
        projection.tasksById.get(click.taskId) ?? completion.findLatestTask(click.taskId);
      if (live) {
        setPopoverTarget({ kind: "task", task: live, anchorEl: click.anchorEl });
        return;
      }
      setPopoverTarget(null);
      onSelectTaskId?.(click.taskId);
      return;
    }
    setPopoverTarget(click);
  };

  const handleUnschedule = (task: TaskRecord): void => {
    void applySchedule(task, resolveAgendaUnschedulePatch()).catch(() => undefined);
  };

  const handleUpdateTitle = (task: TaskRecord, title: string): void | Promise<void> => {
    return onUpdateTask?.(task, { title });
  };

  // Keep the open quick-edit popover bound to the live record (completion, duration, title).
  const resolvedPopoverTarget = useMemo((): AgendaEventPopoverTarget | null => {
    if (!popoverTarget || popoverTarget.kind === "external") return popoverTarget;
    const live =
      projection.tasksById.get(popoverTarget.task.id) ??
      completion.findLatestTask(popoverTarget.task.id);
    return live ? { ...popoverTarget, task: live } : popoverTarget;
  }, [completion, popoverTarget, projection.tasksById]);

  return (
    <div
      className="flex min-w-0 flex-col gap-0 lg:min-h-0 lg:flex-1 lg:flex-row lg:items-stretch"
      data-testid="tasks-agenda-view"
    >
      <AgendaPlanningSidebar
        activeDate={navigation.activeDate}
        backlogTasks={backlogTasks}
        busyDates={projection.busyDates}
        collapsed={agenda.sidebarCollapsed}
        dragActive={navigation.dragState !== null}
        locale={locale}
        onOpenDetail={onOpenDetail}
        onQuickAdd={(draft) => onQuickAddToSlot?.(draft)}
        onSelectDate={navigation.goToDate}
        onToggleCollapsed={() => patchAgenda({ sidebarCollapsed: !agenda.sidebarCollapsed })}
        onToggleComplete={completion.toggleComplete}
        onUpdateSchedule={(task, patch) => applySchedule(task, patch)}
        plannedMin={projection.capacity.plannedMin}
        readonly={readonly}
        rangeEnd={navigation.visibleRange.end}
        rangeStart={navigation.visibleRange.start}
        schedulePendingTaskId={schedulePendingTaskId}
        todayDate={todayDate}
        unscheduleDropZoneRef={navigation.anytimeRef}
        weekStartsOn={weekStartsOn}
        workHoursEnd={agenda.workHoursEnd}
        workHoursStart={agenda.workHoursStart}
      />
      <div className="order-1 flex min-w-0 flex-1 flex-col overflow-hidden bg-background lg:order-2 lg:min-h-0">
        <AgendaCalendarToolbar
          activeDate={navigation.activeDate}
          agenda={agenda}
          calendarView={calendarView}
          externalCount={projection.externalEvents.length}
          onNext={() => navigation.handleStep(1)}
          onPatchAgenda={patchAgenda}
          onPrev={() => navigation.handleStep(-1)}
          onSwitchView={handleSwitchView}
          onToday={navigation.handleToday}
          onToggleSidebar={() => patchAgenda({ sidebarCollapsed: !agenda.sidebarCollapsed })}
          plannedCount={projection.rangeSummary.plannedCount}
          readonly={readonly}
          sidebarCollapsed={agenda.sidebarCollapsed}
          showCompletedOverride={showCompletedOverride}
          statusFilterOverridesCompleted={statusFilterOverridesCompleted}
          todayDate={todayDate}
          totalPlannedMin={projection.rangeSummary.totalPlannedMin}
          visibleRange={navigation.visibleRange}
        />
        {projection.overviewLoading ? (
          <div
            aria-busy="true"
            aria-label={t("common.loading")}
            className="h-0.5 w-full shrink-0 overflow-hidden bg-muted/40"
            data-testid="agenda-overview-loading"
            role="progressbar"
          >
            <div className="h-full w-full animate-pulse bg-primary/70" />
          </div>
        ) : null}
        {!isMdUp ? (
          <p className="border-b border-border/60 bg-muted/20 px-3.5 py-1.5 text-[11px] text-muted-foreground">
            {t("tasks.agendaTapHint")}
          </p>
        ) : null}
        <div
          className={cn("relative flex min-h-0 flex-1 flex-col", calendarHeight !== null && "shrink-0")}
          ref={navigation.gridWrapRef}
          style={calendarHeight !== null ? { height: calendarHeight } : undefined}
        >
          <AgendaCalendarKernel
            {...(calendarHeight !== null ? { height: calendarHeight } : {})}
            className="min-h-0 flex-1"
            events={projection.calendarEvents}
            includeWeekends={agenda.showWeekends}
            initialDate={navigation.activeDate}
            locale={locale}
            onApiReady={(api) => {
              navigation.apiRef.current = api;
            }}
            onBlankClick={() => {
              navigation.apiRef.current?.unselect();
              setPopoverTarget(null);
              navigation.setSelection(null);
            }}
            onDatesSet={navigation.handleDatesSet}
            onDragStateChange={navigation.setDragState}
            onEventClick={handleEventClick}
            onEventDrop={dnd.handleEventDrop}
            onEventReceive={dnd.handleEventReceive}
            onEventResize={dnd.handleEventResize}
            onSelectTimeRange={(next) => {
              if (readonly) return;
              // Clear the grid selection: the composer owns that range now, and a lingering
              // highlight would swallow the next click on a task block.
              navigation.apiRef.current?.unselect();
              setPopoverTarget(null);
              navigation.setSelection(next);
            }}
            onToggleComplete={readonly ? undefined : completion.toggleComplete}
            onUnscheduleByDrop={handleUnschedule}
            readonly={readonly}
            secondaryTimezone={agenda.secondaryTimezone}
            slotDensity={resolveAgendaSlotDensity(agenda.slotDensity)}
            unscheduleDropZoneRef={navigation.anytimeRef}
            viewType={calendarView}
            weekStartsOn={weekStartsOn}
            workHoursEnd={agenda.workHoursEnd}
            workHoursStart={agenda.workHoursStart}
          />
        </div>
      </div>
      <AgendaEventPopover
        onClose={() => setPopoverTarget(null)}
        onDuplicate={(task) => {
          setPopoverTarget(null);
          onDuplicateTask?.(task);
        }}
        onJumpToDate={navigation.goToDate}
        onOpenDetail={(task) => {
          setPopoverTarget(null);
          onOpenDetail?.(task);
        }}
        onOpenSourceTask={(task) => {
          setPopoverTarget(null);
          if (onJumpToContext) onJumpToContext(task);
          else onOpenDetail?.(task);
        }}
        onToggleComplete={completion.toggleComplete}
        onUnschedule={(task) => {
          setPopoverTarget(null);
          handleUnschedule(task);
        }}
        onUpdateSchedule={(task, patch) => applySchedule(task, patch)}
        onUpdateTitle={handleUpdateTitle}
        readonly={readonly}
        target={resolvedPopoverTarget}
      />
      <AgendaCreatePopover
        locale={locale}
        onClose={() => navigation.setSelection(null)}
        onSubmit={async (payload) => {
          await Promise.resolve(onQuickAddToSlot?.(payload));
        }}
        selection={navigation.selection}
        todayDate={todayDate}
      />
    </div>
  );
}
