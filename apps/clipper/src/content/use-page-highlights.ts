import type { ExtractedHighlightAnchor } from "@inkade/clipper-core/extractor";
import {
  asDocumentId,
  type DocumentHighlight,
  type DocumentId,
  type HighlightColor,
  type HighlightId,
} from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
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
}: {
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
  readonly readerOpen: boolean;
  readonly readerArticleEl: HTMLElement | null;
}) {
  const [documentId, setDocumentId] = useState<DocumentId | undefined>(undefined);
  const [highlights, setHighlights] = useState<readonly DocumentHighlight[]>([]);
  const [pulseId, setPulseId] = useState<HighlightId | null>(null);
  const pendingDeleteTimersRef = useRef<Map<HighlightId, number>>(new Map());

  useEffect(() => {
    const timers = pendingDeleteTimersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);

  const setHighlightsState = useCallback(
    (docId: DocumentId | undefined, items: readonly DocumentHighlight[]) => {
      setDocumentId(docId);
      setHighlights(items);
    },
    [],
  );

  const scrollToHighlight = useCallback(
    (highlightId: HighlightId) => {
      scrollToHighlightInPage({
        highlights,
        highlightId,
        readerOpen,
        readerArticleEl,
        setPulseId,
      });
    },
    [highlights, readerOpen, readerArticleEl],
  );

  const createHighlight = useCallback(
    async (
      anchor: ExtractedHighlightAnchor,
      color: HighlightColor,
      noteMarkdown: string,
    ) => {
      await runPageAction<{
        readonly ok: boolean;
        readonly documentId?: string;
        readonly highlights?: readonly DocumentHighlight[];
      }>({
        message: { type: "INKADE_UI_CREATE_HIGHLIGHT", anchor, color, noteMarkdown },
        errorKey: "clipper.highlightFailed",
        t,
        pushToast,
        onSuccess: (res) => {
          setDocumentId(res.documentId ? asDocumentId(res.documentId) : undefined);
          if (res.highlights) setHighlights(res.highlights);
        },
      });
    },
    [pushToast, t],
  );

  const updateHighlight = useCallback(
    async (
      highlightId: HighlightId,
      patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string },
    ) => {
      await runPageAction<{
        readonly ok: boolean;
        readonly highlight?: DocumentHighlight;
        readonly error?: string;
      }>({
        message: { type: "INKADE_UI_UPDATE_HIGHLIGHT", highlightId, patch },
        errorKey: "clipper.highlightFailed",
        t,
        pushToast,
        successKey: "clipper.highlightUpdated",
        onSuccess: (res) => {
          const updated = res.highlight;
          if (!updated) throw new Error(res.error || "Failed");
          setHighlights((prev) => prev.map((h) => (h.id === highlightId ? updated : h)));
        },
      });
    },
    [pushToast, t],
  );

  const deleteHighlight = useCallback(
    (highlight: DocumentHighlight) => {
      deleteHighlightWithUndo({
        highlight,
        documentId,
        pendingDeleteTimers: pendingDeleteTimersRef.current,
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
