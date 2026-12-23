"use client";

import type {
  CreatePdfAnnotationInput,
  DocumentAssetId,
  PdfAnnotation,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, InlineCallout, Spinner, useOverlayDismiss } from "@inkade/ui";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import { GlobalWorkerOptions } from "pdfjs-dist";
import "pdfjs-dist/web/pdf_viewer.css";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PdfPageCanvas, type PdfHighlightColor } from "./PdfPageCanvas.tsx";
import {
  clampPdfSelectionPopoverToViewport,
  type PdfSelectionPopoverSize,
} from "./pdf-selection-popover-position.ts";
import {
  extractPendingPdfSelection,
  usePdfStudyDocument,
  type PendingPdfSelection,
} from "./usePdfStudyDocument.ts";
import { HIGHLIGHT_COLORS } from "@inkade/core";

export type { PdfHighlightColor };

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const SWATCH_CLASSES: Readonly<Record<PdfHighlightColor, string>> = {
  amber: "bg-amber-400 hover:bg-amber-500",
  emerald: "bg-emerald-400 hover:bg-emerald-500",
  blue: "bg-blue-400 hover:bg-blue-500",
  rose: "bg-rose-400 hover:bg-rose-500",
};

const DEFAULT_POPOVER_SIZE: PdfSelectionPopoverSize = { width: 260, height: 40 };

export interface PdfStudyViewerProps {
  readonly assetId: DocumentAssetId;
  readonly fetchPdfBytes: (assetId: DocumentAssetId) => Promise<Uint8Array>;
  readonly annotations: readonly PdfAnnotation[];
  readonly focusPage?: number | null | undefined;
  readonly focusAnnotationId?: string | null | undefined;
  readonly onCreateAnnotation?: ((input: CreatePdfAnnotationInput) => Promise<void> | void) | undefined;
  readonly onDeleteAnnotation?: ((annotationId: string) => Promise<void> | void) | undefined;
  readonly onDistillPage?: ((page: number) => Promise<void> | void) | undefined;
  readonly distillingPage?: number | null | undefined;
  readonly extracting?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly className?: string | undefined;
}

function PdfStudyToolbar({
  currentPage,
  numPages,
  scale,
  readOnly,
  distillingPage,
  extracting,
  onScrollToPage,
  onAdjustScale,
  onDistillPage,
}: {
  readonly currentPage: number;
  readonly numPages: number;
  readonly scale: number;
  readonly readOnly: boolean;
  readonly distillingPage?: number | null | undefined;
  readonly extracting: boolean;
  readonly onScrollToPage: (page: number) => void;
  readonly onAdjustScale: (delta: number) => void;
  readonly onDistillPage?: ((page: number) => Promise<void> | void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-background/90 px-3 py-2 backdrop-blur-sm">
      <div className="flex items-center gap-1">
        <Button aria-label={t("pdfStudy.prevPageLabel")} disabled={currentPage <= 1 || numPages === 0} onClick={() => onScrollToPage(currentPage - 1)} size="icon-sm" type="button" variant="ghost">
          <ChevronLeftIcon className="size-4" />
        </Button>
        <span className="px-1.5 font-mono text-xs tabular-nums text-muted-foreground">
          {t("pdfStudy.pageIndicator", { page: currentPage, total: Math.max(1, numPages) })}
        </span>
        <Button aria-label={t("pdfStudy.nextPageLabel")} disabled={numPages === 0 || currentPage >= numPages} onClick={() => onScrollToPage(currentPage + 1)} size="icon-sm" type="button" variant="ghost">
          <ChevronRightIcon className="size-4" />
        </Button>
      </div>

      <div className="flex items-center gap-1.5">
        <Button aria-label={t("pdfStudy.zoomOutLabel")} onClick={() => onAdjustScale(-0.15)} size="icon-sm" type="button" variant="ghost">
          <MinusIcon className="size-4" />
        </Button>
        <span className="w-11 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
          {`${Math.round(scale * 100)}%`}
        </span>
        <Button aria-label={t("pdfStudy.zoomInLabel")} onClick={() => onAdjustScale(0.15)} size="icon-sm" type="button" variant="ghost">
          <PlusIcon className="size-4" />
        </Button>
        {!readOnly && onDistillPage && numPages > 0 && (
          <Button
            disabled={extracting || distillingPage === currentPage}
            loading={distillingPage === currentPage}
            onClick={() => void onDistillPage(currentPage)}
            size="xs"
            title={extracting ? t("pdfStudy.distillDisabledExtractingHint") : undefined}
            type="button"
            variant="secondary"
          >
            <SparklesIcon className="size-3.5" />
            <span>{distillingPage === currentPage ? t("pdfStudy.distillingPageBtn") : t("pdfStudy.distillPageBtn")}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

function PdfSelectionColorPopover({
  pendingSel,
  submittingSelection,
  onSelectColor,
  onClose,
}: {
  readonly pendingSel: PendingPdfSelection;
  readonly submittingSelection: boolean;
  readonly onSelectColor: (color: PdfHighlightColor) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [measuredSize, setMeasuredSize] = useState<PdfSelectionPopoverSize>(DEFAULT_POPOVER_SIZE);
  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1024,
    height: typeof window !== "undefined" ? window.innerHeight : 768,
  }));
  useOverlayDismiss({ open: true, onClose, surfaceRef: popoverRef });
  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const width = Math.ceil(rect.width);
    const height = Math.ceil(rect.height);
    setMeasuredSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
  }, [pendingSel.left, pendingSel.top]);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = (): void => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  const position = clampPdfSelectionPopoverToViewport(
    { top: pendingSel.top, left: pendingSel.left },
    measuredSize,
    viewport,
  );
  const colorOptions: ReadonlyArray<{ readonly color: PdfHighlightColor; readonly label: string }> = [
    { color: HIGHLIGHT_COLORS.byKey.Amber, label: t("pdfStudy.highlightAmber") },
    { color: HIGHLIGHT_COLORS.byKey.Emerald, label: t("pdfStudy.highlightEmerald") },
    { color: HIGHLIGHT_COLORS.byKey.Blue, label: t("pdfStudy.highlightBlue") },
    { color: HIGHLIGHT_COLORS.byKey.Rose, label: t("pdfStudy.highlightRose") },
  ];
  return (
    <div
      className="fixed z-[var(--z-popup)] flex items-center gap-2 rounded-full border border-[var(--border-overlay)] bg-popover px-3 py-1.5 text-xs shadow-[var(--inkade-shadow-overlay)]"
      data-inkade-ui-overlay="true"
      data-testid="pdf-selection-color-popover"
      ref={popoverRef}
      style={{ top: `${position.top}px`, left: `${position.left}px` }}
    >
      <span className="text-[11px] text-muted-foreground">{t("pdfStudy.selectionToolbarHint")}</span>
      {colorOptions.map((opt) => (
        <button
          aria-label={opt.label}
          className={cn("size-5 cursor-pointer rounded-full border border-black/15 transition-transform hover:scale-110", SWATCH_CLASSES[opt.color])}
          disabled={submittingSelection}
          key={opt.color}
          onClick={() => onSelectColor(opt.color)}
          title={opt.label}
          type="button"
        />
      ))}
    </div>
  );
}

function PdfStudyScrollBody({
  assetId,
  loading,
  errorMsg,
  pdfDoc,
  numPages,
  scale,
  annotations,
  annotationsByPage,
  activeFlashAnnotationId,
  readOnly,
  scrollContainerRef,
  onMouseUp,
  onScroll,
  onDeleteAnnotation,
  onVisiblePage,
}: {
  readonly assetId: DocumentAssetId;
  readonly loading: boolean;
  readonly errorMsg: string | null;
  readonly pdfDoc: ReturnType<typeof usePdfStudyDocument>["pdfDoc"];
  readonly numPages: number;
  readonly scale: number;
  readonly annotations: readonly PdfAnnotation[];
  readonly annotationsByPage: ReadonlyMap<number, PdfAnnotation[]>;
  readonly activeFlashAnnotationId: string | null;
  readonly readOnly: boolean;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly onMouseUp: () => void;
  readonly onScroll: () => void;
  readonly onDeleteAnnotation?: ((annotationId: string) => Promise<void> | void) | undefined;
  readonly onVisiblePage: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-auto overflow-y-auto px-4 pt-4 pb-8" onMouseUp={onMouseUp} onScroll={onScroll} ref={scrollContainerRef}>
      {loading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
          <Spinner className="size-5" size="md" />
          <span>{t("pdfStudy.loadingPdf")}</span>
        </div>
      ) : errorMsg ? (
        <InlineCallout className="m-auto" role="alert" tone="danger">{errorMsg}</InlineCallout>
      ) : pdfDoc ? (
        <>
          {annotations.length === 0 && (
            <p className="mx-auto max-w-md text-center text-[11px] text-muted-foreground">{t("pdfStudy.annotationsEmpty")}</p>
          )}
          {Array.from({ length: numPages }, (_, idx) => idx + 1).map((pageNum) => (
            <PdfPageCanvas
              activeFlashAnnotationId={activeFlashAnnotationId}
              annotations={annotationsByPage.get(pageNum) ?? []}
              key={`${assetId}-${pageNum}-${scale}`}
              onDeleteAnnotation={onDeleteAnnotation}
              onVisiblePage={onVisiblePage}
              pageNumber={pageNum}
              pdfDoc={pdfDoc}
              readOnly={readOnly}
              scale={scale}
            />
          ))}
        </>
      ) : null}
    </div>
  );
}

export function PdfStudyViewer({
  assetId,
  fetchPdfBytes,
  annotations,
  focusPage,
  focusAnnotationId,
  onCreateAnnotation,
  onDeleteAnnotation,
  onDistillPage,
  distillingPage,
  extracting = false,
  readOnly = false,
  className,
}: PdfStudyViewerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [pendingSel, setPendingSel] = useState<PendingPdfSelection | null>(null);
  const [submittingSelection, setSubmittingSelection] = useState(false);

  const resetSelection = useCallback(() => setPendingSel(null), []);
  const {
    pdfDoc, numPages, loading, errorMsg, currentPage, scale,
    activeFlashAnnotationId, scrollToPage, adjustScale, updateActivePageFromScroll,
  } = usePdfStudyDocument({
    assetId, fetchPdfBytes, focusPage, focusAnnotationId,
    loadErrorLabel: t("pdfStudy.loadPdfError"), scrollContainerRef, onResetSelection: resetSelection,
  });

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, PdfAnnotation[]>();
    for (const ann of annotations) {
      const list = map.get(ann.page);
      if (list) list.push(ann);
      else map.set(ann.page, [ann]);
    }
    return map;
  }, [annotations]);

  const handleMouseUp = useCallback(() => {
    if (readOnly || !onCreateAnnotation) return;
    setPendingSel(extractPendingPdfSelection());
  }, [onCreateAnnotation, readOnly]);

  const handleCommitSelectionColor = async (color: PdfHighlightColor): Promise<void> => {
    if (!pendingSel || !onCreateAnnotation) return;
    setSubmittingSelection(true);
    try {
      await onCreateAnnotation({ page: pendingSel.page, rects: [...pendingSel.rects], quote: pendingSel.quote, color });
      window.getSelection()?.removeAllRanges();
      setPendingSel(null);
    } catch {
      // Caller mutation surfaces error feedback; keep selection open so user can retry.
    } finally {
      setSubmittingSelection(false);
    }
  };

  const handleVisiblePage = useCallback(() => updateActivePageFromScroll(), [updateActivePageFromScroll]);

  return (
    <div className={cn("relative flex h-full min-h-0 flex-col bg-muted/25", className)} data-slot="pdf-study-viewer">
      <PdfStudyToolbar currentPage={currentPage} distillingPage={distillingPage} extracting={extracting} numPages={numPages} onAdjustScale={adjustScale} onDistillPage={onDistillPage} onScrollToPage={scrollToPage} readOnly={readOnly} scale={scale} />
      {extracting ? (
        <div className="shrink-0 px-3 pt-2">
          <InlineCallout testId="pdf-extracting-banner" title={t("pdfStudy.extractingBannerTitle")} tone="info">
            {t("pdfStudy.extractingBannerDesc")}
          </InlineCallout>
        </div>
      ) : null}
      <PdfStudyScrollBody
        activeFlashAnnotationId={activeFlashAnnotationId} annotations={annotations} annotationsByPage={annotationsByPage}
        assetId={assetId} errorMsg={errorMsg} loading={loading} numPages={numPages} onDeleteAnnotation={onDeleteAnnotation}
        onMouseUp={handleMouseUp} onScroll={updateActivePageFromScroll} onVisiblePage={handleVisiblePage}
        pdfDoc={pdfDoc} readOnly={readOnly} scale={scale} scrollContainerRef={scrollContainerRef}
      />
      {pendingSel && (
        <PdfSelectionColorPopover
          onClose={resetSelection}
          onSelectColor={(color) => void handleCommitSelectionColor(color)}
          pendingSel={pendingSel}
          submittingSelection={submittingSelection}
        />
      )}
    </div>
  );
}

export default PdfStudyViewer;
