import type React from "react";
import { useLayoutEffect } from "react";

/**
 * Mirrors horizontal overflow state onto `data-scroll-fade-x="right"` so
 * `.inkade-scroll-fade-x` only masks trailing content while the element can
 * actually scroll further right. Works with any scroll container ref.
 */
export function useOverflowFadeX<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  enabled = true,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!enabled) {
      el.removeAttribute("data-scroll-fade-x");
      return;
    }

    const sync = (): void => {
      const maxScrollLeft = el.scrollWidth - el.clientWidth;
      const hasOverflow = maxScrollLeft > 1;
      const atRightEdge = el.scrollLeft >= maxScrollLeft - 1;
      if (hasOverflow && !atRightEdge) {
        el.setAttribute("data-scroll-fade-x", "right");
      } else {
        el.removeAttribute("data-scroll-fade-x");
      }
    };

    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const view = el.ownerDocument.defaultView;
    view?.addEventListener("resize", sync);

    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    const observeChildren = (): void => {
      if (!observer) return;
      observer.disconnect();
      observer.observe(el);
      for (const child of Array.from(el.children)) observer.observe(child);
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
      el.removeEventListener("scroll", sync);
      view?.removeEventListener("resize", sync);
      observer?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [ref, enabled]);
}
