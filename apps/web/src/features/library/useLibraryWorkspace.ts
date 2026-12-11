import { asDocumentId, type AdeThreadBinding, type DocumentId, type SavedViewFilter } from "@inkade/core";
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

function groupBindingsByDocumentId(
  bindings: readonly AdeThreadBinding[] | undefined,
): Map<DocumentId, AdeThreadBinding[]> {
  const map = new Map<DocumentId, AdeThreadBinding[]>();
  for (const binding of bindings ?? []) {
    if (binding.target.entityType !== "document") continue;
    const docId = asDocumentId(binding.target.entityId);
    const existing = map.get(docId);
    if (existing) existing.push(binding);
    else map.set(docId, [binding]);
  }
  return map;
}

function buildViewFilterSnapshot(
  filters: Pick<
    ReturnType<typeof useLibraryFilters>,
    "searchText" | "spaceFilterId" | "kindFilter" | "tagFilter" | "pinnedOnly" | "unreadOnly"
  >,
  viewState: Pick<
    ReturnType<typeof useLibraryViewState>,
    "viewMode" | "persistableSortBy" | "sortDir"
  >,
): SavedViewFilter {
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
}

function useListPaneVisibility(
  isMdUp: boolean,
  is2xlUp: boolean,
  hasActiveRightRail: boolean,
  selectedDocId: DocumentId | null,
) {
  const [listPaneCollapsed, setListPaneCollapsed] = useState(false);
  const listPaneAutoCollapsed = isMdUp && !is2xlUp && hasActiveRightRail && Boolean(selectedDocId);
  const listPaneHidden =
    isMdUp && Boolean(selectedDocId) && (listPaneCollapsed || listPaneAutoCollapsed);
  const handleToggleListPane = useCallback(() => {
    if (listPaneAutoCollapsed) {
      useWorkspaceShellStore.getState().setActiveRightRail(null);
      setListPaneCollapsed(false);
      return;
    }
    setListPaneCollapsed((prev) => !prev);
  }, [listPaneAutoCollapsed]);
  return { listPaneHidden, handleToggleListPane };
}

function useSavedViewDiffSnapshot(
  filters: ReturnType<typeof useLibraryFilters>,
  viewState: ReturnType<typeof useLibraryViewState>,
) {
  const currentViewFilterSnapshot = useMemo(
    () => buildViewFilterSnapshot(filters, viewState),
    [filters, viewState],
  );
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
  return { currentViewFilterSnapshot, isSavedViewModified };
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
  const resetStudioRef = useRef<() => void>(() => undefined);

  const viewState = useLibraryViewState({
    activeViewId: options.activeViewId,
    embeddedInSpaceHub: options.embeddedInSpaceHub,
    spaceId: options.spaceId,
    urlState: options.urlState,
    onUrlStateChange: options.onUrlStateChange,
    onResetStudioDoc: () => resetStudioRef.current(),
  });
  const isUrlSearchControlled = Boolean(options.onUrlStateChange) && !viewState.isSavedViewSession;

  const bindingsQuery = useInkadeThreadBindings({});
  const bindingsByDocId = useMemo(
    () => groupBindingsByDocumentId(bindingsQuery.data),
    [bindingsQuery.data],
  );
  const docIdsWithBindings = useMemo(
    () => new Set<DocumentId>(bindingsByDocId.keys()),
    [bindingsByDocId],
  );

  const filters = useLibraryFilters({
    ...options,
    activeSavedView: viewState.activeSavedView,
    isSavedViewSession: viewState.isSavedViewSession,
    isUrlSearchControlled,
    displayOptions: viewState.displayOptions,
    sortBy: viewState.sortBy,
    sortDir: viewState.sortDir,
    docIdsWithBindings,
  });

  const selection = useLibrarySelection({
    isUrlSearchControlled, urlState: options.urlState, onUrlStateChange: options.onUrlStateChange,
    onSelectDocument: options.onSelectDocument, viewMode: viewState.viewMode,
    setViewMode: viewState.setViewMode, isMdUp, isLgUp, allDocs: filters.allDocs,
    filteredDocs: filters.filteredDocs, bulkTagPopoverOpen, setBulkTagPopoverOpen,
    displayPopoverOpen: viewState.displayPopoverOpen, setDisplayPopoverOpen: viewState.setDisplayPopoverOpen,
    scrollToDocIdRef: options.scrollToDocIdRef,
  });
  const { setSelectedDocIds, setSelectedDocId, setStudioDocId } = selection;

  useEffect(() => {
    resetStudioRef.current = () => setStudioDocId(null);
  }, [setStudioDocId]);

  const { listPaneHidden, handleToggleListPane } = useListPaneVisibility(
    isMdUp, is2xlUp, Boolean(environment.activeRightRail), selection.selectedDocId,
  );
  const { currentViewFilterSnapshot, isSavedViewModified } = useSavedViewDiffSnapshot(filters, viewState);

  const clearSelection = useCallback(() => setSelectedDocIds(new Set()), [setSelectedDocIds]);
  const clearSelectedDoc = useCallback(() => setSelectedDocId(null), [setSelectedDocId]);
  const clearStudioDoc = useCallback(() => setStudioDocId(null), [setStudioDocId]);
  const clearPriorityEditor = useCallback(() => setOpenPriorityEditorDocId(null), []);
  const handleBulkTagApplied = useCallback(() => {
    setBulkTagDraft("");
    setBulkTagPopoverOpen(false);
  }, []);

  const mutations = useLibraryMutations({
    t, activeSavedView: viewState.activeSavedView, currentViewFilterSnapshot,
    currentDisplayMode: viewState.currentDisplayMode, currentGroupByField: viewState.boardGroupByField,
    currentVisibleColumns: viewState.tableVisibleColumns, currentColumnWidths: viewState.tableColumnWidths,
    currentSortRules: viewState.tableSortRules, allDocs: filters.allDocs,
    selectedDocs: selection.selectedDocs, selectedDocId: selection.selectedDocId,
    studioDocId: selection.studioDocId, onClearSelection: clearSelection,
    onClearSelectedDoc: clearSelectedDoc, onClearStudioDoc: clearStudioDoc,
    onClearPriorityEditor: clearPriorityEditor, onBulkTagApplied: handleBulkTagApplied,
  });

  const kindLabels = useMemo(() => getDocumentKindLabels(t), [t]);
  const showEmptyDailiesPill =
    filters.hiddenEmptyDailyCount > 0 ||
    (viewState.displayOptions.showEmptyDailies && filters.hasEmptyDailyDocs);

  return {
    t, isReadOnly, isMdUp, isLgUp, is2xlUp,
    bulkTagPopoverOpen, setBulkTagPopoverOpen, bulkTagDraft, setBulkTagDraft,
    openPriorityEditorDocId, setOpenPriorityEditorDocId, listPaneHidden, handleToggleListPane,
    kindLabels, bindingsByDocId, currentViewFilterSnapshot, isSavedViewModified,
    showEmptyDailiesPill, isCompact: viewState.displayOptions.density === "compact",
    onSelectDocument: options.onSelectDocument,
    ...viewState, ...filters, ...selection, ...mutations,
  };
}

export type LibraryWorkspaceState = ReturnType<typeof useLibraryWorkspace>;
