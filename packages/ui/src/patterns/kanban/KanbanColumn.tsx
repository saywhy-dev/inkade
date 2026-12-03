"use client";

import {
  asOutlineNodeId,
  type AdeThreadBinding,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react/linear/add";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { Badge } from "../../primitives/badge.tsx";
import { Button } from "../../primitives/button.tsx";
import { Input } from "../../primitives/input.tsx";
import { KanbanCard } from "./KanbanCard.tsx";
import { bindPragmaticDropTarget } from "./pragmatic-dnd.ts";
import type { KanbanColumnModel } from "./task-styles.ts";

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
  const [adding, setAdding] = useState(false);
  const [addingText, setAddingText] = useState("");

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

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = addingText.trim();
    if (!trimmed || !onQuickAdd) return;
    onQuickAdd(column, trimmed);
    setAddingText("");
  };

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
          {adding ? (
            <form
              className="flex flex-col gap-1.5"
              onBlur={(e) => {
                if (
                  !addingText.trim() &&
                  e.relatedTarget instanceof Node &&
                  !e.currentTarget.contains(e.relatedTarget)
                ) {
                  setAdding(false);
                }
              }}
              onSubmit={handleSubmit}
            >
              <Input
                autoFocus
                onChange={(e) => setAddingText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setAddingText("");
                    setAdding(false);
                  }
                }}
                placeholder={t("outline.kanbanAddTodoPlaceholder")}
                size="sm"
                value={addingText}
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  onClick={() => {
                    setAddingText("");
                    setAdding(false);
                  }}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("common.cancel")}
                </Button>
                <Button disabled={!addingText.trim()} size="xs" type="submit">
                  {t("outline.kanbanAddTodoButton")}
                </Button>
              </div>
            </form>
          ) : (
            <button
              className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
              onClick={() => setAdding(true)}
              type="button"
            >
              <AddIcon className="size-3.5 shrink-0" />
              <span>{t("outline.kanbanAddTodoTrigger")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
