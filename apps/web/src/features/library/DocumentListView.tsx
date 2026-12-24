import type { DocumentId, EntityCommentId, SavedView, SpaceId } from "@inkade/core";
import type { MarginaliaStatusFilter } from "@inkade/editor/core";
import { useInkadeDocument } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  FloatingBulkActionBar,
  Skeleton,
  TagPill,
} from "@inkade/ui";
import { LibraryIcon } from "@inkade/ui/icons";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { SpaceSchemaDialog } from "../shell/SpaceSchemaEditor.tsx";
import {
  type ActiveFilterRule,
  type FilterDimensionDefinition,
  UnifiedFilterChipsBar,
  UnifiedFilterTrigger,
} from "../shell/UnifiedFilterBuilder.tsx";
import { DocumentHistoryReviewView } from "../docs/history/DocumentHistoryReviewView.tsx";
import { useDocumentReviewRequestHost } from "../docs/history/useDocumentReviewRequestHost.ts";
import { buildLibraryContextPackExportRequest } from "../context-pack/context-pack-export-requests.ts";
import {
  DocumentAnnotationUiProvider,
  useDocumentAnnotationUiState,
} from "../shared/document-annotation-ui-context.tsx";
import {
  buildCurrentRouteRestoreKey,
  useWorkspaceListReturnRestore,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { toCanonicalFilterRules } from "../shell/use-view-filter-controller.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { LibrarySplitMasterDetail } from "./components/LibrarySplitMasterDetail.tsx";
import { LibraryStudioContentPane } from "./components/LibraryStudioContentPane.tsx";
import { LibraryToolbarHeader } from "./components/LibraryToolbarHeader.tsx";
import { useIsEmbeddedInSpaceHub } from "./space-hub-embed-context.ts";
import {
  useSaveContextPackMutation,
  useUploadLibraryPdfMutation,
} from "./hooks/useLibraryExtrasMutations.ts";
import { LibraryBulkActionBar } from "./LibraryBulkActionBar.tsx";
import { useLibraryFilterDimensions } from "./library-filter-dimensions.tsx";
import { LIBRARY_RULE_SPACE } from "./library-filter-rules.ts";
import { LibraryHealthAuditDrawer } from "./LibraryHealthAuditDrawer.tsx";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import { LibraryListMode } from "./LibraryListMode.tsx";
import type {
  DocumentListViewProps,
  LibraryHighlightsSummary,
  LibraryViewUrlState,
} from "./types.ts";
import { useLibraryWorkspace, type LibraryWorkspaceState } from "./useLibraryWorkspace.ts";
import {
  formatOpenObjectPropertySummary,
  useOpenObjectSavedViewQuery,
} from "./useOpenObjectSavedViewQuery.ts";
import { LIBRARY_VIEW_MODES } from "@inkade/core";

export type { DocumentListViewProps, LibraryViewUrlState };

function LibraryBulkBarOverlay({
  state,
  savePackPending,
  onSaveContextPack,
}: {
  readonly state: LibraryWorkspaceState;
  readonly savePackPending: boolean;
  readonly onSaveContextPack: () => void;
}): React.ReactElement | null {
  const {
    t,
    isReadOnly,
    selectedDocs,
    setSelectedDocIds,
    activeSpaces,
    bulkTagDraft,
    setBulkTagDraft,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    bulkMoveSpaceMutation,
    bulkAddTagMutation,
    bulkPinMutation,
    bulkTrashMutation,
  } = state;
  const openContextPackExport = useWorkspaceShellStore((s) => s.openContextPackExport);

  if (isReadOnly || selectedDocs.length === 0) return null;
  const shouldPinSelected = selectedDocs.some((d) => !d.pinned);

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
        onBulkAddTag={(tags) => bulkAddTagMutation.mutate(tags)}
        onBulkExportContextPack={() =>
          openContextPackExport(
            buildLibraryContextPackExportRequest({
              t,
              activeSavedView: state.activeSavedView,
              activeSpace: state.activeSpace,
              tagFilter: state.tagFilter,
              loadedDocIds: [],
              hasNextPage: false,
              selectedDocIds: selectedDocs.map((doc) => doc.id),
            }),
          )
        }
        onBulkMoveSpace={(targetSpaceId) => bulkMoveSpaceMutation.mutate(targetSpaceId)}
        onBulkPin={(nextPinned) => bulkPinMutation.mutate(nextPinned)}
        onBulkSaveContextPack={onSaveContextPack}
        onBulkTagDraftChange={setBulkTagDraft}
        onBulkTagPopoverOpenChange={setBulkTagPopoverOpen}
        onBulkTrash={() => bulkTrashMutation.mutate()}
        pinPending={bulkPinMutation.isPending}
        savePackPending={savePackPending}
        selectedCount={selectedDocs.length}
        shouldPin={shouldPinSelected}
        tagPending={bulkAddTagMutation.isPending}
        trashPending={bulkTrashMutation.isPending}
      />
    </FloatingBulkActionBar>
  );
}

function OpenObjectSavedViewSurface({
  view,
  onBackToAllDocuments,
  t,
  canvasWidth,
}: {
  readonly view: SavedView;
  readonly onBackToAllDocuments: () => void;
  readonly t: LibraryWorkspaceState["t"];
  readonly canvasWidth: LibraryWorkspaceState["canvasWidth"];
}): React.ReactElement {
  const { targetEntityType, query } = useOpenObjectSavedViewQuery(view);
  const items = query.data?.items ?? [];
  const typeLabel = targetEntityType ?? view.targetEntityType;

  let body: React.ReactElement;
  if (query.isPending) {
    body = (
      <div aria-busy="true" className="flex flex-col gap-2.5">
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
    );
  } else if (query.isError) {
    body = (
      <ViewLoadErrorCard
        description={t("library.openObjectViewLoadFailedDesc")}
        onRetry={() => void query.refetch()}
        testId="library-open-object-error"
        title={t("library.openObjectViewLoadFailedTitle")}
      />
    );
  } else if (items.length === 0) {
    body = (
      <Empty data-testid="library-open-object-empty" surface="dashed">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LibraryIcon />
          </EmptyMedia>
          <EmptyTitle>{t("library.openObjectViewEmptyTitle")}</EmptyTitle>
          <EmptyDescription>
            {t("library.openObjectViewEmptyDesc", { name: view.name, type: typeLabel })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={onBackToAllDocuments} size="sm" type="button" variant="outline">
            {t("library.openObjectViewBackToAll")}
          </Button>
        </EmptyContent>
      </Empty>
    );
  } else {
    body = (
      <ul className="flex flex-col gap-2.5" data-testid="library-open-object-list">
        {items.map((item) => {
          const propertySummary = formatOpenObjectPropertySummary(item.properties);
          return (
            <li
              className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-card px-4 py-3"
              data-testid={`library-open-object-item-${item.id}`}
              key={item.id}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-foreground">{item.title}</span>
                {item.tags.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {item.tags.map((tag) => (
                      <TagPill key={tag} size="sm" tag={tag} />
                    ))}
                  </div>
                ) : null}
              </div>
              {item.summary ? (
                <p className="text-xs leading-relaxed text-muted-foreground">{item.summary}</p>
              ) : null}
              {propertySummary.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {propertySummary.map((entry) => (
                    <Badge key={entry.key} size="sm" variant="outline">
                      {entry.key}: {entry.value}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background"
      data-testid="library-open-object-view"
    >
      <div
        className={`flex flex-col gap-4 py-6 ${resolveWidthContainerClass({
          kind: "single-column",
          canvasWidth,
        })}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="truncate text-base font-semibold tracking-tight text-foreground">
              {view.name}
            </h1>
            <Badge size="sm" variant="secondary">
              {t("library.openObjectViewTypeBadge", { type: typeLabel })}
            </Badge>
            {!query.isPending && !query.isError ? (
              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                {t("library.openObjectViewCount", { count: items.length })}
              </span>
            ) : null}
          </div>
          <Button
            data-testid="library-open-object-back-btn"
            onClick={onBackToAllDocuments}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("library.openObjectViewBackToAll")}
          </Button>
        </div>

        {body}
      </div>
    </div>
  );
}

function LibraryMainSurface({
  surfaceTab,
  state,
  urlState,
  onUrlStateChange,
  onHighlightsSummaryChange,
  explicitDocParam,
  scrollToDocIdRef,
  studioScrollRef,
  listScrollRef,
  onOpenSchemaDialog,
}: {
  readonly surfaceTab: "documents" | "highlights";
  readonly state: LibraryWorkspaceState;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onHighlightsSummaryChange: (summary: LibraryHighlightsSummary | null) => void;
  readonly explicitDocParam: boolean;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly studioScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly listScrollRef: React.RefObject<HTMLDivElement | null>;
  readonly onOpenSchemaDialog: () => void;
}): React.ReactElement {
  if (surfaceTab === "highlights") {
    return (
      <LibraryHighlightsMode
        activeSpaceId={state.activeSpace?.id}
        isReadOnly={state.isReadOnly}
        onOpenDocument={(docId, opts) =>
          state.navigation.openDocument(
            docId,
            opts?.commentId ? { comment: opts.commentId } : undefined,
          )
        }
        onOpenProject={(projectId) => state.navigation.openProject(projectId)}
        onOpenTasks={(opts) => state.navigation.openTasks(opts)}
        onSummaryChange={onHighlightsSummaryChange}
        onUrlStateChange={onUrlStateChange}
        spaces={state.spaces}
        tagFilter={state.tagFilter}
        urlState={urlState}
      />
    );
  }
  if (state.viewMode !== LIBRARY_VIEW_MODES.byKey.List && !explicitDocParam) {
    return (
      <LibraryStudioContentPane
        onOpenSchemaDialog={onOpenSchemaDialog}
        scrollToDocIdRef={scrollToDocIdRef}
        state={state}
        studioScrollRef={studioScrollRef}
      />
    );
  }
  if (!state.displayOptions.showSplitPreview && !explicitDocParam) {
    return (
      <div
        className="flex min-h-0 w-full flex-1 flex-col"
        data-testid="library-full-width-list"
      >
        <LibraryListMode
          contentContainerClassName={resolveWidthContainerClass({
            kind: "single-column",
            canvasWidth: state.canvasWidth,
          })}
          listScrollRef={listScrollRef}
          scrollToDocIdRef={scrollToDocIdRef}
          state={state}
        />
      </div>
    );
  }
  return (
    <LibrarySplitMasterDetail
      listScrollRef={listScrollRef}
      scrollToDocIdRef={scrollToDocIdRef}
      state={state}
    />
  );
}

function LibraryWorkspaceDialogs({
  state,
  schemaDialogOpen,
  setSchemaDialogOpen,
  healthAuditOpen,
  setHealthAuditOpen,
}: {
  readonly state: LibraryWorkspaceState;
  readonly schemaDialogOpen: boolean;
  readonly setSchemaDialogOpen: (open: boolean) => void;
  readonly healthAuditOpen: boolean;
  readonly setHealthAuditOpen: (open: boolean) => void;
}): React.ReactElement {
  const { activeSpace, isReadOnly, navigation } = state;
  return (
    <>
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
    </>
  );
}

function useLibraryUnifiedFilterModel(state: LibraryWorkspaceState): {
  readonly filterDimensions: readonly FilterDimensionDefinition[];
  readonly filterRules: readonly ActiveFilterRule[];
  readonly handleFilterRulesChange: (next: readonly ActiveFilterRule[]) => void;
} {
  const filterDimensions = useLibraryFilterDimensions(state);
  return {
    filterDimensions,
    filterRules: state.filterRules,
    handleFilterRulesChange: state.setFilterRules,
  };
}

function LibraryPdfFileInput({
  isReadOnly,
  pdfInputRef,
  activeSpaceId,
  onUploadPdf,
}: {
  readonly isReadOnly: boolean;
  readonly pdfInputRef: React.RefObject<HTMLInputElement | null>;
  readonly activeSpaceId: SpaceId | undefined;
  readonly onUploadPdf: (file: File, spaceId: SpaceId | undefined) => void;
}): React.ReactElement | null {
  if (isReadOnly) return null;
  return (
    <input
      accept=".pdf,application/pdf"
      className="hidden"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) onUploadPdf(file, activeSpaceId);
      }}
      ref={pdfInputRef}
      type="file"
    />
  );
}

function DocumentListViewInner(props: DocumentListViewProps = {}): React.ReactElement {
  const scrollToDocIdRef = useRef<((docId: DocumentId) => void) | null>(null);
  const studioScrollRef = useRef<HTMLDivElement>(null);
  const listScrollRef = useRef<HTMLDivElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [healthAuditOpen, setHealthAuditOpen] = useState(false);
  const [highlightsSummary, setHighlightsSummary] = useState<LibraryHighlightsSummary | null>(null);
  const [localSurfaceTab, setLocalSurfaceTab] = useState<"documents" | "highlights">(
    () => props.urlState?.surface ?? "documents",
  );
  const surfaceTab = props.urlState?.surface ?? localSurfaceTab;
  const handleSurfaceTabChange = (next: "documents" | "highlights"): void => {
    setLocalSurfaceTab(next);
    props.onUrlStateChange?.({ surface: next });
  };
  const isEmbeddedInSpaceHubContext = useIsEmbeddedInSpaceHub();
  const embeddedInSpaceHub = props.embeddedInSpaceHub ?? isEmbeddedInSpaceHubContext;

  const state = useLibraryWorkspace({
    ...props,
    embeddedInSpaceHub,
    scrollToDocIdRef,
    getScrollTop: () =>
      studioScrollRef.current?.scrollTop ?? listScrollRef.current?.scrollTop ?? 0,
  });
  const {
    t,
    navigation,
    isReadOnly,
    viewMode,
    selectedDocId,
    setSelectedDocIds,
    activeSpace,
    selectedDocs,
  } = state;
  const { filterDimensions, filterRules, handleFilterRulesChange } = useLibraryUnifiedFilterModel(state);

  useWorkspaceListReturnRestore({
    restoreKey: buildCurrentRouteRestoreKey(),
    isReady: surfaceTab === "documents" && !state.docsQuery.isPending && state.filteredDocs.length > 0,
    getScrollContainer: () =>
      viewMode === LIBRARY_VIEW_MODES.byKey.List ? listScrollRef.current : studioScrollRef.current,
    getItemElement: (id) => {
      const fromRef = state.itemRefs.current.get(id as DocumentId);
      if (fromRef) return fromRef;
      const container = viewMode === LIBRARY_VIEW_MODES.byKey.List ? listScrollRef.current : studioScrollRef.current;
      if (!container) return null;
      const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(id) : id;
      return container.querySelector<HTMLElement>(
        `[data-library-row-doc="${escaped}"], [data-doc-id="${escaped}"]`,
      );
    },
    onScrollToItem: (id) => scrollToDocIdRef.current?.(id as DocumentId),
  });

  const saveContextPackMutation = useSaveContextPackMutation(() => setSelectedDocIds(new Set()));
  const uploadPdfMutation = useUploadLibraryPdfMutation((docId) => navigation.openDocument(docId));
  const activeInspectorDocId = selectedDocId ?? undefined;
  const activeInspectorDoc = useInkadeDocument(activeInspectorDocId).data ?? null;
  const [annotationActiveCommentId, setAnnotationActiveCommentId] =
    useState<EntityCommentId | null>(null);
  const [annotationStatusFilter, setAnnotationStatusFilter] =
    useState<MarginaliaStatusFilter>("all");
  useEffect(() => {
    setAnnotationActiveCommentId(null);
  }, [activeInspectorDocId]);
  const annotationUi = useDocumentAnnotationUiState({
    documentId: activeInspectorDocId ?? null,
    activeCommentId: annotationActiveCommentId,
    setActiveCommentId: setAnnotationActiveCommentId,
    statusFilter: annotationStatusFilter,
    setStatusFilter: setAnnotationStatusFilter,
  });
  const showsInlineDocumentDetail = Boolean(props.urlState?.doc) ||
    (state.viewMode === LIBRARY_VIEW_MODES.byKey.List && Boolean(state.displayOptions.showSplitPreview));
  const reviewHost = useDocumentReviewRequestHost(
    showsInlineDocumentDetail ? null : activeInspectorDocId ?? null,
    { enabled: !showsInlineDocumentDetail },
  );
  const showHistoryReview = reviewHost.open && activeInspectorDoc && !showsInlineDocumentDetail;

  const activeOpenObjectView = state.activeOpenObjectView;
  const handleBackToAllDocuments = (): void => {
    if (props.onUrlStateChange) {
      props.onUrlStateChange({
        viewId: undefined,
        spaceId: undefined,
        kind: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        q: undefined,
        filter: undefined,
      });
      return;
    }
    navigation.openLibrary();
  };

  if (activeOpenObjectView) {
    return (
      <DocumentAnnotationUiProvider value={annotationUi}>
        <WorkspaceLayout paneManaged rightRail={{ inspectorDocument: null }}>
          <OpenObjectSavedViewSurface
            canvasWidth={state.canvasWidth}
            onBackToAllDocuments={handleBackToAllDocuments}
            t={t}
            view={activeOpenObjectView}
          />
        </WorkspaceLayout>
      </DocumentAnnotationUiProvider>
    );
  }

  return (
    <DocumentAnnotationUiProvider value={annotationUi}>
    <WorkspaceLayout
      header={
        <LibraryToolbarHeader
          embeddedInSpaceHub={embeddedInSpaceHub}
          filterSlot={
            surfaceTab === "documents" ? (
              <UnifiedFilterTrigger
                align="end"
                compact
                dimensions={filterDimensions}
                onChangeRules={handleFilterRulesChange}
                rules={filterRules}
                size="sm"
                testId="library-filter-trigger"
              />
            ) : undefined
          }
          highlightsSummary={surfaceTab === "highlights" ? highlightsSummary : undefined}
          onOpenHealthAudit={() => setHealthAuditOpen(true)}
          onOpenSchemaDialog={() => setSchemaDialogOpen(true)}
          onSurfaceTabChange={handleSurfaceTabChange}
          onTriggerPdfUpload={() => pdfInputRef.current?.click()}
          state={state}
          surfaceTab={surfaceTab}
          uploadingPdf={uploadPdfMutation.isPending}
        />
      }
      paneManaged
      rightRail={{ inspectorDocument: activeInspectorDoc }}
    >
      <div className="flex h-full min-h-0 flex-col bg-background">
        {showHistoryReview && activeInspectorDoc ? (
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <DocumentHistoryReviewView
              doc={activeInspectorDoc}
              isReadOnly={isReadOnly}
              onClearReviewRequest={reviewHost.clearRequest}
              onClose={reviewHost.close}
              reviewRequest={reviewHost.request}
            />
          </div>
        ) : (
        <>
        {surfaceTab === "documents" ? (
          <UnifiedFilterChipsBar
            dimensions={filterDimensions}
            lockedDimensionIds={state.isSpaceScopeLocked ? [LIBRARY_RULE_SPACE] : undefined}
            onChangeRules={handleFilterRulesChange}
            onClearAll={state.handleResetFilters}
            onSaveView={
              !isReadOnly
                ? () =>
                    useWorkspaceShellStore.getState().openSavedViewDialog({
                      spaceId: state.spaceFilterId ?? null,
                      kind: state.kindFilter === "all" ? null : state.kindFilter,
                      tag: state.tagFilter ?? "",
                      pinnedOnly: state.pinnedOnly,
                      unreadOnly: state.unreadOnly,
                      displayMode: state.currentDisplayMode,
                      groupByField: state.boardGroupByField ?? "",
                      filterRules: toCanonicalFilterRules(state.filterRules),
                      searchText: state.searchText,
                      sortRules: state.tableSortRules,
                      visibleColumns: state.tableVisibleColumns,
                      columnWidths: state.tableColumnWidths,
                    })
                : undefined
            }
            rules={filterRules}
            testId="library-active-filter-chips"
          />
        ) : null}
        <LibraryPdfFileInput
          activeSpaceId={activeSpace?.id}
          isReadOnly={isReadOnly}
          onUploadPdf={(file, spaceId) => uploadPdfMutation.mutate({ file, spaceId })}
          pdfInputRef={pdfInputRef}
        />
        <LibraryMainSurface
          explicitDocParam={Boolean(props.urlState?.doc)}
          listScrollRef={listScrollRef}
          onHighlightsSummaryChange={setHighlightsSummary}
          onOpenSchemaDialog={() => setSchemaDialogOpen(true)}
          onUrlStateChange={props.onUrlStateChange}
          scrollToDocIdRef={scrollToDocIdRef}
          state={state}
          studioScrollRef={studioScrollRef}
          surfaceTab={surfaceTab}
          urlState={props.urlState}
        />
        <LibraryWorkspaceDialogs
          healthAuditOpen={healthAuditOpen}
          schemaDialogOpen={schemaDialogOpen}
          setHealthAuditOpen={setHealthAuditOpen}
          setSchemaDialogOpen={setSchemaDialogOpen}
          state={state}
        />
        <LibraryBulkBarOverlay
          onSaveContextPack={() => {
            const packName = activeSpace
              ? `${activeSpace.name} (${selectedDocs.length})`
              : `${t("library.title")} (${selectedDocs.length})`;
            saveContextPackMutation.mutate({ name: packName, docIds: selectedDocs.map((d) => d.id) });
          }}
          savePackPending={saveContextPackMutation.isPending}
          state={state}
        />
        </>
        )}
      </div>
    </WorkspaceLayout>
    </DocumentAnnotationUiProvider>
  );
}

export function DocumentListView(props: DocumentListViewProps = {}): React.ReactElement {
  return (
    <HotkeysProvider scope="view:library">
      <DocumentListViewInner {...props} />
    </HotkeysProvider>
  );
}
