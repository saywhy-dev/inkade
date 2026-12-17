const CODE_WRAPPER_SELECTOR =
  '[data-slot="code-block-card"]:not([data-type="inkade-code-block"]) > div:not([data-code-header="true"])';
const HORIZONTAL_SCROLLER_SELECTOR = `pre, ${CODE_WRAPPER_SELECTOR}, .inkade-table-wrap, .tableWrapper`;
const EXCLUDED_HINT_CONTAINER_SELECTOR = ".not-typeset";
const TABLE_SCROLLER_SELECTOR = ".inkade-table-wrap, .tableWrapper";
const OVERFLOW_FADE_ATTR = "data-scroll-fade-x";
const RIGHT_EDGE = "right";

function isEligibleHorizontalScroller(el: HTMLElement): boolean {
  if (el.closest(EXCLUDED_HINT_CONTAINER_SELECTOR)) return false;
  if (el.matches(TABLE_SCROLLER_SELECTOR)) return Boolean(el.closest(".inkade-prose"));
  return el.matches("pre") || el.matches(CODE_WRAPPER_SELECTOR);
}

/** Applies the right-edge fade cue only while the element actually overflows and stays short of its end. */
function syncMobileOverflowFade(el: HTMLElement): void {
  const maxScrollLeft = el.scrollWidth - el.clientWidth;
  const hasOverflow = maxScrollLeft > 1;
  const atRightEdge = el.scrollLeft >= maxScrollLeft - 1;
  if (hasOverflow && !atRightEdge) {
    el.setAttribute(OVERFLOW_FADE_ATTR, RIGHT_EDGE);
  } else {
    el.removeAttribute(OVERFLOW_FADE_ATTR);
  }
}

/**
 * Watches wide `pre` / table scrollers inside the mobile canvas and toggles
 * `data-scroll-fade-x="right"` based on real overflow + scroll position, so the CSS edge fade never
 * dims content that fits or has already reached its trailing edge.
 */
export function observeMobileOverflowFade(container: HTMLElement): () => void {
  const tracked = new Set<HTMLElement>();
  const teardown: Array<() => void> = [];

  const resizeObserver =
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.target instanceof HTMLElement) syncMobileOverflowFade(entry.target);
          }
        });

  const attach = (el: HTMLElement): void => {
    if (tracked.has(el)) return;
    tracked.add(el);
    const handleScroll = (): void => {
      syncMobileOverflowFade(el);
    };
    el.addEventListener("scroll", handleScroll, { passive: true });
    resizeObserver?.observe(el);
    teardown.push(() => {
      el.removeEventListener("scroll", handleScroll);
      resizeObserver?.unobserve(el);
    });
    syncMobileOverflowFade(el);
  };

  const scan = (): void => {
    for (const el of Array.from(container.querySelectorAll<HTMLElement>(HORIZONTAL_SCROLLER_SELECTOR))) {
      if (isEligibleHorizontalScroller(el)) attach(el);
    }
  };

  scan();

  const mutationObserver =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          scan();
        });
  mutationObserver?.observe(container, { childList: true, subtree: true });

  const view = container.ownerDocument.defaultView;
  const handleViewportResize = (): void => {
    for (const el of tracked) syncMobileOverflowFade(el);
  };
  view?.addEventListener("resize", handleViewportResize);

  return () => {
    mutationObserver?.disconnect();
    resizeObserver?.disconnect();
    view?.removeEventListener("resize", handleViewportResize);
    for (const dispose of teardown) dispose();
    teardown.length = 0;
    tracked.clear();
  };
}
