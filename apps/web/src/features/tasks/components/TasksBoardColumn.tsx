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

function BoardTaskCardWrapper({
  item,
  todayDate,
  space,
  readonly,
  activeTagFilter,
  schedulePending,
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
}: {
  readonly item: WorkspaceTaskItem;
  readonly todayDate: string;
  readonly space?: Space | undefined;
  readonly readonly: boolean;
  readonly activeTagFilter?: string | undefined;
  readonly schedulePending: boolean;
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
}): React.ReactElement {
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
      onToggleComplete={onToggleComplete}
      onToggleSubtask={onToggleSubtask}
      onUpdateSchedule={onUpdateSchedule}
      readonly={readonly}
      schedulePending={schedulePending}
      space={space}
      todayDate={todayDate}
    />
  );
}

export function TasksBoardColumn({
  column,
  todayDate,
  spacesById,
  readonly,
  activeTagFilter,
  schedulePendingNodeId,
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
  readonly schedulePendingNodeId?: OutlineNodeId | null | undefined;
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
  }, [column, onDropTask, readonly]);

  return (
    <BoardLane
      bodyClassName="gap-1.5"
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
          onToggleComplete={onToggleComplete}
          onToggleSubtask={onToggleSubtask}
          onUpdateSchedule={onUpdateSchedule}
          readonly={readonly}
          schedulePending={schedulePendingNodeId === item.node.id}
          space={spacesById.get(item.document.spaceId)}
          todayDate={todayDate}
        />
      ))}
    </BoardLane>
  );
}
