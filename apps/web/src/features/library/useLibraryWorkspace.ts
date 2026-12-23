import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  UI_DENSITIES,
  type AdeThreadBinding,
  type DocumentId,
  type SavedViewFilter,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { getDocumentKindLabels } from "../shell/document-kind-ui-registry.ts";
import { useReadOnlyMode, useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { computeIsSavedViewModified } from "./hooks/saved-view-diff.ts";
import { stripSavedViewScalarRules } from "./hooks/saved-view-filter-reconcile.ts";
import type { DocumentListViewProps } from "./types.ts";
import { useLibraryFilters } from "./useLibraryFilters.ts";
import { useLibraryMutations } from "./useLibraryMutations.ts";
import { useLibrarySelection } from "./useLibrarySelection.ts";
import { useLibraryViewState } from "./useLibraryViewState.ts";
import { toCanonicalFilterRules } from "../shell/use-view-filter-controller.ts";

export interface UseLibraryWorkspaceOptions extends DocumentListViewProps {
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly getScrollTop?: (() => number) | undefined;
}

function groupBindingsByDocumentId(
  bindings: readonly AdeThreadBinding[] | undefined,
): Map<DocumentId, AdeThreadBinding[]> {
  const map = new Map<DocumentId, AdeThreadBinding[]>();
  for (const binding of bindings ?? []) {
    if (binding.target.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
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
    | "searchText"
    | "spaceFilterId"
    | "kindFilter"
    | "tagFilter"
    | "pinnedOnly"
    | "unreadOnly"
    | "filterRules"
  >,
  viewState: Pick<
    ReturnType<typeof useLibraryViewState>,
    "viewMode" | "persistableSortBy" | "sortDir"
  >,
): SavedViewFilter {
  const cleanQuery = filters.searchText.trim();
  const nonScalarRules = stripSavedViewScalarRules(
    toCanonicalFilterRules(filters.filterRules),
    {
      spaceId: filters.spaceFilterId,
      kind: filters.kindFilter === "all" ? null : filters.kindFilter,
      tag: filters.tagFilter,
      pinnedOnly: filters.pinnedOnly,
      unreadOnly: filters.unreadOnly,
    },
  );
  return {
    ...(filters.spaceFilterId ? { spaceId: filters.spaceFilterId } : {}),
    ...(filters.kindFilter !== "all" ? { kind: filters.kindFilter } : {}),
    ...(filters.tagFilter ? { tag: filters.tagFilter } : {}),
    ...(filters.pinnedOnly ? { pinnedOnly: true } : {}),
    ...(filters.unreadOnly ? { unreadOnly: true } : {}),
    ...(cleanQuery ? { query: cleanQuery } : {}),
    ...(nonScalarRules.length > 0 ? { rules: nonScalarRules } : {}),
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
  const [bulkTagDraft, setBulkTagDraft] = useState<readonly string[]>([]);
  const [openPriorityEditorDocId, setOpenPriorityEditorDocId] = useState<DocumentId | null>(null);

  const viewState = useLibraryViewState({
    activeViewId: options.activeViewId,
    embeddedInSpaceHub: options.embeddedInSpaceHub,
    spaceId: options.spaceId,
    urlState: options.urlState,
    onUrlStateChange: options.onUrlStateChange,
  });
  const isUrlSearchControlled = Boolean(options.onUrlStateChange) && !viewState.isSavedViewSession;

  const bindingsQuery = useWorkspaceThreadBindings({});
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
    navigation: filters.navigation,
    isUrlSearchControlled, urlState: options.urlState, onUrlStateChange: options.onUrlStateChange,
    onSelectDocument: options.onSelectDocument, viewMode: viewState.viewMode,
    showSplitPreview: Boolean(viewState.displayOptions.showSplitPreview),
    setViewMode: viewState.setViewMode, isMdUp, isLgUp, allDocs: filters.allDocs,
    filteredDocs: filters.filteredDocs, bulkTagPopoverOpen, setBulkTagPopoverOpen,
    displayPopoverOpen: viewState.displayPopoverOpen, setDisplayPopoverOpen: viewState.setDisplayPopoverOpen,
    scrollToDocIdRef: options.scrollToDocIdRef,
    getScrollTop: options.getScrollTop,
  });
  const { setSelectedDocIds, setSelectedDocId } = selection;

  const { listPaneHidden, handleToggleListPane } = useListPaneVisibility(
    isMdUp, is2xlUp, Boolean(environment.activeRightRail), selection.selectedDocId,
  );
  const { currentViewFilterSnapshot, isSavedViewModified } = useSavedViewDiffSnapshot(filters, viewState);

  const clearSelection = useCallback(() => setSelectedDocIds(new Set()), [setSelectedDocIds]);
  const clearSelectedDoc = useCallback(() => setSelectedDocId(null), [setSelectedDocId]);
  const clearPriorityEditor = useCallback(() => setOpenPriorityEditorDocId(null), []);
  const handleBulkTagApplied = useCallback(() => {
    setBulkTagDraft([]);
    setBulkTagPopoverOpen(false);
  }, []);

  const mutations = useLibraryMutations({
    t, activeSavedView: viewState.activeSavedView, currentViewFilterSnapshot,
    currentDisplayMode: viewState.currentDisplayMode, currentGroupByField: viewState.boardGroupByField,
    currentVisibleColumns: viewState.tableVisibleColumns, currentColumnWidths: viewState.tableColumnWidths,
    currentSortRules: viewState.tableSortRules, allDocs: filters.allDocs,
    selectedDocs: selection.selectedDocs, selectedDocId: selection.selectedDocId,
    onClearSelection: clearSelection,
    onClearSelectedDoc: clearSelectedDoc,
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
    showEmptyDailiesPill,
    isCompact: viewState.displayOptions.density === UI_DENSITIES.byKey.Compact,
    onSelectDocument: options.onSelectDocument,
    ...viewState, ...filters, ...selection, ...mutations,
  };
}

export type LibraryWorkspaceState = ReturnType<typeof useLibraryWorkspace>;
