import type {
  DocumentHighlight,
  DocumentKind,
  MobileCanvasMode,
  MobileCanvasTocHeading,
} from "@inkade/core";
import type React from "react";
import { useEffect } from "react";
import {
  findArticleTipTapEditor,
  type TipTapEditorLike,
} from "./mobile-editor-article-commands.ts";
import {
  isPreloadDocId,
  postMobileCanvasMessage,
  syncProseMirrorImeSuppression,
  type ScrollDirectionTracker,
} from "./mobile-editor-protocol.ts";

const SCROLL_EMIT_THROTTLE_MS = 100;

function containsHighlightMarkNode(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return el.matches("mark[data-highlight-id]") || el.querySelector("mark[data-highlight-id]") !== null;
}

/**
 * Marks ONLY the final non-whitespace `<mark data-highlight-id="...">` fragment of each
 * annotated highlight with `data-has-note="true"`, clearing stale flags on all earlier
 * or whitespace-only fragments so multi-fragment highlights (e.g. spanning inline `<code>`)
 * render a single trailing note dot.
 */
export function syncReadModeHighlightNoteDots(
  container: HTMLElement,
  highlights: readonly DocumentHighlight[],
): void {
  const idsWithNotes = new Set<string>(
    highlights.filter((hl) => hl.noteMarkdown.trim().length > 0).map((hl) => hl.id),
  );
  const marks = container.querySelectorAll<HTMLElement>("mark[data-highlight-id]");
  const lastMarkByHighlightId = new Map<string, HTMLElement>();

  for (const mark of marks) {
    mark.removeAttribute("data-has-note");
    const id = mark.getAttribute("data-highlight-id");
    if (!id || !idsWithNotes.has(id)) continue;
    if ((mark.textContent ?? "").trim().length === 0) continue;
    lastMarkByHighlightId.set(id, mark);
  }

  for (const tailMark of lastMarkByHighlightId.values()) {
    tailMark.setAttribute("data-has-note", "true");
  }
}

export interface UseMobileEditorListenersOptions {
  readonly documentId: string;
  readonly documentKind: DocumentKind;
  readonly mode: MobileCanvasMode;
  readonly hasReceivedDocument: boolean;
  readonly imeSuppressed: boolean;
  readonly highlights: readonly DocumentHighlight[];
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollTrackerRef: React.RefObject<ScrollDirectionTracker>;
  readonly lastTocJsonRef: React.RefObject<string>;
  readonly lastProgressEmittedRef: React.RefObject<number>;
  readonly onFlushBeforeBackground: () => void;
  readonly onSelectionActivity: () => void;
  readonly onClearActiveTrigger: () => void;
}

/**
 * Manages DOM & editor lifecycle listeners for the bare mobile canvas:
 * pagehide/visibilitychange flush, TOC emission, throttled read-mode scroll reporting,
 * and TipTap/ProseMirror selection + trigger observers.
 */
export function useMobileEditorListeners({
  documentId,
  documentKind,
  mode,
  hasReceivedDocument,
  imeSuppressed,
  highlights,
  tocHeadings,
  canvasRootRef,
  scrollTrackerRef,
  lastTocJsonRef,
  lastProgressEmittedRef,
  onFlushBeforeBackground,
  onSelectionActivity,
  onClearActiveTrigger,
}: UseMobileEditorListenersOptions): void {
  // Flush dirty edits on pagehide or background visibility transition.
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

  // Keep `inputmode="none"` synced onto existing and newly mounted `.ProseMirror` editors while IME is suppressed.
  useEffect(() => {
    const container = canvasRootRef.current;
    if (!container) return;
    syncProseMirrorImeSuppression(container, imeSuppressed);
    if (!imeSuppressed || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      syncProseMirrorImeSuppression(container, true);
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [canvasRootRef, documentId, documentKind, hasReceivedDocument, imeSuppressed, mode]);

  // Annotate only the final non-whitespace fragment of each annotated read-mode highlight.
  useEffect(() => {
    if (!hasReceivedDocument || documentKind === "outline" || mode !== "read") return;
    const container = canvasRootRef.current;
    if (!container) return;
    syncReadModeHighlightNoteDots(container, highlights);
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver((records) => {
      const hasMarkMutation = records.some(
        (record) =>
          [...record.addedNodes].some(containsHighlightMarkNode) ||
          [...record.removedNodes].some(containsHighlightMarkNode),
      );
      if (hasMarkMutation) {
        syncReadModeHighlightNoteDots(container, highlights);
      }
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [canvasRootRef, documentId, documentKind, hasReceivedDocument, highlights, mode]);

  // Emit TOC updates whenever article headings change.
  useEffect(() => {
    if (!hasReceivedDocument || isPreloadDocId(documentId) || documentKind === "outline") return;
    const serialized = JSON.stringify({ documentId, headings: tocHeadings });
    if (serialized === lastTocJsonRef.current) return;
    lastTocJsonRef.current = serialized;
    postMobileCanvasMessage({
      kind: "toc_updated",
      documentId,
      headings: [...tocHeadings],
    });
  }, [documentId, documentKind, hasReceivedDocument, lastTocJsonRef, tocHeadings]);

  // Throttled Read-Mode scroll direction & reading progress reporting.
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    if (!hasReceivedDocument || mode !== "read") return;

    let throttleTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingTrailing = false;
    let lastReportedDirection: "up" | "down" | null = null;
    let lastReportedScrollY = 0;

    const emitScrollSample = (): void => {
      const scrollY = Math.max(0, window.scrollY || document.documentElement.scrollTop || 0);
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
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
      if (sample.direction !== null) {
        lastReportedDirection = sample.direction;
        lastReportedScrollY = sample.scrollY;
        postMobileCanvasMessage({
          kind: "scroll_direction",
          direction: sample.direction,
          scrollY: sample.scrollY,
        });
        return;
      }

      const crossedQuickView =
        (sample.scrollY > 24 && lastReportedScrollY <= 24) ||
        (sample.scrollY <= 16 && lastReportedScrollY > 16);
      const crossedChrome =
        (sample.scrollY > 48 && lastReportedScrollY <= 48) ||
        (sample.scrollY <= 4 && lastReportedScrollY > 4);
      const movedEnough =
        lastReportedDirection !== null && Math.abs(sample.scrollY - lastReportedScrollY) >= 16;

      if (crossedQuickView || crossedChrome || movedEnough) {
        let inferredDirection: "up" | "down" = lastReportedDirection ?? "down";
        if (sample.scrollY <= 4 || sample.scrollY < lastReportedScrollY) {
          inferredDirection = "up";
        } else if (sample.scrollY > lastReportedScrollY) {
          inferredDirection = "down";
        }
        lastReportedDirection = inferredDirection;
        lastReportedScrollY = sample.scrollY;
        postMobileCanvasMessage({
          kind: "scroll_direction",
          direction: inferredDirection,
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
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer);
      }
    };
  }, [documentId, hasReceivedDocument, lastProgressEmittedRef, mode, scrollTrackerRef]);

  // Subscribe to TipTap / ProseMirror selection updates in Edit Mode.
  useEffect(() => {
    if (!hasReceivedDocument || mode !== "edit") {
      onClearActiveTrigger();
      return;
    }

    if (documentKind === "outline") {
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

    let boundEditor: TipTapEditorLike | null = null;
    let rafId: number | null = null;
    let cancelled = false;

    const tryBindEditor = (attemptsRemaining: number): void => {
      if (cancelled) return;
      const found = findArticleTipTapEditor(canvasRootRef.current);
      if (found) {
        boundEditor = found;
        found.on("selectionUpdate", onSelectionActivity);
        found.on("transaction", onSelectionActivity);
        onSelectionActivity();
        return;
      }
      if (attemptsRemaining > 0 && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => tryBindEditor(attemptsRemaining - 1));
      }
    };

    tryBindEditor(10);

    return () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      if (boundEditor && !boundEditor.isDestroyed) {
        boundEditor.off("selectionUpdate", onSelectionActivity);
        boundEditor.off("transaction", onSelectionActivity);
      }
    };
  }, [
    canvasRootRef,
    documentId,
    documentKind,
    hasReceivedDocument,
    mode,
    onClearActiveTrigger,
    onSelectionActivity,
  ]);
}
