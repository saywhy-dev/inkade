import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, ScrollArea, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { BookmarkCheckIcon, DatabaseIcon } from "@inkade/ui/icons";
import type React from "react";
import { canResetEmptyKind, resolveEmptyKind } from "../../shell/empty-state-resolver.ts";
import { useOverflowFadeX } from "../../../lib/use-overflow-fade-x.ts";
import { resolveWidthContainerClass } from "../../shell/geometry.ts";
import { WorkspaceSearchInput } from "../../shell/WorkspaceSearchInput.tsx";
import {
  LibraryBoardSkeleton,
  LibraryGridSkeleton,
  LibraryTableSkeleton,
} from "../../shell/ViewSkeletons.tsx";
import { LibraryBoardMode } from "../LibraryBoardMode.tsx";
import { LibraryGridMode } from "../LibraryGridMode.tsx";
import { LibraryPowerTable } from "../LibraryPowerTable.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  LibraryActiveFilterBadges,
  LibraryEmptyState,
  LibraryErrorState,
  LibraryPaginationBar,
} from "./LibraryStatusWidgets.tsx";
import { DOCUMENT_KINDS, LIBRARY_VIEW_MODES } from "@inkade/core";

function LibraryStudioToolbarActions({
  state,
  onOpenSchemaDialog,
}: {
  readonly state: LibraryWorkspaceState;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    isReadOnly,
    activeSavedView,
    activeSpace,
    hasExtraFilters,
    isSavedViewModified,
    handleResetFilters,
    saveViewLayoutMutation,
  } = state;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {activeSpace && !isReadOnly && (
        <Button
          aria-label={t("library.schemaSettingsButton")}
          onClick={onOpenSchemaDialog}
          size="sm"
          title={t("library.schemaSettingsButton")}
          variant="outline"
        >
          <DatabaseIcon className="size-3.5" />
          <span className="hidden lg:inline">{t("library.schemaSettingsButton")}</span>
        </Button>
      )}
      {activeSavedView && isSavedViewModified && (
        <Button
          loading={saveViewLayoutMutation.isPending}
          onClick={() => saveViewLayoutMutation.mutate()}
          size="xs"
          variant="secondary"
        >
          <BookmarkCheckIcon />
          <span>{t("library.saveViewLayout")}</span>
        </Button>
      )}
      {hasExtraFilters && (
        <Button onClick={handleResetFilters} size="xs" variant="ghost">
          {t("library.clearFilters")}
        </Button>
      )}
    </div>
  );
}

function LibraryStudioFilterToolbar({
  state,
  onOpenSchemaDialog,
}: {
  readonly state: LibraryWorkspaceState;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    displayOptions,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    tagFilter,
    setTagFilter,
    pinnedOnly,
    unreadOnly,
    kindLabels,
    updateDisplayOptions,
    activeSavedView,
    hiddenEmptyDailyCount,
    showEmptyDailiesPill,
  } = state;

  const showBadges =
    Boolean(activeSavedView) || pinnedOnly || unreadOnly || Boolean(tagFilter) || showEmptyDailiesPill;

  return (
    <div className="shrink-0 border-b border-border/60 bg-background/95 px-4 py-2 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <div className="w-full sm:w-52 md:w-60">
            <WorkspaceSearchInput
              onChange={setSearchText}
              placeholder={t("library.filterPlaceholder")}
              size="sm"
              testId="library-studio-search-input"
              value={searchText}
            />
          </div>
          <SegmentedControl size="sm">
            {(["all", "article", "clip", "outline"] as const).map((k) => (
              <SegmentedControlItem
                key={k}
                onClick={() => setKindFilter(k)}
                pressed={kindFilter === k}
              >
                {k === "all" ? t("common.all") : kindLabels[k]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>

        <LibraryStudioToolbarActions onOpenSchemaDialog={onOpenSchemaDialog} state={state} />
      </div>

      {showBadges && (
        <div className="mt-2 empty:hidden">
          <LibraryActiveFilterBadges
            activeSavedView={activeSavedView}
            hiddenEmptyDailyCount={hiddenEmptyDailyCount}
            omitEmptyDailies
            onClearTag={() => setTagFilter(null)}
            onToggleEmptyDailies={() =>
              updateDisplayOptions({ showEmptyDailies: !displayOptions.showEmptyDailies })
            }
            pinnedOnly={pinnedOnly}
            showEmptyDailies={displayOptions.showEmptyDailies}
            showEmptyDailiesPill={showEmptyDailiesPill}
            tagFilter={tagFilter}
            unreadOnly={unreadOnly}
          />
        </div>
      )}
    </div>
  );
}

function LibraryStudioNonBoardBody({
  state,
  scrollToDocIdRef,
  studioScrollRef,
  onCreateDefaultDoc,
}: {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly studioScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onCreateDefaultDoc: () => void;
}): React.ReactElement {
  const { docsQuery, viewMode, isCompact, isReadOnly, filteredDocs } = state;
  const canResetFilters = canResetEmptyKind(
    resolveEmptyKind({
      hasData: filteredDocs.length > 0,
      hasFilters: state.hasExtraFilters,
      hasQuery: state.searchText.trim().length > 0,
    }),
  );

  if (docsQuery.isPending) {
    return viewMode === LIBRARY_VIEW_MODES.byKey.Table ? (
      <LibraryTableSkeleton compact={isCompact} />
    ) : (
      <LibraryGridSkeleton compact={isCompact} />
    );
  }
  if (docsQuery.isError && filteredDocs.length === 0) {
    return <LibraryErrorState onRetry={() => void docsQuery.refetch()} />;
  }
  if (filteredDocs.length === 0) {
    return (
      <LibraryEmptyState
        canResetFilters={canResetFilters}
        isReadOnly={isReadOnly}
        onCreateArticle={onCreateDefaultDoc}
        onResetFilters={state.handleResetFilters}
      />
    );
  }
  if (viewMode === LIBRARY_VIEW_MODES.byKey.Grid) {
    return (
      <>
        <LibraryGridMode
          scrollToDocIdRef={scrollToDocIdRef}
          scrollViewportRef={studioScrollRef}
          state={state}
        />
        <LibraryPaginationBar
          hasNextPage={Boolean(docsQuery.hasNextPage)}
          isFetchingNextPage={docsQuery.isFetchingNextPage}
          isPending={docsQuery.isPending}
          onLoadMore={() => void docsQuery.fetchNextPage()}
          totalLoaded={filteredDocs.length}
        />
      </>
    );
  }
  return (
    <>
      <LibraryPowerTable
        scrollToDocIdRef={scrollToDocIdRef}
        scrollViewportRef={studioScrollRef}
        state={state}
      />
      <LibraryPaginationBar
        className="mt-0 pt-2.5"
        hasNextPage={Boolean(docsQuery.hasNextPage)}
        isFetchingNextPage={docsQuery.isFetchingNextPage}
        isPending={docsQuery.isPending}
        onLoadMore={() => void docsQuery.fetchNextPage()}
        totalLoaded={filteredDocs.length}
      />
    </>
  );
}

function LibraryStudioBoardBody({
  state,
  onCreateDefaultDoc,
}: {
  readonly state: LibraryWorkspaceState;
  readonly onCreateDefaultDoc: () => void;
}): React.ReactElement {
  const { docsQuery, filteredDocs, isReadOnly } = state;
  const canResetFilters = canResetEmptyKind(
    resolveEmptyKind({
      hasData: filteredDocs.length > 0,
      hasFilters: state.hasExtraFilters,
      hasQuery: state.searchText.trim().length > 0,
    }),
  );
  if (docsQuery.isPending) return <LibraryBoardSkeleton />;
  if (docsQuery.isError && filteredDocs.length === 0) {
    return <LibraryErrorState onRetry={() => void docsQuery.refetch()} />;
  }
  if (filteredDocs.length === 0) {
    return (
      <LibraryEmptyState
        canResetFilters={canResetFilters}
        isReadOnly={isReadOnly}
        onCreateArticle={onCreateDefaultDoc}
        onResetFilters={state.handleResetFilters}
      />
    );
  }
  return (
    <>
      <LibraryBoardMode state={state} />
      {docsQuery.hasNextPage && (
        <LibraryPaginationBar
          className="mt-0 shrink-0 border-t border-border/50 py-2"
          hasNextPage={Boolean(docsQuery.hasNextPage)}
          isFetchingNextPage={docsQuery.isFetchingNextPage}
          isPending={docsQuery.isPending}
          onLoadMore={() => void docsQuery.fetchNextPage()}
          totalLoaded={filteredDocs.length}
        />
      )}
    </>
  );
}

export function LibraryStudioContentPane({
  state,
  scrollToDocIdRef,
  studioScrollRef,
  onOpenSchemaDialog,
}: {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly studioScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  const { navigation, canvasWidth, viewMode, activeSpace, selectedDocs } = state;
  useOverflowFadeX(studioScrollRef, viewMode === LIBRARY_VIEW_MODES.byKey.Table);

  const createDefaultDoc = () =>
    navigation.openNewDocument?.({
      spaceId: activeSpace?.id,
      kind: activeSpace?.defaultKind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article",
    });

  return (
    <>
      <LibraryStudioFilterToolbar onOpenSchemaDialog={onOpenSchemaDialog} state={state} />

      {viewMode === LIBRARY_VIEW_MODES.byKey.Board ? (
        <div
          className={cn(
            "flex min-h-0 w-full flex-1 flex-col gap-3 overflow-hidden px-4 pt-3 pb-0 sm:px-6 sm:pt-4",
            resolveWidthContainerClass({ kind: "board-or-agenda" }),
          )}
          data-testid="library-body-container"
        >
          <LibraryStudioBoardBody onCreateDefaultDoc={createDefaultDoc} state={state} />
        </div>
      ) : (
        <ScrollArea
          className="min-h-0 flex-1"
          lockAxis={viewMode === LIBRARY_VIEW_MODES.byKey.Table ? undefined : "x"}
          scrollbarGutter="auto"
          scrollFade
          viewportClassName={viewMode === LIBRARY_VIEW_MODES.byKey.Table ? "inkade-scroll-fade-x overflow-x-auto scroll-px-3" : undefined}
          viewportRef={studioScrollRef}
        >
          <div
            className={cn(
              "w-full px-4 sm:px-6",
              viewMode === LIBRARY_VIEW_MODES.byKey.Table
                ? "pt-3 pb-[calc(1rem+var(--inkade-scroll-gutter))] sm:pt-4 sm:pb-[calc(1rem+var(--inkade-scroll-gutter))]"
                : "py-3 pb-6 sm:py-4 md:pb-4",
              selectedDocs.length > 0 && "pb-20 sm:pb-20 md:pb-20",
              resolveWidthContainerClass(
                viewMode === LIBRARY_VIEW_MODES.byKey.Grid
                  ? { kind: "single-column", canvasWidth }
                  : { kind: "board-or-agenda" },
              ),
            )}
            data-testid="library-body-container"
          >
            <LibraryStudioNonBoardBody
              onCreateDefaultDoc={createDefaultDoc}
              scrollToDocIdRef={scrollToDocIdRef}
              state={state}
              studioScrollRef={studioScrollRef}
            />
          </div>
        </ScrollArea>
      )}
    </>
  );
}
