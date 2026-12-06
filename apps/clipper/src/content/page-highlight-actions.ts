import type { DocumentHighlight, DocumentId, HighlightId } from "@inkade/core";
import type { Dispatch, SetStateAction } from "react";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { formatErrorMessage } from "../shared/webext.ts";
import { locateHighlightRange } from "./highlight-renderer.ts";
import { sendBgMessage, type PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

/** Scrolls the page (or the Reader article pane) to a highlight and invokes `onPulse` briefly. */
export function scrollToHighlightInPage(params: {
  readonly highlights: readonly DocumentHighlight[];
  readonly highlightId: HighlightId;
  readonly readerOpen: boolean;
  readonly readerArticleEl: HTMLElement | null;
  readonly onPulse: (highlightId: HighlightId) => void;
}): boolean {
  const { highlights, highlightId, readerOpen, readerArticleEl, onPulse } = params;
  const target = highlights.find((h) => h.id === highlightId);
  if (!target) return false;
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
  if (!located) return false;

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
  onPulse(highlightId);
  return true;
}

/**
 * Optimistically removes a highlight and defers the backend delete by 5s so Undo cancels cleanly.
 */
export function deleteHighlightWithUndo(params: {
  readonly highlight: DocumentHighlight;
  readonly documentId: DocumentId | undefined;
  readonly pendingDeleteTimers: Map<HighlightId, ReturnType<typeof setTimeout>>;
  readonly setHighlights: Dispatch<SetStateAction<readonly DocumentHighlight[]>>;
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
}): void {
  const { highlight, documentId, pendingDeleteTimers, setHighlights, pushToast, t } = params;
  setHighlights((prev) => prev.filter((h) => h.id !== highlight.id));

  const timer = setTimeout(() => {
    pendingDeleteTimers.delete(highlight.id);
    void sendBgMessage<{ readonly ok: boolean; readonly error?: string }>({
      type: CLIPPER_MESSAGES.uiDeleteHighlight,
      highlightId: highlight.id,
      documentId,
    }).catch((err) => {
      setHighlights((prev) => [highlight, ...prev]);
      pushToast({
        kind: "error",
        text: t("clipper.highlightFailed", { error: formatErrorMessage(err) }),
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
        clearTimeout(pending);
        pendingDeleteTimers.delete(highlight.id);
        setHighlights((prev) => [highlight, ...prev]);
      } else if (documentId) {
        void sendBgMessage({
          type: CLIPPER_MESSAGES.uiRestoreHighlight,
          documentId,
          anchor: {
            quote: highlight.quote,
            prefixContext: highlight.prefixContext,
            suffixContext: highlight.suffixContext,
          },
          color: highlight.color,
          noteMarkdown: highlight.noteMarkdown,
        }).catch((err) => {
          pushToast({
            kind: "error",
            text: t("clipper.highlightFailed", { error: formatErrorMessage(err) }),
          });
        });
      }
    },
  });
}
