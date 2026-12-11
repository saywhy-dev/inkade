"use client";

import {
  extractInlineTags,
  type AdeThreadBinding,
  type OutlineNode,
} from "@inkade/core";
import { AdeThreadChip } from "@inkade/editor/core";
import { InkadeInlineMarkdown } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Checkbox, cn, TagPill } from "@inkade/ui";
import {
  BotIcon,
  GripVerticalIcon,
  Link2Icon,
  SendIcon,
  TargetIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { bindPragmaticDraggable } from "../shared/pragmatic-dnd.ts";
import { resolveTaskDisplayTitle } from "../shared/task-presenters.ts";

export interface KanbanCardProps {
  readonly node: OutlineNode;
  readonly bindings: readonly AdeThreadBinding[];
  readonly childCount: number;
  readonly renderScheduleTrigger?: ((node: OutlineNode) => React.ReactNode) | undefined;
  readonly readOnly: boolean;
  readonly onToggleTodo: () => void;
  readonly onDispatchToAde?: (() => void) | undefined;
  readonly onFocusNode?: (() => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbindBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

function KanbanCardMetaBadges({
  node,
  bindings,
  childCount,
  inlineTags,
  onOpenBinding,
  onMarkBindingRead,
  onUnbindBinding,
}: {
  readonly node: OutlineNode;
  readonly bindings: readonly AdeThreadBinding[];
  readonly childCount: number;
  readonly inlineTags: readonly string[];
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onMarkBindingRead?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onUnbindBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();

  const hasMeta =
    Boolean(node.embeddedEntity) ||
    inlineTags.length > 0 ||
    node.authorType === "agent" ||
    childCount > 0 ||
    bindings.length > 0;
  if (!hasMeta) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {node.embeddedEntity && (
        <Badge size="sm" variant="outline">
          <Link2Icon className="size-3" />
          <span>{t(`entities.${node.embeddedEntity.entityType}`)}</span>
        </Badge>
      )}
      {node.authorType === "agent" && (
        <Badge size="sm" variant="info">
          <BotIcon className="size-3" />
          {t("common.actorAgent")}
        </Badge>
      )}
      {childCount > 0 && (
        <Badge size="sm" variant="outline">
          +{childCount}
        </Badge>
      )}
      {inlineTags.map((tag) => (
        <TagPill key={tag} size="sm" tag={tag} />
      ))}
      {bindings.map((binding) => (
        <AdeThreadChip
          binding={binding}
          compact
          key={binding.id}
          onMarkRead={onMarkBindingRead}
          onOpenInAde={onOpenBinding}
          onUnbind={onUnbindBinding}
        />
      ))}
    </div>
  );
}

export function KanbanCard({
  node,
  bindings,
  childCount,
  renderScheduleTrigger,
  readOnly,
  onToggleTodo,
  onDispatchToAde,
  onFocusNode,
  onOpenBinding,
  onMarkBindingRead,
  onUnbindBinding,
}: KanbanCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const cardRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const inlineTags = useMemo(
    () => extractInlineTags(node.contentMarkdown).slice(0, 3),
    [node.contentMarkdown],
  );

  useEffect(() => {
    const el = cardRef.current;
    if (!el || readOnly) return;
    return bindPragmaticDraggable({
      element: el,
      getInitialData: () => ({ type: "inkade-kanban-card", nodeId: node.id }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [node.id, readOnly]);

  const scheduleNodeTrigger = renderScheduleTrigger?.(node);
  const displayMarkdown = resolveTaskDisplayTitle(node, "", {
    preferMarkdown: true,
    extraTags: inlineTags,
  });

  return (
    <div
      className={cn(
        "group relative flex flex-col overflow-hidden rounded-lg border border-border bg-card text-card-foreground transition-[transform,opacity,border-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:border-foreground/20",
        dragging && "border-primary/60 opacity-45",
        !readOnly && "cursor-grab active:cursor-grabbing",
      )}
      ref={cardRef}
    >
      <div className="flex flex-col gap-1.5 px-3 py-2.5">
        <div className="flex items-start gap-2">
          {!readOnly && (
            <GripVerticalIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/45 opacity-0 transition-opacity group-hover:opacity-100" />
          )}
          {node.checked !== null && (
            <div className="mt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
              <Checkbox checked={node.checked} disabled={readOnly} onCheckedChange={onToggleTodo} />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                "break-words text-sm leading-snug text-foreground",
                node.checked === true && "text-muted-foreground line-through",
              )}
            >
              {displayMarkdown ? (
                <InkadeInlineMarkdown hideTags text={displayMarkdown} />
              ) : (
                t("common.untitled")
              )}
            </p>
            {node.noteMarkdown && (
              <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                <InkadeInlineMarkdown text={node.noteMarkdown} />
              </p>
            )}
          </div>
        </div>
        <KanbanCardMetaBadges
          bindings={bindings}
          childCount={childCount}
          inlineTags={inlineTags}
          node={node}
          onMarkBindingRead={onMarkBindingRead}
          onOpenBinding={onOpenBinding}
          onUnbindBinding={onUnbindBinding}
        />
      </div>
      {(scheduleNodeTrigger || onDispatchToAde || onFocusNode) && (
        <div
          className="flex flex-wrap items-center justify-end gap-1 border-t border-border/60 px-3 py-1.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          onClick={(e) => e.stopPropagation()}
        >
          {scheduleNodeTrigger}
          {onFocusNode && (
            <Button
              aria-label={t("outline.kanbanFocusInOutline")}
              onClick={onFocusNode}
              size="xs"
              variant="ghost"
            >
              <TargetIcon className="size-3" />
              {t("outline.kanbanFocusInOutline")}
            </Button>
          )}
          {!readOnly && onDispatchToAde && (
            <Button
              aria-label={t("outline.dispatchNode")}
              onClick={onDispatchToAde}
              size="xs"
              variant="ghost"
            >
              <SendIcon className="size-3" />
              {t("outline.dispatchNode")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
