import type { DocumentId, DocumentSummary } from "@inkade/core";
import { EntityContextMenu, type EntityContextMenuEntry } from "../shell/EntityContextMenu.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import { cn, Table, TableBody, TableCell, TableRow } from "@inkade/ui";
import { flexRender, type Row } from "@tanstack/react-table";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import {
  LibraryGroupedTableRow,
  LibraryTableFooter,
  LibraryTableHeader,
  LibraryTableToolbar,
} from "./table/sections.tsx";
import {
  BUILTIN_COLUMN_IDS,
  getTableColumnSizingStyle,
  getTableStickyColumnClass,
  resolveTableFlexColumnId,
} from "./table/column-registry.ts";
import { useLibraryCsvExport } from "./table/useLibraryCsvExport.ts";
import { useLibraryTableState } from "./table/useLibraryTableState.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

export interface LibraryPowerTableProps {
  readonly state: LibraryWorkspaceState;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}

function VirtualTableSpacerRow({
  height,
  colSpan,
}: {
  readonly height: number;
  readonly colSpan: number;
}): React.ReactElement | null {
  if (height <= 0) return null;
  return (
    <TableRow aria-hidden="true" className="pointer-events-none border-0 hover:bg-transparent">
      <TableCell className="h-0 border-0 p-0" colSpan={colSpan} style={{ height }} />
    </TableRow>
  );
}

function LibraryPowerDataRow({
  row,
  virtualIndex,
  isLastRow,
  state,
  visibleDataDocs,
  flexColumnId,
  measureElement,
  onSidePeek,
  contextMenuItems,
}: {
  readonly row: Row<DocumentSummary>;
  readonly virtualIndex: number;
  readonly isLastRow: boolean;
  readonly state: LibraryWorkspaceState;
  readonly visibleDataDocs: readonly DocumentSummary[];
  readonly flexColumnId: string | null;
  readonly measureElement: (el: HTMLTableRowElement | null) => void;
  readonly onSidePeek: (docId: DocumentId) => void;
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
}): React.ReactElement {
  const doc = row.original;
  const isHighlighted = state.selectedDocIds.has(doc.id) || state.activeCursorDocId === doc.id;

  return (
    <EntityContextMenu
      items={contextMenuItems}
      triggerRender={
        <TableRow
          className={cn(
            "group/row cursor-pointer focus-visible:outline-2 focus-visible:outline-ring",
            state.isCompact ? "h-9" : "h-11",
            isLastRow && "border-b-0",
            isHighlighted && "bg-accent/40",
          )}
          data-doc-id={doc.id}
          data-index={virtualIndex}
          onClick={(e) => {
            if (e.shiftKey) {
              e.preventDefault();
              state.toggleDocSelection(doc.id, true, visibleDataDocs);
              return;
            }
            state.handleOpenStudioDoc(doc, e);
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || isImeReactKeyEvent(e)) return;
            if (e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onSidePeek(doc.id);
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              state.handleOpenStudioDoc(doc);
            }
          }}
          ref={(el) => {
            measureElement(el);
            if (el) state.itemRefs.current.set(doc.id, el);
            else state.itemRefs.current.delete(doc.id);
          }}
          tabIndex={0}
        />
      }
    >
      {row.getVisibleCells().map((cell) => {
        const colId = cell.column.id;
        const size = cell.column.getSize();
        const isSelect = colId === BUILTIN_COLUMN_IDS.select;
        const isTitle = colId === BUILTIN_COLUMN_IDS.title;
        return (
          <TableCell
            className={cn(
              "box-border align-middle",
              state.isCompact ? "py-1" : "py-1.5",
              isSelect && "px-0 text-center",
              isTitle && "overflow-hidden",
              getTableStickyColumnClass(colId, { isHighlighted }),
            )}
            key={cell.id}
            style={getTableColumnSizingStyle(colId, size, flexColumnId)}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </TableCell>
        );
      })}
    </EntityContextMenu>
  );
}

export function LibraryPowerTable({
  state,
  scrollViewportRef,
  scrollToDocIdRef,
}: LibraryPowerTableProps): React.ReactElement {
  const navigation = useAppNavigation();
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const {
    table,
    tableRows,
    virtualizer,
    virtualItems,
    paddingTop,
    paddingBottom,
    visibleColumnsCount,
    schemaPriorityField,
    dynamicFields,
    groupableSelectFields,
    numericFields,
    numericSums,
    grouping,
    setGrouping,
    isClientOnlySort,
    toggleableColumns,
    handleToggleColVisibility,
  } = useLibraryTableState({
    state,
    scrollViewportRef,
    scrollToDocIdRef,
    tableContainerRef,
  });

  const rowActions = useLibraryDocRowActions(state);

  const handleExportCsv = useLibraryCsvExport({
    table,
    filteredDocs: state.filteredDocs,
    schemaPriorityField,
    dynamicFields,
    kindLabels: state.kindLabels,
    spaceById: state.spaceById,
  });

  const visibleDataDocs = useMemo(
    () => tableRows.filter((row) => !row.getIsGrouped()).map((row) => row.original),
    [tableRows],
  );
  const visualOrderDocsRef = state.visualOrderDocsRef;
  useEffect(() => {
    if (!visualOrderDocsRef) return;
    visualOrderDocsRef.current = visibleDataDocs;
    return () => {
      if (visualOrderDocsRef.current === visibleDataDocs) visualOrderDocsRef.current = null;
    };
  }, [visibleDataDocs, visualOrderDocsRef]);
  const visibleLeafColumns = table.getVisibleLeafColumns();
  const flexColumnId = resolveTableFlexColumnId(visibleLeafColumns);

  return (
    <div className="flex flex-col gap-2" data-testid="library-power-table">
      <LibraryTableToolbar
        groupableSelectFields={groupableSelectFields}
        grouping={grouping}
        hasNextPage={Boolean(state.docsQuery.hasNextPage)}
        isClientOnlySort={isClientOnlySort}
        loadedCount={visibleDataDocs.length || state.filteredDocs.length}
        onExportCsv={(scope) =>
          handleExportCsv(scope === "selected" ? state.selectedDocs : undefined)
        }
        onGroupingChange={setGrouping}
        onToggleColVisibility={handleToggleColVisibility}
        selectedCount={state.selectedDocs.length}
        toggleableColumns={toggleableColumns}
      />

      <div ref={tableContainerRef}>
        <Table
          className="table-fixed border-t border-[var(--inkade-divider)]"
          containerClassName="overflow-visible overflow-x-visible"
          style={{
            width: "100%",
            minWidth: table.getTotalSize(),
          }}
          variant="default"
        >
          <colgroup>
            {visibleLeafColumns.map((col) => (
              <col
                key={col.id}
                style={
                  col.id === flexColumnId
                    ? { minWidth: `${col.getSize()}px` }
                    : { width: `${col.getSize()}px` }
                }
              />
            ))}
          </colgroup>
          <LibraryTableHeader flexColumnId={flexColumnId} headerGroups={table.getHeaderGroups()} />
          <TableBody>
            <VirtualTableSpacerRow colSpan={visibleColumnsCount} height={paddingTop} />
            {virtualItems.map((virtualRow) => {
              const row = tableRows[virtualRow.index];
              if (!row) return null;
              if (row.getIsGrouped()) {
                return (
                  <LibraryGroupedTableRow
                    dynamicFields={dynamicFields}
                    key={row.id}
                    measureElement={virtualizer.measureElement}
                    numericFields={numericFields}
                    row={row}
                    virtualIndex={virtualRow.index}
                    visibleColumnsCount={visibleColumnsCount}
                  />
                );
              }
              return (
                <LibraryPowerDataRow
                  contextMenuItems={rowActions.buildMenuItems(row.original, { canOpenEnterShortcut: true })}
                  flexColumnId={flexColumnId}
                  isLastRow={virtualRow.index === tableRows.length - 1}
                  key={row.original.id}
                  measureElement={virtualizer.measureElement}
                  onSidePeek={(docId) => navigation.openSidePeek(docId)}
                  row={row}
                  state={state}
                  virtualIndex={virtualRow.index}
                  visibleDataDocs={visibleDataDocs}
                />
              );
            })}
            <VirtualTableSpacerRow colSpan={visibleColumnsCount} height={paddingBottom} />
          </TableBody>
          {numericFields.length > 0 && (
            <LibraryTableFooter
              numericSums={numericSums}
              totalCount={state.filteredDocs.length}
              visibleColumns={table.getVisibleLeafColumns()}
            />
          )}
        </Table>
      </div>
      <LibraryTagEditDialog {...rowActions.tagEditorProps} />
    </div>
  );
}
