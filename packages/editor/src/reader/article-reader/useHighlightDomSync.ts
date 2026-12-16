import type {
  AdeThreadBinding,
  EntityCommentId,
  EntityCommentRecord,
  ReaderTypographyPrefs,
} from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { readCommentMarkId, type MarginaliaAnchorPosition } from "../../core/MarginaliaOverlay.tsx";
import { scrollElementWithinScrollParent, unwrapInkadeMarks } from "./reader-dom-helpers.ts";
import { syncReaderDomHighlights } from "./reader-utils.ts";

export interface UseHighlightDomSyncOptions {
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly comments: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly renderedMarkdown: string;
  readonly prefs: ReaderTypographyPrefs;
  readonly hoveredCommentId?: EntityCommentId | null | undefined;
}

export function useHighlightDomSync({
  proseRef,
  comments,
  bindings,
  renderedMarkdown,
  prefs,
  hoveredCommentId: controlledHoveredCommentId,
}: UseHighlightDomSyncOptions) {
  const [anchorPositions, setAnchorPositions] = useState<readonly MarginaliaAnchorPosition[]>([]);
  const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
  const [hoveredCommentId, setHoveredCommentId] = useState<EntityCommentId | null>(null);
  const effectiveHoveredCommentId =
    controlledHoveredCommentId !== undefined ? controlledHoveredCommentId : hoveredCommentId;

  useLayoutEffect(() => {
    const container = proseRef.current;
    if (!container) return;

    const nextPositions = syncReaderDomHighlights(container, comments, bindings);
    setAnchorPositions((prev) => {
      if (
        prev.length === nextPositions.length &&
        prev.every(
          (p, i) =>
            p.kind === nextPositions[i]?.kind &&
            p.id === nextPositions[i]?.id &&
            Math.abs(p.top - (nextPositions[i]?.top ?? 0)) < 1,
        )
      ) {
        return prev;
      }
      return nextPositions;
    });

    return () => {
      unwrapInkadeMarks(container);
    };
  }, [
    comments,
    bindings,
    renderedMarkdown,
    prefs.fontFamily,
    prefs.fontSize,
    prefs.measure,
    prefs.paper,
    proseRef,
  ]);

  useEffect(() => {
    const container = proseRef.current;
    if (!container) return;
    const focusedId = effectiveHoveredCommentId ?? activeCommentId;
    for (const mark of container.querySelectorAll<HTMLElement>(
      "mark[data-comment-id], mark[data-highlight-id]",
    )) {
      const commentId = readCommentMarkId(mark);
      if (!commentId) continue;
      if (focusedId === commentId) {
        mark.setAttribute("data-active", "true");
        mark.removeAttribute("data-dimmed");
      } else if (focusedId) {
        mark.removeAttribute("data-active");
        mark.setAttribute("data-dimmed", "true");
      } else {
        mark.removeAttribute("data-active");
        mark.removeAttribute("data-dimmed");
      }
    }
  }, [activeCommentId, bindings, comments, effectiveHoveredCommentId, proseRef, renderedMarkdown]);

  const handleJumpToComment = useCallback(
    (commentId: EntityCommentId): void => {
      setActiveCommentId(commentId);
      const escaped = CSS.escape(commentId);
      const el =
        proseRef.current?.querySelector<HTMLElement>(`mark[data-comment-id="${escaped}"]`) ??
        proseRef.current?.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
      scrollElementWithinScrollParent(el, "center");
    },
    [proseRef],
  );

  return {
    anchorPositions,
    activeCommentId,
    setActiveCommentId,
    hoveredCommentId: effectiveHoveredCommentId,
    setHoveredCommentId,
    handleJumpToComment,
  };
}
