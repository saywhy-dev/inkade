import {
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
import { BoardTrack, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { bindPragmaticEdgeAutoScroll, type PragmaticDropEdge } from "../shared/pragmatic-dnd.ts";
import { TasksBoardColumn } from "./components/TasksBoardColumn.tsx";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import type { BoardQuickAddDraft } from "../shared/BoardQuickAddFooter.tsx";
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
  readonly readonly?: boolean | undefined;
  readonly groupBy?: ExtendedTasksBoardGroupMode | undefined;
  readonly hideGroupControls?: boolean | undefined;
  readonly onGroupByChange?: ((next: ExtendedTasksBoardGroupMode) => void) | undefined;
  readonly activeTagFilter?: string | undefined;
  readonly selectedTaskId?: TaskId | null | undefined;
  readonly priorityPickerTaskId?: TaskId | null | undefined;
  readonly schedulePopoverTaskId?: TaskId | null | undefined;
  readonly rowRefs?: React.RefObject<Map<TaskId, HTMLDivElement>> | undefined;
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
    | ((options: {
        readonly rawText: string;
        readonly dismissedTokenIds: readonly string[];
        readonly contextDefaults: Partial<TaskCreateContextDefaults>;
      }) => void)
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
        <SegmentedControlItem onClick={() => onChange("schedule")} pressed={groupBy === "schedule"}>{t("tasks.boardGroupSchedule")}</SegmentedControlItem>
        <SegmentedControlItem onClick={() => onChange("status")} pressed={groupBy === "status"}>{t("tasks.boardGroupStatus")}</SegmentedControlItem>
        <SegmentedControlItem onClick={() => onChange("priority")} pressed={groupBy === "priority"}>{t("tasks.boardGroupPriority")}</SegmentedControlItem>
        <SegmentedControlItem onClick={() => onChange("project")} pressed={groupBy === "project"}>{t("tasks.boardGroupProject")}</SegmentedControlItem>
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
  const trackRef = useRef<HTMLDivElement>(null);
  const [uncontrolledGroupBy, setUncontrolledGroupBy] = useState<ExtendedTasksBoardGroupMode>("schedule");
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
  }, []);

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
    const combinedPatch: TaskSchedulePatch | null =
      patch || orderKey ? { ...(patch ?? {}), ...(orderKey ? { orderKey } : {}) } : null;
    if (combinedPatch) {
      void onUpdateSchedule(task, combinedPatch);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden pb-3" data-testid="tasks-board-view">
      {!hideGroupControls && <TasksBoardGroupSwitcher groupBy={groupBy} onChange={setGroupBy} />}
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
                ? (col, draft: BoardQuickAddDraft) =>
                    onQuickAddToColumn({
                      rawText: draft.rawText,
                      dismissedTokenIds: draft.dismissedTokenIds,
                      contextDefaults: resolveQuickAddColumnContextDefaults(col),
                    })
                : undefined
            }
            onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange} onSelectTask={props.onSelectTask}
            onToggleComplete={props.onToggleComplete} onToggleSubtask={props.onToggleSubtask} onUpdateSchedule={onUpdateSchedule}
            priorityPickerTaskId={props.priorityPickerTaskId} projectById={projectById} readonly={readonly} rowRefs={props.rowRefs}
            schedulePendingTaskId={props.schedulePendingTaskId} schedulePopoverTaskId={props.schedulePopoverTaskId}
            selectedTaskId={props.selectedTaskId} spacesById={spacesById} subtasksByTaskId={subtasksByTaskId}
            todayDate={todayDate} workflowStateById={workflowStateById}
          />
        ))}
      </BoardTrack>
    </div>
  );
}
