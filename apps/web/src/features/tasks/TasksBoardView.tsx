import {
  classifyTaskBucket,
  type AdeThreadBinding,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  type TaskPriority,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { BoardTrack, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import { TasksBoardColumn } from "./components/TasksBoardColumn.tsx";
import type { TaskSchedulePatch } from "./schedule-presets.ts";
import {
  buildTasksBoardColumns,
  resolveQuickAddColumnOptions,
  type BoardColumnDef,
} from "./tasks-board-helpers.ts";
import type { TasksBoardGroupMode } from "./types.ts";

export interface TasksBoardViewProps {
  readonly tasks: readonly WorkspaceTaskItem[];
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<SpaceId, Space>;
  readonly readonly?: boolean | undefined;
  readonly groupBy?: TasksBoardGroupMode | undefined;
  readonly hideGroupControls?: boolean | undefined;
  readonly onGroupByChange?: ((next: TasksBoardGroupMode) => void) | undefined;
  readonly activeTagFilter?: string | undefined;
  readonly selectedNodeId?: OutlineNodeId | null | undefined;
  readonly priorityPickerNodeId?: OutlineNodeId | null | undefined;
  readonly schedulePopoverNodeId?: OutlineNodeId | null | undefined;
  readonly rowRefs?: React.RefObject<Map<OutlineNodeId, HTMLDivElement>> | undefined;
  readonly schedulePendingNodeId?: OutlineNodeId | null | undefined;
  readonly onSelectTask?: ((nodeId: OutlineNodeId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((nodeId: OutlineNodeId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((nodeId: OutlineNodeId, open: boolean) => void) | undefined;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (
    item: WorkspaceTaskItem,
    patch: TaskSchedulePatch,
  ) => void | Promise<void>;
  readonly onQuickAddToColumn?:
    | ((options: {
        readonly rawText: string;
        readonly scheduledDate?: string | null | undefined;
        readonly priority?: TaskPriority | undefined;
      }) => void)
    | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onConvertToDoc?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onDeleteTask?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function computeBoardDropSchedulePatch(
  item: WorkspaceTaskItem,
  column: BoardColumnDef,
  groupBy: TasksBoardGroupMode,
  todayDate: string,
): TaskSchedulePatch | null {
  if (groupBy === "priority" && column.targetPriority) {
    if ((item.node.priority ?? "none") === column.targetPriority) return null;
    return { priority: column.targetPriority };
  }
  if (groupBy === "schedule" && column.targetScheduledDate !== undefined) {
    const currentBucket = classifyTaskBucket(
      {
        checked: item.node.checked,
        scheduledDate: item.node.scheduledDate ?? null,
        dueDate: item.node.dueDate ?? null,
      },
      todayDate,
    );
    if (currentBucket === column.id.replace("schedule:", "")) return null;
    return column.targetScheduledDate === null
      ? { scheduledDate: null, scheduledSlot: null }
      : { scheduledDate: column.targetScheduledDate };
  }
  return null;
}

export function TasksBoardView({
  tasks,
  todayDate,
  spacesById,
  readonly = false,
  groupBy: groupByProp,
  hideGroupControls = false,
  onGroupByChange,
  activeTagFilter,
  selectedNodeId,
  priorityPickerNodeId,
  schedulePopoverNodeId,
  rowRefs,
  schedulePendingNodeId,
  onSelectTask,
  onPriorityPickerOpenChange,
  onSchedulePopoverOpenChange,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onQuickAddToColumn,
  onDispatchAde,
  onConvertToDoc,
  onDeleteTask,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: TasksBoardViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [uncontrolledGroupBy, setUncontrolledGroupBy] = useState<TasksBoardGroupMode>("schedule");
  const groupBy = groupByProp ?? uncontrolledGroupBy;
  const setGroupBy = (next: TasksBoardGroupMode): void => {
    if (groupByProp === undefined) setUncontrolledGroupBy(next);
    onGroupByChange?.(next);
  };

  const columns = useMemo<readonly BoardColumnDef[]>(
    () => buildTasksBoardColumns({ tasks, groupBy, todayDate, t }),
    [groupBy, t, tasks, todayDate],
  );

  const handleDropTask = (nodeId: OutlineNodeId, column: BoardColumnDef): void => {
    if (readonly || !column.droppable) return;
    const item = tasks.find((entry) => entry.node.id === nodeId);
    if (!item) return;
    const patch = computeBoardDropSchedulePatch(item, column, groupBy, todayDate);
    if (patch) void onUpdateSchedule(item, patch);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden pb-3" data-testid="tasks-board-view">
      {!hideGroupControls && (
        <div className="flex shrink-0 flex-wrap items-center justify-start gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {t("tasks.boardGroupLabel")}
          </span>
          <SegmentedControl size="sm">
            <SegmentedControlItem onClick={() => setGroupBy("schedule")} pressed={groupBy === "schedule"}>
              {t("tasks.boardGroupSchedule")}
            </SegmentedControlItem>
            <SegmentedControlItem onClick={() => setGroupBy("priority")} pressed={groupBy === "priority"}>
              {t("tasks.boardGroupPriority")}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      )}

      <BoardTrack>
        {columns.map((column) => (
          <TasksBoardColumn
            activeTagFilter={activeTagFilter}
            column={column}
            key={column.id}
            onClickTag={onClickTag}
            onConvertToDoc={onConvertToDoc}
            onDeleteTask={onDeleteTask}
            onDispatchAde={onDispatchAde}
            onDropTask={handleDropTask}
            onJumpToContext={onJumpToContext}
            onMarkBindingRead={onMarkBindingRead}
            onOpenBinding={onOpenBinding}
            onOpenDetail={onOpenDetail}
            onPriorityPickerOpenChange={onPriorityPickerOpenChange}
            onQuickAdd={
              onQuickAddToColumn
                ? (col, text) => onQuickAddToColumn(resolveQuickAddColumnOptions(col, text, todayDate))
                : undefined
            }
            onSchedulePopoverOpenChange={onSchedulePopoverOpenChange}
            onSelectTask={onSelectTask}
            onToggleComplete={onToggleComplete}
            onToggleSubtask={onToggleSubtask}
            onUpdateSchedule={onUpdateSchedule}
            priorityPickerNodeId={priorityPickerNodeId}
            readonly={readonly}
            rowRefs={rowRefs}
            schedulePendingNodeId={schedulePendingNodeId}
            schedulePopoverNodeId={schedulePopoverNodeId}
            selectedNodeId={selectedNodeId}
            spacesById={spacesById}
            todayDate={todayDate}
          />
        ))}
      </BoardTrack>
    </div>
  );
}
