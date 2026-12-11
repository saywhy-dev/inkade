import {
  asDocumentId,
  formatPropertyScalar,
  type DocumentId,
  type DocumentSummary,
  type PropertyFieldDefinition,
  type PropertyOptionColor,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  BoardLane,
  cn,
  DocumentKindIcon,
  getPropertyOptionColorStyle,
  PropertyOptionPill,
  SpaceIcon,
  TagList,
} from "@inkade/ui";
import { PinIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { bindPragmaticDraggable, bindPragmaticDropTarget } from "../../shared/pragmatic-dnd.ts";
import { EntityContextMenu, type EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import { getTaskPriorityLabelKey, getTaskPriorityStyle } from "../../shared/task-presenters.ts";
import { extractDocPriority, presentLibraryExcerpt } from "../document-presenters.ts";

export interface BoardColumnSpec {
  readonly key: string;
  readonly value: string | null;
  readonly label: string;
  readonly color?: PropertyOptionColor | undefined;
  readonly spaceColor?: string | null | undefined;
  readonly spaceIcon?: string | null | undefined;
}

function renderCardSchemaProperty(
  doc: DocumentSummary,
  field: PropertyFieldDefinition,
): React.ReactElement | null {
  const val = doc.properties?.[field.key];
  if (val === undefined || val === null || val === "") return null;
  if (field.type === "select" && typeof val === "string") {
    const opt = field.options.find((o) => o.value === val);
    return <PropertyOptionPill color={opt?.color} key={field.key} label={opt?.label ?? val} />;
  }
  return (
    <Badge key={field.key} size="sm" variant="outline">
      {`${field.label}: ${formatPropertyScalar(val)}`}
    </Badge>
  );
}

function DraggableBoardCard({
  doc,
  groupFieldKey,
  fromBucket,
  readOnly,
  cardSchemaFields,
  spaceColor,
  spaceIcon,
  spaceName,
  onOpen,
  contextMenuItems,
}: {
  readonly doc: DocumentSummary;
  readonly groupFieldKey: string;
  readonly fromBucket: string | null;
  readonly readOnly: boolean;
  readonly cardSchemaFields: readonly PropertyFieldDefinition[];
  readonly spaceColor?: string | null | undefined;
  readonly spaceIcon?: string | null | undefined;
  readonly spaceName?: string | undefined;
  readonly onOpen: (doc: DocumentSummary, event: React.MouseEvent<HTMLElement>) => void;
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const cardRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const docPriority = extractDocPriority(doc);
  const priorityStyle = getTaskPriorityStyle(docPriority);
  const cleanExcerpt = presentLibraryExcerpt(doc, 140);
  const hasSchemaPriority =
    cardSchemaFields.some((f) => f.key === "priority") &&
    doc.properties?.priority !== undefined &&
    doc.properties?.priority !== null &&
    doc.properties?.priority !== "";

  useEffect(() => {
    const el = cardRef.current;
    if (!el || readOnly) return;
    return bindPragmaticDraggable({
      element: el,
      getInitialData: () => ({
        type: "library-board-card",
        docId: doc.id,
        fromBucket,
      }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
  }, [doc.id, fromBucket, readOnly]);

  return (
    <EntityContextMenu items={contextMenuItems}>
    <div
      className={cn(
        "group flex cursor-pointer flex-col gap-1.5 rounded-lg border border-border/80 bg-background p-2.5 shadow-xs transition-[border-color,opacity,transform] duration-[var(--duration-quick)] hover:border-primary/45 focus-visible:outline-2 focus-visible:outline-ring",
        dragging && "opacity-45",
      )}
      data-testid={`board-card-${doc.id}`}
      onClick={(e) => onOpen(doc, e)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.currentTarget.click();
        }
      }}
      ref={cardRef}
      role="button"
      tabIndex={0}
    >
      <div className="flex items-start justify-between gap-1.5">
        <div className="flex min-w-0 flex-1 items-start gap-1.5">
          <DocumentKindIcon className="mt-0.5 shrink-0" kind={doc.kind} size="xs" />
          <span className="line-clamp-2 min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-xs font-semibold text-foreground">
            {doc.title}
          </span>
        </div>
        {doc.pinned && <PinIcon className="mt-0.5 size-3 shrink-0 text-amber-500 dark:text-warning" />}
      </div>

      {cleanExcerpt && (
        <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
          {cleanExcerpt}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-1">
        {groupFieldKey !== "priority" && docPriority !== "none" && !hasSchemaPriority && (
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
              priorityStyle.pillClass,
            )}
          >
            <span className={cn("size-1.5 rounded-full", priorityStyle.dotClass)} />
            <span>{t(getTaskPriorityLabelKey(docPriority, true))}</span>
          </span>
        )}
        {cardSchemaFields
          .filter((f) => f.key !== groupFieldKey)
          .slice(0, 3)
          .map((field) => renderCardSchemaProperty(doc, field))}
        {spaceName && (
          <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
            <SpaceIcon color={spaceColor ?? undefined} icon={spaceIcon ?? undefined} size="xs" />
            <span className="max-w-24 truncate">{spaceName}</span>
          </span>
        )}
      </div>

      {doc.tags.length > 0 && <TagList maxFallbackVisible={2} size="sm" tags={doc.tags} />}
    </div>
    </EntityContextMenu>
  );
}

export function LibraryBoardColumn({
  column,
  docs,
  groupFieldKey,
  readOnly,
  cardSchemaFields,
  spaceById,
  onMoveDoc,
  onOpenDoc,
  buildMenuItems,
}: {
  readonly column: BoardColumnSpec;
  readonly docs: readonly DocumentSummary[];
  readonly groupFieldKey: string;
  readonly readOnly: boolean;
  readonly cardSchemaFields: readonly PropertyFieldDefinition[];
  readonly spaceById: ReadonlyMap<
    DocumentSummary["spaceId"],
    Pick<Space, "name" | "color" | "icon">
  >;
  readonly onMoveDoc: (docId: DocumentId, targetBucket: string | null, targetLabel: string) => void;
  readonly onOpenDoc: (doc: DocumentSummary, event: React.MouseEvent<HTMLElement>) => void;
  readonly buildMenuItems: (doc: DocumentSummary) => readonly EntityContextMenuEntry[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colRef = useRef<HTMLElement>(null);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    const el = colRef.current;
    if (!el || readOnly) return;
    return bindPragmaticDropTarget({
      element: el,
      canDrop: ({ sourceData }) =>
        sourceData.type === "library-board-card" && sourceData.fromBucket !== column.value,
      onDragEnter: () => setDragOver(true),
      onDragLeave: () => setDragOver(false),
      onDrop: ({ sourceData }) => {
        setDragOver(false);
        const docId = typeof sourceData.docId === "string" ? asDocumentId(sourceData.docId) : null;
        if (docId) {
          onMoveDoc(docId, column.value, column.label);
        }
      },
    });
  }, [column.label, column.value, onMoveDoc, readOnly]);

  const colorStyle = column.color ? getPropertyOptionColorStyle(column.color) : null;

  return (
    <BoardLane
      count={docs.length}
      countLabel={t("board.columnCount", { count: docs.length })}
      data-testid={`board-column-${column.key}`}
      emptyLabel={t("board.emptyColumn")}
      isDragOver={dragOver}
      isEmpty={docs.length === 0}
      laneRef={colRef}
      tintClassName={colorStyle?.laneTintClass}
      title={
        column.color ? (
          <PropertyOptionPill color={column.color} label={column.label} />
        ) : column.spaceColor !== undefined || column.spaceIcon !== undefined ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <SpaceIcon
              color={column.spaceColor ?? undefined}
              icon={column.spaceIcon ?? undefined}
              size="xs"
            />
            <span className="truncate text-xs font-semibold tracking-tight text-foreground">
              {column.label}
            </span>
          </span>
        ) : (
          <span className="truncate text-xs font-semibold tracking-tight text-foreground">
            {column.label}
          </span>
        )
      }
    >
      {docs.map((doc) => {
        const sp = spaceById.get(doc.spaceId);
        return (
          <DraggableBoardCard
            cardSchemaFields={cardSchemaFields}
            contextMenuItems={buildMenuItems(doc)}
            doc={doc}
            fromBucket={column.value}
            groupFieldKey={groupFieldKey}
            key={doc.id}
            onOpen={onOpenDoc}
            readOnly={readOnly}
            spaceColor={sp?.color}
            spaceIcon={sp?.icon}
            spaceName={sp?.name}
          />
        );
      })}
    </BoardLane>
  );
}
