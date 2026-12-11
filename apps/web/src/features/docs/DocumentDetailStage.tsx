import {
  asDocumentId,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type ViewQueryRequestInput,
} from "@inkade/core";
import type { MarginaliaAnchorPosition } from "@inkade/editor/core";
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
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { useOptionalWebSyncContext } from "../sync/index.ts";
import { DocumentArticleEditStage } from "./DocumentArticleEditStage.tsx";
import { DocumentOutlineStage } from "./DocumentOutlineStage.tsx";
import {
  buildDocumentRailMarginaliaProps,
  buildSharedHighlightContext,
  type LinkedHighlightTaskSummary,
} from "./document-marginalia-bridge.ts";
import { readRestorableConflictEmergencyDraft } from "./useDocumentEmergencyDraftLifecycle.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export { buildDocumentRailMarginaliaProps, buildSharedHighlightContext };

export interface DocumentDetailStageProps {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly hoveredHighlightId?: HighlightId | null | undefined;
  readonly linkedTasksByHighlightId?: Readonly<Record<string, readonly LinkedHighlightTaskSummary[]>> | undefined;
  readonly marginRailActive?: boolean | undefined;
  readonly shouldSubmitReplyOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onHoverHighlight?: ((hlId: HighlightId | null) => void) | undefined;
  readonly onReaderAnchorPositionsChange?: ((positions: readonly MarginaliaAnchorPosition[]) => void) | undefined;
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

function resolveWikilinkTargetId(state: DocumentDetailState, targetSlugOrTitle: string): DocumentId | null {
  const cleanTitle = (targetSlugOrTitle.split("#")[0] ?? targetSlugOrTitle).trim().toLowerCase();
  if (!cleanTitle) return null;
  const match = state.workspaceDocs.find(
    (item) =>
      item.slug.toLowerCase() === cleanTitle ||
      item.title.trim().toLowerCase() === cleanTitle ||
      item.id.toLowerCase() === cleanTitle,
  );
  return match?.id ?? null;
}

function handleDocStageWikilinkClick(
  state: DocumentDetailState,
  targetSlugOrTitle: string,
  event?: React.MouseEvent,
): void {
  const wantsSidePeek = Boolean(
    event &&
      (event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey ||
        (event.currentTarget instanceof HTMLElement && event.currentTarget.dataset.sidePeek === "true")),
  );
  if (wantsSidePeek) {
    const matchedId = resolveWikilinkTargetId(state, targetSlugOrTitle);
    if (matchedId) {
      useWorkspaceShellStore.getState().openSidePeek(matchedId);
      return;
    }
  }
  state.stage.handleOpenWikilink(targetSlugOrTitle, event);
}

function buildArticleEditBridgeActions({
  state,
  doc,
  offlineEngine,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
}: DocumentDetailStageProps & {
  readonly offlineEngine: NonNullable<ReturnType<typeof useOptionalWebSyncContext>>["runtime"]["engine"] | null;
}): React.ComponentProps<typeof DocumentArticleEditStage>["actions"] {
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

  return {
    onAddHighlightComment: ctx.highlightActions.onAddComment,
    onAiRewriteStream: ({ action, prompt, selectedText, fullMarkdown, onDelta, signal }) =>
      client.ai.rewriteStream({ documentId: doc.id, docTitle: doc.title, action, ...(prompt ? { prompt } : {}), selectedText, contextMarkdown: fullMarkdown }, { onDelta, signal }),
    onAskAgent: ctx.askForAnchor,
    onAskFromHighlight: (hl) => ctx.askForAnchor({ quote: hl.quote }),
    onBatchSendHighlights: review.handleBatchSendHighlights,
    onBindAdeThread: (query) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, excerpt: query.trim() || doc.title, defaultTitle: query.trim() || doc.title }),
    onChangeMarkdown: draft.handleDraftMarkdownChange,
    onConvertToTask: (hl) => review.handleConvertHighlightToTask(hl, doc.spaceId),
    onCreateHighlight: ctx.highlightActions.onCreate,
    onCreateLinkedDocument: handleCreateLinkedDocument,
    onCreateMissingDoc: (title) => review.createMissingDocMutation.mutate(title),
    onDeleteHighlight: ctx.highlightActions.onDelete,
    onDirtyChange: () => { if (!state.isReadOnly) { draft.setIsDirty(true); draft.setAutosaveStatus("unsaved"); } },
    onDispatchAde: ({ anchor, instruction }) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, selectionAnchor: anchor, excerpt: instruction ? `${anchor.quote}\n\n${instruction}` : anchor.quote, defaultTitle: instruction ? instruction.slice(0, 72) : t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }) }),
    onExtractBlockToDocument: (payload) => {
      void (async () => {
        const sourceDoc = state.documentId ? doc : ((await draft.ensureMaterializedDoc({ kind: "article" })) ?? doc);
        await state.extractArticleSelectionToDoc({
          sourceDoc, markdown: payload.markdown, titleHint: payload.titleHint, replaceRange: payload.replaceRange,
          onReplaceSourceRange: (range, target) => stage.editorRef.current?.replaceRangeWithWikilink?.(range, target),
        });
      })();
    },
    onFindOpenChange: stage.setFindOpen,
    onFocusTitle: () => stage.titleRef.current?.focusEnd(),
    onHighlightSelection: ({ quote, color }) => ctx.highlightActions.onCreate({ quote, prefixContext: "", suffixContext: "", color }),
    onIssueArtifactTicket,
    onModeChange: stage.setEditorMode,
    onOpenAiSettings: () => navigation.openSettings?.("rag"),
    onOpenBinding: (binding) => state.openBindingTarget(binding),
    onOpenDocument: (targetId) => navigation.openDocument(targetId),
    onOpenSecuritySettings,
    onOpenWikilink: (target, event) => handleDocStageWikilinkClick(state, target, event),
    onQueryInkadeView,
    onReopenHighlight: ctx.highlightActions.onReopen,
    onResolveConflict: () => state.openInspectorTarget("revisions"),
    onResolveHighlight: ctx.highlightActions.onResolve,
    onSave: stage.handleImmediateSave,
    onScrollToHighlight: stage.scrollToHighlight,
    onSelectHighlight: ctx.highlightActions.onSelect,
    onSendToAgent: review.handleSendHighlightToAgent,
    onShowToolbarChange: stage.setShowFormatBar,
    onStatusFilterChange: ctx.highlightActions.onStatusFilterChange,
    onSubmitArtifactComment,
    onToggleLinkedTask: review.handleToggleLinkedTask,
    onUpdateHighlight: ctx.highlightActions.onUpdate,
    onUploadError: (error, file) => inkadeNotifier.error(t("document.uploadAttachmentFailed", { filename: file.name }), error),
    onUploadFile: handleUploadFile,
  };
}

function DocumentArticleEditBridge(
  props: DocumentDetailStageProps & {
    readonly offlineEngine: NonNullable<ReturnType<typeof useOptionalWebSyncContext>>["runtime"]["engine"] | null;
  },
): React.ReactElement {
  const { state, doc } = props;
  const { draft, stage, review } = state;
  const ctx = buildSharedHighlightContext(state, doc);
  const actions = buildArticleEditBridgeActions(props);

  return (
    <DocumentArticleEditStage
      actions={actions}
      marginalia={{
        activeHighlightId: stage.activeHighlightId,
        anchorPositions: stage.editorAnchorPositions,
        batchSending: review.batchSendHighlightsMutation.isPending,
        bindings: ctx.sharedBindings,
        bridgeSessions: stage.onlineBridgeSessions,
        commentsByHighlightId: review.commentsByHighlightId,
        deliveryReceipts: review.deliveryReceipts,
        highlights: ctx.sharedHighlights,
        linkedTasksByHighlightId: props.linkedTasksByHighlightId,
        marginRailActive: props.marginRailActive,
        replyingHighlightId: ctx.replyingHighlightId,
        sendingHighlightId: ctx.sendingHighlightId,
        statusFilter: stage.highlightStatusFilter,
      }}
      session={{
        autosaveStatus: draft.autosaveStatus,
        doc,
        editorHostRef: stage.editorHostRef,
        editorMode: stage.editorMode,
        editorRef: stage.editorRef,
        editorSessionKey: stage.editorSessionKey,
        effectiveTheme: stage.effectiveTheme,
        findOpen: stage.findOpen,
        hasConflict: review.hasConflict,
        isDirty: draft.isDirty,
        isReadOnly: state.isReadOnly,
        saving: review.saveMutation.isPending,
        showFormatBar: stage.showFormatBar,
        typographyPrefs: stage.typographyPrefs,
      }}
      workspace={{
        spaces: state.spaces,
        templates: state.dialogs.templatesQuery.data ?? [],
        workspaceDocs: state.workspaceDocs,
      }}
    />
  );
}

export function DocumentDetailStage(props: DocumentDetailStageProps): React.ReactElement {
  const {
    state,
    doc,
    hoveredHighlightId,
    onHoverHighlight,
    onReaderAnchorPositionsChange,
    onQueryInkadeView,
    onIssueArtifactTicket,
    onSubmitArtifactComment,
    onOpenSecuritySettings,
  } = props;
  const { client, navigation, stage, review } = state;
  const webSync = useOptionalWebSyncContext();
  const offlineEngine = webSync?.runtime.engine ?? null;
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
      document={{ ...displayDoc, unreadAgentUpdate: false }} embeddedInCanvas
      enableKeyboardNav={!review.showAgentDiff}
      hideTitleHeader hideTypographyControl
      highlightActions={{
        ...ctx.highlightActions,
        onAnchorPositionsChange: onReaderAnchorPositionsChange,
      }}
      highlights={ctx.sharedHighlights}
      hoveredHighlightId={hoveredHighlightId}
      linkedTasksByHighlightId={props.linkedTasksByHighlightId}
      marginRailActive={props.marginRailActive}
      navigationActions={{
        onCreateMissingDoc: (title) => review.createMissingDocMutation.mutate(title),
        onExcerptToDaily: (anchor, mdQuote) => void review.handleExcerptToDaily(anchor, mdQuote),
        onOpenDocument: (targetId) => navigation.openDocument(targetId),
        onOpenSecuritySettings,
        onOpenWikilink: (target, event) => handleDocStageWikilinkClick(state, target, event),
      }}
      onChangeTypographyPrefs={stage.handleTypographyChange}
      onConvertToTask={(hl) => review.handleConvertHighlightToTask(hl, doc.spaceId)}
      onHoverHighlight={onHoverHighlight}
      onToggleLinkedTask={review.handleToggleLinkedTask}
      readerFont={stage.typographyPrefs.fontFamily}
      readerFontSize={stage.typographyPrefs.fontSize} readerMeasure={stage.typographyPrefs.measure}
      readOnly={state.isReadOnly} replyingHighlightId={ctx.replyingHighlightId} sendingHighlightId={ctx.sendingHighlightId}
      shouldSubmitReplyOnKeyDown={props.shouldSubmitReplyOnKeyDown}
      showMarginaliaRail={false} showToc={false}
      spaces={state.spaces} statusFilter={stage.highlightStatusFilter} suppressInnerSepiaBox
      theme={stage.effectiveTheme} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs}
    />
  );
}
