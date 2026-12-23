import {
  WORKSPACE_CANVAS_WIDTHS,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { cn, INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useAncestorScrollMetrics, useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { LibraryGridCard } from "./components/LibraryGridCard.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

const GRID_COLUMN_CLASS: Readonly<Record<number, string>> = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
};

export interface LibraryGridModeProps {
  readonly state: LibraryWorkspaceState;
  readonly scrollViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}

function chunkDocumentsIntoRows(
  docs: readonly DocumentSummary[],
  columnCount: number,
): readonly (readonly DocumentSummary[])[] {
  const chunked: Array<readonly DocumentSummary[]> = [];
  for (let i = 0; i < docs.length; i += columnCount) {
    chunked.push(docs.slice(i, i + columnCount));
  }
  return chunked;
}

function LibraryGridVirtualRow({
  rowDocs,
  virtualIndex,
  translateY,
  columnCount,
  hasAnyBulkSelected,
  measureElement,
  registerCardRef,
  state,
  buildMenuItems,
}: {
  readonly rowDocs: readonly DocumentSummary[];
  readonly virtualIndex: number;
  readonly translateY: number;
  readonly columnCount: number;
  readonly hasAnyBulkSelected: boolean;
  readonly measureElement: (el: HTMLDivElement | null) => void;
  readonly registerCardRef: (docId: DocumentId, el: HTMLElement | null) => void;
  readonly state: LibraryWorkspaceState;
  readonly buildMenuItems: ReturnType<typeof useLibraryDocRowActions>["buildMenuItems"];
}): React.ReactElement {
  return (
    <div
      className={cn(
        "absolute top-0 left-0 grid w-full gap-3",
        GRID_COLUMN_CLASS[columnCount] ?? "grid-cols-1",
      )}
      data-index={virtualIndex}
      ref={measureElement}
      style={{ transform: `translateY(${translateY}px)` }}
    >
      {rowDocs.map((doc) => {
        const isBulkSelected = state.selectedDocIds.has(doc.id);
        const card = presentLibraryCard({
          doc,
          space: state.spaceById.get(doc.spaceId),
          bindings: state.bindingsByDocId.get(doc.id),
          isBulkSelected,
          isActiveCursor: state.activeCursorDocId === doc.id,
        });
        return (
          <LibraryGridCard
            card={card}
            contextMenuItems={buildMenuItems(doc, { canOpenEnterShortcut: true })}
            displayOptions={state.displayOptions}
            hasAnyBulkSelected={hasAnyBulkSelected}
            isBulkSelected={isBulkSelected}
            isCompact={state.isCompact}
            isLgUp={state.isLgUp}
            key={doc.id}
            kindLabel={state.kindLabels[doc.kind]}
            onOpen={state.handleOpenStudioDoc}
            onSplit={state.handleSplitFromStudio}
            onTogglePin={(docId, pinned) => state.togglePinMutation.mutate({ docId, pinned })}
            onToggleSelection={state.toggleDocSelection}
            registerRef={registerCardRef}
          />
        );
      })}
    </div>
  );
}

export function LibraryGridMode({
  state,
  scrollViewportRef,
  scrollToDocIdRef,
}: LibraryGridModeProps): React.ReactElement {
  const { isCompact, canvasWidth, filteredDocs, selectedDocIds, itemRefs } = state;
  const rowActions = useLibraryDocRowActions(state);
  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const isXlUp = useMediaQuery(INKADE_MEDIA_QUERIES.xl);
  const is2XlUp = useMediaQuery(INKADE_MEDIA_QUERIES["2xl"]);

  let columnCount = 1;
  if (is2XlUp && canvasWidth === WORKSPACE_CANVAS_WIDTHS.byKey.Fluid) columnCount = 4;
  else if (isXlUp) columnCount = 3;
  else if (isSmUp) columnCount = 2;

  const rows = useMemo(
    () => chunkDocumentsIntoRows(filteredDocs, columnCount),
    [columnCount, filteredDocs],
  );
  const gridWrapperRef = useRef<HTMLDivElement>(null);
  const { scrollElement, scrollMargin } = useAncestorScrollMetrics(gridWrapperRef, columnCount);

  const virtualizer = useListVirtualizer<HTMLElement, HTMLDivElement>({
    count: rows.length,
    getScrollElement: () => scrollViewportRef.current ?? scrollElement,
    estimateSize: () => (isCompact ? 185 : 225),
    overscan: 4,
    gap: 12,
    scrollMargin,
    getItemKey: (rowIndex) => rows[rowIndex]?.map((d) => d.id).join(":") ?? rowIndex,
  });

  useEffect(() => {
    scrollToDocIdRef.current = (docId: DocumentId) => {
      const idx = filteredDocs.findIndex((d) => d.id === docId);
      if (idx >= 0) virtualizer.scrollToIndex(Math.floor(idx / columnCount), { align: "auto" });
      else itemRefs.current.get(docId)?.scrollIntoView({ block: "nearest" });
    };
    return () => {
      scrollToDocIdRef.current = null;
    };
  }, [columnCount, filteredDocs, itemRefs, scrollToDocIdRef, virtualizer]);

  const registerCardRef = useCallback(
    (docId: DocumentId, el: HTMLElement | null) => {
      if (el) itemRefs.current.set(docId, el);
      else itemRefs.current.delete(docId);
    },
    [itemRefs],
  );

  const virtualRows = virtualizer.getVirtualItems();
  const hasAnyBulkSelected = selectedDocIds.size > 0;

  return (
    <>
    <div
      className="relative w-full"
      data-testid="library-grid-virtual"
      ref={gridWrapperRef}
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      {virtualRows.map((virtualRow) => {
        const rowDocs = rows[virtualRow.index];
        if (!rowDocs) return null;
        return (
          <LibraryGridVirtualRow
            buildMenuItems={rowActions.buildMenuItems}
            columnCount={columnCount}
            hasAnyBulkSelected={hasAnyBulkSelected}
            key={virtualRow.key}
            measureElement={virtualizer.measureElement}
            registerCardRef={registerCardRef}
            rowDocs={rowDocs}
            state={state}
            translateY={virtualRow.start - scrollMargin}
            virtualIndex={virtualRow.index}
          />
        );
      })}
    </div>
    <LibraryTagEditDialog {...rowActions.tagEditorProps} />
    </>
  );
}
