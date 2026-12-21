import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

export interface OverflowFadeXState<T extends HTMLElement> {
  readonly ref: RefObject<T | null>;
  readonly canScrollRight: boolean;
  readonly sync: () => void;
}

/**
 * Tracks horizontal overflow on a scroll container and exposes `canScrollRight`
 * so scroll-fade masks only appear while more content sits off the right edge.
 * Observes container/child resizes and child list mutations without re-subscribing on render.
 */
export function useOverflowFadeX<T extends HTMLElement>(): OverflowFadeXState<T> {
  const ref = useRef<T | null>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const sync = useCallback((): void => {
    const el = ref.current;
    if (!el) return;
    const maxScrollLeft = el.scrollWidth - el.clientWidth;
    const hasOverflow = maxScrollLeft > 1;
    const atRightEdge = el.scrollLeft >= maxScrollLeft - 1;
    setCanScrollRight(hasOverflow && !atRightEdge);
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    sync();
    const view = el.ownerDocument.defaultView;
    view?.addEventListener("resize", sync);
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    const observeChildren = (): void => {
      if (!resizeObserver) return;
      resizeObserver.disconnect();
      resizeObserver.observe(el);
      for (const child of Array.from(el.children)) {
        resizeObserver.observe(child);
      }
    };
    observeChildren();
    const mutationObserver =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            observeChildren();
            sync();
          });
    mutationObserver?.observe(el, { childList: true });
    return () => {
      view?.removeEventListener("resize", sync);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [sync]);

  return { ref, canScrollRight, sync };
}
