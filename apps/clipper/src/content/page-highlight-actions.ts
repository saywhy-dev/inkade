import type { DocumentHighlight, DocumentId, HighlightId } from "@inkade/core";
import type { Dispatch, SetStateAction } from "react";
import { locateHighlightRange } from "./highlight-renderer.ts";
import { errorMessage, sendBgMessage, type PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

/**
 * Scrolls the page (or the Reader article pane) to a highlight and pulses it briefly.
 */
export function scrollToHighlightInPage(params: {
  readonly highlights: readonly DocumentHighlight[];
  readonly highlightId: HighlightId;
  readonly readerOpen: boolean;
  readonly readerArticleEl: HTMLElement | null;
  readonly setPulseId: Dispatch<SetStateAction<HighlightId | null>>;
}): void {
  const { highlights, highlightId, readerOpen, readerArticleEl, setPulseId } = params;
  const target = highlights.find((h) => h.id === highlightId);
  if (!target) return;
  const scopeRoot = readerOpen && readerArticleEl ? readerArticleEl : document.body;
  const located = locateHighlightRange(
    document,
    {
      quote: target.quote,
      prefixContext: target.prefixContext,
      suffixContext: target.suffixContext,
    },
    undefined,
    scopeRoot,
  );
  if (!located) return;

  const rect = located.range.getBoundingClientRect();
  if (readerOpen && readerArticleEl?.parentElement) {
    readerArticleEl.parentElement.scrollBy({
      top: rect.top - window.innerHeight * 0.3,
      behavior: "smooth",
    });
  } else {
    window.scrollBy({
      top: rect.top - window.innerHeight * 0.3,
      behavior: "smooth",
    });
  }
  setPulseId(highlightId);
  setTimeout(() => setPulseId((curr) => (curr === highlightId ? null : curr)), 2000);
}

/**
 * Optimistically removes a highlight and defers the backend delete by 5s so Undo cancels cleanly.
 */
export function deleteHighlightWithUndo(params: {
  readonly highlight: DocumentHighlight;
  readonly documentId: DocumentId | undefined;
  readonly pendingDeleteTimers: Map<HighlightId, number>;
  readonly setHighlights: Dispatch<SetStateAction<readonly DocumentHighlight[]>>;
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
}): void {
  const { highlight, documentId, pendingDeleteTimers, setHighlights, pushToast, t } = params;
  setHighlights((prev) => prev.filter((h) => h.id !== highlight.id));

  const timer = window.setTimeout(() => {
    pendingDeleteTimers.delete(highlight.id);
    void sendBgMessage<{ readonly ok: boolean; readonly error?: string }>({
      type: "INKADE_UI_DELETE_HIGHLIGHT",
      highlightId: highlight.id,
      documentId,
    }).catch((err) => {
      setHighlights((prev) => [highlight, ...prev]);
      pushToast({
        kind: "error",
        text: t("clipper.highlightFailed", { error: errorMessage(err) }),
      });
    });
  }, 5000);
  pendingDeleteTimers.set(highlight.id, timer);

  pushToast({
    kind: "info",
    text: t("clipper.highlightDeleted"),
    actionLabel: t("common.undo"),
    durationMs: 5200,
    onAction: () => {
      const pending = pendingDeleteTimers.get(highlight.id);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        pendingDeleteTimers.delete(highlight.id);
        setHighlights((prev) => [highlight, ...prev]);
      } else if (documentId) {
        void sendBgMessage({
          type: "INKADE_UI_RESTORE_HIGHLIGHT",
          documentId,
          anchor: {
            quote: highlight.quote,
            prefixContext: highlight.prefixContext,
            suffixContext: highlight.suffixContext,
          },
          color: highlight.color,
          noteMarkdown: highlight.noteMarkdown,
        });
      }
    },
  });
}
