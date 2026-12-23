import {
  SAVED_VIEW_BOARD_GROUPS,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskCreateContextDefaults,
  type TaskId,
  type TaskRecord,
  type UserId,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  BoardTrack,
  Button,
  DatePicker,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  INKADE_MEDIA_QUERIES,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { ListIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { shiftDailyDate } from "../shell/dates.ts";
import { bindPragmaticEdgeAutoScroll, type PragmaticDropEdge } from "../shared/pragmatic-dnd.ts";
import { TasksBoardColumn } from "./components/TasksBoardColumn.tsx";
import type { TaskSyncIssue } from "./hooks/useTaskSyncIssues.ts";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import {
  buildTasksBoardColumns,
  computeBoardDropPlan,
  resolveQuickAddColumnContextDefaults,
  type BoardColumnDef,
} from "./tasks-board-helpers.ts";
import type { ExtendedTasksBoardGroupMode } from "./types.ts";

export interface TasksBoardViewProps {
  readonly tasks: readonly TaskRecord[];
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<SpaceId, Space>;
  readonly projectById?: ReadonlyMap<ProjectId, ProjectRecord> | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly workflowStateById?: ReadonlyMap<WorkflowStateId, WorkflowStateRecord> | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly memberById?: ReadonlyMap<UserId, WorkspaceMember> | undefined;
  readonly bindingsByTaskId?: ReadonlyMap<TaskId, readonly AdeThreadBinding[]> | undefined;
  readonly subtasksByTaskId?: ReadonlyMap<TaskId, readonly TaskRecord[]> | undefined;
  readonly taskSyncIssues?: ReadonlyMap<TaskId, TaskSyncIssue> | undefined;
  readonly readonly?: boolean | undefined;
  readonly groupBy?: ExtendedTasksBoardGroupMode | undefined;
  readonly hideGroupControls?: boolean | undefined;
  readonly onGroupByChange?: ((next: ExtendedTasksBoardGroupMode) => void) | undefined;
  readonly onSwitchToList?: (() => void) | undefined;
  readonly activeTagFilter?: string | undefined;
  readonly selectedTaskId?: TaskId | null | undefined;
  readonly priorityPickerTaskId?: TaskId | null | undefined;
  readonly schedulePopoverTaskId?: TaskId | null | undefined;
  readonly rowRefs?: React.RefObject<Map<TaskId, HTMLDivElement>> | undefined;
  readonly trackRef?: React.RefObject<HTMLDivElement | null> | undefined;
  readonly schedulePendingTaskId?: TaskId | null | undefined;
  readonly onSelectTask?: ((taskId: TaskId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: TaskId, nextCompleted: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    task: TaskRecord,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onQuickAddToColumn?:
    | ((contextDefaults: Partial<TaskCreateContextDefaults>) => void)
    | undefined;
  readonly onDispatchAde?: ((task: TaskRecord) => void) | undefined;
  readonly onConvertToDoc?: ((task: TaskRecord) => void) | undefined;
  readonly onDeleteTask?: ((task: TaskRecord) => void) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

export interface BoardUpcomingDropOption {
  readonly key: "tomorrow" | "in_three_days" | "next_monday";
  readonly labelKey:
    | "tasks.whenTomorrow"
    | "entities.boardScheduleInThreeDays"
    | "entities.boardScheduleNextMonday";
  readonly targetDate: string;
}

/** Deduplicates upcoming drop targets by date so Sunday (tomorrow = Monday) and Friday (in 3 days = Monday) never repeat. */
export function buildBoardUpcomingDropOptions(todayDate: string): readonly BoardUpcomingDropOption[] {
  const day = new Date(`${todayDate}T12:00:00`).getDay();
  const daysUntilNextMonday = day === 0 ? 1 : 8 - day;
  const candidates: readonly BoardUpcomingDropOption[] = [
    { key: "tomorrow", labelKey: "tasks.whenTomorrow", targetDate: shiftDailyDate(todayDate, 1) },
    { key: "in_three_days", labelKey: "entities.boardScheduleInThreeDays", targetDate: shiftDailyDate(todayDate, 3) },
    { key: "next_monday", labelKey: "entities.boardScheduleNextMonday", targetDate: shiftDailyDate(todayDate, daysUntilNextMonday) },
  ];
  const seenDates = new Set<string>();
  return candidates.filter((option) => {
    if (seenDates.has(option.targetDate)) return false;
    seenDates.add(option.targetDate);
    return true;
  });
}

function TasksBoardGroupSwitcher({
  groupBy,
  onChange,
}: {
  readonly groupBy: ExtendedTasksBoardGroupMode;
  readonly onChange: (next: ExtendedTasksBoardGroupMode) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
      <span className="text-[11px] font-medium text-muted-foreground">{t("tasks.boardGroupLabel")}</span>
      <SegmentedControl size="sm">
        <SegmentedControlItem onClick={() => onChange(SAVED_VIEW_BOARD_GROUPS.byKey.Schedule)} pressed={groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Schedule}>{t("tasks.boardGroupSchedule")}</SegmentedControlItem>
        <SegmentedControlItem onClick={() => onChange(SAVED_VIEW_BOARD_GROUPS.byKey.Status)} pressed={groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Status}>{t("tasks.boardGroupStatus")}</SegmentedControlItem>
        <SegmentedControlItem onClick={() => onChange(SAVED_VIEW_BOARD_GROUPS.byKey.Priority)} pressed={groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Priority}>{t("tasks.boardGroupPriority")}</SegmentedControlItem>
        <SegmentedControlItem onClick={() => onChange(SAVED_VIEW_BOARD_GROUPS.byKey.Project)} pressed={groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Project}>{t("tasks.boardGroupProject")}</SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

export function TasksBoardView(props: TasksBoardViewProps): React.ReactElement {
  const {
    tasks, todayDate, spacesById, projectById, projects = [], workflowStateById, workflowStates = [],
    memberById, bindingsByTaskId, subtasksByTaskId, readonly = false, groupBy: groupByProp,
    hideGroupControls = false, onGroupByChange, onUpdateSchedule, onQuickAddToColumn,
  } = props;
  const { t } = useInkadeTranslation();
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.md);
  const internalTrackRef = useRef<HTMLDivElement>(null);
  const trackRef = props.trackRef ?? internalTrackRef;
  const [uncontrolledGroupBy, setUncontrolledGroupBy] = useState<ExtendedTasksBoardGroupMode>("schedule");
  const [pendingUpcomingDrop, setPendingUpcomingDrop] = useState<{
    readonly task: TaskRecord;
    readonly orderKey: string | null;
  } | null>(null);
  const groupBy = groupByProp ?? uncontrolledGroupBy;
  const setGroupBy = (next: ExtendedTasksBoardGroupMode): void => {
    if (groupByProp === undefined) setUncontrolledGroupBy(next);
    onGroupByChange?.(next);
  };

  const columns = useMemo<readonly BoardColumnDef[]>(
    () => buildTasksBoardColumns({ tasks, groupBy, todayDate, t, workflowStates, projects }),
    [groupBy, projects, t, tasks, todayDate, workflowStates],
  );

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    return bindPragmaticEdgeAutoScroll({
      element: el,
      axis: "x",
      canMonitor: ({ sourceData }) => sourceData["type"] === "inkade-tasks-board-card",
    });
  }, [trackRef]);

  const handleDropTask = (
    taskId: TaskId,
    column: BoardColumnDef,
    edge: PragmaticDropEdge,
    targetTaskId: TaskId | null,
  ): void => {
    if (readonly || !column.droppable || targetTaskId === taskId) return;
    const task = tasks.find((entry) => entry.id === taskId);
    if (!task) return;
    const { patch, orderKey } = computeBoardDropPlan({
      task,
      column,
      groupBy,
      todayDate,
      edge,
      targetTaskId,
    });
    if (groupBy === SAVED_VIEW_BOARD_GROUPS.byKey.Schedule && column.id === "schedule:upcoming" && patch?.scheduledDate !== undefined) {
      setPendingUpcomingDrop({ task, orderKey });
      return;
    }
    const combinedPatch: TaskSchedulePatch | null =
      patch || orderKey ? { ...(patch ?? {}), ...(orderKey ? { orderKey } : {}) } : null;
    if (combinedPatch) {
      void Promise.resolve(onUpdateSchedule(task, combinedPatch)).catch(() => {
        window.requestAnimationFrame(() => props.rowRefs?.current.get(task.id)?.focus());
      });
    }
  };

  const commitUpcomingDrop = (targetDate: string): void => {
    const pending = pendingUpcomingDrop;
    setPendingUpcomingDrop(null);
    if (!pending) return;
    const combinedPatch: TaskSchedulePatch = {
      scheduledDate: targetDate,
      ...(pending.orderKey ? { orderKey: pending.orderKey } : {}),
    };
    void Promise.resolve(onUpdateSchedule(pending.task, combinedPatch)).catch(() => {
      window.requestAnimationFrame(() => props.rowRefs?.current.get(pending.task.id)?.focus());
    });
  };

  const upcomingDropOptions = useMemo(() => buildBoardUpcomingDropOptions(todayDate), [todayDate]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden pb-3" data-testid="tasks-board-view">
      {!hideGroupControls || (!isMdUp && props.onSwitchToList) ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!hideGroupControls ? <TasksBoardGroupSwitcher groupBy={groupBy} onChange={setGroupBy} /> : <span />}
          {!isMdUp && props.onSwitchToList ? (
            <Button
              data-testid="tasks-board-switch-to-list"
              onClick={props.onSwitchToList}
              size="xs"
              type="button"
              variant="outline"
            >
              <ListIcon className="size-3.5" />
              <span>{t("entities.boardSwitchToList")}</span>
            </Button>
          ) : null}
        </div>
      ) : null}
      <BoardTrack trackRef={trackRef}>
        {columns.map((column) => (
          <TasksBoardColumn
            activeTagFilter={props.activeTagFilter} bindingsByTaskId={bindingsByTaskId} column={column} key={column.id}
            memberById={memberById} onClickTag={props.onClickTag} onConvertToDoc={props.onConvertToDoc}
            onDeleteTask={props.onDeleteTask} onDispatchAde={props.onDispatchAde} onDropTask={handleDropTask}
            onJumpToContext={props.onJumpToContext} onMarkBindingRead={props.onMarkBindingRead}
            onOpenBinding={props.onOpenBinding} onOpenDetail={props.onOpenDetail}
            onPriorityPickerOpenChange={props.onPriorityPickerOpenChange}
            onQuickAdd={
              onQuickAddToColumn
                ? (col) => onQuickAddToColumn(resolveQuickAddColumnContextDefaults(col))
                : undefined
            }
            onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange} onSelectTask={props.onSelectTask}
            onToggleComplete={props.onToggleComplete} onToggleSubtask={props.onToggleSubtask} onUpdateSchedule={onUpdateSchedule}
            priorityPickerTaskId={props.priorityPickerTaskId} projectById={projectById} readonly={readonly} rowRefs={props.rowRefs}
            schedulePendingTaskId={props.schedulePendingTaskId} schedulePopoverTaskId={props.schedulePopoverTaskId}
            selectedTaskId={props.selectedTaskId} spacesById={spacesById} subtasksByTaskId={subtasksByTaskId}
            taskSyncIssues={props.taskSyncIssues} todayDate={todayDate} workflowStateById={workflowStateById}
          />
        ))}
      </BoardTrack>
      <Dialog
        onOpenChange={(open) => {
          if (!open) setPendingUpcomingDrop(null);
        }}
        open={pendingUpcomingDrop !== null}
      >
        <DialogPopup className="max-w-xs">
          <DialogHeader>
            <DialogTitle>{t("entities.boardScheduleUpcomingPrompt")}</DialogTitle>
            <DialogDescription>{pendingUpcomingDrop?.task.title}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-1.5">
            {upcomingDropOptions.map((option) => (
              <Button
                data-testid={`board-upcoming-option-${option.key}`}
                key={option.key}
                onClick={() => commitUpcomingDrop(option.targetDate)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t(option.labelKey)} ({option.targetDate})
              </Button>
            ))}
            <div className="border-t border-border/60 pt-2">
              <DatePicker
                ariaLabel={t("tasks.whenCustomDate")}
                className="w-full"
                onChange={(nextDate) => {
                  if (nextDate) commitUpcomingDrop(nextDate);
                }}
                placeholder={t("tasks.whenCustomDate")}
                size="sm"
                testId="board-upcoming-custom-date"
                value=""
              />
            </div>
            <div className="flex justify-end pt-1">
              <Button
                onClick={() => setPendingUpcomingDrop(null)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("common.cancel")}
              </Button>
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
