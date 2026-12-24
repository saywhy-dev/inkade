"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, isSemanticHue, TagPill } from "@inkade/ui";
import { AtSignIcon, CalendarIcon } from "@inkade/ui/icons";
import type React from "react";
import type { TagColorResolver } from "../../core/editor-surface-context.tsx";
import { FloatingTriggerMenu, toDomRect } from "../../core/FloatingTriggerMenu.tsx";
import { lookupDocByKey } from "../../core/doc-lookup-utils.ts";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import type {
  ActiveTrigger,
  ActiveTriggerKind,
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
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onHoverIndex?: ((index: number) => void) | undefined;
  readonly onSelectIndex: (index: number) => void;
}

const TRIGGER_EMPTY_KEY_MAP: Readonly<
  Record<
    ActiveTriggerKind,
    "outline.noMatchingDocs" | "outline.blockRefMenuEmpty" | "outline.tagMenuEmpty"
  >
> = {
  wikilink: "outline.noMatchingDocs",
  at: "outline.noMatchingDocs",
  slash: "outline.noMatchingDocs",
  blockref: "outline.blockRefMenuEmpty",
  tag: "outline.tagMenuEmpty",
};

function TriggerOptionRow({
  highlighted,
  index,
  className,
  onHoverIndex,
  onSelectIndex,
  children,
}: {
  readonly highlighted: boolean;
  readonly index: number;
  readonly className?: string | undefined;
  readonly onHoverIndex?: ((index: number) => void) | undefined;
  readonly onSelectIndex: (index: number) => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      aria-selected={highlighted}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors",
        highlighted ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
        className,
      )}
      data-active={highlighted ? "true" : undefined}
      onMouseDown={(e) => {
        e.preventDefault();
        onSelectIndex(index);
      }}
      onMouseEnter={onHoverIndex ? () => onHoverIndex(index) : undefined}
      role="option"
      type="button"
    >
      {children}
    </button>
  );
}

export function OutlineTriggerPopover({
  activeTrigger,
  filteredTriggerItems,
  triggerIndex,
  kindLabels,
  docsByKey,
  resolveTagColor,
  onHoverIndex,
  onSelectIndex,
}: OutlineTriggerPopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const clampedIdx = Math.min(triggerIndex, Math.max(0, filteredTriggerItems.length - 1));
  const hoveredItem = filteredTriggerItems[clampedIdx];
  const hoveredDoc =
    hoveredItem && (hoveredItem.type === "at-doc" || hoveredItem.type === "wikilink")
      ? lookupDocByKey(docsByKey, hoveredItem.doc.id) ?? hoveredItem.doc
      : undefined;

  const emptyMessage =
    activeTrigger.kind === "tag"
      ? t("outline.tagMenuEmpty", { tag: activeTrigger.query })
      : t(TRIGGER_EMPTY_KEY_MAP[activeTrigger.kind]);

  return (
    <FloatingTriggerMenu
      anchorRect={toDomRect(activeTrigger.coords)}
      className={hoveredDoc ? undefined : "w-72"}
      dataSlot="outline-trigger-menu"
      emptyState={
        <div className="px-2.5 py-2 text-xs text-muted-foreground">{emptyMessage}</div>
      }
      isEmpty={filteredTriggerItems.length === 0}
      listClassName="max-h-72 p-1.5"
      preview={
        hoveredDoc ? (
          <DocumentHoverPreviewCard
            compact
            doc={hoveredDoc}
            resolveTagColor={resolveTagColor}
          />
        ) : undefined
      }
      role="listbox"
      selectedIndex={triggerIndex}
    >
      {filteredTriggerItems.map((item, idx) => {
        const highlighted = idx === clampedIdx;

        if (item.type === "at-date") {
          return (
            <TriggerOptionRow
              className="justify-between"
              highlighted={highlighted}
              index={idx}
              key={item.id}
              onHoverIndex={onHoverIndex}
              onSelectIndex={onSelectIndex}
            >
              <span className="flex items-center gap-2 font-medium text-foreground">
                <CalendarIcon className="size-3.5 text-muted-foreground" />
                <span>{item.label}</span>
              </span>
              <span className="font-mono text-[11px] text-muted-foreground">{item.isoDate}</span>
            </TriggerOptionRow>
          );
        }

        if (item.type === "at-ade") {
          return (
            <TriggerOptionRow
              highlighted={highlighted}
              index={idx}
              key="at-ade"
              onHoverIndex={onHoverIndex}
              onSelectIndex={onSelectIndex}
            >
              <AtSignIcon className="size-3.5 text-primary" />
              <span className="font-medium text-foreground">{t("editor.atBindAdeLabel")}</span>
            </TriggerOptionRow>
          );
        }

        if (item.type === "at-doc" || item.type === "wikilink") {
          return (
            <TriggerOptionRow
              className="justify-between"
              highlighted={highlighted}
              index={idx}
              key={item.type === "at-doc" ? `at-${item.doc.id}` : item.doc.id}
              onHoverIndex={onHoverIndex}
              onSelectIndex={onSelectIndex}
            >
              <span className="truncate font-medium text-foreground">{item.doc.title}</span>
              <Badge size="sm" variant="outline">
                {kindLabels[item.doc.kind]}
              </Badge>
            </TriggerOptionRow>
          );
        }

        if (item.type === "slash") {
          return (
            <TriggerOptionRow
              className="items-start"
              highlighted={highlighted}
              index={idx}
              key={item.cmd.id}
              onHoverIndex={onHoverIndex}
              onSelectIndex={onSelectIndex}
            >
              <span className="mt-0.5 shrink-0 text-muted-foreground">{item.cmd.icon}</span>
              <span className="flex flex-col">
                <span className="font-medium text-foreground">{item.cmd.label}</span>
                <span className="text-[11px] text-muted-foreground">{item.cmd.description}</span>
              </span>
            </TriggerOptionRow>
          );
        }

        if (item.type === "blockref") {
          return (
            <TriggerOptionRow
              className="justify-between"
              highlighted={highlighted}
              index={idx}
              key={item.node.id}
              onHoverIndex={onHoverIndex}
              onSelectIndex={onSelectIndex}
            >
              <span className="truncate font-medium text-foreground">
                {item.node.contentText || item.node.contentMarkdown || t("common.untitled")}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {item.node.id.slice(0, 10)}
              </span>
            </TriggerOptionRow>
          );
        }

        const rawTagColor = resolveTagColor?.(item.tag);
        return (
          <TriggerOptionRow
            highlighted={highlighted}
            index={idx}
            key={item.tag}
            onHoverIndex={onHoverIndex}
            onSelectIndex={onSelectIndex}
          >
            <TagPill
              color={isSemanticHue(rawTagColor) ? rawTagColor : undefined}
              size="xs"
              tag={item.tag}
            />
          </TriggerOptionRow>
        );
      })}
    </FloatingTriggerMenu>
  );
}
