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
import { processLibraryKeyDown } from "./library-keyboard.ts";
import type { LibraryViewUrlState } from "./types.ts";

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
    if (viewMode === "list" && showSplitPreview) {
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

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent) =>
      processLibraryKeyDown({
        event, bulkTagPopoverOpen, displayPopoverOpen,
        selectedDocIds: bulk.selectedDocIds, filteredDocs,
        orderedDocs: visualOrderDocsRef.current ?? undefined,
        viewMode, showSplitPreview, selectedDocId,
        activeCursorDocId, scrollToDocIdRef, itemRefs, setBulkTagPopoverOpen,
        setDisplayPopoverOpen, setSelectedDocIds: bulk.setSelectedDocIds, setSelectedDocId,
        setActiveCursorDocId, toggleDocSelection: bulk.toggleDocSelection,
        handleOpenStudioDoc: studioNav.handleOpenStudioDoc,
      }),
    [
      activeCursorDocId, bulk.selectedDocIds, bulk.setSelectedDocIds, bulk.toggleDocSelection,
      bulkTagPopoverOpen, displayPopoverOpen, filteredDocs, scrollToDocIdRef, selectedDocId,
      setBulkTagPopoverOpen, setDisplayPopoverOpen, setSelectedDocId, showSplitPreview,
      studioNav.handleOpenStudioDoc, viewMode,
    ],
  );
  const appHotkeys = useAppHotkeys();
  const baseLibraryHotkeyOpts = { guardMode: "editable" as const, ignoreWhenOverlayOpen: true };
  useInkadeHotkey(appHotkeys["library-clear-selection"], handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey(appHotkeys["library-display-options"], handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey(appHotkeys["library-next"], handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey("ArrowDown", handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey(appHotkeys["library-prev"], handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey("ArrowUp", handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey(appHotkeys["library-select-toggle"], handleListKeyDown, baseLibraryHotkeyOpts);
  useInkadeHotkey(appHotkeys["library-open"], handleListKeyDown, baseLibraryHotkeyOpts);

  return {
    selectedDocId, setSelectedDocId, activeCursorDocId,
    splitDocId, setSplitDocId, itemRefs, visualOrderDocsRef,
    ...bulk, ...studioNav,
  };
}
