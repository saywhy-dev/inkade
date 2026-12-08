"use client";

import type {
  CreatePdfAnnotationInput,
  DocumentAssetId,
  PdfAnnotation,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Spinner } from "@inkade/ui";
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
import { useCallback, useMemo, useRef, useState } from "react";
import { PdfPageCanvas, type PdfHighlightColor } from "./PdfPageCanvas.tsx";
import {
  extractPendingPdfSelection,
  usePdfStudyDocument,
  type PendingPdfSelection,
} from "./usePdfStudyDocument.ts";

export type { PdfHighlightColor };

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const SWATCH_CLASSES: Readonly<Record<PdfHighlightColor, string>> = {
  amber: "bg-warning hover:bg-warning",
  emerald: "bg-emerald-400 hover:bg-emerald-500",
  blue: "bg-sky-400 hover:bg-sky-500",
  rose: "bg-rose-400 hover:bg-rose-500",
};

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
  readonly readOnly?: boolean | undefined;
  readonly className?: string | undefined;
}

function PdfStudyToolbar({
  currentPage,
  numPages,
  scale,
  readOnly,
  distillingPage,
  onScrollToPage,
  onAdjustScale,
  onDistillPage,
}: {
  readonly currentPage: number;
  readonly numPages: number;
  readonly scale: number;
  readonly readOnly: boolean;
  readonly distillingPage?: number | null | undefined;
  readonly onScrollToPage: (page: number) => void;
  readonly onAdjustScale: (delta: number) => void;
  readonly onDistillPage?: ((page: number) => Promise<void> | void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-background/90 px-3 py-2 backdrop-blur-sm">
      <div className="flex items-center gap-1">
        <Button aria-label={t("pdfStudy.prevPageLabel")} disabled={currentPage <= 1 || numPages === 0} onClick={() => onScrollToPage(currentPage - 1)} size="icon-xs" type="button" variant="ghost">
          <ChevronLeftIcon />
        </Button>
        <span className="px-1.5 font-mono text-xs tabular-nums text-muted-foreground">
          {t("pdfStudy.pageIndicator", { page: currentPage, total: Math.max(1, numPages) })}
        </span>
        <Button aria-label={t("pdfStudy.nextPageLabel")} disabled={numPages === 0 || currentPage >= numPages} onClick={() => onScrollToPage(currentPage + 1)} size="icon-xs" type="button" variant="ghost">
          <ChevronRightIcon />
        </Button>
      </div>

      <div className="flex items-center gap-1.5">
        <Button aria-label={t("pdfStudy.zoomOutLabel")} onClick={() => onAdjustScale(-0.15)} size="icon-xs" type="button" variant="ghost">
          <MinusIcon />
        </Button>
        <span className="w-11 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
          {`${Math.round(scale * 100)}%`}
        </span>
        <Button aria-label={t("pdfStudy.zoomInLabel")} onClick={() => onAdjustScale(0.15)} size="icon-xs" type="button" variant="ghost">
          <PlusIcon />
        </Button>
        {!readOnly && onDistillPage && numPages > 0 && (
          <Button disabled={distillingPage === currentPage} loading={distillingPage === currentPage} onClick={() => void onDistillPage(currentPage)} size="xs" type="button" variant="secondary">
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
}: {
  readonly pendingSel: PendingPdfSelection;
  readonly submittingSelection: boolean;
  readonly onSelectColor: (color: PdfHighlightColor) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colorOptions: ReadonlyArray<{ readonly color: PdfHighlightColor; readonly label: string }> = [
    { color: "amber", label: t("pdfStudy.highlightAmber") },
    { color: "emerald", label: t("pdfStudy.highlightEmerald") },
    { color: "blue", label: t("pdfStudy.highlightBlue") },
    { color: "rose", label: t("pdfStudy.highlightRose") },
  ];
  return (
    <div
      className="fixed z-[var(--z-popup)] flex items-center gap-2 rounded-full border border-[var(--border-overlay)] bg-popover px-3 py-1.5 text-xs shadow-[var(--inkade-shadow-overlay)]"
      style={{ top: `${pendingSel.top}px`, left: `${pendingSel.left}px` }}
    >
      <span className="text-[11px] text-muted-foreground">{t("pdfStudy.selectionToolbarHint")}</span>
      {colorOptions.map((opt) => (
        <button
          aria-label={opt.label}
          className={cn("size-4 cursor-pointer rounded-full border border-black/15 transition-transform hover:scale-110", SWATCH_CLASSES[opt.color])}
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
        <div className="m-auto rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive">{errorMsg}</div>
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
      <PdfStudyToolbar currentPage={currentPage} distillingPage={distillingPage} numPages={numPages} onAdjustScale={adjustScale} onDistillPage={onDistillPage} onScrollToPage={scrollToPage} readOnly={readOnly} scale={scale} />
      <PdfStudyScrollBody
        activeFlashAnnotationId={activeFlashAnnotationId} annotations={annotations} annotationsByPage={annotationsByPage}
        assetId={assetId} errorMsg={errorMsg} loading={loading} numPages={numPages} onDeleteAnnotation={onDeleteAnnotation}
        onMouseUp={handleMouseUp} onScroll={updateActivePageFromScroll} onVisiblePage={handleVisiblePage}
        pdfDoc={pdfDoc} readOnly={readOnly} scale={scale} scrollContainerRef={scrollContainerRef}
      />
      {pendingSel && (
        <PdfSelectionColorPopover onSelectColor={(color) => void handleCommitSelectionColor(color)} pendingSel={pendingSel} submittingSelection={submittingSelection} />
      )}
    </div>
  );
}

export default PdfStudyViewer;
