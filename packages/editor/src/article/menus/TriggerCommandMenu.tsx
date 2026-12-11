"use client";

import type { DocumentKind, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, DocumentKindIcon, GlideHighlight } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { CalendarIcon, HashtagIcon, PlusIcon, RestartIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatDocumentKindLabel } from "../../core/document-kind-labels.ts";
import {
  useEditorSurface,
  type EditorWorkspaceDocSummary,
} from "../../core/editor-surface-context.tsx";
import { FloatingTriggerMenu, toDomRect } from "../../core/FloatingTriggerMenu.tsx";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import type { SlashCommandCategory, TriggerCandidate, TriggerMatch } from "../types.ts";

export interface TriggerCommandMenuProps {
  readonly editor: Editor;
  readonly triggerMatch: TriggerMatch;
  readonly items: readonly TriggerCandidate[];
  readonly selectedIdx: number;
  readonly creatingMentionDoc: boolean;
  readonly kindLabels?: Readonly<Record<DocumentKind, string>> | undefined;
  readonly workspaceDocs?: readonly EditorWorkspaceDocSummary[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly onSelectIndex: (index: number) => void;
  readonly onHoverIndex: (index: number) => void;
}

const ITEM_BUTTON_BASE =
  "relative z-10 flex cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors";
const SLASH_ITEM_BUTTON_BASE =
  "relative z-10 flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1 text-left text-xs transition-colors";

function itemStateClass(active: boolean): string {
  return active
    ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
    : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent";
}

export function TriggerCommandMenu({
  editor,
  triggerMatch,
  items,
  selectedIdx,
  creatingMentionDoc,
  kindLabels,
  workspaceDocs: explicitWorkspaceDocs,
  spaces: explicitSpaces,
  onSelectIndex,
  onHoverIndex,
}: TriggerCommandMenuProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const surface = useEditorSurface();
  const workspaceDocs = explicitWorkspaceDocs ?? surface.workspaceDocs;
  const spaces = explicitSpaces ?? surface.spaces;
  const [pointerHoveredIdx, setPointerHoveredIdx] = useState<number | null>(null);

  const resolveKindLabel = (kind: DocumentKind): string =>
    kindLabels?.[kind] ?? formatDocumentKindLabel(kind, t);

  const anchorRect = useMemo<DOMRect | null>(() => {
    try {
      const pos = Math.min(triggerMatch.rangeTo, editor.state.doc.content.size);
      return toDomRect(editor.view.coordsAtPos(pos));
    } catch {
      // intentional-fallback: best-effort operation failed; use safe fallback value
      return toDomRect({ left: 120, top: 120, width: 1, height: 18 });
    }
  }, [editor, triggerMatch.rangeTo]);

  const scrollResetKey = useMemo(
    () => `${triggerMatch.kind}:${triggerMatch.query}:${items.map((entry) => entry.id).join(",")}`,
    [items, triggerMatch.kind, triggerMatch.query],
  );

  useEffect(() => {
    setPointerHoveredIdx(null);
  }, [scrollResetKey]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setPointerHoveredIdx(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, []);

  const categoryLabels: Readonly<Record<SlashCommandCategory, string>> = {
    basic: t("editor.slashGroupBasic"),
    media: t("editor.slashGroupMedia"),
    layout: t("editor.slashGroupLayout"),
    knowledge: t("editor.slashGroupKnowledge"),
  };

  const clampedSelected = Math.min(selectedIdx, Math.max(0, items.length - 1));
  const selectedItem = items[clampedSelected];
  const previewDocId =
    selectedItem?.triggerKind === "wikilink" || selectedItem?.triggerKind === "mention-doc"
      ? selectedItem.id
      : undefined;
  const previewDoc = useMemo(
    () => (previewDocId ? workspaceDocs.find((d) => d.id === previewDocId) : undefined),
    [previewDocId, workspaceDocs],
  );
  const previewSpace = useMemo(
    () => (previewDoc?.spaceId ? spaces.find((s) => s.id === previewDoc.spaceId) : undefined),
    [previewDoc?.spaceId, spaces],
  );

  const indexedItems = items.map((item, idx) => ({ item, idx }));
  const isSlashMode = triggerMatch.kind === "slash";
  const isMentionMode = triggerMatch.kind === "mention";
  const scrollableEntries = isMentionMode
    ? indexedItems.filter(
        ({ item }) => item.triggerKind === "mention-doc" || item.triggerKind === "mention-date",
      )
    : indexedItems;
  const stickyMentionActions = isMentionMode
    ? indexedItems.filter(
        (entry): entry is {
          readonly item: Extract<
            TriggerCandidate,
            { readonly triggerKind: "mention-create-doc" | "mention-bind-ade" }
          >;
          readonly idx: number;
        } =>
          entry.item.triggerKind === "mention-create-doc" ||
          entry.item.triggerKind === "mention-bind-ade",
      )
    : [];

  const handleRowHover = (idx: number): void => {
    setPointerHoveredIdx(idx);
    onHoverIndex(idx);
  };

  const renderMentionActionRow = (
    mentionItem: Extract<
      TriggerCandidate,
      { readonly triggerKind: "mention-create-doc" | "mention-bind-ade" }
    >,
    idx: number,
  ): React.ReactElement => {
    const active = idx === clampedSelected;
    const isBindAde = mentionItem.triggerKind === "mention-bind-ade";
    const actionLabel = isBindAde
      ? t("editor.mentionBindAde")
      : mentionItem.docKind === "article"
        ? t("editor.mentionCreateArticle")
        : t("editor.mentionCreateOutline");
    const actionDesc = isBindAde
      ? t("editor.mentionBindAdeDesc")
      : mentionItem.docKind === "article"
        ? t("editor.mentionCreateArticleDesc", { title: mentionItem.title })
        : t("editor.mentionCreateOutlineDesc", { title: mentionItem.title });

    return (
      <button
        className={cn(
          ITEM_BUTTON_BASE,
          "w-full",
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
          creatingMentionDoc && "opacity-60",
        )}
        data-active={active ? "true" : undefined}
        data-highlighted={active ? "" : undefined}
        disabled={creatingMentionDoc}
        key={mentionItem.id}
        onClick={() => onSelectIndex(idx)}
        onMouseEnter={() => handleRowHover(idx)}
        type="button"
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md border bg-background">
          {creatingMentionDoc && !isBindAde ? (
            <RestartIcon className="size-3.5 animate-spin text-primary" />
          ) : isBindAde ? (
            <SparklesIcon className="size-3.5 text-primary" />
          ) : (
            <PlusIcon className="size-3.5 text-primary" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {creatingMentionDoc && !isBindAde ? t("editor.mentionCreating") : actionLabel}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">{actionDesc}</p>
        </div>
      </button>
    );
  };

  return (
    <FloatingTriggerMenu
      anchorRect={anchorRect}
      autoScrollActive={pointerHoveredIdx !== clampedSelected}
      className={previewDoc ? undefined : "w-80"}
      contextElement={editor.isDestroyed ? null : editor.view.dom}
      dataSlot="trigger-command-menu"
      emptyState={
        <div className="px-2.5 py-4 text-center text-xs text-muted-foreground">
          {isSlashMode
            ? t("editor.slashNoResults")
            : triggerMatch.kind === "wikilink" || isMentionMode
              ? t("editor.noMatchingDocs")
              : t("editor.noMatchingBlockRefs")}
        </div>
      }
      fadeBottom={isSlashMode}
      footer={
        isMentionMode && stickyMentionActions.length > 0 ? (
          <div
            className="flex shrink-0 flex-col gap-0.5 border-t border-border/60 bg-popover p-1"
            data-slot="mention-quick-actions"
          >
            <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t("editor.mentionQuickActionsLabel")}
            </div>
            {stickyMentionActions.map(({ item, idx }) => renderMentionActionRow(item, idx))}
          </div>
        ) : undefined
      }
      header={
        <div className="flex shrink-0 items-center justify-between border-b border-border/50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/85">
          <span>
            {isSlashMode
              ? t("editor.slashMenuTitle")
              : triggerMatch.kind === "wikilink"
                ? t("editor.insertWikilink")
                : isMentionMode
                  ? t("editor.mentionMenuTitle")
                  : t("editor.blockRefTitle")}
          </span>
          {triggerMatch.query ? (
            <span className="max-w-28 truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] normal-case text-foreground">
              {triggerMatch.query}
            </span>
          ) : null}
        </div>
      }
      isEmpty={scrollableEntries.length === 0}
      listClassName={isSlashMode ? "max-h-[min(380px,56vh)]" : undefined}
      portal
      preview={
        previewDoc ? (
          <DocumentHoverPreviewCard compact doc={previewDoc} space={previewSpace} />
        ) : undefined
      }
      scrollResetKey={scrollResetKey}
      selectedIndex={clampedSelected}
      testId="editor-trigger-menu"
    >
      <GlideHighlight
        className={cn("flex flex-col", isSlashMode ? "gap-0" : "gap-0.5")}
        highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
        mode="highlighted"
      >
        {scrollableEntries.map(({ item, idx }, listPos) => {
          const active = idx === clampedSelected;
          switch (item.triggerKind) {
            case "slash": {
              const prev = listPos > 0 ? scrollableEntries[listPos - 1]?.item : null;
              const prevCategory = prev?.triggerKind === "slash" ? prev.category : null;
              const showCategory = prevCategory !== item.category;
              return (
                <div className="flex flex-col" key={item.id}>
                  {showCategory ? (
                    <div
                      className={cn(
                        "px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/75",
                        listPos > 0 && "mt-1 border-t border-border/45 pt-1.5",
                      )}
                    >
                      {categoryLabels[item.category]}
                    </div>
                  ) : null}
                  <button
                    className={cn(SLASH_ITEM_BUTTON_BASE, itemStateClass(active))}
                    data-active={active ? "true" : undefined}
                    data-highlighted={active ? "" : undefined}
                    onClick={() => onSelectIndex(idx)}
                    onMouseEnter={() => handleRowHover(idx)}
                    type="button"
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                      {item.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {item.label}
                    </span>
                    {item.shortcut ? (
                      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground/55">
                        {item.shortcut}
                      </span>
                    ) : null}
                  </button>
                </div>
              );
            }

            case "wikilink":
              return (
                <button
                  className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
                  data-active={active ? "true" : undefined}
                  data-highlighted={active ? "" : undefined}
                  key={item.id}
                  onClick={() => onSelectIndex(idx)}
                  onMouseEnter={() => handleRowHover(idx)}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <DocumentKindIcon kind={item.kind} size="xs" />
                    <span className="truncate">{item.title}</span>
                  </span>
                  <Badge size="sm" variant="outline">
                    {resolveKindLabel(item.kind)}
                  </Badge>
                </button>
              );

            case "mention-date":
              return (
                <button
                  className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
                  data-active={active ? "true" : undefined}
                  data-highlighted={active ? "" : undefined}
                  key={`mention-date-${item.id}`}
                  onClick={() => onSelectIndex(idx)}
                  onMouseEnter={() => handleRowHover(idx)}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <CalendarIcon className="size-3.5 shrink-0 text-primary" />
                    <span className="truncate font-medium">{item.label}</span>
                  </span>
                  <Badge className="shrink-0 font-mono text-[10px]" size="sm" variant="outline">
                    {item.isoDate}
                  </Badge>
                </button>
              );

            case "mention-doc":
              return (
                <button
                  className={cn(ITEM_BUTTON_BASE, "justify-between", itemStateClass(active))}
                  data-active={active ? "true" : undefined}
                  data-highlighted={active ? "" : undefined}
                  key={`mention-doc-${item.id}`}
                  onClick={() => onSelectIndex(idx)}
                  onMouseEnter={() => handleRowHover(idx)}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <DocumentKindIcon kind={item.docKind} size="xs" />
                    <span className="truncate">{item.title}</span>
                  </span>
                  <Badge size="sm" variant="outline">
                    {resolveKindLabel(item.docKind)}
                  </Badge>
                </button>
              );

            case "blockref":
              return (
                <button
                  className={cn(ITEM_BUTTON_BASE, itemStateClass(active))}
                  data-active={active ? "true" : undefined}
                  data-highlighted={active ? "" : undefined}
                  key={item.id}
                  onClick={() => onSelectIndex(idx)}
                  onMouseEnter={() => handleRowHover(idx)}
                  type="button"
                >
                  <HashtagIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{item.display}</span>
                </button>
              );

            case "mention-create-doc":
            case "mention-bind-ade":
              return null;
          }
        })}
      </GlideHighlight>
    </FloatingTriggerMenu>
  );
}
