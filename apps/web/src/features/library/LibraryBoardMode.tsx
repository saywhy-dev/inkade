import {
  type DocumentId,
  type PropertyFieldDefinition,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  BoardTrack,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { KanbanIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useSaveBoardViewMutation } from "./hooks/useLibraryExtrasMutations.ts";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import { LibraryBoardToolbar } from "./components/LibraryBoardToolbar.tsx";
import { LibraryBoardColumn } from "./components/LibraryBoardColumn.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import {
  buildBoardColumns,
  buildMovedDocPropertyChange,
  groupDocsByBoardColumn,
  resolveBoardGroupField,
} from "./library-board-columns.ts";
import { PROPERTY_FIELD_STRATEGIES } from "./table/property-field-strategies.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

function LibraryBoardEmptyState(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <Empty className="border-border/70">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <KanbanIcon />
        </EmptyMedia>
        <EmptyTitle>{t("library.emptyTitle")}</EmptyTitle>
        <EmptyDescription>{t("library.emptyDesc")}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Group-by candidates, the resolved group field, its definition, columns and their buckets. */
function useLibraryBoardGrouping(state: LibraryWorkspaceState) {
  const { activeSchemaFields, allSchemaFields, boardGroupByField, filteredDocs, t } = state;
  const baseFields = activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields;
  const selectFields = useMemo(
    () => baseFields.filter((f) => PROPERTY_FIELD_STRATEGIES[f.type].isBoardGroupable),
    [baseFields],
  );
  const effectiveGroupField = useMemo(
    () => resolveBoardGroupField(boardGroupByField, selectFields),
    [boardGroupByField, selectFields],
  );
  const activeFieldDef = useMemo(
    () => selectFields.find((f) => f.key === effectiveGroupField) ?? null,
    [effectiveGroupField, selectFields],
  );
  const columns = useMemo(
    () => buildBoardColumns(effectiveGroupField, activeFieldDef, filteredDocs, t),
    [activeFieldDef, effectiveGroupField, filteredDocs, t],
  );
  const docsByColumn = useMemo(
    () => groupDocsByBoardColumn(columns, filteredDocs, effectiveGroupField),
    [columns, effectiveGroupField, filteredDocs],
  );
  const cardSchemaFields = useMemo(() => baseFields.filter((f) => f.showInCard), [baseFields]);
  return { selectFields, effectiveGroupField, activeFieldDef, columns, docsByColumn, cardSchemaFields };
}

function useLibraryBoardMoveHandler(state: LibraryWorkspaceState, effectiveGroupField: string) {
  const { filteredDocs, quickUpdatePropertiesMutation, t } = state;
  return (docId: DocumentId, targetBucket: string | null, targetLabel: string): void => {
    const doc = filteredDocs.find((d) => d.id === docId);
    if (!doc) return;
    quickUpdatePropertiesMutation.mutate(
      { docId, changes: buildMovedDocPropertyChange(effectiveGroupField, targetBucket) },
      {
        onSuccess: () =>
          inkadeNotifier.success(t("board.movedCardToast", { title: doc.title, column: targetLabel })),
      },
    );
  };
}

function buildSaveBoardViewInput(
  state: LibraryWorkspaceState,
  effectiveGroupField: string,
  activeFieldDef: PropertyFieldDefinition | null,
  activeSpace: Space | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
  return {
    groupLabel: activeFieldDef?.label ?? t("library.groupByPriority"),
    groupByField: effectiveGroupField,
    filter: {
      ...state.currentViewFilterSnapshot,
      ...(activeSpace ? { spaceId: activeSpace.id } : {}),
      viewMode: "board" as const,
    },
  };
}

export function LibraryBoardMode({
  state,
}: {
  readonly state: LibraryWorkspaceState;
}): React.ReactElement {
  const { t, isReadOnly, filteredDocs, spaceById, activeSpace, setBoardGroupByField, handleOpenStudioDoc } =
    state;
  const saveBoardAsViewMutation = useSaveBoardViewMutation();
  const rowActions = useLibraryDocRowActions(state);
  const grouping = useLibraryBoardGrouping(state);
  const { effectiveGroupField, activeFieldDef, columns, docsByColumn, cardSchemaFields } = grouping;
  const handleMoveDoc = useLibraryBoardMoveHandler(state, effectiveGroupField);

  if (filteredDocs.length === 0) return <LibraryBoardEmptyState />;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden pb-3"
      data-testid="library-board-mode"
    >
      <LibraryBoardToolbar
        activeFieldDef={activeFieldDef}
        activeSpace={activeSpace}
        effectiveGroupField={effectiveGroupField}
        isReadOnly={isReadOnly}
        onChangeGroupField={setBoardGroupByField}
        onSaveAsView={() =>
          saveBoardAsViewMutation.mutate(
            buildSaveBoardViewInput(state, effectiveGroupField, activeFieldDef, activeSpace, t),
          )
        }
        savingView={saveBoardAsViewMutation.isPending}
        selectFields={grouping.selectFields}
      />

      <BoardTrack>
        {columns.map((column) => (
          <LibraryBoardColumn
            buildMenuItems={rowActions.buildMenuItems}
            cardSchemaFields={cardSchemaFields}
            column={column}
            docs={docsByColumn.get(column.value) ?? []}
            groupFieldKey={effectiveGroupField}
            key={column.value === null ? "unassigned-bucket" : `val:${column.value}`}
            onMoveDoc={handleMoveDoc}
            onOpenDoc={handleOpenStudioDoc}
            readOnly={isReadOnly}
            spaceById={spaceById}
          />
        ))}
      </BoardTrack>
      <LibraryTagEditDialog {...rowActions.tagEditorProps} />
    </div>
  );
}
