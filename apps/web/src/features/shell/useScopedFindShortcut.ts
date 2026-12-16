import type React from "react";
import { useCallback } from "react";
import { useAppShortcut } from "../../lib/shortcuts.ts";

export const NESTED_FIND_SCOPE_ATTR = "data-find-scope";
export const NESTED_FIND_SCOPE_VALUE = "nested";

export interface UseScopedFindShortcutOptions {
  readonly scope: "primary" | "nested";
  readonly containerRef?: React.RefObject<HTMLElement | null> | undefined;
  readonly enabled?: boolean | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly onOpen: () => void;
}

function isInsideNestedFindScope(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (el?.closest(`[${NESTED_FIND_SCOPE_ATTR}="${NESTED_FIND_SCOPE_VALUE}"]`)) {
    return true;
  }
  if (typeof document !== "undefined" && document.activeElement instanceof Element) {
    return Boolean(
      document.activeElement.closest(`[${NESTED_FIND_SCOPE_ATTR}="${NESTED_FIND_SCOPE_VALUE}"]`),
    );
  }
  return false;
}

/**
 * Focus-aware Cmd/Ctrl+F router shared across DocumentDetailView, DailyOutlineView,
 * and WorkspaceSplitPane so nested split panes capture find shortcuts without being
 * hijacked by primary-pane window listeners, guarded by unified overlay exclusion.
 */
export function useScopedFindShortcut({
  scope,
  containerRef,
  enabled = true,
  overlayOwnerId,
  onOpen,
}: UseScopedFindShortcutOptions): void {
  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "f") {
        return;
      }

      const targetEl = event.target instanceof Element ? event.target : null;
      const activeEl =
        typeof document !== "undefined" && document.activeElement instanceof Element
          ? document.activeElement
          : null;

      if (scope === "nested") {
        const container = containerRef?.current;
        if (!container) return;
        const inContainer =
          (targetEl !== null && container.contains(targetEl)) ||
          (activeEl !== null && container.contains(activeEl));
        if (!inContainer) return;
        event.preventDefault();
        onOpen();
        return;
      }

      if (isInsideNestedFindScope(event.target)) {
        return;
      }
      event.preventDefault();
      onOpen();
    },
    [containerRef, onOpen, scope],
  );

  useAppShortcut({
    enabled,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: true,
    overlayOwnerId,
    onKeyDown: handleKeyDown,
  });
}
