"use client";

import type { DocumentKind, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, GlideHighlight, isImeEvent } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatDocumentKindLabel } from "../../core/document-kind-labels.ts";
import {
  useEditorSurface,
  type EditorWorkspaceDocSummary,
  type TagColorResolver,
} from "../../core/editor-surface-context.tsx";
import { FloatingTriggerMenu, toDomRect } from "../../core/FloatingTriggerMenu.tsx";
import { DocumentHoverPreviewCard } from "../../render/DocumentHoverPreviewCard.tsx";
import type { SlashCommandCategory, TriggerCandidate, TriggerMatch } from "../types.ts";
import { TriggerMentionActionRow, TriggerScrollableRow } from "./trigger-menu-row.tsx";
import { TRIGGER_KINDS } from "@inkade/core/pure";

export interface TriggerCommandMenuProps {
  readonly editor: Editor;
  readonly triggerMatch: TriggerMatch;
  readonly items: readonly TriggerCandidate[];
  readonly selectedIdx: number;
  readonly creatingMentionDoc: boolean;
  readonly kindLabels?: Readonly<Record<DocumentKind, string>> | undefined;
  readonly workspaceDocs?: readonly EditorWorkspaceDocSummary[] | undefined;
  readonly spaces?: readonly Pick<Space, "id" | "name" | "color" | "icon">[] | undefined;
  readonly resolveTagColor?: TagColorResolver | undefined;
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
  resolveTagColor: explicitResolveTagColor,
  onSelectIndex,
  onHoverIndex,
}: TriggerCommandMenuProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const surface = useEditorSurface();
  const workspaceDocs = explicitWorkspaceDocs ?? surface.workspaceDocs;
  const spaces = explicitSpaces ?? surface.spaces;
  const resolveTagColor = explicitResolveTagColor ?? surface.resolveTagColor;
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
      if (isImeEvent(event)) return;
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
  const isSlashMode = triggerMatch.kind === TRIGGER_KINDS.byKey.Slash;
  const isMentionMode = triggerMatch.kind === TRIGGER_KINDS.byKey.Mention;
  const scrollableEntries = isMentionMode
    ? indexedItems.filter(
        ({ item }) =>
          item.triggerKind === "mention-agent" ||
          item.triggerKind === "mention-doc" ||
          item.triggerKind === "mention-date",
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
            : triggerMatch.kind === TRIGGER_KINDS.byKey.Wikilink || isMentionMode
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
            {stickyMentionActions.map(({ item, idx }) => (
              <TriggerMentionActionRow
                active={idx === clampedSelected}
                creatingMentionDoc={creatingMentionDoc}
                idx={idx}
                key={item.id}
                mentionItem={item}
                onHoverIndex={handleRowHover}
                onSelectIndex={onSelectIndex}
              />
            ))}
          </div>
        ) : undefined
      }
      header={
        <div className="flex shrink-0 items-center justify-between border-b border-border/50 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/85">
          <span>
            {isSlashMode
              ? t("editor.slashMenuTitle")
              : triggerMatch.kind === TRIGGER_KINDS.byKey.Wikilink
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
      listClassName={isSlashMode ? "max-h-[min(460px,62vh)]" : undefined}
      portal
      preview={
        previewDoc ? (
          <DocumentHoverPreviewCard
            compact
            doc={previewDoc}
            resolveTagColor={resolveTagColor}
            space={previewSpace}
          />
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
          const prev = listPos > 0 ? scrollableEntries[listPos - 1]?.item : null;
          const prevCategory = prev?.triggerKind === "slash" ? prev.category : null;
          return (
            <TriggerScrollableRow
              active={idx === clampedSelected}
              categoryLabels={categoryLabels}
              idx={idx}
              item={item}
              key={item.id}
              listPos={listPos}
              onHoverIndex={handleRowHover}
              onSelectIndex={onSelectIndex}
              prevCategory={prevCategory}
              resolveKindLabel={resolveKindLabel}
            />
          );
        })}
      </GlideHighlight>
    </FloatingTriggerMenu>
  );
}
