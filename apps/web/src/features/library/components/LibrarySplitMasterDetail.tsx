import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { BookmarkCheckIcon } from "@solar-icons/react/linear/bookmark-check";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import type React from "react";
import { DocumentDetailView } from "../../docs/DocumentDetailView.tsx";
import { MasterListPane } from "../../shell/MasterListPane.tsx";
import { DocumentDetailSkeleton } from "../../shell/ViewSkeletons.tsx";
import { LibraryListMode } from "../LibraryListMode.tsx";
import { LibrarySortControls } from "../LibrarySharedControls.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import { LibraryActiveFilterBadges } from "./LibraryStatusWidgets.tsx";

export function LibrarySplitMasterDetail({
  state,
  scrollToDocIdRef,
}: {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    isReadOnly,
    sortBy,
    setSortBy,
    sortDir,
    setSortDir,
    selectedDocId,
    setSelectedDocId,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    tagFilter,
    setTagFilter,
    pinnedOnly,
    unreadOnly,
    listPaneHidden,
    handleToggleListPane,
    kindLabels,
    displayOptions,
    updateDisplayOptions,
    docsQuery,
    spaces,
    allDocs,
    activeSavedView,
    hiddenEmptyDailyCount,
    hasExtraFilters,
    isSavedViewModified,
    showEmptyDailiesPill,
    handleResetFilters,
    saveViewLayoutMutation,
  } = state;

  const hasPaneBanners =
    Boolean(tagFilter) ||
    pinnedOnly ||
    unreadOnly ||
    showEmptyDailiesPill ||
    hasExtraFilters ||
    Boolean(activeSavedView && isSavedViewModified);

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      {!listPaneHidden && (
        <MasterListPane
          banners={
            hasPaneBanners ? (
              <>
                <LibraryActiveFilterBadges
                  activeSavedView={activeSavedView}
                  hiddenEmptyDailyCount={hiddenEmptyDailyCount}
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

                {hasExtraFilters && (
                  <Button
                    className="w-full justify-center"
                    onClick={handleResetFilters}
                    size="xs"
                    variant="ghost"
                  >
                    {t("library.clearFilters")}
                  </Button>
                )}

                {activeSavedView && isSavedViewModified && (
                  <Button
                    className="w-full justify-center"
                    loading={saveViewLayoutMutation.isPending}
                    onClick={() => saveViewLayoutMutation.mutate()}
                    size="xs"
                    variant="secondary"
                  >
                    <BookmarkCheckIcon />
                    {t("library.saveViewLayout")}
                  </Button>
                )}
              </>
            ) : undefined
          }
          defaultWidth={288}
          desktopBreakpoint="md"
          header={
            <>
              <Input
                className="min-w-0 flex-1"
                onChange={(e) => setSearchText(e.target.value)}
                placeholder={t("library.filterPlaceholder")}
                size="xs"
                startAddon={<MagnifierIcon />}
                value={searchText}
              />
              <LibrarySortControls
                compact
                iconOnly
                onSortByChange={setSortBy}
                onToggleSortDir={() => setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))}
                sortBy={sortBy}
                sortDir={sortDir}
              />
            </>
          }
          hideOnMobileWhenSelected={Boolean(selectedDocId)}
          maxWidth={420}
          minWidth={248}
          pane="libraryList"
          resizeAriaLabel={t("library.resizeListAria")}
          secondaryFilters={
            <SegmentedControl
              aria-label={t("library.kindFilterAria")}
              className="w-full"
              data-testid="library-list-kind-segmented"
              size="sm"
            >
              {(["all", "article", "clip", "outline"] as const).map((k) => (
                <SegmentedControlItem
                  className="min-w-0 flex-1 justify-center px-1.5"
                  data-kind={k}
                  data-testid={`library-kind-tab-${k}`}
                  key={k}
                  onClick={() => setKindFilter(k)}
                  pressed={kindFilter === k}
                >
                  <span className="truncate">{k === "all" ? t("common.all") : kindLabels[k]}</span>
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          }
          testId="library-list-pane"
        >
          <LibraryListMode scrollToDocIdRef={scrollToDocIdRef} state={state} />
        </MasterListPane>
      )}

      <section
        className={`min-w-0 flex-1 overflow-hidden ${
          selectedDocId ? "flex flex-col" : "hidden md:flex md:flex-col"
        }`}
      >
        {selectedDocId ? (
          <div className="h-full min-h-0 flex-1 overflow-hidden">
            <DocumentDetailView
              documentId={selectedDocId}
              embeddedInList
              key={selectedDocId}
              listPaneHidden={listPaneHidden}
              onBackToList={() => setSelectedDocId(null)}
              onToggleListPane={handleToggleListPane}
              readonly={isReadOnly}
              spaces={spaces}
              workspaceDocs={allDocs}
            />
          </div>
        ) : docsQuery.isPending ? (
          <DocumentDetailSkeleton />
        ) : (
          <Empty className="h-full py-20">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FileTextIcon />
              </EmptyMedia>
              <EmptyTitle>{t("library.selectDocTitle")}</EmptyTitle>
              <EmptyDescription>
                {t("library.selectDocDescPrefix")} <code className="font-mono">E</code>{" "}
                {t("library.selectDocDescSuffix")}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </section>
    </div>
  );
}
