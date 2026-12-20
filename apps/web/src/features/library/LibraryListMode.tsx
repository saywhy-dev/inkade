import type { DocumentId } from "@inkade/core";
import { cn, ScrollArea } from "@inkade/ui";
import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { MasterListBody } from "../shell/MasterListPane.tsx";
import { canResetEmptyKind, resolveEmptyKind } from "../shell/empty-state-resolver.ts";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { LibraryListSkeleton } from "../shell/ViewSkeletons.tsx";
import { LibraryInlineFilterBar } from "./components/LibraryInlineFilterBar.tsx";
import { LibraryListRowItem } from "./components/LibraryListRowItem.tsx";
import { LibraryTagEditDialog } from "./components/LibraryTagEditDialog.tsx";
import { useLibraryDocRowActions } from "./hooks/useLibraryDocRowActions.ts";
import {
  LibraryEmptyState,
  LibraryErrorState,
  LibraryPaginationBar,
} from "./components/LibraryStatusWidgets.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

export interface LibraryListModeProps {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly listScrollRef?: React.RefObject<HTMLDivElement | null> | undefined;
  readonly contentContainerClassName?: string | undefined;
  readonly scrollbarGutter?: "auto" | "stable" | undefined;
}

function LibraryListVirtualContent({
  state,
  virtualizer,
  virtualItems,
  buildMenuItems,
}: {
  readonly state: LibraryWorkspaceState;
  readonly virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement>;
  readonly virtualItems: readonly VirtualItem[];
  readonly buildMenuItems: ReturnType<typeof useLibraryDocRowActions>["buildMenuItems"];
}): React.ReactElement {
  const {
    displayOptions,
    docsQuery,
    filteredDocs,
    spaceById,
    bindingsByDocId,
    selectedDocId,
    setSelectedDocId,
    selectedDocIds,
    splitDocId,
    isCompact,
    itemRefs,
    toggleDocSelection,
    onSelectDocument,
  } = state;
  const hasAnyBulkSelected = selectedDocIds.size > 0;

  return (
    <MasterListBody className={cn("pb-6 md:pb-2", hasAnyBulkSelected && "pb-20 md:pb-20")}>
      <div
        className="relative w-full"
        data-testid="library-list-virtual"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualItems.map((virtualRow) => {
          const doc = filteredDocs[virtualRow.index];
          if (!doc) return null;
          const isBulkSelected = selectedDocIds.has(doc.id);
          const isSplitActive = splitDocId === doc.id;
          const showSplit = Boolean(displayOptions.showSplitPreview);
          const card = presentLibraryCard({
            doc,
            space: spaceById.get(doc.spaceId),
            bindings: bindingsByDocId.get(doc.id),
            isSelected: showSplit
              ? selectedDocId === doc.id
              : state.activeCursorDocId === doc.id,
            isBulkSelected,
            isSplitActive,
            excerptMaxLength: 120,
          });
          return (
            <LibraryListRowItem
              card={card}
              contextMenuItems={buildMenuItems(doc)}
              displayOptions={displayOptions}
              hasAnyBulkSelected={hasAnyBulkSelected}
              isBulkSelected={isBulkSelected}
              isCompact={isCompact}
              key={doc.id}
              onSelectRow={(event) => {
                if (event.metaKey || event.ctrlKey) {
                  event.preventDefault();
                  state.navigation.openSidePeek(doc.id);
                  return;
                }
                if (!displayOptions.showSplitPreview && !onSelectDocument) {
                  state.handleOpenStudioDoc(doc, event);
                  return;
                }
                setSelectedDocId(doc.id);
                onSelectDocument?.(doc);
              }}
              onToggleSelection={toggleDocSelection}
              rowRef={(el) => {
                virtualizer.measureElement(el);
                if (el) itemRefs.current.set(doc.id, el);
                else itemRefs.current.delete(doc.id);
              }}
              virtualIndex={virtualRow.index}
              virtualStart={virtualRow.start}
            />
          );
        })}
      </div>

      <LibraryPaginationBar
        hasNextPage={Boolean(docsQuery.hasNextPage)}
        isFetchingNextPage={docsQuery.isFetchingNextPage}
        isPending={docsQuery.isPending}
        onLoadMore={() => void docsQuery.fetchNextPage()}
        totalLoaded={filteredDocs.length}
      />
    </MasterListBody>
  );
}

export function LibraryListMode({
  state,
  scrollToDocIdRef,
  listScrollRef,
  contentContainerClassName,
  scrollbarGutter = "auto",
}: LibraryListModeProps): React.ReactElement {
  const { navigation, isCompact, docsQuery, filteredDocs, activeSpace, itemRefs, searchText, setSearchText } = state;
  const localViewportRef = useRef<HTMLDivElement>(null);
  const viewportRef = listScrollRef ?? localViewportRef;
  const [inlineFilterOpen, setInlineFilterOpen] = useState(false);
  const rowActions = useLibraryDocRowActions(state);

  const virtualizer = useListVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: filteredDocs.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => {
      const base = isCompact ? 30 : 40;
      return state.displayOptions.showExcerpt ? base + (isCompact ? 16 : 18) : base;
    },
    overscan: 10,
    gap: 2,
    getItemKey: (index) => filteredDocs[index]?.id ?? index,
  });

  useEffect(() => {
    scrollToDocIdRef.current = (docId: DocumentId) => {
      const idx = filteredDocs.findIndex((d) => d.id === docId);
      if (idx >= 0) virtualizer.scrollToIndex(idx, { align: "auto" });
      else itemRefs.current.get(docId)?.scrollIntoView({ block: "nearest" });
    };
    return () => {
      scrollToDocIdRef.current = null;
    };
  }, [filteredDocs, itemRefs, scrollToDocIdRef, virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();
  const emptyKind = resolveEmptyKind({
    hasData: filteredDocs.length > 0,
    hasFilters: state.hasExtraFilters,
    hasQuery: searchText.trim().length > 0,
  });

  return (
    <>
      <LibraryInlineFilterBar
        onChange={setSearchText}
        onOpenChange={setInlineFilterOpen}
        open={inlineFilterOpen}
        value={searchText}
      />
      <ScrollArea
        className="min-h-0 flex-1"
        lockAxis="x"
        scrollbarGutter={scrollbarGutter}
        scrollFade
        viewportRef={viewportRef}
      >
        <div
          className={cn("w-full", contentContainerClassName)}
          data-slot="library-list-content-container"
        >
          {docsQuery.isPending ? (
            <LibraryListSkeleton compact={isCompact} />
          ) : docsQuery.isError && filteredDocs.length === 0 ? (
            <LibraryErrorState onRetry={() => void docsQuery.refetch()} />
          ) : filteredDocs.length === 0 ? (
            <LibraryEmptyState
              canResetFilters={canResetEmptyKind(emptyKind)}
              isReadOnly={state.isReadOnly}
              onCreateArticle={() =>
                navigation.openNewDocument?.({
                  spaceId: activeSpace?.id,
                  kind: activeSpace?.defaultKind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article",
                })
              }
              onResetFilters={state.handleResetFilters}
            />
          ) : (
            <LibraryListVirtualContent
              buildMenuItems={rowActions.buildMenuItems}
              state={state}
              virtualItems={virtualItems}
              virtualizer={virtualizer}
            />
          )}
        </div>
      </ScrollArea>
      <LibraryTagEditDialog {...rowActions.tagEditorProps} />
    </>
  );
}
