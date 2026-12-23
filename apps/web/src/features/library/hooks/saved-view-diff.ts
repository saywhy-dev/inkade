import type {
  CanonicalFilterRule,
  LibraryViewMode,
  SavedView,
  SavedViewDisplayMode,
  SavedViewFilter,
  SavedViewSortRule,
  SortDirection,
} from "@inkade/core";
import type { DocumentSortField } from "../../shell/typed-properties.ts";
import { stripSavedViewScalarRules } from "./saved-view-filter-reconcile.ts";
import { LIBRARY_SORT_FIELDS, LIBRARY_VIEW_MODES, SORT_DIRECTIONS } from "@inkade/core";

export type ViewPrefsSlice = {
  readonly viewMode: LibraryViewMode;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
};

export type SavedViewOverrides = {
  readonly [K in keyof ViewPrefsSlice]?: ViewPrefsSlice[K] | undefined;
};

function areStringArraysEqual(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((val, idx) => val === right[idx]);
}

function areNumberRecordsEqual(
  a: Readonly<Record<string, number>> | null | undefined,
  b: Readonly<Record<string, number>> | null | undefined,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function areFilterRulesEqual(
  a: readonly CanonicalFilterRule[] | null | undefined,
  b: readonly CanonicalFilterRule[] | null | undefined,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((rule, idx) => {
    const other = right[idx];
    if (!other || rule.dimId !== other.dimId || rule.operator !== other.operator) return false;
    if (rule.values.length !== other.values.length) return false;
    return rule.values.every((value, valueIdx) => value === other.values[valueIdx]);
  });
}

function areSortRulesEqual(
  a: readonly SavedViewSortRule[] | null | undefined,
  b: readonly SavedViewSortRule[] | null | undefined,
): boolean {
  const left = a ?? null;
  const right = b ?? null;
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((rule, idx) => {
    const other = right[idx];
    return Boolean(other && rule.field === other.field && rule.dir === other.dir);
  });
}

/** Checks whether the live filter or table/board layout differs from the active saved view snapshot. */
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
    !areFilterRulesEqual(
      stripSavedViewScalarRules(saved.rules ?? [], saved),
      stripSavedViewScalarRules(currentViewFilterSnapshot.rules ?? [], currentViewFilterSnapshot),
    ) ||
    activeSavedView.displayMode !== currentDisplayMode ||
    (activeSavedView.groupByField ?? null) !== boardGroupByField ||
    !areStringArraysEqual(activeSavedView.visibleColumns, tableVisibleColumns) ||
    !areNumberRecordsEqual(activeSavedView.columnWidths, tableColumnWidths) ||
    !areSortRulesEqual(activeSavedView.sortRules, tableSortRules)
  );
}

export function extractSavedViewOverrides(activeSavedView: SavedView): SavedViewOverrides {
  const filter = activeSavedView.filter;
  const resolvedViewMode = filter.viewMode ?? activeSavedView.displayMode;
  const next: {
    viewMode?: LibraryViewMode | undefined;
    sortBy?: DocumentSortField | undefined;
    sortDir?: SortDirection | undefined;
  } = {};
  if (
    resolvedViewMode === LIBRARY_VIEW_MODES.byKey.List ||
    resolvedViewMode === LIBRARY_VIEW_MODES.byKey.Grid ||
    resolvedViewMode === LIBRARY_VIEW_MODES.byKey.Table ||
    resolvedViewMode === LIBRARY_VIEW_MODES.byKey.Board
  ) {
    next.viewMode = resolvedViewMode;
  }
  if (
    filter.sortBy === LIBRARY_SORT_FIELDS.byKey.UpdatedAt ||
    filter.sortBy === LIBRARY_SORT_FIELDS.byKey.CreatedAt ||
    filter.sortBy === LIBRARY_SORT_FIELDS.byKey.Title ||
    filter.sortBy === LIBRARY_SORT_FIELDS.byKey.Kind
  ) {
    next.sortBy = filter.sortBy;
  }
  if (filter.sortDir === SORT_DIRECTIONS.byKey.Asc || filter.sortDir === SORT_DIRECTIONS.byKey.Desc) {
    next.sortDir = filter.sortDir;
  }
  return next;
}
