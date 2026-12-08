import type { DocumentHighlight, DocumentId, ReaderTypographyPrefs } from "@inkade/core";
import type { MarginaliaAnchorPosition } from "@inkade/editor";
import type React from "react";
import { useEffect, useState } from "react";

export interface UseEditorMarginaliaAnchorsOptions {
  readonly editing: boolean;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly activeHighlights: readonly DocumentHighlight[];
  readonly docId?: DocumentId | undefined;
  readonly draftMarkdown: string;
  readonly readerFont: ReaderTypographyPrefs["fontFamily"];
  readonly readerMeasure: ReaderTypographyPrefs["measure"];
}

function measureHighlightAnchors(container: HTMLDivElement): MarginaliaAnchorPosition[] {
  const hostRect = container.getBoundingClientRect();
  const marks = container.querySelectorAll<HTMLElement>("mark[data-highlight-id]");
  const seen = new Set<string>();
  const next: MarginaliaAnchorPosition[] = [];
  for (const mark of marks) {
    const hlId = mark.getAttribute("data-highlight-id");
    if (!hlId || seen.has(hlId)) continue;
    seen.add(hlId);
    const rect = mark.getBoundingClientRect();
    next.push({
      kind: "highlight",
      id: hlId,
      top: Math.max(0, Math.round(rect.top - hostRect.top)),
    });
  }
  return next;
}

export function useEditorMarginaliaAnchors({
  editing,
  editorHostRef,
  activeHighlights,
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
    const host = editorHostRef.current;
    if (!host) return;

    let rafId = 0;
    const measure = (): void => {
      const container = editorHostRef.current;
      if (!container) return;
      const next = measureHighlightAnchors(container);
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
      attributeFilter: ["data-highlight-id"],
    });

    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [activeHighlights, docId, draftMarkdown, editing, editorHostRef, readerFont, readerMeasure]);

  return editorAnchorPositions;
}
