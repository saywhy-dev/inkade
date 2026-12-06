import type { DocumentId, DocumentSummary, LibraryViewMode } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import {
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import { processLibraryKeyDown } from "./library-keyboard.ts";
import type { LibraryViewUrlState } from "./types.ts";

function useStudioNavigation({
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  onSelectDocument,
  setViewMode,
  isLgUp,
  selectedDocId,
  setSelectedDocId,
  setLocalSelectedDocId,
  setActiveCursorDocId,
  studioDocId,
  setStudioDocId,
  setSplitDocId,
}: {
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSelectDocument?: ((doc: DocumentSummary) => void) | undefined;
  readonly setViewMode: (next: LibraryViewMode) => void;
  readonly isLgUp: boolean;
  readonly selectedDocId: DocumentId | null;
  readonly setSelectedDocId: (next: DocumentId | null) => void;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setActiveCursorDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly studioDocId: DocumentId | null;
  readonly setStudioDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setSplitDocId: (next: DocumentId | null) => void;
}) {
  const requestStudioDocChange = useCallback(
    async (nextDocId: DocumentId | null): Promise<boolean> => {
      if (studioDocId === nextDocId) return true;
      const blocker = getUnsavedNavigationBlocker();
      if (studioDocId !== null && blocker.shouldBlock) {
        if (isUrlSearchControlled && urlState?.doc !== (nextDocId ?? undefined)) {
          onUrlStateChange?.({ doc: nextDocId ?? undefined });
          return false;
        }
        if (blocker.options?.onSaveAndLeave) {
          const saved = await blocker.options.onSaveAndLeave();
          if (!saved) return false;
        }
      }
      setStudioDocId(nextDocId);
      setLocalSelectedDocId(nextDocId);
      if (isUrlSearchControlled) onUrlStateChange?.({ doc: nextDocId ?? undefined });
      return true;
    },
    [isUrlSearchControlled, onUrlStateChange, setLocalSelectedDocId, setStudioDocId, studioDocId, urlState?.doc],
  );

  const handleCloseStudioDoc = useCallback(() => {
    void requestStudioDocChange(null);
  }, [requestStudioDocChange]);

  const handleViewModeChange = (next: LibraryViewMode): void => {
    const blocker = getUnsavedNavigationBlocker();
    if (studioDocId !== null && blocker.shouldBlock) {
      if (isUrlSearchControlled) {
        onUrlStateChange?.({ view: next, doc: undefined });
        return;
      }
      if (blocker.options?.onSaveAndLeave) {
        void Promise.resolve(blocker.options.onSaveAndLeave())
          .then((ok) => {
            if (!ok) return;
            setViewMode(next);
            setStudioDocId(null);
          })
          .catch(() => {});
        return;
      }
    }
    setViewMode(next);
    if (next !== "list") {
      setStudioDocId(null);
      if (isUrlSearchControlled && urlState?.doc) {
        onUrlStateChange?.({ view: next, doc: undefined });
      }
    }
  };

  const handleSplitFromStudio = useCallback(
    (doc: DocumentSummary): void => {
      const primaryDocId = studioDocId ?? selectedDocId;
      if (primaryDocId && primaryDocId !== doc.id) {
        if (studioDocId !== primaryDocId) {
          void requestStudioDocChange(primaryDocId)
            .then((ok) => {
              if (ok) setSplitDocId(doc.id);
            })
            .catch(() => {});
        } else {
          setSplitDocId(doc.id);
        }
        return;
      }
      useWorkspaceShellStore.getState().openSplitDocument(doc.id);
      void requestStudioDocChange(doc.id);
    },
    [requestStudioDocChange, selectedDocId, setSplitDocId, studioDocId],
  );

  const handleOpenStudioDoc = useCallback(
    (doc: DocumentSummary, event?: React.MouseEvent<HTMLElement>): void => {
      if (event && (event.metaKey || event.ctrlKey) && isLgUp) {
        const primaryDocId = studioDocId ?? selectedDocId;
        if (primaryDocId && primaryDocId !== doc.id) {
          if (studioDocId !== primaryDocId) {
            void requestStudioDocChange(primaryDocId)
              .then((ok) => {
                if (ok) setSplitDocId(doc.id);
              })
              .catch(() => {});
          } else {
            setSplitDocId(doc.id);
          }
          return;
        }
        useWorkspaceShellStore.getState().openSplitDocument(doc.id);
      }
      setActiveCursorDocId(doc.id);
      if (onSelectDocument) {
        setSelectedDocId(doc.id);
        onSelectDocument(doc);
        return;
      }
      void requestStudioDocChange(doc.id);
    },
    [
      isLgUp,
      onSelectDocument,
      requestStudioDocChange,
      selectedDocId,
      setActiveCursorDocId,
      setSelectedDocId,
      setSplitDocId,
      studioDocId,
    ],
  );

  return {
    requestStudioDocChange,
    handleCloseStudioDoc,
    handleViewModeChange,
    handleSplitFromStudio,
    handleOpenStudioDoc,
  };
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
  const [selectedDocIds, setSelectedDocIds] = useState<ReadonlySet<DocumentId>>(() => new Set());
  const [studioDocId, setStudioDocId] = useState<DocumentId | null>(() =>
    viewMode !== "list" ? (urlState?.doc ?? null) : null,
  );
  const splitOpen = useWorkspaceTabsStore((s) => s.splitOpen);
  const globalSplitDocId = useWorkspaceTabsStore((s) => s.splitDocId);
  const splitDocId = splitOpen ? globalSplitDocId : null;
  const setSplitDocId = useCallback((nextId: DocumentId | null): void => {
    if (nextId) {
      useWorkspaceShellStore.getState().openSplitDocument(nextId);
    } else {
      useWorkspaceTabsStore.getState().closeSplit();
    }
  }, []);
  const prevUrlDocRef = useRef<DocumentId | undefined>(urlState?.doc);
  const itemRefs = useRef<Map<DocumentId, HTMLElement>>(new Map());

  const selectedDocId = isUrlSearchControlled
    ? (urlState?.doc ?? localSelectedDocId)
    : localSelectedDocId;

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

  useEffect(() => {
    const prevUrlDoc = prevUrlDocRef.current;
    prevUrlDocRef.current = urlState?.doc;
    if (!isUrlSearchControlled || prevUrlDoc === urlState?.doc) return;
    setLocalSelectedDocId(urlState?.doc ?? null);
    if (viewMode !== "list") setStudioDocId(urlState?.doc ?? null);
  }, [isUrlSearchControlled, urlState?.doc, viewMode]);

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
    } else {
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
    }
  }, [activeCursorDocId, filteredDocs, isMdUp, selectedDocId, studioDocId, viewMode]);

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

  const studioNav = useStudioNavigation({
    isUrlSearchControlled,
    urlState,
    onUrlStateChange,
    onSelectDocument,
    setViewMode,
    isLgUp,
    selectedDocId,
    setSelectedDocId,
    setLocalSelectedDocId,
    setActiveCursorDocId,
    studioDocId,
    setStudioDocId,
    setSplitDocId,
  });

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent) =>
      processLibraryKeyDown({
        event,
        studioDocId,
        bulkTagPopoverOpen,
        displayPopoverOpen,
        selectedDocIds,
        filteredDocs,
        viewMode,
        selectedDocId,
        activeCursorDocId,
        scrollToDocIdRef,
        itemRefs,
        setBulkTagPopoverOpen,
        setDisplayPopoverOpen,
        setSelectedDocIds,
        setSelectedDocId,
        setActiveCursorDocId,
        toggleDocSelection,
        handleOpenStudioDoc: studioNav.handleOpenStudioDoc,
      }),
    [
      activeCursorDocId,
      bulkTagPopoverOpen,
      displayPopoverOpen,
      filteredDocs,
      scrollToDocIdRef,
      selectedDocId,
      selectedDocIds,
      setBulkTagPopoverOpen,
      setDisplayPopoverOpen,
      setSelectedDocId,
      studioDocId,
      studioNav.handleOpenStudioDoc,
      toggleDocSelection,
      viewMode,
    ],
  );
  useEventListener("keydown", handleListKeyDown);

  return {
    selectedDocId,
    setSelectedDocId,
    activeCursorDocId,
    selectedDocIds,
    setSelectedDocIds,
    selectedDocs,
    studioDocId,
    setStudioDocId,
    splitDocId,
    setSplitDocId,
    itemRefs,
    toggleDocSelection,
    toggleSelectAllVisible,
    ...studioNav,
  };
}
