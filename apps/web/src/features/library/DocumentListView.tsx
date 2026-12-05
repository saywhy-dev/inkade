import type { DocumentId } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeDocument } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FloatingBulkActionBar,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  SpaceIcon,
} from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { BookmarkCheckIcon } from "@solar-icons/react/linear/bookmark-check";
import { DatabaseIcon } from "@solar-icons/react/linear/database";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { FileSendIcon } from "@solar-icons/react/linear/file-send";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { ShieldCheckIcon } from "@solar-icons/react/linear/shield-check";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import { StructureIcon } from "@solar-icons/react/linear/structure";
import type React from "react";
import { useRef, useState } from "react";
import { MasterListPane } from "../shell/MasterListPane.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { SpaceSchemaDialog } from "../shell/SpaceSchemaEditor.tsx";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import {
  DocumentDetailSkeleton,
  LibraryBoardSkeleton,
  LibraryGridSkeleton,
  LibraryTableSkeleton,
} from "../shell/ViewSkeletons.tsx";
import { DocumentDetailView } from "../docs/DocumentDetailView.tsx";
import { LibraryBoardMode } from "./LibraryBoardMode.tsx";
import { LibraryBulkActionBar } from "./LibraryBulkActionBar.tsx";
import { LibraryGridMode } from "./LibraryGridMode.tsx";
import { LibraryHealthAuditDrawer } from "./LibraryHealthAuditDrawer.tsx";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import { LibraryListMode } from "./LibraryListMode.tsx";
import { LibraryPowerTable } from "./LibraryPowerTable.tsx";
import {
  LibraryActiveFilterBadges,
  LibraryEmptyState,
  LibraryPaginationFooter,
  LibrarySortControls,
  LibraryViewSwitcher,
} from "./LibrarySharedControls.tsx";
import type { DocumentListViewProps, LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

export type { DocumentListViewProps, LibraryViewUrlState };

export function DocumentListView(props: DocumentListViewProps = {}): React.ReactElement {
  const scrollToDocIdRef = useRef<((docId: DocumentId) => void) | null>(null);
  const studioScrollRef = useRef<HTMLDivElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [healthAuditOpen, setHealthAuditOpen] = useState(false);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [surfaceTab, setSurfaceTab] = useState<"documents" | "highlights">("documents");
  const [savingPack, setSavingPack] = useState(false);
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const notifier = inkadeNotifier;
  const state = useLibraryWorkspace({ ...props, scrollToDocIdRef });

  const {
    t,
    navigation,
    canvasWidth,
    updatePreferences,
    isReadOnly,
    viewMode,
    displayOptions,
    displayPopoverOpen,
    setDisplayPopoverOpen,
    sortBy,
    setSortBy,
    sortDir,
    setSortDir,
    selectedDocId,
    setSelectedDocId,
    setSelectedDocIds,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    bulkTagDraft,
    setBulkTagDraft,
    studioDocId,
    handleCloseStudioDoc,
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
    updateDisplayOptions,
    docsQuery,
    spaces,
    activeSpaces,
    allDocs,
    activeSavedView,
    activeSpace,
    filteredDocs,
    hiddenEmptyDailyCount,
    selectedDocs,
    hasExtraFilters,
    isSavedViewModified,
    showEmptyDailiesPill,
    isCompact,
    handleViewModeChange,
    handleResetFilters,
    saveViewLayoutMutation,
    bulkMoveSpaceMutation,
    bulkAddTagMutation,
    bulkPinMutation,
    bulkTrashMutation,
  } = state;

  const shouldPinSelected = selectedDocs.some((d) => !d.pinned);

  const renderBulkBar = (): React.ReactElement | null => {
    if (selectedDocs.length === 0) return null;
    return (
      <FloatingBulkActionBar
        clearLabel={t("library.clearSelection")}
        onClear={() => setSelectedDocIds(new Set())}
        selectedLabel={t("library.selectedCount", { count: selectedDocs.length })}
        testId="library-bulk-bar"
      >
        <LibraryBulkActionBar
          activeSpaces={activeSpaces}
          bulkTagDraft={bulkTagDraft}
          bulkTagPopoverOpen={bulkTagPopoverOpen}
          movePending={bulkMoveSpaceMutation.isPending}
          onBulkAddTag={(tag) => bulkAddTagMutation.mutate(tag)}
          onBulkAsk={() =>
            useWorkspaceShellStore.getState().openAskWithScope({
              contextMode: "documents",
              selectedDocIds: selectedDocs.map((d) => d.id),
              strictGrounded: true,
            })
          }
          onBulkSaveContextPack={
            !isReadOnly
              ? () => {
                  setSavingPack(true);
                  const packName = activeSpace
                    ? `${activeSpace.name} (${selectedDocs.length})`
                    : `${t("library.title")} (${selectedDocs.length})`;
                  void client.contextPacks
                    .create({
                      name: packName,
                      description: t("library.bulkSaveContextPackDesc", {
                        count: selectedDocs.length,
                      }),
                      rules: {
                        pinnedDocIds: selectedDocs.map((d) => d.id),
                        excludeSystem: true,
                      },
                    })
                    .then((created) => {
                      void queryClient.invalidateQueries({
                        queryKey: inkadeQueryKeys.contextPacks(),
                      });
                      notifier.success(
                        t("library.bulkSavedContextPackToast", { slug: created.slug }),
                      );
                      setSelectedDocIds(new Set());
                    })
                    .catch((err) => notifier.error(t("connect.packSaveFailedToast"), err))
                    .finally(() => setSavingPack(false));
                }
              : undefined
          }
          savePackPending={savingPack}
          onBulkMoveSpace={(targetSpaceId) => bulkMoveSpaceMutation.mutate(targetSpaceId)}
          onBulkPin={(nextPinned) => bulkPinMutation.mutate(nextPinned)}
          onBulkTagDraftChange={setBulkTagDraft}
          onBulkTagPopoverOpenChange={setBulkTagPopoverOpen}
          onBulkTrash={() => bulkTrashMutation.mutate()}
          pinPending={bulkPinMutation.isPending}
          selectedCount={selectedDocs.length}
          shouldPin={shouldPinSelected}
          tagPending={bulkAddTagMutation.isPending}
          trashPending={bulkTrashMutation.isPending}
        />
      </FloatingBulkActionBar>
    );
  };

  const displayPopoverControl = (
    <ViewDisplayPopover
      compact
      densityValue={displayOptions.density}
      footerActions={
        navigation.openGraph
          ? [
              {
                key: "open-graph",
                label: t("library.openGraphLink"),
                icon: <StructureIcon className="size-3.5" />,
                onClick: () => {
                  setDisplayPopoverOpen(false);
                  navigation.openGraph?.();
                },
              },
            ]
          : undefined
      }
      onDensityChange={(next) => updateDisplayOptions({ density: next })}
      onOpenChange={setDisplayPopoverOpen}
      open={displayPopoverOpen}
      toggles={[
        {
          key: "showExcerpt",
          label: t("library.showExcerpt"),
          checked: displayOptions.showExcerpt,
          onCheckedChange: (checked) => updateDisplayOptions({ showExcerpt: checked }),
        },
        {
          key: "showTags",
          label: t("library.showTags"),
          checked: displayOptions.showTags,
          onCheckedChange: (checked) => updateDisplayOptions({ showTags: checked }),
        },
        {
          key: "showAdeBadge",
          label: t("library.showAdeBadge"),
          checked: displayOptions.showAdeBadge,
          onCheckedChange: (checked) => updateDisplayOptions({ showAdeBadge: checked }),
        },
        {
          key: "showProperties",
          label: t("library.showProperties"),
          checked: displayOptions.showProperties,
          onCheckedChange: (checked) => updateDisplayOptions({ showProperties: checked }),
        },
        {
          key: "showEmptyDailies",
          label: t("library.showEmptyDailies"),
          checked: displayOptions.showEmptyDailies,
          onCheckedChange: (checked) => updateDisplayOptions({ showEmptyDailies: checked }),
        },
      ]}
      triggerAriaLabel={t("library.displayOptionsAria")}
      triggerTitle={t("library.displayOptionsAria")}
      widthControl={
        viewMode === "grid"
          ? {
              kind: "canvas",
              value: canvasWidth,
              onChange: (next) =>
                updatePreferences({ layout: { workspaceCanvasWidth: next } }),
            }
          : { kind: "none" }
      }
    />
  );

  const libraryTitleHeading = (
    <div className="flex min-w-0 shrink-0 items-center gap-2">
      {activeSpace && (
        <SpaceIcon color={activeSpace.color} icon={activeSpace.icon} size="sm" withChip />
      )}
      <h1
        className={cn(
          "shrink-0 whitespace-nowrap text-sm font-semibold tracking-tight text-foreground",
          !activeSavedView && !activeSpace && "sr-only md:not-sr-only",
        )}
      >
        {activeSavedView
          ? activeSavedView.name
          : activeSpace
            ? activeSpace.name
            : t("library.title")}
      </h1>
      <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums md:inline">
        {filteredDocs.length}
      </span>
      <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums md:hidden">
        {t("library.colCountStat", { count: filteredDocs.length })}
      </span>
      <SegmentedControl
        aria-label={t("library.surfaceSwitchAria")}
        className="ml-1 shrink-0"
        data-testid="library-surface-toggle"
        size="sm"
      >
        <SegmentedControlItem
          data-testid="library-surface-documents"
          onClick={() => setSurfaceTab("documents")}
          pressed={surfaceTab === "documents"}
        >
          {t("library.surfaceDocumentsTab")}
        </SegmentedControlItem>
        <SegmentedControlItem
          data-testid="library-surface-highlights"
          onClick={() => setSurfaceTab("highlights")}
          pressed={surfaceTab === "highlights"}
        >
          {t("library.surfaceHighlightsTab")}
        </SegmentedControlItem>
      </SegmentedControl>
    </div>
  );

  const activeInspectorDocId =
    viewMode !== "list" ? (studioDocId ?? undefined) : (selectedDocId ?? undefined);
  const activeInspectorDocQuery = useInkadeDocument(activeInspectorDocId);
  const activeInspectorDoc = activeInspectorDocQuery.data ?? null;

  // --- Studio Doc Full Preview Mode ---
  if (viewMode !== "list" && studioDocId) {
    const previewHeader = (
      <ViewHeaderBar
        actions={
          <div className="flex items-center gap-1.5">
            <LibraryViewSwitcher
              compact
              onViewModeChange={handleViewModeChange}
              viewMode={viewMode}
            />
            <Button
              onClick={() => navigation.openDocument(studioDocId)}
              size="xs"
              variant="outline"
            >
              <SquareTopDownIcon />
              {t("library.openFullPage")}
            </Button>
          </div>
        }
        testId="library-header"
        title={
          <Button onClick={handleCloseStudioDoc} size="xs" variant="ghost">
            <ArrowLeftIcon />
            {t("library.backToStudio")}
          </Button>
        }
      />
    );
    return (
      <WorkspaceLayout
        header={previewHeader}
        paneManaged
        rightRail={{ inspectorDocument: activeInspectorDoc }}
      >
        <div className="flex h-full min-h-0 flex-col bg-background">
          <div className="min-h-0 flex-1">
            <DocumentDetailView
              documentId={studioDocId}
              embeddedInList
              key={studioDocId}
              readonly={isReadOnly}
              spaces={spaces}
              suppressEmbeddedDailyHeader
              workspaceDocs={allDocs}
            />
          </div>
        </div>
      </WorkspaceLayout>
    );
  }

  const libraryHeader = (
    <ViewHeaderBar
      actions={
        <div className="flex shrink-0 items-center gap-1.5">
          <LibraryViewSwitcher
            compact
            onViewModeChange={handleViewModeChange}
            viewMode={viewMode}
          />
          {displayPopoverControl}
          {(!isReadOnly || (activeSavedView && isSavedViewModified) || hasExtraFilters) && (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label={t("common.moreActions")}
                    size="icon-sm"
                    title={t("common.moreActions")}
                    variant="ghost"
                  />
                }
              >
                <MenuDotsIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem
                  data-testid="library-menu-ask-view"
                  onClick={() => {
                    const store = useWorkspaceShellStore.getState();
                    if (activeSavedView) {
                      store.openAskWithScope({
                        contextMode: "savedView",
                        savedViewId: activeSavedView.id,
                        strictGrounded: true,
                      });
                    } else if (activeSpace) {
                      store.openAskWithScope({
                        contextMode: "space",
                        spaceId: activeSpace.id,
                        strictGrounded: true,
                      });
                    } else if (tagFilter) {
                      store.openAskWithScope({
                        contextMode: "tag",
                        tag: tagFilter,
                        strictGrounded: true,
                      });
                    } else {
                      store.openAskWithScope({
                        contextMode: "all",
                        strictGrounded: true,
                      });
                    }
                  }}
                >
                  <SparklesIcon />
                  <span>{t("library.askCurrentView")}</span>
                </MenuItem>
                {!isReadOnly && (
                  <MenuItem
                    data-testid="library-menu-health-audit"
                    onClick={() => setHealthAuditOpen(true)}
                  >
                    <ShieldCheckIcon />
                    <span>{t("library.healthAuditMenu")}</span>
                  </MenuItem>
                )}
                {!isReadOnly && (
                  <MenuItem
                    disabled={uploadingPdf}
                    onClick={() => pdfInputRef.current?.click()}
                  >
                    <FileSendIcon />
                    <span>{t("pdfStudy.uploadPdfBtn")}</span>
                  </MenuItem>
                )}
                {activeSpace && !isReadOnly && (
                  <MenuItem onClick={() => setSchemaDialogOpen(true)}>
                    <DatabaseIcon />
                    <span>{t("library.schemaSettingsButton")}</span>
                  </MenuItem>
                )}
                {activeSavedView && isSavedViewModified && (
                  <MenuItem
                    disabled={saveViewLayoutMutation.isPending}
                    onClick={() => saveViewLayoutMutation.mutate()}
                  >
                    <BookmarkCheckIcon />
                    <span>{t("library.saveViewLayout")}</span>
                  </MenuItem>
                )}
                {hasExtraFilters && (
                  <>
                    <MenuSeparator />
                    <MenuItem onClick={handleResetFilters}>
                      <span>{t("library.clearFilters")}</span>
                    </MenuItem>
                  </>
                )}
              </MenuPopup>
            </Menu>
          )}
          <Button
            aria-label={t("library.newDoc")}
            className="active:scale-[0.985] transition-[transform,color,background-color,border-color]"
            onClick={() =>
              navigation.openNewDocument?.({
                spaceId: activeSpace?.id,
                kind: activeSpace?.defaultKind === "outline" ? "outline" : "article",
              })
            }
            size="sm"
            title={t("library.newDoc")}
            variant="outline"
          >
            <FileAddIcon />
            <span className="hidden sm:inline">{t("library.newDoc")}</span>
          </Button>
        </div>
      }
      testId="library-header"
      title={libraryTitleHeading}
    />
  );

  return (
    <WorkspaceLayout
      header={libraryHeader}
      paneManaged
      rightRail={{ inspectorDocument: activeInspectorDoc }}
    >
    <div className="flex h-full min-h-0 flex-col bg-background">
      {!isReadOnly && (
        <input
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setUploadingPdf(true);
            void client.pdf
              .upload({
                file,
                filename: file.name,
                ...(activeSpace?.id ? { spaceId: activeSpace.id } : {}),
              })
              .then(async (res) => {
                await Promise.all([
                  queryClient.invalidateQueries({
                    queryKey: [...inkadeQueryKeys.all, "documents"],
                  }),
                  queryClient.invalidateQueries({
                    queryKey: inkadeQueryKeys.workspaceSummary(),
                  }),
                ]);
                notifier.success(
                  t("pdfStudy.uploadPdfSuccessToast", { pages: res.asset.pageCount }),
                );
                navigation.openDocument(res.document.id);
              })
              .catch((err) => notifier.error(t("pdfStudy.uploadPdfFailedToast"), err))
              .finally(() => setUploadingPdf(false));
          }}
          ref={pdfInputRef}
          type="file"
        />
      )}

      {surfaceTab === "highlights" ? (
        <LibraryHighlightsMode
          activeSpaceId={activeSpace?.id}
          isReadOnly={isReadOnly}
          onOpenDocument={(docId, opts) =>
            navigation.openDocument(docId, opts?.highlightId ? { highlight: opts.highlightId } : undefined)
          }
          spaces={spaces}
          tagFilter={tagFilter}
        />
      ) : viewMode !== "list" ? (
        <>
          <div className="shrink-0 border-b border-border/60 bg-background/95 px-4 py-2 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <div className="w-full sm:w-52 md:w-60">
                  <Input
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder={t("library.filterPlaceholder")}
                    size="sm"
                    startAddon={<MagnifierIcon />}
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

              <div className="flex flex-wrap items-center gap-1.5">
                <LibrarySortControls
                  compact
                  onSortByChange={setSortBy}
                  onToggleSortDir={() =>
                    setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))
                  }
                  sortBy={sortBy}
                  sortDir={sortDir}
                />
                {activeSpace && !isReadOnly && (
                  <Button
                    aria-label={t("library.schemaSettingsButton")}
                    onClick={() => setSchemaDialogOpen(true)}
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
            </div>

            {(Boolean(activeSavedView) ||
              pinnedOnly ||
              unreadOnly ||
              Boolean(tagFilter) ||
              showEmptyDailiesPill) && (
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

          {viewMode === "board" ? (
            <div
              className={cn(
                "flex min-h-0 w-full flex-1 flex-col gap-3 overflow-hidden px-4 pt-3 pb-0 sm:px-6 sm:pt-4",
                resolveWidthContainerClass({ kind: "board-or-agenda" }),
              )}
              data-testid="library-body-container"
            >
              {docsQuery.isPending ? (
                <LibraryBoardSkeleton />
              ) : filteredDocs.length === 0 ? (
                <LibraryEmptyState
                  onCreateArticle={() =>
                    navigation.openNewDocument?.({
                      spaceId: activeSpace?.id,
                      kind: activeSpace?.defaultKind === "outline" ? "outline" : "article",
                    })
                  }
                />
              ) : (
                <>
                  <LibraryBoardMode state={state} />
                  {docsQuery.hasNextPage && (
                    <LibraryPaginationFooter
                      className="mt-0 shrink-0 border-t border-border/50 py-2"
                      hasNextPage={Boolean(docsQuery.hasNextPage)}
                      isFetchingNextPage={docsQuery.isFetchingNextPage}
                      isPending={docsQuery.isPending}
                      onLoadMore={() => void docsQuery.fetchNextPage()}
                      totalLoaded={filteredDocs.length}
                    />
                  )}
                </>
              )}
            </div>
          ) : (
            <ScrollArea
              className="min-h-0 flex-1"
              scrollFade
              viewportClassName={viewMode === "table" ? "overflow-x-auto" : undefined}
              viewportRef={studioScrollRef}
            >
              <div
                className={cn(
                  "w-full px-4 py-3 pb-6 sm:px-6 sm:py-4 md:pb-4",
                  selectedDocs.length > 0 && "pb-20 md:pb-20",
                  resolveWidthContainerClass(
                    viewMode === "grid"
                      ? { kind: "single-column", canvasWidth }
                      : { kind: "board-or-agenda" },
                  ),
                )}
                data-testid="library-body-container"
              >
                {docsQuery.isPending ? (
                  viewMode === "table" ? (
                    <LibraryTableSkeleton compact={isCompact} />
                  ) : (
                    <LibraryGridSkeleton compact={isCompact} />
                  )
                ) : filteredDocs.length === 0 ? (
                  <LibraryEmptyState
                    onCreateArticle={() =>
                      navigation.openNewDocument?.({
                        spaceId: activeSpace?.id,
                        kind: activeSpace?.defaultKind === "outline" ? "outline" : "article",
                      })
                    }
                  />
                ) : viewMode === "grid" ? (
                  <>
                    <LibraryGridMode
                      scrollToDocIdRef={scrollToDocIdRef}
                      scrollViewportRef={studioScrollRef}
                      state={state}
                    />
                    <LibraryPaginationFooter
                      hasNextPage={Boolean(docsQuery.hasNextPage)}
                      isFetchingNextPage={docsQuery.isFetchingNextPage}
                      isPending={docsQuery.isPending}
                      onLoadMore={() => void docsQuery.fetchNextPage()}
                      totalLoaded={filteredDocs.length}
                    />
                  </>
                ) : (
                  <>
                    <LibraryPowerTable
                      scrollToDocIdRef={scrollToDocIdRef}
                      scrollViewportRef={studioScrollRef}
                      state={state}
                    />
                    <LibraryPaginationFooter
                      className="mt-0 pt-2.5"
                      hasNextPage={Boolean(docsQuery.hasNextPage)}
                      isFetchingNextPage={docsQuery.isFetchingNextPage}
                      isPending={docsQuery.isPending}
                      onLoadMore={() => void docsQuery.fetchNextPage()}
                      totalLoaded={filteredDocs.length}
                    />
                  </>
                )}
              </div>
            </ScrollArea>
          )}
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {!listPaneHidden && (
            <MasterListPane
              banners={
                (tagFilter ||
                  pinnedOnly ||
                  unreadOnly ||
                  showEmptyDailiesPill ||
                  hasExtraFilters ||
                  (activeSavedView && isSavedViewModified)) ? (
                  <>
                    <LibraryActiveFilterBadges
                      activeSavedView={activeSavedView}
                      hiddenEmptyDailyCount={hiddenEmptyDailyCount}
                      onClearTag={() => setTagFilter(null)}
                      onToggleEmptyDailies={() =>
                        updateDisplayOptions({
                          showEmptyDailies: !displayOptions.showEmptyDailies,
                        })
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
                    onToggleSortDir={() =>
                      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"))
                    }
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
                      <span className="truncate">
                        {k === "all" ? t("common.all") : kindLabels[k]}
                      </span>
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
                    {t("library.selectDocDescPrefix")}{" "}
                    <code className="font-mono">E</code>{" "}
                    {t("library.selectDocDescSuffix")}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </section>
        </div>
      )}

      {activeSpace && (
        <SpaceSchemaDialog
          onOpenChange={setSchemaDialogOpen}
          open={schemaDialogOpen}
          readOnly={isReadOnly}
          spaceId={activeSpace.id}
          spaceName={activeSpace.name}
        />
      )}

      {!isReadOnly && (
        <LibraryHealthAuditDrawer
          onOpenChange={setHealthAuditOpen}
          onOpenDocument={(docId) => navigation.openDocument(docId)}
          open={healthAuditOpen}
          spaceId={activeSpace?.id}
          spaceName={activeSpace?.name}
        />
      )}

      {!isReadOnly && renderBulkBar()}
    </div>
    </WorkspaceLayout>
  );
}
