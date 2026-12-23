import { resolveDocumentDisplayTitle, TRIGGER_KINDS } from "@inkade/core/pure";
import { formatDocumentWikilinkTarget } from "@inkade/core/editor-lite";
import type { Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useMemo } from "react";
import type { EditorWorkspaceDocSummary } from "../core/editor-surface-context.tsx";
import { toDomRect } from "../core/FloatingTriggerMenu.tsx";
import { buildMentionDateTriggerItems, useTriggerNavigation } from "../core/triggers/index.ts";
import type { ComposerPromptItem, ComposerTemplateItem } from "./RichMarkdownComposer.tsx";

export type ComposerTriggerItem =
  | {
      readonly triggerKind: "composer-doc";
      readonly id: string;
      readonly doc: EditorWorkspaceDocSummary;
      readonly mode:
        | typeof TRIGGER_KINDS.byKey.Mention
        | typeof TRIGGER_KINDS.byKey.Wikilink;
    }
  | {
      readonly triggerKind: "composer-date";
      readonly id: string;
      readonly isoDate: string;
      readonly label: string;
      readonly keywords: string;
    }
  | {
      readonly triggerKind: "composer-slash-block";
      readonly id: "todo" | "h2" | "quote" | "highlight";
      readonly label: string;
      readonly shortcut: string;
    }
  | {
      readonly triggerKind: "composer-slash-snippet";
      readonly id: string;
      readonly label: string;
      readonly description?: string | undefined;
      readonly contentMarkdown: string;
    };

export interface UseComposerTriggersOptions {
  readonly editorRef: React.RefObject<Editor | null>;
  readonly docId?: string | undefined;
  readonly isInline: boolean;
  readonly workspaceDocs: readonly EditorWorkspaceDocSummary[];
  readonly spaces: readonly Pick<Space, "id" | "name" | "color" | "icon">[];
  readonly prompts: readonly ComposerPromptItem[];
  readonly templates: readonly ComposerTemplateItem[];
}

export function useComposerTriggers({
  editorRef,
  docId,
  isInline,
  workspaceDocs,
  spaces,
  prompts,
  templates,
}: UseComposerTriggersOptions) {
  const { t } = useInkadeTranslation();
  const untitledFallback = t("common.untitled");

  const {
    triggerMatch,
    triggerSelectedIdx,
    setTriggerSelectedIdx,
    triggerStateRef,
    clearTrigger,
    syncTriggerFromEditor,
    handleTriggerKeyDown,
  } = useTriggerNavigation({
    isSuppressed: () => !(editorRef.current?.isEditable ?? false),
    filterMatch: (match) => (match.kind === TRIGGER_KINDS.byKey.Blockref ? null : match),
  });

  const triggerItems = useMemo<readonly ComposerTriggerItem[]>(() => {
    if (!triggerMatch) return [];
    const q = triggerMatch.query.trim().toLowerCase();

    if (triggerMatch.kind === TRIGGER_KINDS.byKey.Mention || triggerMatch.kind === TRIGGER_KINDS.byKey.Wikilink) {
      const matchedDocs: ComposerTriggerItem[] = workspaceDocs
        .filter((d) => {
          if (docId && d.id === docId) return false;
          if (!q) return true;
          const display = resolveDocumentDisplayTitle(d, untitledFallback).toLowerCase();
          return (
            display.includes(q) ||
            d.slug.toLowerCase().includes(q) ||
            (d.tags?.some((tag) => tag.toLowerCase().includes(q)) ?? false)
          );
        })
        .slice(0, 8)
        .map((doc) => ({
          triggerKind: "composer-doc",
          id: doc.id,
          doc,
          mode:
            triggerMatch.kind === TRIGGER_KINDS.byKey.Mention
              ? TRIGGER_KINDS.byKey.Mention
              : TRIGGER_KINDS.byKey.Wikilink,
        }));

      if (triggerMatch.kind === TRIGGER_KINDS.byKey.Wikilink) {
        return matchedDocs;
      }

      const dateItems: ComposerTriggerItem[] = buildMentionDateTriggerItems(t)
        .filter(
          (entry) =>
            !q ||
            entry.label.toLowerCase().includes(q) ||
            entry.keywords.toLowerCase().includes(q),
        )
        .map((entry) => ({
          triggerKind: "composer-date",
          id: entry.id,
          isoDate: entry.isoDate,
          label: entry.label,
          keywords: entry.keywords,
        }));

      return [...matchedDocs, ...dateItems];
    }

    if (triggerMatch.kind === TRIGGER_KINDS.byKey.Slash) {
      const snippets = [
        ...prompts.map((p) => ({
          triggerKind: "composer-slash-snippet" as const,
          id: `prompt:${p.id}`,
          label: p.label,
          description: p.description,
          contentMarkdown: p.contentMarkdown,
        })),
        ...templates.map((tpl) => ({
          triggerKind: "composer-slash-snippet" as const,
          id: `template:${tpl.id}`,
          label: tpl.name,
          description: tpl.description,
          contentMarkdown: tpl.contentMarkdown ?? "",
        })),
      ];

      const blockItems = isInline
        ? []
        : [
            {
              triggerKind: "composer-slash-block" as const,
              id: "todo" as const,
              label: t("editor.slashTaskList"),
              shortcut: "[]",
            },
            {
              triggerKind: "composer-slash-block" as const,
              id: "h2" as const,
              label: t("editor.slashHeading2"),
              shortcut: "##",
            },
            {
              triggerKind: "composer-slash-block" as const,
              id: "quote" as const,
              label: t("editor.slashBlockquote"),
              shortcut: ">",
            },
            {
              triggerKind: "composer-slash-block" as const,
              id: "highlight" as const,
              label: t("editor.bubbleHighlight"),
              shortcut: "==",
            },
          ];

      const all = [...snippets, ...blockItems];
      if (!q) return all;
      return all.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.triggerKind === "composer-slash-snippet" &&
            item.description?.toLowerCase().includes(q)),
      );
    }

    return [];
  }, [docId, isInline, prompts, t, templates, triggerMatch, untitledFallback, workspaceDocs]);

  const handleSelectTriggerItem = useCallback(
    (index: number): void => {
      const activeEditor = editorRef.current;
      if (!activeEditor || activeEditor.isDestroyed || !triggerMatch) return;
      const clamped = Math.max(0, Math.min(index, triggerItems.length - 1));
      const item = triggerItems[clamped];
      if (!item) return;

      const { rangeFrom, rangeTo } = triggerMatch;

      switch (item.triggerKind) {
        case "composer-doc": {
          if (item.mode === TRIGGER_KINDS.byKey.Mention) {
            activeEditor
              .chain()
              .focus()
              .deleteRange({ from: rangeFrom, to: rangeTo })
              .insertContent([
                {
                  type: "inkadeDocMention",
                  attrs: {
                    id: item.doc.id,
                    kind: item.doc.kind,
                    title: item.doc.title,
                    slug: item.doc.slug,
                    spaceId: item.doc.spaceId ?? "",
                  },
                },
                { type: "text", text: " " },
              ])
              .run();
          } else {
            const targetStr = formatDocumentWikilinkTarget(item.doc, untitledFallback).slice(2, -2);
            activeEditor
              .chain()
              .focus()
              .deleteRange({ from: rangeFrom, to: rangeTo })
              .insertContent([
                { type: "inkadeWikilink", attrs: { target: targetStr } },
                { type: "text", text: " " },
              ])
              .run();
          }
          clearTrigger();
          return;
        }
        case "composer-date":
          activeEditor
            .chain()
            .focus()
            .deleteRange({ from: rangeFrom, to: rangeTo })
            .insertContent([
              { type: "inkadeWikilink", attrs: { target: item.isoDate } },
              { type: "text", text: " " },
            ])
            .run();
          clearTrigger();
          return;
        case "composer-slash-snippet":
          activeEditor.chain().focus().deleteRange({ from: rangeFrom, to: rangeTo }).run();
          if (item.contentMarkdown) {
            activeEditor.commands.insertContent(item.contentMarkdown, { contentType: "markdown" });
          }
          clearTrigger();
          return;
        case "composer-slash-block": {
          const chain = activeEditor.chain().focus().deleteRange({ from: rangeFrom, to: rangeTo });
          if (item.id === "todo") chain.toggleTaskList().run();
          else if (item.id === "h2") chain.toggleHeading({ level: 2 }).run();
          else if (item.id === "quote") chain.toggleBlockquote().run();
          else chain.toggleMark("inkadeHighlight", { color: "amber" }).run();
          clearTrigger();
          return;
        }
      }
    },
    [clearTrigger, editorRef, triggerItems, triggerMatch, untitledFallback],
  );

  useEffect(() => {
    triggerStateRef.current = {
      match: triggerMatch,
      itemsCount: triggerItems.length,
      selectedIdx: triggerSelectedIdx,
      onSelect: handleSelectTriggerItem,
    };
  }, [
    handleSelectTriggerItem,
    triggerItems.length,
    triggerMatch,
    triggerSelectedIdx,
    triggerStateRef,
  ]);

  const computeAnchorRect = useCallback(
    (activeEditor: Editor | null): DOMRect | null => {
      if (!triggerMatch || !activeEditor || activeEditor.isDestroyed) return null;
      try {
        const pos = Math.min(triggerMatch.rangeTo, activeEditor.state.doc.content.size);
        return toDomRect(activeEditor.view.coordsAtPos(pos));
      } catch {
        // intentional-fallback: best-effort operation failed; use safe fallback value
        return toDomRect({ left: 120, top: 120, width: 1, height: 18 });
      }
    },
    [triggerMatch],
  );

  const activePreviewItem = triggerItems[triggerSelectedIdx];
  const triggerPreviewDoc =
    activePreviewItem?.triggerKind === "composer-doc" ? activePreviewItem.doc : null;
  const triggerPreviewSpace = triggerPreviewDoc?.spaceId
    ? spaces.find((s) => s.id === triggerPreviewDoc.spaceId)
    : undefined;

  return {
    triggerMatch,
    triggerItems,
    triggerSelectedIdx,
    setTriggerSelectedIdx,
    triggerPreviewDoc,
    triggerPreviewSpace,
    syncTriggerFromEditor,
    handleTriggerKeyDown,
    handleSelectTriggerItem,
    computeAnchorRect,
  };
}
