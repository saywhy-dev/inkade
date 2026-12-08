import type { DocumentId, DocumentSummary, LibraryViewMode } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import {
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import { useLibraryStudioNavigation } from "./hooks/useLibraryStudioNavigation.ts";
import { processLibraryKeyDown } from "./library-keyboard.ts";
import type { LibraryViewUrlState } from "./types.ts";

function useLibrarySelectionSync({
  isUrlSearchControlled,
  urlDocId,
  viewMode,
  isMdUp,
  filteredDocs,
  selectedDocId,
  activeCursorDocId,
  studioDocId,
  setLocalSelectedDocId,
  setStudioDocId,
  setActiveCursorDocId,
}: {
  readonly isUrlSearchControlled: boolean;
  readonly urlDocId: DocumentId | undefined;
  readonly viewMode: LibraryViewMode;
  readonly isMdUp: boolean;
  readonly filteredDocs: readonly DocumentSummary[];
  readonly selectedDocId: DocumentId | null;
  readonly activeCursorDocId: DocumentId | null;
  readonly studioDocId: DocumentId | null;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setStudioDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setActiveCursorDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
}): void {
  const prevUrlDocRef = useRef<DocumentId | undefined>(urlDocId);

  useEffect(() => {
    const prevUrlDoc = prevUrlDocRef.current;
    prevUrlDocRef.current = urlDocId;
    if (!isUrlSearchControlled || prevUrlDoc === urlDocId) return;
    setLocalSelectedDocId(urlDocId ?? null);
    if (viewMode !== "list") setStudioDocId(urlDocId ?? null);
  }, [isUrlSearchControlled, setLocalSelectedDocId, setStudioDocId, urlDocId, viewMode]);

  useEffect(() => {
    if (filteredDocs.length === 0) {
      setLocalSelectedDocId(null);
      setStudioDocId(null);
      setActiveCursorDocId(null);
      return;
    }
    if (viewMode === "list") {
      if (!selectedDocId || !filteredDocs.some((d) => d.id === selectedDocId)) {
        setLocalSelectedDocId(isMdUp ? (filteredDocs[0]?.id ?? null) : null);
      }
      return;
    }
    if (!activeCursorDocId || !filteredDocs.some((d) => d.id === activeCursorDocId)) {
      setActiveCursorDocId(filteredDocs[0]?.id ?? null);
    }
    if (
      studioDocId &&
      !filteredDocs.some((d) => d.id === studioDocId) &&
      !getUnsavedNavigationBlocker().shouldBlock
    ) {
      setStudioDocId(null);
    }
  }, [
    activeCursorDocId,
    filteredDocs,
    isMdUp,
    selectedDocId,
    setActiveCursorDocId,
    setLocalSelectedDocId,
    setStudioDocId,
    studioDocId,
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
  const toggleDocSelection = useCallback((docId: DocumentId) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }, []);
  const toggleSelectAllVisible = useCallback(() => {
    setSelectedDocIds((prev) => {
      const visibleIds = filteredDocs.map((d) => d.id);
      if (visibleIds.length === 0) return prev;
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

/** Manages library document selection, bulk selection, Studio doc-switch interception, and keyboard navigation. */
export function useLibrarySelection({
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  onSelectDocument,
  viewMode,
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
}: {
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSelectDocument?: ((doc: DocumentSummary) => void) | undefined;
  readonly viewMode: LibraryViewMode;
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
}) {
  const [localSelectedDocId, setLocalSelectedDocId] = useState<DocumentId | null>(
    () => urlState?.doc ?? null,
  );
  const [activeCursorDocId, setActiveCursorDocId] = useState<DocumentId | null>(null);
  const [studioDocId, setStudioDocId] = useState<DocumentId | null>(() =>
    viewMode !== "list" ? (urlState?.doc ?? null) : null,
  );
  const { splitDocId, setSplitDocId } = useLibrarySplitControl();
  const itemRefs = useRef<Map<DocumentId, HTMLElement>>(new Map());
  const selectedDocId = isUrlSearchControlled ? (urlState?.doc ?? localSelectedDocId) : localSelectedDocId;

  const setSelectedDocId = useCallback(
    (next: DocumentId | null) => {
      const blocker = getUnsavedNavigationBlocker();
      if (blocker.shouldBlock && isUrlSearchControlled && urlState?.doc !== (next ?? undefined)) {
        onUrlStateChange?.({ doc: next ?? undefined });
        return;
      }
      setLocalSelectedDocId(next);
      if (isUrlSearchControlled) onUrlStateChange?.({ doc: next ?? undefined });
    },
    [isUrlSearchControlled, onUrlStateChange, urlState?.doc],
  );

  useLibrarySelectionSync({
    isUrlSearchControlled, urlDocId: urlState?.doc, viewMode, isMdUp, filteredDocs,
    selectedDocId, activeCursorDocId, studioDocId, setLocalSelectedDocId, setStudioDocId, setActiveCursorDocId,
  });

  const bulk = useLibraryBulkSelection(allDocs, filteredDocs);
  const studioNav = useLibraryStudioNavigation({
    isUrlSearchControlled, urlState, onUrlStateChange, onSelectDocument, setViewMode, isLgUp,
    selectedDocId, setSelectedDocId, setLocalSelectedDocId, setActiveCursorDocId,
    studioDocId, setStudioDocId, setSplitDocId,
  });

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent) =>
      processLibraryKeyDown({
        event, studioDocId, bulkTagPopoverOpen, displayPopoverOpen,
        selectedDocIds: bulk.selectedDocIds, filteredDocs, viewMode, selectedDocId,
        activeCursorDocId, scrollToDocIdRef, itemRefs, setBulkTagPopoverOpen,
        setDisplayPopoverOpen, setSelectedDocIds: bulk.setSelectedDocIds, setSelectedDocId,
        setActiveCursorDocId, toggleDocSelection: bulk.toggleDocSelection,
        handleOpenStudioDoc: studioNav.handleOpenStudioDoc,
      }),
    [
      activeCursorDocId, bulk.selectedDocIds, bulk.setSelectedDocIds, bulk.toggleDocSelection,
      bulkTagPopoverOpen, displayPopoverOpen, filteredDocs, scrollToDocIdRef, selectedDocId,
      setBulkTagPopoverOpen, setDisplayPopoverOpen, setSelectedDocId, studioDocId,
      studioNav.handleOpenStudioDoc, viewMode,
    ],
  );
  useEventListener("keydown", handleListKeyDown);

  return {
    selectedDocId, setSelectedDocId, activeCursorDocId,
    studioDocId, setStudioDocId, splitDocId, setSplitDocId, itemRefs,
    ...bulk, ...studioNav,
  };
}
