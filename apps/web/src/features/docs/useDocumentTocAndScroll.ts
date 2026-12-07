import type {
  DocumentHighlight,
  DocumentId,
  DocumentRecord,
  HighlightId,
  OutlineNodeId,
  TocEntry,
  UpdateViewerContextInput,
} from "@inkade/core";
import { useInkadeClient } from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useDebounceCallback } from "usehooks-ts";
import {
  computeDocumentReadingStats,
  extractDocumentHeadings,
} from "../shell/daily-studio.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { type ActiveHeadingStore, scrollContainerToElement } from "./active-heading-store.ts";

export interface UseDocumentTocAndScrollOptions {
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly editing: boolean;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly autosaveStatus: "idle" | "saving" | "saved" | "unsaved";
  readonly draftMarkdown: string;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHeading?: string | undefined;
  readonly focusHighlightId?: HighlightId | undefined;
  readonly activeHighlights: readonly DocumentHighlight[];
  readonly highlightedNodeId: OutlineNodeId | null;
  readonly setHighlightedNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly activeHighlightId: HighlightId | null;
  readonly setActiveHighlightId: React.Dispatch<React.SetStateAction<HighlightId | null>>;
  readonly shareViewerContext: boolean;
  readonly selectedReaderQuote: string | null;
  readonly showAgentDiff: boolean;
  readonly primaryScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly tocJumpLockUntilRef: React.MutableRefObject<number>;
  readonly activeHeadingStore: ActiveHeadingStore;
}

export function useDocumentTocAndScroll({
  documentId,
  doc,
  editing,
  isReadOnly,
  isDirty,
  autosaveStatus,
  draftMarkdown,
  focusNodeId,
  focusHeading,
  focusHighlightId,
  activeHighlights,
  highlightedNodeId,
  setHighlightedNodeId,
  activeHighlightId,
  setActiveHighlightId,
  shareViewerContext,
  selectedReaderQuote,
  showAgentDiff,
  primaryScrollRef,
  tocJumpLockUntilRef,
  activeHeadingStore,
}: UseDocumentTocAndScrollOptions) {
  const client = useInkadeClient();

  const toc = useMemo(() => {
    if (!doc) return [];
    return extractDocumentHeadings(editing ? draftMarkdown : doc.contentMarkdown, doc.title, 3);
  }, [doc, editing, draftMarkdown]);

  const readingStats = useMemo(
    () => computeDocumentReadingStats(editing ? draftMarkdown : (doc?.contentMarkdown ?? "")),
    [editing, draftMarkdown, doc?.contentMarkdown],
  );

  const scrollToHeading = useCallback(
    (entry: TocEntry) => {
      if (typeof performance !== "undefined") {
        tocJumpLockUntilRef.current = performance.now() + 1000;
      }
      activeHeadingStore.set(entry.slug);
      const container = primaryScrollRef.current;
      if (!container) return;
      const byId = container.querySelector<HTMLElement>(`#${CSS.escape(entry.slug)}`);
      if (byId) {
        scrollContainerToElement(container, byId, "start", 20);
        return;
      }
      const pmHeadings = container.querySelectorAll<HTMLElement>(
        ".ProseMirror h1, .ProseMirror h2, .ProseMirror h3",
      );
      const normalized = entry.text.trim().toLowerCase();
      for (const el of pmHeadings) {
        if ((el.textContent ?? "").trim().toLowerCase() === normalized) {
          scrollContainerToElement(container, el, "start", 20);
          return;
        }
      }
    },
    [activeHeadingStore, primaryScrollRef, tocJumpLockUntilRef],
  );

  const scrollToHighlight = useCallback(
    (highlightId: HighlightId) => {
      const container = primaryScrollRef.current;
      const el = container?.querySelector<HTMLElement>(
        `mark[data-highlight-id="${CSS.escape(highlightId)}"]`,
      );
      scrollContainerToElement(container, el ?? null, "center");
    },
    [primaryScrollRef],
  );

  useEffect(() => {
    setHighlightedNodeId(focusNodeId ?? null);
    if (!focusNodeId) return;
    const timer = setTimeout(() => {
      setHighlightedNodeId((curr) => (curr === focusNodeId ? null : curr));
    }, 3500);
    return () => clearTimeout(timer);
  }, [documentId, focusNodeId, setHighlightedNodeId]);

  const appliedFocusHeadingRef = useRef<string | null>(null);
  useEffect(() => {
    appliedFocusHeadingRef.current = null;
  }, [documentId, focusHeading]);

  useEffect(() => {
    if (!focusHeading || toc.length === 0) return;
    const key = `${documentId}:${focusHeading}`;
    if (appliedFocusHeadingRef.current === key) return;
    const leaf =
      focusHeading
        .split(/\s*[>/]\s*/)
        .filter(Boolean)
        .at(-1)
        ?.trim()
        .toLowerCase() ?? focusHeading.trim().toLowerCase();
    const matched = toc.find(
      (entry) =>
        entry.slug.toLowerCase() === leaf || entry.text.trim().toLowerCase() === leaf,
    );
    if (!matched) return;
    appliedFocusHeadingRef.current = key;
    const timer = setTimeout(() => scrollToHeading(matched), 120);
    return () => clearTimeout(timer);
  }, [documentId, focusHeading, scrollToHeading, toc]);

  const appliedFocusHighlightRef = useRef<string | null>(null);
  useEffect(() => {
    appliedFocusHighlightRef.current = null;
    setActiveHighlightId(focusHighlightId ?? null);
  }, [documentId, focusHighlightId, setActiveHighlightId]);

  useEffect(() => {
    if (!focusHighlightId || !documentId || activeHighlights.length === 0) return;
    const key = `${documentId}:${focusHighlightId}`;
    if (appliedFocusHighlightRef.current === key) return;
    const exists = activeHighlights.some((h) => h.id === focusHighlightId);
    if (!exists) return;
    appliedFocusHighlightRef.current = key;
    setActiveHighlightId(focusHighlightId);
    const timer = setTimeout(() => scrollToHighlight(focusHighlightId), 120);
    return () => clearTimeout(timer);
  }, [activeHighlights, documentId, focusHighlightId, scrollToHighlight, setActiveHighlightId]);

  const activeHeadingSlug = useSyncExternalStore(
    (listener) => activeHeadingStore.subscribe(listener),
    () => activeHeadingStore.getSnapshot(),
    () => activeHeadingStore.getSnapshot(),
  );

  useEffect(() => {
    const state = isReadOnly
      ? "readonly"
      : autosaveStatus === "saving"
        ? "saving"
        : isDirty || autosaveStatus === "unsaved"
          ? "unsaved"
          : "saved";
    useWorkspaceShellStore.getState().setReportedSaveState({
      state,
      leaveLosesWork: !isReadOnly && (isDirty || state === "saving" || state === "unsaved"),
    });
  }, [autosaveStatus, isDirty, isReadOnly]);

  useEffect(() => {
    if (!doc) return;
    useWorkspaceShellStore.getState().setReportedPlace({
      documentId: doc.id,
      ...(activeHeadingSlug ? { headingSlug: activeHeadingSlug } : {}),
      ...(highlightedNodeId ? { nodeId: highlightedNodeId } : {}),
      ...(activeHighlightId ? { highlightId: activeHighlightId } : {}),
    });
  }, [activeHeadingSlug, activeHighlightId, doc, highlightedNodeId]);

  const viewerContextWasSharedRef = useRef(false);
  const dispatchViewerContext = useCallback(
    (payload: UpdateViewerContextInput) => {
      void client.documents.updateViewerContext(payload).catch(() => { /* best-effort viewer telemetry */ });
    },
    [client.documents],
  );
  const sendViewerContext = useDebounceCallback(dispatchViewerContext, 500);

  useEffect(() => {
    if (!shareViewerContext || !doc) {
      sendViewerContext.cancel();
      if (viewerContextWasSharedRef.current) {
        viewerContextWasSharedRef.current = false;
        void client.documents
          .updateViewerContext({ documentId: null, viewMode: "reader" })
          .catch(() => { /* best-effort cleanup on unmount */ });
      }
      return;
    }

    viewerContextWasSharedRef.current = true;
    const activeHl = activeHighlightId
      ? activeHighlights.find((h) => h.id === activeHighlightId) ?? null
      : null;
    const payload: UpdateViewerContextInput = {
      documentId: doc.id,
      viewMode:
        doc.kind === "outline"
          ? "outline"
          : showAgentDiff
            ? "diff"
            : editing
              ? "editor"
              : "reader",
      headingSlug: activeHeadingSlug ?? null,
      activeNodeId: highlightedNodeId ?? null,
      selectedQuote: selectedReaderQuote ?? activeHl?.quote ?? null,
      selectedHighlightId: activeHighlightId ?? null,
    };
    sendViewerContext(payload);

    const keepAliveTimer = window.setInterval(() => {
      void client.documents.updateViewerContext(payload).catch(() => { /* best-effort viewer telemetry */ });
    }, 15_000);
    return () => {
      window.clearInterval(keepAliveTimer);
    };
  }, [
    activeHeadingSlug,
    activeHighlightId,
    activeHighlights,
    client.documents,
    doc,
    editing,
    highlightedNodeId,
    selectedReaderQuote,
    sendViewerContext,
    shareViewerContext,
    showAgentDiff,
  ]);

  useEffect(() => {
    return () => {
      sendViewerContext.cancel();
      if (viewerContextWasSharedRef.current) {
        viewerContextWasSharedRef.current = false;
        void client.documents
          .updateViewerContext({ documentId: null, viewMode: "reader" })
          .catch(() => { /* best-effort cleanup on unmount */ });
      }
    };
  }, [client.documents, sendViewerContext]);

  useEffect(() => {
    const container = primaryScrollRef.current;
    if (!container || toc.length === 0) {
      activeHeadingStore.set(null);
      return;
    }
    const updateActiveFromScroll = () => {
      if (typeof performance !== "undefined" && performance.now() < tocJumpLockUntilRef.current) {
        return;
      }
      const containerTop = container.getBoundingClientRect().top;
      let currentSlug: string | null = toc[0]?.slug ?? null;
      const headingEls = container.querySelectorAll<HTMLElement>(
        "h1[id], h2[id], h3[id], .ProseMirror h1, .ProseMirror h2, .ProseMirror h3",
      );
      for (const el of headingEls) {
        const rect = el.getBoundingClientRect();
        if (rect.top - containerTop <= 140) {
          if (el.id) {
            currentSlug = el.id;
          } else {
            const text = (el.textContent ?? "").trim().toLowerCase();
            const matched = toc.find((entry) => entry.text.trim().toLowerCase() === text);
            if (matched) currentSlug = matched.slug;
          }
        }
      }
      if (
        container.scrollTop > 0 &&
        container.scrollHeight - (container.scrollTop + container.clientHeight) <= 8
      ) {
        currentSlug = toc[toc.length - 1]?.slug ?? currentSlug;
      }
      activeHeadingStore.set(currentSlug);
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

  return {
    toc,
    readingStats,
    scrollToHeading,
    scrollToHighlight,
  };
}
