import {
  asDocumentId,
  formatPropertyScalar,
  PROPERTY_FIELD_TYPES,
  TASK_PRIORITIES,
  type AdeThreadBinding,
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
  DropIndicator,
  getPropertyOptionColorStyle,
  PropertyOptionPill,
  SpaceIcon,
  StatusDot,
  TagList,
} from "@inkade/ui";
import { PinIcon } from "@inkade/ui/icons";
import type React from "react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";
import {
  bindPragmaticCardDropTarget,
  bindPragmaticDraggable,
  bindPragmaticDropTarget,
  bindPragmaticEdgeAutoScroll,
  type PragmaticDropEdge,
} from "../../shared/pragmatic-dnd.ts";
import type { BuildLibraryDocMenuOptions } from "../hooks/useLibraryDocRowActions.ts";
import { EntityContextMenu, type EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import { useAppNavigation } from "../../shell/navigation.ts";
import { getTaskPriorityLabelKey, getTaskPriorityStyle } from "../../shared/task-presenters.ts";
import { extractDocPriority, presentLibraryExcerpt, summarizeDocAde } from "../document-presenters.ts";
import { DocAdeBadge } from "../LibrarySharedControls.tsx";
import type { LibraryDisplayOptions } from "../types.ts";

const CARD_SOURCE_TYPE = "library-board-card";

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
  if (field.type === PROPERTY_FIELD_TYPES.byKey.Select && typeof val === "string") {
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
  displayOptions,
  isCompact = false,
  bindings,
  spaceColor,
  spaceIcon,
  spaceName,
  onOpen,
  contextMenuItems,
  onCardEdgeChange,
  onCardDrop,
  registerRef,
}: {
  readonly doc: DocumentSummary;
  readonly groupFieldKey: string;
  readonly fromBucket: string | null;
  readonly readOnly: boolean;
  readonly cardSchemaFields: readonly PropertyFieldDefinition[];
  readonly displayOptions?:
    | Pick<LibraryDisplayOptions, "showExcerpt" | "showTags" | "showAdeBadge" | "showProperties">
    | undefined;
  readonly isCompact?: boolean | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly spaceColor?: string | null | undefined;
  readonly spaceIcon?: string | null | undefined;
  readonly spaceName?: string | undefined;
  readonly onOpen: (doc: DocumentSummary, event: React.MouseEvent<HTMLElement>) => void;
  readonly contextMenuItems: readonly EntityContextMenuEntry[];
  readonly onCardEdgeChange?: ((docId: DocumentId, edge: PragmaticDropEdge | null) => void) | undefined;
  readonly onCardDrop?:
    | ((sourceDocId: DocumentId, targetDocId: DocumentId, edge: PragmaticDropEdge) => void)
    | undefined;
  readonly registerRef?: ((docId: DocumentId, el: HTMLElement | null) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    registerRef?.(doc.id, cardRef.current);
    return () => registerRef?.(doc.id, null);
  }, [doc.id, registerRef]);
  const [dragging, setDragging] = useState(false);
  const showExcerpt = displayOptions?.showExcerpt ?? true;
  const showTags = displayOptions?.showTags ?? true;
  const showProperties = displayOptions?.showProperties ?? true;
  const showAdeBadge = displayOptions?.showAdeBadge ?? false;
  const docPriority = extractDocPriority(doc);
  const priorityStyle = getTaskPriorityStyle(docPriority);
  const cleanExcerpt = showExcerpt ? presentLibraryExcerpt(doc, 140) : "";
  const adeSummary = showAdeBadge ? summarizeDocAde(bindings) : null;
  const hasSchemaPriority =
    cardSchemaFields.some((f) => f.key === "priority") &&
    doc.properties?.priority !== undefined &&
    doc.properties?.priority !== null &&
    doc.properties?.priority !== "";
  const visibleSchemaBadges = showProperties
    ? cardSchemaFields
        .filter((f) => f.key !== groupFieldKey)
        .slice(0, 3)
        .map((field) => renderCardSchemaProperty(doc, field))
        .filter((badge): badge is React.ReactElement => badge !== null)
    : [];
  const showPriorityBadge =
    showProperties && groupFieldKey !== "priority" && docPriority !== TASK_PRIORITIES.byKey.None && !hasSchemaPriority;
  const hasMetaRow =
    showPriorityBadge || visibleSchemaBadges.length > 0 || Boolean(spaceName) || Boolean(adeSummary);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || readOnly) return;
    const cleanDrag = bindPragmaticDraggable({
      element: el,
      getInitialData: () => ({ type: CARD_SOURCE_TYPE, docId: doc.id, fromBucket }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    });
    const cleanDrop = onCardDrop
      ? bindPragmaticCardDropTarget({
          element: el,
          sourceType: CARD_SOURCE_TYPE,
          canDrop: ({ sourceData }) => sourceData["fromBucket"] !== fromBucket,
          onEdgeChange: onCardEdgeChange
            ? (edge) => onCardEdgeChange(doc.id, edge)
            : undefined,
          onDrop: ({ sourceData, edge }) => {
            const sourceId = sourceData["docId"];
            if (typeof sourceId === "string" && sourceId.trim().length > 0) {
              onCardDrop(asDocumentId(sourceId), doc.id, edge);
            }
          },
        })
      : undefined;
    return () => {
      cleanDrag();
      cleanDrop?.();
    };
  }, [doc.id, fromBucket, readOnly, onCardEdgeChange, onCardDrop]);

  return (
    <EntityContextMenu items={contextMenuItems}>
    <div
      className={cn(
        "group flex cursor-pointer flex-col rounded-lg border border-border/80 bg-background shadow-xs transition-[border-color,opacity,transform] duration-[var(--duration-quick)] hover:border-primary/45 focus-visible:outline-2 focus-visible:outline-ring",
        isCompact ? "gap-1 p-2" : "gap-1.5 p-2.5",
        dragging && "border-dashed border-primary/55 bg-muted/20 [&>*]:invisible",
      )}
      data-density={isCompact ? "compact" : "comfortable"}
      data-doc-id={doc.id}
      data-testid={`board-card-${doc.id}`}
      onClick={(e) => onOpen(doc, e)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || isImeReactKeyEvent(e)) return;
        if (e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          navigation.openSidePeek(doc.id);
          return;
        }
        if (e.key === "Enter") {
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
        <p
          className={cn(
            "text-[11px] text-muted-foreground",
            isCompact ? "line-clamp-1 leading-snug" : "line-clamp-2 leading-relaxed",
          )}
        >
          {cleanExcerpt}
        </p>
      )}

      {hasMetaRow ? (
        <div className="flex flex-wrap items-center gap-1">
          {showPriorityBadge && (
            <Badge className={priorityStyle.pillClass} size="sm" variant="outline">
              <StatusDot className={priorityStyle.dotClass} size="xs" />
              <span>{t(getTaskPriorityLabelKey(docPriority, true))}</span>
            </Badge>
          )}
          {visibleSchemaBadges}
          {spaceName && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <SpaceIcon color={spaceColor ?? undefined} icon={spaceIcon ?? undefined} size="xs" />
              <span className="max-w-24 truncate">{spaceName}</span>
            </span>
          )}
          {adeSummary && <DocAdeBadge summary={adeSummary} />}
        </div>
      ) : null}

      {showTags && doc.tags.length > 0 && <TagList maxFallbackVisible={2} size="sm" tags={doc.tags} />}
    </div>
    </EntityContextMenu>
  );
}

function useColumnDropZone(
  elementRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  onDrop: (sourceData: Record<string, unknown>) => void,
  onActiveChange: (active: boolean) => void,
): void {
  useEffect(() => {
    const el = elementRef.current;
    if (!el || !enabled) return;
    return bindPragmaticDropTarget({
      element: el,
      canDrop: ({ sourceData }) => sourceData["type"] === CARD_SOURCE_TYPE,
      onDragEnter: () => onActiveChange(true),
      onDragLeave: () => onActiveChange(false),
      onDrop: ({ sourceData }) => {
        onActiveChange(false);
        onDrop(sourceData);
      },
    });
  }, [elementRef, enabled, onDrop, onActiveChange]);
}

export function LibraryBoardColumn({
  column,
  docs,
  groupFieldKey,
  readOnly,
  cardSchemaFields,
  displayOptions,
  isCompact = false,
  bindingsByDocId,
  spaceById,
  onMoveDoc,
  onOpenDoc,
  buildMenuItems,
  registerRef,
}: {
  readonly column: BoardColumnSpec;
  readonly docs: readonly DocumentSummary[];
  readonly groupFieldKey: string;
  readonly readOnly: boolean;
  readonly cardSchemaFields: readonly PropertyFieldDefinition[];
  readonly displayOptions?:
    | Pick<LibraryDisplayOptions, "showExcerpt" | "showTags" | "showAdeBadge" | "showProperties">
    | undefined;
  readonly isCompact?: boolean | undefined;
  readonly bindingsByDocId?: ReadonlyMap<DocumentId, readonly AdeThreadBinding[]> | undefined;
  readonly spaceById: ReadonlyMap<
    DocumentSummary["spaceId"],
    Pick<Space, "name" | "color" | "icon">
  >;
  readonly onMoveDoc: (docId: DocumentId, targetBucket: string | null, targetLabel: string) => void;
  readonly onOpenDoc: (doc: DocumentSummary, event: React.MouseEvent<HTMLElement>) => void;
  readonly buildMenuItems: (
    doc: DocumentSummary,
    options?: BuildLibraryDocMenuOptions,
  ) => readonly EntityContextMenuEntry[];
  readonly registerRef?: ((docId: DocumentId, el: HTMLElement | null) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const tailRef = useRef<HTMLDivElement>(null);
  const [dropHint, setDropHint] = useState<{ readonly docId: DocumentId; readonly edge: PragmaticDropEdge } | null>(null);
  const [tailActive, setTailActive] = useState(false);
  const [emptyActive, setEmptyActive] = useState(false);
  const droppable = !readOnly;

  const handleCardEdgeChange = useCallback((docId: DocumentId, edge: PragmaticDropEdge | null) => {
    setDropHint((prev) => {
      if (edge === null) return prev?.docId === docId ? null : prev;
      if (prev?.docId === docId && prev.edge === edge) return prev;
      return { docId, edge };
    });
  }, []);

  const handleCardDrop = useCallback(
    (sourceDocId: DocumentId) => {
      setDropHint(null);
      // Documents have no persisted sibling ordering field; the closest-edge line
      // is visual guidance for the cross-column move, not a fabricated order write.
      onMoveDoc(sourceDocId, column.value, column.label);
    },
    [column.label, column.value, onMoveDoc],
  );

  const handleZoneDrop = useCallback(
    (sourceData: Record<string, unknown>) => {
      setTailActive(false);
      setEmptyActive(false);
      if (sourceData["fromBucket"] === column.value) return;
      const docId = sourceData["docId"];
      if (typeof docId === "string" && docId.trim().length > 0) {
        onMoveDoc(asDocumentId(docId), column.value, column.label);
      }
    },
    [column.label, column.value, onMoveDoc],
  );

  const setTailState = useCallback((active: boolean) => setTailActive(active), []);
  const setEmptyState = useCallback((active: boolean) => setEmptyActive(active), []);

  useColumnDropZone(tailRef, droppable && docs.length > 0, handleZoneDrop, setTailState);
  useColumnDropZone(emptyRef, droppable && docs.length === 0, handleZoneDrop, setEmptyState);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !droppable) return;
    return bindPragmaticEdgeAutoScroll({
      element: el,
      axis: "y",
      canMonitor: ({ sourceData }) => sourceData["type"] === CARD_SOURCE_TYPE,
    });
  }, [droppable]);

  const colorStyle = column.color ? getPropertyOptionColorStyle(column.color) : null;

  const columnTitleNode = column.color ? (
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
  );

  return (
    <BoardLane
      bodyClassName={isCompact ? "gap-1.5 p-1.5" : undefined}
      bodyRef={bodyRef} count={docs.length} countLabel={t("board.columnCount", { count: docs.length })}
      data-testid={`board-column-${column.key}`} emptyRef={emptyRef}
      emptyLabel={emptyActive ? <DropIndicator placement="standalone" /> : t("board.emptyColumn")}
      isDragOver={emptyActive} isEmpty={docs.length === 0} laneRef={colRef}
      tintClassName={colorStyle?.laneTintClass}
      title={
        readOnly ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {columnTitleNode}
            <Badge
              data-testid={`board-column-readonly-${column.key}`}
              size="sm"
              variant="outline"
            >
              {t("library.boardReadOnlyBadge")}
            </Badge>
          </span>
        ) : (
          columnTitleNode
        )
      }
    >
      {docs.map((doc) => {
        const sp = spaceById.get(doc.spaceId);
        return (
          <Fragment key={doc.id}>
            {dropHint?.docId === doc.id && dropHint.edge === "top" ? <DropIndicator placement="standalone" /> : null}
            <DraggableBoardCard
              bindings={bindingsByDocId?.get(doc.id)}
              cardSchemaFields={cardSchemaFields}
              contextMenuItems={buildMenuItems(doc, { canOpenEnterShortcut: true })}
              displayOptions={displayOptions}
              doc={doc}
              fromBucket={column.value}
              groupFieldKey={groupFieldKey}
              isCompact={isCompact}
              onCardDrop={droppable ? handleCardDrop : undefined}
              onCardEdgeChange={droppable ? handleCardEdgeChange : undefined}
              onOpen={onOpenDoc}
              readOnly={readOnly}
              registerRef={registerRef}
              spaceColor={sp?.color}
              spaceIcon={sp?.icon}
              spaceName={sp?.name}
            />
            {dropHint?.docId === doc.id && dropHint.edge === "bottom" ? <DropIndicator placement="standalone" /> : null}
          </Fragment>
        );
      })}
      <div className="min-h-8 flex-1" data-board-column-tail ref={tailRef}>
        {tailActive && docs.length > 0 ? <DropIndicator placement="standalone" /> : null}
      </div>
    </BoardLane>
  );
}
