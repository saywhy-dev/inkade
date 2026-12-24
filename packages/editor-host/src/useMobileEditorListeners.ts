import type { DocumentKind, EntityCommentRecord } from "@inkade/core";
import type { MobileCanvasMode, MobileCanvasTocHeading } from "@inkade/core/pure";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type React from "react";
import { useEffect } from "react";
import type { ScrollDirectionTracker } from "./mobile-editor-guards.ts";
import {
  isPreloadDocId,
  postMobileCanvasMessage,
  syncProseMirrorImeSuppression,
} from "./bridge-contract.ts";
import { calibrateCaretForKeyboardInset } from "./mobile-editor-keyboard-inset.ts";
import { observeReadSelection } from "./mobile-editor-read-selection.ts";
import { resolveCurrentScrollY, resolveMaxScroll } from "./mobile-editor-scroll-anchor.ts";
import { COMMENT_ANCHOR_KINDS, DOCUMENT_KINDS, MOBILE_CANVAS_MODES } from "@inkade/core/pure";

const SCROLL_EMIT_THROTTLE_MS = 100;

function containsCommentMarkNode(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return (
    el.matches("mark[data-comment-id], mark[data-highlight-id]") ||
    el.querySelector("mark[data-comment-id], mark[data-highlight-id]") !== null
  );
}

/**
 * Marks ONLY the final non-whitespace `<mark data-comment-id="...">` fragment of each
 * annotated comment with `data-has-note="true"`, clearing stale flags on all earlier
 * or whitespace-only fragments so multi-fragment quotes (e.g. spanning inline `<code>`)
 * render a single trailing note dot.
 */
export function syncReadModeCommentNoteDots(
  container: HTMLElement,
  comments: readonly EntityCommentRecord[],
): void {
  const idsWithNotes = new Set<string>(
    comments
      .filter(
        (comment) =>
          comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote && comment.bodyMarkdown.trim().length > 0,
      )
      .map((comment) => comment.id),
  );
  const marks = container.querySelectorAll<HTMLElement>(
    "mark[data-comment-id], mark[data-highlight-id]",
  );
  const lastMarkByCommentId = new Map<string, HTMLElement>();

  for (const mark of marks) {
    mark.removeAttribute("data-has-note");
    const id =
      mark.getAttribute("data-comment-id") ?? mark.getAttribute("data-highlight-id");
    if (!id || !idsWithNotes.has(id)) continue;
    if ((mark.textContent ?? "").trim().length === 0) continue;
    lastMarkByCommentId.set(id, mark);
  }

  for (const tailMark of lastMarkByCommentId.values()) {
    tailMark.setAttribute("data-has-note", "true");
  }
}

function inferScrollCrossingDirection(
  scrollY: number,
  lastReportedScrollY: number,
  lastReportedDirection: "up" | "down" | null,
): "up" | "down" | null {
  const crossedQuickView =
    (scrollY > 24 && lastReportedScrollY <= 24) || (scrollY <= 16 && lastReportedScrollY > 16);
  const crossedChrome =
    (scrollY > 48 && lastReportedScrollY <= 48) || (scrollY <= 4 && lastReportedScrollY > 4);
  const movedEnough =
    lastReportedDirection !== null && Math.abs(scrollY - lastReportedScrollY) >= 16;
  if (!crossedQuickView && !crossedChrome && !movedEnough) return null;
  if (scrollY <= 4 || scrollY < lastReportedScrollY) return "up";
  if (scrollY > lastReportedScrollY) return "down";
  return lastReportedDirection ?? "down";
}

function useReadModeScrollReporter(params: {
  readonly documentId: string;
  readonly hasReceivedDocument: boolean;
  readonly mode: MobileCanvasMode;
  readonly scrollTrackerRef: React.RefObject<ScrollDirectionTracker>;
  readonly lastProgressEmittedRef: React.RefObject<number>;
}): void {
  const { documentId, hasReceivedDocument, mode, scrollTrackerRef, lastProgressEmittedRef } = params;

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (!hasReceivedDocument || mode !== MOBILE_CANVAS_MODES.byKey.Read) return;

    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingTrailing = false;
    let lastReportedDirection: "up" | "down" | null = null;
    let lastReportedScrollY = 0;

    const emitScrollSample = (): void => {
      const scrollY = resolveCurrentScrollY();
      const maxScroll = resolveMaxScroll();
      const sample = scrollTrackerRef.current.update(scrollY, maxScroll);
      if (
        lastProgressEmittedRef.current < 0 ||
        Math.abs(sample.progress - lastProgressEmittedRef.current) >= 0.01 ||
        sample.progress === 0 ||
        sample.progress === 1
      ) {
        lastProgressEmittedRef.current = sample.progress;
        postMobileCanvasMessage({ kind: "scroll_progress", progress: sample.progress });
      }
      const nextDirection =
        sample.direction ??
        inferScrollCrossingDirection(sample.scrollY, lastReportedScrollY, lastReportedDirection);
      if (nextDirection !== null) {
        lastReportedDirection = nextDirection;
        lastReportedScrollY = sample.scrollY;
        postMobileCanvasMessage({
          kind: "scroll_direction",
          direction: nextDirection,
          scrollY: sample.scrollY,
        });
      }
    };

    const handleScroll = (): void => {
      if (throttleTimer !== null) {
        pendingTrailing = true;
        return;
      }
      emitScrollSample();
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        if (pendingTrailing) {
          pendingTrailing = false;
          emitScrollSample();
        }
      }, SCROLL_EMIT_THROTTLE_MS);
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", handleScroll);
      if (throttleTimer !== null) clearTimeout(throttleTimer);
    };
  }, [documentId, hasReceivedDocument, lastProgressEmittedRef, mode, scrollTrackerRef]);
}

function useEditSelectionSubscription(params: {
  readonly documentId: string;
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
  readonly hasReceivedDocument: boolean;
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly onSelectionActivity: () => void;
  readonly onClearActiveTrigger: () => void;
}): void {
  const {
    documentId,
    documentKind,
    mode,
    hasReceivedDocument,
    canvasRootRef,
    articleEditorRef,
    onSelectionActivity,
    onClearActiveTrigger,
  } = params;

  useEffect(() => {
    if (!hasReceivedDocument || mode !== MOBILE_CANVAS_MODES.byKey.Edit) {
      onClearActiveTrigger();
      return;
    }

    if (documentKind === DOCUMENT_KINDS.byKey.Outline) {
      const rootEl = canvasRootRef.current;
      if (typeof document !== "undefined") {
        document.addEventListener("selectionchange", onSelectionActivity);
      }
      rootEl?.addEventListener("keyup", onSelectionActivity);
      rootEl?.addEventListener("input", onSelectionActivity);
      rootEl?.addEventListener("click", onSelectionActivity);
      onSelectionActivity();
      return () => {
        if (typeof document !== "undefined") {
          document.removeEventListener("selectionchange", onSelectionActivity);
        }
        rootEl?.removeEventListener("keyup", onSelectionActivity);
        rootEl?.removeEventListener("input", onSelectionActivity);
        rootEl?.removeEventListener("click", onSelectionActivity);
      };
    }

    let unsubscribe: (() => void) | null = null;
    let rafId: number | null = null;
    let cancelled = false;

    const trySubscribe = (attemptsRemaining: number): void => {
      if (cancelled) return;
      const handle = articleEditorRef.current;
      if (handle) {
        unsubscribe = handle.subscribeSelectionChange(onSelectionActivity);
        return;
      }
      if (attemptsRemaining > 0 && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => trySubscribe(attemptsRemaining - 1));
      }
    };

    trySubscribe(10);

    return () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      unsubscribe?.();
    };
  }, [
    articleEditorRef,
    canvasRootRef,
    documentId,
    documentKind,
    hasReceivedDocument,
    mode,
    onClearActiveTrigger,
    onSelectionActivity,
  ]);
}

export interface UseMobileEditorListenersOptions {
  readonly documentId: string;
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
  readonly hasReceivedDocument: boolean;
  readonly imeSuppressed: boolean;
  readonly comments: readonly EntityCommentRecord[];
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly scrollTrackerRef: React.RefObject<ScrollDirectionTracker>;
  readonly lastTocJsonRef: React.RefObject<string>;
  readonly lastProgressEmittedRef: React.RefObject<number>;
  readonly keyboardInsetPxRef: React.RefObject<number>;
  readonly onFlushBeforeBackground: () => void;
  readonly onSelectionActivity: () => void;
  readonly onClearActiveTrigger: () => void;
}

/**
 * Manages DOM & editor lifecycle listeners for the bare mobile canvas:
 * pagehide/visibilitychange flush, TOC emission, throttled read-mode scroll reporting,
 * highlight note-dot sync, IME suppression, and typed ArticleEditorHandle / Outline observers.
 */
export function useMobileEditorListeners(options: UseMobileEditorListenersOptions): void {
  const {
    documentId,
    documentKind,
    mode,
    hasReceivedDocument,
    imeSuppressed,
    comments,
    tocHeadings,
    canvasRootRef,
    articleEditorRef,
    scrollTrackerRef,
    lastTocJsonRef,
    lastProgressEmittedRef,
    keyboardInsetPxRef,
    onFlushBeforeBackground,
    onSelectionActivity,
    onClearActiveTrigger,
  } = options;

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === "hidden") {
        onFlushBeforeBackground();
      }
    };
    window.addEventListener("pagehide", onFlushBeforeBackground);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", onFlushBeforeBackground);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [onFlushBeforeBackground]);

  useEffect(() => {
    const container = canvasRootRef.current;
    if (!container) return;
    articleEditorRef.current?.setImeSuppressed(imeSuppressed);
    syncProseMirrorImeSuppression(container, imeSuppressed);
    if (!imeSuppressed || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      articleEditorRef.current?.setImeSuppressed(true);
      syncProseMirrorImeSuppression(container, true);
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [articleEditorRef, canvasRootRef, documentId, documentKind, hasReceivedDocument, imeSuppressed, mode]);

  useEffect(() => {
    if (!hasReceivedDocument || documentKind === DOCUMENT_KINDS.byKey.Outline || mode !== MOBILE_CANVAS_MODES.byKey.Read) return;
    const container = canvasRootRef.current;
    if (!container) return;
    syncReadModeCommentNoteDots(container, comments);
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver((records) => {
      const hasMarkMutation = records.some(
        (record) =>
          [...record.addedNodes].some(containsCommentMarkNode) ||
          [...record.removedNodes].some(containsCommentMarkNode),
      );
      if (hasMarkMutation) {
        syncReadModeCommentNoteDots(container, comments);
      }
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [canvasRootRef, comments, documentId, documentKind, hasReceivedDocument, mode]);

  useEffect(() => {
    if (!hasReceivedDocument || isPreloadDocId(documentId) || documentKind === DOCUMENT_KINDS.byKey.Outline) return;
    const serialized = JSON.stringify({ documentId, headings: tocHeadings });
    if (serialized === lastTocJsonRef.current) return;
    lastTocJsonRef.current = serialized;
    postMobileCanvasMessage({
      kind: "toc_updated",
      documentId,
      headings: [...tocHeadings],
    });
  }, [documentId, documentKind, hasReceivedDocument, lastTocJsonRef, tocHeadings]);

  useReadModeScrollReporter({
    documentId,
    hasReceivedDocument,
    mode,
    scrollTrackerRef,
    lastProgressEmittedRef,
  });

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (!hasReceivedDocument || mode !== MOBILE_CANVAS_MODES.byKey.Read || isPreloadDocId(documentId)) return;
    const container = canvasRootRef.current;
    if (!container) return;
    return observeReadSelection({
      documentId,
      container,
      emit: (message) => postMobileCanvasMessage(message),
    });
  }, [canvasRootRef, documentId, hasReceivedDocument, mode]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (!hasReceivedDocument || mode !== MOBILE_CANVAS_MODES.byKey.Edit) return;
    const calibrateCaret = (): void => {
      calibrateCaretForKeyboardInset({ insetPx: keyboardInsetPxRef.current });
    };
    document.addEventListener("selectionchange", calibrateCaret);
    document.addEventListener("focusin", calibrateCaret);
    calibrateCaret();
    return () => {
      document.removeEventListener("selectionchange", calibrateCaret);
      document.removeEventListener("focusin", calibrateCaret);
    };
  }, [documentId, hasReceivedDocument, keyboardInsetPxRef, mode]);

  useEditSelectionSubscription({
    documentId,
    documentKind,
    mode,
    hasReceivedDocument,
    canvasRootRef,
    articleEditorRef,
    onSelectionActivity,
    onClearActiveTrigger,
  });
}
