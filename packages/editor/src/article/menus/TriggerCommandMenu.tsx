"use client";

import type { DocumentKind, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, DocumentKindIcon, GlideHighlight, Kbd } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { HashtagIcon } from "@solar-icons/react/linear/hashtag";
import { RestartIcon } from "@solar-icons/react/linear/restart";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { useMemo } from "react";
import { FloatingTriggerMenu, toDomRect } from "../../core/FloatingTriggerMenu.tsx";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import { useEditorSurface, type EditorWorkspaceDocSummary } from "../context.tsx";
import type {
  MentionDocumentCandidate,
  SlashCommandCategory,
  SlashCommandItem,
  TriggerMatch,
} from "../types.ts";

export type MentionTriggerItem =
  | {
      readonly itemKind: "doc";
      readonly id: string;
      readonly title: string;
      readonly docKind: DocumentKind;
    }
  | {
      readonly itemKind: "date";
      readonly id: string;
      readonly label: string;
      readonly description: string;
      readonly isoDate: string;
      readonly keywords: string;
    }
  | {
      readonly itemKind: "create-doc";
      readonly id: "create-article" | "create-outline";
      readonly docKind: "article" | "outline";
      readonly title: string;
    }
  | {
      readonly itemKind: "bind-ade";
      readonly id: "bind-ade";
      readonly query: string;
    };

export interface BlockRefTriggerItem {
  readonly id: string;
  readonly label: string;
  readonly display: string;
}

export type ActiveTriggerItem =
  | SlashCommandItem
  | MentionDocumentCandidate
  | MentionTriggerItem
  | BlockRefTriggerItem;

export interface TriggerCommandMenuProps {
  readonly editor: Editor;
  readonly triggerMatch: TriggerMatch;
  readonly items: readonly ActiveTriggerItem[];
  readonly selectedIdx: number;
  readonly creatingMentionDoc: boolean;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly workspaceDocs?: readonly EditorWorkspaceDocSummary[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly onSelectIndex: (index: number) => void;
  readonly onHoverIndex: (index: number) => void;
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

  const anchorRect = useMemo<DOMRect | null>(() => {
    try {
      const pos = Math.min(triggerMatch.rangeTo, editor.state.doc.content.size);
      const c = editor.view.coordsAtPos(pos);
      return toDomRect(c);
    } catch {
      return toDomRect({ left: 120, top: 120, width: 1, height: 18 });
    }
  }, [editor, triggerMatch.rangeTo]);

  const categoryLabels: Readonly<Record<SlashCommandCategory, string>> = {
    basic: t("editor.slashGroupBasic"),
    media: t("editor.slashGroupMedia"),
    layout: t("editor.slashGroupLayout"),
    knowledge: t("editor.slashGroupKnowledge"),
  };

  const clampedSelected = Math.min(selectedIdx, Math.max(0, items.length - 1));
  const selectedItem = items[clampedSelected];
  const previewDocId =
    triggerMatch.kind === "wikilink" && selectedItem
      ? (selectedItem as MentionDocumentCandidate).id
      : triggerMatch.kind === "mention" &&
          selectedItem &&
          (selectedItem as MentionTriggerItem).itemKind === "doc"
        ? (selectedItem as Extract<MentionTriggerItem, { itemKind: "doc" }>).id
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
  const isMentionMode = triggerMatch.kind === "mention";
  const scrollableMentionEntries = isMentionMode
    ? indexedItems.filter(({ item }) => {
        const m = item as MentionTriggerItem;
        return m.itemKind === "doc" || m.itemKind === "date";
      })
    : indexedItems;
  const stickyMentionActions = isMentionMode
    ? indexedItems.filter(({ item }) => {
        const m = item as MentionTriggerItem;
        return m.itemKind === "create-doc" || m.itemKind === "bind-ade";
      })
    : [];

  const renderMentionActionRow = ({
    mentionItem,
    idx,
  }: {
    mentionItem: Extract<MentionTriggerItem, { itemKind: "create-doc" | "bind-ade" }>;
    idx: number;
  }): React.ReactElement => {
    const active = idx === clampedSelected;
    const actionLabel =
      mentionItem.itemKind === "bind-ade"
        ? t("editor.mentionBindAde")
        : mentionItem.docKind === "article"
          ? t("editor.mentionCreateArticle")
          : t("editor.mentionCreateOutline");
    const actionDesc =
      mentionItem.itemKind === "bind-ade"
        ? t("editor.mentionBindAdeDesc")
        : mentionItem.docKind === "article"
          ? t("editor.mentionCreateArticleDesc", { title: mentionItem.title })
          : t("editor.mentionCreateOutlineDesc", { title: mentionItem.title });

    return (
      <button
        className={cn(
          "relative z-10 flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
          creatingMentionDoc && "opacity-60",
        )}
        data-active={active ? "true" : undefined}
        data-highlighted={active ? "" : undefined}
        disabled={creatingMentionDoc}
        key={mentionItem.id}
        onClick={() => onSelectIndex(idx)}
        onMouseEnter={() => onHoverIndex(idx)}
        type="button"
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md border bg-background">
          {creatingMentionDoc && mentionItem.itemKind === "create-doc" ? (
            <RestartIcon className="size-3.5 animate-spin text-primary" />
          ) : mentionItem.itemKind === "bind-ade" ? (
            <SparklesIcon className="size-3.5 text-primary" />
          ) : (
            <AddIcon className="size-3.5 text-primary" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {creatingMentionDoc && mentionItem.itemKind === "create-doc"
              ? t("editor.mentionCreating")
              : actionLabel}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">{actionDesc}</p>
        </div>
      </button>
    );
  };

  return (
    <FloatingTriggerMenu
      anchorRect={anchorRect}
      className={previewDoc ? undefined : "w-80"}
      contextElement={editor.isDestroyed ? null : editor.view.dom}
      dataSlot="trigger-command-menu"
      preview={
        previewDoc ? (
          <DocumentHoverPreviewCard compact doc={previewDoc} space={previewSpace} />
        ) : undefined
      }
      emptyState={
        <div className="px-2.5 py-4 text-center text-xs text-muted-foreground">
          {triggerMatch.kind === "slash"
            ? t("editor.slashNoResults")
            : triggerMatch.kind === "wikilink" || triggerMatch.kind === "mention"
              ? t("editor.noMatchingDocs")
              : t("editor.noMatchingBlockRefs")}
        </div>
      }
      footer={
        <>
          {isMentionMode && stickyMentionActions.length > 0 && (
            <div
              className="flex shrink-0 flex-col gap-0.5 border-t border-border/60 bg-popover p-1"
              data-slot="mention-quick-actions"
            >
              <div className="px-2 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {t("editor.mentionQuickActionsLabel")}
              </div>
              {stickyMentionActions.map(({ item, idx }) =>
                renderMentionActionRow({
                  mentionItem: item as Extract<MentionTriggerItem, { itemKind: "create-doc" | "bind-ade" }>,
                  idx,
                }),
              )}
            </div>
          )}

          {/* Capacities / RemNote-style Keyboard Legend Footer */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/35 px-3 py-1.5 text-[10px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Kbd className="text-[10px]">↑↓</Kbd>
              <span>{t("editor.slashLegendNavigate")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd className="text-[10px]">↵</Kbd>
              <span>{t("editor.slashLegendSelect")}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd className="text-[10px]">Esc</Kbd>
              <span>{t("editor.slashLegendClose")}</span>
            </span>
          </div>
        </>
      }
      header={
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          <span>
            {triggerMatch.kind === "slash"
              ? t("editor.slashMenuTitle")
              : triggerMatch.kind === "wikilink"
                ? t("editor.insertWikilink")
                : triggerMatch.kind === "mention"
                  ? t("editor.mentionMenuTitle")
                  : t("editor.blockRefTitle")}
          </span>
          {triggerMatch.query && (
            <span className="max-w-28 truncate rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10px] normal-case text-foreground">
              {triggerMatch.query}
            </span>
          )}
        </div>
      }
      isEmpty={scrollableMentionEntries.length === 0}
      portal
      selectedIndex={selectedIdx}
      testId="editor-trigger-menu"
    >
      <GlideHighlight
        className="flex flex-col gap-0.5"
        highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
        mode="highlighted"
      >
        {scrollableMentionEntries.map(({ item, idx }, listPos) => {
              const active = idx === clampedSelected;

              if (triggerMatch.kind === "slash") {
                const cmd = item as SlashCommandItem;
                const prevCmd =
                  listPos > 0 ? (scrollableMentionEntries[listPos - 1]?.item as SlashCommandItem) : null;
                const showCategory = !prevCmd || prevCmd.category !== cmd.category;
                return (
                  <div className="flex flex-col gap-0.5" key={cmd.id}>
                    {showCategory && (
                      <div
                        className={cn(
                          "px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/85",
                          listPos > 0 && "mt-1 border-t border-border/50 pt-2",
                        )}
                      >
                        {categoryLabels[cmd.category]}
                      </div>
                    )}
                    <button
                      className={cn(
                        "relative z-10 flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                        active
                          ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
                          : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                      )}
                      data-active={active ? "true" : undefined}
                      data-highlighted={active ? "" : undefined}
                      onClick={() => onSelectIndex(idx)}
                      onMouseEnter={() => onHoverIndex(idx)}
                      type="button"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-background text-foreground/85">
                        {cmd.icon}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-foreground">{cmd.label}</p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {cmd.description}
                        </p>
                      </div>
                      {cmd.shortcut && (
                        <Kbd className="shrink-0 text-[10px]">{cmd.shortcut}</Kbd>
                      )}
                    </button>
                  </div>
                );
              }

              if (triggerMatch.kind === "wikilink") {
                const d = item as MentionDocumentCandidate;
                return (
                  <button
                    className={cn(
                      "relative z-10 flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                      active
                        ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
                        : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                    )}
                    data-active={active ? "true" : undefined}
                    data-highlighted={active ? "" : undefined}
                    key={d.id}
                    onClick={() => onSelectIndex(idx)}
                    onMouseEnter={() => onHoverIndex(idx)}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <DocumentKindIcon kind={d.kind} size="xs" />
                      <span className="truncate">{d.title}</span>
                    </span>
                    <Badge size="sm" variant="outline">
                      {kindLabels[d.kind]}
                    </Badge>
                  </button>
                );
              }

              if (triggerMatch.kind === "mention") {
                const mentionItem = item as MentionTriggerItem;
                if (mentionItem.itemKind === "date") {
                  return (
                    <button
                      className={cn(
                        "relative z-10 flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                        active
                          ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
                          : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                      )}
                      data-active={active ? "true" : undefined}
                      data-highlighted={active ? "" : undefined}
                      key={`mention-date-${mentionItem.id}`}
                      onClick={() => onSelectIndex(idx)}
                      onMouseEnter={() => onHoverIndex(idx)}
                      type="button"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <CalendarIcon className="size-3.5 shrink-0 text-primary" />
                        <span className="truncate font-medium">{mentionItem.label}</span>
                      </span>
                      <Badge className="shrink-0 font-mono text-[10px]" size="sm" variant="outline">
                        {mentionItem.isoDate}
                      </Badge>
                    </button>
                  );
                }
                if (mentionItem.itemKind === "doc") {
                  return (
                    <button
                      className={cn(
                        "relative z-10 flex cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                        active
                          ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
                          : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                      )}
                      data-active={active ? "true" : undefined}
                      data-highlighted={active ? "" : undefined}
                      key={`mention-doc-${mentionItem.id}`}
                      onClick={() => onSelectIndex(idx)}
                      onMouseEnter={() => onHoverIndex(idx)}
                      type="button"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <DocumentKindIcon kind={mentionItem.docKind} size="xs" />
                        <span className="truncate">{mentionItem.title}</span>
                      </span>
                      <Badge size="sm" variant="outline">
                        {kindLabels[mentionItem.docKind]}
                      </Badge>
                    </button>
                  );
                }
                return null;
              }

              const refItem = item as BlockRefTriggerItem;
              return (
                <button
                  className={cn(
                    "relative z-10 flex cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors",
                    active
                      ? "bg-accent text-accent-foreground in-data-[glide-visible=true]:bg-transparent"
                      : "hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                  )}
                  data-active={active ? "true" : undefined}
                  data-highlighted={active ? "" : undefined}
                  key={refItem.id}
                  onClick={() => onSelectIndex(idx)}
                  onMouseEnter={() => onHoverIndex(idx)}
                  type="button"
                >
                  <HashtagIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{refItem.display}</span>
                </button>
              );
            })}
      </GlideHighlight>
    </FloatingTriggerMenu>
  );
}
