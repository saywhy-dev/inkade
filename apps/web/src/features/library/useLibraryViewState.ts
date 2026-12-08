import {
  isDocumentSavedView,
  type LibrarySortField,
  type LibraryViewMode,
  type SavedViewDisplayMode,
  type SavedViewId,
  type SavedViewSortRule,
  type SortDirection,
} from "@inkade/core";
import { useInkadeSavedViews } from "@inkade/sdk/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUserPreferences } from "../shell/preferences-store.ts";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import {
  extractSavedViewOverrides,
  type SavedViewOverrides,
  type ViewPrefsSlice,
} from "./hooks/saved-view-diff.ts";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";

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

function syncColumnsWithDisplayPatch(
  prevCols: readonly string[] | null,
  patch: Partial<LibraryDisplayOptions>,
): readonly string[] | null {
  if (!prevCols) return prevCols;
  let nextCols = [...prevCols];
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
  return nextCols;
}

function useSavedViewSessionState(
  activeViewId: SavedViewId | undefined,
  onResetStudioDoc: (() => void) | undefined,
) {
  const [savedViewOverrides, setSavedViewOverrides] = useState<SavedViewOverrides | null>(null);
  const [layout, setLayout] = useState<SavedViewLayoutState>(EMPTY_LAYOUT);
  const lastAppliedViewRef = useRef<SavedViewId | null>(null);
  const onResetStudioDocRef = useRef(onResetStudioDoc);

  useEffect(() => {
    onResetStudioDocRef.current = onResetStudioDoc;
  }, [onResetStudioDoc]);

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
    setSavedViewOverrides(extractSavedViewOverrides(activeSavedView, onResetStudioDocRef.current));
    setLayout({
      boardGroupByField: activeSavedView.groupByField ?? null,
      tableVisibleColumns: activeSavedView.visibleColumns ?? null,
      tableColumnWidths: activeSavedView.columnWidths ?? null,
      tableSortRules: activeSavedView.sortRules ?? null,
    });
  }, [activeSavedView, activeViewId]);

  return {
    isSavedViewSession,
    savedViewsQuery,
    activeSavedView,
    savedViewOverrides,
    setSavedViewOverrides,
    layout,
    setLayout,
  };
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
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);
  const {
    isSavedViewSession,
    savedViewsQuery,
    activeSavedView,
    savedViewOverrides,
    setSavedViewOverrides,
    layout,
    setLayout,
  } = useSavedViewSessionState(activeViewId, onResetStudioDoc);

  const resolve = <K extends keyof ViewPrefsSlice>(
    key: K,
    urlVal: ViewPrefsSlice[K] | undefined,
  ): ViewPrefsSlice[K] => {
    const activeVal = isSavedViewSession ? savedViewOverrides?.[key] : urlVal;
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
    [isSavedViewSession, onUrlStateChange, setSavedViewOverrides, updatePreferences],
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
  const updateDisplayOptions = useCallback(
    (patch: Partial<LibraryDisplayOptions>) => {
      updatePreferences({ library: { displayOptions: { ...displayOptions, ...patch } } });
      setLayout((prev) => ({
        ...prev,
        tableVisibleColumns: syncColumnsWithDisplayPatch(prev.tableVisibleColumns, patch),
      }));
    },
    [displayOptions, setLayout, updatePreferences],
  );

  const setBoardGroupByField = useCallback(
    (next: string | null) => setLayout((prev) => ({ ...prev, boardGroupByField: next })),
    [setLayout],
  );
  const setTableVisibleColumns = useCallback(
    (next: readonly string[] | null) => setLayout((prev) => ({ ...prev, tableVisibleColumns: next })),
    [setLayout],
  );
  const setTableColumnWidths = useCallback(
    (next: Readonly<Record<string, number>> | null) =>
      setLayout((prev) => ({ ...prev, tableColumnWidths: next })),
    [setLayout],
  );
  const setTableSortRules = useCallback(
    (next: readonly SavedViewSortRule[] | null) =>
      setLayout((prev) => ({ ...prev, tableSortRules: next })),
    [setLayout],
  );

  const currentDisplayMode: SavedViewDisplayMode =
    viewMode === "table" || viewMode === "board" ? viewMode : "grid";
  const persistableSortBy: LibrarySortField | undefined = sortBy === "space" ? undefined : sortBy;

  return {
    canvasWidth: globalPrefs.layout.workspaceCanvasWidth,
    updatePreferences,
    isSavedViewSession, savedViewsQuery, activeSavedView,
    viewMode, setViewMode, sortBy, setSortBy, sortDir, setSortDir, applyLibrarySort,
    displayOptions, updateDisplayOptions, displayPopoverOpen, setDisplayPopoverOpen,
    boardGroupByField: layout.boardGroupByField, setBoardGroupByField,
    tableVisibleColumns: layout.tableVisibleColumns, setTableVisibleColumns,
    tableColumnWidths: layout.tableColumnWidths, setTableColumnWidths,
    tableSortRules: layout.tableSortRules, setTableSortRules,
    currentDisplayMode, persistableSortBy,
  };
}
