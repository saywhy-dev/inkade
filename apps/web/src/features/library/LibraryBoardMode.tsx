import { asSpaceId, DOCUMENT_KINDS, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  BoardTrack,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  InlineCallout,
} from "@inkade/ui";
import { FilePlusIcon, FolderKanbanIcon, KanbanIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { bindPragmaticEdgeAutoScroll } from "../shared/pragmatic-dnd.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import { LibraryBoardColumn } from "./components/LibraryBoardColumn.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import {
  BOARD_GROUP_SPACE_FIELD,
  buildBoardColumns,
  buildMovedDocPropertyChange,
  computeLibraryBoardGroupSelection,
  groupDocsByBoardColumn,
  isBoardGroupingEmpty,
} from "./library-board-columns.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

function LibraryBoardEmptyState({
  hasExtraFilters,
  isReadOnly,
  onResetFilters,
  onCreateArticle,
}: {
  readonly hasExtraFilters: boolean;
  readonly isReadOnly: boolean;
  readonly onResetFilters: () => void;
  readonly onCreateArticle: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  let action: React.ReactElement | null = null;
  if (hasExtraFilters) {
    action = (
      <Button
        data-testid="library-board-empty-clear-filters"
        onClick={onResetFilters}
        size="sm"
        type="button"
        variant="outline"
      >
        {t("library.clearFilters")}
      </Button>
    );
  } else if (!isReadOnly && onCreateArticle) {
    action = (
      <Button
        data-testid="library-board-empty-create"
        onClick={onCreateArticle}
        size="sm"
        type="button"
        variant="default"
      >
        <FilePlusIcon className="size-3.5" />
        <span>{t("library.createArticle")}</span>
      </Button>
    );
  }
  return (
    <Empty className="border-border/70 py-12" surface="dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <KanbanIcon />
        </EmptyMedia>
        <EmptyTitle>
          {hasExtraFilters ? t("library.emptyTitle") : t("library.emptyWorkspaceTitle")}
        </EmptyTitle>
        <EmptyDescription>
          {hasExtraFilters ? t("library.emptyDesc") : t("library.emptyWorkspaceDesc")}
        </EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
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
  const { selectFields, effectiveGroupField, activeFieldDef } = useMemo(
    () =>
      computeLibraryBoardGroupSelection({
        activeSchemaFields,
        allSchemaFields,
        boardGroupByField,
        hasActiveSpace: Boolean(activeSpace),
      }),
    [activeSchemaFields, activeSpace, allSchemaFields, boardGroupByField],
  );
  const baseFields = activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields;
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
      quickMoveSpaceMutation.mutate(
        { docId, spaceId: asSpaceId(targetBucket) },
        {
          onSuccess: () =>
            inkadeNotifier.info(t("library.boardCrossSpaceWarning", { space: targetLabel })),
        },
      );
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

export function LibraryBoardMode({
  state,
}: {
  readonly state: LibraryWorkspaceState;
}): React.ReactElement {
  const {
    t,
    isReadOnly,
    isCompact,
    displayOptions,
    bindingsByDocId,
    filteredDocs,
    spaceById,
    setBoardGroupByField,
    handleOpenStudioDoc,
    itemRefs,
  } = state;
  const registerCardRef = useCallback(
    (docId: DocumentId, el: HTMLElement | null) => {
      if (el) itemRefs.current.set(docId, el);
      else itemRefs.current.delete(docId);
    },
    [itemRefs],
  );
  const trackRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    return bindPragmaticEdgeAutoScroll({
      element: el,
      axis: "x",
      canMonitor: ({ sourceData }) => sourceData["type"] === "library-board-card",
    });
  }, []);
  const rowActions = useLibraryDocRowActions(state);
  const grouping = useLibraryBoardGrouping(state);
  const {
    effectiveGroupField,
    columns,
    docsByColumn,
    cardSchemaFields,
    isEmptyGrouping,
  } = grouping;
  const handleMoveDoc = useLibraryBoardMoveHandler(state, effectiveGroupField);

  if (filteredDocs.length === 0) {
    const createArticle = state.navigation.openNewDocument
      ? () =>
          state.navigation.openNewDocument?.({
            spaceId: state.activeSpace?.id,
            kind:
              state.activeSpace?.defaultKind === DOCUMENT_KINDS.byKey.Outline
                ? DOCUMENT_KINDS.byKey.Outline
                : DOCUMENT_KINDS.byKey.Article,
          })
      : undefined;
    return (
      <LibraryBoardEmptyState
        hasExtraFilters={state.hasExtraFilters}
        isReadOnly={isReadOnly}
        onCreateArticle={createArticle}
        onResetFilters={state.handleResetFilters}
      />
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden pb-3"
      data-testid="library-board-mode"
    >
      {isEmptyGrouping ? (
        <InlineCallout
          actions={
            <div className="flex shrink-0 items-center gap-1.5">
              {state.hasExtraFilters ? (
                <Button
                  data-testid="library-board-clear-filters"
                  onClick={state.handleResetFilters}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {t("library.clearFilters")}
                </Button>
              ) : null}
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
          }
          className="shrink-0 justify-between"
          testId="library-board-empty-group-banner"
          tone="neutral"
        >
          <span className="text-muted-foreground">{t("library.boardEmptySwitchToSpace")}</span>
        </InlineCallout>
      ) : null}

      <BoardTrack trackRef={trackRef}>
        {columns.map((column) => (
          <LibraryBoardColumn
            bindingsByDocId={bindingsByDocId}
            buildMenuItems={rowActions.buildMenuItems}
            cardSchemaFields={cardSchemaFields}
            column={column}
            displayOptions={displayOptions}
            docs={docsByColumn.get(column.value) ?? []}
            groupFieldKey={effectiveGroupField}
            isCompact={isCompact}
            key={column.value === null ? "unassigned-bucket" : `val:${column.value}`}
            onMoveDoc={handleMoveDoc}
            onOpenDoc={handleOpenStudioDoc}
            readOnly={isReadOnly}
            registerRef={registerCardRef}
            spaceById={spaceById}
          />
        ))}
      </BoardTrack>
      <LibraryTagEditDialog {...rowActions.tagEditorProps} />
    </div>
  );
}
