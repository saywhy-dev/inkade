import type {
  DocumentId,
  EntityCommentId,
  EntityCommentRecord,
  OutlineNodeId,
  TocEntry,
} from "@inkade/core";
import type React from "react";
import { useEffect, useRef } from "react";

export function useDocumentFocusScroll({
  documentId,
  focusNodeId,
  focusHeading,
  focusCommentId,
  toc,
  activeComments,
  scrollToHeading,
  scrollToComment,
  setHighlightedNodeId,
  setActiveCommentId,
}: {
  readonly documentId?: DocumentId | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHeading?: string | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
  readonly toc: readonly TocEntry[];
  readonly activeComments: readonly EntityCommentRecord[];
  readonly scrollToHeading: (entry: TocEntry) => void;
  readonly scrollToComment: (commentId: EntityCommentId) => void;
  readonly setHighlightedNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setActiveCommentId: React.Dispatch<React.SetStateAction<EntityCommentId | null>>;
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

  const appliedFocusCommentRef = useRef<string | null>(null);
  useEffect(() => {
    appliedFocusCommentRef.current = null;
    setActiveCommentId(focusCommentId ?? null);
  }, [documentId, focusCommentId, setActiveCommentId]);

  useEffect(() => {
    if (!focusCommentId || !documentId || activeComments.length === 0) return;
    const key = `${documentId}:${focusCommentId}`;
    if (appliedFocusCommentRef.current === key) return;
    if (!activeComments.some((c) => c.id === focusCommentId)) return;
    appliedFocusCommentRef.current = key;
    setActiveCommentId(focusCommentId);
    const timer = setTimeout(() => scrollToComment(focusCommentId), 120);
    return () => clearTimeout(timer);
  }, [activeComments, documentId, focusCommentId, scrollToComment, setActiveCommentId]);
}
