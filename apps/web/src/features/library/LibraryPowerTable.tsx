import type { DocumentId } from "@inkade/core";
import { cn, Table, TableBody, TableCell, TableRow } from "@inkade/ui";
import { flexRender } from "@tanstack/react-table";
import type React from "react";
import { useRef } from "react";
import {
  LibraryGroupedTableRow,
  LibraryTableFooter,
  LibraryTableHeader,
  LibraryTableToolbar,
} from "./table/sections.tsx";
import { useLibraryCsvExport } from "./table/useLibraryCsvExport.ts";
import { useLibraryTableState } from "./table/useLibraryTableState.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

export interface LibraryPowerTableProps {
  readonly state: LibraryWorkspaceState;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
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
          containerClassName="overflow-visible"
          style={{
            minWidth: "100%",
            ...(table.getTotalSize() > 1280 ? { width: table.getTotalSize() } : {}),
          }}
          variant="default"
        >
        <LibraryTableHeader headerGroups={table.getHeaderGroups()} />
        <TableBody>
          {paddingTop > 0 && (
            <TableRow aria-hidden="true" className="pointer-events-none border-0 hover:bg-transparent">
              <TableCell
                className="h-0 border-0 p-0"
                colSpan={visibleColumnsCount}
                style={{ height: paddingTop }}
              />
            </TableRow>
          )}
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
            const doc = row.original;
            const isHighlighted =
              state.selectedDocIds.has(doc.id) || state.activeCursorDocId === doc.id;
            return (
              <TableRow
                className={cn(
                  "cursor-pointer",
                  virtualRow.index === tableRows.length - 1 && "border-b-0",
                  isHighlighted && "bg-accent/40",
                )}
                data-index={virtualRow.index}
                key={doc.id}
                onClick={(e) => state.handleOpenStudioDoc(doc, e)}
                ref={(el) => {
                  virtualizer.measureElement(el);
                  if (el) state.itemRefs.current.set(doc.id, el);
                  else state.itemRefs.current.delete(doc.id);
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell
                    className={cn(state.isCompact && "py-1.5")}
                    key={cell.id}
                    style={{ width: cell.column.getSize() }}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
          {paddingBottom > 0 && (
            <TableRow aria-hidden="true" className="pointer-events-none border-0 hover:bg-transparent">
              <TableCell
                className="h-0 border-0 p-0"
                colSpan={visibleColumnsCount}
                style={{ height: paddingBottom }}
              />
            </TableRow>
          )}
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
    </div>
  );
}
