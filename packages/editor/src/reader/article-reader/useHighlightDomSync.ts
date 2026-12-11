import type {
  AdeThreadBinding,
  DocumentHighlight,
  HighlightId,
  ReaderTypographyPrefs,
} from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import type { MarginaliaAnchorPosition } from "../../core/MarginaliaOverlay.tsx";
import { scrollElementWithinScrollParent, unwrapInkadeMarks } from "./reader-dom-helpers.ts";
import { syncReaderDomHighlights } from "./reader-utils.ts";

export interface UseHighlightDomSyncOptions {
  readonly proseRef: React.RefObject<HTMLDivElement | null>;
  readonly highlights: readonly DocumentHighlight[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly renderedMarkdown: string;
  readonly prefs: ReaderTypographyPrefs;
  readonly hoveredHighlightId?: HighlightId | null | undefined;
}

export function useHighlightDomSync({
  proseRef,
  highlights,
  bindings,
  renderedMarkdown,
  prefs,
  hoveredHighlightId: controlledHoveredHighlightId,
}: UseHighlightDomSyncOptions) {
  const [anchorPositions, setAnchorPositions] = useState<readonly MarginaliaAnchorPosition[]>([]);
  const [activeHighlightId, setActiveHighlightId] = useState<HighlightId | null>(null);
  const [hoveredHighlightId, setHoveredHighlightId] = useState<HighlightId | null>(null);
  const effectiveHoveredHighlightId =
    controlledHoveredHighlightId !== undefined ? controlledHoveredHighlightId : hoveredHighlightId;

  useLayoutEffect(() => {
    const container = proseRef.current;
    if (!container) return;

    const nextPositions = syncReaderDomHighlights(container, highlights, bindings);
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
    highlights,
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
    const focusedId = effectiveHoveredHighlightId ?? activeHighlightId;
    for (const mark of container.querySelectorAll<HTMLElement>("mark[data-highlight-id]")) {
      const hlId = mark.getAttribute("data-highlight-id");
      if (!hlId) continue;
      if (focusedId === hlId) {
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
  }, [activeHighlightId, bindings, effectiveHoveredHighlightId, highlights, proseRef, renderedMarkdown]);

  const handleJumpToHighlight = useCallback(
    (highlightId: HighlightId): void => {
      setActiveHighlightId(highlightId);
      const el = proseRef.current?.querySelector<HTMLElement>(
        `mark[data-highlight-id="${CSS.escape(highlightId)}"]`,
      );
      scrollElementWithinScrollParent(el, "center");
    },
    [proseRef],
  );

  return {
    anchorPositions,
    activeHighlightId,
    setActiveHighlightId,
    hoveredHighlightId: effectiveHoveredHighlightId,
    setHoveredHighlightId,
    handleJumpToHighlight,
  };
}
