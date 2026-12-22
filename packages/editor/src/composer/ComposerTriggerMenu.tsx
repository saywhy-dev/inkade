"use client";

import { asDocumentId, resolveDocumentDisplayTitle, TRIGGER_KINDS } from "@inkade/core/pure";
import type { DocumentId, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, DocumentKindIcon, GlideHighlight, Heading1Icon, Kbd } from "@inkade/ui";
import {
  CalendarIcon,
  CheckSquareIcon,
  HighlighterIcon,
  QuoteIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { formatDocumentKindLabel } from "../core/document-kind-labels.ts";
import type { EditorPortalAnchor } from "../core/EditorPortal.tsx";
import type {
  EditorWorkspaceDocSummary,
  TagColorResolver,
} from "../core/editor-surface-context.tsx";
import { FloatingTriggerMenu } from "../core/FloatingTriggerMenu.tsx";
import type { TriggerMatch } from "../core/triggers/index.ts";
import { DocumentHoverPreviewCard } from "../render/DocumentHoverPreviewCard.tsx";
import type { ComposerTriggerItem } from "./useComposerTriggers.ts";

export interface ComposerTriggerMenuProps {
  readonly triggerMatch: TriggerMatch;
  readonly triggerItems: readonly ComposerTriggerItem[];
  readonly selectedIdx: number;
  readonly anchorRect: DOMRect | null;
  readonly anchorEl?: EditorPortalAnchor;
  readonly previewDoc: EditorWorkspaceDocSummary | null;
  readonly previewSpace?: Pick<Space, "id" | "name" | "color" | "icon"> | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
  readonly onOpenDocument?: ((docId: DocumentId, event?: React.MouseEvent) => void) | undefined;
  readonly onSelectIndex: (idx: number) => void;
  readonly onHoverIndex: (idx: number) => void;
}

export function ComposerTriggerMenu({
  triggerMatch,
  triggerItems,
  selectedIdx,
  anchorRect,
  anchorEl,
  previewDoc,
  previewSpace,
  resolveTagColor,
  onOpenDocument,
  onSelectIndex,
  onHoverIndex,
}: ComposerTriggerMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const untitledFallback = t("common.untitled");

  return (
    <FloatingTriggerMenu
      anchorRect={anchorRect}
      contextElement={anchorEl}
      emptyState={
        <div className="px-2.5 py-2 text-xs text-muted-foreground">
          {t("editor.composerMentionNoDocs")}
        </div>
      }
      header={
        <div className="flex items-center justify-between border-b border-border/60 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
          <span>
            {triggerMatch.kind === TRIGGER_KINDS.byKey.Slash
              ? t("editor.composerSlashPromptGroup")
              : t("editor.composerMentionDocGroup")}
          </span>
          <Kbd>
            {triggerMatch.kind === TRIGGER_KINDS.byKey.Slash
              ? "/"
              : triggerMatch.kind === TRIGGER_KINDS.byKey.Wikilink
                ? "[["
                : "@"}
          </Kbd>
        </div>
      }
      isEmpty={triggerItems.length === 0}
      open={triggerMatch.kind !== TRIGGER_KINDS.byKey.Slash || triggerItems.length > 0}
      portal
      preview={
        previewDoc ? (
          <DocumentHoverPreviewCard
            compact
            doc={previewDoc}
            onOpenDocument={
              onOpenDocument ? (id) => onOpenDocument(asDocumentId(id)) : undefined
            }
            resolveTagColor={resolveTagColor}
            space={previewSpace}
          />
        ) : undefined
      }
      selectedIndex={selectedIdx}
    >
      <GlideHighlight
        className="flex flex-col gap-0.5"
        highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
        mode="pointer"
      >
        {triggerItems.map((item, idx) => {
          const active = idx === selectedIdx;
          return (
            <button
              className={cn(
                "relative z-10 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                active ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/60",
              )}
              data-active={active ? "true" : undefined}
              data-glide-item
              key={item.id}
              onClick={() => onSelectIndex(idx)}
              onMouseEnter={() => onHoverIndex(idx)}
              type="button"
            >
              {item.triggerKind === "composer-doc" && (
                <>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <DocumentKindIcon className="shrink-0" kind={item.doc.kind} size="xs" />
                    <span className="truncate font-medium">
                      {resolveDocumentDisplayTitle(item.doc, untitledFallback)}
                    </span>
                  </span>
                  <Badge className="shrink-0" size="sm" variant="secondary">
                    {formatDocumentKindLabel(item.doc.kind, t)}
                  </Badge>
                </>
              )}
              {item.triggerKind === "composer-date" && (
                <>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <CalendarIcon className="size-3.5 shrink-0 text-primary" />
                    <span className="truncate font-medium">{item.label}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                    {item.isoDate}
                  </span>
                </>
              )}
              {item.triggerKind === "composer-slash-snippet" && (
                <span className="flex min-w-0 items-center gap-1.5">
                  <SparklesIcon className="size-3.5 shrink-0 text-primary" />
                  <span className="truncate font-medium">{item.label}</span>
                </span>
              )}
              {item.triggerKind === "composer-slash-block" && (
                <>
                  <span className="flex min-w-0 items-center gap-1.5">
                    {item.id === "todo" && <CheckSquareIcon className="size-3.5 shrink-0" />}
                    {item.id === "h2" && <Heading1Icon className="size-3.5 shrink-0" />}
                    {item.id === "quote" && <QuoteIcon className="size-3.5 shrink-0" />}
                    {item.id === "highlight" && <HighlighterIcon className="size-3.5 shrink-0" />}
                    <span className="truncate font-medium">{item.label}</span>
                  </span>
                  <Kbd>{item.shortcut}</Kbd>
                </>
              )}
            </button>
          );
        })}
      </GlideHighlight>
    </FloatingTriggerMenu>
  );
}
