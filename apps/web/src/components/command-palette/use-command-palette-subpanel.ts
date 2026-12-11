import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";
import type {
  CommandPaletteAction,
  CommandPaletteSubAction,
  InternalCommandPaletteEntry,
} from "./command-palette-types.tsx";

export interface SubPanelState {
  readonly id: string;
  readonly title: string;
  readonly items: readonly CommandPaletteSubAction[];
}

function matchesSubAction(item: CommandPaletteSubAction, query: string): boolean {
  if (!query) return true;
  return (
    item.label.toLowerCase().includes(query) ||
    Boolean(item.description?.toLowerCase().includes(query)) ||
    Boolean(item.keywords?.some((keyword) => keyword.toLowerCase().includes(query)))
  );
}

export function toSubPanelEntries(
  items: readonly CommandPaletteSubAction[],
  subQuery: string,
): readonly InternalCommandPaletteEntry[] {
  return items
    .filter((item) => matchesSubAction(item, subQuery))
    .map((item) => ({
      id: `sub:${item.id}`,
      entryType: "action",
      label: item.label,
      action: {
        id: item.id,
        label: item.label,
        ...(item.description ? { description: item.description } : {}),
        ...(item.icon ? { icon: item.icon } : {}),
        ...(item.shortcut ? { shortcut: item.shortcut } : {}),
        ...(item.keywords ? { keywords: item.keywords } : {}),
        ...(item.active ? { active: true } : {}),
        onSelect: item.onSelect,
      } satisfies CommandPaletteAction,
    }));
}

function focusCommandInputElement(headerEl: HTMLDivElement | null): void {
  const findInput = () => headerEl?.querySelector<HTMLInputElement>("[cmdk-input], input");
  const el = findInput();
  if (el?.isConnected) el.focus();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      const nextEl = findInput();
      if (nextEl?.isConnected) nextEl.focus();
    });
  }
}

export function useCommandPaletteSubPanel(
  open: boolean,
  onQueryChange: (query: string) => void,
  searchHeaderRef: React.RefObject<HTMLDivElement | null>,
) {
  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(null);
  const [subPanel, setSubPanel] = useState<SubPanelState | null>(null);
  const [suppressPointerHover, setSuppressPointerHover] = useState(false);
  const suppressPointerHoverRef = useRef(false);
  const lastPointerCoordsRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const suppressedAnchorRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const pendingSubPanelHighlightRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) {
      setHighlightedEntryId(null);
      setSubPanel(null);
      suppressPointerHoverRef.current = false;
      setSuppressPointerHover(false);
      lastPointerCoordsRef.current = null;
      suppressedAnchorRef.current = null;
      pendingSubPanelHighlightRef.current = null;
    }
  }, [open]);

  // Re-assert the active sub-item highlight synchronously before paint when cmdk's
  // unmount cleanup for the departing root CommandItem resets selection to index 0.
  useLayoutEffect(() => {
    const pending = pendingSubPanelHighlightRef.current;
    if (!subPanel || pending === null) return;
    if (highlightedEntryId !== pending) {
      pendingSubPanelHighlightRef.current = null;
      setHighlightedEntryId(pending);
    }
  }, [highlightedEntryId, subPanel]);

  useEffect(() => {
    if (!subPanel) return;
    const timer = window.setTimeout(() => {
      pendingSubPanelHighlightRef.current = null;
    }, 0);
    return () => window.clearTimeout(timer);
  }, [subPanel]);

  const recordPointerCoords = useCallback((x: number, y: number): void => {
    lastPointerCoordsRef.current = { x, y };
  }, []);

  const handlePointerMoveCapture = useCallback((x: number, y: number): void => {
    lastPointerCoordsRef.current = { x, y };
    if (!suppressPointerHoverRef.current) return;
    const anchor = suppressedAnchorRef.current;
    if (!anchor) {
      suppressedAnchorRef.current = { x, y };
      return;
    }
    if (Math.hypot(x - anchor.x, y - anchor.y) > 2) {
      suppressedAnchorRef.current = null;
      pendingSubPanelHighlightRef.current = null;
      suppressPointerHoverRef.current = false;
      setSuppressPointerHover(false);
    }
  }, []);

  const clearPointerHoverSuppression = useCallback((): void => {
    pendingSubPanelHighlightRef.current = null;
    if (!suppressPointerHoverRef.current) return;
    suppressedAnchorRef.current = null;
    suppressPointerHoverRef.current = false;
    setSuppressPointerHover(false);
  }, []);

  const pushSubPanel = useCallback(
    (action: CommandPaletteAction): void => {
      if (!action.submenu || action.submenu.length === 0) return;
      const activeSubItem = action.submenu.find((item) => item.active) ?? action.submenu[0];
      const targetId = activeSubItem ? `sub:${activeSubItem.id}` : null;
      suppressedAnchorRef.current = lastPointerCoordsRef.current;
      suppressPointerHoverRef.current = true;
      setSuppressPointerHover(true);
      pendingSubPanelHighlightRef.current = targetId;
      setSubPanel({ id: action.id, title: action.label, items: action.submenu });
      setHighlightedEntryId(targetId);
      onQueryChange("");
      focusCommandInputElement(searchHeaderRef.current);
    },
    [onQueryChange, searchHeaderRef],
  );

  const popSubPanel = useCallback((): void => {
    suppressedAnchorRef.current = lastPointerCoordsRef.current;
    suppressPointerHoverRef.current = true;
    setSuppressPointerHover(true);
    pendingSubPanelHighlightRef.current = null;
    setSubPanel(null);
    setHighlightedEntryId(null);
    onQueryChange("");
    focusCommandInputElement(searchHeaderRef.current);
  }, [onQueryChange, searchHeaderRef]);

  return {
    highlightedEntryId,
    setHighlightedEntryId,
    subPanel,
    suppressPointerHover,
    suppressPointerHoverRef,
    recordPointerCoords,
    handlePointerMoveCapture,
    clearPointerHoverSuppression,
    pushSubPanel,
    popSubPanel,
  };
}
