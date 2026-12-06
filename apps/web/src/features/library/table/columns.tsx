import type { DocumentId, DocumentSummary, PropertyFieldDefinition } from "@inkade/core";
import { useInkadeLocale, type useInkadeTranslation } from "@inkade/i18n";
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useMemo } from "react";
import { roundToTwoDecimals } from "../../shared/formatters.ts";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { buildBaseColumns, buildTrailingColumns } from "./builtin-columns.tsx";
import { SchemaInlineCellEditor } from "./cells.tsx";
import { PROPERTY_FIELD_STRATEGIES } from "./property-field-strategies.ts";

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
  return dynamicFields.map((field) => {
    const strategy = PROPERTY_FIELD_STRATEGIES[field.type];
    return {
      id: field.key,
      accessorFn: (doc) => {
        const val = doc.properties?.[field.key];
        if (val === undefined || val === null) return "";
        return Array.isArray(val) ? val.join(", ") : val;
      },
      aggregationFn: strategy.aggregationFn,
      size: strategy.defaultColumnSize,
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
        if (strategy.supportsNumericSummary && typeof val === "number") {
          return (
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {t("library.colSumStat", { sum: roundToTwoDecimals(val) })}
            </span>
          );
        }
        return null;
      },
    };
  });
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
