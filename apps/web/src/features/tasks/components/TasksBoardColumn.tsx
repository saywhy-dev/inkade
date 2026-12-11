import {
  asOutlineNodeId,
  type AdeThreadBinding,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  type WorkspaceTaskItem,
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
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly space?: Space | undefined;
  readonly readonly: boolean;
  readonly selected: boolean;
  readonly priorityPickerOpen: boolean;
  readonly schedulePopoverOpen: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePending: boolean;
  readonly rowRefs?: React.RefObject<Map<OutlineNodeId, HTMLDivElement>> | undefined;
  readonly onSelectTask?: ((nodeId: OutlineNodeId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((nodeId: OutlineNodeId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((nodeId: OutlineNodeId, open: boolean) => void) | undefined;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (item: WorkspaceTaskItem, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onConvertToDoc?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onDeleteTask?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}

function handleBoardCardClick(
  e: React.MouseEvent<HTMLDivElement>,
  item: WorkspaceTaskItem,
  onSelectTask?: (nodeId: OutlineNodeId) => void,
  onOpenDetail?: (item: WorkspaceTaskItem) => void,
): void {
  e.currentTarget.focus({ preventScroll: true });
  onSelectTask?.(item.node.id);
  if (
    !e.defaultPrevented &&
    !(
      e.target instanceof Element &&
      e.target.closest("button, a, input, [role='checkbox'], [role='button'], [aria-haspopup]")
    )
  ) {
    onOpenDetail?.(item);
  }
}

function BoardTaskCardWrapper({
  item,
  todayDate,
  space,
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
      getInitialData: () => ({ type: "inkade-tasks-board-card", nodeId: item.node.id }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [item.node.id, readonly]);

  return (
    <TaskItemCard
      activeTagFilter={activeTagFilter}
      cardRef={(el) => {
        cardRef.current = el;
        if (rowRefs) {
          if (el) rowRefs.current.set(item.node.id, el);
          else rowRefs.current.delete(item.node.id);
        }
      }}
      compact
      draggable={!readonly}
      isDragging={dragging}
      item={item}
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
          ? (open) => onPriorityPickerOpenChange(item.node.id, open)
          : undefined
      }
      onRestoreCardFocus={() => cardRef.current?.focus({ preventScroll: true })}
      onSchedulePopoverOpenChange={
        onSchedulePopoverOpenChange
          ? (open) => onSchedulePopoverOpenChange(item.node.id, open)
          : undefined
      }
      onSelectCard={(e) => handleBoardCardClick(e, item, onSelectTask, onOpenDetail)}
      onToggleComplete={onToggleComplete}
      onToggleSubtask={onToggleSubtask}
      onUpdateSchedule={onUpdateSchedule}
      priorityPickerOpen={priorityPickerOpen}
      readonly={readonly}
      schedulePending={schedulePending}
      schedulePopoverOpen={schedulePopoverOpen}
      selected={selected}
      space={space}
      todayDate={todayDate}
    />
  );
}

function useBoardColumnDropTarget(params: {
  readonly colRef: React.RefObject<HTMLElement | null>;
  readonly readonly: boolean;
  readonly column: BoardColumnDef;
  readonly onDropTask: (nodeId: OutlineNodeId, column: BoardColumnDef) => void;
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
        const nodeId = sourceData["nodeId"];
        if (typeof nodeId === "string" && nodeId.trim().length > 0) {
          onDropTask(asOutlineNodeId(nodeId), column);
        }
      },
    });
  }, [colRef, column, onDropTask, readonly]);
  return isOver;
}

export function TasksBoardColumn({
  column,
  todayDate,
  spacesById,
  readonly,
  activeTagFilter,
  selectedNodeId,
  priorityPickerNodeId,
  schedulePopoverNodeId,
  rowRefs,
  schedulePendingNodeId,
  onSelectTask,
  onPriorityPickerOpenChange,
  onSchedulePopoverOpenChange,
  onDropTask,
  onToggleComplete,
  onToggleSubtask,
  onUpdateSchedule,
  onQuickAdd,
  onDispatchAde,
  onConvertToDoc,
  onDeleteTask,
  onJumpToContext,
  onOpenDetail,
  onClickTag,
  onOpenBinding,
  onMarkBindingRead,
}: {
  readonly column: BoardColumnDef;
  readonly todayDate: string;
  readonly spacesById: ReadonlyMap<SpaceId, Space>;
  readonly readonly: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly selectedNodeId?: OutlineNodeId | null | undefined;
  readonly priorityPickerNodeId?: OutlineNodeId | null | undefined;
  readonly schedulePopoverNodeId?: OutlineNodeId | null | undefined;
  readonly rowRefs?: React.RefObject<Map<OutlineNodeId, HTMLDivElement>> | undefined;
  readonly schedulePendingNodeId?: OutlineNodeId | null | undefined;
  readonly onSelectTask?: ((nodeId: OutlineNodeId) => void) | undefined;
  readonly onPriorityPickerOpenChange?: ((nodeId: OutlineNodeId, open: boolean) => void) | undefined;
  readonly onSchedulePopoverOpenChange?: ((nodeId: OutlineNodeId, open: boolean) => void) | undefined;
  readonly onDropTask: (nodeId: OutlineNodeId, column: BoardColumnDef) => void;
  readonly onToggleComplete: (item: WorkspaceTaskItem, nextChecked: boolean) => void;
  readonly onToggleSubtask?: ((subtaskId: OutlineNodeId, nextChecked: boolean) => void) | undefined;
  readonly onUpdateSchedule: (item: WorkspaceTaskItem, patch: TaskSchedulePatch) => void | Promise<void>;
  readonly onQuickAdd?: ((column: BoardColumnDef, text: string) => void) | undefined;
  readonly onDispatchAde?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onConvertToDoc?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onDeleteTask?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onJumpToContext?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onOpenDetail?: ((item: WorkspaceTaskItem) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colRef = useRef<HTMLElement>(null);
  const isOver = useBoardColumnDropTarget({ colRef, readonly, column, onDropTask });

  return (
    <BoardLane
      bodyClassName="gap-1.5"
      className="min-w-[296px] shrink-0"
      count={column.items.length}
      data-board-column={column.id}
      emptyLabel={t("tasks.boardEmptyColumn")}
      footer={
        !readonly && onQuickAdd && column.droppable ? (
          <BoardQuickAddFooter
            addLabel={t("tasks.boardAddButton")}
            onSubmit={(text) => onQuickAdd(column, text)}
            placeholder={t("tasks.boardQuickAddPlaceholder")}
            triggerLabel={t("tasks.boardAddTrigger")}
          />
        ) : undefined
      }
      isDragOver={isOver}
      isEmpty={column.items.length === 0}
      laneRef={colRef}
      title={
        <>
          <span className={cn("size-2 shrink-0 rounded-full", column.accentClass)} />
          <h3 className="truncate text-xs font-semibold tracking-tight text-foreground">
            {column.title}
          </h3>
        </>
      }
    >
      {column.items.map((item) => (
        <BoardTaskCardWrapper
          activeTagFilter={activeTagFilter}
          item={item}
          key={item.node.id}
          onClickTag={onClickTag}
          onConvertToDoc={onConvertToDoc}
          onDeleteTask={onDeleteTask}
          onDispatchAde={onDispatchAde}
          onJumpToContext={onJumpToContext}
          onMarkBindingRead={onMarkBindingRead}
          onOpenBinding={onOpenBinding}
          onOpenDetail={onOpenDetail}
          onPriorityPickerOpenChange={onPriorityPickerOpenChange}
          onSchedulePopoverOpenChange={onSchedulePopoverOpenChange}
          onSelectTask={onSelectTask}
          onToggleComplete={onToggleComplete}
          onToggleSubtask={onToggleSubtask}
          onUpdateSchedule={onUpdateSchedule}
          priorityPickerOpen={priorityPickerNodeId === item.node.id}
          readonly={readonly}
          rowRefs={rowRefs}
          schedulePending={schedulePendingNodeId === item.node.id}
          schedulePopoverOpen={schedulePopoverNodeId === item.node.id}
          selected={selectedNodeId === item.node.id}
          space={spacesById.get(item.document.spaceId)}
          todayDate={todayDate}
        />
      ))}
    </BoardLane>
  );
}
