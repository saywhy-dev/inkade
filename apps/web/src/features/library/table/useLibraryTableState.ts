import type { DocumentId, DocumentSummary, PropertyFieldDefinition } from "@inkade/core";
import {
  getCoreRowModel,
  getExpandedRowModel,
  getGroupedRowModel,
  useReactTable,
  type Column,
  type ColumnSizingState,
  type ExpandedState,
  type GroupingState,
  type SortingState,
} from "@tanstack/react-table";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  BUILTIN_COLUMN_IDS,
  RESERVED_BUILT_IN_COLS,
  isPersistableSortField,
} from "./column-registry.ts";
import { useLibraryTableColumns, useLibraryTableMeta } from "./columns.tsx";
import { sumNumericField } from "./numeric.ts";
import {
  buildColumnVisibility,
  createPinnedAwareSortedRowModel,
  normalizeColumnSizing,
  serializeSortRules,
  type PendingTableSortSync,
  useDerivedTableSchema,
  useTableVirtualWindow,
} from "./useTableViewPersistence.ts";
import { SORT_DIRECTIONS } from "@inkade/core";

const pinnedAwareSortedRowModel = createPinnedAwareSortedRowModel();

function computeNumericFieldSums(
  filteredDocs: readonly DocumentSummary[],
  numericFields: readonly PropertyFieldDefinition[],
): Map<string, number> {
  const sums = new Map<string, number>();
  for (const field of numericFields) {
    sums.set(field.key, sumNumericField(filteredDocs, (doc) => doc.properties?.[field.key]).sum);
  }
  return sums;
}

function toggleTableColumnVisibility(
  colId: string,
  nextVisible: boolean,
  toggleableColumns: readonly Column<DocumentSummary, unknown>[],
  state: Pick<LibraryWorkspaceState, "setTableVisibleColumns" | "updateDisplayOptions">,
): void {
  const currentlyVisible = toggleableColumns.filter((c) => c.getIsVisible()).map((c) => c.id);
  state.setTableVisibleColumns(
    nextVisible
      ? [...new Set([...currentlyVisible, colId])]
      : currentlyVisible.filter((id) => id !== colId),
  );
  if (colId === BUILTIN_COLUMN_IDS.properties) {
    state.updateDisplayOptions({ showProperties: nextVisible });
  } else if (colId === BUILTIN_COLUMN_IDS.tags) {
    state.updateDisplayOptions({ showTags: nextVisible });
  } else if (colId === BUILTIN_COLUMN_IDS.ade) {
    state.updateDisplayOptions({ showAdeBadge: nextVisible });
  }
}

function useTableInteractionState(state: LibraryWorkspaceState) {
  const [sorting, setSorting] = useState<SortingState>(() =>
    state.tableSortRules
      ? state.tableSortRules.map((r) => ({ id: r.field, desc: r.dir === SORT_DIRECTIONS.byKey.Desc }))
      : [{ id: state.sortBy, desc: state.sortDir === SORT_DIRECTIONS.byKey.Desc }],
  );
  const [grouping, setGrouping] = useState<GroupingState>([]);
  const [expanded, setExpanded] = useState<ExpandedState>(true);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(
    () => ({ ...(state.tableColumnWidths ?? {}) }),
  );
  const sortingRef = useRef(sorting);
  const pendingInternalSortRef = useRef<PendingTableSortSync | null>(null);

  useEffect(() => {
    sortingRef.current = sorting;
  }, [sorting]);

  const onSortingChange = (updater: SortingState | ((prev: SortingState) => SortingState)) => {
    const next = typeof updater === "function" ? updater(sortingRef.current) : updater;
    sortingRef.current = next;
    setSorting(next);
    const nextRules =
      next.length > 0
        ? next.map((s) => ({ field: s.id, dir: s.desc ? ("desc" as const) : ("asc" as const) }))
        : null;
    const primary = next[0];
    const nextFallbackSig =
      primary && isPersistableSortField(primary.id)
        ? `${primary.id}:${primary.desc ? "desc" : "asc"}`
        : `${state.sortBy}:${state.sortDir}`;
    pendingInternalSortRef.current = {
      rulesSig: serializeSortRules(nextRules),
      fallbackSig: nextFallbackSig,
    };
    state.setTableSortRules(nextRules);
    if (primary && isPersistableSortField(primary.id)) {
      state.applyLibrarySort(primary.id, primary.desc ? "desc" : "asc");
    }
  };

  const onColumnSizingChange = (
    updater: ColumnSizingState | ((prev: ColumnSizingState) => ColumnSizingState),
  ) => {
    const next = typeof updater === "function" ? updater(columnSizing) : updater;
    setColumnSizing(next);
    state.setTableColumnWidths(normalizeColumnSizing(next));
  };

  return {
    sorting,
    setSorting,
    pendingInternalSortRef,
    grouping,
    setGrouping,
    expanded,
    setExpanded,
    columnSizing,
    setColumnSizing,
    onSortingChange,
    onColumnSizingChange,
  };
}

/** Manages TanStack Table state, column definitions, grouping, virtualization, and numeric summaries. */
export function useLibraryTableState({
  state,
  scrollViewportRef,
  scrollToDocIdRef,
  tableContainerRef,
}: {
  readonly state: LibraryWorkspaceState;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly tableContainerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const {
    displayOptions,
    filteredDocs,
    activeSchemaFields,
    allSchemaFields,
    tableVisibleColumns,
    bindingsByDocId,
    selectedDocIds,
  } = state;

  const { schemaPriorityField, dynamicFields, groupableSelectFields, numericFields } =
    useDerivedTableSchema(activeSchemaFields, allSchemaFields, RESERVED_BUILT_IN_COLS);

  const interaction = useTableInteractionState(state);
  const hasAnyAde = useMemo(
    () => filteredDocs.some((d) => (bindingsByDocId.get(d.id)?.length ?? 0) > 0),
    [bindingsByDocId, filteredDocs],
  );
  const columnVisibility = useMemo(
    () =>
      buildColumnVisibility({
        displayOptions,
        hasAnyAde,
        dynamicFields,
        schemaPriorityField,
        tableVisibleColumns,
      }),
    [displayOptions, dynamicFields, hasAnyAde, schemaPriorityField, tableVisibleColumns],
  );
  const allVisibleSelected =
    filteredDocs.length > 0 && filteredDocs.every((d) => selectedDocIds.has(d.id));

  const columns = useLibraryTableColumns({
    t: state.t,
    spaceById: state.spaceById,
    dynamicFields,
    schemaPriorityField,
  });
  const tableMeta = useLibraryTableMeta({
    state,
    schemaPriorityField,
    allVisibleSelected,
  });
  const tableData = useMemo(() => [...filteredDocs], [filteredDocs]);

  const table = useReactTable({
    data: tableData,
    columns,
    meta: tableMeta,
    autoResetPageIndex: false,
    autoResetExpanded: false,
    state: {
      sorting: interaction.sorting,
      grouping: interaction.grouping,
      expanded: interaction.expanded,
      columnVisibility,
      columnSizing: interaction.columnSizing,
    },
    enableColumnResizing: true,
    columnResizeMode: "onChange",
    enableGrouping: true,
    onSortingChange: interaction.onSortingChange,
    onGroupingChange: interaction.setGrouping,
    onExpandedChange: interaction.setExpanded,
    onColumnSizingChange: interaction.onColumnSizingChange,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: pinnedAwareSortedRowModel,
    getGroupedRowModel: getGroupedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const numericSums = useMemo(
    () => computeNumericFieldSums(filteredDocs, numericFields),
    [filteredDocs, numericFields],
  );
  const { virtualizer, virtualItems, paddingTop, paddingBottom } = useTableVirtualWindow({
    state,
    tableRows,
    scrollViewportRef,
    scrollToDocIdRef,
    tableContainerRef,
    setColumnSizing: interaction.setColumnSizing,
    setSorting: interaction.setSorting,
    pendingInternalSortRef: interaction.pendingInternalSortRef,
  });

  const toggleableColumns = useMemo(
    () =>
      table
        .getAllLeafColumns()
        .filter(
          (col) =>
            col.id !== BUILTIN_COLUMN_IDS.select &&
            col.id !== BUILTIN_COLUMN_IDS.title &&
            col.id !== BUILTIN_COLUMN_IDS.actions,
        ),
    [table],
  );
  const handleToggleColVisibility = (colId: string, nextVisible: boolean): void =>
    toggleTableColumnVisibility(colId, nextVisible, toggleableColumns, state);
  const primarySortId = interaction.sorting[0]?.id ?? null;
  const isClientOnlySort = primarySortId !== null && !isPersistableSortField(primarySortId);

  return {
    table, tableRows, virtualizer, virtualItems, paddingTop, paddingBottom,
    visibleColumnsCount: table.getVisibleLeafColumns().length,
    schemaPriorityField, dynamicFields, groupableSelectFields, numericFields, numericSums,
    grouping: interaction.grouping, setGrouping: interaction.setGrouping,
    isClientOnlySort,
    toggleableColumns, handleToggleColVisibility,
  };
}
