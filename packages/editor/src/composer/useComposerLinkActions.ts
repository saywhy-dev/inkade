"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import type React from "react";
import { useState } from "react";
import type { BareUrlPastePayload } from "../core/extensions/index.ts";
import { normalizeExternalUrl } from "../core/url-utils.ts";
import type { RichMarkdownComposerProps } from "./RichMarkdownComposer.tsx";

export interface UseComposerLinkActionsOptions {
  readonly editorRef: React.RefObject<Editor | null>;
  readonly readOnly: boolean;
  readonly onFetchUrlTitle?: RichMarkdownComposerProps["onFetchUrlTitle"];
  readonly onIngestUrl?: RichMarkdownComposerProps["onIngestUrl"];
}

/**
 * Manages bare-URL paste enrichment actions and inline selection link editing state
 * for `RichMarkdownComposer`.
 */
export function useComposerLinkActions({
  editorRef,
  readOnly,
  onFetchUrlTitle,
  onIngestUrl,
}: UseComposerLinkActionsOptions) {
  const { t } = useInkadeTranslation();
  const [bareUrlPrompt, setBareUrlPrompt] = useState<BareUrlPastePayload | null>(null);
  const [bareUrlBusy, setBareUrlBusy] = useState(false);
  const [linkEditOpen, setLinkEditOpen] = useState(false);
  const [linkEditValue, setLinkEditValue] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);

  const handleFetchTitleAction = async (): Promise<void> => {
    const editor = editorRef.current;
    if (!bareUrlPrompt || !onFetchUrlTitle || !editor || editor.isDestroyed || readOnly) return;
    setBareUrlBusy(true);
    try {
      const res = await onFetchUrlTitle(bareUrlPrompt.url);
      const cleanTitle = res?.title.trim();
      if (cleanTitle && !editor.isDestroyed) {
        const docSize = editor.state.doc.content.size;
        const safeFrom = Math.max(0, Math.min(bareUrlPrompt.from, docSize));
        const safeTo = Math.max(safeFrom, Math.min(bareUrlPrompt.to, docSize));
        const textAtRange = editor.state.doc.textBetween(safeFrom, safeTo, "");
        if (textAtRange === bareUrlPrompt.url) {
          editor
            .chain()
            .focus()
            .deleteRange({ from: safeFrom, to: safeTo })
            .insertContent({
              type: "text",
              text: cleanTitle,
              marks: [{ type: "link", attrs: { href: bareUrlPrompt.url } }],
            })
            .run();
        }
      }
    } catch (err) {
      console.warn("[RichMarkdownComposer] Failed to fetch URL bookmark title:", err);
      toastManager.add({
        title: err instanceof Error ? err.message : t("common.unknownError"),
        type: "error",
      });
    } finally {
      setBareUrlBusy(false);
      setBareUrlPrompt(null);
    }
  };

  const handleIngestUrlAction = async (): Promise<void> => {
    if (!bareUrlPrompt || !onIngestUrl || readOnly) return;
    setBareUrlBusy(true);
    try {
      await onIngestUrl(bareUrlPrompt.url);
    } catch (err) {
      console.warn("[RichMarkdownComposer] Failed to ingest URL:", err);
      toastManager.add({
        title: err instanceof Error ? err.message : t("common.unknownError"),
        type: "error",
      });
    } finally {
      setBareUrlBusy(false);
      setBareUrlPrompt(null);
    }
  };

  const handleApplyInlineLink = (e: React.FormEvent): void => {
    e.preventDefault();
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || readOnly) return;
    const trimmed = linkEditValue.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setLinkError(null);
      setLinkEditOpen(false);
      return;
    }
    const safeUrl = normalizeExternalUrl(trimmed);
    if (!safeUrl) {
      setLinkError(t("validation.urlInvalid"));
      return;
    }
    editor.chain().focus().setLink({ href: safeUrl }).run();
    setLinkError(null);
    setLinkEditOpen(false);
  };

  return {
    bareUrlPrompt,
    setBareUrlPrompt,
    bareUrlBusy,
    linkEditOpen,
    setLinkEditOpen,
    linkEditValue,
    setLinkEditValue,
    linkError,
    setLinkError,
    handleFetchTitleAction,
    handleIngestUrlAction,
    handleApplyInlineLink,
  };
}
