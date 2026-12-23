import { READER_MEASURES, READER_PAPER_MODES } from "@inkade/core/pure";
import type { ReaderFontFamilyPref, ReaderMeasurePref } from "@inkade/core";
import { cn, INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReaderTypographyPrefs } from "./TypographyPopover.tsx";

/**
 * Container width thresholds matching the measure-qualified `@container doc-canvas`
 * rules in `packages/ui/src/theme/prose.css` so column 3 opens only when column 2
 * keeps its full reading measure without compression.
 */
const DOCUMENT_CANVAS_RAIL_MIN_WIDTH_BY_MEASURE: Readonly<Record<ReaderMeasurePref, number>> = {
  "65ch": 1056,
  "72ch": 1152,
  "88ch": 1320,
  full: Number.POSITIVE_INFINITY,
};

/**
 * Shared responsive viewport hook for distinguishing desktop (>= 768px) from mobile
 * (< 768px), so desktop never falls back to below-article marginalia dumps.
 */
export function useIsMdUp(): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(INKADE_MEDIA_QUERIES.md).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(INKADE_MEDIA_QUERIES.md);
    const update = (): void => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, []);

  return matches;
}

export interface DocumentCanvasFrameProps {
  readonly measure?: ReaderMeasurePref | undefined;
  readonly fontFamily?: ReaderFontFamilyPref | undefined;
  readonly paper?: ReaderTypographyPrefs["paper"] | undefined;
  /** Caller-side eligibility for showing the outer margin rail (e.g. rail/split/pdf state). */
  readonly hasMarginRail?: boolean | undefined;
  /** Optional full-measure header block rendered in column 2 above main prose and marginalia. */
  readonly header?: React.ReactNode | undefined;
  /** Main prose/outline body (+ backlinks) rendered in column 2. */
  readonly children: React.ReactNode;
  /** Optional outer marginalia rail rendered exclusively in column 3 when the measure-qualified width fits. */
  readonly marginRail?: React.ReactNode | undefined;
  /** Reports whether the 3-track outer margin rail is currently active. */
  readonly onMarginRailFitChange?: ((fits: boolean) => void) | undefined;
  readonly fullBleed?: boolean | undefined;
  readonly compactTop?: boolean | undefined;
  readonly className?: string | undefined;
  readonly gridClassName?: string | undefined;
  readonly mainClassName?: string | undefined;
  readonly headerClassName?: string | undefined;
}

export function DocumentCanvasFrame({
  measure = "72ch",
  fontFamily,
  paper = "default",
  hasMarginRail = false,
  header,
  children,
  marginRail,
  onMarginRailFitChange,
  fullBleed = false,
  compactTop = false,
  className,
  gridClassName,
  mainClassName,
  headerClassName,
}: DocumentCanvasFrameProps): React.ReactElement {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const syncWidth = (): void => {
      const width = el.getBoundingClientRect().width;
      setMeasuredWidth((prev) => (prev === width ? prev : width));
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entryWidth = entries[0]?.contentRect.width;
      const nextWidth = typeof entryWidth === "number" ? entryWidth : el.getBoundingClientRect().width;
      setMeasuredWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const effectiveMeasure: ReaderMeasurePref = fullBleed ? "full" : measure;
  const minRailWidth = DOCUMENT_CANVAS_RAIL_MIN_WIDTH_BY_MEASURE[effectiveMeasure];
  const fitsRailWidth =
    measuredWidth === null ? true : measuredWidth > 0 && measuredWidth >= minRailWidth;
  const effectiveHasMarginRail = Boolean(
    hasMarginRail &&
      marginRail &&
      !fullBleed &&
      effectiveMeasure !== READER_MEASURES.byKey.Full &&
      fitsRailWidth,
  );

  useLayoutEffect(() => {
    onMarginRailFitChange?.(effectiveHasMarginRail);
  }, [effectiveHasMarginRail, onMarginRailFitChange]);

  return (
    <div
      className={cn(
        "min-h-full w-full min-w-0 max-w-full",
        paper === READER_PAPER_MODES.byKey.Sepia && "inkade-paper-sepia",
        className,
      )}
      data-doc-measure={effectiveMeasure}
      data-has-margin-rail={effectiveHasMarginRail ? "true" : "false"}
      data-paper={paper === READER_PAPER_MODES.byKey.Sepia ? "sepia" : undefined}
      data-reader-font={fontFamily}
      data-slot="document-canvas"
      ref={canvasRef}
    >
      <div
        className={cn(
          "inkade-doc-canvas-grid",
          compactTop ? "pt-8 pb-6" : "pt-6 pb-8 sm:pt-10",
          gridClassName,
        )}
        data-doc-measure={effectiveMeasure}
        data-has-margin-rail={effectiveHasMarginRail ? "true" : "false"}
      >
        {header ? (
          <div
            className={cn("inkade-doc-canvas-main mb-3 flex min-w-0 flex-col gap-3", headerClassName)}
            style={effectiveHasMarginRail ? { gridColumn: 2, gridRow: 1 } : undefined}
          >
            {header}
          </div>
        ) : null}
        <div
          className={cn("inkade-doc-canvas-main flex min-w-0 flex-col gap-3", mainClassName)}
          style={effectiveHasMarginRail ? { gridColumn: 2, gridRow: header ? 2 : 1 } : undefined}
        >
          {children}
        </div>
        {effectiveHasMarginRail && marginRail ? (
          <aside
            className="inkade-doc-canvas-rail min-w-0"
            data-testid="document-canvas-margin-rail"
            style={{ gridColumn: 3, gridRow: header ? 2 : 1 }}
          >
            {marginRail}
          </aside>
        ) : null}
      </div>
    </div>
  );
}
