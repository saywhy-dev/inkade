import type { AdeThreadBinding, DocumentId, SavedViewFilter } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeThreadBindings } from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getDocumentKindLabels } from "../shell/document-kind-ui-registry.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { computeIsSavedViewModified } from "./hooks/saved-view-diff.ts";
import type { DocumentListViewProps } from "./types.ts";
import { useLibraryFilters } from "./useLibraryFilters.ts";
import { useLibraryMutations } from "./useLibraryMutations.ts";
import { useLibrarySelection } from "./useLibrarySelection.ts";
import { useLibraryViewState } from "./useLibraryViewState.ts";

export interface UseLibraryWorkspaceOptions extends DocumentListViewProps {
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}

/** Coordinates view state, filters, selection, thread bindings, and mutations for DocumentListView. */
export function useLibraryWorkspace(options: UseLibraryWorkspaceOptions) {
  const { t } = useInkadeTranslation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(options.readonly);
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.min768);
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const is2xlUp = useMediaQuery(INKADE_MEDIA_QUERIES["2xl"]);

  const [bulkTagPopoverOpen, setBulkTagPopoverOpen] = useState(false);
  const [bulkTagDraft, setBulkTagDraft] = useState("");
  const [openPriorityEditorDocId, setOpenPriorityEditorDocId] = useState<DocumentId | null>(null);
  const [listPaneCollapsed, setListPaneCollapsed] = useState(false);
  const resetStudioRef = useRef<() => void>(() => undefined);

  const viewState = useLibraryViewState({
    activeViewId: options.activeViewId,
    urlState: options.urlState,
    onUrlStateChange: options.onUrlStateChange,
    onResetStudioDoc: () => resetStudioRef.current(),
  });
  const isUrlSearchControlled = Boolean(options.onUrlStateChange) && !viewState.isSavedViewSession;

  const filters = useLibraryFilters({
    ...options,
    activeSavedView: viewState.activeSavedView,
    isSavedViewSession: viewState.isSavedViewSession,
    isUrlSearchControlled,
    displayOptions: viewState.displayOptions,
    sortBy: viewState.sortBy,
    sortDir: viewState.sortDir,
  });

  const selection = useLibrarySelection({
    isUrlSearchControlled,
    urlState: options.urlState,
    onUrlStateChange: options.onUrlStateChange,
    onSelectDocument: options.onSelectDocument,
    viewMode: viewState.viewMode,
    setViewMode: viewState.setViewMode,
    isMdUp,
    isLgUp,
    allDocs: filters.allDocs,
    filteredDocs: filters.filteredDocs,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    displayPopoverOpen: viewState.displayPopoverOpen,
    setDisplayPopoverOpen: viewState.setDisplayPopoverOpen,
    scrollToDocIdRef: options.scrollToDocIdRef,
  });
  const { setSelectedDocIds, setSelectedDocId, setStudioDocId } = selection;

  useEffect(() => {
    resetStudioRef.current = () => setStudioDocId(null);
  }, [setStudioDocId]);

  const bindingsQuery = useInkadeThreadBindings({});
  const bindingsByDocId = useMemo(() => {
    const map = new Map<DocumentId, AdeThreadBinding[]>();
    for (const binding of bindingsQuery.data ?? []) {
      const existing = map.get(binding.documentId);
      if (existing) existing.push(binding);
      else map.set(binding.documentId, [binding]);
    }
    return map;
  }, [bindingsQuery.data]);

  const listPaneAutoCollapsed =
    isMdUp && !is2xlUp && Boolean(environment.activeRightRail) && Boolean(selection.selectedDocId);
  const listPaneHidden =
    isMdUp && Boolean(selection.selectedDocId) && (listPaneCollapsed || listPaneAutoCollapsed);
  const handleToggleListPane = useCallback(() => {
    if (listPaneAutoCollapsed) {
      useWorkspaceShellStore.getState().setActiveRightRail(null);
      setListPaneCollapsed(false);
      return;
    }
    setListPaneCollapsed((prev) => !prev);
  }, [listPaneAutoCollapsed]);

  const currentViewFilterSnapshot = useMemo<SavedViewFilter>(() => {
    const cleanQuery = filters.searchText.trim();
    return {
      ...(filters.spaceFilterId ? { spaceId: filters.spaceFilterId } : {}),
      ...(filters.kindFilter !== "all" ? { kind: filters.kindFilter } : {}),
      ...(filters.tagFilter ? { tag: filters.tagFilter } : {}),
      ...(filters.pinnedOnly ? { pinnedOnly: true } : {}),
      ...(filters.unreadOnly ? { unreadOnly: true } : {}),
      ...(cleanQuery ? { query: cleanQuery } : {}),
      viewMode: viewState.viewMode,
      ...(viewState.persistableSortBy ? { sortBy: viewState.persistableSortBy } : {}),
      sortDir: viewState.sortDir,
    };
  }, [
    filters.kindFilter,
    filters.pinnedOnly,
    filters.searchText,
    filters.spaceFilterId,
    filters.tagFilter,
    filters.unreadOnly,
    viewState.persistableSortBy,
    viewState.sortDir,
    viewState.viewMode,
  ]);

  const isSavedViewModified = useMemo(
    () =>
      computeIsSavedViewModified({
        activeSavedView: viewState.activeSavedView,
        currentViewFilterSnapshot,
        currentDisplayMode: viewState.currentDisplayMode,
        boardGroupByField: viewState.boardGroupByField,
        tableVisibleColumns: viewState.tableVisibleColumns,
        tableColumnWidths: viewState.tableColumnWidths,
        tableSortRules: viewState.tableSortRules,
      }),
    [
      currentViewFilterSnapshot,
      viewState.activeSavedView,
      viewState.boardGroupByField,
      viewState.currentDisplayMode,
      viewState.tableColumnWidths,
      viewState.tableSortRules,
      viewState.tableVisibleColumns,
    ],
  );

  const clearSelection = useCallback(() => setSelectedDocIds(new Set()), [setSelectedDocIds]);
  const clearSelectedDoc = useCallback(() => setSelectedDocId(null), [setSelectedDocId]);
  const clearStudioDoc = useCallback(() => setStudioDocId(null), [setStudioDocId]);
  const clearPriorityEditor = useCallback(() => setOpenPriorityEditorDocId(null), []);
  const handleBulkTagApplied = useCallback(() => {
    setBulkTagDraft("");
    setBulkTagPopoverOpen(false);
  }, []);

  const mutations = useLibraryMutations({
    t,
    activeSavedView: viewState.activeSavedView,
    currentViewFilterSnapshot,
    currentDisplayMode: viewState.currentDisplayMode,
    currentGroupByField: viewState.boardGroupByField,
    currentVisibleColumns: viewState.tableVisibleColumns,
    currentColumnWidths: viewState.tableColumnWidths,
    currentSortRules: viewState.tableSortRules,
    selectedDocs: selection.selectedDocs,
    selectedDocId: selection.selectedDocId,
    studioDocId: selection.studioDocId,
    onClearSelection: clearSelection,
    onClearSelectedDoc: clearSelectedDoc,
    onClearStudioDoc: clearStudioDoc,
    onClearPriorityEditor: clearPriorityEditor,
    onBulkTagApplied: handleBulkTagApplied,
  });

  const kindLabels = useMemo(() => getDocumentKindLabels(t), [t]);
  const showEmptyDailiesPill =
    filters.hiddenEmptyDailyCount > 0 ||
    (viewState.displayOptions.showEmptyDailies && filters.hasEmptyDailyDocs);

  return {
    t,
    isReadOnly,
    isMdUp,
    isLgUp,
    is2xlUp,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    bulkTagDraft,
    setBulkTagDraft,
    openPriorityEditorDocId,
    setOpenPriorityEditorDocId,
    listPaneHidden,
    handleToggleListPane,
    kindLabels,
    bindingsByDocId,
    currentViewFilterSnapshot,
    isSavedViewModified,
    showEmptyDailiesPill,
    isCompact: viewState.displayOptions.density === "compact",
    onSelectDocument: options.onSelectDocument,
    ...viewState,
    ...filters,
    ...selection,
    ...mutations,
  };
}

export type LibraryWorkspaceState = ReturnType<typeof useLibraryWorkspace>;
