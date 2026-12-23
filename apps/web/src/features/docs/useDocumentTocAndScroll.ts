import type {
  DocumentId,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  OutlineNodeId,
  TocEntry,
  DocumentAutosaveStatus,
} from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { computeDocumentReadingStats, extractDocumentHeadings } from "../shell/daily-studio.ts";
import { type ActiveHeadingStore, scrollContainerToElement } from "./active-heading-store.ts";
import { useDocumentFocusScroll } from "./useDocumentFocusScroll.ts";
import { useDocumentViewerTelemetry } from "./useDocumentViewerTelemetry.ts";

export interface UseDocumentTocAndScrollOptions {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly autosaveStatus: DocumentAutosaveStatus;
  readonly draftMarkdown: string;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHeading?: string | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
  readonly activeComments: readonly EntityCommentRecord[];
  readonly highlightedNodeId: OutlineNodeId | null;
  readonly setHighlightedNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly activeCommentId: EntityCommentId | null;
  readonly setActiveCommentId: React.Dispatch<React.SetStateAction<EntityCommentId | null>>;
  readonly shareViewerContext: boolean;
  readonly selectedReaderQuote: string | null;
  readonly showAgentDiff: boolean;
  readonly primaryScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly tocJumpLockUntilRef: React.MutableRefObject<number>;
  readonly activeHeadingStore: ActiveHeadingStore;
}

function resolveScrolledHeadingSlug(container: HTMLDivElement, toc: readonly TocEntry[]): string | null {
  const containerTop = container.getBoundingClientRect().top;
  let currentSlug: string | null = toc[0]?.slug ?? null;
  const headingEls = container.querySelectorAll<HTMLElement>(
    "h1[id], h2[id], h3[id], .ProseMirror h1, .ProseMirror h2, .ProseMirror h3",
  );
  for (const el of headingEls) {
    if (el.getBoundingClientRect().top - containerTop <= 140) {
      if (el.id) {
        currentSlug = el.id;
      } else {
        const text = (el.textContent ?? "").trim().toLowerCase();
        const matched = toc.find((entry) => entry.text.trim().toLowerCase() === text);
        if (matched) currentSlug = matched.slug;
      }
    }
  }
  if (container.scrollTop > 0 && container.scrollHeight - (container.scrollTop + container.clientHeight) <= 8) {
    currentSlug = toc[toc.length - 1]?.slug ?? currentSlug;
  }
  return currentSlug;
}

export function useDocumentTocAndScroll(options: UseDocumentTocAndScrollOptions) {
  const {
    documentId, doc, editing, isReadOnly, isDirty, autosaveStatus, draftMarkdown,
    focusNodeId, focusHeading, focusCommentId, activeComments, highlightedNodeId,
    setHighlightedNodeId, activeCommentId, setActiveCommentId, shareViewerContext,
    selectedReaderQuote, showAgentDiff, primaryScrollRef, tocJumpLockUntilRef, activeHeadingStore,
  } = options;

  const toc = useMemo(
    () => (doc ? extractDocumentHeadings(editing ? draftMarkdown : doc.contentMarkdown, doc.title, 3) : []),
    [doc, editing, draftMarkdown],
  );
  const readingStats = useMemo(
    () => computeDocumentReadingStats(editing ? draftMarkdown : (doc?.contentMarkdown ?? "")),
    [editing, draftMarkdown, doc?.contentMarkdown],
  );

  const scrollToHeading = useCallback(
    (entry: TocEntry) => {
      if (typeof performance !== "undefined") tocJumpLockUntilRef.current = performance.now() + 1000;
      activeHeadingStore.set(entry.slug);
      const container = primaryScrollRef.current;
      if (!container) return;
      const byId = container.querySelector<HTMLElement>(`#${CSS.escape(entry.slug)}`);
      if (byId) {
        scrollContainerToElement(container, byId, "start", 20);
        return;
      }
      const normalized = entry.text.trim().toLowerCase();
      for (const el of container.querySelectorAll<HTMLElement>(".ProseMirror h1, .ProseMirror h2, .ProseMirror h3")) {
        if ((el.textContent ?? "").trim().toLowerCase() === normalized) {
          scrollContainerToElement(container, el, "start", 20);
          return;
        }
      }
    },
    [activeHeadingStore, primaryScrollRef, tocJumpLockUntilRef],
  );

  const scrollToComment = useCallback(
    (commentId: EntityCommentId) => {
      const container = primaryScrollRef.current;
      const escaped = CSS.escape(commentId);
      const el =
        container?.querySelector<HTMLElement>(`mark[data-comment-id="${escaped}"]`) ??
        container?.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
      scrollContainerToElement(container, el ?? null, "center");
    },
    [primaryScrollRef],
  );

  useDocumentFocusScroll({
    documentId, focusNodeId, focusHeading, focusCommentId, toc, activeComments,
    scrollToHeading, scrollToComment, setHighlightedNodeId, setActiveCommentId,
  });

  const activeHeadingSlug = useSyncExternalStore(
    (listener) => activeHeadingStore.subscribe(listener),
    () => activeHeadingStore.getSnapshot(),
    () => activeHeadingStore.getSnapshot(),
  );

  useDocumentViewerTelemetry({
    doc, editing, isReadOnly, isDirty, autosaveStatus, activeHeadingSlug,
    highlightedNodeId, activeCommentId, activeComments, shareViewerContext,
    selectedReaderQuote, showAgentDiff,
  });

  useEffect(() => {
    const container = primaryScrollRef.current;
    if (!container || toc.length === 0) {
      activeHeadingStore.set(null);
      return;
    }
    const updateActiveFromScroll = () => {
      if (typeof performance !== "undefined" && performance.now() < tocJumpLockUntilRef.current) return;
      activeHeadingStore.set(resolveScrolledHeadingSlug(container, toc));
    };
    let rafId = 0;
    const onScroll = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        updateActiveFromScroll();
      });
    };
    const clearJumpLock = () => {
      tocJumpLockUntilRef.current = 0;
    };
    updateActiveFromScroll();
    container.addEventListener("scroll", onScroll, { passive: true });
    container.addEventListener("wheel", clearJumpLock, { passive: true });
    container.addEventListener("touchstart", clearJumpLock, { passive: true });
    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      container.removeEventListener("scroll", onScroll);
      container.removeEventListener("wheel", clearJumpLock);
      container.removeEventListener("touchstart", clearJumpLock);
    };
  }, [activeHeadingStore, doc?.id, toc, editing, documentId, primaryScrollRef, tocJumpLockUntilRef]);

  return { toc, readingStats, scrollToHeading, scrollToComment };
}
