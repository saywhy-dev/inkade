import type {
  DocumentId,
  DocumentSummary,
  PropertyFieldDefinition,
  Space,
  SpaceId,
  TaskPriority,
} from "@inkade/core";
import { useInkadeLocale } from "@inkade/i18n";
import type { CellContext, ColumnDef } from "@tanstack/react-table";
import type React from "react";
import { useCallback, useMemo } from "react";
import { roundToTwoDecimals } from "../../shared/formatters.ts";
import { useAppNavigation } from "../../shell/navigation.ts";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  buildBaseColumns,
  buildTrailingColumns,
  LibraryTableMetaBox,
  readLibraryTableMeta,
} from "./builtin-columns.tsx";
import { SchemaInlineCellEditor } from "./cells.tsx";
import type { LibraryTagChange } from "./tag-cell.tsx";
import { PROPERTY_FIELD_STRATEGIES } from "./property-field-strategies.ts";

class SchemaColumnMetaBox {
  constructor(readonly field: PropertyFieldDefinition) {}
}

function SchemaPropertyTableCell({
  row,
  column,
  table,
}: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const tableMeta = readLibraryTableMeta(table.options.meta);
  const colMeta = column.columnDef.meta;
  if (!tableMeta || !(colMeta instanceof SchemaColumnMetaBox)) return null;
  const field = colMeta.field;
  return (
    <SchemaInlineCellEditor
      doc={row.original}
      field={field}
      onSaveValue={(nextValue) => tableMeta.onSaveProperty(row.original, field.key, nextValue)}
      readOnly={tableMeta.state.isReadOnly}
    />
  );
}

function SchemaPropertyAggregatedCell({
  column,
  getValue,
  table,
}: CellContext<DocumentSummary, unknown>): React.ReactElement | null {
  const tableMeta = readLibraryTableMeta(table.options.meta);
  const colMeta = column.columnDef.meta;
  if (!tableMeta || !(colMeta instanceof SchemaColumnMetaBox)) return null;
  const strategy = PROPERTY_FIELD_STRATEGIES[colMeta.field.type];
  const val = getValue();
  if (strategy.supportsNumericSummary && typeof val === "number") {
    return (
      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
        {tableMeta.t("library.colSumStat", { sum: roundToTwoDecimals(val) })}
      </span>
    );
  }
  return null;
}

function buildSchemaColumns({
  dynamicFields,
}: {
  readonly dynamicFields: readonly PropertyFieldDefinition[];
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
      meta: new SchemaColumnMetaBox(field),
      cell: SchemaPropertyTableCell,
      aggregatedCell: SchemaPropertyAggregatedCell,
    };
  });
}

/** Stable `table.options.meta` wrapper keeping callbacks & reactive cell data fresh without rebuilding columns. */
export function useLibraryTableMeta({
  state,
  schemaPriorityField,
  allVisibleSelected,
}: {
  readonly state: LibraryWorkspaceState;
  readonly schemaPriorityField: PropertyFieldDefinition | null;
  readonly allVisibleSelected: boolean;
}): LibraryTableMetaBox {
  const { locale } = useInkadeLocale();
  const navigation = useAppNavigation();
  const mutateTags = state.quickUpdateTagsMutation.mutate;
  const isTagsPending = state.quickUpdateTagsMutation.isPending;
  const mutateProperties = state.quickUpdatePropertiesMutation.mutate;
  const mutateMoveSpace = state.quickMoveSpaceMutation.mutate;
  const mutatePriority = state.quickUpdatePriorityMutation.mutate;
  const isPriorityPending = state.quickUpdatePriorityMutation.isPending;
  const mutatePin = state.togglePinMutation.mutate;
  const handleOpenStudioDoc = state.handleOpenStudioDoc;

  const handleUpdateTags = useCallback(
    (docId: DocumentId, change: LibraryTagChange) => {
      // Add/remove intent: the mutation rebases it on the freshest tag list, so adding
      // `alpha` then `beta` from the same popover keeps both.
      mutateTags({ docId, ...change });
    },
    [mutateTags],
  );
  const handleSaveProperty = useCallback(
    (doc: DocumentSummary, fieldKey: string, nextValue: unknown) => {
      // Key-scoped change: the mutation rebases it on the freshest cached snapshot, so a second
      // cell edit in the same round-trip cannot revert the first one.
      mutateProperties({
        docId: doc.id,
        changes: { [fieldKey]: nextValue === "" ? null : nextValue },
      });
    },
    [mutateProperties],
  );
  const onMoveSpace = useCallback(
    (docId: DocumentId, spaceId: SpaceId) => mutateMoveSpace({ docId, spaceId }),
    [mutateMoveSpace],
  );
  const onSelectPriority = useCallback(
    (doc: DocumentSummary, priority: TaskPriority) => mutatePriority({ doc, priority }),
    [mutatePriority],
  );
  const onOpenDoc = useCallback(
    (doc: DocumentSummary) => handleOpenStudioDoc(doc),
    [handleOpenStudioDoc],
  );
  const onSidePeek = useCallback(
    (doc: DocumentSummary) => navigation.openSidePeek(doc.id),
    [navigation],
  );
  const onTogglePin = useCallback(
    (doc: DocumentSummary) => mutatePin({ docId: doc.id, pinned: !doc.pinned }),
    [mutatePin],
  );

  return useMemo(
    () =>
      new LibraryTableMetaBox({
        state,
        t: state.t,
        locale,
        allVisibleSelected,
        schemaPriorityField,
        isTagsPending,
        isPriorityPending,
        onMoveSpace,
        onSelectPriority,
        onOpenDoc,
        onSidePeek,
        onTogglePin,
        onSaveProperty: handleSaveProperty,
        handleUpdateTags,
      }),
    [
      allVisibleSelected,
      handleSaveProperty,
      handleUpdateTags,
      isPriorityPending,
      isTagsPending,
      locale,
      onMoveSpace,
      onOpenDoc,
      onSidePeek,
      onSelectPriority,
      onTogglePin,
      schemaPriorityField,
      state,
    ],
  );
}

/** Builds memoized TanStack Table columns; never depends on volatile mutation objects or selection state. */
export function useLibraryTableColumns({
  t,
  spaceById,
  dynamicFields,
  schemaPriorityField,
}: {
  readonly t: LibraryWorkspaceState["t"];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly dynamicFields: readonly PropertyFieldDefinition[];
  readonly schemaPriorityField: PropertyFieldDefinition | null;
}): ColumnDef<DocumentSummary>[] {
  return useMemo<ColumnDef<DocumentSummary>[]>(
    () => [
      ...buildBaseColumns({ t, spaceById, schemaPriorityField }),
      ...buildSchemaColumns({ dynamicFields }),
      ...buildTrailingColumns({ t }),
    ],
    [dynamicFields, schemaPriorityField, spaceById, t],
  );
}
