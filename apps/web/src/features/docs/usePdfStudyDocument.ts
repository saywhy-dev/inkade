import type { DocumentAssetId, PdfRect } from "@inkade/core";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export interface PendingPdfSelection {
  readonly page: number;
  readonly quote: string;
  readonly rects: readonly PdfRect[];
  readonly top: number;
  readonly left: number;
}

interface PdfLoadState {
  readonly pdfDoc: PDFDocumentProxy | null;
  readonly numPages: number;
  readonly loading: boolean;
  readonly errorMsg: string | null;
}

export function coalesceNormalizedRects(rawRects: DOMRectList, containerRect: DOMRect): PdfRect[] {
  if (containerRect.width <= 0 || containerRect.height <= 0) return [];
  const normalized: PdfRect[] = [];
  for (const r of Array.from(rawRects)) {
    if (r.width < 1 || r.height < 1) continue;
    const x = Math.max(0, Math.min(1, (r.left - containerRect.left) / containerRect.width));
    const y = Math.max(0, Math.min(1, (r.top - containerRect.top) / containerRect.height));
    const width = Math.max(0, Math.min(1 - x, r.width / containerRect.width));
    const height = Math.max(0, Math.min(1 - y, r.height / containerRect.height));
    if (width <= 0.002 || height <= 0.002) continue;

    const prev = normalized[normalized.length - 1];
    if (prev && Math.abs(prev.y - y) < 0.008 && Math.abs(prev.height - height) < 0.01 && x <= prev.x + prev.width + 0.015) {
      const mergedRight = Math.max(prev.x + prev.width, x + width);
      const mergedLeft = Math.min(prev.x, x);
      normalized[normalized.length - 1] = {
        x: mergedLeft,
        y: Math.min(prev.y, y),
        width: mergedRight - mergedLeft,
        height: Math.max(prev.height, height),
      };
    } else {
      normalized.push({ x, y, width, height });
    }
  }
  return normalized.slice(0, 64);
}

export function extractPendingPdfSelection(): PendingPdfSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const quote = sel.toString().replace(/\s+/g, " ").trim();
  if (!quote) return null;
  const range = sel.getRangeAt(0);
  const anchorEl =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  const pageEl = anchorEl?.closest<HTMLElement>("[data-pdf-page]");
  if (!pageEl) return null;
  const pageNum = Number.parseInt(pageEl.getAttribute("data-pdf-page") ?? "0", 10);
  if (!Number.isFinite(pageNum) || pageNum < 1) return null;
  const rects = coalesceNormalizedRects(range.getClientRects(), pageEl.getBoundingClientRect());
  if (rects.length === 0) return null;
  const rangeBounds = range.getBoundingClientRect();
  return {
    page: pageNum,
    quote: quote.slice(0, 2000),
    rects,
    top: Math.max(52, rangeBounds.top - 42),
    left: Math.max(16, Math.min(window.innerWidth - 220, rangeBounds.left)),
  };
}

export function resolveMostVisiblePdfPage(container: HTMLDivElement): number | null {
  const pageEls = container.querySelectorAll<HTMLElement>("[data-pdf-page]");
  if (pageEls.length === 0) return null;
  const containerRect = container.getBoundingClientRect();
  const anchorY = containerRect.top + containerRect.height * 0.32;
  let bestPage = 1;
  let bestOverlap = -1;
  let closestDist = Number.POSITIVE_INFINITY;
  for (const el of Array.from(pageEls)) {
    const num = Number.parseInt(el.getAttribute("data-pdf-page") ?? "0", 10);
    if (!Number.isFinite(num) || num < 1) continue;
    const r = el.getBoundingClientRect();
    const overlap = Math.max(0, Math.min(r.bottom, containerRect.bottom) - Math.max(r.top, containerRect.top));
    const dist = Math.abs((r.top + r.bottom) / 2 - anchorY);
    if (overlap > bestOverlap + 12 || (Math.abs(overlap - bestOverlap) <= 12 && dist < closestDist)) {
      bestOverlap = overlap;
      closestDist = dist;
      bestPage = num;
    }
  }
  return bestPage;
}

async function loadPdfDocumentWithWidth(args: {
  readonly assetId: DocumentAssetId;
  readonly fetchPdfBytes: (assetId: DocumentAssetId) => Promise<Uint8Array>;
  readonly isCancelled: () => boolean;
  readonly onTask: (task: ReturnType<typeof getDocument>) => void;
}): Promise<{ readonly loadedDoc: PDFDocumentProxy; readonly firstPageWidth: number | null } | null> {
  const bytes = await args.fetchPdfBytes(args.assetId);
  if (args.isCancelled()) return null;
  const loadingTask = getDocument({ data: new Uint8Array(bytes) });
  args.onTask(loadingTask);
  const loadedDoc = await loadingTask.promise;
  if (args.isCancelled()) {
    void loadingTask.destroy();
    return null;
  }
  let firstPageWidth: number | null = null;
  try {
    const vp = (await loadedDoc.getPage(1)).getViewport({ scale: 1 });
    if (!args.isCancelled() && Number.isFinite(vp.width) && vp.width > 0) firstPageWidth = vp.width;
  } catch {
    // fallback cleanly
  }
  return { loadedDoc, firstPageWidth };
}

export function usePdfStudyDocument({
  assetId,
  fetchPdfBytes,
  focusPage,
  focusAnnotationId,
  loadErrorLabel,
  scrollContainerRef,
  onResetSelection,
}: {
  readonly assetId: DocumentAssetId;
  readonly fetchPdfBytes: (assetId: DocumentAssetId) => Promise<Uint8Array>;
  readonly focusPage?: number | null | undefined;
  readonly focusAnnotationId?: string | null | undefined;
  readonly loadErrorLabel: string;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly onResetSelection: () => void;
}) {
  const [loadState, setLoadState] = useState<PdfLoadState>({ pdfDoc: null, numPages: 0, loading: true, errorMsg: null });
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(0.85);
  const [activeFlashAnnotationId, setActiveFlashAnnotationId] = useState<string | null>(null);
  const userScaledRef = useRef(false);
  const basePageWidthRef = useRef<number | null>(null);

  const recomputeFitScale = useCallback(() => {
    if (userScaledRef.current) return;
    const containerWidth = scrollContainerRef.current?.clientWidth ?? 0;
    const baseWidth = basePageWidthRef.current ?? 0;
    if (containerWidth <= 64 || baseWidth <= 0) return;
    const fitted = Math.max(0.5, Math.min(1.15, Number(((containerWidth - 36) / baseWidth).toFixed(2))));
    setScale((prev) => (Math.abs(prev - fitted) < 0.02 ? prev : fitted));
  }, [scrollContainerRef]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => recomputeFitScale());
    observer.observe(el);
    return () => observer.disconnect();
  }, [recomputeFitScale, scrollContainerRef]);

  useEffect(() => {
    let cancelled = false;
    let currentTask: ReturnType<typeof getDocument> | null = null;
    userScaledRef.current = false;
    basePageWidthRef.current = null;
    setLoadState({ pdfDoc: null, numPages: 0, loading: true, errorMsg: null });
    onResetSelection();

    void loadPdfDocumentWithWidth({
      assetId, fetchPdfBytes, isCancelled: () => cancelled,
      onTask: (task) => { currentTask = task; },
    })
      .then((res) => {
        if (!res || cancelled) return;
        basePageWidthRef.current = res.firstPageWidth;
        setLoadState({ pdfDoc: res.loadedDoc, numPages: res.loadedDoc.numPages, loading: false, errorMsg: null });
        setCurrentPage(1);
        recomputeFitScale();
      })
      .catch(() => {
        if (!cancelled) setLoadState({ pdfDoc: null, numPages: 0, loading: false, errorMsg: loadErrorLabel });
      });

    return () => { cancelled = true; void currentTask?.destroy(); };
  }, [assetId, fetchPdfBytes, loadErrorLabel, onResetSelection, recomputeFitScale]);

  const scrollToPage = useCallback((pageNum: number) => {
    const clamped = Math.max(1, Math.min(pageNum, Math.max(loadState.numPages, pageNum)));
    setCurrentPage(clamped);
    const container = scrollContainerRef.current;
    const el = container?.querySelector<HTMLElement>(`[data-pdf-page="${clamped}"]`);
    if (container && el) {
      const nextTop = container.scrollTop + (el.getBoundingClientRect().top - container.getBoundingClientRect().top) - 12;
      container.scrollTo({ top: Math.max(0, nextTop), behavior: "smooth" });
    }
  }, [loadState.numPages, scrollContainerRef]);

  useEffect(() => {
    if (focusPage && focusPage >= 1 && loadState.numPages > 0) scrollToPage(Math.min(focusPage, loadState.numPages));
  }, [focusPage, loadState.numPages, scrollToPage]);

  useEffect(() => {
    if (!focusAnnotationId) return;
    setActiveFlashAnnotationId(focusAnnotationId);
    const timer = setTimeout(() => setActiveFlashAnnotationId(null), 2200);
    return () => clearTimeout(timer);
  }, [focusAnnotationId]);

  const adjustScale = useCallback((delta: number) => {
    userScaledRef.current = true;
    setScale((s) => Math.max(0.5, Math.min(2.4, Number((s + delta).toFixed(2)))));
  }, []);

  const updateActivePageFromScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const bestPage = resolveMostVisiblePdfPage(container);
    if (bestPage !== null) setCurrentPage(bestPage);
  }, [scrollContainerRef]);

  return { ...loadState, currentPage, scale, activeFlashAnnotationId, scrollToPage, adjustScale, updateActivePageFromScroll };
}
