"use client";

import {
  asOutlineNodeId,
  type AdeThreadBinding,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Badge, cn } from "@inkade/ui";
import { BoardQuickAddFooter } from "../shared/BoardQuickAddFooter.tsx";
import { bindPragmaticDropTarget } from "../shared/pragmatic-dnd.ts";
import { KanbanCard } from "./KanbanCard.tsx";
import type { KanbanColumnModel } from "./kanban-columns.ts";

export interface KanbanColumnProps {
  readonly column: KanbanColumnModel;
  readonly bindingsByNode: ReadonlyMap<OutlineNodeId, readonly AdeThreadBinding[]>;
  readonly childrenMap: ReadonlyMap<OutlineNodeId | null, readonly OutlineNode[]>;
  readonly currentDate?: string | undefined;
  readonly renderCardScheduleTrigger?: ((node: OutlineNode) => React.ReactNode) | undefined;
  readonly readOnly: boolean;
  readonly onDropCard: (nodeId: OutlineNodeId, column: KanbanColumnModel) => void;
  readonly onToggleTodo: (node: OutlineNode) => void;
  readonly onQuickAdd?: ((column: KanbanColumnModel, text: string) => void) | undefined;
  readonly onDispatchToAde?: ((node: OutlineNode) => void) | undefined;
  readonly onFocusNode?: ((nodeId: OutlineNodeId) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbindBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

export function KanbanColumn({
  column,
  bindingsByNode,
  childrenMap,
  currentDate,
  renderCardScheduleTrigger,
  readOnly,
  onDropCard,
  onToggleTodo,
  onQuickAdd,
  onDispatchToAde,
  onFocusNode,
  onOpenBinding,
  onMarkBindingRead,
  onUnbindBinding,
}: KanbanColumnProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colRef = useRef<HTMLDivElement>(null);
  const [isOver, setIsOver] = useState(false);

  useEffect(() => {
    const el = colRef.current;
    if (!el || readOnly) return;
    return bindPragmaticDropTarget({
      element: el,
      canDrop: ({ sourceData }) => sourceData["type"] === "inkade-kanban-card",
      onDragEnter: () => setIsOver(true),
      onDragLeave: () => setIsOver(false),
      onDrop: ({ sourceData }) => {
        setIsOver(false);
        const nodeId = sourceData["nodeId"];
        if (typeof nodeId === "string" && nodeId.trim().length > 0) {
          onDropCard(asOutlineNodeId(nodeId), column);
        }
      },
    });
  }, [column, onDropCard, readOnly]);

  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-[82vw] max-w-[340px] min-w-[238px] flex-none snap-center flex-col overflow-hidden rounded-xl border border-border/75 bg-muted/30 transition-colors sm:w-auto sm:max-w-none sm:flex-1 sm:snap-align-none",
        isOver && "border-primary/50 bg-primary/8 ring-1 ring-inset ring-primary/45",
      )}
      ref={colRef}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", column.accentClass)} />
          <h3 className="truncate text-sm font-semibold text-foreground">{column.title}</h3>
        </div>
        <Badge size="sm" variant="secondary">
          {column.count}
        </Badge>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {column.cards.length === 0 ? (
          <div className="flex flex-1 items-center justify-center px-3 py-8 text-center text-xs text-muted-foreground/60">
            {t("outline.kanbanEmptyColumn")}
          </div>
        ) : (
          column.cards.map((node) => (
            <KanbanCard
              bindings={bindingsByNode.get(node.id) ?? []}
              childCount={(childrenMap.get(node.id) ?? []).length}
              currentDate={currentDate}
              key={node.id}
              node={node}
              onDispatchToAde={onDispatchToAde ? () => onDispatchToAde(node) : undefined}
              onFocusNode={onFocusNode ? () => onFocusNode(node.id) : undefined}
              onMarkBindingRead={onMarkBindingRead}
              onOpenBinding={onOpenBinding}
              onToggleTodo={() => onToggleTodo(node)}
              onUnbindBinding={onUnbindBinding}
              readOnly={readOnly}
              renderScheduleTrigger={renderCardScheduleTrigger}
            />
          ))
        )}
      </div>

      {!readOnly && onQuickAdd && (
        <div className="shrink-0 border-t border-border/40 p-2">
          <BoardQuickAddFooter
            addLabel={t("outline.kanbanAddTodoButton")}
            onSubmit={(trimmed) => onQuickAdd(column, trimmed)}
            placeholder={t("outline.kanbanAddTodoPlaceholder")}
            triggerLabel={t("outline.kanbanAddTodoTrigger")}
          />
        </div>
      )}
    </div>
  );
}
