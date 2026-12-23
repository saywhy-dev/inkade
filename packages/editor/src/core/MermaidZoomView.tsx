"use client";
import type { EffectiveTheme } from "@inkade/core/pure";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  saveBlob,
} from "@inkade/ui";
import { DownloadIcon, RotateCcwIcon, ZoomInIcon, ZoomOutIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  buildMermaidCacheKey,
  fitMountedMermaidSvgViewBox,
  getCachedMermaidSvg,
  renderMermaidDiagram,
  resolveMermaidExportBackground,
  resolveMermaidHostProbe,
  resolveMermaidSurfaceContext,
  setCachedMermaidSvg,
  type MermaidSurfaceContext,
} from "./mermaid-theme.ts";
import { createFrameSlicedQueue } from "./viewport-deferred.ts";

let mermaidRenderSeq = 0;
/** Mermaid layout is CPU-bound; render at most one diagram at a time, one per browser frame. */
const scheduleMermaidRender = createFrameSlicedQueue(1);

export interface UseMermaidDiagramSvgOptions {
  readonly chart: string;
  readonly theme: EffectiveTheme;
  readonly probeRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly surface?: string | undefined;
  readonly paper?: string | undefined;
  readonly skin?: string | undefined;
  readonly accent?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly debounceMs?: number | undefined;
  readonly idPrefix?: string | undefined;
  readonly errorFallback: string;
}

export interface UseMermaidDiagramSvgResult {
  readonly safeSvg: string | null;
  readonly error: string | null;
}

const MERMAID_HOST_ATTR_FILTER = [
  "data-surface",
  "data-paper",
  "data-skin",
  "data-accent",
  "data-theme",
  "class",
  "style",
];

function collectObservedMermaidHosts(probe: HTMLElement | null): Element[] {
  if (typeof document === "undefined") return [];
  const targets = new Set<Element>([document.documentElement]);
  if (!probe) return [...targets];
  targets.add(probe);
  for (const selector of ["[data-skin]", "[data-accent]", "[data-surface]", "[data-paper]", ".inkade-paper-sepia"]) {
    const ancestor = probe.closest?.(selector);
    if (ancestor) targets.add(ancestor);
  }
  return [...targets];
}

function isSameSurfaceContext(a: MermaidSurfaceContext, b: MermaidSurfaceContext): boolean {
  return (
    a.surface === b.surface &&
    a.paper === b.paper &&
    a.skin === b.skin &&
    a.accent === b.accent &&
    a.primaryToken === b.primaryToken
  );
}

function useObservedMermaidSurface(
  theme: EffectiveTheme,
  probeRef?: React.RefObject<HTMLElement | null>,
  overrides?: {
    readonly surface?: string | undefined;
    readonly paper?: string | undefined;
    readonly skin?: string | undefined;
    readonly accent?: string | undefined;
  },
): MermaidSurfaceContext {
  const surfaceOverride = overrides?.surface;
  const paperOverride = overrides?.paper;
  const skinOverride = overrides?.skin;
  const accentOverride = overrides?.accent;

  const [surfaceCtx, setSurfaceCtx] = useState<MermaidSurfaceContext>(() =>
    resolveMermaidSurfaceContext(probeRef?.current ?? null, theme, {
      surface: surfaceOverride,
      paper: paperOverride,
      skin: skinOverride,
      accent: accentOverride,
    }),
  );

  useEffect(() => {
    const resolveNow = (): MermaidSurfaceContext =>
      resolveMermaidSurfaceContext(probeRef?.current ?? null, theme, {
        surface: surfaceOverride,
        paper: paperOverride,
        skin: skinOverride,
        accent: accentOverride,
      });
    const sync = (): void => {
      const next = resolveNow();
      setSurfaceCtx((prev) => (isSameSurfaceContext(prev, next) ? prev : next));
    };
    sync();
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    const activeProbe = resolveMermaidHostProbe(probeRef?.current ?? null);
    for (const target of collectObservedMermaidHosts(activeProbe)) {
      observer.observe(target, { attributes: true, attributeFilter: MERMAID_HOST_ATTR_FILTER });
    }
    return () => {
      observer.disconnect();
    };
  }, [accentOverride, paperOverride, probeRef, skinOverride, surfaceOverride, theme]);

  return surfaceCtx;
}

/**
 * Shared cached Mermaid SVG renderer with DOMPurify sanitization and optional live-typing debounce.
 */
export function useMermaidDiagramSvg({
  chart,
  theme,
  probeRef,
  surface,
  paper,
  skin,
  accent,
  enabled = true,
  debounceMs = 0,
  idPrefix = "inkade-mermaid",
  errorFallback,
}: UseMermaidDiagramSvgOptions): UseMermaidDiagramSvgResult {
  const surfaceCtx = useObservedMermaidSurface(theme, probeRef, {
    surface,
    paper,
    skin,
    accent,
  });
  const trimmed = chart.trim();
  const cacheKey = trimmed
    ? buildMermaidCacheKey(trimmed, theme, { ...surfaceCtx, probe: probeRef?.current ?? null })
    : null;
  const [svg, setSvg] = useState<string | null>(() => {
    if (!enabled || !cacheKey) return null;
    return getCachedMermaidSvg(cacheKey) ?? null;
  });
  const [error, setError] = useState<string | null>(null);
  const prevRenderedChartRef = useRef<string | null>(null);
  const errorFallbackRef = useRef(errorFallback);
  useLayoutEffect(() => {
    errorFallbackRef.current = errorFallback;
  });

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
      setSvg(cached);
      setError(null);
      return;
    }

    let cancelled = false;
    const runRender = () => {
      const renderId = `${idPrefix}-${++mermaidRenderSeq}`;
      void scheduleMermaidRender(async () => {
        const activeProbe = resolveMermaidHostProbe(probeRef?.current ?? null);
        const rendered = await renderMermaidDiagram(renderId, trimmed, theme, {
          ...surfaceCtx,
          probe: activeProbe,
        });
        const safeRendered = setCachedMermaidSvg(cacheKey, rendered);
        if (!safeRendered) {
          throw new Error(errorFallbackRef.current);
        }
        prevRenderedChartRef.current = trimmed;
        if (!cancelled) {
          setSvg(safeRendered);
          setError(null);
        }
      }).catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : errorFallbackRef.current);
          setSvg(null);
        }
      });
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
  }, [cacheKey, debounceMs, enabled, idPrefix, probeRef, surfaceCtx, theme, trimmed]);

  return { safeSvg: svg, error };
}

/**
 * Fits a mounted Mermaid SVG's `viewBox` to actual rendered bounds after DOM commit and
 * after the next animation frame (covering mobile WebView async font/SVG layout passes).
 */
export function useMermaidSvgAutoFit(
  containerRef: React.RefObject<HTMLElement | null>,
  safeSvg: string | null,
  active = true,
): void {
  useLayoutEffect(() => {
    if (!active || !safeSvg) return;
    fitMountedMermaidSvgViewBox(containerRef.current);
    if (typeof requestAnimationFrame === "undefined") return;
    const rafId = requestAnimationFrame(() => {
      fitMountedMermaidSvgViewBox(containerRef.current);
    });
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [active, containerRef, safeSvg]);
}

export function exportMermaidSvg(safeSvg: string | null): void {
  if (!safeSvg) return;
  const blob = new Blob([safeSvg], { type: "image/svg+xml;charset=utf-8" });
  saveBlob(blob, "diagram.svg");
}

export function exportMermaidPng(
  safeSvg: string | null,
  theme: EffectiveTheme,
  backgroundColor?: string,
): void {
  if (!safeSvg || typeof document === "undefined") return;
  const resolvedBackground = backgroundColor?.trim() || resolveMermaidExportBackground(theme);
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
      ctx.fillStyle = resolvedBackground;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        saveBlob(pngBlob, "diagram.png");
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
  readonly theme: EffectiveTheme;
  readonly probeRef?: React.RefObject<HTMLElement | null> | undefined;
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
  probeRef,
  allowPngExport = true,
}: MermaidZoomDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const zoomSvgRef = useRef<HTMLDivElement>(null);
  useMermaidSvgAutoFit(zoomSvgRef, safeSvg, open);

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
                <ZoomOutIcon />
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
                <ZoomInIcon />
              </Button>
              <Button
                onClick={() => {
                  setScale(1);
                  setPan({ x: 0, y: 0 });
                }}
                size="xs"
                variant="ghost"
              >
                <RotateCcwIcon />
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
                  onClick={() =>
                    exportMermaidPng(
                      safeSvg,
                      theme,
                      resolveMermaidExportBackground(theme, probeRef?.current ?? viewportRef.current),
                    )
                  }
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
              ref={zoomSvgRef}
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
