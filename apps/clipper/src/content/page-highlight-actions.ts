import type { DocumentId, EntityCommentId, EntityCommentRecord } from "@inkade/core/clipper-lite";
import type { Dispatch, SetStateAction } from "react";
import { getCommentQuote, isTextQuoteComment } from "../shared/comment-helpers.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../shared/error-format.ts";
import { locateHighlightRange } from "./highlight-renderer.ts";
import { sendBgMessage, type PageTranslate } from "./page-actions.ts";
import type { PushToast } from "./use-page-toasts.tsx";

/** Scrolls the page (or the Reader scroll container) to a highlight and invokes `onPulse` briefly. */
export function scrollToHighlightInPage(params: {
  readonly highlights: readonly EntityCommentRecord[];
  readonly highlightId: EntityCommentId;
  readonly readerOpen: boolean;
  readonly readerArticleEl: HTMLElement | null;
  readonly readerScrollEl?: HTMLElement | null | undefined;
  readonly onPulse: (highlightId: EntityCommentId) => void;
}): boolean {
  const { highlights, highlightId, readerOpen, readerArticleEl, readerScrollEl, onPulse } = params;
  const target = highlights.find((h) => h.id === highlightId);
  if (!target || !isTextQuoteComment(target)) return false;
  const scopeRoot = readerOpen && readerArticleEl ? readerArticleEl : document.body;
  const located = locateHighlightRange(
    document,
    {
      quote: getCommentQuote(target),
      prefixContext: target.anchor?.prefixContext,
      suffixContext: target.anchor?.suffixContext,
    },
    undefined,
    scopeRoot,
  );
  if (!located) return false;

  const rect = located.range.getBoundingClientRect();
  const scrollTarget = readerOpen ? (readerScrollEl ?? readerArticleEl?.parentElement) : null;
  if (scrollTarget) {
    scrollTarget.scrollBy({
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
 * Optimistically removes a highlight and binds backend deletion to the toast's synced expiry/commit
 * lifecycle so hovering the Undo toast pauses deletion in lockstep with the countdown bar.
 */
export function deleteHighlightWithUndo(params: {
  readonly highlight: EntityCommentRecord;
  readonly documentId: DocumentId | undefined;
  readonly setHighlights: Dispatch<SetStateAction<readonly EntityCommentRecord[]>>;
  readonly pushToast: PushToast;
  readonly t: PageTranslate;
}): void {
  const { highlight, documentId, setHighlights, pushToast, t } = params;
  setHighlights((prev) => prev.filter((h) => h.id !== highlight.id));

  let committed = false;
  let undone = false;

  pushToast({
    kind: "info",
    text: t("clipper.highlightDeleted"),
    actionLabel: t("common.undo"),
    durationMs: 5200,
    onCommit: () => {
      if (committed || undone) return;
      committed = true;
      void (async () => {
        try {
          // The background reports API failures by *resolving* `{ ok: false }`, so checking the
          // acknowledgement (not only a rejected promise) is what keeps the overlay in sync with
          // the server instead of silently dropping a highlight that still exists remotely.
          const res = await sendBgMessage<{ readonly ok: boolean; readonly error?: string }>({
            type: CLIPPER_MESSAGES.uiDeleteHighlight,
            commentId: highlight.id,
            documentId,
          });
          if (res?.ok !== true) {
            setHighlights((prev) => [highlight, ...prev]);
            pushToast({
              kind: "error",
              text: t("clipper.highlightFailed", {
                error: formatLocalizedClipperError(res?.error, {
                  fallback: t("common.unknownError"),
                  isWriteOperation: true,
                  t,
                }),
              }),
            });
          }
        } catch (err) {
          setHighlights((prev) => [highlight, ...prev]);
          pushToast({
            kind: "error",
            text: t("clipper.highlightFailed", {
              error: formatLocalizedClipperError(err, { isWriteOperation: true, t }),
            }),
          });
        }
      })();
    },
    onAction: () => {
      undone = true;
      if (!committed) {
        setHighlights((prev) => [highlight, ...prev]);
      } else if (documentId) {
        void sendBgMessage({
          type: CLIPPER_MESSAGES.uiRestoreHighlight,
          documentId,
          anchor: {
            quote: getCommentQuote(highlight),
            prefixContext: highlight.anchor?.prefixContext,
            suffixContext: highlight.anchor?.suffixContext,
          },
          color: highlight.color,
          bodyMarkdown: highlight.bodyMarkdown,
        }).catch((err) => {
          pushToast({
            kind: "error",
            text: t("clipper.highlightFailed", {
              error: formatLocalizedClipperError(err, { isWriteOperation: true, t }),
            }),
          });
        });
      }
    },
  });
}
