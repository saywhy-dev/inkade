import type { DocumentRecord, HighlightId, ViewQueryRequestInput } from "@inkade/core";
import {
  DocumentCanvasFrame,
  DocumentFindBar,
  MarginaliaOverlay,
  partitionMarginaliaHighlights,
  type MarginaliaAnchorPosition,
} from "@inkade/editor/core";
import { isInkadeApiError } from "@inkade/sdk";
import { useInkadeTasks, useOptionalSyncEngine, useSyncMergeReviews } from "@inkade/sdk/react";
import { cn, ScrollArea } from "@inkade/ui";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../lib/send-key.ts";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { resolveTaskDisplayTitle } from "../shared/task-presenters.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { ViewLoadErrorCard } from "../shell/ViewLoadErrorCard.tsx";
import { DocumentDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { AutoMergeReviewBanner } from "../sync/index.ts";
import { buildDocumentHeaderProps, buildDocumentReviewProps } from "./document-detail-view-props.ts";
import { buildDocumentRailMarginaliaProps, DocumentDetailStage } from "./DocumentDetailStage.tsx";
import type { LinkedHighlightTaskSummary } from "./document-marginalia-bridge.ts";
import { DocumentHeaderBar, type DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";
import { DocumentOutlineSidebarPanel } from "./DocumentOutlineSidebarPanel.tsx";
import { DocumentReviewPanels } from "./DocumentReviewPanels.tsx";
import { DocumentShareDialog, MobileTocDrawer } from "./DocumentShareAndTocDrawers.tsx";
import { EmbeddedDocumentBacklinks } from "./EmbeddedDocumentBacklinks.tsx";
import { NewDocStarterStrip } from "./NewDocStarterStrip.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import { PresentationModal } from "./PresentationModal.tsx";
import { type DocumentDetailViewProps, EMPTY_BINDINGS, EMPTY_HIGHLIGHTS } from "./types.ts";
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

function renderDetailDialogs(params: {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly supportsDirectMarkdown: boolean;
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
}): React.ReactElement {
  const { state, doc, supportsDirectMarkdown, onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings } = params;
  const { navigation, draft, stage, review, dialogs } = state;
  return (
    <>
      <MobileTocDrawer onOpenChange={dialogs.setMobileTocOpen} onScrollToHeading={stage.scrollToHeading} open={dialogs.mobileTocOpen} toc={stage.toc} visible={supportsDirectMarkdown} />
      <DocumentShareDialog activeShareLinks={dialogs.activeShareLinks} buildPublicShareUrl={dialogs.buildPublicShareUrl} creatingLink={dialogs.quickShareMutation.isPending} docTitle={doc.title} isPendingLinks={dialogs.shareLinksQuery.isPending} onCreateShareLink={() => dialogs.quickShareMutation.mutate()} onOpenChange={dialogs.setShareOpen} onOpenInspector={() => { dialogs.setShareOpen(false); state.openInspectorTarget("share"); }} onRevokeShareLink={(shareLinkId) => dialogs.revokeShareLinkMutation.mutate(shareLinkId)} open={dialogs.shareOpen} revokingShareLinkId={dialogs.revokeShareLinkMutation.isPending ? (dialogs.revokeShareLinkMutation.variables ?? null) : null} />
      <DispatchAdeDialog onClose={() => dialogs.setDispatchTarget(null)} target={dialogs.dispatchTarget} />
      {supportsDirectMarkdown && (
        <PresentationModal bindings={review.bindingsQuery.data ?? EMPTY_BINDINGS} markdown={stage.editing ? draft.markdown || doc.contentMarkdown : doc.contentMarkdown} onIssueArtifactTicket={onIssueArtifactTicket} onOpenChange={dialogs.setPresentationOpen} onOpenDocument={(targetId) => { dialogs.setPresentationOpen(false); navigation.openDocument(targetId); }} onOpenSecuritySettings={onOpenSecuritySettings} onOpenWikilink={(targetSlugOrTitle, event) => { dialogs.setPresentationOpen(false); stage.handleOpenWikilink(targetSlugOrTitle, event); }} onQueryInkadeView={onQueryInkadeView} onSubmitArtifactComment={onSubmitArtifactComment} open={dialogs.presentationOpen} spaces={state.spaces} theme={stage.effectiveTheme} title={doc.title} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs} />
      )}
    </>
  );
}

interface DetailClientCallbacks {
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
}

function DetailScrollCanvas({
  state, doc, supportsDirectMarkdown, marginRailNode, canvasHeader,
  hoveredHighlightId, linkedTasksByHighlightId, setHoveredHighlightId, setReaderAnchorPositions,
  onMarginRailFitChange, marginRailActive, canShowMarginRail, shouldSubmitReplyOnKeyDown,
  onIssueArtifactTicket, onOpenSecuritySettings, onQueryInkadeView, onSubmitArtifactComment,
}: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly supportsDirectMarkdown: boolean;
  readonly marginRailNode: React.ReactElement | undefined;
  readonly canvasHeader: React.ReactElement;
  readonly hoveredHighlightId: HighlightId | null;
  readonly linkedTasksByHighlightId?: Readonly<Record<string, readonly LinkedHighlightTaskSummary[]>> | undefined;
  readonly setHoveredHighlightId: React.Dispatch<React.SetStateAction<HighlightId | null>>;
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
              hoveredHighlightId={hoveredHighlightId}
              linkedTasksByHighlightId={linkedTasksByHighlightId}
              marginRailActive={marginRailActive}
              onHoverHighlight={setHoveredHighlightId}
              onIssueArtifactTicket={onIssueArtifactTicket}
              onOpenSecuritySettings={onOpenSecuritySettings}
              onQueryInkadeView={onQueryInkadeView}
              onReaderAnchorPositionsChange={setReaderAnchorPositions}
              onSubmitArtifactComment={onSubmitArtifactComment}
              shouldSubmitReplyOnKeyDown={shouldSubmitReplyOnKeyDown}
              state={state}
            />
            {Boolean(state.documentId) && !stage.pdfAsset && (
              <EmbeddedDocumentBacklinks doc={doc} isReadOnly={state.isReadOnly} onNavigate={(sourceDocumentId, sourceNodeId) => navigation.openDocument(sourceDocumentId, sourceNodeId ? { nodeId: sourceNodeId } : undefined)} spaces={state.spaces} workspaceDocs={state.workspaceDocs} />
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

function useLinkedTasksByHighlightId(
  docId: DocumentRecord["id"],
  enabled: boolean,
  untitledLabel: string,
): Readonly<Record<string, readonly LinkedHighlightTaskSummary[]>> {
  const linkedTasksQuery = useInkadeTasks({ docId, status: "all", limit: 100 }, { enabled });
  return useMemo(() => {
    const items = linkedTasksQuery.data ?? [];
    const map: Record<string, LinkedHighlightTaskSummary[]> = {};
    for (const item of items) {
      const highlightId = item.node.sourceHighlightId;
      if (!highlightId) continue;
      const list = map[highlightId] ?? (map[highlightId] = []);
      list.push({
        id: item.taskId ?? item.node.id,
        title: resolveTaskDisplayTitle(item.node, untitledLabel),
        completed: item.node.checked === true,
      });
    }
    return map;
  }, [linkedTasksQuery.data, untitledLabel]);
}

function DocumentDetailBodyContent({
  state, doc, headerBarProps, supportsDirectMarkdown, mergeReviews,
  onDismissMergeReview, onRollbackMergeReview,
  onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings,
}: DetailClientCallbacks & {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly headerBarProps: DocumentHeaderBarProps;
  readonly supportsDirectMarkdown: boolean;
  readonly mergeReviews: ReturnType<typeof useSyncMergeReviews>["mergeReviews"];
  readonly onDismissMergeReview: (reviewId: string) => Promise<void>;
  readonly onRollbackMergeReview: (reviewId: string) => Promise<void>;
}): React.ReactElement {
  const { t, stage, review } = state;
  const sendMessageKey = useSendMessageKey();
  const [readerAnchorPositions, setReaderAnchorPositions] = useState<readonly MarginaliaAnchorPosition[]>([]);
  const [hoveredHighlightId, setHoveredHighlightId] = useState<HighlightId | null>(null);
  const [marginRailActive, setMarginRailActive] = useState(false);

  const shouldSubmitReplyOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const linkedTasksByHighlightId = useLinkedTasksByHighlightId(doc.id, Boolean(state.documentId && !stage.pdfAsset), t("common.untitled"));
  const sharedHighlights = review.highlightsQuery.data ?? EMPTY_HIGHLIGHTS;
  const sharedBindings = review.bindingsQuery.data ?? EMPTY_BINDINGS;
  const { anchoredHighlights } = useMemo(() => partitionMarginaliaHighlights(sharedHighlights), [sharedHighlights]);
  const canShowMarginRail =
    supportsDirectMarkdown && !stage.pdfAsset && !state.anyRightRailOpen && !state.isSplitOpen && stage.typographyPrefs.measure !== "full" &&
    (anchoredHighlights.length > 0 || sharedBindings.some((b) => Boolean(b.selectionAnchor?.quote)));

  const effectiveMarginRailActive = canShowMarginRail && marginRailActive;
  const anchorPositions = stage.editing ? stage.editorAnchorPositions : readerAnchorPositions;
  const marginRailNode = canShowMarginRail ? (
    <MarginaliaOverlay
      {...buildDocumentRailMarginaliaProps({
        state,
        doc,
        anchorPositions,
        hoveredHighlightId,
        linkedTasksByHighlightId,
        onHoverHighlight: setHoveredHighlightId,
        shouldSubmitOnKeyDown: shouldSubmitReplyOnKeyDown,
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

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        {state.embeddedInList && <DocumentHeaderBar {...headerBarProps} />}
        <DetailScrollCanvas
          canShowMarginRail={canShowMarginRail}
          canvasHeader={canvasHeader}
          doc={doc}
          hoveredHighlightId={hoveredHighlightId}
          linkedTasksByHighlightId={linkedTasksByHighlightId}
          marginRailActive={effectiveMarginRailActive}
          marginRailNode={marginRailNode}
          onIssueArtifactTicket={onIssueArtifactTicket}
          onMarginRailFitChange={setMarginRailActive}
          onOpenSecuritySettings={onOpenSecuritySettings}
          onQueryInkadeView={onQueryInkadeView}
          onSubmitArtifactComment={onSubmitArtifactComment}
          setHoveredHighlightId={setHoveredHighlightId}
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

export function DocumentDetailView(props: DocumentDetailViewProps): React.ReactElement {
  useKatexStylesheet();
  const state = useDocumentDetailState(props);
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

  const wrapWorkspace = (content: React.ReactElement, header?: React.ReactElement): React.ReactElement =>
    state.embeddedInList ? content : (
      <WorkspaceLayout
        header={header} paneManaged
        {...(doc && state.documentId ? { rightRail: { toc: <DocumentOutlineSidebarPanel bindings={review.bindingsQuery.data ?? EMPTY_BINDINGS} highlights={review.highlightsQuery.data ?? EMPTY_HIGHLIGHTS} onOpenThreadsTab={state.handleOpenThreadsTab} onScrollToHeading={stage.scrollToHeading} onScrollToHighlight={stage.scrollToHighlight} store={stage.activeHeadingStore} toc={stage.toc} />, inspectorDocument: doc } } : {})}
      >{content}</WorkspaceLayout>
    );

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
  if (!supportsDirectMarkdown && doc.dailyDate) return <DailyOutlineView date={doc.dailyDate} embedded={state.embeddedInList} hideHeader={state.suppressEmbeddedDailyHeader} readonly={state.isReadOnly} />;

  const headerBarProps = buildDocumentHeaderProps(state, "bar");
  return wrapWorkspace(
    <DocumentDetailBodyContent
      doc={doc} headerBarProps={headerBarProps}
      mergeReviews={mergeReviewsState.mergeReviews} onDismissMergeReview={handleDismissMergeReview}
      onIssueArtifactTicket={handleIssueArtifactTicket} onOpenSecuritySettings={handleOpenSecuritySettings}
      onQueryInkadeView={handleQueryInkadeView} onRollbackMergeReview={handleRollbackMergeReview}
      onSubmitArtifactComment={handleSubmitArtifactComment} state={state} supportsDirectMarkdown={supportsDirectMarkdown}
    />,
    <DocumentHeaderBar {...headerBarProps} />,
  );
}
