import {
  asTaskId,
  type AdeThreadBinding,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type SpaceId,
  type TaskId,
  type TaskRecord,
  type UserId,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { BoardLane, cn } from "@inkade/ui";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { BoardQuickAddFooter } from "../../shared/BoardQuickAddFooter.tsx";
import {
  bindPragmaticDraggable,
  bindPragmaticDropTarget,
} from "../../shared/pragmatic-dnd.ts";
import { TaskItemCard } from "../TaskItemCard.tsx";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import type { BoardColumnDef } from "../tasks-board-helpers.ts";

interface BoardTaskCardWrapperProps {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly space?: Space | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly assignee?: WorkspaceMember | undefined;
  readonly subtasks?: readonly TaskRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly readonly: boolean;
  readonly selected: boolean;
  readonly priorityPickerOpen: boolean;
  readonly schedulePopoverOpen: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePending: boolean;
  readonly rowRefs?: React.RefObject<Map<TaskId, HTMLDivElement>> | undefined;
  readonly onSelectTask?: ((taskId: TaskId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: TaskId, nextCompleted: boolean) => void) | undefined;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onDispatchAde?: ((task: TaskRecord) => void) | undefined;
  readonly onConvertToDoc?: ((task: TaskRecord) => void) | undefined;
  readonly onDeleteTask?: ((task: TaskRecord) => void) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function handleBoardCardClick(
  e: React.MouseEvent<HTMLDivElement>,
  task: TaskRecord,
  onSelectTask?: (taskId: TaskId) => void,
  onOpenDetail?: (task: TaskRecord) => void,
): void {
  e.currentTarget.focus({ preventScroll: true });
  onSelectTask?.(task.id);
  if (
    !e.defaultPrevented &&
    !(
      e.target instanceof Element &&
      e.target.closest("button, a, input, [role='checkbox'], [role='button'], [aria-haspopup]")
    )
  ) {
    onOpenDetail?.(task);
  }
}

function BoardTaskCardWrapper({
  task,
  todayDate,
  space,
  project,
  workflowState,
  assignee,
  subtasks,
  bindings,
  readonly,
  selected,
  priorityPickerOpen,
  schedulePopoverOpen,
  activeTagFilter,
  schedulePending,
  rowRefs,
  onSelectTask,
  onPriorityPickerOpenChange,
  onSchedulePopoverOpenChange,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onDispatchAde,
  onConvertToDoc,
  onDeleteTask,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: BoardTaskCardWrapperProps): React.ReactElement {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || readonly) return;
    return bindPragmaticDraggable({
      element: el,
      getInitialData: () => ({ type: "inkade-tasks-board-card", taskId: task.id }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [task.id, readonly]);

  return (
    <TaskItemCard
      activeTagFilter={activeTagFilter}
      assignee={assignee}
      bindings={bindings}
      cardRef={(el) => {
        cardRef.current = el;
        if (rowRefs) {
          if (el) rowRefs.current.set(task.id, el);
          else rowRefs.current.delete(task.id);
        }
      }}
      compact
      draggable={!readonly}
      isDragging={dragging}
      onClickTag={onClickTag}
      onConvertToDoc={onConvertToDoc}
      onDeleteTask={onDeleteTask}
      onDispatchAde={onDispatchAde}
      onJumpToContext={onJumpToContext}
      onMarkBindingRead={onMarkBindingRead}
      onOpenBinding={onOpenBinding}
      onOpenDetail={onOpenDetail}
      onPriorityPickerOpenChange={
        onPriorityPickerOpenChange
          ? (open) => onPriorityPickerOpenChange(task.id, open)
          : undefined
      }
      onRestoreCardFocus={() => cardRef.current?.focus({ preventScroll: true })}
      onSchedulePopoverOpenChange={
        onSchedulePopoverOpenChange
          ? (open) => onSchedulePopoverOpenChange(task.id, open)
          : undefined
      }
      onSelectCard={(e) => handleBoardCardClick(e, task, onSelectTask, onOpenDetail)}
      onToggleComplete={onToggleComplete}
      onToggleSubtask={onToggleSubtask}
      onUpdateSchedule={onUpdateSchedule}
      priorityPickerOpen={priorityPickerOpen}
      project={project}
      readonly={readonly}
      schedulePending={schedulePending}
      schedulePopoverOpen={schedulePopoverOpen}
      selected={selected}
      space={space}
      subtasks={subtasks}
      task={task}
      todayDate={todayDate}
      workflowState={workflowState}
    />
  );
}

function useBoardColumnDropTarget(params: {
  readonly colRef: React.RefObject<HTMLElement | null>;
  readonly readonly: boolean;
  readonly column: BoardColumnDef;
  readonly onDropTask: (taskId: TaskId, column: BoardColumnDef) => void;
}): boolean {
  const { colRef, column, onDropTask, readonly } = params;
  const [isOver, setIsOver] = useState(false);
  useEffect(() => {
    const el = colRef.current;
    if (!el || readonly || !column.droppable) return;
    return bindPragmaticDropTarget({
      element: el,
      canDrop: ({ sourceData }) => sourceData["type"] === "inkade-tasks-board-card",
      onDragEnter: () => setIsOver(true),
      onDragLeave: () => setIsOver(false),
      onDrop: ({ sourceData }) => {
        setIsOver(false);
        const taskId = sourceData["taskId"];
        if (typeof taskId === "string" && taskId.trim().length > 0) {
          onDropTask(asTaskId(taskId), column);
        }
      },
    });
  }, [colRef, column, onDropTask, readonly]);
  return isOver;
}

export function TasksBoardColumn(props: {
  readonly column: BoardColumnDef;
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<SpaceId, Space>;
  readonly projectById?: ReadonlyMap<ProjectId, ProjectRecord> | undefined;
  readonly workflowStateById?: ReadonlyMap<WorkflowStateId, WorkflowStateRecord> | undefined;
  readonly memberById?: ReadonlyMap<UserId, WorkspaceMember> | undefined;
  readonly bindingsByTaskId?: ReadonlyMap<TaskId, readonly AdeThreadBinding[]> | undefined;
  readonly subtasksByTaskId?: ReadonlyMap<TaskId, readonly TaskRecord[]> | undefined;
  readonly readonly: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly selectedTaskId?: TaskId | null | undefined;
  readonly priorityPickerTaskId?: TaskId | null | undefined;
  readonly schedulePopoverTaskId?: TaskId | null | undefined;
  readonly rowRefs?: React.RefObject<Map<TaskId, HTMLDivElement>> | undefined;
  readonly schedulePendingTaskId?: TaskId | null | undefined;
  readonly onSelectTask?: ((taskId: TaskId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onDropTask: (taskId: TaskId, column: BoardColumnDef) => void;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: TaskId, nextCompleted: boolean) => void) | undefined;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onQuickAdd?: ((column: BoardColumnDef, text: string) => void) | undefined;
  readonly onDispatchAde?: ((task: TaskRecord) => void) | undefined;
  readonly onConvertToDoc?: ((task: TaskRecord) => void) | undefined;
  readonly onDeleteTask?: ((task: TaskRecord) => void) | undefined;
  readonly onJumpToContext?: ((task: TaskRecord) => void) | undefined;
  readonly onOpenDetail?: ((task: TaskRecord) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement {
  const { column, todayDate, spacesById, projectById, workflowStateById, memberById, bindingsByTaskId, subtasksByTaskId, readonly, onDropTask, onQuickAdd } = props;
  const { t } = useInkadeTranslation();
  const colRef = useRef<HTMLElement>(null);
  const isOver = useBoardColumnDropTarget({ colRef, readonly, column, onDropTask });

  return (
    <BoardLane
      bodyClassName="gap-1.5" className="min-w-[296px] shrink-0" count={column.items.length} data-board-column={column.id}
      emptyLabel={t("tasks.boardEmptyColumn")}
      footer={!readonly && onQuickAdd && column.droppable ? <BoardQuickAddFooter addLabel={t("tasks.boardAddButton")} onSubmit={(text) => onQuickAdd(column, text)} placeholder={t("tasks.boardQuickAddPlaceholder")} triggerLabel={t("tasks.boardAddTrigger")} /> : undefined}
      isDragOver={isOver} isEmpty={column.items.length === 0} laneRef={colRef}
      title={<><span className={cn("size-2 shrink-0 rounded-full", column.accentClass)} /><h3 className="truncate text-xs font-semibold tracking-tight text-foreground">{column.title}</h3></>}
    >
      {column.items.map((task) => (
        <BoardTaskCardWrapper
          activeTagFilter={props.activeTagFilter} assignee={task.assigneeId ? memberById?.get(task.assigneeId) : undefined}
          bindings={bindingsByTaskId?.get(task.id)} key={task.id} onClickTag={props.onClickTag}
          onConvertToDoc={props.onConvertToDoc} onDeleteTask={props.onDeleteTask} onDispatchAde={props.onDispatchAde}
          onJumpToContext={props.onJumpToContext} onMarkBindingRead={props.onMarkBindingRead} onOpenBinding={props.onOpenBinding}
          onOpenDetail={props.onOpenDetail} onPriorityPickerOpenChange={props.onPriorityPickerOpenChange}
          onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange} onSelectTask={props.onSelectTask}
          onToggleComplete={props.onToggleComplete} onToggleSubtask={props.onToggleSubtask} onUpdateSchedule={props.onUpdateSchedule}
          priorityPickerOpen={props.priorityPickerTaskId === task.id} project={task.projectId ? projectById?.get(task.projectId) : undefined}
          readonly={readonly} rowRefs={props.rowRefs} schedulePending={props.schedulePendingTaskId === task.id}
          schedulePopoverOpen={props.schedulePopoverTaskId === task.id} selected={props.selectedTaskId === task.id}
          space={spacesById.get(task.spaceId)} subtasks={subtasksByTaskId?.get(task.id)} task={task} todayDate={todayDate}
          workflowState={workflowStateById?.get(task.statusId)}
        />
      ))}
    </BoardLane>
  );
}
