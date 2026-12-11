import {
  asSpaceId,
  type DocumentId,
  type PropertyFieldDefinition,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  BoardTrack,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { FolderKanbanIcon, KanbanIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useSaveBoardViewMutation } from "./hooks/useLibraryExtrasMutations.ts";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import { LibraryBoardToolbar } from "./components/LibraryBoardToolbar.tsx";
import { LibraryBoardColumn } from "./components/LibraryBoardColumn.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import {
  BOARD_GROUP_SPACE_FIELD,
  buildBoardColumns,
  buildMovedDocPropertyChange,
  groupDocsByBoardColumn,
  isBoardGroupingEmpty,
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
  const {
    activeSchemaFields,
    allSchemaFields,
    activeSpace,
    boardGroupByField,
    filteredDocs,
    spaces,
    t,
  } = state;
  const baseFields = activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields;
  const selectFields = useMemo(
    () => baseFields.filter((f) => PROPERTY_FIELD_STRATEGIES[f.type].isBoardGroupable),
    [baseFields],
  );
  const effectiveGroupField = useMemo(
    () =>
      resolveBoardGroupField(boardGroupByField, selectFields, {
        preferSpaceFallback: !activeSpace,
      }),
    [activeSpace, boardGroupByField, selectFields],
  );
  const activeFieldDef = useMemo(
    () => selectFields.find((f) => f.key === effectiveGroupField) ?? null,
    [effectiveGroupField, selectFields],
  );
  const columns = useMemo(
    () => buildBoardColumns(effectiveGroupField, activeFieldDef, filteredDocs, t, spaces),
    [activeFieldDef, effectiveGroupField, filteredDocs, spaces, t],
  );
  const docsByColumn = useMemo(
    () => groupDocsByBoardColumn(columns, filteredDocs, effectiveGroupField),
    [columns, effectiveGroupField, filteredDocs],
  );
  const cardSchemaFields = useMemo(() => baseFields.filter((f) => f.showInCard), [baseFields]);
  const isEmptyGrouping = useMemo(
    () => isBoardGroupingEmpty(columns, docsByColumn, effectiveGroupField),
    [columns, docsByColumn, effectiveGroupField],
  );
  return {
    selectFields,
    effectiveGroupField,
    activeFieldDef,
    columns,
    docsByColumn,
    cardSchemaFields,
    isEmptyGrouping,
  };
}

function useLibraryBoardMoveHandler(state: LibraryWorkspaceState, effectiveGroupField: string) {
  const { filteredDocs, quickMoveSpaceMutation, quickUpdatePropertiesMutation, t } = state;
  return (docId: DocumentId, targetBucket: string | null, targetLabel: string): void => {
    const doc = filteredDocs.find((d) => d.id === docId);
    if (!doc) return;
    if (effectiveGroupField === BOARD_GROUP_SPACE_FIELD) {
      if (!targetBucket || doc.spaceId === targetBucket) return;
      quickMoveSpaceMutation.mutate({ docId, spaceId: asSpaceId(targetBucket) });
      return;
    }
    quickUpdatePropertiesMutation.mutate(
      { docId, changes: buildMovedDocPropertyChange(effectiveGroupField, targetBucket) },
      {
        onSuccess: () =>
          inkadeNotifier.success(t("board.movedCardToast", { title: doc.title, column: targetLabel })),
      },
    );
  };
}

function resolveSaveBoardGroupLabel(
  effectiveGroupField: string,
  activeFieldDef: PropertyFieldDefinition | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (effectiveGroupField === BOARD_GROUP_SPACE_FIELD) return t("library.boardGroupBySpace");
  return activeFieldDef?.label ?? t("library.groupByPriority");
}

function buildSaveBoardViewInput(
  state: LibraryWorkspaceState,
  effectiveGroupField: string,
  activeFieldDef: PropertyFieldDefinition | null,
  activeSpace: Space | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
) {
  return {
    groupLabel: resolveSaveBoardGroupLabel(effectiveGroupField, activeFieldDef, t),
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
  const {
    effectiveGroupField,
    activeFieldDef,
    columns,
    docsByColumn,
    cardSchemaFields,
    isEmptyGrouping,
  } = grouping;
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

      {isEmptyGrouping ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 px-3 py-2 text-xs"
          data-testid="library-board-empty-group-banner"
        >
          <span className="text-muted-foreground">{t("library.boardEmptySwitchToSpace")}</span>
          <Button
            data-testid="library-board-switch-to-space"
            onClick={() => setBoardGroupByField(BOARD_GROUP_SPACE_FIELD)}
            size="xs"
            type="button"
            variant="outline"
          >
            <FolderKanbanIcon className="size-3.5" />
            <span>{t("library.boardGroupBySpace")}</span>
          </Button>
        </div>
      ) : null}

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
