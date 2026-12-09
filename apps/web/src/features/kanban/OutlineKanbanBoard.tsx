"use client";

import {
  createOrderKeyBetween,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  type AdeThreadBinding,
  type CreateOutlineNodeInput,
  type DocumentId,
  type MoveOutlineNodeInput,
  type OutlineNode,
  type OutlineNodeId,
  type UpdateOutlineNodeInput,
} from "@inkade/core";
import { buildOutlineChildrenMap } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import type { KanbanGroupMode } from "../shared/task-presenters.ts";
import { KanbanColumn } from "./KanbanColumn.tsx";
import { buildKanbanColumns, type KanbanColumnModel } from "./kanban-columns.ts";

export interface OutlineKanbanBoardProps {
  readonly documentId: DocumentId;
  readonly nodes: readonly OutlineNode[];
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly currentDate?: string | undefined;
  readonly groupBy?: KanbanGroupMode | undefined;
  readonly onGroupByChange?: ((next: KanbanGroupMode) => void) | undefined;
  readonly renderCardScheduleTrigger?: ((node: OutlineNode) => React.ReactNode) | undefined;
  readonly onUpdateNode?: ((nodeId: OutlineNodeId, patch: UpdateOutlineNodeInput) => void) | undefined;
  readonly onMoveNode?: ((nodeId: OutlineNodeId, move: MoveOutlineNodeInput) => void) | undefined;
  readonly onCreateNode?: ((input: CreateOutlineNodeInput) => void) | undefined;
  readonly onDispatchToAde?: ((node: OutlineNode) => void) | undefined;
  readonly onFocusNode?: ((nodeId: OutlineNodeId) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbindBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly readOnly?: boolean | undefined;
  readonly className?: string | undefined;
}

function dispatchKanbanCardDrop(params: {
  readonly nodeId: OutlineNodeId;
  readonly targetColumn: KanbanColumnModel;
  readonly groupBy: KanbanGroupMode;
  readonly activeNodes: readonly OutlineNode[];
  readonly childrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>;
  readonly bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>;
  readonly onMoveNode?: ((nodeId: OutlineNodeId, move: MoveOutlineNodeInput) => void) | undefined;
  readonly onUpdateNode?: ((nodeId: OutlineNodeId, patch: UpdateOutlineNodeInput) => void) | undefined;
  readonly onDispatchToAde?: ((node: OutlineNode) => void) | undefined;
}): void {
  const { nodeId, targetColumn, groupBy, activeNodes, childrenMap, bindingsByNode, onMoveNode, onUpdateNode, onDispatchToAde } = params;
  const node = activeNodes.find((n) => n.id === nodeId);
  if (!node) return;
  if (groupBy === "branch") {
    if (node.id === targetColumn.targetParentId) return;
    const targetSiblings = (childrenMap.get(targetColumn.targetParentId) ?? []).filter((n) => n.id !== nodeId);
    const lastChild = targetSiblings[targetSiblings.length - 1] ?? null;
    onMoveNode?.(nodeId, {
      parentNodeId: targetColumn.targetParentId,
      afterNodeId: lastChild?.id ?? null,
      orderKey: createOrderKeyBetween(lastChild?.orderKey ?? null, null),
    });
    return;
  }
  if (groupBy === "priority" && targetColumn.targetPriority) {
    if ((node.priority ?? "none") !== targetColumn.targetPriority) onUpdateNode?.(nodeId, { priority: targetColumn.targetPriority });
    return;
  }
  if (targetColumn.id === "status:done") { if (node.checked !== true) onUpdateNode?.(nodeId, { checked: true }); return; }
  if (targetColumn.id === "status:todo") { if (node.checked !== false) onUpdateNode?.(nodeId, { checked: false }); return; }
  if (targetColumn.id === "status:in_progress") {
    if (node.checked !== false) onUpdateNode?.(nodeId, { checked: false });
    if ((bindingsByNode.get(nodeId) ?? []).length === 0) onDispatchToAde?.(node);
  }
}

export function buildKanbanQuickAddInput(params: {
  readonly documentId: DocumentId;
  readonly groupBy: KanbanGroupMode;
  readonly currentDate?: string | undefined;
  readonly column: KanbanColumnModel;
  readonly text: string;
  readonly childrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>;
}): CreateOutlineNodeInput {
  const { documentId, groupBy, currentDate, column, text, childrenMap } = params;
  const siblings = childrenMap.get(column.targetParentId) ?? [];
  const lastSibling = siblings[siblings.length - 1] ?? null;
  // Relative phrases (明天/tomorrow/下周一) must resolve against the board's own day, not the
  // real "today", or the new card lands outside the day the operator is looking at.
  const parsed = parseQuickTaskSyntax(
    text,
    currentDate ? parseIsoToLocalCalendarDate(currentDate) : undefined,
  );
  const effectivePriority = parsed.priority ?? (groupBy === "priority" ? column.targetPriority : undefined);
  const effectiveDate = parsed.scheduledDate !== undefined ? parsed.scheduledDate : currentDate;
  return {
    documentId, parentNodeId: column.targetParentId, afterNodeId: lastSibling?.id ?? null,
    contentMarkdown: parsed.title, checked: groupBy === "status" ? (column.targetChecked ?? false) : false,
    collapsed: false, authorType: "human",
    ...(effectivePriority ? { priority: effectivePriority } : {}),
    ...(effectiveDate !== undefined ? { scheduledDate: effectiveDate } : {}),
    ...(parsed.scheduledSlot !== undefined ? { scheduledSlot: parsed.scheduledSlot } : {}),
    ...(parsed.durationMin !== undefined ? { durationMin: parsed.durationMin } : {}),
    ...(parsed.recurrenceRule !== undefined ? { recurrenceRule: parsed.recurrenceRule } : {}),
  };
}

export function OutlineKanbanBoard({
  documentId, nodes, bindings = [], currentDate, groupBy: groupByProp, onGroupByChange,
  renderCardScheduleTrigger, onUpdateNode, onMoveNode, onCreateNode, onDispatchToAde,
  onFocusNode, onOpenBinding, onMarkBindingRead, onUnbindBinding, readOnly = false, className,
}: OutlineKanbanBoardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [uncontrolledGroupBy, setUncontrolledGroupBy] = useState<KanbanGroupMode>("status");
  const groupBy = groupByProp ?? uncontrolledGroupBy;
  const setGroupBy = (next: KanbanGroupMode): void => {
    if (groupByProp === undefined) setUncontrolledGroupBy(next);
    onGroupByChange?.(next);
  };

  const activeNodes = useMemo(() => nodes.filter((n) => n.deletedAt === null), [nodes]);
  const childrenMap = useMemo(() => buildOutlineChildrenMap(activeNodes), [activeNodes]);
  const bindingsByNode = useMemo(() => {
    const map = new Map<OutlineNodeId, AdeThreadBinding[]>();
    for (const b of bindings) {
      if (!b.nodeId) continue;
      const list = map.get(b.nodeId);
      if (list) list.push(b);
      else map.set(b.nodeId, [b]);
    }
    return map;
  }, [bindings]);
  const columns = useMemo<KanbanColumnModel[]>(
    () => buildKanbanColumns({ groupBy, activeNodes, childrenMap, bindingsByNode, t }),
    [activeNodes, bindingsByNode, childrenMap, groupBy, t],
  );

  const handleDropCard = (nodeId: OutlineNodeId, targetColumn: KanbanColumnModel): void => {
    if (readOnly) return;
    dispatchKanbanCardDrop({ nodeId, targetColumn, groupBy, activeNodes, childrenMap, bindingsByNode, onMoveNode, onUpdateNode, onDispatchToAde });
  };
  const handleQuickAdd = (column: KanbanColumnModel, text: string): void => {
    if (!onCreateNode || readOnly) return;
    onCreateNode(buildKanbanQuickAddInput({ documentId, groupBy, currentDate, column, text, childrenMap }));
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-3 overflow-hidden", className)}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => setGroupBy("status")} pressed={groupBy === "status"}>{t("outline.kanbanGroupByStatus")}</SegmentedControlItem>
          <SegmentedControlItem onClick={() => setGroupBy("priority")} pressed={groupBy === "priority"}>{t("tasks.boardGroupPriority")}</SegmentedControlItem>
          <SegmentedControlItem onClick={() => setGroupBy("branch")} pressed={groupBy === "branch"}>{t("outline.kanbanGroupByBranch")}</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {groupBy === "branch" && columns.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed py-12 text-center text-sm text-muted-foreground">
          {t("outline.kanbanNoBranches")}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 snap-x snap-mandatory items-stretch gap-3 overflow-x-auto pb-1 sm:snap-none">
          {columns.map((column) => (
            <KanbanColumn
              bindingsByNode={bindingsByNode} childrenMap={childrenMap} column={column} currentDate={currentDate}
              key={column.id} onDispatchToAde={onDispatchToAde} onDropCard={handleDropCard} onFocusNode={onFocusNode}
              onMarkBindingRead={onMarkBindingRead} onOpenBinding={onOpenBinding}
              onQuickAdd={onCreateNode ? handleQuickAdd : undefined}
              onToggleTodo={(node) => onUpdateNode?.(node.id, { checked: node.checked !== true })}
              onUnbindBinding={onUnbindBinding} readOnly={readOnly} renderCardScheduleTrigger={renderCardScheduleTrigger}
            />
          ))}
        </div>
      )}
    </div>
  );
}
