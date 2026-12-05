import {
  isDocumentSavedView,
  type LibrarySortField,
  type LibraryViewMode,
  type SavedView,
  type SavedViewDisplayMode,
  type SavedViewFilter,
  type SavedViewId,
  type SavedViewSortRule,
  type SortDirection,
} from "@inkade/core";
import { useInkadeSavedViews } from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUserPreferences } from "../shell/preferences-store.ts";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";

type ViewPrefsSlice = {
  readonly viewMode: LibraryViewMode;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
};

type SavedViewOverrides = {
  readonly [K in keyof ViewPrefsSlice]?: ViewPrefsSlice[K] | undefined;
};

interface SavedViewLayoutState {
  readonly boardGroupByField: string | null;
  readonly tableVisibleColumns: readonly string[] | null;
  readonly tableColumnWidths: Readonly<Record<string, number>> | null;
  readonly tableSortRules: readonly SavedViewSortRule[] | null;
}

const EMPTY_LAYOUT: SavedViewLayoutState = {
  boardGroupByField: null,
  tableVisibleColumns: null,
  tableColumnWidths: null,
  tableSortRules: null,
};

/** Checks whether the live filter/layout differs from the saved view snapshot. */
export function computeIsSavedViewModified({
  activeSavedView,
  currentViewFilterSnapshot,
  currentDisplayMode,
  boardGroupByField,
  tableVisibleColumns,
  tableColumnWidths,
  tableSortRules,
}: {
  readonly activeSavedView: SavedView | null;
  readonly currentViewFilterSnapshot: SavedViewFilter;
  readonly currentDisplayMode: SavedViewDisplayMode;
  readonly boardGroupByField: string | null;
  readonly tableVisibleColumns: readonly string[] | null;
  readonly tableColumnWidths: Readonly<Record<string, number>> | null;
  readonly tableSortRules: readonly SavedViewSortRule[] | null;
}): boolean {
  if (!activeSavedView) return false;
  const saved = activeSavedView.filter;
  return (
    (saved.spaceId ?? undefined) !== currentViewFilterSnapshot.spaceId ||
    (saved.kind ?? undefined) !== currentViewFilterSnapshot.kind ||
    (saved.tag ?? undefined) !== currentViewFilterSnapshot.tag ||
    Boolean(saved.pinnedOnly) !== Boolean(currentViewFilterSnapshot.pinnedOnly) ||
    Boolean(saved.unreadOnly) !== Boolean(currentViewFilterSnapshot.unreadOnly) ||
    (saved.query ?? undefined) !== currentViewFilterSnapshot.query ||
    saved.viewMode !== currentViewFilterSnapshot.viewMode ||
    saved.sortBy !== currentViewFilterSnapshot.sortBy ||
    saved.sortDir !== currentViewFilterSnapshot.sortDir ||
    activeSavedView.displayMode !== currentDisplayMode ||
    (activeSavedView.groupByField ?? null) !== boardGroupByField ||
    JSON.stringify(activeSavedView.visibleColumns ?? null) !==
      JSON.stringify(tableVisibleColumns) ||
    JSON.stringify(activeSavedView.columnWidths ?? null) !== JSON.stringify(tableColumnWidths) ||
    JSON.stringify(activeSavedView.sortRules ?? null) !== JSON.stringify(tableSortRules)
  );
}

function extractSavedViewOverrides(
  activeSavedView: SavedView,
  onResetStudioDoc?: () => void,
): SavedViewOverrides {
  const filter = activeSavedView.filter;
  const resolvedViewMode = filter.viewMode ?? activeSavedView.displayMode;
  const next: {
    viewMode?: LibraryViewMode | undefined;
    sortBy?: DocumentSortField | undefined;
    sortDir?: SortDirection | undefined;
  } = {};
  if (
    resolvedViewMode === "list" ||
    resolvedViewMode === "grid" ||
    resolvedViewMode === "table" ||
    resolvedViewMode === "board"
  ) {
    next.viewMode = resolvedViewMode;
    onResetStudioDoc?.();
  }
  if (
    filter.sortBy === "updatedAt" ||
    filter.sortBy === "createdAt" ||
    filter.sortBy === "title" ||
    filter.sortBy === "kind"
  ) {
    next.sortBy = filter.sortBy;
  }
  if (filter.sortDir === "asc" || filter.sortDir === "desc") {
    next.sortDir = filter.sortDir;
  }
  return next;
}

/** Manages library view mode, sorting, display options, and saved-view layout overrides via unified resolve/commit. */
export function useLibraryViewState({
  activeViewId,
  urlState,
  onUrlStateChange,
  onResetStudioDoc,
}: {
  readonly activeViewId?: SavedViewId | undefined;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onResetStudioDoc?: (() => void) | undefined;
}) {
  const { preferences: globalPrefs, updatePreferences } = useUserPreferences();
  const [savedViewOverrides, setSavedViewOverrides] = useState<SavedViewOverrides | null>(null);
  const [layout, setLayout] = useState<SavedViewLayoutState>(EMPTY_LAYOUT);
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);
  const lastAppliedViewRef = useRef<SavedViewId | null>(null);
  const onResetStudioDocRef = useRef(onResetStudioDoc);
  onResetStudioDocRef.current = onResetStudioDoc;

  const isSavedViewSession = Boolean(activeViewId);
  const savedViewsQuery = useInkadeSavedViews({ enabled: isSavedViewSession });
  const activeSavedView = useMemo(
    () =>
      activeViewId
        ? ((savedViewsQuery.data ?? []).find(
            (v) => v.id === activeViewId && isDocumentSavedView(v),
          ) ?? null)
        : null,
    [activeViewId, savedViewsQuery.data],
  );

  useEffect(() => {
    if (!activeViewId) {
      lastAppliedViewRef.current = null;
      setSavedViewOverrides(null);
      setLayout(EMPTY_LAYOUT);
      return;
    }
    if (!activeSavedView || lastAppliedViewRef.current === activeSavedView.id) return;
    lastAppliedViewRef.current = activeSavedView.id;
    setSavedViewOverrides(
      extractSavedViewOverrides(activeSavedView, onResetStudioDocRef.current),
    );
    setLayout({
      boardGroupByField: activeSavedView.groupByField ?? null,
      tableVisibleColumns: activeSavedView.visibleColumns ?? null,
      tableColumnWidths: activeSavedView.columnWidths ?? null,
      tableSortRules: activeSavedView.sortRules ?? null,
    });
  }, [activeSavedView, activeViewId]);

  const resolve = <K extends keyof ViewPrefsSlice>(
    key: K,
    urlVal: ViewPrefsSlice[K] | undefined,
  ): ViewPrefsSlice[K] => {
    const activeVal: ViewPrefsSlice[K] | undefined = isSavedViewSession
      ? savedViewOverrides?.[key]
      : urlVal;
    return activeVal ?? globalPrefs.library[key];
  };

  const commit = useCallback(
    (patch: Partial<ViewPrefsSlice>, urlPatch: Partial<LibraryViewUrlState>) => {
      if (isSavedViewSession) {
        setSavedViewOverrides((prev) => ({ ...prev, ...patch }));
        return;
      }
      updatePreferences({ library: patch });
      onUrlStateChange?.(urlPatch);
    },
    [isSavedViewSession, onUrlStateChange, updatePreferences],
  );

  const viewMode = resolve("viewMode", urlState?.view);
  const sortBy = resolve("sortBy", urlState?.sort);
  const sortDir = resolve("sortDir", urlState?.dir);
  const displayOptions = globalPrefs.library.displayOptions;

  const setViewMode = useCallback(
    (next: LibraryViewMode) => commit({ viewMode: next }, { view: next }),
    [commit],
  );
  const setSortBy = useCallback(
    (next: DocumentSortField) => commit({ sortBy: next }, { sort: next }),
    [commit],
  );
  const setSortDir = useCallback(
    (updater: SortDirection | ((prev: SortDirection) => SortDirection)) => {
      const next = typeof updater === "function" ? updater(sortDir) : updater;
      commit({ sortDir: next }, { dir: next });
    },
    [commit, sortDir],
  );
  const applyLibrarySort = useCallback(
    (field: DocumentSortField, dir: SortDirection) =>
      commit({ sortBy: field, sortDir: dir }, { sort: field, dir }),
    [commit],
  );
  const handleToggleColumnSort = (field: DocumentSortField): void => {
    if (sortBy === field) {
      applyLibrarySort(field, sortDir === "asc" ? "desc" : "asc");
      return;
    }
    const defaultDir: SortDirection =
      field === "title" || field === "kind" || field === "space" ? "asc" : "desc";
    applyLibrarySort(field, defaultDir);
  };

  const updateDisplayOptions = useCallback(
    (patch: Partial<LibraryDisplayOptions>) => {
      updatePreferences({ library: { displayOptions: { ...displayOptions, ...patch } } });
      setLayout((prev) => {
        if (!prev.tableVisibleColumns) return prev;
        let nextCols = [...prev.tableVisibleColumns];
        const syncColumn = (colId: string, enabled: boolean | undefined): void => {
          if (enabled === undefined) return;
          if (enabled) {
            if (!nextCols.includes(colId)) nextCols.push(colId);
          } else {
            nextCols = nextCols.filter((id) => id !== colId);
          }
        };
        syncColumn("properties", patch.showProperties);
        syncColumn("tags", patch.showTags);
        syncColumn("ade", patch.showAdeBadge);
        return { ...prev, tableVisibleColumns: nextCols };
      });
    },
    [displayOptions, updatePreferences],
  );

  const setBoardGroupByField = useCallback(
    (next: string | null) => setLayout((prev) => ({ ...prev, boardGroupByField: next })),
    [],
  );
  const setTableVisibleColumns = useCallback(
    (next: readonly string[] | null) =>
      setLayout((prev) => ({ ...prev, tableVisibleColumns: next })),
    [],
  );
  const setTableColumnWidths = useCallback(
    (next: Readonly<Record<string, number>> | null) =>
      setLayout((prev) => ({ ...prev, tableColumnWidths: next })),
    [],
  );
  const setTableSortRules = useCallback(
    (next: readonly SavedViewSortRule[] | null) =>
      setLayout((prev) => ({ ...prev, tableSortRules: next })),
    [],
  );

  const currentDisplayMode: SavedViewDisplayMode =
    viewMode === "table" || viewMode === "board" ? viewMode : "grid";
  const persistableSortBy: LibrarySortField | undefined =
    sortBy === "space" ? undefined : sortBy;

  return {
    canvasWidth: globalPrefs.layout.workspaceCanvasWidth,
    updatePreferences,
    isSavedViewSession,
    savedViewsQuery,
    activeSavedView,
    viewMode,
    setViewMode,
    sortBy,
    setSortBy,
    sortDir,
    setSortDir,
    applyLibrarySort,
    handleToggleColumnSort,
    displayOptions,
    updateDisplayOptions,
    displayPopoverOpen,
    setDisplayPopoverOpen,
    boardGroupByField: layout.boardGroupByField,
    setBoardGroupByField,
    tableVisibleColumns: layout.tableVisibleColumns,
    setTableVisibleColumns,
    tableColumnWidths: layout.tableColumnWidths,
    setTableColumnWidths,
    tableSortRules: layout.tableSortRules,
    setTableSortRules,
    currentDisplayMode,
    persistableSortBy,
  };
}
