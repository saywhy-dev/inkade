import type { DocumentId } from "@inkade/core";
import { cn, INKADE_MEDIA_QUERIES } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMediaQuery } from "usehooks-ts";
import { useAncestorScrollMetrics, useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { LibraryGridCard } from "./components/LibraryGridCard.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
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

export function LibraryGridMode({
  state,
  scrollViewportRef,
  scrollToDocIdRef,
}: LibraryGridModeProps): React.ReactElement {
  const {
    isLgUp,
    isCompact,
    canvasWidth,
    displayOptions,
    filteredDocs,
    spaceById,
    bindingsByDocId,
    selectedDocIds,
    activeCursorDocId,
    kindLabels,
    itemRefs,
    toggleDocSelection,
    togglePinMutation,
    handleOpenStudioDoc,
    handleSplitFromStudio,
  } = state;

  const isSmUp = useMediaQuery(INKADE_MEDIA_QUERIES.sm);
  const isXlUp = useMediaQuery(INKADE_MEDIA_QUERIES.xl);
  const is2XlUp = useMediaQuery(INKADE_MEDIA_QUERIES["2xl"]);

  const columnCount = is2XlUp && canvasWidth === "fluid" ? 4 : isXlUp ? 3 : isSmUp ? 2 : 1;

  const rows = useMemo(() => {
    const chunked: Array<readonly (typeof filteredDocs)[number][]> = [];
    for (let i = 0; i < filteredDocs.length; i += columnCount) {
      chunked.push(filteredDocs.slice(i, i + columnCount));
    }
    return chunked;
  }, [columnCount, filteredDocs]);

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
      if (idx >= 0) {
        virtualizer.scrollToIndex(Math.floor(idx / columnCount), { align: "auto" });
      } else {
        itemRefs.current.get(docId)?.scrollIntoView({ block: "nearest" });
      }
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
          <div
            className={cn(
              "absolute top-0 left-0 grid w-full gap-3",
              GRID_COLUMN_CLASS[columnCount] ?? "grid-cols-1",
            )}
            data-index={virtualRow.index}
            key={virtualRow.key}
            ref={virtualizer.measureElement}
            style={{
              transform: `translateY(${virtualRow.start - scrollMargin}px)`,
            }}
          >
            {rowDocs.map((doc) => {
              const isBulkSelected = selectedDocIds.has(doc.id);
              const card = presentLibraryCard({
                doc,
                space: spaceById.get(doc.spaceId),
                bindings: bindingsByDocId.get(doc.id),
                isBulkSelected,
                isActiveCursor: activeCursorDocId === doc.id,
              });
              return (
                <LibraryGridCard
                  card={card}
                  displayOptions={displayOptions}
                  hasAnyBulkSelected={hasAnyBulkSelected}
                  isBulkSelected={isBulkSelected}
                  isCompact={isCompact}
                  isLgUp={isLgUp}
                  key={doc.id}
                  kindLabel={kindLabels[doc.kind]}
                  onOpen={handleOpenStudioDoc}
                  onSplit={handleSplitFromStudio}
                  onTogglePin={(docId, pinned) => togglePinMutation.mutate({ docId, pinned })}
                  onToggleSelection={toggleDocSelection}
                  registerRef={registerCardRef}
                />
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
