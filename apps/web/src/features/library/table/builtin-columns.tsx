import {
  formatRelativeTime,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type TaskPriority,
} from "@inkade/core";
import type { InkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, DocumentKindIcon } from "@inkade/ui";
import type { CellContext, ColumnDef, HeaderContext } from "@tanstack/react-table";
import type React from "react";
import { useShiftClickCapture } from "../../../lib/selection-range.ts";
import { formatTimestamp } from "../../shell/dates.ts";
import { summarizeDocAde } from "../document-presenters.ts";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { SchemaInlineCellEditor } from "./cells.tsx";
import { InlineTagEditorCell, type LibraryTagChange } from "./tag-cell.tsx";
import { BUILTIN_COLUMN_IDS } from "./column-registry.ts";
import {
  PriorityCellEditor,
  PropertiesBadgeCell,
  RowActionsCell,
  SpaceMenuCell,
  TitleCell,
} from "./row-cells.tsx";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export interface LibraryTableMeta {
  readonly state: LibraryWorkspaceState;
  readonly t: TranslateFn;
  readonly locale: InkadeLocale;
  readonly allVisibleSelected: boolean;
  readonly schemaPriorityField: PropertyFieldDefinition | null;
  readonly isTagsPending: boolean;
  readonly isPriorityPending: boolean;
  readonly onMoveSpace: (docId: DocumentId, spaceId: SpaceId) => void;
  readonly onSelectPriority: (doc: DocumentSummary, priority: TaskPriority) => void;
  readonly onSidePeek: (doc: DocumentSummary) => void;
  readonly onTogglePin: (doc: DocumentSummary) => void;
  readonly onSaveProperty: (doc: DocumentSummary, fieldKey: string, nextValue: unknown) => void;
  readonly handleUpdateTags: (docId: DocumentId, change: LibraryTagChange) => void;
}

/**
 * Type-safe box stored in `table.options.meta` so module-level cell/header components stay
 * referentially identical across column/row updates without React unmounting cell state.
 */
export class LibraryTableMetaBox {
  constructor(readonly current: LibraryTableMeta) {}
}

export function readLibraryTableMeta(meta: unknown): LibraryTableMeta | null {
  return meta instanceof LibraryTableMetaBox ? meta.current : null;
}

function SelectAllHeader({ table }: HeaderContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return (
    <div className="flex w-full items-center justify-center">
      <Checkbox
        aria-label={meta.t("library.selectAllVisible")}
        checked={meta.allVisibleSelected}
        onCheckedChange={meta.state.toggleSelectAllVisible}
      />
    </div>
  );
}

function SelectRowCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  const shiftClick = useShiftClickCapture();
  if (!meta) return null;
  return (
    <div
      className="flex w-full items-center justify-center"
      onClick={(e) => e.stopPropagation()}
      onClickCapture={shiftClick.onClickCapture}
    >
      <Checkbox
        aria-label={meta.t("library.selectItemAria", { title: row.original.title })}
        checked={meta.state.selectedDocIds.has(row.original.id)}
        onCheckedChange={() => {
          const shiftKey = shiftClick.consumeShiftKey();
          meta.state.toggleDocSelection(
            row.original.id,
            shiftKey,
            shiftKey
              ? table
                  .getRowModel()
                  .rows.filter((r) => !r.getIsGrouped())
                  .map((r) => r.original)
              : undefined,
          );
        }}
      />
    </div>
  );
}

function TitleTableCell({ row }: CellContext<DocumentSummary, unknown>): React.ReactElement {
  return <TitleCell doc={row.original} />;
}

function KindTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <DocumentKindIcon kind={row.original.kind} size="xs" />
      <span>{meta.state.kindLabels[row.original.kind]}</span>
    </span>
  );
}

function SpaceTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return (
    <SpaceMenuCell
      activeSpaces={meta.state.activeSpaces}
      doc={row.original}
      isReadOnly={meta.state.isReadOnly}
      onMoveSpace={meta.onMoveSpace}
      space={meta.state.spaceById.get(row.original.spaceId)}
    />
  );
}

function PriorityTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  const doc = row.original;
  const priorityField = meta.schemaPriorityField;
  if (priorityField) {
    return (
      <SchemaInlineCellEditor
        doc={doc}
        field={priorityField}
        onSaveValue={(nextValue) => meta.onSaveProperty(doc, priorityField.key, nextValue)}
        readOnly={meta.state.isReadOnly}
      />
    );
  }
  return (
    <PriorityCellEditor
      doc={doc}
      isPending={meta.isPriorityPending}
      isReadOnly={meta.state.isReadOnly}
      onOpenChange={(nextOpen) => meta.state.setOpenPriorityEditorDocId(nextOpen ? doc.id : null)}
      onSelectPriority={(priority) => meta.onSelectPriority(doc, priority)}
      open={meta.state.openPriorityEditorDocId === doc.id}
    />
  );
}

function PropertiesTableCell({ row }: CellContext<DocumentSummary, unknown>): React.ReactElement {
  return <PropertiesBadgeCell doc={row.original} />;
}

function TagsTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return (
    <InlineTagEditorCell
      allWorkspaceTags={meta.state.allWorkspaceTags}
      doc={row.original}
      isPending={meta.isTagsPending}
      isReadOnly={meta.state.isReadOnly}
      onChangeTags={meta.handleUpdateTags}
    />
  );
}

function AdeTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  const adeSummary = summarizeDocAde(meta.state.bindingsByDocId.get(row.original.id));
  return adeSummary ? (
    <DocAdeBadge summary={adeSummary} />
  ) : (
    <span className="text-muted-foreground">—</span>
  );
}

function formatUpdatedAtDisplay(iso: string, locale: InkadeLocale): string {
  const relative = formatRelativeTime(iso, { locale });
  const parsedMs = Date.parse(iso);
  if (!Number.isFinite(parsedMs)) return relative;
  const nowMs = Date.now();
  const diffMs = Math.max(0, nowMs - parsedMs);
  if (diffMs < 60 * 60_000) return relative;
  const parsedDate = new Date(parsedMs);
  const nowDate = new Date(nowMs);
  const isSameLocalDay =
    parsedDate.getFullYear() === nowDate.getFullYear() &&
    parsedDate.getMonth() === nowDate.getMonth() &&
    parsedDate.getDate() === nowDate.getDate();
  if (isSameLocalDay) {
    return `${relative} · ${formatTimestamp(iso, { variant: "hm", locale })}`;
  }
  const diffDays = diffMs / (24 * 60 * 60_000);
  if (diffDays < 14) {
    return `${relative} · ${formatTimestamp(iso, { variant: "local-short", locale })}`;
  }
  return formatTimestamp(iso, { variant: "local-short", locale });
}

function UpdatedAtTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return (
    <span
      className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums"
      title={formatTimestamp(row.original.updatedAt, { variant: "local-full", locale: meta.locale })}
    >
      {formatUpdatedAtDisplay(row.original.updatedAt, meta.locale)}
    </span>
  );
}

function CreatedAtTableCell({ row }: CellContext<DocumentSummary, unknown>): React.ReactElement {
  return (
    <span
      className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums"
      title={row.original.createdAt}
    >
      {formatTimestamp(row.original.createdAt, { variant: "date-only" })}
    </span>
  );
}

function ActionsHeader({ table }: HeaderContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return <span className="block text-right">{meta.t("library.colActions")}</span>;
}

function ActionsTableCell({ row, table }: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const meta = readLibraryTableMeta(table.options.meta);
  if (!meta) return null;
  return (
    <RowActionsCell
      doc={row.original}
      isLgUp={meta.state.isLgUp}
      isReadOnly={meta.state.isReadOnly}
      onSidePeek={meta.onSidePeek}
      onSplit={meta.state.handleSplitFromStudio}
      onTogglePin={meta.onTogglePin}
    />
  );
}

export function buildBaseColumns({
  t,
  spaceById,
  schemaPriorityField,
}: {
  readonly t: TranslateFn;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly schemaPriorityField: PropertyFieldDefinition | null;
}): ColumnDef<DocumentSummary>[] {
  return [
    {
      id: BUILTIN_COLUMN_IDS.select,
      size: 36,
      minSize: 36,
      maxSize: 36,
      enableResizing: false,
      enableSorting: false,
      enableGrouping: false,
      header: SelectAllHeader,
      cell: SelectRowCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.title,
      accessorKey: "title",
      size: 220,
      minSize: 160,
      header: t("library.colTitle"),
      enableGrouping: false,
      cell: TitleTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.kind,
      accessorKey: "kind",
      size: 84,
      header: t("library.colKind"),
      cell: KindTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.space,
      accessorFn: (doc) => spaceById.get(doc.spaceId)?.name ?? doc.spaceId,
      size: 120,
      header: t("library.colSpace"),
      cell: SpaceTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.priority,
      accessorFn: (doc) => {
        if (schemaPriorityField) {
          const val = doc.properties?.[schemaPriorityField.key];
          return typeof val === "string" || typeof val === "number" ? String(val) : "";
        }
        return doc.properties?.["priority"] ?? "none";
      },
      size: 92,
      header: t("library.colPriority"),
      cell: PriorityTableCell,
    },
  ];
}

export function buildTrailingColumns({
  t,
}: {
  readonly t: TranslateFn;
}): ColumnDef<DocumentSummary>[] {
  return [
    {
      id: BUILTIN_COLUMN_IDS.properties,
      size: 190,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colProperties"),
      cell: PropertiesTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.tags,
      size: 198,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colTags"),
      cell: TagsTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.ade,
      size: 96,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colAde"),
      cell: AdeTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.updatedAt,
      accessorKey: "updatedAt",
      size: 140,
      enableGrouping: false,
      header: t("library.colUpdated"),
      cell: UpdatedAtTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.createdAt,
      accessorKey: "createdAt",
      size: 96,
      enableGrouping: false,
      header: t("library.colCreated"),
      cell: CreatedAtTableCell,
    },
    {
      id: BUILTIN_COLUMN_IDS.actions,
      size: 104,
      minSize: 104,
      maxSize: 104,
      enableResizing: false,
      enableSorting: false,
      enableGrouping: false,
      header: ActionsHeader,
      cell: ActionsTableCell,
    },
  ];
}
