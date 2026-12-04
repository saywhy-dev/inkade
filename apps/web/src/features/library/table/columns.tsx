import {
  formatRelativeTime,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
} from "@inkade/core";
import { type InkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Checkbox, DocumentKindIcon } from "@inkade/ui";
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useMemo } from "react";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
import { extractDocPriority, summarizeDocAde } from "../types.ts";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { InlineTagEditorCell, SchemaInlineCellEditor } from "./cells.tsx";
import {
  PriorityCellEditor,
  PropertiesBadgeCell,
  RowActionsCell,
  SpaceMenuCell,
  TitleCell,
} from "./row-cells.tsx";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

function buildUpdatedPropertyPayload(
  doc: DocumentSummary,
  fieldKey: string,
  nextValue: unknown,
): Record<string, unknown> | null {
  const nextProps: Record<string, unknown> = { ...(doc.properties ?? {}) };
  if (nextValue === undefined || nextValue === null || nextValue === "") {
    delete nextProps[fieldKey];
  } else {
    nextProps[fieldKey] = nextValue;
  }
  return Object.keys(nextProps).length > 0 ? nextProps : null;
}

function buildBaseColumns({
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
      id: "__select__",
      size: 38,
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
      id: "title",
      accessorKey: "title",
      size: 260,
      minSize: 160,
      header: t("library.colTitle"),
      enableGrouping: false,
      cell: ({ row }) => <TitleCell doc={row.original} />,
    },
    {
      id: "kind",
      accessorKey: "kind",
      size: 96,
      header: t("library.colKind"),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <DocumentKindIcon kind={row.original.kind} size="xs" />
          <span>{state.kindLabels[row.original.kind]}</span>
        </span>
      ),
    },
    {
      id: "space",
      accessorFn: (doc) => state.spaceById.get(doc.spaceId)?.name ?? doc.spaceId,
      size: 136,
      header: t("library.colSpace"),
      cell: ({ row }) => (
        <SpaceMenuCell
          activeSpaces={state.activeSpaces}
          doc={row.original}
          onMoveSpace={(docId, spaceId) => state.quickMoveSpaceMutation.mutate({ docId, spaceId })}
          space={state.spaceById.get(row.original.spaceId)}
        />
      ),
    },
    {
      id: "priority",
      accessorFn: (doc) => {
        if (schemaPriorityField) {
          const val = doc.properties?.[schemaPriorityField.key];
          return typeof val === "string" || typeof val === "number" ? String(val) : "";
        }
        return extractDocPriority(doc);
      },
      size: 96,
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

function buildSchemaColumns({
  t,
  dynamicFields,
  isReadOnly,
  onSaveProperty,
}: {
  readonly t: TranslateFn;
  readonly dynamicFields: readonly PropertyFieldDefinition[];
  readonly isReadOnly: boolean;
  readonly onSaveProperty: (doc: DocumentSummary, fieldKey: string, nextValue: unknown) => void;
}): ColumnDef<DocumentSummary>[] {
  return dynamicFields.map((field) => ({
    id: field.key,
    accessorFn: (doc) => {
      const val = doc.properties?.[field.key];
      if (val === undefined || val === null) return "";
      return Array.isArray(val) ? val.join(", ") : val;
    },
    aggregationFn: field.type === "number" ? "sum" : "count",
    size: field.type === "number" ? 110 : field.type === "checkbox" ? 88 : 150,
    header: field.label,
    cell: ({ row }) => (
      <SchemaInlineCellEditor
        doc={row.original}
        field={field}
        onSaveValue={(nextValue) => onSaveProperty(row.original, field.key, nextValue)}
        readOnly={isReadOnly}
      />
    ),
    aggregatedCell: ({ getValue }) => {
      const val = getValue();
      if (field.type === "number" && typeof val === "number") {
        return (
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {t("library.colSumStat", { sum: Number(val.toFixed(2)) })}
          </span>
        );
      }
      return null;
    },
  }));
}

function buildTrailingColumns({
  t,
  locale,
  state,
  handleUpdateTags,
}: {
  readonly t: TranslateFn;
  readonly locale: InkadeLocale;
  readonly state: LibraryWorkspaceState;
  readonly handleUpdateTags: (docId: DocumentId, tags: readonly string[]) => void;
}): ColumnDef<DocumentSummary>[] {
  return [
    {
      id: "properties",
      size: 190,
      enableSorting: false,
      enableGrouping: false,
      header: t("library.colProperties"),
      cell: ({ row }) => <PropertiesBadgeCell doc={row.original} />,
    },
    {
      id: "tags",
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
          onUpdateTags={handleUpdateTags}
        />
      ),
    },
    {
      id: "ade",
      size: 110,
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
      id: "updatedAt",
      accessorKey: "updatedAt",
      size: 110,
      enableGrouping: false,
      header: t("library.colUpdated"),
      cell: ({ row }) => (
        <span
          className="font-mono text-xs text-muted-foreground tabular-nums"
          title={row.original.updatedAt}
        >
          {formatRelativeTime(row.original.updatedAt, { locale })}
        </span>
      ),
    },
    {
      id: "createdAt",
      accessorKey: "createdAt",
      size: 105,
      enableGrouping: false,
      header: t("library.colCreated"),
      cell: ({ row }) => (
        <span
          className="font-mono text-xs text-muted-foreground tabular-nums"
          title={row.original.createdAt}
        >
          {row.original.createdAt.slice(0, 10)}
        </span>
      ),
    },
    {
      id: "__actions__",
      size: 120,
      enableResizing: false,
      enableSorting: false,
      enableGrouping: false,
      header: () => <span className="block text-right">{t("library.colActions")}</span>,
      cell: ({ row }) => (
        <RowActionsCell
          doc={row.original}
          isLgUp={state.isLgUp}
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

/** Builds memoized TanStack Table columns; includes reactive `locale` for relative timestamps. */
export function useLibraryTableColumns({
  state,
  dynamicFields,
  schemaPriorityField,
  allVisibleSelected,
}: {
  readonly state: LibraryWorkspaceState;
  readonly dynamicFields: readonly PropertyFieldDefinition[];
  readonly schemaPriorityField: PropertyFieldDefinition | null;
  readonly allVisibleSelected: boolean;
}): ColumnDef<DocumentSummary>[] {
  const { locale } = useInkadeLocale();
  const mutateTags = state.quickUpdateTagsMutation.mutate;
  const handleUpdateTags = useCallback(
    (docId: DocumentId, tags: readonly string[]) => {
      mutateTags({ docId, tags: [...tags] });
    },
    [mutateTags],
  );
  const mutateProperties = state.quickUpdatePropertiesMutation.mutate;
  const handleSaveProperty = useCallback(
    (doc: DocumentSummary, fieldKey: string, nextValue: unknown) => {
      mutateProperties({
        docId: doc.id,
        properties: buildUpdatedPropertyPayload(doc, fieldKey, nextValue),
      });
    },
    [mutateProperties],
  );

  return useMemo<ColumnDef<DocumentSummary>[]>(
    () => [
      ...buildBaseColumns({
        t: state.t,
        state,
        allVisibleSelected,
        schemaPriorityField,
        onSaveProperty: handleSaveProperty,
      }),
      ...buildSchemaColumns({
        t: state.t,
        dynamicFields,
        isReadOnly: state.isReadOnly,
        onSaveProperty: handleSaveProperty,
      }),
      ...buildTrailingColumns({ t: state.t, locale, state, handleUpdateTags }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `state` is read via explicit reactive fields to keep inline tag typing isolated
    [
      state.activeSpaces,
      allVisibleSelected,
      state.allWorkspaceTags,
      state.bindingsByDocId,
      dynamicFields,
      state.handleOpenStudioDoc,
      handleSaveProperty,
      state.handleSplitFromStudio,
      handleUpdateTags,
      state.isLgUp,
      state.isReadOnly,
      state.quickUpdateTagsMutation.isPending,
      state.kindLabels,
      locale,
      state.openPriorityEditorDocId,
      state.quickMoveSpaceMutation,
      state.quickUpdatePriorityMutation,
      state.quickUpdatePropertiesMutation,
      schemaPriorityField,
      state.selectedDocIds,
      state.setOpenPriorityEditorDocId,
      state.spaceById,
      state.t,
      state.toggleDocSelection,
      state.togglePinMutation,
      state.toggleSelectAllVisible,
    ],
  );
}
