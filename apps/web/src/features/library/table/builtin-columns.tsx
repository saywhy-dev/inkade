import {
  formatRelativeTime,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import type { InkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, DocumentKindIcon } from "@inkade/ui";
import type { ColumnDef } from "@tanstack/react-table";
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

export function buildBaseColumns({
  t,
  state,
  allVisibleSelected,
  schemaPriorityField,
  onSaveProperty,
}: {
  readonly t: TranslateFn;
  readonly state: LibraryWorkspaceState;
  readonly allVisibleSelected: boolean;
  readonly schemaPriorityField: PropertyFieldDefinition | null;
  readonly onSaveProperty: (doc: DocumentSummary, fieldKey: string, nextValue: unknown) => void;
}): ColumnDef<DocumentSummary>[] {
  return [
    {
      id: BUILTIN_COLUMN_IDS.select,
      size: 36,
      enableResizing: false,
      enableSorting: false,
      enableGrouping: false,
      header: () => (
        <Checkbox
          aria-label={t("library.selectAllVisible")}
          checked={allVisibleSelected}
          onCheckedChange={state.toggleSelectAllVisible}
        />
      ),
      cell: ({ row }) => (
        <div onClick={(e) => e.stopPropagation()}>
          <Checkbox
            aria-label={t("library.selectItemAria", { title: row.original.title })}
            checked={state.selectedDocIds.has(row.original.id)}
            onCheckedChange={() => state.toggleDocSelection(row.original.id)}
          />
        </div>
      ),
    },
    {
      id: BUILTIN_COLUMN_IDS.title,
      accessorKey: "title",
      size: 220,
      minSize: 160,
      header: t("library.colTitle"),
      enableGrouping: false,
      cell: ({ row }) => <TitleCell doc={row.original} />,
    },
    {
      id: BUILTIN_COLUMN_IDS.kind,
      accessorKey: "kind",
      size: 84,
      header: t("library.colKind"),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <DocumentKindIcon kind={row.original.kind} size="xs" />
          <span>{state.kindLabels[row.original.kind]}</span>
        </span>
      ),
    },
    {
      id: BUILTIN_COLUMN_IDS.space,
      accessorFn: (doc) => state.spaceById.get(doc.spaceId)?.name ?? doc.spaceId,
      size: 120,
      header: t("library.colSpace"),
      cell: ({ row }) => (
        <SpaceMenuCell
          activeSpaces={state.activeSpaces}
          doc={row.original}
          isReadOnly={state.isReadOnly}
          onMoveSpace={(docId, spaceId) => state.quickMoveSpaceMutation.mutate({ docId, spaceId })}
          space={state.spaceById.get(row.original.spaceId)}
        />
      ),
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
      cell: ({ row }) => {
        const doc = row.original;
        if (schemaPriorityField) {
          return (
            <SchemaInlineCellEditor
              doc={doc}
              field={schemaPriorityField}
              onSaveValue={(nextValue) => onSaveProperty(doc, schemaPriorityField.key, nextValue)}
              readOnly={state.isReadOnly}
            />
          );
        }
        return (
          <PriorityCellEditor
            doc={doc}
            isPending={state.quickUpdatePriorityMutation.isPending}
            isReadOnly={state.isReadOnly}
            onOpenChange={(nextOpen) => state.setOpenPriorityEditorDocId(nextOpen ? doc.id : null)}
            onSelectPriority={(priority) =>
              state.quickUpdatePriorityMutation.mutate({ doc, priority })
            }
            open={state.openPriorityEditorDocId === doc.id}
          />
        );
      },
    },
  ];
}

export function buildTrailingColumns({
  t,
  locale,
  state,
  handleUpdateTags,
}: {
  readonly t: TranslateFn;
  readonly locale: InkadeLocale;
  readonly state: LibraryWorkspaceState;
  readonly handleUpdateTags: (docId: DocumentId, change: LibraryTagChange) => void;
}): ColumnDef<DocumentSummary>[] {
  return [
    {
      id: BUILTIN_COLUMN_IDS.properties,
      size: 190,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colProperties"),
      cell: ({ row }) => <PropertiesBadgeCell doc={row.original} />,
    },
    {
      id: BUILTIN_COLUMN_IDS.tags,
      size: 165,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colTags"),
      cell: ({ row }) => (
        <InlineTagEditorCell
          allWorkspaceTags={state.allWorkspaceTags}
          doc={row.original}
          isPending={state.quickUpdateTagsMutation.isPending}
          isReadOnly={state.isReadOnly}
          onChangeTags={handleUpdateTags}
        />
      ),
    },
    {
      id: BUILTIN_COLUMN_IDS.ade,
      size: 96,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colAde"),
      cell: ({ row }) => {
        const adeSummary = summarizeDocAde(state.bindingsByDocId.get(row.original.id));
        return adeSummary ? (
          <DocAdeBadge summary={adeSummary} />
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      id: BUILTIN_COLUMN_IDS.updatedAt,
      accessorKey: "updatedAt",
      size: 96,
      enableGrouping: false,
      header: t("library.colUpdated"),
      cell: ({ row }) => (
        <span
          className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums"
          title={row.original.updatedAt}
        >
          {formatRelativeTime(row.original.updatedAt, { locale })}
        </span>
      ),
    },
    {
      id: BUILTIN_COLUMN_IDS.createdAt,
      accessorKey: "createdAt",
      size: 96,
      enableGrouping: false,
      header: t("library.colCreated"),
      cell: ({ row }) => (
        <span
          className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums"
          title={row.original.createdAt}
        >
          {formatTimestamp(row.original.createdAt, { variant: "date-only" })}
        </span>
      ),
    },
    {
      id: BUILTIN_COLUMN_IDS.actions,
      size: 116,
      enableResizing: false,
      enableSorting: false,
      enableGrouping: false,
      header: () => <span className="block text-right">{t("library.colActions")}</span>,
      cell: ({ row }) => (
        <RowActionsCell
          doc={row.original}
          isLgUp={state.isLgUp}
          isReadOnly={state.isReadOnly}
          onOpen={(doc) => state.handleOpenStudioDoc(doc)}
          onSplit={state.handleSplitFromStudio}
          onTogglePin={(doc) =>
            state.togglePinMutation.mutate({ docId: doc.id, pinned: !doc.pinned })
          }
        />
      ),
    },
  ];
}
