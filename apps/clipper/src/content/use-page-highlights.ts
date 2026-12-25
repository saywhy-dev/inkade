import type { ExtractedHighlightAnchor } from "@inkade/clipper-core/dom";
import {
  asDocumentId,
  type CommentColor,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentRecord,
} from "@inkade/core/clipper-lite";
import { useCallback, useState } from "react";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { useTransientFlag } from "../shared/useTransientFlag.ts";
import {
  deleteHighlightWithUndo,
  scrollToHighlightInPage,
} from "./page-highlight-actions.ts";
import { runPageAction, type PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

export function usePageHighlights({
  pushToast,
  t,
  readerOpen,
  readerArticleEl,
  readerScrollEl,
}: {
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
  readonly readerOpen: boolean;
  readonly readerArticleEl: HTMLElement | null;
  readonly readerScrollEl?: HTMLElement | null | undefined;
}) {
  const [documentId, setDocumentId] = useState<DocumentId | undefined>(undefined);
  const [highlights, setHighlights] = useState<readonly EntityCommentRecord[]>([]);
  const { value: pulseId, trigger: triggerPulse } = useTransientFlag<EntityCommentId>(2000);

  const setHighlightsState = useCallback(
    (docId: DocumentId | undefined, items: readonly EntityCommentRecord[]) => {
      setDocumentId(docId);
      setHighlights(items);
    },
    [],
  );

  const scrollToHighlight = useCallback(
    (highlightId: EntityCommentId): boolean => {
      const found = scrollToHighlightInPage({
        highlights,
        highlightId,
        readerOpen,
        readerArticleEl,
        readerScrollEl,
        onPulse: triggerPulse,
      });
      if (!found) {
        pushToast({ kind: "error", text: t("clipper.sidePanelHighlightDriftedToast") });
      }
      return found;
    },
    [highlights, pushToast, readerOpen, readerArticleEl, readerScrollEl, t, triggerPulse],
  );

  const createHighlight = useCallback(
    async (
      anchor: ExtractedHighlightAnchor,
      color: CommentColor,
      bodyMarkdown: string,
    ): Promise<boolean> => {
      return runPageAction<{
        readonly ok: boolean;
        readonly documentId?: string;
        readonly comments?: readonly EntityCommentRecord[];
      }>({
        message: { type: CLIPPER_MESSAGES.uiCreateHighlight, anchor, color, bodyMarkdown },
        errorKey: "clipper.highlightFailed",
        t,
        pushToast,
        onSuccess: (res) => {
          setDocumentId(res.documentId ? asDocumentId(res.documentId) : undefined);
          if (res.comments) setHighlights(res.comments);
        },
      });
    },
    [pushToast, t],
  );

  const updateHighlight = useCallback(
    async (
      commentId: EntityCommentId,
      patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
    ) => {
      await runPageAction<{
        readonly ok: boolean;
        readonly comment?: EntityCommentRecord;
        readonly error?: string;
      }>({
        message: { type: CLIPPER_MESSAGES.uiUpdateHighlight, commentId, patch },
        errorKey: "clipper.highlightFailed",
        t,
        pushToast,
        successKey: "clipper.highlightUpdated",
        onSuccess: (res) => {
          const updated = res.comment;
          if (!updated) throw new Error(res.error || "Failed");
          setHighlights((prev) => prev.map((h) => (h.id === commentId ? updated : h)));
        },
      });
    },
    [pushToast, t],
  );

  const deleteHighlight = useCallback(
    (highlight: EntityCommentRecord) => {
      deleteHighlightWithUndo({
        highlight,
        documentId,
        setHighlights,
        pushToast,
        t,
      });
      return Promise.resolve();
    },
    [documentId, pushToast, t],
  );

  return {
    documentId,
    highlights,
    pulseId,
    setHighlightsState,
    scrollToHighlight,
    createHighlight,
    updateHighlight,
    deleteHighlight,
  };
}
