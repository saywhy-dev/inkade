import { useEffect, useLayoutEffect, useRef } from "react";

export interface OptionalHistoryRouter {
  readonly state: {
    readonly location: {
      readonly pathname?: string | undefined;
      readonly state: { readonly __TSR_index?: unknown };
    };
  };
  readonly history: { readonly back: () => void };
}

export interface WorkspaceListScrollSnapshot {
  readonly scrollTop: number;
  readonly anchorId: string | null;
}

const MAX_LIST_SNAPSHOTS = 24;
const listSnapshots = new Map<string, WorkspaceListScrollSnapshot>();

/** True when a same-origin in-app navigation history entry exists to pop safely. */
export function hasSameOriginInAppHistory(router: OptionalHistoryRouter | null): boolean {
  if (typeof window === "undefined") return false;
  if (router) {
    const index = router.state.location.state.__TSR_index;
    return typeof index === "number" && index > 0;
  }
  const historyState = window.history.state as { readonly __TSR_index?: unknown } | null;
  if (typeof historyState?.__TSR_index === "number") {
    return historyState.__TSR_index > 0;
  }
  if (window.history.length <= 1 || !document.referrer) return false;
  try {
    return new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** Pops back in router history when reachable from an in-app screen, otherwise calls `fallback`. */
export function navigateBackOrFallback(
  router: OptionalHistoryRouter | null,
  fallback: () => void,
): void {
  if (hasSameOriginInAppHistory(router)) {
    if (router) router.history.back();
    else window.history.back();
    return;
  }
  fallback();
}

export function recordWorkspaceListSnapshot(
  key: string,
  snapshot: WorkspaceListScrollSnapshot,
): void {
  if (!key) return;
  if (listSnapshots.has(key)) listSnapshots.delete(key);
  listSnapshots.set(key, snapshot);
  while (listSnapshots.size > MAX_LIST_SNAPSHOTS) {
    const oldest = listSnapshots.keys().next().value;
    if (oldest === undefined) break;
    listSnapshots.delete(oldest);
  }
}

export function clearWorkspaceListSnapshots(): void {
  listSnapshots.clear();
}

export function buildCurrentRouteRestoreKey(): string {
  if (typeof window === "undefined") return "";
  return `${window.location.pathname}${window.location.search}`;
}

function resolveFocusableRestoreTarget(
  targetEl: HTMLElement | null | undefined,
): HTMLElement | null {
  if (!targetEl) return null;
  if (targetEl.tabIndex >= 0 || targetEl.hasAttribute("tabindex")) {
    return targetEl;
  }
  return (
    targetEl.querySelector<HTMLElement>("button[data-library-row-doc], button, [tabindex]") ??
    targetEl
  );
}

/**
 * Restores list scroll offset and trigger-row focus after returning from a full-page detail route
 * (or re-mounting a view whose snapshot was recorded before navigating away).
 */
export function useWorkspaceListReturnRestore({
  restoreKey,
  isReady,
  getScrollContainer,
  getItemElement,
  onScrollToItem,
}: {
  readonly restoreKey: string;
  readonly isReady: boolean;
  readonly getScrollContainer?: (() => HTMLElement | null) | undefined;
  readonly getItemElement?: ((anchorId: string) => HTMLElement | null) | undefined;
  readonly onScrollToItem?: ((anchorId: string) => void) | undefined;
}): void {
  const restoredKeyRef = useRef<string | null>(null);
  const getScrollRef = useRef(getScrollContainer);
  const getItemRef = useRef(getItemElement);
  const scrollToItemRef = useRef(onScrollToItem);
  useLayoutEffect(() => {
    getScrollRef.current = getScrollContainer;
    getItemRef.current = getItemElement;
    scrollToItemRef.current = onScrollToItem;
  }, [getScrollContainer, getItemElement, onScrollToItem]);

  useEffect(() => {
    if (!isReady || !restoreKey) return;
    if (restoredKeyRef.current === restoreKey) return;
    const saved = listSnapshots.get(restoreKey);
    if (!saved) return;

    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return;
      restoredKeyRef.current = restoreKey;
      listSnapshots.delete(restoreKey);

      const container = getScrollRef.current?.();
      if (container && saved.scrollTop > 0) {
        container.scrollTop = saved.scrollTop;
      }
      if (saved.anchorId) {
        if (!container || saved.scrollTop === 0) {
          scrollToItemRef.current?.(saved.anchorId);
        }
        const focusTarget = resolveFocusableRestoreTarget(getItemRef.current?.(saved.anchorId));
        focusTarget?.focus({ preventScroll: Boolean(container && saved.scrollTop > 0) });
      }
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [isReady, restoreKey]);
}
