"use client";

import type { PdfAnnotation } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, ConfirmActionDialog } from "@inkade/ui";
import { TrashIcon } from "@inkade/ui/icons";
import { OutputScale, TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import { HIGHLIGHT_COLORS, type HighlightColor } from "@inkade/core";

export type PdfHighlightColor = HighlightColor;

const HIGHLIGHT_FILL_CLASSES: Readonly<Record<PdfHighlightColor, string>> = {
  amber: "bg-amber-400/30 border-amber-500/60",
  emerald: "bg-emerald-400/30 border-emerald-500/60",
  blue: "bg-blue-400/30 border-blue-500/60",
  rose: "bg-rose-400/30 border-rose-500/60",
};

export interface PdfPageCanvasProps {
  readonly pdfDoc: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly scale: number;
  readonly annotations: readonly PdfAnnotation[];
  readonly activeFlashAnnotationId: string | null;
  readonly readOnly: boolean;
  readonly onDeleteAnnotation?: ((annotationId: string) => Promise<void> | void) | undefined;
  readonly onVisiblePage?: ((pageNumber: number, isVisible: boolean) => void) | undefined;
}

function clearPdfTextLayerHost(textHost: HTMLDivElement): void {
  if (typeof textHost.replaceChildren === "function") {
    textHost.replaceChildren();
  } else {
    textHost.textContent = "";
  }
}

function releasePdfPageSurface(
  canvas: HTMLCanvasElement | null,
  textHost: HTMLDivElement | null,
): void {
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
    canvas.style.width = "";
    canvas.style.height = "";
  }
  if (textHost) {
    clearPdfTextLayerHost(textHost);
    textHost.style.width = "";
    textHost.style.height = "";
  }
}

async function renderPdfPageToCanvasAndText(args: {
  readonly pdfDoc: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly scale: number;
  readonly canvas: HTMLCanvasElement;
  readonly textHost: HTMLDivElement;
  readonly isCancelled: () => boolean;
  readonly onDimensions: (dims: { width: number; height: number }) => void;
  readonly onRenderTask: (task: RenderTask | null) => void;
  readonly onTextLayer: (layer: TextLayer | null) => void;
}): Promise<void> {
  const { pdfDoc, pageNumber, scale, canvas, textHost, isCancelled, onDimensions, onRenderTask, onTextLayer } = args;
  const page = await pdfDoc.getPage(pageNumber);
  if (isCancelled()) return;

  const viewport = page.getViewport({ scale });
  const baseViewport = scale === 1 ? viewport : page.getViewport({ scale: 1 });
  onDimensions({ width: baseViewport.width, height: baseViewport.height });

  const outputScale = new OutputScale();
  canvas.width = Math.floor(viewport.width * outputScale.sx);
  canvas.height = Math.floor(viewport.height * outputScale.sy);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  const transform = outputScale.scaled ? [outputScale.sx, 0, 0, outputScale.sy, 0, 0] : undefined;
  const renderTask = page.render({ canvas, viewport, ...(transform ? { transform } : {}) });
  onRenderTask(renderTask);
  try {
    await renderTask.promise;
  } finally {
    onRenderTask(null);
  }
  if (isCancelled()) return;

  clearPdfTextLayerHost(textHost);
  textHost.style.width = `${viewport.width}px`;
  textHost.style.height = `${viewport.height}px`;

  const textContent = await page.getTextContent();
  if (isCancelled()) return;

  const textLayerInstance = new TextLayer({ textContentSource: textContent, container: textHost, viewport });
  onTextLayer(textLayerInstance);
  try {
    await textLayerInstance.render();
  } finally {
    onTextLayer(null);
  }
}

function PdfPageAnnotationsOverlay({
  annotations,
  activeFlashAnnotationId,
  readOnly,
  deleting,
  onDeleteAnnotation,
  deleteLabel,
}: {
  readonly annotations: readonly PdfAnnotation[];
  readonly activeFlashAnnotationId: string | null;
  readonly readOnly: boolean;
  readonly deleting: boolean;
  readonly onDeleteAnnotation?: ((annotationId: string) => Promise<void> | void) | undefined;
  readonly deleteLabel: string;
}): React.ReactElement {
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {annotations.map((ann) => {
        const isFlashing = activeFlashAnnotationId === ann.id;
        const colorKey: PdfHighlightColor =
          ann.color === HIGHLIGHT_COLORS.byKey.Emerald || ann.color === HIGHLIGHT_COLORS.byKey.Blue || ann.color === HIGHLIGHT_COLORS.byKey.Rose ? ann.color : "amber";
        return ann.rects.map((rect, idx) => (
          <div
            className={cn(
              "group/hl pointer-events-auto absolute rounded-[2px] border mix-blend-multiply transition-opacity",
              HIGHLIGHT_FILL_CLASSES[colorKey],
              isFlashing && "ring-1 ring-primary/50",
            )}
            data-pdf-annotation-id={ann.id}
            key={`${ann.id}-${idx}`}
            style={{
              left: `${rect.x * 100}%`,
              top: `${rect.y * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
            }}
            title={ann.quote}
          >
            {idx === 0 && !readOnly && onDeleteAnnotation && (
              <Button
                aria-label={deleteLabel}
                className="pointer-events-auto absolute -top-2 -right-2 inline-flex size-5 rounded-full border border-border/60 bg-popover text-muted-foreground shadow-sm [--inkade-touch-expand-block-pad:12px] [--inkade-touch-expand-inline-pad:12px] hover:text-destructive-text"
                data-touch-expand="true"
                disabled={deleting}
                onClick={(e) => {
                  e.stopPropagation();
                  void onDeleteAnnotation(ann.id);
                }}
                size="icon-xs"
                type="button"
                variant="ghost"
              >
                <TrashIcon className="size-3" />
              </Button>
            )}
          </div>
        ));
      })}
    </div>
  );
}

export function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  annotations,
  activeFlashAnnotationId,
  readOnly,
  onDeleteAnnotation,
  onVisiblePage,
}: PdfPageCanvasProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pageContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const renderQueueRef = useRef<Promise<void>>(Promise.resolve());
  const surfaceEpochRef = useRef(0);
  const [baseDimensions, setBaseDimensions] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  });
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 3);
  const deleteConfirm = usePendingConfirm<string>((annotationId) => onDeleteAnnotation?.(annotationId));

  useEffect(() => {
    const el = pageContainerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setIsNearViewport(entry.isIntersecting);
          onVisiblePage?.(pageNumber, entry.intersectionRatio >= 0.35);
        }
      },
      { rootMargin: "600px 0px", threshold: [0, 0.35, 0.7] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [onVisiblePage, pageNumber]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const textHost = textLayerRef.current;
    const epoch = surfaceEpochRef.current + 1;
    surfaceEpochRef.current = epoch;

    if (!isNearViewport) {
      releasePdfPageSurface(canvas, textHost);
      // Also release once any in-flight cancelled render settles, if still offscreen.
      renderQueueRef.current = renderQueueRef.current.then(() => {
        if (surfaceEpochRef.current === epoch) {
          releasePdfPageSurface(canvas, textHost);
        }
      });
      return;
    }

    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayerInstance: TextLayer | null = null;
    if (canvas && textHost) {
      const previous = renderQueueRef.current;
      const next = previous
        .then(async () => {
          if (cancelled) return;
          await renderPdfPageToCanvasAndText({
            pdfDoc,
            pageNumber,
            scale,
            canvas,
            textHost,
            isCancelled: () => cancelled,
            onDimensions: setBaseDimensions,
            onRenderTask: (task) => {
              renderTask = task;
            },
            onTextLayer: (layer) => {
              textLayerInstance = layer;
            },
          });
        })
        .catch(() => undefined);
      renderQueueRef.current = next;
    }
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerInstance?.cancel();
    };
  }, [isNearViewport, pageNumber, pdfDoc, scale]);

  // Release GPU backing store and text layer DOM only on unmount (not between zoom scale updates).
  useEffect(() => {
    const canvas = canvasRef.current;
    const textHost = textLayerRef.current;
    return () => {
      const unmountEpoch = surfaceEpochRef.current + 1;
      surfaceEpochRef.current = unmountEpoch;
      releasePdfPageSurface(canvas, textHost);
      const releaseIfStillUnmounted = (): void => {
        if (surfaceEpochRef.current === unmountEpoch) {
          releasePdfPageSurface(canvas, textHost);
        }
      };
      void renderQueueRef.current.then(releaseIfStillUnmounted, releaseIfStillUnmounted);
    };
  }, []);

  const renderedWidth = Math.round(baseDimensions.width * scale);
  const renderedHeight = Math.round(baseDimensions.height * scale);

  return (
    <div
      className="relative mx-auto rounded-lg border border-border/80 bg-white shadow-sm select-text dark:border-border dark:brightness-[0.9] dark:contrast-[0.96] in-data-[paper=sepia]:border-[var(--paper-sepia-border)] in-data-[paper=sepia]:bg-[var(--paper-sepia)] in-data-[paper=sepia]:sepia-[0.16] in-data-[paper=sepia]:brightness-[0.97] dark:in-data-[paper=sepia]:brightness-[0.86]"
      data-pdf-page={pageNumber}
      ref={pageContainerRef}
      style={
        {
          width: `${renderedWidth}px`,
          height: `${renderedHeight}px`,
          "--scale-factor": String(scale),
          "--total-scale-factor": String(scale),
        } as React.CSSProperties
      }
    >
      <div className="absolute inset-0 overflow-hidden rounded-lg">
        <canvas className="block" ref={canvasRef} />
        <div className="textLayer pointer-events-auto" ref={textLayerRef} />
      </div>
      <PdfPageAnnotationsOverlay
        activeFlashAnnotationId={activeFlashAnnotationId}
        annotations={annotations}
        deleteLabel={t("pdfStudy.annotationDeleteLabel")}
        deleting={deleteConfirm.pending}
        onDeleteAnnotation={deleteConfirm.requestOpen}
        readOnly={readOnly}
      />
      <span className="pointer-events-none absolute right-2 bottom-1.5 z-20 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground shadow-xs">
        {pageNumber}
      </span>
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("pdfStudy.annotationDeleteConfirmDesc")}
        destructive
        onConfirm={deleteConfirm.confirm}
        onOpenChange={deleteConfirm.handleOpenChange}
        open={deleteConfirm.open}
        pending={deleteConfirm.pending}
        testId="pdf-annotation-delete-confirm"
        title={t("pdfStudy.annotationDeleteConfirmTitle")}
      />
    </div>
  );
}
