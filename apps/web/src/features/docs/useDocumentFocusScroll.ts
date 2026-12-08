import type {
  DocumentHighlight,
  DocumentId,
  HighlightId,
  OutlineNodeId,
  TocEntry,
} from "@inkade/core";
import type React from "react";
import { useEffect, useRef } from "react";

export function useDocumentFocusScroll({
  documentId,
  focusNodeId,
  focusHeading,
  focusHighlightId,
  toc,
  activeHighlights,
  scrollToHeading,
  scrollToHighlight,
  setHighlightedNodeId,
  setActiveHighlightId,
}: {
  readonly documentId?: DocumentId | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHeading?: string | undefined;
  readonly focusHighlightId?: HighlightId | undefined;
  readonly toc: readonly TocEntry[];
  readonly activeHighlights: readonly DocumentHighlight[];
  readonly scrollToHeading: (entry: TocEntry) => void;
  readonly scrollToHighlight: (highlightId: HighlightId) => void;
  readonly setHighlightedNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setActiveHighlightId: React.Dispatch<React.SetStateAction<HighlightId | null>>;
}): void {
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
      (entry) => entry.slug.toLowerCase() === leaf || entry.text.trim().toLowerCase() === leaf,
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
    if (!activeHighlights.some((h) => h.id === focusHighlightId)) return;
    appliedFocusHighlightRef.current = key;
    setActiveHighlightId(focusHighlightId);
    const timer = setTimeout(() => scrollToHighlight(focusHighlightId), 120);
    return () => clearTimeout(timer);
  }, [activeHighlights, documentId, focusHighlightId, scrollToHighlight, setActiveHighlightId]);
}
