import {
  asTaskId,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentId,
  type ViewQueryRequestInput,
} from "@inkade/core";
import {
  DocumentCanvasFrame,
  DocumentFindBar,
  MarginaliaOverlay,
  partitionMarginaliaComments,
  readBindingQuote,
  type MarginaliaAnchorPosition,
} from "@inkade/editor/core";
import { isInkadeApiError } from "@inkade/sdk";
import {
  useInkadeEntityLinks,
  useInkadeTasks,
  useInkadeWorkflowStates,
  useOptionalSyncEngine,
  useSyncMergeReviews,
} from "@inkade/sdk/react";
import { cn, ScrollArea } from "@inkade/ui";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import { DocumentHistoryReviewView } from "./history/DocumentHistoryReviewView.tsx";
import {
  useDocumentReviewRequestHost,
  type DocumentReviewRequestSnapshot,
} from "./history/useDocumentReviewRequestHost.ts";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { DocumentDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { AutoMergeReviewBanner } from "../sync/index.ts";
import { renderDetailDialogs, type DetailClientCallbacks } from "./document-detail-dialogs.tsx";
import { buildDocumentHeaderProps, buildDocumentReviewProps } from "./document-detail-view-props.ts";
import { DocumentDetailStage } from "./DocumentDetailStage.tsx";
import {
  buildDocumentRailMarginaliaProps,
  type LinkedCommentTaskSummary,
} from "./document-marginalia-bridge.ts";
import {
  DocumentAnnotationUiProvider,
  useDocumentAnnotationUi,
  useDocumentAnnotationUiState,
  useOptionalDocumentAnnotationUi,
  type DocumentAnnotationUiState,
} from "../shared/document-annotation-ui-context.tsx";
import { DocumentHeaderBar, type DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";
import { DocumentOutlineSidebarPanel } from "./DocumentOutlineSidebarPanel.tsx";
import { DocumentReviewPanels } from "./DocumentReviewPanels.tsx";
import { EmbeddedDocumentBacklinks } from "./EmbeddedDocumentBacklinks.tsx";
import { NewDocStarterStrip } from "./NewDocStarterStrip.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import { type DocumentDetailViewProps, EMPTY_BINDINGS, EMPTY_COMMENTS } from "./types.ts";
import { type DocumentDetailState, useDocumentDetailState } from "./useDocumentDetailState.ts";

export type { DocumentDetailViewProps };

function buildDetailCanvasHeader(params: {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly supportsDirectMarkdown: boolean;
  readonly mergeReviews: ReturnType<typeof useSyncMergeReviews>["mergeReviews"];
  readonly onDismissMergeReview: (reviewId: string) => Promise<void>;
  readonly onRollbackMergeReview: (reviewId: string) => Promise<void>;
}): React.ReactElement {
  const { state, doc, supportsDirectMarkdown, mergeReviews, onDismissMergeReview, onRollbackMergeReview } = params;
  const { navigation, draft, stage, dialogs } = state;
  return (
    <>
      <DocumentHeaderBar {...buildDocumentHeaderProps(state, "hero")} />
      {draft.showStarterStrip && (
        <NewDocStarterStrip
          activeKind={draft.kind} busy={draft.starterBusy} initialStarterAction={draft.initialStarterAction}
          onApplyTemplate={(tplId) => void draft.handleStarterApplyTemplate(tplId)}
          onClipUrl={(url) => void draft.handleStarterClipUrl(url)} onImportFile={(file) => void draft.handleStarterImportFile(file)}
          onSelectBlankArticle={draft.handleStarterSelectBlankArticle} onSelectOutline={draft.handleStarterSelectOutline}
          onVoiceTranscribed={(res) => { if (res.document) navigation.openDocument(res.document.id); }}
          spaceId={doc.spaceId} templates={dialogs.allTemplatesQuery.data ?? []} userNotesMarkdown={draft.markdown}
        />
      )}
      {mergeReviews.length > 0 ? <AutoMergeReviewBanner onDismiss={onDismissMergeReview} onRollback={onRollbackMergeReview} reviews={mergeReviews} /> : null}
      <DocumentReviewPanels {...buildDocumentReviewProps(state)} />
      {supportsDirectMarkdown && !stage.editing && (
        <DocumentFindBar canReplace={false} containerRef={stage.primaryContentRef} onClose={() => stage.setFindOpen(false)} open={stage.findOpen} />
      )}
    </>
  );
}

function DetailScrollCanvas({
  state, doc, supportsDirectMarkdown, marginRailNode, canvasHeader,
  hoveredCommentId, linkedTasksByCommentId, setHoveredCommentId, setReaderAnchorPositions,
  onMarginRailFitChange, marginRailActive, canShowMarginRail, shouldSubmitReplyOnKeyDown,
  onIssueArtifactTicket, onOpenSecuritySettings, onQueryInkadeView, onSubmitArtifactComment,
  relatedScopeDocumentIds,
}: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly supportsDirectMarkdown: boolean;
  readonly marginRailNode: React.ReactElement | undefined;
  readonly canvasHeader: React.ReactElement;
  readonly relatedScopeDocumentIds?: ReadonlySet<DocumentId> | undefined;
  readonly hoveredCommentId: EntityCommentId | null;
  readonly linkedTasksByCommentId?: Readonly<Record<string, readonly LinkedCommentTaskSummary[]>> | undefined;
  readonly setHoveredCommentId: React.Dispatch<React.SetStateAction<EntityCommentId | null>>;
  readonly setReaderAnchorPositions: React.Dispatch<React.SetStateAction<readonly MarginaliaAnchorPosition[]>>;
  readonly onMarginRailFitChange: (fits: boolean) => void;
  readonly marginRailActive: boolean;
  readonly canShowMarginRail: boolean;
  readonly shouldSubmitReplyOnKeyDown: (event: React.KeyboardEvent) => boolean;
}): React.ReactElement {
  const { t, navigation, stage } = state;
  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      <ScrollArea className="h-full min-h-0 w-full min-w-0" contentClassName="w-full min-w-0 max-w-full" overscrollContain viewportClassName="overflow-x-hidden" viewportRef={stage.primaryScrollRef}>
        <DocumentCanvasFrame
          compactTop={Boolean(stage.pdfAsset || state.embeddedInList)}
          fontFamily={stage.typographyPrefs.fontFamily}
          fullBleed={Boolean(stage.pdfAsset)}
          hasMarginRail={canShowMarginRail}
          header={canvasHeader}
          mainClassName={stage.typographyPrefs.measure === "full" && stage.toc.length >= 2 ? "xl:pr-20" : undefined}
          marginRail={marginRailNode}
          measure={stage.typographyPrefs.measure}
          onMarginRailFitChange={onMarginRailFitChange}
          paper={stage.typographyPrefs.paper}
        >
          <div
            className="min-w-0 max-w-full"
            data-reader-font={stage.typographyPrefs.fontFamily}
            data-reader-measure={stage.typographyPrefs.measure}
            ref={stage.primaryContentRef}
            style={{ fontFamily: stage.typographyPrefs.fontFamily === "serif" ? "var(--font-serif)" : stage.typographyPrefs.fontFamily === "mono" ? "var(--font-mono)" : undefined }}
          >
            <DocumentDetailStage
              doc={doc}
              hoveredCommentId={hoveredCommentId}
              linkedTasksByCommentId={linkedTasksByCommentId}
              marginRailActive={marginRailActive}
              onHoverComment={setHoveredCommentId}
              onIssueArtifactTicket={onIssueArtifactTicket}
              onOpenSecuritySettings={onOpenSecuritySettings}
              onQueryInkadeView={onQueryInkadeView}
              onReaderAnchorPositionsChange={setReaderAnchorPositions}
              onSubmitArtifactComment={onSubmitArtifactComment}
              shouldSubmitReplyOnKeyDown={shouldSubmitReplyOnKeyDown}
              state={state}
            />
            {Boolean(state.documentId) && !stage.pdfAsset && (
              <EmbeddedDocumentBacklinks doc={doc} isReadOnly={state.isReadOnly} onNavigate={(sourceDocumentId, sourceNodeId) => navigation.openDocument(sourceDocumentId, sourceNodeId ? { nodeId: sourceNodeId } : undefined)} scopeDocumentIds={relatedScopeDocumentIds} spaces={state.spaces} workspaceDocs={state.workspaceDocs} />
            )}
          </div>
        </DocumentCanvasFrame>
      </ScrollArea>
      {supportsDirectMarkdown && stage.toc.length >= 2 && (
        <div
          className={cn(
            "pointer-events-auto absolute top-1/2 z-10 hidden -translate-y-1/2",
            state.isSplitOpen ? "2xl:block" : "xl:block",
            marginRailActive ? "left-3 xl:left-5" : "right-6 xl:right-8",
          )}
          data-scrubber-side={marginRailActive ? "left" : "right"}
        >
          <OutlineTickScrubber
            ariaLabel={t("reader.tickScrubberAria")}
            isSplitOpen={state.isSplitOpen}
            onScrollToHeading={stage.scrollToHeading}
            outlineTitle={t("reader.sidebarOutlineTitle")}
            side={marginRailActive ? "left" : "right"}
            store={stage.activeHeadingStore}
            toc={stage.toc}
          />
        </div>
      )}
    </div>
  );
}

function useLinkedTasksByCommentId(
  doc: DocumentRecord,
  enabled: boolean,
  untitledLabel: string,
): Readonly<Record<string, readonly LinkedCommentTaskSummary[]>> {
  const linksQuery = useInkadeEntityLinks({ dstType: "document", dstId: doc.id }, { enabled });
  const tasksQuery = useInkadeTasks({ spaceId: doc.spaceId, includeCompleted: true, limit: 200 }, { enabled });
  const statesQuery = useInkadeWorkflowStates({}, { enabled });

  return useMemo(() => {
    const links = linksQuery.data ?? [];
    if (links.length === 0) return {};
    const taskById = new Map((tasksQuery.data ?? []).map((task) => [task.id, task]));
    const stateById = new Map((statesQuery.data ?? []).map((s) => [s.id, s]));
    const map: Record<string, LinkedCommentTaskSummary[]> = {};
    for (const link of links) {
      if (link.srcType !== "task" || link.dstId !== doc.id) continue;
      const commentId = link.anchor?.blockKey;
      if (!commentId) continue;
      const task = taskById.get(asTaskId(link.srcId));
      if (!task || task.trashedAt !== null) continue;
      const wfState = stateById.get(task.statusId);
      const list = map[commentId] ?? (map[commentId] = []);
      list.push({
        id: task.id,
        title: task.title.trim() || untitledLabel,
        completed: task.completedAt !== null || wfState?.category === "completed",
      });
    }
    return map;
  }, [doc.id, linksQuery.data, statesQuery.data, tasksQuery.data, untitledLabel]);
}

function DocumentDetailBodyContent({
  state, doc, headerBarProps, supportsDirectMarkdown, mergeReviews,
  onDismissMergeReview, onRollbackMergeReview,
  onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings,
  relatedScopeDocumentIds,
  historyReviewOpen,
  historyReviewRequest,
  onClearHistoryReviewRequest,
  onCloseHistoryReview,
}: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly headerBarProps: DocumentHeaderBarProps;
  readonly supportsDirectMarkdown: boolean;
  readonly relatedScopeDocumentIds?: ReadonlySet<DocumentId> | undefined;
  readonly mergeReviews: ReturnType<typeof useSyncMergeReviews>["mergeReviews"];
  readonly onDismissMergeReview: (reviewId: string) => Promise<void>;
  readonly onRollbackMergeReview: (reviewId: string) => Promise<void>;
  readonly historyReviewOpen: boolean;
  readonly historyReviewRequest: DocumentReviewRequestSnapshot | null;
  readonly onClearHistoryReviewRequest: () => void;
  readonly onCloseHistoryReview: () => void;
}): React.ReactElement {
  const { t, stage, review } = state;
  const annotationUi = useDocumentAnnotationUi();
  const sendMessageKey = useSendMessageKey();
  const [readerAnchorPositions, setReaderAnchorPositions] = useState<readonly MarginaliaAnchorPosition[]>([]);
  const [hoveredCommentId, setHoveredCommentId] = useState<EntityCommentId | null>(null);
  const [marginRailActive, setMarginRailActive] = useState(false);

  const shouldSubmitReplyOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const linkedTasksByCommentId = useLinkedTasksByCommentId(doc, Boolean(state.documentId && !stage.pdfAsset), t("common.untitled"));
  const sharedComments = review.activeComments ?? EMPTY_COMMENTS;
  const sharedBindings = review.bindingsQuery.data ?? EMPTY_BINDINGS;
  const { anchoredComments } = useMemo(() => partitionMarginaliaComments(sharedComments), [sharedComments]);
  const canShowMarginRail =
    supportsDirectMarkdown && !stage.pdfAsset && !state.anyRightRailOpen && !state.isSplitOpen && stage.typographyPrefs.measure !== "full" &&
    (anchoredComments.length > 0 || sharedBindings.some((b) => Boolean(readBindingQuote(b))));

  const effectiveMarginRailActive = canShowMarginRail && marginRailActive;
  const anchorPositions = stage.editing ? stage.editorAnchorPositions : readerAnchorPositions;
  const marginRailNode = canShowMarginRail ? (
    <MarginaliaOverlay
      {...buildDocumentRailMarginaliaProps({
        state,
        doc,
        anchorPositions,
        hoveredCommentId,
        linkedTasksByCommentId,
        onHoverComment: setHoveredCommentId,
        shouldSubmitOnKeyDown: shouldSubmitReplyOnKeyDown,
        annotationUi,
      })}
    />
  ) : undefined;

  const canvasHeader = buildDetailCanvasHeader({
    state,
    doc,
    supportsDirectMarkdown,
    mergeReviews,
    onDismissMergeReview,
    onRollbackMergeReview,
  });

  if (historyReviewOpen) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        {state.embeddedInList && <DocumentHeaderBar {...headerBarProps} />}
        <DocumentHistoryReviewView
          doc={doc}
          isReadOnly={state.isReadOnly}
          onClearReviewRequest={onClearHistoryReviewRequest}
          onClose={onCloseHistoryReview}
          overlayOwnerId={state.overlayOwnerId}
          reviewRequest={historyReviewRequest}
        />
        {renderDetailDialogs({
          state, doc, supportsDirectMarkdown,
          onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings,
        })}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        {state.embeddedInList && <DocumentHeaderBar {...headerBarProps} />}
        <DetailScrollCanvas
          canShowMarginRail={canShowMarginRail}
          canvasHeader={canvasHeader}
          doc={doc}
          hoveredCommentId={hoveredCommentId}
          linkedTasksByCommentId={linkedTasksByCommentId}
          marginRailActive={effectiveMarginRailActive}
          marginRailNode={marginRailNode}
          onIssueArtifactTicket={onIssueArtifactTicket}
          onMarginRailFitChange={setMarginRailActive}
          onOpenSecuritySettings={onOpenSecuritySettings}
          onQueryInkadeView={onQueryInkadeView}
          onSubmitArtifactComment={onSubmitArtifactComment}
          relatedScopeDocumentIds={relatedScopeDocumentIds}
          setHoveredCommentId={setHoveredCommentId}
          setReaderAnchorPositions={setReaderAnchorPositions}
          shouldSubmitReplyOnKeyDown={shouldSubmitReplyOnKeyDown}
          state={state}
          supportsDirectMarkdown={supportsDirectMarkdown}
        />
      </div>
      {renderDetailDialogs({
        state,
        doc,
        supportsDirectMarkdown,
        onQueryInkadeView,
        onIssueArtifactTicket,
        onSubmitArtifactComment,
        onOpenSecuritySettings,
      })}
    </div>
  );
}

function isDocumentNotFoundError(error: unknown): boolean {
  if (isInkadeApiError(error)) return error.status === 404 || error.code === "NOT_FOUND";
  if (typeof error === "object" && error !== null && "status" in error && Reflect.get(error, "status") === 404) return true;
  return error instanceof Error && (/not found/i.test(error.message) || /\b404\b/.test(error.message));
}

function DocumentDetailViewWithState({
  props,
  state,
  annotationUi,
}: {
  readonly props: DocumentDetailViewProps;
  readonly state: DocumentDetailState;
  readonly annotationUi: DocumentAnnotationUiState;
}): React.ReactElement {
  useKatexStylesheet();
  const { t, client, navigation, docQuery, doc, stage, review } = state;
  const syncCtx = useOptionalSyncEngine();
  const mergeReviewsState = useSyncMergeReviews(state.documentId);

  const handleRollbackMergeReview = useCallback(async (reviewId: string) => {
    if (!syncCtx?.engine) return;
    await syncCtx.engine.rollbackMergeReview(reviewId);
    inkadeNotifier.success(t("sync.mergeRollback"));
  }, [syncCtx?.engine, t]);
  const handleDismissMergeReview = useCallback(async (reviewId: string) => {
    if (!syncCtx?.engine) return;
    await syncCtx.engine.dismissMergeReview(reviewId);
  }, [syncCtx?.engine]);

  const handleQueryInkadeView = useCallback((spec: ViewQueryRequestInput) => client.views.query(spec), [client]);
  const handleIssueArtifactTicket = useCallback((id: Parameters<typeof client.artifacts.issueSandboxTicket>[0]) => client.artifacts.issueSandboxTicket(id), [client]);
  const handleSubmitArtifactComment = useCallback((id: Parameters<typeof client.artifacts.submitComment>[0], input: Parameters<typeof client.artifacts.submitComment>[1]) => client.artifacts.submitComment(id, input), [client]);
  const handleOpenSecuritySettings = useCallback(() => navigation.openSettings?.("security"), [navigation]);

  const supportsDirectMarkdown = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsDirectMarkdownEdit : false;
  const isDailyOutline = Boolean(doc && !supportsDirectMarkdown && doc.dailyDate);
  const reviewHost = useDocumentReviewRequestHost(doc?.id ?? null, { enabled: !isDailyOutline });
  const setHistoryReviewOpen = review.setHistoryReviewOpen;
  useEffect(() => {
    setHistoryReviewOpen(false);
  }, [setHistoryReviewOpen, state.documentId]);

  const wrapWorkspace = (content: React.ReactElement, header?: React.ReactElement): React.ReactElement => {
    const layout = state.embeddedInList ? content : (
      <WorkspaceLayout
        header={header} paneManaged
        {...(doc && state.documentId ? { rightRail: { toc: <DocumentOutlineSidebarPanel bindings={review.bindingsQuery.data ?? EMPTY_BINDINGS} comments={review.activeComments ?? EMPTY_COMMENTS} onOpenThreadsTab={state.handleOpenThreadsTab} onScrollToComment={stage.scrollToComment} onScrollToHeading={stage.scrollToHeading} store={stage.activeHeadingStore} toc={stage.toc} />, inspectorDocument: doc } } : {})}
      >{content}</WorkspaceLayout>
    );
    return <DocumentAnnotationUiProvider value={annotationUi}>{layout}</DocumentAnnotationUiProvider>;
  };

  if (!doc && docQuery.isPending) return wrapWorkspace(<DocumentDetailSkeleton isSplitOpen={state.isLgUp && stage.splitMode !== "closed"} />);
  if (!doc) {
    const isError = docQuery.isError;
    const notFound = !isError || isDocumentNotFoundError(docQuery.error);
    const detail = isError && docQuery.error instanceof Error && docQuery.error.message.trim() ? docQuery.error.message : state.documentId;
    const backToLibrary = { label: t("document.backToLibrary"), onClick: () => navigation.openLibrary() };
    return wrapWorkspace(
      <ViewLoadErrorCard
        description={notFound ? t("document.notFoundDesc") : t("document.loadFailedDesc")}
        detail={detail}
        kind={notFound ? "not-found" : "error"}
        onRetry={isError ? () => void docQuery.refetch() : undefined}
        primaryAction={notFound ? backToLibrary : undefined}
        secondaryAction={notFound ? undefined : backToLibrary}
        testId={notFound ? "document-not-found-card" : "document-load-error-card"}
        title={notFound ? t("document.notFoundTitle") : t("document.loadFailedTitle")}
      />,
    );
  }
  if (!supportsDirectMarkdown && doc.dailyDate) {
    const commentFocusNodeId = props.focusNodeId ?? (props.focusCommentId
      ? state.review.commentsQuery.data?.find((comment) => comment.id === props.focusCommentId)?.anchor?.nodeId ?? undefined
      : undefined);
    return (
      <DailyOutlineView
        date={doc.dailyDate}
        embedded={state.embeddedInList}
        focusCommentId={props.focusCommentId}
        focusHeading={props.focusHeading}
        focusNodeId={commentFocusNodeId}
        hideHeader={state.suppressEmbeddedDailyHeader}
        readonly={state.isReadOnly}
      />
    );
  }

  const headerBarProps = buildDocumentHeaderProps(state, "bar");
  return wrapWorkspace(
    <DocumentDetailBodyContent
      doc={doc} headerBarProps={headerBarProps}
      historyReviewOpen={review.historyReviewOpen || reviewHost.open}
      historyReviewRequest={reviewHost.request}
      mergeReviews={mergeReviewsState.mergeReviews} onClearHistoryReviewRequest={reviewHost.clearRequest} onCloseHistoryReview={() => { setHistoryReviewOpen(false); reviewHost.close(); }} onDismissMergeReview={handleDismissMergeReview}
      onIssueArtifactTicket={handleIssueArtifactTicket} onOpenSecuritySettings={handleOpenSecuritySettings}
      onQueryInkadeView={handleQueryInkadeView} onRollbackMergeReview={handleRollbackMergeReview}
      onSubmitArtifactComment={handleSubmitArtifactComment} relatedScopeDocumentIds={props.relatedScopeDocumentIds} state={state} supportsDirectMarkdown={supportsDirectMarkdown}
    />,
    <DocumentHeaderBar {...headerBarProps} />,
  );
}

function DocumentDetailViewStandalone(props: DocumentDetailViewProps): React.ReactElement {
  const state = useDocumentDetailState(props);
  const annotationUi = useDocumentAnnotationUiState({
    documentId: state.documentId ?? null,
    activeCommentId: state.stage.activeCommentId,
    setActiveCommentId: state.stage.setActiveCommentId,
    statusFilter: state.stage.commentStatusFilter,
    setStatusFilter: state.stage.setCommentStatusFilter,
  });
  return <DocumentDetailViewWithState annotationUi={annotationUi} props={props} state={state} />;
}

function DocumentDetailViewShared({
  annotationUi,
  ...props
}: DocumentDetailViewProps & {
  readonly annotationUi: DocumentAnnotationUiState;
}): React.ReactElement {
  const state = useDocumentDetailState(props);
  return <DocumentDetailViewWithState annotationUi={annotationUi} props={props} state={state} />;
}

export function DocumentDetailView(props: DocumentDetailViewProps): React.ReactElement {
  const sharedAnnotationUi = useOptionalDocumentAnnotationUi();
  if (sharedAnnotationUi) {
    return <DocumentDetailViewShared annotationUi={sharedAnnotationUi} {...props} />;
  }
  return <DocumentDetailViewStandalone {...props} />;
}
