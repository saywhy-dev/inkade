"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { MagnifierZoomInIcon } from "@solar-icons/react/linear/magnifier-zoom-in";
import { MagnifierZoomOutIcon } from "@solar-icons/react/linear/magnifier-zoom-out";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildMermaidCacheKey,
  getCachedMermaidSvg,
  renderMermaidDiagram,
  sanitizeMermaidSvg,
  setCachedMermaidSvg,
} from "./mermaid-theme.ts";

let mermaidRenderSeq = 0;

export interface UseMermaidDiagramSvgOptions {
  readonly chart: string;
  readonly theme: "light" | "dark";
  readonly enabled?: boolean | undefined;
  readonly debounceMs?: number | undefined;
  readonly idPrefix?: string | undefined;
  readonly errorFallback: string;
}

export interface UseMermaidDiagramSvgResult {
  readonly safeSvg: string | null;
  readonly error: string | null;
}

/**
 * Shared cached Mermaid SVG renderer with DOMPurify sanitization and optional live-typing debounce.
 */
export function useMermaidDiagramSvg({
  chart,
  theme,
  enabled = true,
  debounceMs = 0,
  idPrefix = "inkade-mermaid",
  errorFallback,
}: UseMermaidDiagramSvgOptions): UseMermaidDiagramSvgResult {
  const trimmed = chart.trim();
  const cacheKey = trimmed ? buildMermaidCacheKey(trimmed, theme) : null;
  const [svg, setSvg] = useState<string | null>(() => {
    if (!enabled || !cacheKey) return null;
    const cached = getCachedMermaidSvg(cacheKey);
    return cached ? sanitizeMermaidSvg(cached) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const prevRenderedChartRef = useRef<string | null>(null);
  const errorFallbackRef = useRef(errorFallback);
  errorFallbackRef.current = errorFallback;

  useEffect(() => {
    if (!enabled || !cacheKey) {
      prevRenderedChartRef.current = null;
      setSvg(null);
      setError(null);
      return;
    }

    const cached = getCachedMermaidSvg(cacheKey);
    if (cached !== undefined) {
      prevRenderedChartRef.current = trimmed;
      setSvg(sanitizeMermaidSvg(cached));
      setError(null);
      return;
    }

    let cancelled = false;
    const runRender = () => {
      const renderId = `${idPrefix}-${++mermaidRenderSeq}`;
      void (async () => {
        try {
          const rendered = sanitizeMermaidSvg(
            await renderMermaidDiagram(renderId, trimmed, theme),
          );
          if (!rendered) {
            throw new Error(errorFallbackRef.current);
          }
          setCachedMermaidSvg(cacheKey, rendered);
          prevRenderedChartRef.current = trimmed;
          if (!cancelled) {
            setSvg(rendered);
            setError(null);
          }
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : errorFallbackRef.current);
            setSvg(null);
          }
        }
      })();
    };

    const isLiveEdit =
      debounceMs > 0 &&
      prevRenderedChartRef.current !== null &&
      prevRenderedChartRef.current !== trimmed;
    if (!isLiveEdit) {
      runRender();
      return () => {
        cancelled = true;
      };
    }

    const timer = setTimeout(runRender, debounceMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cacheKey, debounceMs, enabled, idPrefix, theme, trimmed]);

  const safeSvg = useMemo(() => (svg ? sanitizeMermaidSvg(svg) : null), [svg]);
  return { safeSvg, error };
}

export function exportMermaidSvg(safeSvg: string | null): void {
  if (!safeSvg) return;
  const blob = new Blob([safeSvg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "diagram.svg";
  anchor.click();
  URL.revokeObjectURL(url);
}

export function exportMermaidPng(safeSvg: string | null, theme: "light" | "dark"): void {
  if (!safeSvg || typeof document === "undefined") return;
  const parser = new DOMParser();
  const parsedDoc = parser.parseFromString(safeSvg, "image/svg+xml");
  const svgEl = parsedDoc.documentElement;
  const viewBox = svgEl.getAttribute("viewBox")?.split(/\s+/).map(Number) ?? [];
  const width = Number(svgEl.getAttribute("width")) || viewBox[2] || 960;
  const height = Number(svgEl.getAttribute("height")) || viewBox[3] || 540;

  const svgBlob = new Blob([safeSvg], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * 2));
    canvas.height = Math.max(1, Math.round(height * 2));
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = theme === "dark" ? "#0e1015" : "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const pngUrl = URL.createObjectURL(pngBlob);
        const anchor = document.createElement("a");
        anchor.href = pngUrl;
        anchor.download = "diagram.png";
        anchor.click();
        URL.revokeObjectURL(pngUrl);
      }, "image/png");
    }
    URL.revokeObjectURL(svgUrl);
  };
  img.onerror = () => {
    URL.revokeObjectURL(svgUrl);
  };
  img.src = svgUrl;
}

export interface MermaidZoomDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly safeSvg: string;
  readonly theme: "light" | "dark";
  readonly allowPngExport?: boolean | undefined;
}

/**
 * Shared Mermaid diagram zoom/pan modal shared by `CodeBlockNodeView` (ArticleEditor)
 * and `MermaidBlock` (ArticleReader).
 */
export function MermaidZoomDialog({
  open,
  onOpenChange,
  safeSvg,
  theme,
  allowPngExport = true,
}: MermaidZoomDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setScale(1);
    setPan({ x: 0, y: 0 });
    dragRef.current = null;
  }, [open]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!open || !viewport) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.15 : -0.15;
      setScale((prev) => Math.min(3, Math.max(0.5, Number((prev + delta).toFixed(2)))));
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", onWheel);
    };
  }, [open]);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-5xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle>{t("reader.diagramPreview")}</DialogTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                aria-label={t("reader.zoomOut")}
                onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.25).toFixed(2))))}
                size="icon-xs"
                variant="outline"
              >
                <MagnifierZoomOutIcon />
              </Button>
              <Badge size="sm" variant="secondary">
                {t("reader.zoomLevel", { percent: Math.round(scale * 100) })}
              </Badge>
              <Button
                aria-label={t("reader.zoomIn")}
                onClick={() => setScale((s) => Math.min(3, Number((s + 0.25).toFixed(2))))}
                size="icon-xs"
                variant="outline"
              >
                <MagnifierZoomInIcon />
              </Button>
              <Button
                onClick={() => {
                  setScale(1);
                  setPan({ x: 0, y: 0 });
                }}
                size="xs"
                variant="ghost"
              >
                <RotateAnticlockwiseIcon />
                {t("reader.resetView")}
              </Button>
              <Button
                onClick={() => exportMermaidSvg(safeSvg)}
                size="xs"
                variant="outline"
              >
                <DownloadIcon />
                {t("reader.exportSvg")}
              </Button>
              {allowPngExport && (
                <Button
                  onClick={() => exportMermaidPng(safeSvg, theme)}
                  size="xs"
                  variant="outline"
                >
                  <DownloadIcon />
                  {t("reader.exportPng")}
                </Button>
              )}
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div
            className="flex h-[65vh] cursor-grab items-center justify-center overflow-hidden rounded-lg border bg-background p-6 active:cursor-grabbing"
            onPointerCancel={() => {
              dragRef.current = null;
            }}
            onPointerDown={(e) => {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore in environments without pointer capture
              }
              dragRef.current = { x: e.clientX, y: e.clientY, origX: pan.x, origY: pan.y };
            }}
            onPointerMove={(e) => {
              const start = dragRef.current;
              if (!start) return;
              setPan({
                x: start.origX + (e.clientX - start.x),
                y: start.origY + (e.clientY - start.y),
              });
            }}
            onPointerUp={(e) => {
              try {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // Ignore
              }
              dragRef.current = null;
            }}
            ref={viewportRef}
          >
            <div
              className="select-none transition-transform duration-75 [&_svg]:h-auto [&_svg]:max-w-full"
              dangerouslySetInnerHTML={{ __html: safeSvg }}
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
              }}
            />
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
