import type { DocumentId, DocumentSummary, PropertyFieldDefinition } from "@inkade/core";
import {
  getCoreRowModel,
  getExpandedRowModel,
  getGroupedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnSizingState,
  type ExpandedState,
  type GroupingState,
  type Row,
  type RowModel,
  type SortingState,
  type Table,
  type VisibilityState,
} from "@tanstack/react-table";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import type { DocumentSortField } from "../../shell/typed-properties.ts";
import { useAncestorScrollMetrics, useListVirtualizer } from "../../shell/use-list-virtualizer.ts";
import { sumNumericField } from "../numeric.ts";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { useLibraryTableColumns } from "./columns.tsx";

const RESERVED_BUILT_IN_COLS = new Set([
  "__select__",
  "title",
  "kind",
  "space",
  "priority",
  "properties",
  "tags",
  "ade",
  "updatedAt",
  "createdAt",
  "__actions__",
]);

const TOGGLEABLE_BUILTIN_COLS = [
  "kind",
  "space",
  "priority",
  "properties",
  "tags",
  "ade",
  "updatedAt",
  "createdAt",
] as const;

const PERSISTABLE_SORT_FIELDS: ReadonlySet<DocumentSortField> = new Set([
  "updatedAt",
  "createdAt",
  "title",
  "kind",
  "space",
]);

function partitionPinnedFirst(rows: Row<DocumentSummary>[]): Row<DocumentSummary>[] {
  const pinned: Row<DocumentSummary>[] = [];
  const unpinned: Row<DocumentSummary>[] = [];
  for (const row of rows) {
    const processed =
      row.subRows.length > 0 ? { ...row, subRows: partitionPinnedFirst(row.subRows) } : row;
    if (!processed.getIsGrouped() && processed.original.pinned) {
      pinned.push(processed);
    } else {
      unpinned.push(processed);
    }
  }
  return [...pinned, ...unpinned];
}

function createPinnedAwareSortedRowModel(): (
  table: Table<DocumentSummary>,
) => () => RowModel<DocumentSummary> {
  const baseFactory = getSortedRowModel<DocumentSummary>();
  return (table) => {
    const getBaseModel = baseFactory(table);
    return () => {
      const base = getBaseModel();
      const sorting = table.getState().sorting;
      const shouldPinFirst = sorting.length === 1 && sorting[0]?.id === "updatedAt";
      if (!shouldPinFirst) return base;

      const orderedRows = partitionPinnedFirst(base.rows);
      const flatRows: Row<DocumentSummary>[] = [];
      const rowsById: Record<string, Row<DocumentSummary>> = {};
      const collect = (list: Row<DocumentSummary>[]) => {
        for (const r of list) {
          flatRows.push(r);
          rowsById[r.id] = r;
          if (r.subRows.length > 0) collect(r.subRows);
        }
      };
      collect(orderedRows);
      return { rows: orderedRows, flatRows, rowsById };
    };
  };
}

const pinnedAwareSortedRowModel = createPinnedAwareSortedRowModel();

function buildColumnVisibility({
  displayOptions,
  hasAnyAde,
  dynamicFields,
  tableVisibleColumns,
}: {
  readonly displayOptions: LibraryWorkspaceState["displayOptions"];
  readonly hasAnyAde: boolean;
  readonly dynamicFields: readonly PropertyFieldDefinition[];
  readonly tableVisibleColumns: LibraryWorkspaceState["tableVisibleColumns"];
}): VisibilityState {
  const stateMap: VisibilityState = {
    properties: displayOptions.showProperties,
    tags: displayOptions.showTags,
    ade: displayOptions.showAdeBadge && hasAnyAde,
  };
  if (tableVisibleColumns) {
    const visibleSet = new Set(tableVisibleColumns);
    for (const colKey of TOGGLEABLE_BUILTIN_COLS) {
      stateMap[colKey] = visibleSet.has(colKey);
    }
    for (const f of dynamicFields) {
      stateMap[f.key] = visibleSet.has(f.key);
    }
  }
  return stateMap;
}

function normalizeColumnSizing(sizing: ColumnSizingState): Record<string, number> | null {
  const rounded: Record<string, number> = {};
  for (const [k, v] of Object.entries(sizing)) {
    rounded[k] = Math.max(48, Math.min(960, Math.round(v)));
  }
  return Object.keys(rounded).length > 0 ? rounded : null;
}

function useTableExternalSync({
  state,
  tableRows,
  virtualizer,
  scrollToDocIdRef,
  setColumnSizing,
  setSorting,
}: {
  readonly state: LibraryWorkspaceState;
  readonly tableRows: readonly Row<DocumentSummary>[];
  readonly virtualizer: ReturnType<typeof useListVirtualizer<HTMLElement, HTMLTableRowElement>>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly setColumnSizing: React.Dispatch<React.SetStateAction<ColumnSizingState>>;
  readonly setSorting: React.Dispatch<React.SetStateAction<SortingState>>;
}): void {
  const { tableColumnWidths, tableSortRules, sortBy, sortDir, itemRefs } = state;

  useEffect(() => {
    if (tableColumnWidths) {
      setColumnSizing({ ...tableColumnWidths });
    }
  }, [setColumnSizing, tableColumnWidths]);

  useEffect(() => {
    if (tableSortRules) {
      setSorting(tableSortRules.map((r) => ({ id: r.field, desc: r.dir === "desc" })));
      return;
    }
    setSorting([{ id: sortBy, desc: sortDir === "desc" }]);
  }, [setSorting, sortBy, sortDir, tableSortRules]);

  useEffect(() => {
    scrollToDocIdRef.current = (docId: DocumentId) => {
      const idx = tableRows.findIndex((r) => !r.getIsGrouped() && r.original.id === docId);
      if (idx >= 0) {
        virtualizer.scrollToIndex(idx, { align: "auto" });
      } else {
        itemRefs.current.get(docId)?.scrollIntoView({ block: "nearest" });
      }
    };
    return () => {
      scrollToDocIdRef.current = null;
    };
  }, [itemRefs, scrollToDocIdRef, tableRows, virtualizer]);
}

function useDerivedTableSchema(
  activeSchemaFields: readonly PropertyFieldDefinition[],
  allSchemaFields: readonly PropertyFieldDefinition[],
) {
  const effectiveSchemaFields = useMemo(
    () => (activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields),
    [activeSchemaFields, allSchemaFields],
  );
  const schemaPriorityField = useMemo(
    () => effectiveSchemaFields.find((f) => f.key === "priority") ?? null,
    [effectiveSchemaFields],
  );
  const dynamicFields = useMemo(
    () => effectiveSchemaFields.filter((f) => f.showInTable && !RESERVED_BUILT_IN_COLS.has(f.key)),
    [effectiveSchemaFields],
  );
  const groupableSelectFields = useMemo(
    () => effectiveSchemaFields.filter((f) => f.type === "select"),
    [effectiveSchemaFields],
  );
  const numericFields = useMemo(
    () => dynamicFields.filter((f) => f.type === "number"),
    [dynamicFields],
  );
  return { schemaPriorityField, dynamicFields, groupableSelectFields, numericFields };
}

function useTableVirtualWindow({
  state,
  tableRows,
  scrollViewportRef,
  scrollToDocIdRef,
  tableContainerRef,
  setColumnSizing,
  setSorting,
}: {
  readonly state: LibraryWorkspaceState;
  readonly tableRows: readonly Row<DocumentSummary>[];
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly tableContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly setColumnSizing: React.Dispatch<React.SetStateAction<ColumnSizingState>>;
  readonly setSorting: React.Dispatch<React.SetStateAction<SortingState>>;
}) {
  const { scrollElement, scrollMargin } = useAncestorScrollMetrics(
    tableContainerRef,
    state.isCompact,
  );
  const virtualizer = useListVirtualizer<HTMLElement, HTMLTableRowElement>({
    count: tableRows.length,
    getScrollElement: () => scrollViewportRef.current ?? scrollElement,
    estimateSize: () => (state.isCompact ? 38 : 48),
    overscan: 10,
    scrollMargin,
    getItemKey: (index) => tableRows[index]?.id ?? index,
  });

  useTableExternalSync({
    state,
    tableRows,
    virtualizer,
    scrollToDocIdRef,
    setColumnSizing,
    setSorting,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const paddingTop =
    virtualItems.length > 0 ? Math.max(0, virtualItems[0]!.start - scrollMargin) : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? Math.max(0, totalSize - (virtualItems[virtualItems.length - 1]!.end - scrollMargin))
      : 0;

  return { virtualizer, virtualItems, paddingTop, paddingBottom };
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
    useDerivedTableSchema(activeSchemaFields, allSchemaFields);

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
  const columnVisibility = useMemo<VisibilityState>(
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
      if (primary && PERSISTABLE_SORT_FIELDS.has(primary.id as DocumentSortField)) {
        applyLibrarySort(primary.id as DocumentSortField, primary.desc ? "desc" : "asc");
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
        .filter((col) => col.id !== "__select__" && col.id !== "title" && col.id !== "__actions__"),
    [table],
  );
  const handleToggleColVisibility = (colId: string, nextVisible: boolean): void => {
    const currentlyVisible = toggleableColumns.filter((c) => c.getIsVisible()).map((c) => c.id);
    setTableVisibleColumns(
      nextVisible ? [...new Set([...currentlyVisible, colId])] : currentlyVisible.filter((id) => id !== colId),
    );
    if (colId === "properties") {
      state.updateDisplayOptions({ showProperties: nextVisible });
    } else if (colId === "tags") {
      state.updateDisplayOptions({ showTags: nextVisible });
    } else if (colId === "ade") {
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
