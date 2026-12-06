import { type DocumentId, type DocumentSummary, TASK_PRIORITIES } from "@inkade/core";
import {
  BoardTrack,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui";
import { BookmarkPlusIcon } from "@solar-icons/react/linear/bookmark-plus";
import { KanbanSquareIcon } from "@solar-icons/react/linear/kanban-square";
import type React from "react";
import { useMemo } from "react";
import { getTaskPriorityLabelKey } from "../shared/task-presenters.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  LibraryBoardColumn,
  type BoardColumnSpec,
} from "./components/LibraryBoardColumn.tsx";
import { extractDocPriority } from "./document-presenters.ts";
import { useSaveBoardViewMutation } from "./hooks/useLibraryExtrasMutations.ts";
import { PROPERTY_FIELD_STRATEGIES } from "./table/property-field-strategies.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

export function LibraryBoardMode({
  state,
}: {
  readonly state: LibraryWorkspaceState;
}): React.ReactElement {
  const {
    t,
    isReadOnly,
    filteredDocs,
    activeSchemaFields,
    allSchemaFields,
    boardGroupByField,
    setBoardGroupByField,
    spaceById,
    activeSpace,
    currentViewFilterSnapshot,
    quickUpdatePropertiesMutation,
    handleOpenStudioDoc,
  } = state;

  const saveBoardAsViewMutation = useSaveBoardViewMutation();

  const selectFields = useMemo(
    () =>
      (activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields).filter(
        (f) => PROPERTY_FIELD_STRATEGIES[f.type].isBoardGroupable,
      ),
    [activeSchemaFields, allSchemaFields],
  );

  const effectiveGroupField = useMemo(() => {
    if (
      boardGroupByField &&
      (boardGroupByField === "priority" || selectFields.some((f) => f.key === boardGroupByField))
    ) {
      return boardGroupByField;
    }
    return selectFields[0]?.key ?? "priority";
  }, [boardGroupByField, selectFields]);

  const activeFieldDef = useMemo(
    () => selectFields.find((f) => f.key === effectiveGroupField) ?? null,
    [effectiveGroupField, selectFields],
  );

  const columns = useMemo<readonly BoardColumnSpec[]>(() => {
    if (effectiveGroupField === "priority") {
      return TASK_PRIORITIES.map((p) => ({
        key: p,
        value: p,
        label: p === "none" ? t("library.priorityNone") : t(getTaskPriorityLabelKey(p, true)),
      }));
    }
    const baseOpts: BoardColumnSpec[] = (activeFieldDef?.options ?? []).map((opt) => ({
      key: opt.value,
      value: opt.value,
      label: opt.label,
      color: opt.color,
    }));
    const known = new Set(baseOpts.map((c) => c.value));
    for (const doc of filteredDocs) {
      const raw = doc.properties?.[effectiveGroupField];
      if (typeof raw === "string" && raw.trim() && !known.has(raw)) {
        known.add(raw);
        baseOpts.push({ key: raw, value: raw, label: raw });
      }
    }
    baseOpts.push({ key: "unassigned", value: null, label: t("board.unassignedColumn") });
    return baseOpts;
  }, [activeFieldDef, effectiveGroupField, filteredDocs, t]);

  const docsByColumn = useMemo(() => {
    const map = new Map<string | null, DocumentSummary[]>();
    for (const col of columns) {
      map.set(col.value, []);
    }
    for (const doc of filteredDocs) {
      if (effectiveGroupField === "priority") {
        map.get(extractDocPriority(doc))?.push(doc);
      } else {
        const raw = doc.properties?.[effectiveGroupField];
        const bucket = typeof raw === "string" && raw.trim() && map.has(raw) ? raw : null;
        map.get(bucket)?.push(doc);
      }
    }
    return map;
  }, [columns, effectiveGroupField, filteredDocs]);

  const handleMoveDoc = (
    docId: DocumentId,
    targetBucket: string | null,
    targetLabel: string,
  ): void => {
    const doc = filteredDocs.find((d) => d.id === docId);
    if (!doc) return;
    const nextProps: Record<string, unknown> = { ...(doc.properties ?? {}) };
    if (effectiveGroupField === "priority") {
      if (targetBucket === "none" || targetBucket === null) {
        delete nextProps["priority"];
      } else {
        nextProps["priority"] = targetBucket;
      }
    } else if (targetBucket === null) {
      delete nextProps[effectiveGroupField];
    } else {
      nextProps[effectiveGroupField] = targetBucket;
    }

    quickUpdatePropertiesMutation.mutate(
      {
        docId,
        properties: Object.keys(nextProps).length > 0 ? nextProps : null,
      },
      {
        onSuccess: () => {
          inkadeNotifier.success(
            t("board.movedCardToast", { title: doc.title, column: targetLabel }),
          );
        },
      },
    );
  };

  const cardSchemaFields = useMemo(
    () =>
      (activeSchemaFields.length > 0 ? activeSchemaFields : allSchemaFields).filter(
        (f) => f.showInCard,
      ),
    [activeSchemaFields, allSchemaFields],
  );

  if (filteredDocs.length === 0) {
    return (
      <Empty className="border-border/70">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <KanbanSquareIcon />
          </EmptyMedia>
          <EmptyTitle>{t("library.emptyTitle")}</EmptyTitle>
          <EmptyDescription>{t("library.emptyDesc")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden pb-3"
      data-testid="library-board-mode"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {t("board.groupByFieldLabel")}
          </span>
          <Select<string>
            onValueChange={(val) => {
              if (val) setBoardGroupByField(val);
            }}
            value={effectiveGroupField}
          >
            <SelectTrigger className="w-44" size="sm">
              <SelectValue>
                {effectiveGroupField === "priority"
                  ? t("library.groupByPriority")
                  : (activeFieldDef?.label ?? effectiveGroupField)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="priority">{t("library.groupByPriority")}</SelectItem>
              {selectFields.map((field) => (
                <SelectItem key={field.key} value={field.key}>
                  {field.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>

          {selectFields.length === 0 && (
            <span className="text-[11px] text-muted-foreground">
              {activeSpace ? t("board.noSelectFieldDesc") : t("board.noSelectFieldNoSpaceDesc")}
            </span>
          )}
        </div>

        {!isReadOnly && (
          <Button
            loading={saveBoardAsViewMutation.isPending}
            onClick={() =>
              saveBoardAsViewMutation.mutate({
                groupLabel: activeFieldDef?.label ?? t("library.groupByPriority"),
                groupByField: effectiveGroupField,
                filter: {
                  ...currentViewFilterSnapshot,
                  ...(activeSpace ? { spaceId: activeSpace.id } : {}),
                  viewMode: "board",
                },
              })
            }
            size="xs"
            type="button"
            variant="outline"
          >
            <BookmarkPlusIcon className="size-3.5" />
            <span>{t("board.saveAsViewButton")}</span>
          </Button>
        )}
      </div>

      <BoardTrack>
        {columns.map((column) => (
          <LibraryBoardColumn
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
    </div>
  );
}
