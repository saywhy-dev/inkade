import {
  asDocumentId,
  type DocumentRecord,
  type HighlightColor,
  type SelectionAnchor,
  type ViewQueryRequestInput,
} from "@inkade/core";
import { ArticleReader } from "@inkade/editor/reader";
import { inkadeQueryKeys } from "@inkade/sdk";
import { isOfflineOrNetworkFailure } from "@inkade/sdk/react";
import type React from "react";
import { useMemo } from "react";
import {
  notifyAttachmentMetaReady,
  stageOfflineImageAttachment,
  useResolveDomAttachmentImages,
} from "../../lib/attachment-resolver.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useOptionalWebSyncContext } from "../sync/index.ts";
import { DocumentArticleEditStage } from "./DocumentArticleEditStage.tsx";
import { DocumentOutlineStage } from "./DocumentOutlineStage.tsx";
import { readRestorableConflictEmergencyDraft } from "./useDocumentEmergencyDraftLifecycle.ts";
import { EMPTY_BINDINGS, EMPTY_HIGHLIGHTS } from "./types.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export interface DocumentDetailStageProps {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
}

export async function uploadDocumentAttachmentWithOfflineFallback(options: {
  readonly file: File;
  readonly targetDocId: string | null;
  readonly client: DocumentDetailState["client"];
  readonly offlineEngine: NonNullable<ReturnType<typeof useOptionalWebSyncContext>>["runtime"]["engine"] | null;
}): Promise<{ url: string; filename: string } | null> {
  const { file, targetDocId, client, offlineEngine } = options;
  if (!targetDocId) return null;
  const documentId = asDocumentId(targetDocId);
  const stageOffline = async (): Promise<{ url: string; filename: string } | null> => {
    if (!offlineEngine) return null;
    const staged = await stageOfflineImageAttachment(offlineEngine, { documentId, file });
    notifyAttachmentMetaReady(staged.attachmentId);
    return { url: staged.url, filename: staged.filename };
  };
  const isOffline =
    (offlineEngine !== null && offlineEngine.getState().online === false) ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  if (isOffline && offlineEngine) return stageOffline();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploaded = await client.attachments.upload({
      documentId,
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      data: bytes,
    });
    notifyAttachmentMetaReady(uploaded.attachment.id);
    return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename };
  } catch (err) {
    if (offlineEngine && isOfflineOrNetworkFailure(err, offlineEngine)) return stageOffline();
    throw err;
  }
}

function buildSharedHighlightContext(state: DocumentDetailState, doc: DocumentRecord) {
  const { t, stage, review } = state;
  const askForAnchor = (anchor: SelectionAnchor): void =>
    state.openDispatch({
      documentId: doc.id,
      documentTitle: doc.title,
      selectionAnchor: anchor,
      excerpt: anchor.quote,
      defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
    });

  const onCreate = (input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: HighlightColor;
    readonly noteMarkdown?: string | undefined;
  }) =>
    review.createHighlightMutation.mutate({
      quote: input.quote,
      prefixContext: input.prefixContext,
      suffixContext: input.suffixContext,
      color: input.color,
      ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
    });

  const highlightActions = {
    onAddComment: review.handleAddHighlightComment,
    onCreate,
    onDelete: (id: Parameters<typeof review.deleteHighlightMutation.mutate>[0]) => review.deleteHighlightMutation.mutate(id),
    onReopen: (highlightId: Parameters<typeof review.reopenHighlightMutation.mutate>[0]["highlightId"]) =>
      review.reopenHighlightMutation.mutate({ highlightId, documentId: doc.id }),
    onResolve: (highlightId: Parameters<typeof review.resolveHighlightMutation.mutate>[0]["highlightId"]) =>
      review.resolveHighlightMutation.mutate({ highlightId, documentId: doc.id }),
    onSelect: (hlId: Parameters<typeof stage.setActiveHighlightId>[0]) => stage.setActiveHighlightId(hlId),
    onSelectionQuoteChange: stage.setSelectedReaderQuote,
    onStatusFilterChange: stage.setHighlightStatusFilter,
    onUpdate: (
      highlightId: Parameters<typeof review.updateHighlightMutation.mutate>[0]["highlightId"],
      patch: Parameters<typeof review.updateHighlightMutation.mutate>[0]["patch"],
    ) => review.updateHighlightMutation.mutate({ highlightId, patch }),
  };

  return {
    askForAnchor,
    highlightActions,
    sharedBindings: review.bindingsQuery.data ?? EMPTY_BINDINGS,
    sharedHighlights: review.highlightsQuery.data ?? EMPTY_HIGHLIGHTS,
    replyingHighlightId: review.addCommentMutation.isPending ? (review.addCommentMutation.variables?.highlightId ?? null) : null,
    sendingHighlightId: review.sendHighlightToAgentMutation.isPending ? (review.sendHighlightToAgentMutation.variables?.highlightId ?? null) : null,
  };
}

function DocumentArticleEditBridge({
  state,
  doc,
  offlineEngine,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
}: DocumentDetailStageProps & {
  readonly offlineEngine: NonNullable<ReturnType<typeof useOptionalWebSyncContext>>["runtime"]["engine"] | null;
}): React.ReactElement {
  const { t, client, navigation, queryClient, draft, stage, review } = state;
  const ctx = buildSharedHighlightContext(state, doc);

  const handleCreateLinkedDocument = async ({ title, kind }: { readonly title: string; readonly kind: "article" | "outline" }) => {
    try {
      const created = await client.documents.create({ spaceId: doc.spaceId, kind, title, contentMarkdown: kind === "article" ? `# ${title}\n\n` : undefined });
      await queryClient.refetchQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      inkadeNotifier.success(t("document.createdFromWikilink", { title: created.title }));
      return { id: created.id, title: created.title };
    } catch (err) {
      inkadeNotifier.error(t("document.createDocFailed"), err);
      return null;
    }
  };

  const handleUploadFile = async (file: File) => {
    const resolvedId = state.documentId ?? (await draft.ensureMaterializedDoc({ kind: "article" }))?.id;
    if (!resolvedId) throw new Error(t("document.createDocFailed"));
    const uploaded = await uploadDocumentAttachmentWithOfflineFallback({ file, targetDocId: resolvedId, client, offlineEngine });
    if (!uploaded) throw new Error(t("document.createDocFailed"));
    return uploaded;
  };

  return (
    <DocumentArticleEditStage
      activeHighlightId={stage.activeHighlightId} autosaveStatus={draft.autosaveStatus}
      batchSendingHighlights={review.batchSendHighlightsMutation.isPending} bindings={ctx.sharedBindings}
      bridgeSessions={stage.onlineBridgeSessions} commentsByHighlightId={review.commentsByHighlightId}
      deliveryReceipts={review.deliveryReceipts} doc={doc} editorAnchorPositions={stage.editorAnchorPositions}
      editorHostRef={stage.editorHostRef} editorMode={stage.editorMode} editorRef={stage.editorRef}
      editorSessionKey={stage.editorSessionKey} effectiveTheme={stage.effectiveTheme} findOpen={stage.findOpen}
      hasConflict={review.hasConflict} highlights={ctx.sharedHighlights} highlightStatusFilter={stage.highlightStatusFilter}
      isDirty={draft.isDirty} isReadOnly={state.isReadOnly} onAddHighlightComment={ctx.highlightActions.onAddComment}
      onAiRewriteStream={({ action, prompt, selectedText, fullMarkdown, onDelta, signal }) =>
        client.ai.rewriteStream({ documentId: doc.id, docTitle: doc.title, action, ...(prompt ? { prompt } : {}), selectedText, contextMarkdown: fullMarkdown }, { onDelta, signal })
      }
      onAskAgent={ctx.askForAnchor} onAskFromHighlight={(hl) => ctx.askForAnchor({ quote: hl.quote })}
      onBatchSendHighlights={review.handleBatchSendHighlights}
      onBindAdeThread={(query) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, excerpt: query.trim() || doc.title, defaultTitle: query.trim() || doc.title })}
      onChangeMarkdown={draft.handleDraftMarkdownChange} onCreateHighlight={ctx.highlightActions.onCreate}
      onCreateLinkedDocument={handleCreateLinkedDocument} onCreateMissingDoc={(title) => review.createMissingDocMutation.mutate(title)}
      onDeleteHighlight={ctx.highlightActions.onDelete}
      onDirtyChange={() => { if (!state.isReadOnly) { draft.setIsDirty(true); draft.setAutosaveStatus("unsaved"); } }}
      onDispatchAde={({ anchor, instruction }) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, selectionAnchor: anchor, excerpt: instruction ? `${anchor.quote}\n\n${instruction}` : anchor.quote, defaultTitle: instruction ? instruction.slice(0, 72) : t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }) })}
      onExtractBlockToDocument={(payload) => {
        void (async () => {
          const sourceDoc = state.documentId ? doc : ((await draft.ensureMaterializedDoc({ kind: "article" })) ?? doc);
          await state.extractArticleSelectionToDoc({
            sourceDoc, markdown: payload.markdown, titleHint: payload.titleHint, replaceRange: payload.replaceRange,
            onReplaceSourceRange: (range, target) => stage.editorRef.current?.replaceRangeWithWikilink?.(range, target),
          });
        })();
      }}
      onFindOpenChange={stage.setFindOpen} onFocusTitle={() => stage.titleRef.current?.focusEnd()}
      onHighlightSelection={({ quote, color }) => ctx.highlightActions.onCreate({ quote, prefixContext: "", suffixContext: "", color })}
      onIssueArtifactTicket={onIssueArtifactTicket} onModeChange={stage.setEditorMode}
      onOpenAiSettings={() => navigation.openSettings?.("rag")} onOpenBinding={(binding) => state.openBindingTarget(binding)}
      onOpenDocument={(targetId) => navigation.openDocument(targetId)} onOpenSecuritySettings={onOpenSecuritySettings}
      onOpenWikilink={stage.handleOpenWikilink} onQueryInkadeView={onQueryInkadeView}
      onReopenHighlight={ctx.highlightActions.onReopen} onResolveConflict={() => state.openInspectorTarget("revisions")}
      onResolveHighlight={ctx.highlightActions.onResolve} onSave={stage.handleImmediateSave}
      onScrollToHighlight={stage.scrollToHighlight} onSelectHighlight={ctx.highlightActions.onSelect}
      onSendToAgent={review.handleSendHighlightToAgent} onShowToolbarChange={stage.setShowFormatBar}
      onStatusFilterChange={ctx.highlightActions.onStatusFilterChange} onSubmitArtifactComment={onSubmitArtifactComment}
      onUpdateHighlight={ctx.highlightActions.onUpdate}
      onUploadError={(error, file) => inkadeNotifier.error(t("document.uploadAttachmentFailed", { filename: file.name }), error)}
      onUploadFile={handleUploadFile} replyingHighlightId={ctx.replyingHighlightId} saving={review.saveMutation.isPending}
      sendingHighlightId={ctx.sendingHighlightId} showFormatBar={stage.showFormatBar}
      showInlineMarginalia={state.anyRightRailOpen || state.isSplitOpen || !state.isXlUp}
      showRailMarginalia={!state.anyRightRailOpen && !state.isSplitOpen} spaces={state.spaces}
      templates={state.dialogs.templatesQuery.data ?? []} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs}
    />
  );
}

export function DocumentDetailStage(props: DocumentDetailStageProps): React.ReactElement {
  const { state, doc, onQueryInkadeView, onIssueArtifactTicket, onSubmitArtifactComment, onOpenSecuritySettings } = props;
  const { client, navigation, stage, review } = state;
  const webSync = useOptionalWebSyncContext();
  const offlineEngine = webSync?.runtime.engine ?? null;
  // Edit and read-only surfaces must agree on the same body while a restored conflict draft is active.
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const displayDoc = useMemo<DocumentRecord>(() => {
    const restored = state.documentId
      ? readRestorableConflictEmergencyDraft(workspaceScope, asDocumentId(state.documentId))
      : null;
    if (!restored || doc.kind !== "article") return doc;
    return { ...doc, contentMarkdown: restored.contentMarkdown };
  }, [doc, state.documentId, workspaceScope]);
  useResolveDomAttachmentImages(stage.primaryContentRef, webSync?.attachmentResolver, displayDoc.contentMarkdown);

  if (DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsOutlineNodes) {
    return (
      <DocumentOutlineStage
        activePdfAnnotationId={stage.activePdfAnnotationId} activePdfPage={stage.activePdfPage}
        bindings={review.bindingsQuery.data ?? []} distillingPdfPage={stage.distillingPdfPage} doc={doc}
        editorSessionKey={stage.editorSessionKey} fetchPdfBytes={stage.fetchPdfBytes} findOpen={stage.findOpen}
        highlightedNodeId={stage.highlightedNodeId} isPending={Boolean(state.documentId && stage.primaryOutlineNodesQuery.isPending)}
        isReadOnly={state.isReadOnly} nodes={state.documentId ? (stage.primaryOutlineNodesQuery.data ?? []) : []}
        onBatchMutate={review.handlePrimaryOutlineBatch} onClickTag={(tag) => navigation.openLibrary({ tag })}
        onCopyBlockLink={(nodeId, deepLink) => stage.handleCopyBlockLink(nodeId, deepLink)}
        onCreateMirror={stage.handleCreateOutlineMirror} onCreatePdfAnnotation={stage.handleCreatePdfAnnotation}
        onDeletePdfAnnotation={stage.handleDeletePdfAnnotation}
        onDispatchNode={(node) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, nodeId: node.id, excerpt: node.contentText || node.contentMarkdown })}
        onDistillPdfPage={stage.handleDistillPdfPage} onFindOpenChange={stage.setFindOpen}
        onOpenBlockDeepLink={stage.handleOpenBlockDeepLink} onOpenDocument={(targetSlugOrId) => stage.handleOpenWikilink(targetSlugOrId)}
        onOpenMirroredSource={(mirrorId) => void stage.handleOpenMirroredSource(mirrorId)} onOpenPdfCitation={stage.handleOpenPdfCitation}
        onPromoteToArticle={(rootNode, subtree) => void state.promoteOutlineNode({ documentId: doc.id, rootNode, subtree, preferredSpaceId: doc.spaceId })}
        onSearchWorkspaceNodes={stage.handleSearchWorkspaceNodes} outlineEditorRef={stage.outlineEditorRef}
        pdfAsset={stage.pdfAsset} workspaceDocs={state.workspaceDocs}
      />
    );
  }

  if (stage.editing) {
    return <DocumentArticleEditBridge {...props} doc={displayDoc} offlineEngine={offlineEngine} />;
  }

  const ctx = buildSharedHighlightContext(state, doc);
  return (
    <ArticleReader
      activeHighlightId={stage.activeHighlightId}
      agentActions={{
        batchSendingHighlights: review.batchSendHighlightsMutation.isPending,
        onAskAgent: ctx.askForAnchor,
        onBatchSendHighlights: review.handleBatchSendHighlights,
        onMarkAgentUpdateRead: () => review.markAgentReadMutation.mutate(),
        onOpenBinding: (binding) => state.openBindingTarget(binding),
        onSendToAgent: review.handleSendHighlightToAgent,
        onViewDiff: () => { review.setReviewMode("inline"); review.setShowAgentDiff((prev) => !prev); },
      }}
      artifactActions={{ onIssueArtifactTicket, onQueryInkadeView, onSubmitArtifactComment }}
      bindings={ctx.sharedBindings} bridgeSessions={stage.onlineBridgeSessions}
      commentsByHighlightId={review.commentsByHighlightId} deliveryReceipts={review.deliveryReceipts}
      document={{ ...displayDoc, unreadAgentUpdate: false }} enableKeyboardNav={!review.showAgentDiff}
      hideTitleHeader hideTypographyControl highlightActions={ctx.highlightActions} highlights={ctx.sharedHighlights}
      navigationActions={{
        onCreateMissingDoc: (title) => review.createMissingDocMutation.mutate(title),
        onExcerptToDaily: (anchor, mdQuote) => void review.handleExcerptToDaily(anchor, mdQuote),
        onOpenDocument: (targetId) => navigation.openDocument(targetId),
        onOpenSecuritySettings, onOpenWikilink: stage.handleOpenWikilink,
      }}
      onChangeTypographyPrefs={stage.handleTypographyChange} readerFont={stage.typographyPrefs.fontFamily}
      readerFontSize={stage.typographyPrefs.fontSize} readerMeasure={stage.typographyPrefs.measure}
      readOnly={state.isReadOnly} replyingHighlightId={ctx.replyingHighlightId} sendingHighlightId={ctx.sendingHighlightId}
      showMarginaliaRail={!state.anyRightRailOpen && !state.isSplitOpen} showToc={false}
      spaces={state.spaces} statusFilter={stage.highlightStatusFilter} suppressInnerSepiaBox
      theme={stage.effectiveTheme} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs}
    />
  );
}
