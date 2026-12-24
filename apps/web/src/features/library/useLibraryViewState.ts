import {
  isDocumentSavedView,
  isOpenObjectSavedView,
  LIBRARY_PROJECTION_SORT_FIELDS,
  LIBRARY_VIEW_MODES,
  type LibrarySortField,
  type LibraryViewMode,
  type SavedViewDisplayMode,
  type SavedViewId,
  type SavedViewSortRule,
  type SortDirection,
  type SpaceId,
} from "@inkade/core";
import { useInkadeSavedViews } from "@inkade/client-runtime";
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

function useSavedViewSessionState(activeViewId: SavedViewId | undefined) {
  const [savedViewOverrides, setSavedViewOverrides] = useState<SavedViewOverrides | null>(null);
  const [layout, setLayout] = useState<SavedViewLayoutState>(EMPTY_LAYOUT);
  const [appliedSavedViewId, setAppliedSavedViewId] = useState<SavedViewId | null>(null);
  const lastAppliedViewRef = useRef<SavedViewId | null>(null);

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
  const activeOpenObjectView = useMemo(
    () =>
      activeViewId
        ? ((savedViewsQuery.data ?? []).find(
            (v) => v.id === activeViewId && isOpenObjectSavedView(v),
          ) ?? null)
        : null,
    [activeViewId, savedViewsQuery.data],
  );

  useEffect(() => {
    if (!activeViewId) {
      lastAppliedViewRef.current = null;
      setAppliedSavedViewId(null);
      setSavedViewOverrides(null);
      setLayout(EMPTY_LAYOUT);
      return;
    }
    if (!activeSavedView || lastAppliedViewRef.current === activeSavedView.id) return;
    lastAppliedViewRef.current = activeSavedView.id;
    setAppliedSavedViewId(activeSavedView.id);
    setSavedViewOverrides(extractSavedViewOverrides(activeSavedView));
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
    activeOpenObjectView,
    appliedSavedViewId,
    savedViewOverrides,
    setSavedViewOverrides,
    layout,
    setLayout,
  };
}

function resolveLibraryEffectiveViewMode({
  isSavedViewSession,
  savedViewMode,
  embeddedInSpaceHub,
  urlViewMode,
  localSpaceViewMode,
  globalViewMode,
}: {
  readonly isSavedViewSession: boolean;
  readonly savedViewMode: LibraryViewMode | undefined;
  readonly embeddedInSpaceHub: boolean;
  readonly urlViewMode: LibraryViewMode | undefined;
  readonly localSpaceViewMode: LibraryViewMode | undefined;
  readonly globalViewMode: LibraryViewMode;
}): LibraryViewMode {
  if (isSavedViewSession) {
    return savedViewMode ?? (embeddedInSpaceHub ? "list" : globalViewMode);
  }
  if (embeddedInSpaceHub) {
    return urlViewMode ?? localSpaceViewMode ?? "list";
  }
  return urlViewMode ?? globalViewMode;
}

function useSavedViewLayoutSetters(
  setLayout: React.Dispatch<React.SetStateAction<SavedViewLayoutState>>,
) {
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
  return {
    setTableVisibleColumns,
    setTableColumnWidths,
    setTableSortRules,
  };
}

function useSpaceScopedViewOverride(embeddedInSpaceHub: boolean, spaceId: SpaceId | undefined) {
  const spaceScopeKey = spaceId ?? "";
  const [spaceViewModeOverride, setSpaceViewModeOverride] = useState<{
    readonly key: string;
    readonly mode: LibraryViewMode;
  } | null>(null);
  const localSpaceViewMode =
    embeddedInSpaceHub && spaceViewModeOverride?.key === spaceScopeKey
      ? spaceViewModeOverride.mode
      : undefined;
  const setLocalSpaceViewMode = useCallback(
    (mode: LibraryViewMode) => setSpaceViewModeOverride({ key: spaceScopeKey, mode }),
    [spaceScopeKey],
  );
  return { localSpaceViewMode, setLocalSpaceViewMode };
}

/** Manages library view mode, sorting, display options, and saved-view layout overrides via unified resolve/commit. */
export function useLibraryViewState({
  activeViewId,
  embeddedInSpaceHub = false,
  spaceId,
  urlState,
  onUrlStateChange,
}: {
  readonly activeViewId?: SavedViewId | undefined;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
}) {
  const { preferences: globalPrefs, updatePreferences } = useUserPreferences();
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);
  const { localSpaceViewMode, setLocalSpaceViewMode } = useSpaceScopedViewOverride(
    embeddedInSpaceHub,
    spaceId,
  );
  const {
    isSavedViewSession, savedViewsQuery, activeSavedView, activeOpenObjectView, appliedSavedViewId, savedViewOverrides,
    setSavedViewOverrides, layout, setLayout,
  } = useSavedViewSessionState(activeViewId);
  const [uncontrolledBoardGroup, setUncontrolledBoardGroup] = useState<{
    readonly seed: string | undefined;
    readonly value: string | null;
  } | null>(null);

  const viewMode = resolveLibraryEffectiveViewMode({
    isSavedViewSession,
    savedViewMode: savedViewOverrides?.viewMode,
    embeddedInSpaceHub,
    urlViewMode: urlState?.view,
    localSpaceViewMode,
    globalViewMode: globalPrefs.library.viewMode,
  });

  const commit = useCallback(
    (patch: Partial<ViewPrefsSlice>, urlPatch: Partial<LibraryViewUrlState>) => {
      if (isSavedViewSession) {
        setSavedViewOverrides((prev) => ({ ...prev, ...patch }));
        return;
      }
      if (embeddedInSpaceHub) {
        if (patch.viewMode !== undefined) setLocalSpaceViewMode(patch.viewMode);
        const { viewMode: _ignoredViewMode, ...prefRest } = patch;
        if (Object.keys(prefRest).length > 0) updatePreferences({ library: prefRest });
        onUrlStateChange?.(urlPatch);
        return;
      }
      updatePreferences({ library: patch });
      onUrlStateChange?.(urlPatch);
    },
    [embeddedInSpaceHub, isSavedViewSession, onUrlStateChange, setLocalSpaceViewMode, setSavedViewOverrides, updatePreferences],
  );

  const sortBy = (isSavedViewSession ? savedViewOverrides?.sortBy : urlState?.sort) ?? globalPrefs.library.sortBy;
  const sortDir = (isSavedViewSession ? savedViewOverrides?.sortDir : urlState?.dir) ?? globalPrefs.library.sortDir;
  const displayOptions = globalPrefs.library.displayOptions;

  const setViewMode = useCallback((next: LibraryViewMode) => commit({ viewMode: next }, { view: next }), [commit]);
  const setSortBy = useCallback(
    (next: DocumentSortField) => {
      commit({ sortBy: next }, { sort: next });
      setLayout((prev) =>
        prev.tableSortRules ? { ...prev, tableSortRules: [{ field: next, dir: sortDir }] } : prev,
      );
    },
    [commit, setLayout, sortDir],
  );
  const setSortDir = useCallback(
    (updater: SortDirection | ((prev: SortDirection) => SortDirection)) => {
      const nextDir = typeof updater === "function" ? updater(sortDir) : updater;
      commit({ sortDir: nextDir }, { dir: nextDir });
      setLayout((prev) =>
        prev.tableSortRules
          ? {
              ...prev,
              tableSortRules: [
                { field: prev.tableSortRules[0]?.field ?? sortBy, dir: nextDir },
                ...prev.tableSortRules.slice(1),
              ],
            }
          : prev,
      );
    },
    [commit, setLayout, sortBy, sortDir],
  );
  const applyLibrarySort = useCallback(
    (field: DocumentSortField, dir: SortDirection) => commit({ sortBy: field, sortDir: dir }, { sort: field, dir }),
    [commit],
  );
  const updateDisplayOptions = useCallback(
    (patch: Partial<LibraryDisplayOptions>) => {
      updatePreferences({ library: { displayOptions: { ...displayOptions, ...patch } } });
      setLayout((prev) => ({ ...prev, tableVisibleColumns: syncColumnsWithDisplayPatch(prev.tableVisibleColumns, patch) }));
    },
    [displayOptions, setLayout, updatePreferences],
  );
  const layoutSetters = useSavedViewLayoutSetters(setLayout);
  const urlBoardGroup = urlState?.boardGroup?.trim() || undefined;
  const hasAppliedSavedView = Boolean(activeViewId && appliedSavedViewId === activeViewId);
  const effectiveUncontrolledBoardGroup =
    uncontrolledBoardGroup && uncontrolledBoardGroup.seed === urlBoardGroup
      ? uncontrolledBoardGroup.value
      : (urlBoardGroup ?? null);
  const boardGroupByField = hasAppliedSavedView
    ? layout.boardGroupByField
    : isSavedViewSession
      ? (urlBoardGroup ?? layout.boardGroupByField)
      : onUrlStateChange
        ? (urlBoardGroup ?? null)
        : effectiveUncontrolledBoardGroup;

  const setBoardGroupByField = useCallback(
    (next: string | null) => {
      const normalized = next?.trim() || null;
      if (isSavedViewSession) {
        setLayout((prev) => ({ ...prev, boardGroupByField: normalized }));
        return;
      }
      if (onUrlStateChange) {
        onUrlStateChange({ boardGroup: normalized ?? undefined });
        return;
      }
      setUncontrolledBoardGroup({ seed: urlBoardGroup, value: normalized });
    },
    [isSavedViewSession, onUrlStateChange, setLayout, urlBoardGroup],
  );

  const currentDisplayMode: SavedViewDisplayMode =
    viewMode === LIBRARY_VIEW_MODES.byKey.Table || viewMode === LIBRARY_VIEW_MODES.byKey.Board ? viewMode : "grid";
  const persistableSortBy: LibrarySortField | undefined =
    sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.Space ? undefined : sortBy;

  return {
    canvasWidth: globalPrefs.layout.workspaceCanvasWidth,
    updatePreferences,
    isSavedViewSession, savedViewsQuery, activeSavedView, activeOpenObjectView,
    viewMode, setViewMode, sortBy, setSortBy, sortDir, setSortDir, applyLibrarySort,
    displayOptions, updateDisplayOptions, displayPopoverOpen, setDisplayPopoverOpen,
    boardGroupByField,
    setBoardGroupByField,
    tableVisibleColumns: layout.tableVisibleColumns,
    tableColumnWidths: layout.tableColumnWidths,
    tableSortRules: layout.tableSortRules,
    ...layoutSetters,
    currentDisplayMode, persistableSortBy,
  };
}
