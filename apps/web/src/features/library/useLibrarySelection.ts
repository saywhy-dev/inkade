import type { DocumentId, DocumentSummary, LibraryViewMode } from "@inkade/core";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeAnchorRangeSelection, resolveSelectionAnchor } from "../../lib/selection-range.ts";
import { useInkadeHotkey } from "../../lib/shortcuts.ts";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import { useLibraryStudioNavigation } from "./hooks/useLibraryStudioNavigation.ts";
import type { LibraryViewUrlState } from "./types.ts";
import { LIBRARY_VIEW_MODES } from "@inkade/core";

function useLibrarySelectionSync({
  isUrlSearchControlled,
  urlDocId,
  viewMode,
  showSplitPreview,
  isMdUp,
  filteredDocs,
  selectedDocId,
  activeCursorDocId,
  setLocalSelectedDocId,
  setActiveCursorDocId,
}: {
  readonly isUrlSearchControlled: boolean;
  readonly urlDocId: DocumentId | undefined;
  readonly viewMode: LibraryViewMode;
  readonly showSplitPreview: boolean;
  readonly isMdUp: boolean;
  readonly filteredDocs: readonly DocumentSummary[];
  readonly selectedDocId: DocumentId | null;
  readonly activeCursorDocId: DocumentId | null;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setActiveCursorDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
}): void {
  const prevUrlDocRef = useRef<DocumentId | undefined>(urlDocId);

  useEffect(() => {
    const prevUrlDoc = prevUrlDocRef.current;
    prevUrlDocRef.current = urlDocId;
    if (!isUrlSearchControlled || prevUrlDoc === urlDocId) return;
    setLocalSelectedDocId(urlDocId ?? null);
  }, [isUrlSearchControlled, setLocalSelectedDocId, urlDocId]);

  useEffect(() => {
    if (filteredDocs.length === 0) {
      setLocalSelectedDocId(null);
      setActiveCursorDocId(null);
      return;
    }
    if (viewMode === LIBRARY_VIEW_MODES.byKey.List && showSplitPreview) {
      if (!selectedDocId || !filteredDocs.some((d) => d.id === selectedDocId)) {
        setLocalSelectedDocId(isMdUp ? (filteredDocs[0]?.id ?? null) : null);
      }
      return;
    }
    if (activeCursorDocId && !filteredDocs.some((d) => d.id === activeCursorDocId)) {
      setActiveCursorDocId(null);
    }
  }, [
    activeCursorDocId,
    filteredDocs,
    isMdUp,
    selectedDocId,
    setActiveCursorDocId,
    setLocalSelectedDocId,
    showSplitPreview,
    viewMode,
  ]);
}

function useLibraryBulkSelection(
  allDocs: readonly DocumentSummary[],
  filteredDocs: readonly DocumentSummary[],
) {
  const [selectedDocIds, setSelectedDocIds] = useState<ReadonlySet<DocumentId>>(() => new Set());
  const selectedDocs = useMemo(
    () => allDocs.filter((d) => d.trashedAt === null && selectedDocIds.has(d.id)),
    [allDocs, selectedDocIds],
  );
  const anchorDocIdRef = useRef<DocumentId | null>(null);
  const toggleDocSelection = useCallback(
    (docId: DocumentId, shiftKey = false, orderedDocs?: readonly DocumentSummary[]) => {
      const items = orderedDocs ?? filteredDocs;
      const anchor = anchorDocIdRef.current;
      const anchorValid =
        shiftKey && anchor !== null && items.some((item) => item.id === anchor);
      const nextAnchor = resolveSelectionAnchor(anchor, docId, shiftKey, items);
      anchorDocIdRef.current = nextAnchor;
      setSelectedDocIds((prev) =>
        computeAnchorRangeSelection(
          prev,
          docId,
          anchorValid,
          anchorValid ? nextAnchor : null,
          items,
        ),
      );
    },
    [filteredDocs],
  );
  const toggleSelectAllVisible = useCallback(() => {
    setSelectedDocIds((prev) => {
      const visibleIds = filteredDocs.map((d) => d.id);
      if (visibleIds.length === 0) return prev;
      anchorDocIdRef.current = null;
      return visibleIds.every((id) => prev.has(id)) ? new Set() : new Set(visibleIds);
    });
  }, [filteredDocs]);
  return { selectedDocIds, setSelectedDocIds, selectedDocs, toggleDocSelection, toggleSelectAllVisible };
}

function useLibrarySplitControl() {
  const splitOpen = useWorkspaceTabsStore((s) => s.splitOpen);
  const globalSplitDocId = useWorkspaceTabsStore((s) => s.splitDocId);
  const splitDocId = splitOpen ? globalSplitDocId : null;
  const setSplitDocId = useCallback((nextId: DocumentId | null): void => {
    if (nextId) useWorkspaceShellStore.getState().openSplitDocument(nextId);
    else useWorkspaceTabsStore.getState().closeSplit();
  }, []);
  return { splitDocId, setSplitDocId };
}

function focusLibraryRowElement(
  rowEl: HTMLElement | undefined,
): void {
  if (!rowEl) return;
  const focusTarget =
    rowEl.tagName === "BUTTON"
      ? rowEl
      : rowEl.querySelector<HTMLElement>("button[data-library-row-doc], [tabindex]");
  (focusTarget ?? rowEl).focus({ preventScroll: true });
}

/** Manages library document selection, bulk selection, navigation, and keyboard controls. */
export function useLibrarySelection({
  navigation,
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  onSelectDocument,
  viewMode,
  showSplitPreview = false,
  setViewMode,
  isMdUp,
  isLgUp,
  allDocs,
  filteredDocs,
  bulkTagPopoverOpen,
  setBulkTagPopoverOpen,
  displayPopoverOpen,
  setDisplayPopoverOpen,
  scrollToDocIdRef,
  getScrollTop,
}: {
  readonly navigation: AppNavigationAdapter;
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSelectDocument?: ((doc: DocumentSummary) => void) | undefined;
  readonly viewMode: LibraryViewMode;
  readonly showSplitPreview?: boolean | undefined;
  readonly setViewMode: (next: LibraryViewMode) => void;
  readonly isMdUp: boolean;
  readonly isLgUp: boolean;
  readonly allDocs: readonly DocumentSummary[];
  readonly filteredDocs: readonly DocumentSummary[];
  readonly bulkTagPopoverOpen: boolean;
  readonly setBulkTagPopoverOpen: (next: boolean) => void;
  readonly displayPopoverOpen: boolean;
  readonly setDisplayPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly getScrollTop?: (() => number) | undefined;
}) {
  const [localSelectedDocId, setLocalSelectedDocId] = useState<DocumentId | null>(
    () => urlState?.doc ?? null,
  );
  const [activeCursorDocId, setActiveCursorDocId] = useState<DocumentId | null>(null);
  const { splitDocId, setSplitDocId } = useLibrarySplitControl();
  const itemRefs = useRef<Map<DocumentId, HTMLElement>>(new Map());
  const visualOrderDocsRef = useRef<readonly DocumentSummary[] | null>(null);
  const selectedDocId = isUrlSearchControlled ? (urlState?.doc ?? localSelectedDocId) : localSelectedDocId;

  useLibrarySelectionSync({
    isUrlSearchControlled, urlDocId: urlState?.doc, viewMode, showSplitPreview, isMdUp, filteredDocs,
    selectedDocId, activeCursorDocId, setLocalSelectedDocId, setActiveCursorDocId,
  });

  const bulk = useLibraryBulkSelection(allDocs, filteredDocs);
  const studioNav = useLibraryStudioNavigation({
    navigation, isUrlSearchControlled, urlState, onUrlStateChange, onSelectDocument, setViewMode, isLgUp,
    selectedDocId, setLocalSelectedDocId, setActiveCursorDocId, setSplitDocId,
    itemRefs, scrollToDocIdRef, getScrollTop,
  });
  const setSelectedDocId = useCallback(
    (next: DocumentId | null) => {
      void studioNav.requestSelectedDocChange(next);
    },
    [studioNav],
  );

  const usesSplitPreview = viewMode === LIBRARY_VIEW_MODES.byKey.List && Boolean(showSplitPreview);
  // Read `visualOrderDocsRef` at event time because child views (e.g. LibraryPowerTable)
  // mutate it during render/effect without triggering a parent re-render.
  const readLibraryNavState = () => {
    const ordered = visualOrderDocsRef.current;
    const docs = ordered && ordered.length > 0 ? ordered : filteredDocs;
    const cursorId = usesSplitPreview ? selectedDocId : activeCursorDocId;
    const idx = cursorId ? docs.findIndex((d) => d.id === cursorId) : -1;
    const doc = docs[Math.max(0, idx)] ?? null;
    const canDrive = !displayPopoverOpen && !bulkTagPopoverOpen && docs.length > 0;
    return { docs, idx, doc, canDrive };
  };

  const moveLibraryCursor = (event: KeyboardEvent, delta: 1 | -1): void => {
    const { docs, idx, canDrive } = readLibraryNavState();
    if (!canDrive) return;
    event.preventDefault();
    const nextIdx =
      delta > 0
        ? Math.min(docs.length - 1, idx < 0 ? 0 : idx + 1)
        : Math.max(0, idx < 0 ? 0 : idx - 1);
    const nextDoc = docs[nextIdx];
    if (!nextDoc) return;
    if (usesSplitPreview) setSelectedDocId(nextDoc.id);
    else setActiveCursorDocId(nextDoc.id);
    if (scrollToDocIdRef.current) scrollToDocIdRef.current(nextDoc.id);
    else itemRefs.current.get(nextDoc.id)?.scrollIntoView({ block: "nearest" });
    if (!usesSplitPreview) focusLibraryRowElement(itemRefs.current.get(nextDoc.id));
  };

  const appHotkeys = useAppHotkeys();
  const baseLibraryHotkeyOpts = { guardMode: "editable" as const, ignoreWhenOverlayOpen: true };

  useInkadeHotkey(
    appHotkeys["library-clear-selection"],
    () => {
      if (bulkTagPopoverOpen) setBulkTagPopoverOpen(false);
      else if (displayPopoverOpen) setDisplayPopoverOpen(false);
      else if (bulk.selectedDocIds.size > 0) bulk.setSelectedDocIds(new Set());
      else if (activeCursorDocId !== null) setActiveCursorDocId(null);
    },
    baseLibraryHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["library-display-options"],
    (event) => {
      event.preventDefault();
      setDisplayPopoverOpen((prev) => !prev);
    },
    baseLibraryHotkeyOpts,
  );
  useInkadeHotkey(appHotkeys["library-next"], (e) => moveLibraryCursor(e, 1), baseLibraryHotkeyOpts);
  useInkadeHotkey("ArrowDown", (e) => moveLibraryCursor(e, 1), baseLibraryHotkeyOpts);
  useInkadeHotkey(appHotkeys["library-prev"], (e) => moveLibraryCursor(e, -1), baseLibraryHotkeyOpts);
  useInkadeHotkey("ArrowUp", (e) => moveLibraryCursor(e, -1), baseLibraryHotkeyOpts);
  useInkadeHotkey(
    appHotkeys["library-select-toggle"],
    (event) => {
      const { doc, canDrive } = readLibraryNavState();
      if (!canDrive || !doc) return;
      event.preventDefault();
      bulk.toggleDocSelection(doc.id);
    },
    baseLibraryHotkeyOpts,
  );
  useInkadeHotkey(
    appHotkeys["library-open"],
    (event) => {
      const { doc, canDrive } = readLibraryNavState();
      if (!canDrive || !doc || usesSplitPreview) return;
      event.preventDefault();
      studioNav.handleOpenStudioDoc(doc);
    },
    baseLibraryHotkeyOpts,
  );

  return {
    selectedDocId, setSelectedDocId, activeCursorDocId,
    splitDocId, setSplitDocId, itemRefs, visualOrderDocsRef,
    ...bulk, ...studioNav,
  };
}
