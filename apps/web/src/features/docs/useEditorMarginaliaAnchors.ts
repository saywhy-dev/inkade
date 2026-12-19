import type { DocumentId, EntityCommentRecord, ReaderTypographyPrefs } from "@inkade/core";
import { readCommentMarkId, type MarginaliaAnchorPosition } from "@inkade/editor/core";
import type React from "react";
import { useEffect, useState } from "react";

export interface UseEditorMarginaliaAnchorsOptions {
  readonly editing: boolean;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly editorHostEl?: HTMLDivElement | null | undefined;
  readonly activeComments: readonly EntityCommentRecord[];
  readonly docId?: DocumentId | undefined;
  readonly draftMarkdown: string;
  readonly readerFont: ReaderTypographyPrefs["fontFamily"];
  readonly readerMeasure: ReaderTypographyPrefs["measure"];
}

function measureCommentAnchors(container: HTMLDivElement): MarginaliaAnchorPosition[] {
  const hostRect = container.getBoundingClientRect();
  const marks = container.querySelectorAll<HTMLElement>("mark[data-comment-id], mark[data-highlight-id]");
  const seen = new Set<string>();
  const next: MarginaliaAnchorPosition[] = [];
  for (const mark of marks) {
    const commentId = readCommentMarkId(mark);
    if (!commentId || seen.has(commentId)) continue;
    seen.add(commentId);
    const rect = mark.getBoundingClientRect();
    next.push({
      kind: "comment",
      id: commentId,
      top: Math.max(0, Math.round(rect.top - hostRect.top)),
    });
  }
  return next;
}

export function useEditorMarginaliaAnchors({
  editing,
  editorHostRef,
  editorHostEl,
  activeComments,
  docId,
  draftMarkdown,
  readerFont,
  readerMeasure,
}: UseEditorMarginaliaAnchorsOptions): readonly MarginaliaAnchorPosition[] {
  const [editorAnchorPositions, setEditorAnchorPositions] = useState<MarginaliaAnchorPosition[]>([]);

  useEffect(() => {
    if (!editing) {
      setEditorAnchorPositions([]);
      return;
    }
    const host = editorHostEl ?? editorHostRef.current;
    if (!host) return;

    let rafId = 0;
    const measure = (): void => {
      const container = editorHostEl ?? editorHostRef.current;
      if (!container) return;
      const next = measureCommentAnchors(container);
      setEditorAnchorPositions((prev) => {
        if (
          prev.length === next.length &&
          prev.every((p, idx) => p.id === next[idx]?.id && Math.abs(p.top - (next[idx]?.top ?? 0)) <= 1)
        ) {
          return prev;
        }
        return next;
      });
    };

    const scheduleMeasure = (): void => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    };

    scheduleMeasure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    ro?.observe(host);
    const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(scheduleMeasure) : null;
    mo?.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-comment-id", "data-highlight-id"],
    });

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [activeComments, docId, draftMarkdown, editing, editorHostEl, editorHostRef, readerFont, readerMeasure]);

  return editorAnchorPositions;
}
