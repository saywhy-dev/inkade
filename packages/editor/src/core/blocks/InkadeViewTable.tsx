"use client";

import type {
  PropertyFieldDefinition,
  ViewQueryDocumentItem,
  ViewQueryNumericAggregate,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type OnChangeFn,
  type SortingState,
} from "@tanstack/react-table";
import { SortAscIcon, SortDescIcon, SortVerticalIcon } from "@inkade/ui/icons";
import {
  cn,
  DocumentKindIcon,
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import {
  renderDynamicCellValue,
  resolveViewColumnAccessor,
  resolveViewColumnHeader,
} from "./view-block-viewmodel.tsx";
import { PROPERTY_FIELD_TYPES } from "@inkade/core/pure";

export interface InkadeViewTableProps {
  readonly documents: readonly ViewQueryDocumentItem[];
  readonly columnKeys: readonly string[];
  readonly schemaByKey: ReadonlyMap<string, PropertyFieldDefinition>;
  readonly numericAggregates: readonly ViewQueryNumericAggregate[];
  readonly sorting: SortingState;
  readonly onSortingChange: OnChangeFn<SortingState>;
  readonly onOpenDocItem: (doc: ViewQueryDocumentItem, event: React.MouseEvent) => void;
}

function renderSortDirectionIcon(sortDir: false | "asc" | "desc"): React.ReactElement {
  if (sortDir === "asc") return <SortAscIcon className="size-3 text-primary" />;
  if (sortDir === "desc") return <SortDescIcon className="size-3 text-primary" />;
  return <SortVerticalIcon className="size-3 opacity-75" />;
}

export function InkadeViewTable({
  documents,
  columnKeys,
  schemaByKey,
  numericAggregates,
  sorting,
  onSortingChange,
  onOpenDocItem,
}: InkadeViewTableProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  // Invariant: preserve stable reference across renders so TanStack Table v8 does not re-sync infinitely.
  const tableData = useMemo(() => [...documents], [documents]);

  const tableColumns = useMemo<ColumnDef<ViewQueryDocumentItem>[]>(() => {
    return columnKeys.map((key) => {
      const schemaField = schemaByKey.get(key);
      return {
        id: key,
        header: resolveViewColumnHeader(key, schemaField, t),
        accessorFn: (row) => resolveViewColumnAccessor(row, key),
        cell: ({ row }) => {
          const item = row.original;
          if (key === "title") {
            return (
              <button
                aria-label={t("inkadeView.openDocAria", { title: item.title })}
                className="flex max-w-[155px] min-w-0 cursor-pointer items-center gap-1.5 text-left font-medium text-foreground hover:text-primary hover:underline sm:max-w-[195px] xl:max-w-[230px]"
                onClick={(e) => onOpenDocItem(item, e)}
                type="button"
              >
                <DocumentKindIcon kind={item.kind} size="xs" />
                <span className="truncate">{item.title}</span>
              </button>
            );
          }
          return renderDynamicCellValue(item, key, schemaField, t);
        },
      };
    });
  }, [columnKeys, onOpenDocItem, schemaByKey, t]);

  const table = useReactTable({
    data: tableData,
    columns: tableColumns,
    autoResetPageIndex: false,
    state: { sorting },
    onSortingChange,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const showFooter = numericAggregates.some((agg) => columnKeys.includes(agg.field));

  return (
    <Table className="w-full table-auto">
      <TableHeader>
        {table.getHeaderGroups().map((headerGroup) => (
          <TableRow key={headerGroup.id}>
            {headerGroup.headers.map((header) => {
              const sortDir = header.column.getIsSorted();
              let ariaSort: "ascending" | "descending" | "none" = "none";
              if (sortDir === "asc") ariaSort = "ascending";
              else if (sortDir === "desc") ariaSort = "descending";
              return (
                <TableHead
                  aria-sort={ariaSort}
                  className={cn(
                    "whitespace-nowrap px-2.5 py-2 text-xs",
                    schemaByKey.get(header.id)?.type === PROPERTY_FIELD_TYPES.byKey.Number && "text-right",
                  )}
                  key={header.id}
                >
                  <button
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-foreground",
                      schemaByKey.get(header.id)?.type === PROPERTY_FIELD_TYPES.byKey.Number && "ml-auto justify-end",
                    )}
                    onClick={header.column.getToggleSortingHandler()}
                    type="button"
                  >
                    <span>
                      {flexRender(header.column.columnDef.header, header.getContext())}
                    </span>
                    {renderSortDirectionIcon(sortDir)}
                  </button>
                </TableHead>
              );
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow className="hover:bg-muted/35" key={row.id}>
            {row.getVisibleCells().map((cell) => (
              <TableCell
                className={cn(
                  "px-2.5 py-2",
                  schemaByKey.get(cell.column.id)?.type === PROPERTY_FIELD_TYPES.byKey.Number && "text-right",
                )}
                key={cell.id}
              >
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
      {showFooter && (
        <TableFooter className="border-t border-border/80 bg-muted/30">
          <TableRow>
            {columnKeys.map((colKey) => {
              const agg = numericAggregates.find((a) => a.field === colKey);
              return (
                <TableCell
                  className={cn(
                    "border-t border-border/80 px-2.5 py-2 text-[11px] font-medium text-muted-foreground",
                    schemaByKey.get(colKey)?.type === PROPERTY_FIELD_TYPES.byKey.Number && "text-right",
                  )}
                  key={colKey}
                >
                  {agg ? (
                    <span className="whitespace-nowrap font-mono tabular-nums">
                      {t("inkadeView.numericAggPrefix", {
                        field: schemaByKey.get(agg.field)?.label ?? agg.field,
                        sum: agg.sum,
                      })}
                    </span>
                  ) : null}
                </TableCell>
              );
            })}
          </TableRow>
        </TableFooter>
      )}
    </Table>
  );
}
