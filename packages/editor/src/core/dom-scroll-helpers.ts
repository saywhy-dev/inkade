import { isScrollAreaViewport } from "@inkade/ui";

/**
 * Walks ancestors to locate the nearest scrollable container, honoring `@inkade/ui` ScrollArea viewports.
 */
export function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  if (typeof window === "undefined") return null;
  let parent = el?.parentElement ?? null;
  while (parent) {
    if (isScrollAreaViewport(parent)) {
      return parent;
    }
    const style = window.getComputedStyle(parent);
    if (style.overflowY === "auto" || style.overflowY === "scroll") {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}
