import { asDocumentId, type DocumentRecord, type ViewQueryRequestInput } from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import { useOptionalSyncEngine, useSyncMergeReviews } from "@inkade/sdk/react";
import { Button, cn, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, ScrollArea } from "@inkade/ui";
import { AlertTriangleIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { DocumentDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { AutoMergeReviewBanner } from "../sync/index.ts";
import { ContextualRelatedBadge } from "./ContextualRelatedBadge.tsx";
import { DocumentDetailStage } from "./DocumentDetailStage.tsx";
import { DocumentHeaderBar, type DocumentHeaderBarProps } from "./DocumentHeaderBar.tsx";
import { DocumentOutlineSidebarPanel } from "./DocumentOutlineSidebarPanel.tsx";
import { DocumentReviewPanels, type DocumentReviewPanelsProps } from "./DocumentReviewPanels.tsx";
import { DocumentShareDialog, MobileTocDrawer } from "./DocumentShareAndTocDrawers.tsx";
import { DocumentContextualAiButton, DocumentStatusFooter } from "./DocumentStatusFooter.tsx";
import { EmbeddedDocumentBacklinks } from "./EmbeddedDocumentBacklinks.tsx";
import { NewDocStarterStrip } from "./NewDocStarterStrip.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import { PresentationModal } from "./PresentationModal.tsx";
import { type DocumentDetailViewProps, EMPTY_BINDINGS, EMPTY_HIGHLIGHTS } from "./types.ts";
import { useContextualResurfacing, type ContextualResurfacingState } from "./useContextualResurfacing.ts";
import { type DocumentDetailState, useDocumentDetailState } from "./useDocumentDetailState.ts";
import { insertContextualWikilink } from "./contextual-wikilink-insert.ts";

export type { DocumentDetailViewProps };

function buildHeaderProps(state: DocumentDetailState, part: "bar" | "hero"): DocumentHeaderBarProps {
  const { draft, stage, review, dialogs } = state;
  const doc = state.doc ?? null;
  const capabilities = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities : null;
  return {
    part, doc,
    space: { current: state.spaceObj ?? null, name: state.spaceName, activeSpaces: state.activeSpaces, schemaFields: state.spaceSchemaFields, workspaceDocs: state.workspaceDocs },
    draft: {
      sessionKey: stage.editorSessionKey, isUnmaterialized: Boolean(draft.isDraftRoute && !draft.isMaterializedDraft), titleRef: stage.titleRef,
      onDraftTitleChange: draft.handleDraftTitleChange,
      onCommitTitle: (nextTitle, targetDocumentId, options) =>
        review.commitTitle({ targetDocId: targetDocumentId ? asDocumentId(targetDocumentId) : doc?.id, title: nextTitle, syncBacklinks: draft.syncBacklinks, keepalive: options?.keepalive }),
    },
    view: {
      isReadOnly: state.isReadOnly, embeddedInList: state.embeddedInList, listPaneHidden: state.listPaneHidden, hideHeaderActions: state.hideHeaderActions,
      editing: stage.editing, editorMode: stage.editorMode, showFormatBar: stage.showFormatBar, showAgentDiff: review.showAgentDiff,
      isLgUp: state.isLgUp, splitMode: stage.splitMode, tocCount: stage.toc.length, shareViewerContext: stage.shareViewerContext,
    },
    save: { isDirty: draft.isDirty, autosaveStatus: draft.autosaveStatus, hasConflict: review.hasConflict, pending: review.saveMutation.isPending, syncBacklinks: draft.syncBacklinks },
    typography: { prefs: stage.typographyPrefs, open: dialogs.typographyOpen, onOpenChange: dialogs.setTypographyOpen, onChange: stage.handleTypographyChange },
    navActions: {
      onNavigateLibrary: () => state.navigation.openLibrary(), onBackToList: state.onBackToList,
      onNavigateSpace: (spaceId) => state.navigation.openSpace(spaceId), onNavigateDocument: (docId) => state.navigation.openDocument(docId),
      onToggleListPane: state.onToggleListPane, onOpenMobileToc: () => dialogs.setMobileTocOpen(true),
      onOpenInspectorProperties: () => state.openInspectorTarget("properties"),
      onFocusEditorStart: () => (capabilities?.supportsOutlineNodes ? stage.outlineEditorRef.current?.focusStart() : stage.editorRef.current?.focusStart()),
    },
    docActions: {
      onToggleAgentDiff: () => review.setShowAgentDiff((prev) => !prev),
      onSetEditorMode: (next) => stage.editorRef.current?.setMode(next),
      onToggleFormatBar: () => stage.setShowFormatBar((prev) => !prev),
      onImmediateSave: () => doc && stage.handleImmediateSave(stage.editorRef.current?.flushMarkdown() ?? draft.markdown, doc.version),
      onLockReadMode: () => {
        if (doc && draft.isDirty) stage.handleImmediateSave(stage.editorRef.current?.flushMarkdown() ?? draft.markdown, doc.version);
        stage.setViewModeOverride("read");
      },
      onEnterEditMode: () => stage.setViewModeOverride("edit"),
      onTogglePin: () => doc && review.pinMutation.mutate(!doc.pinned),
      onOpenDispatch: () => doc && state.openDispatch({ documentId: doc.id, documentTitle: doc.title, excerpt: doc.excerpt || doc.contentText.slice(0, 240) }),
      onToggleFind: () => stage.setFindOpen((prev) => !prev),
      onOpenPresentation: () => dialogs.setPresentationOpen(true),
      onToggleShareViewerContext: () => stage.setShareViewerContext((prev) => !prev),
      onToggleSyncBacklinks: () => draft.setSyncBacklinks((prev) => !prev),
      onToggleSplitPane: () => {
        if (stage.splitMode === "closed") {
          stage.setSplitMode(stage.splitDocId ? "doc" : "daily");
          useWorkspaceShellStore.getState().setInspectorOpen(false);
        } else {
          stage.setSplitMode("closed");
        }
      },
      onOpenShare: () => dialogs.setShareOpen(true),
      onMoveSpace: (spaceId) => review.moveSpaceMutation.mutate(spaceId),
      onUpdateTags: (tags) => review.updateTagsMutation.mutate(tags),
      onUpdateProps: (nextProps) => review.updatePropsMutation.mutate(nextProps),
      onExportMd: () => void review.handleExportMd(), onExportHtml: () => void review.handleExportHtml(),
      onExportDocx: () => void review.handleExportDocx(), onPrintPdf: review.handlePrintPdf,
      onTrash: () => review.trashMutation.mutate(),
    },
  };
}

function buildReviewProps(state: DocumentDetailState): DocumentReviewPanelsProps {
  const { review, t } = state;
  const doc = state.doc ?? null;
  const dispatchRework = (snippet: string, comment: string): void => {
    if (!doc) return;
    state.openDispatch({
      documentId: doc.id, documentTitle: doc.title, selectionAnchor: { quote: snippet.slice(0, 200) || doc.title },
      excerpt: `${snippet}\n\n[${t("diff.commentRework")}]: ${comment}`, defaultTitle: `${t("diff.commentRework")}: ${comment.slice(0, 60)}`,
    });
  };
  return {
    doc, isReadOnly: state.isReadOnly,
    conflict: { active: review.hasConflict, serverDoc: review.conflictServerDoc, diff: review.conflictDiff, savePending: review.saveMutation.isPending, onKeepMine: review.keepMineConflict, onAcceptServer: review.acceptServerConflict },
    agentDiff: {
      open: review.showAgentDiff, isPending: review.agentDiffQuery.isPending || review.revisionsQuery.isPending,
      reviewMode: review.reviewMode, previousRevision: review.previousRevision ?? null, latestRevision: review.latestRevision ?? null,
      diffData: review.agentDiffQuery.data, savePending: review.saveMutation.isPending, onClose: () => review.setShowAgentDiff(false),
      onReviewModeChange: review.setReviewMode, onApplyResolved: review.applyResolvedDiff,
      onCommentReworkInline: (hunk, comment) => dispatchRework((hunk.newText || hunk.oldText).slice(0, 220), comment),
      onCommentReworkHunk: dispatchRework,
    },
    quietNotice: {
      visible: Boolean(doc && (doc.unreadAgentUpdate || review.quietSessionDocKey === `${doc.id}:${doc.version}` || (review.undoBatchConflict && review.undoBatchConflict.batchId === review.latestRevision?.batchId))),
      showAutoAckHint: Boolean(!review.showAgentDiff && doc?.unreadAgentUpdate),
      latestRevision: review.latestRevision ?? null, undoPending: review.undoBatchMutation.isPending, undoConflict: review.undoBatchConflict,
      onToggleDiff: () => { review.setReviewMode("inline"); review.setShowAgentDiff((prev) => !prev); },
      onUndoBatch: (batchId) => review.undoBatchMutation.mutate({ batchId }),
      onForceUndoBatch: (batchId) => review.undoBatchMutation.mutate({ batchId, force: true }),
      onDismissUndoConflict: () => review.setUndoBatchConflict(null),
      onMarkRead: () => review.markAgentReadMutation.mutate(),
    },
  };
}

function DocumentDetailBodyContent({
  state,
  doc,
  headerBarProps,
  supportsDirectMarkdown,
  contextualResurfacing,
  mergeReviews,
  onDismissMergeReview,
  onRollbackMergeReview,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
}: {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly headerBarProps: DocumentHeaderBarProps;
  readonly supportsDirectMarkdown: boolean;
  readonly contextualResurfacing: ContextualResurfacingState;
  readonly mergeReviews: ReturnType<typeof useSyncMergeReviews>["mergeReviews"];
  readonly onDismissMergeReview: (reviewId: string) => Promise<void>;
  readonly onRollbackMergeReview: (reviewId: string) => Promise<void>;
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
}): React.ReactElement {
  const { t, navigation, environment, draft, stage, review, dialogs } = state;
  const measureClass = stage.pdfAsset ? "max-w-none" : cn(resolveWidthContainerClass({ kind: "reader", measure: stage.readerMeasure }), stage.readerMeasure === "full" && stage.toc.length >= 2 && "xl:pr-16");

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        {state.embeddedInList && <DocumentHeaderBar {...headerBarProps} />}
        <div className="relative min-h-0 min-w-0 flex-1">
          <ScrollArea className="h-full min-h-0 w-full min-w-0" contentClassName="w-full min-w-0 max-w-full" overscrollContain viewportClassName="overflow-x-hidden" viewportRef={stage.primaryScrollRef}>
            <div className={cn("min-h-full w-full min-w-0 max-w-full", stage.typographyPrefs.paper === "sepia" && "inkade-paper-sepia")} data-paper={stage.typographyPrefs.paper === "sepia" ? "sepia" : undefined} data-slot="document-canvas">
              <div className="w-full min-w-0 max-w-full px-4 lg:px-8">
                <div className={cn("mx-auto flex w-full min-w-0 max-w-full flex-col gap-3 pb-6", !stage.pdfAsset && !state.embeddedInList ? "pt-6 sm:pt-10" : "pt-3", measureClass)}>
                  <DocumentHeaderBar {...buildHeaderProps(state, "hero")} />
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
                  <DocumentReviewPanels {...buildReviewProps(state)} />
                  <div className="relative flex min-w-0 max-w-full items-start gap-4">
                    <div className="min-w-0 max-w-full flex-1" data-reader-font={stage.typographyPrefs.fontFamily} data-reader-measure={stage.typographyPrefs.measure} ref={stage.primaryContentRef} style={{ fontFamily: stage.typographyPrefs.fontFamily === "serif" ? "var(--font-serif)" : stage.typographyPrefs.fontFamily === "mono" ? "var(--font-mono)" : undefined }}>
                      {supportsDirectMarkdown && !stage.editing && <DocumentFindBar canReplace={false} containerRef={stage.primaryContentRef} onClose={() => stage.setFindOpen(false)} open={stage.findOpen} />}
                      <DocumentDetailStage doc={doc} onIssueArtifactTicket={onIssueArtifactTicket} onOpenSecuritySettings={onOpenSecuritySettings} onQueryInkadeView={onQueryInkadeView} onSubmitArtifactComment={onSubmitArtifactComment} state={state} />
                      {Boolean(state.documentId) && !stage.pdfAsset && (
                        <EmbeddedDocumentBacklinks doc={doc} isReadOnly={state.isReadOnly} onNavigate={(sourceDocumentId, sourceNodeId) => navigation.openDocument(sourceDocumentId, sourceNodeId ? { nodeId: sourceNodeId } : undefined)} spaces={state.spaces} workspaceDocs={state.workspaceDocs} />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </ScrollArea>
          {supportsDirectMarkdown && stage.toc.length >= 2 && (
            <div className="pointer-events-auto absolute top-14 right-3 z-10 hidden xl:block">
              <OutlineTickScrubber ariaLabel={t("reader.tickScrubberAria")} isSplitOpen={state.isSplitOpen} onScrollToHeading={stage.scrollToHeading} outlineTitle={t("reader.sidebarOutlineTitle")} store={stage.activeHeadingStore} toc={stage.toc} />
            </div>
          )}
          {!environment.embed && !state.isReadOnly && supportsDirectMarkdown && Boolean(state.documentId) && (
            <DocumentContextualAiButton onDispatch={() => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, excerpt: doc.excerpt || doc.contentText.slice(0, 240) })} />
          )}
        </div>
        {Boolean(state.documentId) && (
          <DocumentStatusFooter
            contextualBadge={
              <ContextualRelatedBadge
                hits={contextualResurfacing.hits} onDismiss={contextualResurfacing.dismissHit}
                onInsertWikilink={!state.isReadOnly && supportsDirectMarkdown ? (hit) => {
                  const { markdown } = insertContextualWikilink({
                    editing: Boolean(stage.editing),
                    editor: stage.editorRef.current,
                    currentMarkdown: (stage.editing ? draft.markdown : doc.contentMarkdown) || "",
                    title: hit.title,
                  });
                  draft.handleDraftMarkdownChange(markdown);
                  stage.handleImmediateSave(markdown, doc.version);
                  contextualResurfacing.dismissHit(hit.documentId);
                } : undefined}
                onOpenDocument={(targetId) => navigation.openDocument(targetId)}
                onOpenSplit={(targetId) => useWorkspaceShellStore.getState().openSplitDocument(targetId)}
              />
            }
            doc={doc} onOpenRevisions={() => state.openInspectorTarget("revisions")}
            readingStats={stage.readingStats} revisionCount={stage.revisionCount} sepia={stage.typographyPrefs.paper === "sepia"}
          />
        )}
      </div>
      <MobileTocDrawer onOpenChange={dialogs.setMobileTocOpen} onScrollToHeading={stage.scrollToHeading} open={dialogs.mobileTocOpen} toc={stage.toc} visible={supportsDirectMarkdown} />
      <DocumentShareDialog activeShareLinks={dialogs.activeShareLinks} buildPublicShareUrl={dialogs.buildPublicShareUrl} creatingLink={dialogs.quickShareMutation.isPending} docTitle={doc.title} isPendingLinks={dialogs.shareLinksQuery.isPending} onCreateShareLink={() => dialogs.quickShareMutation.mutate()} onOpenChange={dialogs.setShareOpen} onOpenInspector={() => { dialogs.setShareOpen(false); state.openInspectorTarget("share"); }} onRevokeShareLink={(shareLinkId) => dialogs.revokeShareLinkMutation.mutate(shareLinkId)} open={dialogs.shareOpen} revokingShareLinkId={dialogs.revokeShareLinkMutation.isPending ? (dialogs.revokeShareLinkMutation.variables ?? null) : null} />
      <DispatchAdeDialog onClose={() => dialogs.setDispatchTarget(null)} target={dialogs.dispatchTarget} />
      {supportsDirectMarkdown && (
        <PresentationModal bindings={review.bindingsQuery.data ?? EMPTY_BINDINGS} markdown={stage.editing ? draft.markdown || doc.contentMarkdown : doc.contentMarkdown} onIssueArtifactTicket={onIssueArtifactTicket} onOpenChange={dialogs.setPresentationOpen} onOpenDocument={(targetId) => { dialogs.setPresentationOpen(false); navigation.openDocument(targetId); }} onOpenSecuritySettings={onOpenSecuritySettings} onOpenWikilink={(targetSlugOrTitle, event) => { dialogs.setPresentationOpen(false); stage.handleOpenWikilink(targetSlugOrTitle, event); }} onQueryInkadeView={onQueryInkadeView} onSubmitArtifactComment={onSubmitArtifactComment} open={dialogs.presentationOpen} spaces={state.spaces} theme={stage.effectiveTheme} title={doc.title} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs} />
      )}
    </div>
  );
}

export function DocumentDetailView(props: DocumentDetailViewProps): React.ReactElement {
  useKatexStylesheet();
  const state = useDocumentDetailState(props);
  const { t, client, navigation, environment, docQuery, doc, draft, stage, review } = state;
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
  const contextualResurfacing = useContextualResurfacing({
    enabled: Boolean(doc && supportsDirectMarkdown && !stage.pdfAsset && !environment.embed),
    text: stage.editing ? draft.markdown || doc?.contentMarkdown || "" : doc?.contentMarkdown || "",
    title: doc?.title, currentDocId: state.documentId, workspaceDocs: state.workspaceDocs,
  });

  const wrapWorkspace = (content: React.ReactElement, header?: React.ReactElement): React.ReactElement =>
    state.embeddedInList ? content : (
      <WorkspaceLayout
        header={header} paneManaged
        {...(doc && state.documentId ? { rightRail: { toc: <DocumentOutlineSidebarPanel bindings={review.bindingsQuery.data ?? EMPTY_BINDINGS} highlights={review.highlightsQuery.data ?? EMPTY_HIGHLIGHTS} onOpenThreadsTab={state.handleOpenThreadsTab} onScrollToHeading={stage.scrollToHeading} onScrollToHighlight={stage.scrollToHighlight} store={stage.activeHeadingStore} toc={stage.toc} />, inspectorDocument: doc } } : {})}
      >{content}</WorkspaceLayout>
    );

  if (!doc && docQuery.isPending) return wrapWorkspace(<DocumentDetailSkeleton isSplitOpen={state.isLgUp && stage.splitMode !== "closed"} />);
  if (!doc && docQuery.isError) {
    return wrapWorkspace(
      <div className="mx-auto flex max-w-xl flex-col items-center justify-center p-8">
        <Empty className="w-full rounded-xl border border-dashed py-12">
          <EmptyHeader><EmptyMedia variant="icon"><AlertTriangleIcon /></EmptyMedia><EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle><EmptyDescription>{docQuery.error instanceof Error ? docQuery.error.message : t("document.loadFailedDesc")}</EmptyDescription></EmptyHeader>
          <Button onClick={() => void docQuery.refetch()} size="sm">{t("common.retry")}</Button>
        </Empty>
      </div>,
    );
  }
  if (!doc) return wrapWorkspace(<div className="p-8 text-center text-sm text-muted-foreground">{t("document.notFoundOrForbidden")}</div>);
  if (!supportsDirectMarkdown && doc.dailyDate) return <DailyOutlineView date={doc.dailyDate} embedded={state.embeddedInList} hideHeader={state.suppressEmbeddedDailyHeader} readonly={state.isReadOnly} />;

  const headerBarProps = buildHeaderProps(state, "bar");
  return wrapWorkspace(
    <DocumentDetailBodyContent
      contextualResurfacing={contextualResurfacing} doc={doc} headerBarProps={headerBarProps}
      mergeReviews={mergeReviewsState.mergeReviews} onDismissMergeReview={handleDismissMergeReview}
      onIssueArtifactTicket={handleIssueArtifactTicket} onOpenSecuritySettings={handleOpenSecuritySettings}
      onQueryInkadeView={handleQueryInkadeView} onRollbackMergeReview={handleRollbackMergeReview}
      onSubmitArtifactComment={handleSubmitArtifactComment} state={state} supportsDirectMarkdown={supportsDirectMarkdown}
    />,
    <DocumentHeaderBar {...headerBarProps} />,
  );
}
