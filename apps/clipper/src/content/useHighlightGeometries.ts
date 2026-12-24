import { CLIPPER_ROOT_ELEMENT_ID } from "@inkade/clipper-core/dom";
import type { EntityCommentRecord } from "@inkade/core/clipper-lite";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  buildDocumentTextIndex,
  computeHighlightOverlayState,
  type DocumentTextIndex,
  type HighlightOverlayGeometry,
  type ViewportRect,
} from "./highlight-renderer.ts";
import { CHROME_ATTR_SELECTOR, translateRect } from "./overlay-geometry.ts";

interface PageSpaceGeometry {
  readonly highlight: HighlightOverlayGeometry["highlight"];
  readonly rects: readonly ViewportRect[];
  readonly anchorRect: ViewportRect;
}

export interface HighlightGeometriesResult {
  readonly geometries: readonly HighlightOverlayGeometry[];
  readonly driftedHighlights: readonly EntityCommentRecord[];
  readonly remeasure: () => void;
}

/** Measures highlight bounding boxes in container-relative coordinates and attaches click hit testing. */
export function useHighlightGeometries({
  highlights,
  rootNode,
  scrollContainer,
  hasActivePopover,
  onHitHighlight,
  onClearActive,
}: {
  readonly highlights: readonly EntityCommentRecord[];
  readonly rootNode?: HTMLElement | null | undefined;
  readonly scrollContainer?: HTMLElement | null | undefined;
  readonly hasActivePopover?: boolean | undefined;
  readonly onHitHighlight: (highlight: EntityCommentRecord) => void;
  readonly onClearActive: () => void;
}): HighlightGeometriesResult {
  const [measured, setMeasured] = useState<readonly PageSpaceGeometry[]>([]);
  const [driftedHighlights, setDriftedHighlights] = useState<readonly EntityCommentRecord[]>([]);
  const [remeasureTick, setRemeasureTick] = useState(0);
  const [scrollOffset, setScrollOffset] = useState({ x: 0, y: 0 });
  const scrollOffsetRef = useRef({ x: 0, y: 0 });
  const hasActiveRef = useRef(Boolean(hasActivePopover));
  const textIndexCacheRef = useRef<{ readonly root: Node; readonly index: DocumentTextIndex } | null>(
    null,
  );
  const remeasure = useCallback(() => {
    textIndexCacheRef.current = null;
    setRemeasureTick((n) => n + 1);
  }, []);

  useLayoutEffect(() => {
    hasActiveRef.current = Boolean(hasActivePopover);
  });

  useEffect(() => {
    if (
      highlights.length === 0 ||
      typeof document === "undefined" ||
      typeof window === "undefined"
    ) {
      textIndexCacheRef.current = null;
      setMeasured([]);
      setDriftedHighlights([]);
      return;
    }

    let rafId = 0;
    let mutationTimer = 0;

    const readScroll = () =>
      scrollContainer
        ? { x: scrollContainer.scrollLeft, y: scrollContainer.scrollTop }
        : { x: window.scrollX, y: window.scrollY };

    const resolveTextIndex = (targetRoot: Node): DocumentTextIndex => {
      const cached = textIndexCacheRef.current;
      if (cached && cached.root === targetRoot) {
        return cached.index;
      }
      const allowInsideShadow = Boolean(rootNode && rootNode !== document.body);
      const index = buildDocumentTextIndex(targetRoot, { allowInsideShadow });
      textIndexCacheRef.current = { root: targetRoot, index };
      return index;
    };

    const measure = () => {
      const targetRoot = rootNode ?? document.body;
      const { geometries: raw, driftedHighlights: drifted } = computeHighlightOverlayState(
        document,
        highlights,
        targetRoot,
        targetRoot ? resolveTextIndex(targetRoot) : undefined,
      );
      const { x: sx, y: sy } = readScroll();
      scrollOffsetRef.current = { x: sx, y: sy };
      setScrollOffset({ x: sx, y: sy });
      setDriftedHighlights(drifted);
      setMeasured(
        raw.map((item) => ({
          highlight: item.highlight,
          rects: item.rects.map((rect) => translateRect(rect, sx, sy)),
          anchorRect: translateRect(item.anchorRect, sx, sy),
        })),
      );
    };

    let pendingInnerScrollMeasure = false;
    const syncScroll = () => {
      const { x: sx, y: sy } = readScroll();
      if (sx !== scrollOffsetRef.current.x || sy !== scrollOffsetRef.current.y) {
        scrollOffsetRef.current = { x: sx, y: sy };
        setScrollOffset({ x: sx, y: sy });
      }
      if (pendingInnerScrollMeasure) {
        pendingInnerScrollMeasure = false;
        measure();
      }
    };

    const schedule = (run: () => void) => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        run();
      });
    };
    const scheduleMeasure = () => schedule(measure);
    const scheduleDebouncedMutation = () => {
      if (mutationTimer !== 0) window.clearTimeout(mutationTimer);
      mutationTimer = window.setTimeout(() => {
        mutationTimer = 0;
        scheduleMeasure();
      }, 120);
    };

    measure();

    const onScroll = (event: Event) => {
      if (!scrollContainer) {
        const target = event.target;
        if (
          typeof Element !== "undefined" &&
          target instanceof Element &&
          target !== document.documentElement &&
          target !== document.body &&
          !target.closest?.(CHROME_ATTR_SELECTOR)
        ) {
          pendingInnerScrollMeasure = true;
        }
      }
      schedule(syncScroll);
    };

    const scrollTarget: EventTarget = scrollContainer ?? window;
    scrollTarget.addEventListener("scroll", onScroll, {
      passive: true,
      capture: !scrollContainer,
    });
    window.addEventListener("resize", scheduleMeasure, { passive: true });
    const observer = new MutationObserver((mutations) => {
      const onlyOwnShadow = mutations.every((m) => {
        const targetEl =
          m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement;
        return (
          targetEl?.id === CLIPPER_ROOT_ELEMENT_ID ||
          Boolean(targetEl?.closest?.(CHROME_ATTR_SELECTOR))
        );
      });
      if (onlyOwnShadow) return;
      // Only invalidate the cached text index when DOM content actually mutates.
      if (mutations.some((m) => m.type === "childList" || m.type === "characterData")) {
        textIndexCacheRef.current = null;
      }
      scheduleDebouncedMutation();
    });
    const observedRoot = rootNode ?? document.body;
    observer.observe(observedRoot, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });

    let parentAttrObserver: MutationObserver | null = null;
    if (observedRoot.parentElement) {
      parentAttrObserver = new MutationObserver(() => {
        scheduleMeasure();
      });
      parentAttrObserver.observe(observedRoot.parentElement, {
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    }

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      let initialized = false;
      resizeObserver = new ResizeObserver(() => {
        if (!initialized) {
          initialized = true;
          return;
        }
        scheduleMeasure();
      });
      resizeObserver.observe(observedRoot);
      if (observedRoot.parentElement) {
        resizeObserver.observe(observedRoot.parentElement);
      }
      if (
        observedRoot === document.body &&
        document.documentElement &&
        document.documentElement !== observedRoot.parentElement
      ) {
        resizeObserver.observe(document.documentElement);
      }
    }

    return () => {
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      if (mutationTimer !== 0) window.clearTimeout(mutationTimer);
      scrollTarget.removeEventListener("scroll", onScroll, !scrollContainer);
      window.removeEventListener("resize", scheduleMeasure);
      observer.disconnect();
      parentAttrObserver?.disconnect();
      resizeObserver?.disconnect();
      textIndexCacheRef.current = null;
    };
  }, [highlights, remeasureTick, rootNode, scrollContainer]);

  const geometries = useMemo<readonly HighlightOverlayGeometry[]>(
    () =>
      measured.map((item) => ({
        highlight: item.highlight,
        rects: item.rects.map((rect) =>
          translateRect(rect, -scrollOffset.x, -scrollOffset.y),
        ),
        anchorRect: translateRect(item.anchorRect, -scrollOffset.x, -scrollOffset.y),
      })),
    [measured, scrollOffset],
  );
  const geometriesRef = useRef<readonly HighlightOverlayGeometry[]>(geometries);
  useLayoutEffect(() => {
    geometriesRef.current = geometries;
  });

  useEffect(() => {
    if (highlights.length === 0 || typeof document === "undefined") return;
    const clickTarget: Document | HTMLElement = scrollContainer ?? rootNode ?? document;
    const onDocClick = (event: Event) => {
      const mouseEvent = event as MouseEvent;
      const target = mouseEvent.target as Element | null;
      if (
        target?.closest?.(
          `a, button, input, textarea, ${CHROME_ATTR_SELECTOR}, .ink-float-card, .ink-reader-bar, .ink-hl-pin, .ink-toast-stack`,
        )
      ) {
        return;
      }
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;

      const x = mouseEvent.clientX;
      const y = mouseEvent.clientY;
      for (const item of geometriesRef.current) {
        if (
          item.rects.some(
            (r) => x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height,
          )
        ) {
          onHitHighlight(item.highlight);
          return;
        }
      }
      onClearActive();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && hasActiveRef.current) {
        event.preventDefault();
        event.stopPropagation();
        onClearActive();
      }
    };
    clickTarget.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      clickTarget.removeEventListener("click", onDocClick);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [highlights.length, rootNode, scrollContainer, onHitHighlight, onClearActive]);

  return { geometries, driftedHighlights, remeasure };
}
