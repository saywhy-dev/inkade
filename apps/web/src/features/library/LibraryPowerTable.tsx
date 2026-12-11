import type { DocumentId, DocumentSummary } from "@inkade/core";
import { EntityContextMenu, type EntityContextMenuEntry } from "../shell/EntityContextMenu.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import { cn, Table, TableBody, TableCell, TableRow } from "@inkade/ui";
import { flexRender, type Row } from "@tanstack/react-table";
import type React from "react";
import { useRef } from "react";
import {
  LibraryGroupedTableRow,
  LibraryTableFooter,
  LibraryTableHeader,
  LibraryTableToolbar,
} from "./table/sections.tsx";
import { getTableStickyColumnClass } from "./table/column-registry.ts";
import { useLibraryCsvExport } from "./table/useLibraryCsvExport.ts";
import { useLibraryTableState } from "./table/useLibraryTableState.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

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
  measureElement,
  contextMenuItems,
}: {
  readonly row: Row<DocumentSummary>;
  readonly virtualIndex: number;
  readonly isLastRow: boolean;
  readonly state: LibraryWorkspaceState;
  readonly measureElement: (el: HTMLTableRowElement | null) => void;
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
}): React.ReactElement {
  const doc = row.original;
  const isHighlighted = state.selectedDocIds.has(doc.id) || state.activeCursorDocId === doc.id;

  return (
    <EntityContextMenu items={contextMenuItems}>
    <TableRow
      className={cn(
        "group/row cursor-pointer",
        state.isCompact ? "h-9" : "h-11",
        isLastRow && "border-b-0",
        isHighlighted && "bg-accent/40",
      )}
      data-index={virtualIndex}
      onClick={(e) => state.handleOpenStudioDoc(doc, e)}
      ref={(el) => {
        measureElement(el);
        if (el) state.itemRefs.current.set(doc.id, el);
        else state.itemRefs.current.delete(doc.id);
      }}
    >
      {row.getVisibleCells().map((cell) => (
        <TableCell
          className={cn(
            "align-middle",
            state.isCompact ? "py-1" : "py-1.5",
            getTableStickyColumnClass(cell.column.id, { isHighlighted }),
          )}
          key={cell.id}
          style={{ width: cell.column.getSize() }}
        >
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
        </TableCell>
      ))}
    </TableRow>
    </EntityContextMenu>
  );
}

export function LibraryPowerTable({
  state,
  scrollViewportRef,
  scrollToDocIdRef,
}: LibraryPowerTableProps): React.ReactElement {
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

  return (
    <div className="flex flex-col gap-2" data-testid="library-power-table">
      <LibraryTableToolbar
        groupableSelectFields={groupableSelectFields}
        grouping={grouping}
        onExportCsv={handleExportCsv}
        onGroupingChange={setGrouping}
        onToggleColVisibility={handleToggleColVisibility}
        toggleableColumns={toggleableColumns}
      />

      <div ref={tableContainerRef}>
        <Table
          className="border-t border-[var(--inkade-divider)]"
          containerClassName="overflow-visible overflow-x-visible"
          style={{
            minWidth: "100%",
            ...(table.getTotalSize() > 1100 ? { width: table.getTotalSize() } : {}),
          }}
          variant="default"
        >
          <LibraryTableHeader headerGroups={table.getHeaderGroups()} />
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
                  contextMenuItems={rowActions.buildMenuItems(row.original)}
                  isLastRow={virtualRow.index === tableRows.length - 1}
                  key={row.original.id}
                  measureElement={virtualizer.measureElement}
                  row={row}
                  state={state}
                  virtualIndex={virtualRow.index}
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
