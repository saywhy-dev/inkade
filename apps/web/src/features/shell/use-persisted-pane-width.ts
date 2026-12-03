import { clampPaneWidth, type UseResizablePaneResult } from "@inkade/ui";
import { useCallback, useState } from "react";
import {
  type PersistedPaneId,
  usePreferencesStore,
} from "./preferences-store.ts";

export interface UsePersistedPaneWidthOptions {
  readonly pane: PersistedPaneId;
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly side?: "left" | "right" | undefined;
}

/**
 * Manages a clamped resizable pane width persisted in the unified `"inkade:preferences:v1"` store
 * (client-only appearance state; never emits server preference patches).
 */
export function usePersistedPaneWidth({
  pane,
  defaultWidth,
  minWidth,
  maxWidth,
  side = "left",
}: UsePersistedPaneWidthOptions): UseResizablePaneResult {
  const fallbackWidth = clampPaneWidth(defaultWidth, minWidth, maxWidth);
  const storedWidth = usePreferencesStore((s) => s.paneWidths[pane]);
  const setPaneWidth = usePreferencesStore((s) => s.setPaneWidth);
  const width = clampPaneWidth(
    typeof storedWidth === "number" && Number.isFinite(storedWidth) ? storedWidth : fallbackWidth,
    minWidth,
    maxWidth,
  );
  const [isResizing, setIsResizing] = useState(false);

  const setWidth = useCallback(
    (next: number) => {
      if (!Number.isFinite(next)) return;
      setPaneWidth(pane, clampPaneWidth(next, minWidth, maxWidth));
    },
    [maxWidth, minWidth, pane, setPaneWidth],
  );

  const resizeByDelta = useCallback(
    (deltaPx: number) => {
      if (!Number.isFinite(deltaPx) || deltaPx === 0) return;
      const currentRaw = usePreferencesStore.getState().paneWidths[pane];
      const current = clampPaneWidth(
        typeof currentRaw === "number" && Number.isFinite(currentRaw) ? currentRaw : fallbackWidth,
        minWidth,
        maxWidth,
      );
      const signed = side === "right" ? -deltaPx : deltaPx;
      setPaneWidth(pane, clampPaneWidth(current + signed, minWidth, maxWidth));
    },
    [fallbackWidth, maxWidth, minWidth, pane, setPaneWidth, side],
  );

  const resetWidth = useCallback(() => {
    setPaneWidth(pane, fallbackWidth);
  }, [fallbackWidth, pane, setPaneWidth]);

  return {
    width,
    setWidth,
    resizeByDelta,
    resetWidth,
    isResizing,
    setIsResizing,
  };
}
