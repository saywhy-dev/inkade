import type { AdeThreadBinding, DocumentId } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useCallback, useMemo } from "react";
import { sanitizeMarkdownRawHtml } from "../../core/html-sanitize.ts";
import type { MentionDocumentCandidate } from "../types.ts";
import type { ArticleMarkdownEmitter, useArticleEditorSync } from "./use-article-editor-sync.ts";

export interface UseArticleEditorActionsOptions {
  readonly docId: DocumentId;
  readonly editor: Editor | null;
  readonly mode: "rich" | "source";
  readonly setMode: (next: "rich" | "source") => void;
  readonly sourceDraft: string;
  readonly setSourceDraft: (next: string) => void;
  readonly sync: ReturnType<typeof useArticleEditorSync>;
  readonly lastEmittedMarkdownRef: React.RefObject<string>;
  readonly latestPropsRef: React.RefObject<{
    readonly onChangeMarkdown?: ((md: string) => void) | undefined;
    readonly markdownEmitter?: ArticleMarkdownEmitter | undefined;
  }>;
  readonly setWikilinkOpen: (open: boolean) => void;
  readonly setWikilinkFilter: (next: string) => void;
  readonly setChipPopoverOpen: (open: boolean) => void;
  readonly setImageDialogOpen: (open: boolean) => void;
  readonly setTemplatePickerOpen: (open: boolean) => void;
  readonly wikilinkFilter: string;
  readonly mentionDocuments?: readonly MentionDocumentCandidate[] | undefined;
  readonly workspaceDocs: readonly MentionDocumentCandidate[];
}

export function useArticleEditorActions({
  docId,
  editor,
  mode,
  setMode,
  sourceDraft,
  setSourceDraft,
  sync,
  lastEmittedMarkdownRef,
  latestPropsRef,
  setWikilinkOpen,
  setWikilinkFilter,
  setChipPopoverOpen,
  setImageDialogOpen,
  setTemplatePickerOpen,
  wikilinkFilter,
  mentionDocuments,
  workspaceDocs,
}: UseArticleEditorActionsOptions) {
  const handleSwitchMode = useCallback(
    (nextMode: "rich" | "source"): void => {
      if (nextMode === mode) return;
      if (nextMode === "source" && editor) {
        setSourceDraft(sync.flushMarkdown());
      } else if (nextMode === "rich" && editor) {
        lastEmittedMarkdownRef.current = sourceDraft;
        editor.commands.setContent(sanitizeMarkdownRawHtml(sourceDraft), {
          contentType: "markdown",
          emitUpdate: false,
        });
      }
      setMode(nextMode);
    },
    [editor, lastEmittedMarkdownRef, mode, setMode, setSourceDraft, sourceDraft, sync],
  );

  const handleInsertWikilink = useCallback(
    (title: string): void => {
      const token = `[[${title}]] `;
      if (mode === "source") {
        sync.handleSourceChange(
          `${sourceDraft}${sourceDraft.endsWith(" ") || !sourceDraft ? "" : " "}${token}`,
        );
      } else if (editor) {
        editor
          .chain()
          .focus()
          .insertContent([{ type: "inkadeWikilink", attrs: { target: title } }, { type: "text", text: " " }])
          .run();
      }
      setWikilinkOpen(false);
      setWikilinkFilter("");
    },
    [editor, mode, setWikilinkFilter, setWikilinkOpen, sourceDraft, sync],
  );

  const handleInsertBindingChip = useCallback(
    (binding: AdeThreadBinding): void => {
      if (mode === "source") {
        const next = `${sourceDraft}\n[[ade:${binding.id}:${binding.adeKind}|${binding.title}]]\n`;
        setSourceDraft(next);
        lastEmittedMarkdownRef.current = next;
        latestPropsRef.current?.onChangeMarkdown?.(next);
      } else if (editor) {
        editor
          .chain()
          .focus()
          .insertContent({
            type: "adeThreadChip",
            attrs: {
              bindingId: binding.id,
              adeKind: binding.adeKind,
              status: binding.status,
              title: binding.title,
              externalThreadId: binding.externalThreadId,
            },
          })
          .run();
      }
      setChipPopoverOpen(false);
    },
    [editor, lastEmittedMarkdownRef, latestPropsRef, mode, setChipPopoverOpen, setSourceDraft, sourceDraft],
  );

  const mentionCandidates = useMemo<readonly MentionDocumentCandidate[]>(
    () => mentionDocuments ?? workspaceDocs,
    [mentionDocuments, workspaceDocs],
  );

  const filteredDocs = useMemo(() => {
    const q = wikilinkFilter.trim().toLowerCase();
    return mentionCandidates
      .filter((d) => d.id !== docId && (!q || d.title.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [mentionCandidates, wikilinkFilter, docId]);

  const handleOpenImageDialog = useCallback(() => setImageDialogOpen(true), [setImageDialogOpen]);
  const handleOpenTemplatePicker = useCallback(() => setTemplatePickerOpen(true), [setTemplatePickerOpen]);
  const handleOpenChipPicker = useCallback(() => setChipPopoverOpen(true), [setChipPopoverOpen]);

  return {
    mentionCandidates,
    filteredDocs,
    handleSwitchMode,
    handleInsertWikilink,
    handleInsertBindingChip,
    handleOpenImageDialog,
    handleOpenTemplatePicker,
    handleOpenChipPicker,
  };
}
