import type { DocumentId, DocumentSummary, PropertyFieldDefinition } from "@inkade/core";
import {
  getSortedRowModel,
  type ColumnSizingState,
  type Row,
  type RowModel,
  type SortingState,
  type Table,
  type VisibilityState,
} from "@tanstack/react-table";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { useAncestorScrollMetrics, useListVirtualizer } from "../../shell/use-list-virtualizer.ts";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  BUILTIN_COLUMN_IDS,
  DEFAULT_HIDDEN_BUILTIN_COLS,
  TOGGLEABLE_BUILTIN_COLS,
} from "./column-registry.ts";
import { PROPERTY_FIELD_STRATEGIES } from "./property-field-strategies.ts";
import { SORT_DIRECTIONS } from "@inkade/core";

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

export function createPinnedAwareSortedRowModel(): (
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

export function buildColumnVisibility({
  displayOptions,
  hasAnyAde,
  dynamicFields,
  schemaPriorityField,
  tableVisibleColumns,
}: {
  readonly displayOptions: LibraryWorkspaceState["displayOptions"];
  readonly hasAnyAde: boolean;
  readonly dynamicFields: readonly PropertyFieldDefinition[];
  readonly schemaPriorityField?: PropertyFieldDefinition | null | undefined;
  readonly tableVisibleColumns: LibraryWorkspaceState["tableVisibleColumns"];
}): VisibilityState {
  const stateMap: VisibilityState = {
    properties: displayOptions.showProperties,
    tags: displayOptions.showTags,
    ade: displayOptions.showAdeBadge && hasAnyAde,
    [BUILTIN_COLUMN_IDS.priority]:
      !DEFAULT_HIDDEN_BUILTIN_COLS.has(BUILTIN_COLUMN_IDS.priority) ||
      Boolean(schemaPriorityField?.showInTable),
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

export function normalizeColumnSizing(sizing: ColumnSizingState): Record<string, number> | null {
  const rounded: Record<string, number> = {};
  for (const [k, v] of Object.entries(sizing)) {
    rounded[k] = Math.max(48, Math.min(960, Math.round(v)));
  }
  return Object.keys(rounded).length > 0 ? rounded : null;
}

export function useDerivedTableSchema(
  activeSchemaFields: readonly PropertyFieldDefinition[],
  allSchemaFields: readonly PropertyFieldDefinition[],
  reservedCols: ReadonlySet<string>,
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
    () => effectiveSchemaFields.filter((f) => f.showInTable && !reservedCols.has(f.key)),
    [effectiveSchemaFields, reservedCols],
  );
  const groupableSelectFields = useMemo(
    () => effectiveSchemaFields.filter((f) => PROPERTY_FIELD_STRATEGIES[f.type].isBoardGroupable),
    [effectiveSchemaFields],
  );
  const numericFields = useMemo(
    () => dynamicFields.filter((f) => PROPERTY_FIELD_STRATEGIES[f.type].supportsNumericSummary),
    [dynamicFields],
  );
  return { schemaPriorityField, dynamicFields, groupableSelectFields, numericFields };
}

export interface PendingTableSortSync {
  readonly rulesSig: string | null;
  readonly fallbackSig: string;
}

export function serializeSortRules(
  rules: readonly { readonly field: string; readonly dir: string }[] | null | undefined,
): string | null {
  return rules ? rules.map((r) => `${r.field}:${r.dir}`).join(",") : null;
}

export function useTableVirtualWindow({
  state,
  tableRows,
  scrollViewportRef,
  scrollToDocIdRef,
  tableContainerRef,
  setColumnSizing,
  setSorting,
  pendingInternalSortRef,
}: {
  readonly state: LibraryWorkspaceState;
  readonly tableRows: readonly Row<DocumentSummary>[];
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly tableContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly setColumnSizing: React.Dispatch<React.SetStateAction<ColumnSizingState>>;
  readonly setSorting: React.Dispatch<React.SetStateAction<SortingState>>;
  readonly pendingInternalSortRef: React.MutableRefObject<PendingTableSortSync | null>;
}) {
  const { scrollElement, scrollMargin } = useAncestorScrollMetrics(
    tableContainerRef,
    state.isCompact,
  );
  const virtualizer = useListVirtualizer<HTMLElement, HTMLTableRowElement>({
    count: tableRows.length,
    getScrollElement: () => scrollViewportRef.current ?? scrollElement,
    estimateSize: () => (state.isCompact ? 36 : 44),
    overscan: 10,
    scrollMargin,
    getItemKey: (index) => tableRows[index]?.id ?? index,
  });

  const { tableColumnWidths, tableSortRules, sortBy, sortDir, itemRefs } = state;

  useEffect(() => {
    if (tableColumnWidths) {
      setColumnSizing({ ...tableColumnWidths });
    }
  }, [setColumnSizing, tableColumnWidths]);

  const prevSortInputsRef = useRef<PendingTableSortSync>({
    rulesSig: serializeSortRules(tableSortRules),
    fallbackSig: `${sortBy}:${sortDir}`,
  });

  useEffect(() => {
    const nextRulesSig = serializeSortRules(tableSortRules);
    const nextFallbackSig = `${sortBy}:${sortDir}`;
    const prevInputs = prevSortInputsRef.current;
    if (nextRulesSig === prevInputs.rulesSig && nextFallbackSig === prevInputs.fallbackSig) {
      return;
    }
    prevSortInputsRef.current = { rulesSig: nextRulesSig, fallbackSig: nextFallbackSig };
    const pending = pendingInternalSortRef.current;
    if (pending && pending.rulesSig === nextRulesSig && pending.fallbackSig === nextFallbackSig) {
      pendingInternalSortRef.current = null;
      return;
    }
    pendingInternalSortRef.current = null;
    if (tableSortRules) {
      setSorting(tableSortRules.map((r) => ({ id: r.field, desc: r.dir === SORT_DIRECTIONS.byKey.Desc })));
      return;
    }
    setSorting([{ id: sortBy, desc: sortDir === SORT_DIRECTIONS.byKey.Desc }]);
  }, [pendingInternalSortRef, setSorting, sortBy, sortDir, tableSortRules]);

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
