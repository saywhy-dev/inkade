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
import { BoardLane, DropIndicator, StatusDot } from "@inkade/ui";
import { PlusIcon } from "@inkade/ui/icons";
import type React from "react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  bindPragmaticCardDropTarget,
  bindPragmaticDraggable,
  bindPragmaticDropTarget,
  bindPragmaticEdgeAutoScroll,
  type PragmaticDropEdge,
} from "../../shared/pragmatic-dnd.ts";
import { TaskItemCard } from "../TaskItemCard.tsx";
import type { TaskSyncIssue } from "../hooks/useTaskSyncIssues.ts";
import type { TaskSchedulePatch } from "../schedule-presets.ts";
import type { BoardColumnDef } from "../tasks-board-helpers.ts";

const CARD_SOURCE_TYPE = "inkade-tasks-board-card";

interface BoardTaskCardWrapperProps {
  readonly task: TaskRecord;
  readonly todayDate: string;
  readonly space?: Space | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly workflowState?: WorkflowStateRecord | undefined;
  readonly assignee?: WorkspaceMember | undefined;
  readonly subtasks?: readonly TaskRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly syncIssue?: TaskSyncIssue | undefined;
  readonly readonly: boolean;
  readonly selected: boolean;
  readonly priorityPickerOpen: boolean;
  readonly schedulePopoverOpen: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePending: boolean;
  readonly hideRepeatedDate?: boolean | undefined;
  readonly hideRepeatedStatus?: boolean | undefined;
  readonly hideRepeatedProject?: boolean | undefined;
  readonly hideRepeatedPriority?: boolean | undefined;
  readonly rowRefs?: React.RefObject<Map<TaskId, HTMLDivElement>> | undefined;
  readonly onSelectTask?: ((taskId: TaskId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((taskId: TaskId, open: boolean) => void) | undefined;
  readonly onCardEdgeChange?: ((taskId: TaskId, edge: PragmaticDropEdge | null) => void) | undefined;
  readonly onCardDrop?:
    | ((sourceTaskId: TaskId, targetTaskId: TaskId, edge: PragmaticDropEdge) => void)
    | undefined;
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
  syncIssue,
  readonly,
  selected,
  priorityPickerOpen,
  schedulePopoverOpen,
  activeTagFilter,
  schedulePending,
  hideRepeatedDate,
  hideRepeatedStatus,
  hideRepeatedProject,
  hideRepeatedPriority,
  rowRefs,
  onSelectTask,
  onPriorityPickerOpenChange,
  onSchedulePopoverOpenChange,
  onCardEdgeChange,
  onCardDrop,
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
    const cleanDrag = bindPragmaticDraggable({
      element: el,
      getInitialData: () => ({ type: CARD_SOURCE_TYPE, taskId: task.id }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
    const cleanDrop = onCardDrop
      ? bindPragmaticCardDropTarget({
          element: el,
          sourceType: CARD_SOURCE_TYPE,
          canDrop: ({ sourceData }) => sourceData["taskId"] !== task.id,
          onEdgeChange: onCardEdgeChange
            ? (edge) => onCardEdgeChange(task.id, edge)
            : undefined,
          onDrop: ({ sourceData, edge }) => {
            const sourceId = sourceData["taskId"];
            if (typeof sourceId === "string" && sourceId.trim().length > 0) {
              onCardDrop(asTaskId(sourceId), task.id, edge);
            }
          },
        })
      : undefined;
    return () => {
      cleanDrag();
      cleanDrop?.();
    };
  }, [task.id, readonly, onCardEdgeChange, onCardDrop]);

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
      hideRepeatedDate={hideRepeatedDate}
      hideRepeatedStatus={hideRepeatedStatus}
      hideRepeatedProject={hideRepeatedProject}
      hideRepeatedPriority={hideRepeatedPriority}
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
      showTaskKey
      space={space}
      subtasks={subtasks}
      syncIssue={syncIssue}
      task={task}
      todayDate={todayDate}
      workflowState={workflowState}
    />
  );
}

function useColumnDropZone(
  elementRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  onDrop: (sourceData: Record<string, unknown>) => void,
  onActiveChange: (active: boolean) => void,
): void {
  useEffect(() => {
    const el = elementRef.current;
    if (!el || !enabled) return;
    return bindPragmaticDropTarget({
      element: el,
      canDrop: ({ sourceData }) => sourceData["type"] === CARD_SOURCE_TYPE,
      onDragEnter: () => onActiveChange(true),
      onDragLeave: () => onActiveChange(false),
      onDrop: ({ sourceData }) => {
        onActiveChange(false);
        onDrop(sourceData);
      },
    });
  }, [elementRef, enabled, onDrop, onActiveChange]);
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
  readonly taskSyncIssues?: ReadonlyMap<TaskId, TaskSyncIssue> | undefined;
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
  readonly onDropTask: (
    taskId: TaskId,
    column: BoardColumnDef,
    edge: PragmaticDropEdge,
    targetTaskId: TaskId | null,
  ) => void;
  readonly onToggleComplete: (task: TaskRecord, nextCompleted: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: TaskId, nextCompleted: boolean) => void) | undefined;
  readonly onUpdateSchedule: (task: TaskRecord, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onQuickAdd?: ((column: BoardColumnDef) => void) | undefined;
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
  const bodyRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);
  const [dropHint, setDropHint] = useState<{ readonly taskId: TaskId; readonly edge: PragmaticDropEdge } | null>(null);
  const [tailActive, setTailActive] = useState(false);
  const [emptyActive, setEmptyActive] = useState(false);
  const droppable = !readonly && column.droppable;

  const handleCardEdgeChange = useCallback((taskId: TaskId, edge: PragmaticDropEdge | null) => {
    setDropHint((prev) => {
      if (edge === null) return prev?.taskId === taskId ? null : prev;
      if (prev?.taskId === taskId && prev.edge === edge) return prev;
      return { taskId, edge };
    });
  }, []);

  const handleCardDrop = useCallback(
    (sourceTaskId: TaskId, targetTaskId: TaskId, edge: PragmaticDropEdge) => {
      setDropHint(null);
      onDropTask(sourceTaskId, column, edge, targetTaskId);
    },
    [column, onDropTask],
  );

  const handleTailDrop = useCallback(
    (sourceData: Record<string, unknown>) => {
      const taskId = sourceData["taskId"];
      if (typeof taskId === "string" && taskId.trim().length > 0) {
        onDropTask(asTaskId(taskId), column, "bottom", null);
      }
    },
    [column, onDropTask],
  );

  const setTailState = useCallback((active: boolean) => setTailActive(active), []);
  const setEmptyState = useCallback((active: boolean) => setEmptyActive(active), []);

  useColumnDropZone(tailRef, droppable && column.items.length > 0, handleTailDrop, setTailState);
  useColumnDropZone(emptyRef, droppable && column.items.length === 0, handleTailDrop, setEmptyState);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !droppable) return;
    return bindPragmaticEdgeAutoScroll({
      element: el,
      axis: "y",
      canMonitor: ({ sourceData }) => sourceData["type"] === CARD_SOURCE_TYPE,
    });
  }, [droppable]);

  const columnRepeatsStatusTarget =
    column.id.startsWith("status:") &&
    column.targetStatusId !== undefined &&
    column.items.every((task) => task.statusId === column.targetStatusId);
  const columnRepeatsProjectTarget =
    column.id.startsWith("project:") &&
    column.targetProjectId !== undefined &&
    column.targetProjectId !== null &&
    column.items.every((task) => task.projectId === column.targetProjectId);
  const columnRepeatsPriorityTarget =
    column.id.startsWith("priority:") &&
    column.targetPriority !== undefined &&
    column.items.every((task) => task.priority === column.targetPriority);
  const targetScheduledDate = column.targetScheduledDate;
  const scheduleColumnRepeatsDate =
    column.id.startsWith("schedule:") &&
    column.id !== "schedule:upcoming" &&
    column.id !== "schedule:overdue" &&
    targetScheduledDate !== undefined &&
    column.items.every((task) => task.scheduledDate === targetScheduledDate);

  return (
    <BoardLane
      bodyClassName="gap-1.5" bodyRef={bodyRef} className="min-w-[296px] shrink-0"
      count={column.items.length} data-board-column={column.id} emptyRef={emptyRef}
      emptyLabel={emptyActive ? <DropIndicator placement="standalone" /> : t("tasks.boardEmptyColumn")}
      footer={
        !readonly && onQuickAdd && column.droppable ? (
          <button
            className="inline-flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            data-testid={`tasks-board-column-add-${column.id}`}
            onClick={() => onQuickAdd(column)}
            type="button"
          >
            <PlusIcon className="size-3.5" />
            <span>{t("tasks.boardAddTrigger")}</span>
          </button>
        ) : undefined
      }
      isDragOver={emptyActive} isEmpty={column.items.length === 0} laneRef={colRef}
      title={<><StatusDot className={column.accentClass} size="sm" /><h3 className="truncate text-xs font-semibold tracking-tight text-foreground">{column.title}</h3></>}
    >
      {column.items.map((task) => (
        <Fragment key={task.id}>
          {dropHint?.taskId === task.id && dropHint.edge === "top" ? <DropIndicator placement="standalone" /> : null}
          <BoardTaskCardWrapper
            activeTagFilter={props.activeTagFilter} assignee={task.assigneeId ? memberById?.get(task.assigneeId) : undefined}
            hideRepeatedDate={scheduleColumnRepeatsDate}
            hideRepeatedStatus={columnRepeatsStatusTarget}
            hideRepeatedProject={columnRepeatsProjectTarget}
            hideRepeatedPriority={columnRepeatsPriorityTarget}
            bindings={bindingsByTaskId?.get(task.id)} onCardDrop={droppable ? handleCardDrop : undefined}
            onCardEdgeChange={droppable ? handleCardEdgeChange : undefined}
            onClickTag={props.onClickTag} onConvertToDoc={props.onConvertToDoc} onDeleteTask={props.onDeleteTask} onDispatchAde={props.onDispatchAde}
            onJumpToContext={props.onJumpToContext} onMarkBindingRead={props.onMarkBindingRead} onOpenBinding={props.onOpenBinding}
            onOpenDetail={props.onOpenDetail} onPriorityPickerOpenChange={props.onPriorityPickerOpenChange}
            onSchedulePopoverOpenChange={props.onSchedulePopoverOpenChange} onSelectTask={props.onSelectTask}
            onToggleComplete={props.onToggleComplete} onToggleSubtask={props.onToggleSubtask} onUpdateSchedule={props.onUpdateSchedule}
            priorityPickerOpen={props.priorityPickerTaskId === task.id} project={task.projectId ? projectById?.get(task.projectId) : undefined}
            readonly={readonly} rowRefs={props.rowRefs} schedulePending={props.schedulePendingTaskId === task.id}
            schedulePopoverOpen={props.schedulePopoverTaskId === task.id} selected={props.selectedTaskId === task.id}
            space={spacesById.get(task.spaceId)} subtasks={subtasksByTaskId?.get(task.id)} syncIssue={props.taskSyncIssues?.get(task.id)} task={task} todayDate={todayDate}
            workflowState={workflowStateById?.get(task.statusId)}
          />
          {dropHint?.taskId === task.id && dropHint.edge === "bottom" ? <DropIndicator placement="standalone" /> : null}
        </Fragment>
      ))}
      <div className="min-h-8 flex-1" data-board-column-tail ref={tailRef}>
        {tailActive && column.items.length > 0 ? <DropIndicator placement="standalone" /> : null}
      </div>
    </BoardLane>
  );
}
