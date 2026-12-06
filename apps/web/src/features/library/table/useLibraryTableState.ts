import type { DocumentId } from "@inkade/core";
import {
  getCoreRowModel,
  getExpandedRowModel,
  getGroupedRowModel,
  useReactTable,
  type ColumnSizingState,
  type ExpandedState,
  type GroupingState,
  type SortingState,
} from "@tanstack/react-table";
import type React from "react";
import { useMemo, useState } from "react";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  BUILTIN_COLUMN_IDS,
  RESERVED_BUILT_IN_COLS,
  isPersistableSortField,
} from "./column-registry.ts";
import { useLibraryTableColumns } from "./columns.tsx";
import { sumNumericField } from "./numeric.ts";
import {
  buildColumnVisibility,
  createPinnedAwareSortedRowModel,
  normalizeColumnSizing,
  useDerivedTableSchema,
  useTableVirtualWindow,
} from "./useTableViewPersistence.ts";

const pinnedAwareSortedRowModel = createPinnedAwareSortedRowModel();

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
    setTableVisibleColumns,
    tableColumnWidths,
    setTableColumnWidths,
    tableSortRules,
    setTableSortRules,
    sortBy,
    sortDir,
    applyLibrarySort,
    bindingsByDocId,
    selectedDocIds,
  } = state;

  const { schemaPriorityField, dynamicFields, groupableSelectFields, numericFields } =
    useDerivedTableSchema(activeSchemaFields, allSchemaFields, RESERVED_BUILT_IN_COLS);

  const [sorting, setSorting] = useState<SortingState>(() =>
    tableSortRules
      ? tableSortRules.map((r) => ({ id: r.field, desc: r.dir === "desc" }))
      : [{ id: sortBy, desc: sortDir === "desc" }],
  );
  const [grouping, setGrouping] = useState<GroupingState>([]);
  const [expanded, setExpanded] = useState<ExpandedState>(true);
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(
    () => ({ ...(tableColumnWidths ?? {}) }),
  );

  const hasAnyAde = useMemo(
    () => filteredDocs.some((d) => (bindingsByDocId.get(d.id)?.length ?? 0) > 0),
    [bindingsByDocId, filteredDocs],
  );
  const columnVisibility = useMemo(
    () => buildColumnVisibility({ displayOptions, hasAnyAde, dynamicFields, tableVisibleColumns }),
    [displayOptions, dynamicFields, hasAnyAde, tableVisibleColumns],
  );
  const allVisibleSelected =
    filteredDocs.length > 0 && filteredDocs.every((d) => selectedDocIds.has(d.id));

  const columns = useLibraryTableColumns({
    state,
    dynamicFields,
    schemaPriorityField,
    allVisibleSelected,
  });
  const tableData = useMemo(() => [...filteredDocs], [filteredDocs]);

  const table = useReactTable({
    data: tableData,
    columns,
    autoResetPageIndex: false,
    autoResetExpanded: false,
    state: { sorting, grouping, expanded, columnVisibility, columnSizing },
    enableColumnResizing: true,
    columnResizeMode: "onChange",
    enableGrouping: true,
    onSortingChange: (updater) => {
      const next = typeof updater === "function" ? updater(sorting) : updater;
      setSorting(next);
      setTableSortRules(
        next.length > 0 ? next.map((s) => ({ field: s.id, dir: s.desc ? "desc" : "asc" })) : null,
      );
      const primary = next[0];
      if (primary && isPersistableSortField(primary.id)) {
        applyLibrarySort(primary.id, primary.desc ? "desc" : "asc");
      }
    },
    onGroupingChange: setGrouping,
    onExpandedChange: setExpanded,
    onColumnSizingChange: (updater) => {
      const next = typeof updater === "function" ? updater(columnSizing) : updater;
      setColumnSizing(next);
      setTableColumnWidths(normalizeColumnSizing(next));
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: pinnedAwareSortedRowModel,
    getGroupedRowModel: getGroupedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const numericSums = useMemo(() => {
    const sums = new Map<string, number>();
    for (const f of numericFields) {
      sums.set(f.key, sumNumericField(filteredDocs, (doc) => doc.properties?.[f.key]).sum);
    }
    return sums;
  }, [filteredDocs, numericFields]);

  const { virtualizer, virtualItems, paddingTop, paddingBottom } = useTableVirtualWindow({
    state,
    tableRows,
    scrollViewportRef,
    scrollToDocIdRef,
    tableContainerRef,
    setColumnSizing,
    setSorting,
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
  const handleToggleColVisibility = (colId: string, nextVisible: boolean): void => {
    const currentlyVisible = toggleableColumns.filter((c) => c.getIsVisible()).map((c) => c.id);
    setTableVisibleColumns(
      nextVisible ? [...new Set([...currentlyVisible, colId])] : currentlyVisible.filter((id) => id !== colId),
    );
    if (colId === BUILTIN_COLUMN_IDS.properties) {
      state.updateDisplayOptions({ showProperties: nextVisible });
    } else if (colId === BUILTIN_COLUMN_IDS.tags) {
      state.updateDisplayOptions({ showTags: nextVisible });
    } else if (colId === BUILTIN_COLUMN_IDS.ade) {
      state.updateDisplayOptions({ showAdeBadge: nextVisible });
    }
  };

  return {
    table,
    tableRows,
    virtualizer,
    virtualItems,
    paddingTop,
    paddingBottom,
    visibleColumnsCount: table.getVisibleLeafColumns().length,
    schemaPriorityField,
    dynamicFields,
    groupableSelectFields,
    numericFields,
    numericSums,
    grouping,
    setGrouping,
    toggleableColumns,
    handleToggleColVisibility,
  };
}
