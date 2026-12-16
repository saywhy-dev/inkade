import {
  formatPropertyScalar,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  OptionalSelect,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PropertyOptionPill,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@inkade/ui";
import { ChevronDownIcon, ChevronRightIcon, Columns3Icon, DownloadIcon } from "@inkade/ui/icons";
import {
  flexRender,
  type Column,
  type GroupingState,
  type HeaderGroup,
  type Row,
} from "@tanstack/react-table";
import type React from "react";
import { SortColumnHeader } from "../LibrarySharedControls.tsx";
import {
  BUILTIN_COLUMN_IDS,
  getTableColumnSizingStyle,
  getTableStickyColumnClass,
} from "./column-registry.ts";
import { sumNumericField } from "./numeric.ts";

export function LibraryTableHeader({
  headerGroups,
  flexColumnId,
}: {
  readonly headerGroups: readonly HeaderGroup<DocumentSummary>[];
  readonly flexColumnId?: string | null | undefined;
}): React.ReactElement {
  return (
    <TableHeader className="sticky top-0 z-[var(--z-sticky)] bg-background">
      {headerGroups.map((headerGroup) => (
        <TableRow className="h-9" key={headerGroup.id}>
          {headerGroup.headers.map((header) => {
            const colId = header.column.id;
            const size = header.getSize();
            const isSelect = colId === BUILTIN_COLUMN_IDS.select;
            const isTitle = colId === BUILTIN_COLUMN_IDS.title;
            return (
              <TableHead
                className={cn(
                  "relative box-border select-none",
                  isSelect && "px-0 text-center",
                  isTitle && "overflow-hidden",
                  getTableStickyColumnClass(colId, { isHeader: true }),
                )}
                key={header.id}
                style={getTableColumnSizingStyle(colId, size, flexColumnId)}
              >
              {header.isPlaceholder ? null : header.column.getCanSort() ? (
                <SortColumnHeader
                  direction={header.column.getIsSorted()}
                  label={flexRender(header.column.columnDef.header, header.getContext())}
                  onClick={header.column.getToggleSortingHandler()}
                />
              ) : (
                flexRender(header.column.columnDef.header, header.getContext())
              )}
              {header.column.getCanResize() && (
                <div
                  className={cn(
                    "absolute top-0 right-0 h-full w-1.5 cursor-col-resize touch-none select-none hover:bg-primary/40",
                    header.column.getIsResizing() && "bg-primary",
                  )}
                  onMouseDown={header.getResizeHandler()}
                  onTouchStart={header.getResizeHandler()}
                />
              )}
            </TableHead>
            );
          })}
        </TableRow>
      ))}
    </TableHeader>
  );
}

export function LibraryTableToolbar({
  grouping,
  onGroupingChange,
  groupableSelectFields,
  toggleableColumns,
  onToggleColVisibility,
  onExportCsv,
}: {
  readonly grouping: GroupingState;
  readonly onGroupingChange: (next: GroupingState) => void;
  readonly groupableSelectFields: readonly PropertyFieldDefinition[];
  readonly toggleableColumns: readonly Column<DocumentSummary, unknown>[];
  readonly onToggleColVisibility: (colId: string, nextVisible: boolean) => void;
  readonly onExportCsv: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="sticky left-0 flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">{t("library.groupByLabel")}</span>
          <OptionalSelect<string>
            ariaLabel={t("library.groupByLabel")}
            className="min-w-24 w-auto"
            emptyLabel={t("library.groupByNone")}
            onValueChange={(val) => onGroupingChange(val ? [val] : [])}
            options={[
              { value: "priority", label: t("library.groupByPriority") },
              ...groupableSelectFields.map((field) => ({
                value: field.key,
                label: field.label,
              })),
            ]}
            size="sm"
            value={grouping[0] ?? null}
          />
        </div>
        <Popover>
          <PopoverTrigger
            render={
              <Button size="xs" type="button" variant="outline">
                <Columns3Icon className="size-3.5" />
                <span>{t("library.columnsVisibilityButton")}</span>
              </Button>
            }
          />
          <PopoverPopup align="start" className="w-52" viewportClassName="p-2.5">
            <div className="flex flex-col gap-1.5">
              {toggleableColumns.map((col) => {
                const label =
                  typeof col.columnDef.header === "string" ? col.columnDef.header : col.id;
                return (
                  <label
                    className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                    key={col.id}
                  >
                    <Checkbox
                      checked={col.getIsVisible()}
                      onCheckedChange={(checked) =>
                        onToggleColVisibility(col.id, Boolean(checked))
                      }
                    />
                    <span className="truncate">{label}</span>
                  </label>
                );
              })}
            </div>
          </PopoverPopup>
        </Popover>
      </div>
      <Button onClick={onExportCsv} size="xs" type="button" variant="outline">
        <DownloadIcon className="size-3.5" />
        <span>{t("library.exportCsvButton")}</span>
      </Button>
    </div>
  );
}

export function LibraryGroupedTableRow({
  row,
  virtualIndex,
  visibleColumnsCount,
  dynamicFields,
  numericFields,
  measureElement,
}: {
  readonly row: Row<DocumentSummary>;
  readonly virtualIndex: number;
  readonly visibleColumnsCount: number;
  readonly dynamicFields: readonly PropertyFieldDefinition[];
  readonly numericFields: readonly PropertyFieldDefinition[];
  readonly measureElement: (el: HTMLTableRowElement | null) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const groupFieldDef = dynamicFields.find((f) => f.key === (row.groupingColumnId ?? ""));
  const groupValStr = formatPropertyScalar(row.groupingValue);
  const groupOpt = groupFieldDef?.options.find((o) => o.value === groupValStr);

  return (
    <TableRow
      className="h-9 cursor-pointer bg-muted/40 hover:bg-muted/65"
      data-index={virtualIndex}
      onClick={row.getToggleExpandedHandler()}
      ref={measureElement}
    >
      <TableCell colSpan={visibleColumnsCount}>
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-foreground">
          {row.getIsExpanded() ? (
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRightIcon className="size-3.5 text-muted-foreground" />
          )}
          {groupOpt ? (
            <PropertyOptionPill color={groupOpt.color} label={groupOpt.label} />
          ) : (
            <span>{groupValStr || t("board.unassignedColumn")}</span>
          )}
          <Badge size="sm" variant="secondary">
            {t("library.colCountStat", { count: row.subRows.length })}
          </Badge>
          {numericFields.map((numField) => {
            const { sum, count } = sumNumericField(
              row.subRows,
              (subRow) => subRow.original.properties?.[numField.key],
            );
            if (count === 0) return null;
            return (
              <span
                className="font-mono text-[11px] font-normal text-muted-foreground tabular-nums"
                key={numField.key}
              >
                {numField.label}: {sum}
              </span>
            );
          })}
        </div>
      </TableCell>
    </TableRow>
  );
}

export function LibraryTableFooter({
  visibleColumns,
  totalCount,
  numericSums,
}: {
  readonly visibleColumns: readonly Column<DocumentSummary, unknown>[];
  readonly totalCount: number;
  readonly numericSums: ReadonlyMap<string, number>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <TableFooter>
      <TableRow>
        {visibleColumns.map((col, idx) => {
          if (idx === 1) {
            return (
              <TableCell className="text-xs text-muted-foreground" key={col.id}>
                {t("library.colCountStat", { count: totalCount })}
              </TableCell>
            );
          }
          const numSum = numericSums.get(col.id);
          if (numSum !== undefined) {
            return (
              <TableCell className="font-mono text-xs text-foreground tabular-nums" key={col.id}>
                {t("library.colSumStat", { sum: numSum })}
              </TableCell>
            );
          }
          return <TableCell key={col.id} />;
        })}
      </TableRow>
    </TableFooter>
  );
}
