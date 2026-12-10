import type { DocumentId } from "@inkade/core";
import { cn, ScrollArea } from "@inkade/ui";
import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import type React from "react";
import { useEffect, useRef } from "react";
import { MasterListBody } from "../shell/MasterListPane.tsx";
import { useListVirtualizer } from "../shell/use-list-virtualizer.ts";
import { LibraryListSkeleton } from "../shell/ViewSkeletons.tsx";
import { LibraryListRowItem } from "./components/LibraryListRowItem.tsx";
import {
  LibraryEmptyState,
  LibraryErrorState,
  LibraryPaginationBar,
} from "./components/LibraryStatusWidgets.tsx";
import { presentLibraryCard } from "./document-presenters.ts";
import type { LibraryWorkspaceState } from "./useLibraryWorkspace.ts";

export interface LibraryListModeProps {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}

function LibraryListVirtualContent({
  state,
  virtualizer,
  virtualItems,
}: {
  readonly state: LibraryWorkspaceState;
  readonly virtualizer: Virtualizer<HTMLDivElement, HTMLDivElement>;
  readonly virtualItems: readonly VirtualItem[];
}): React.ReactElement {
  const {
    navigation,
    isReadOnly,
    isLgUp,
    isCompact,
    displayOptions,
    docsQuery,
    filteredDocs,
    activeSpaces,
    spaceById,
    bindingsByDocId,
    selectedDocId,
    setSelectedDocId,
    selectedDocIds,
    splitDocId,
    setSplitDocId,
    kindLabels,
    itemRefs,
    toggleDocSelection,
    togglePinMutation,
    quickMoveSpaceMutation,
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
          const card = presentLibraryCard({
            doc,
            space: spaceById.get(doc.spaceId),
            bindings: bindingsByDocId.get(doc.id),
            isSelected: Boolean(displayOptions.showSplitPreview) && selectedDocId === doc.id,
            isBulkSelected,
            isSplitActive,
            excerptMaxLength: 120,
          });
          return (
            <LibraryListRowItem
              activeSpaces={activeSpaces}
              card={card}
              displayOptions={displayOptions}
              hasAnyBulkSelected={hasAnyBulkSelected}
              isBulkSelected={isBulkSelected}
              isCompact={isCompact}
              isLgUp={isLgUp}
              isReadOnly={isReadOnly}
              isSplitActive={isSplitActive}
              key={doc.id}
              kindLabel={kindLabels[doc.kind]}
              onMoveSpace={(docId, spaceId) => quickMoveSpaceMutation.mutate({ docId, spaceId })}
              onSelectRow={(event) => {
                if ((event.metaKey || event.ctrlKey) && selectedDocId && selectedDocId !== doc.id && isLgUp) {
                  setSplitDocId(doc.id);
                  return;
                }
                if (!displayOptions.showSplitPreview && !onSelectDocument) {
                  navigation.openDocument(doc.id);
                  return;
                }
                setSelectedDocId(doc.id);
                onSelectDocument?.(doc);
              }}
              onTogglePin={(docId, pinned) => togglePinMutation.mutate({ docId, pinned })}
              onToggleSelection={toggleDocSelection}
              onToggleSplit={(nextSplitId) => setSplitDocId(nextSplitId)}
              rowRef={(el) => {
                virtualizer.measureElement(el);
                if (el) itemRefs.current.set(doc.id, el);
                else itemRefs.current.delete(doc.id);
              }}
              selectedDocId={selectedDocId}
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
}: LibraryListModeProps): React.ReactElement {
  const { navigation, isCompact, docsQuery, filteredDocs, activeSpace, itemRefs } = state;
  const viewportRef = useRef<HTMLDivElement>(null);

  const virtualizer = useListVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: filteredDocs.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => (isCompact ? 76 : 108),
    overscan: 8,
    gap: 6,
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

  return (
    <ScrollArea className="min-h-0 flex-1" scrollFade viewportRef={viewportRef}>
      {docsQuery.isPending ? (
        <LibraryListSkeleton compact={isCompact} />
      ) : docsQuery.isError && filteredDocs.length === 0 ? (
        <LibraryErrorState onRetry={() => void docsQuery.refetch()} />
      ) : filteredDocs.length === 0 ? (
        <LibraryEmptyState
          isReadOnly={state.isReadOnly}
          onCreateArticle={() =>
            navigation.openNewDocument?.({
              spaceId: activeSpace?.id,
              kind: activeSpace?.defaultKind === "outline" ? "outline" : "article",
            })
          }
        />
      ) : (
        <LibraryListVirtualContent
          state={state}
          virtualItems={virtualItems}
          virtualizer={virtualizer}
        />
      )}
    </ScrollArea>
  );
}
