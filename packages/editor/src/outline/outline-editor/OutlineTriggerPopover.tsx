"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { HashtagIcon } from "@solar-icons/react/linear/hashtag";
import { Badge, cn } from "@inkade/ui";
import { AtSignIcon } from "@inkade/ui/icons";
import type React from "react";
import { FloatingTriggerMenu, toDomRect } from "../../core/FloatingTriggerMenu.tsx";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import type {
  ActiveTrigger,
  OutlineKindLabels,
  OutlineTriggerItem,
  ProseMirrorWorkspaceDocSummary,
} from "./types.ts";

export interface OutlineTriggerPopoverProps {
  readonly activeTrigger: ActiveTrigger;
  readonly filteredTriggerItems: readonly OutlineTriggerItem[];
  readonly triggerIndex: number;
  readonly kindLabels: OutlineKindLabels;
  readonly docsByKey?: ReadonlyMap<string, ProseMirrorWorkspaceDocSummary> | undefined;
  readonly onHoverIndex?: ((index: number) => void) | undefined;
  readonly onSelectIndex: (index: number) => void;
}

export function OutlineTriggerPopover({
  activeTrigger,
  filteredTriggerItems,
  triggerIndex,
  kindLabels,
  docsByKey,
  onHoverIndex,
  onSelectIndex,
}: OutlineTriggerPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const clampedIdx = Math.min(triggerIndex, Math.max(0, filteredTriggerItems.length - 1));
  const hoveredItem = filteredTriggerItems[clampedIdx];
  const hoveredDoc =
    hoveredItem && (hoveredItem.type === "at-doc" || hoveredItem.type === "wikilink")
      ? docsByKey?.get(hoveredItem.doc.id.toLowerCase()) ?? hoveredItem.doc
      : undefined;

  return (
    <FloatingTriggerMenu
      anchorRect={toDomRect(activeTrigger.coords)}
      className={hoveredDoc ? undefined : "w-72"}
      dataSlot="outline-trigger-menu"
      emptyState={
        <div className="px-2.5 py-2 text-xs text-muted-foreground">
          {activeTrigger.kind === "wikilink" || activeTrigger.kind === "at"
            ? t("outline.noMatchingDocs")
            : activeTrigger.kind === "blockref"
              ? t("outline.blockRefMenuEmpty")
              : activeTrigger.kind === "tag"
                ? t("outline.tagMenuEmpty", { tag: activeTrigger.query })
                : t("outline.noMatchingDocs")}
        </div>
      }
      isEmpty={filteredTriggerItems.length === 0}
      listClassName="max-h-72 p-1.5"
      preview={hoveredDoc ? <DocumentHoverPreviewCard compact doc={hoveredDoc} /> : undefined}
      role="listbox"
      selectedIndex={triggerIndex}
    >
      {filteredTriggerItems.map((item, idx) => {
          const highlighted = idx === Math.min(triggerIndex, filteredTriggerItems.length - 1);
          if (item.type === "at-date") {
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                )}
                data-active={highlighted ? "true" : undefined}
                key={item.id}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectIndex(idx);
                }}
                type="button"
              >
                <span className="flex items-center gap-2 font-medium text-foreground">
                  <CalendarIcon className="size-3.5 text-muted-foreground" />
                  <span>{item.label}</span>
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {item.isoDate}
                </span>
              </button>
            );
          }
          if (item.type === "at-ade") {
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                )}
                data-active={highlighted ? "true" : undefined}
                key="at-ade"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectIndex(idx);
                }}
                type="button"
              >
                <AtSignIcon className="size-3.5 text-primary" />
                <span className="font-medium text-foreground">{t("editor.atBindAdeLabel")}</span>
              </button>
            );
          }
          if (item.type === "at-doc") {
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                )}
                data-active={highlighted ? "true" : undefined}
                key={`at-${item.doc.id}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectIndex(idx);
                }}
                onMouseEnter={() => onHoverIndex?.(idx)}
                type="button"
              >
                <span className="truncate font-medium text-foreground">{item.doc.title}</span>
                <Badge size="sm" variant="outline">
                  {kindLabels[item.doc.kind]}
                </Badge>
              </button>
            );
          }
          if (item.type === "slash") {
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                )}
                data-active={highlighted ? "true" : undefined}
                key={item.cmd.id}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectIndex(idx);
                }}
                type="button"
              >
                <span className="mt-0.5 shrink-0 text-muted-foreground">{item.cmd.icon}</span>
                <span className="flex flex-col">
                  <span className="font-medium text-foreground">{item.cmd.label}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {item.cmd.description}
                  </span>
                </span>
              </button>
            );
          }
          if (item.type === "wikilink") {
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                )}
                data-active={highlighted ? "true" : undefined}
                key={item.doc.id}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectIndex(idx);
                }}
                onMouseEnter={() => onHoverIndex?.(idx)}
                type="button"
              >
                <span className="truncate font-medium text-foreground">{item.doc.title}</span>
                <Badge size="sm" variant="outline">
                  {kindLabels[item.doc.kind]}
                </Badge>
              </button>
            );
          }
          if (item.type === "blockref") {
            return (
              <button
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
                  highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                )}
                data-active={highlighted ? "true" : undefined}
                key={item.node.id}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelectIndex(idx);
                }}
                type="button"
              >
                <span className="truncate font-medium text-foreground">
                  {item.node.contentText || item.node.contentMarkdown || t("common.untitled")}
                </span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                  {item.node.id.slice(0, 10)}
                </span>
              </button>
            );
          }
          return (
            <button
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
                highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
              )}
              data-active={highlighted ? "true" : undefined}
              key={item.tag}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectIndex(idx);
              }}
              type="button"
            >
              <span className="inline-flex items-center gap-1 rounded-sm border border-border bg-muted/70 px-1.5 py-0.5 text-xs font-medium text-foreground/85">
                <HashtagIcon className="size-3 text-muted-foreground" />
                {item.tag}
              </span>
            </button>
          );
        })}
    </FloatingTriggerMenu>
  );
}
