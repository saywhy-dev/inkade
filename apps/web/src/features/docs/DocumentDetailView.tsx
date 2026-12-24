import {
  READER_FONT_FAMILIES,
  READER_MEASURES,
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
import { useOptionalSyncEngine, useSyncMergeReviews } from "@inkade/client-runtime";
import { cn, resolveUserFacingError, ScrollArea } from "@inkade/ui";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import {
  buildCurrentRouteRestoreKey,
  consumeRouteContextSnapshot,
  hasSameOriginInAppHistory,
  navigateBackOrFallback,
  peekRouteContextSnapshot,
  useRegisterRouteSnapshotCapturer,
  type OptionalHistoryRouter,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { DocumentHistoryReviewView } from "./history/DocumentHistoryReviewView.tsx";
import {
  useDocumentReviewRequestHost,
  type DocumentReviewRequestSnapshot,
} from "./history/useDocumentReviewRequestHost.ts";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import {
  UnsavedBlockerOwnerProvider,
  useOptionalRouterPeekLocation,
} from "../shell/navigation.ts";
import { parseSidePeekDocParam } from "../shell/route-search.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { DocumentDetailHeaderSkeleton, DocumentDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { buildDocumentContextPackExportRequest } from "../context-pack/context-pack-export-requests.ts";
import { AutoMergeReviewBanner } from "../sync/index.ts";
import {
  useActiveDocumentCommandsStore,
  type ActiveDocumentCommandCallbacks,
  type ActiveDocumentCommandSurface,
} from "./active-document-commands-store.ts";
import { renderDetailDialogs, type DetailClientCallbacks } from "./document-detail-dialogs.tsx";
import { buildDocumentHeaderProps, buildDocumentReviewProps } from "./document-detail-view-props.ts";
import { DocumentDetailStage } from "./DocumentDetailStage.tsx";
import {
  buildDocumentRailMarginaliaProps,
  filterBindingsForDocument,
  useLinkedTasksByCommentId,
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
import { useDocumentAnnotationProviderValue } from "./useDocumentAnnotationProviderValue.ts";
import { hasInkadeViewFence } from "./useDocumentSecondaryQueries.ts";
import { useDocumentTaskEmbedHandlers } from "./useDocumentTaskEmbedHandlers.ts";

const REPLICA_PRIME_TIMEOUT_MS = 150;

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
          onSelectOutline={draft.handleStarterSelectOutline}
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
  state, doc, taskEmbed, supportsDirectMarkdown, marginRailNode, canvasHeader,
  hoveredCommentId, linkedTasksByCommentId, setHoveredCommentId, setReaderAnchorPositions,
  onMarginRailFitChange, marginRailActive, canShowMarginRail, shouldSubmitReplyOnKeyDown,
  onIssueArtifactTicket, onOpenSecuritySettings, onQueryInkadeView, onSubmitArtifactComment,
  onBeforeDetachScroll,
  onScrollViewportChange,
  relatedScopeDocumentIds,
}: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly taskEmbed: ReturnType<typeof useDocumentTaskEmbedHandlers>;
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
  readonly onBeforeDetachScroll?: ((scrollTop: number) => void) | undefined;
  readonly onScrollViewportChange?: ((el: HTMLDivElement | null) => void) | undefined;
}): React.ReactElement {
  const { t, navigation, stage } = state;
  const beforeDetachRef = useRef(onBeforeDetachScroll);
  const viewportChangeRef = useRef(onScrollViewportChange);
  useLayoutEffect(() => {
    beforeDetachRef.current = onBeforeDetachScroll;
    viewportChangeRef.current = onScrollViewportChange;
  }, [onBeforeDetachScroll, onScrollViewportChange]);
  const handleViewportRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el && stage.primaryScrollRef.current) {
        beforeDetachRef.current?.(stage.primaryScrollRef.current.scrollTop);
      }
      (stage.primaryScrollRef as { current: HTMLDivElement | null }).current = el;
      viewportChangeRef.current?.(el);
    },
    [stage.primaryScrollRef],
  );
  return (
    <div className="relative min-h-0 min-w-0 flex-1">
      <ScrollArea className="h-full min-h-0 w-full min-w-0" contentClassName="w-full min-w-0 max-w-full" lockAxis="x" overscrollContain viewportClassName="overflow-x-hidden" viewportRef={handleViewportRef}>
        <DocumentCanvasFrame
          compactTop={Boolean(stage.pdfAsset || state.embeddedInList)}
          fontFamily={stage.typographyPrefs.fontFamily}
          fullBleed={Boolean(stage.pdfAsset)}
          hasMarginRail={canShowMarginRail}
          header={canvasHeader}
          mainClassName={
            stage.typographyPrefs.measure === READER_MEASURES.byKey.Full && stage.toc.length >= 2
              ? "xl:pr-20"
              : undefined
          }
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
            style={{
              fontFamily:
                stage.typographyPrefs.fontFamily === READER_FONT_FAMILIES.byKey.Serif
                  ? "var(--font-serif)"
                  : stage.typographyPrefs.fontFamily === READER_FONT_FAMILIES.byKey.Mono
                    ? "var(--font-mono)"
                    : undefined,
            }}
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
              taskEmbed={taskEmbed}
            />
            {Boolean(state.documentId) && !stage.pdfAsset && (
              <EmbeddedDocumentBacklinks
                doc={doc}
                isReadOnly={state.isReadOnly}
                onExpandedChange={state.dialogs.setBacklinksExpanded}
                onNavigate={(sourceDocumentId, sourceNodeId) =>
                  navigation.openDocument(sourceDocumentId, sourceNodeId ? { nodeId: sourceNodeId } : undefined)
                }
                scopeDocumentIds={relatedScopeDocumentIds}
                spaces={state.spaces}
                workspaceDocs={state.workspaceDocs}
              />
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

function DocumentDetailBodyContent({
  state, doc, headerBarProps, supportsDirectMarkdown, mergeReviews,
  onDismissMergeReview, onRollbackMergeReview,
  onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings,
  relatedScopeDocumentIds,
  workspaceDocsPropDefined,
  historyReviewOpen,
  historyReviewRequest,
  onClearHistoryReviewRequest,
  onCloseHistoryReview,
  onBeforeDetachScroll,
  onScrollViewportChange,
}: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly headerBarProps: DocumentHeaderBarProps;
  readonly supportsDirectMarkdown: boolean;
  readonly relatedScopeDocumentIds?: ReadonlySet<DocumentId> | undefined;
  readonly workspaceDocsPropDefined: boolean;
  readonly mergeReviews: ReturnType<typeof useSyncMergeReviews>["mergeReviews"];
  readonly onDismissMergeReview: (reviewId: string) => Promise<void>;
  readonly onRollbackMergeReview: (reviewId: string) => Promise<void>;
  readonly historyReviewOpen: boolean;
  readonly historyReviewRequest: DocumentReviewRequestSnapshot | null;
  readonly onClearHistoryReviewRequest: () => void;
  readonly onCloseHistoryReview: () => void;
  readonly onBeforeDetachScroll?: ((scrollTop: number) => void) | undefined;
  readonly onScrollViewportChange?: ((el: HTMLDivElement | null) => void) | undefined;
}): React.ReactElement {
  const { t, stage, review } = state;
  const annotationUi = useDocumentAnnotationUi();
  const sendMessageKey = useSendMessageKey();
  const [readerAnchorPositions, setReaderAnchorPositions] = useState<readonly MarginaliaAnchorPosition[]>([]);
  const [hoveredCommentId, setHoveredCommentId] = useState<EntityCommentId | null>(null);
  const [marginRailActive, setMarginRailActive] = useState(false);
  const [primedExpiredDocId, setPrimedExpiredDocId] = useState<DocumentId | null>(null);
  const [promotedDraftSessionKey, setPromotedDraftSessionKey] = useState<string | null>(() =>
    state.draft.isDraftRoute ? state.stage.editorSessionKey : null,
  );
  useLayoutEffect(() => {
    if (state.draft.isDraftRoute) {
      setPromotedDraftSessionKey(state.stage.editorSessionKey);
    }
  }, [state.draft.isDraftRoute, state.stage.editorSessionKey]);
  const isPromotedLiveDraft = promotedDraftSessionKey === state.stage.editorSessionKey;

  const hasViewFence = useMemo(() => hasInkadeViewFence(doc.contentMarkdown), [doc.contentMarkdown]);
  const waitingComments = Boolean(
    supportsDirectMarkdown &&
      !stage.pdfAsset &&
      state.documentId &&
      !state.pendingCreate &&
      review.commentsQuery.data === undefined &&
      !review.commentsQuery.isError,
  );
  const waitingViewDocs = Boolean(
    hasViewFence &&
      !workspaceDocsPropDefined &&
      state.allDocsQuery.data === undefined &&
      !state.allDocsQuery.isError,
  );
  const waitingSpaceSchema = Boolean(
    state.documentId && !stage.pdfAsset && state.spaceSchemaLoading,
  );
  const needsReplicaPrime =
    !isPromotedLiveDraft && (waitingComments || waitingViewDocs || waitingSpaceSchema);

  useEffect(() => {
    if (!needsReplicaPrime || primedExpiredDocId === doc.id) return;
    const timer = window.setTimeout(() => {
      setPrimedExpiredDocId(doc.id);
    }, REPLICA_PRIME_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [doc.id, needsReplicaPrime, primedExpiredDocId]);

  const shouldSubmitReplyOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const linkedTasksByCommentId = useLinkedTasksByCommentId(doc, Boolean(state.documentId && !stage.pdfAsset), t("common.untitled"));
  const taskEmbed = useDocumentTaskEmbedHandlers(state, doc);
  const sharedComments = review.activeComments ?? EMPTY_COMMENTS;
  const sharedBindings = useMemo(
    () => filterBindingsForDocument(review.bindingsQuery, doc.id),
    [doc.id, review.bindingsQuery],
  );
  const { anchoredComments } = useMemo(() => partitionMarginaliaComments(sharedComments), [sharedComments]);
  const canShowMarginRail =
    supportsDirectMarkdown &&
    !stage.pdfAsset &&
    !state.anyRightRailOpen &&
    !state.isSplitOpen &&
    stage.typographyPrefs.measure !== READER_MEASURES.byKey.Full &&
    (anchoredComments.length > 0 || sharedBindings.some((b) => Boolean(readBindingQuote(b))));

  if (!historyReviewOpen && needsReplicaPrime && primedExpiredDocId !== doc.id) {
    return (
      <DocumentDetailSkeleton
        compact={state.embeddedInList}
        isSplitOpen={state.isSplitOpen}
      />
    );
  }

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
          state, doc, supportsDirectMarkdown, resolveTask: taskEmbed.resolveTask,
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
          onBeforeDetachScroll={onBeforeDetachScroll}
          onScrollViewportChange={onScrollViewportChange}
          onOpenSecuritySettings={onOpenSecuritySettings}
          onQueryInkadeView={onQueryInkadeView}
          onSubmitArtifactComment={onSubmitArtifactComment}
          relatedScopeDocumentIds={relatedScopeDocumentIds}
          setHoveredCommentId={setHoveredCommentId}
          setReaderAnchorPositions={setReaderAnchorPositions}
          shouldSubmitReplyOnKeyDown={shouldSubmitReplyOnKeyDown}
          state={state}
          supportsDirectMarkdown={supportsDirectMarkdown}
          taskEmbed={taskEmbed}
        />
      </div>
      {renderDetailDialogs({
        state,
        doc,
        supportsDirectMarkdown,
        resolveTask: taskEmbed.resolveTask,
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

function useDocumentBackNavigation({
  docSpaceId,
  spaceName,
  navigation,
  t,
}: {
  readonly docSpaceId: DocumentRecord["spaceId"] | undefined;
  readonly spaceName: string | null | undefined;
  readonly navigation: DocumentDetailState["navigation"];
  readonly t: DocumentDetailState["t"];
}): {
  readonly canGoBackInHistory: boolean;
  readonly backLabel: string;
  readonly handleNavigateBack: () => void;
} {
  const router = useRouter({ warn: false }) as OptionalHistoryRouter | undefined;
  const canGoBackInHistory = hasSameOriginInAppHistory(router ?? null);
  const backLabel = canGoBackInHistory
    ? t("nav.backToPrevious")
    : docSpaceId && spaceName
      ? t("nav.backToSpace", { name: spaceName })
      : t("document.backToLibrary");
  const handleNavigateBack = useCallback((): void => {
    navigateBackOrFallback(router ?? null, () => {
      if (docSpaceId) {
        navigation.openSpace(docSpaceId);
      } else {
        navigation.openLibrary();
      }
    });
  }, [docSpaceId, navigation, router]);
  return { canGoBackInHistory, backLabel, handleNavigateBack };
}

function renderDocumentLoadErrorCard({
  docQuery,
  documentId,
  canGoBackInHistory,
  onNavigateBack,
  backButtonLabel,
  t,
}: {
  readonly docQuery: DocumentDetailState["docQuery"];
  readonly documentId: DocumentDetailState["documentId"];
  readonly canGoBackInHistory: boolean;
  readonly onNavigateBack: () => void;
  readonly backButtonLabel?: string | undefined;
  readonly t: DocumentDetailState["t"];
}): React.ReactElement {
  const isError = docQuery.isError;
  const notFound = !isError || isDocumentNotFoundError(docQuery.error);
  const resolvedError =
    isError && !notFound
      ? resolveUserFacingError(docQuery.error, {
          title: t("document.loadFailedTitle"),
          fallbackDescription: t("document.loadFailedDesc"),
        })
      : null;
  const detail = notFound ? documentId : resolvedError?.technicalDetail;
  const backAction = {
    label: backButtonLabel ?? (canGoBackInHistory ? t("nav.backToPrevious") : t("document.backToLibrary")),
    onClick: onNavigateBack,
  };
  return (
    <ViewLoadErrorCard
      description={
        notFound
          ? t("document.notFoundDesc")
          : (resolvedError?.description ?? t("document.loadFailedDesc"))
      }
      detail={detail}
      kind={notFound ? "not-found" : "error"}
      onRetry={isError ? () => void docQuery.refetch() : undefined}
      primaryAction={notFound ? backAction : undefined}
      secondaryAction={notFound ? undefined : backAction}
      testId={notFound ? "document-not-found-card" : "document-load-error-card"}
      title={notFound ? t("document.notFoundTitle") : t("document.loadFailedTitle")}
    />
  );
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
  const consumeReviewDiff = props.onConsumeReviewDiff;
  const closeReviewHost = reviewHost.close;
  const handleCloseHistoryReview = useCallback(() => {
    setHistoryReviewOpen(false);
    closeReviewHost();
    consumeReviewDiff?.();
  }, [closeReviewHost, consumeReviewDiff, setHistoryReviewOpen]);
  const lastDocIdRef = useRef<DocumentId | undefined>(state.documentId);
  const consumedReviewDiffDocRef = useRef<string | null>(null);
  useEffect(() => {
    const docKey = state.documentId ?? "__draft__";
    if (lastDocIdRef.current !== state.documentId) {
      lastDocIdRef.current = state.documentId;
      consumedReviewDiffDocRef.current = null;
      setHistoryReviewOpen(Boolean(props.initialReviewDiff));
    }
    if (props.initialReviewDiff) {
      if (consumedReviewDiffDocRef.current !== docKey) {
        consumedReviewDiffDocRef.current = docKey;
        setHistoryReviewOpen(true);
        consumeReviewDiff?.();
      }
      return;
    }
    if (!review.historyReviewOpen) {
      consumedReviewDiffDocRef.current = null;
    }
  }, [consumeReviewDiff, props.initialReviewDiff, review.historyReviewOpen, setHistoryReviewOpen, state.documentId]);

  const providerValue = useDocumentAnnotationProviderValue({
    annotationUi,
    doc,
    openDispatch: state.openDispatch,
    deliveryReceipts: review.deliveryReceipts,
    setDeliveryReceipts: review.setDeliveryReceipts,
    setShowAgentDiff: review.setShowAgentDiff,
    onBatchRevisionReady: review.onBatchRevisionReady,
    t,
  });

  const { canGoBackInHistory, backLabel, handleNavigateBack } = useDocumentBackNavigation({
    docSpaceId: doc?.spaceId,
    spaceName: doc?.spaceId ? state.spaceName : null,
    navigation,
    t,
  });

  const historyReviewActive = review.historyReviewOpen || reviewHost.open;
  const [scrollViewportEl, setScrollViewportEl] = useState<HTMLDivElement | null>(null);
  const lastReadingScrollRef = useRef<{
    readonly documentId: DocumentId;
    readonly scrollTop: number;
    readonly headingSlug?: string | undefined;
  } | null>(null);
  const pendingLocalRestoreRef = useRef<{
    readonly documentId: DocumentId;
    readonly scrollTop: number;
  } | null>(null);
  const captureReadingPosition = useCallback(
    (scrollTopOverride?: number) => {
      if (!doc || isDailyOutline || state.overlayOwnerId) return;
      const container = stage.primaryScrollRef.current;
      const scrollTop = scrollTopOverride ?? container?.scrollTop ?? 0;
      const headingSlug = stage.activeHeadingStore.getSnapshot() ?? undefined;
      lastReadingScrollRef.current = {
        documentId: doc.id,
        scrollTop,
        ...(headingSlug ? { headingSlug } : {}),
      };
    },
    [doc, isDailyOutline, stage.activeHeadingStore, stage.primaryScrollRef, state.overlayOwnerId],
  );

  useEffect(() => {
    if (!doc || historyReviewActive || isDailyOutline || state.overlayOwnerId || !scrollViewportEl) return;
    const syncScroll = () => captureReadingPosition(scrollViewportEl.scrollTop);
    scrollViewportEl.addEventListener("scroll", syncScroll, { passive: true });
    return () => scrollViewportEl.removeEventListener("scroll", syncScroll);
  }, [captureReadingPosition, doc, historyReviewActive, isDailyOutline, scrollViewportEl, state.overlayOwnerId]);

  const restoreKey =
    !state.embeddedInList && !state.overlayOwnerId && doc && !isDailyOutline
      ? buildCurrentRouteRestoreKey()
      : "";
  useRegisterRouteSnapshotCapturer(restoreKey, () => {
    if (!doc || historyReviewActive) return null;
    const liveTop = stage.primaryScrollRef.current?.scrollTop;
    const scrollTop =
      typeof liveTop === "number" && liveTop > 0
        ? liveTop
        : lastReadingScrollRef.current?.documentId === doc.id
          ? lastReadingScrollRef.current.scrollTop
          : (liveTop ?? 0);
    const headingSlug =
      stage.activeHeadingStore.getSnapshot() ??
      (lastReadingScrollRef.current?.documentId === doc.id
        ? lastReadingScrollRef.current.headingSlug
        : undefined);
    return {
      kind: "doc",
      scrollTop,
      ...(headingSlug ? { headingSlug } : {}),
    };
  });

  const { primaryScrollRef: stagePrimaryScrollRef, toc: stageToc, scrollToHeading: stageScrollToHeading } = stage;
  const prevHistoryReviewRef = useRef(historyReviewActive);
  const restoredDocKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const wasHistoryOpen = prevHistoryReviewRef.current;
    prevHistoryReviewRef.current = historyReviewActive;
    if (!doc || historyReviewActive || isDailyOutline || state.overlayOwnerId) return;

    if (wasHistoryOpen) {
      const savedLocal =
        lastReadingScrollRef.current?.documentId === doc.id ? lastReadingScrollRef.current : null;
      if (savedLocal && savedLocal.scrollTop > 0) {
        pendingLocalRestoreRef.current = { documentId: doc.id, scrollTop: savedLocal.scrollTop };
      }
    }

    const pendingLocal = pendingLocalRestoreRef.current;
    if (pendingLocal && pendingLocal.documentId === doc.id) {
      if (!scrollViewportEl) return;
      let cancelled = false;
      const rafId = window.requestAnimationFrame(() => {
        if (cancelled) return;
        const container = stagePrimaryScrollRef.current;
        if (!container) return;
        pendingLocalRestoreRef.current = null;
        container.scrollTop = pendingLocal.scrollTop;
      });
      return () => {
        cancelled = true;
        window.cancelAnimationFrame(rafId);
      };
    }

    if (
      state.embeddedInList ||
      !restoreKey ||
      props.focusNodeId ||
      props.focusHeading ||
      props.focusCommentId ||
      props.focusPage !== undefined
    ) {
      return;
    }
    const instanceKey = `${doc.id}:${restoreKey}`;
    if (restoredDocKeyRef.current === instanceKey) return;
    // Wait until the scroll viewport actually mounts (after any replica priming skeleton) before
    // consuming the pending snapshot so we never discard the saved scrollTop prematurely.
    if (!scrollViewportEl) return;
    const saved = peekRouteContextSnapshot(restoreKey);
    if (!saved || saved.kind !== "doc") return;

    let cancelled = false;
    const rafId = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const container = stagePrimaryScrollRef.current;
      if (!container) return;
      const consumed = consumeRouteContextSnapshot(restoreKey);
      if (!consumed || consumed.kind !== "doc") return;
      restoredDocKeyRef.current = instanceKey;
      if (consumed.scrollTop > 0) {
        container.scrollTop = consumed.scrollTop;
        lastReadingScrollRef.current = {
          documentId: doc.id,
          scrollTop: consumed.scrollTop,
          headingSlug: consumed.headingSlug,
        };
      } else if (consumed.headingSlug) {
        const entry = stageToc.find((item) => item.slug === consumed.headingSlug);
        if (entry) stageScrollToHeading(entry);
      }
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [
    doc,
    historyReviewActive,
    isDailyOutline,
    props.focusCommentId,
    props.focusHeading,
    props.focusNodeId,
    props.focusPage,
    restoreKey,
    scrollViewportEl,
    stagePrimaryScrollRef,
    stageScrollToHeading,
    stageToc,
    state.embeddedInList,
    state.overlayOwnerId,
  ]);

  const commandSurface: ActiveDocumentCommandSurface =
    props.overlayOwnerId === "side-peek-drawer" ? "peek" : "page";
  const commandDocId = state.documentId;
  const commandDocKind = doc?.kind;
  const commandDocPinned = Boolean(doc?.pinned);
  const commandDocSpaceId = doc?.spaceId;
  const commandDocTitle = doc?.title ?? "";
  const commandEditing = stage.editing;
  const commandShareViewerContext = stage.shareViewerContext;
  const commandSyncBacklinks = state.draft.syncBacklinks;
  const commandIsReadOnly = state.isReadOnly;
  const commandCallbacksRef = useRef<ActiveDocumentCommandCallbacks>({
    onToggleViewerContext: () => stage.setShareViewerContext((prev) => !prev),
    onToggleReadingLock: () => {
      if (stage.editing && doc && state.draft.isDirty) {
        stage.handleImmediateSave(stage.editorRef.current?.flushMarkdown() ?? state.draft.markdown, doc.version);
      }
      stage.setViewModeOverride(stage.editing ? "read" : "edit");
    },
    onToggleSyncBacklinks: () => state.draft.setSyncBacklinks((prev) => !prev),
    onFind: () => stage.setFindOpen(true),
    onExportContextPack: () => {
      if (!commandDocId) return;
      useWorkspaceShellStore.getState().openContextPackExport(
        buildDocumentContextPackExportRequest({
          documentId: commandDocId,
          documentTitle: commandDocTitle,
          t,
        }),
      );
    },
  });
  useLayoutEffect(() => {
    commandCallbacksRef.current = {
      onToggleViewerContext: () => stage.setShareViewerContext((prev) => !prev),
      onToggleReadingLock: () => {
        if (stage.editing && doc && state.draft.isDirty) {
          stage.handleImmediateSave(stage.editorRef.current?.flushMarkdown() ?? state.draft.markdown, doc.version);
        }
        stage.setViewModeOverride(stage.editing ? "read" : "edit");
      },
      onToggleSyncBacklinks: () => state.draft.setSyncBacklinks((prev) => !prev),
      onFind: () => stage.setFindOpen(true),
      onExportContextPack: () => {
        if (!commandDocId) return;
        useWorkspaceShellStore.getState().openContextPackExport(
          buildDocumentContextPackExportRequest({
            documentId: commandDocId,
            documentTitle: commandDocTitle,
            t,
          }),
        );
      },
    };
  });
  useEffect(() => {
    if (!commandDocId || !commandDocKind || !commandDocSpaceId || isDailyOutline) return;
    const token = Symbol(`active-doc-cmd:${commandSurface}:${commandDocId}`);
    const { register, unregister } = useActiveDocumentCommandsStore.getState();
    register(token, {
      surface: commandSurface,
      documentId: commandDocId,
      capabilities: {
        kind: commandDocKind,
        isReadOnly: commandIsReadOnly,
        editing: commandEditing,
        supportsDirectMarkdown,
        shareViewerContext: commandShareViewerContext,
        syncBacklinks: commandSyncBacklinks,
        pinned: commandDocPinned,
        spaceId: commandDocSpaceId,
        title: commandDocTitle,
      },
      callbacks: {
        onToggleViewerContext: () => commandCallbacksRef.current.onToggleViewerContext(),
        onToggleReadingLock: () => commandCallbacksRef.current.onToggleReadingLock(),
        onToggleSyncBacklinks: () => commandCallbacksRef.current.onToggleSyncBacklinks(),
        onFind: () => commandCallbacksRef.current.onFind(),
        onExportContextPack: () => commandCallbacksRef.current.onExportContextPack(),
      },
    });
    return () => unregister(token);
  }, [
    commandDocId,
    commandDocKind,
    commandDocPinned,
    commandDocSpaceId,
    commandDocTitle,
    commandEditing,
    commandIsReadOnly,
    commandShareViewerContext,
    commandSurface,
    commandSyncBacklinks,
    isDailyOutline,
    supportsDirectMarkdown,
  ]);

  const wrapWorkspace = (content: React.ReactElement, header?: React.ReactElement): React.ReactElement => {
    const scopedBindings = doc ? filterBindingsForDocument(review.bindingsQuery, doc.id) : EMPTY_BINDINGS;
    const layout = state.embeddedInList ? content : (
      <WorkspaceLayout
        header={header} paneManaged
        {...(doc && state.documentId ? { rightRail: { toc: <DocumentOutlineSidebarPanel bindings={scopedBindings} comments={review.activeComments ?? EMPTY_COMMENTS} onOpenThreadsTab={state.handleOpenThreadsTab} onScrollToComment={stage.scrollToComment} onScrollToHeading={stage.scrollToHeading} store={stage.activeHeadingStore} toc={stage.toc} />, inspectorDocument: doc, inspectorContainerRef: stage.primaryScrollRef } } : {})}
      >{content}</WorkspaceLayout>
    );
    return <DocumentAnnotationUiProvider value={providerValue}>{layout}</DocumentAnnotationUiProvider>;
  };

  if (!doc && docQuery.isPending) {
    return wrapWorkspace(
      <DocumentDetailSkeleton
        compact={state.embeddedInList}
        isSplitOpen={state.isLgUp && stage.splitMode !== "closed"}
      />,
      state.embeddedInList ? undefined : <DocumentDetailHeaderSkeleton />,
    );
  }
  if (!doc) {
    return wrapWorkspace(
      renderDocumentLoadErrorCard({
        docQuery,
        documentId: state.documentId,
        canGoBackInHistory: state.overlayOwnerId === "side-peek-drawer" ? false : canGoBackInHistory,
        onNavigateBack:
          state.overlayOwnerId === "side-peek-drawer" && state.onBackToList
            ? state.onBackToList
            : handleNavigateBack,
        backButtonLabel:
          state.overlayOwnerId === "side-peek-drawer"
            ? t("document.sidePeekDismiss")
            : undefined,
        t,
      }),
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

  const headerBarProps = buildDocumentHeaderProps(state, "bar", {
    hideHeaderActions: historyReviewActive,
    onNavigateBack: handleNavigateBack,
    backLabel,
  });
  return wrapWorkspace(
    <DocumentDetailBodyContent
      doc={doc} headerBarProps={headerBarProps}
      historyReviewOpen={historyReviewActive}
      historyReviewRequest={reviewHost.request}
      mergeReviews={mergeReviewsState.mergeReviews}
      onBeforeDetachScroll={captureReadingPosition}
      onScrollViewportChange={setScrollViewportEl}
      onClearHistoryReviewRequest={reviewHost.clearRequest}
      onCloseHistoryReview={handleCloseHistoryReview}
      onDismissMergeReview={handleDismissMergeReview}
      onIssueArtifactTicket={handleIssueArtifactTicket} onOpenSecuritySettings={handleOpenSecuritySettings}
      onQueryInkadeView={handleQueryInkadeView} onRollbackMergeReview={handleRollbackMergeReview}
      onSubmitArtifactComment={handleSubmitArtifactComment} relatedScopeDocumentIds={props.relatedScopeDocumentIds} state={state} supportsDirectMarkdown={supportsDirectMarkdown} workspaceDocsPropDefined={props.workspaceDocs !== undefined}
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
  const { peekRaw } = useOptionalRouterPeekLocation();
  const isSidePeekOpen = parseSidePeekDocParam(peekRaw).status !== "none";
  const owner = props.overlayOwnerId === "side-peek-drawer" ? "peek-doc" : "main-doc";
  const inner = sharedAnnotationUi ? (
    <DocumentDetailViewShared annotationUi={sharedAnnotationUi} {...props} />
  ) : (
    <DocumentDetailViewStandalone {...props} />
  );
  return (
    <UnsavedBlockerOwnerProvider owner={owner}>
      {props.overlayOwnerId ? (
        inner
      ) : (
        <HotkeysProvider enabled={!isSidePeekOpen} scope="view:docs">
          {inner}
        </HotkeysProvider>
      )}
    </UnsavedBlockerOwnerProvider>
  );
}
