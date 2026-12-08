"use client";

import type { PdfAnnotation } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import { TrashIcon } from "@inkade/ui/icons";
import { OutputScale, TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import type React from "react";
import { useEffect, useRef, useState } from "react";

export type PdfHighlightColor = "amber" | "emerald" | "blue" | "rose";

const HIGHLIGHT_FILL_CLASSES: Readonly<Record<PdfHighlightColor, string>> = {
  amber: "bg-warning/32 border-warning/60",
  emerald: "bg-emerald-400/30 border-emerald-500/60",
  blue: "bg-sky-400/30 border-sky-500/60",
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

async function renderPdfPageToCanvasAndText(args: {
  readonly pdfDoc: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly scale: number;
  readonly canvas: HTMLCanvasElement;
  readonly textHost: HTMLDivElement;
  readonly isCancelled: () => boolean;
  readonly onDimensions: (dims: { width: number; height: number }) => void;
  readonly onRenderTask: (task: RenderTask) => void;
  readonly onTextLayer: (layer: TextLayer) => void;
}): Promise<void> {
  const { pdfDoc, pageNumber, scale, canvas, textHost, isCancelled, onDimensions, onRenderTask, onTextLayer } = args;
  const page = await pdfDoc.getPage(pageNumber);
  if (isCancelled()) return;

  const viewport = page.getViewport({ scale });
  onDimensions({ width: viewport.width, height: viewport.height });

  const outputScale = new OutputScale();
  canvas.width = Math.floor(viewport.width * outputScale.sx);
  canvas.height = Math.floor(viewport.height * outputScale.sy);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  const transform = outputScale.scaled ? [outputScale.sx, 0, 0, outputScale.sy, 0, 0] : undefined;
  const renderTask = page.render({ canvas, viewport, ...(transform ? { transform } : {}) });
  onRenderTask(renderTask);
  await renderTask.promise;
  if (isCancelled()) return;

  textHost.innerHTML = "";
  textHost.style.width = `${viewport.width}px`;
  textHost.style.height = `${viewport.height}px`;

  const textContent = await page.getTextContent();
  if (isCancelled()) return;

  const textLayerInstance = new TextLayer({ textContentSource: textContent, container: textHost, viewport });
  onTextLayer(textLayerInstance);
  await textLayerInstance.render();
}

function PdfPageAnnotationsOverlay({
  annotations,
  activeFlashAnnotationId,
  readOnly,
  onDeleteAnnotation,
  deleteLabel,
}: {
  readonly annotations: readonly PdfAnnotation[];
  readonly activeFlashAnnotationId: string | null;
  readonly readOnly: boolean;
  readonly onDeleteAnnotation?: ((annotationId: string) => Promise<void> | void) | undefined;
  readonly deleteLabel: string;
}): React.ReactElement {
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {annotations.map((ann) => {
        const isFlashing = activeFlashAnnotationId === ann.id;
        const colorKey: PdfHighlightColor =
          ann.color === "emerald" || ann.color === "blue" || ann.color === "rose" ? ann.color : "amber";
        return ann.rects.map((rect, idx) => (
          <div
            className={cn(
              "group/hl pointer-events-auto absolute rounded-[2px] border mix-blend-multiply transition-opacity dark:mix-blend-screen",
              HIGHLIGHT_FILL_CLASSES[colorKey],
              isFlashing && "animate-pulse ring-2 ring-primary ring-offset-1",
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
              <button
                aria-label={deleteLabel}
                className="pointer-events-auto absolute -top-5 -right-1 hidden size-4 cursor-pointer items-center justify-center rounded bg-popover text-muted-foreground shadow group-hover/hl:inline-flex hover:text-destructive"
                onClick={(e) => {
                  e.stopPropagation();
                  void onDeleteAnnotation(ann.id);
                }}
                type="button"
              >
                <TrashIcon className="size-2.5" />
              </button>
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
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: Math.round(612 * scale),
    height: Math.round(792 * scale),
  });
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 3);

  useEffect(() => {
    const el = pageContainerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setIsNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setIsNearViewport(true);
          onVisiblePage?.(pageNumber, entry.intersectionRatio >= 0.35);
        }
      },
      { rootMargin: "360px 0px", threshold: [0, 0.35, 0.7] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [onVisiblePage, pageNumber]);

  useEffect(() => {
    if (!isNearViewport) return;
    let cancelled = false;
    let renderTask: RenderTask | null = null;
    let textLayerInstance: TextLayer | null = null;
    const canvas = canvasRef.current;
    const textHost = textLayerRef.current;
    if (canvas && textHost) {
      void renderPdfPageToCanvasAndText({
        pdfDoc,
        pageNumber,
        scale,
        canvas,
        textHost,
        isCancelled: () => cancelled,
        onDimensions: setDimensions,
        onRenderTask: (task) => {
          renderTask = task;
        },
        onTextLayer: (layer) => {
          textLayerInstance = layer;
        },
      }).catch(() => undefined);
    }
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerInstance?.cancel();
    };
  }, [isNearViewport, pageNumber, pdfDoc, scale]);

  return (
    <div
      className="relative mx-auto overflow-hidden rounded-lg border border-border/80 bg-white shadow-sm select-text dark:border-border dark:brightness-[0.9] dark:contrast-[0.96]"
      data-pdf-page={pageNumber}
      ref={pageContainerRef}
      style={
        {
          width: `${dimensions.width}px`,
          height: `${dimensions.height}px`,
          "--scale-factor": String(scale),
          "--total-scale-factor": String(scale),
        } as React.CSSProperties
      }
    >
      <canvas className="block" ref={canvasRef} />
      <div className="textLayer pointer-events-auto" ref={textLayerRef} />
      <PdfPageAnnotationsOverlay
        activeFlashAnnotationId={activeFlashAnnotationId}
        annotations={annotations}
        deleteLabel={t("pdfStudy.annotationRemovedToast")}
        onDeleteAnnotation={onDeleteAnnotation}
        readOnly={readOnly}
      />
      <span className="pointer-events-none absolute right-2 bottom-1.5 z-20 rounded bg-background/85 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground shadow-xs">
        {pageNumber}
      </span>
    </div>
  );
}
