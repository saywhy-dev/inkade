import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import type { EditableDocumentKind } from "@inkade/core";
import {
  asDocumentId,
  DOCUMENT_KINDS,
  HIGHLIGHT_COLORS,
  stripLeadingDuplicateTitle,
  type DocumentRecord,
  type EntityCommentId,
  type ViewQueryRequestInput,
  AI_REWRITE_ACTIONS,
  AI_REWRITE_MODES,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { MarginaliaAnchorPosition } from "@inkade/editor/core";
import { ArticleReader, toggleMarkdownChecklistAtIndex } from "@inkade/editor/reader";
import { inkadeQueryKeys } from "@inkade/sdk";
import { Checkbox } from "@inkade/ui";
import type React from "react";
import { useMemo, useState } from "react";
import { useResolveDomAttachmentImages } from "../../lib/attachment-resolver.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import { useWebSyncActions } from "../sync/index.ts";
import { DocumentArticleEditStage } from "./DocumentArticleEditStage.tsx";
import { DocumentOutlineStage } from "./DocumentOutlineStage.tsx";
import { useWorkspaceTagColorResolver } from "./DocumentTagComboPicker.tsx";
import {
  buildMarginaliaSharedUiProps,
  buildSharedCommentContext,
  filterBindingsForDocumentOutline,
  type LinkedCommentTaskSummary,
} from "./document-marginalia-bridge.ts";
import { useOptionalDocumentAnnotationUi } from "../shared/document-annotation-ui-context.tsx";
import { readRestorableConflictEmergencyDraft } from "./useDocumentEmergencyDraftLifecycle.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";
import {
  resolveWikilinkTargetId,
  uploadDocumentAttachmentWithOfflineFallback,
  useDocumentTaskEmbedHandlers,
} from "./useDocumentTaskEmbedHandlers.ts";

export { uploadDocumentAttachmentWithOfflineFallback };

const AI_REWRITE_CONTEXT_EXCERPT_CHARS = 800;

/**
 * Resolves the outbound context sent to AI rewrite. Defaults strictly to selection-only
 * (`undefined`) so full document bodies are never silently exfiltrated.
 */
export function buildOutboundRewriteContext(
  fullMarkdown: string,
  selectedText: string,
  includeContext: boolean,
): string | undefined {
  if (!includeContext) return undefined;
  const trimmedSelected = selectedText.trim();
  if (!trimmedSelected || !fullMarkdown) return undefined;
  const idx = fullMarkdown.indexOf(trimmedSelected);
  if (idx < 0) return undefined;
  const half = Math.floor(AI_REWRITE_CONTEXT_EXCERPT_CHARS / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(fullMarkdown.length, idx + trimmedSelected.length + half);
  const excerpt = fullMarkdown.slice(start, end);
  return excerpt.trim() === trimmedSelected ? undefined : excerpt;
}

export interface DocumentDetailStageProps {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly hoveredCommentId?: EntityCommentId | null | undefined;
  readonly linkedTasksByCommentId?: Readonly<Record<string, readonly LinkedCommentTaskSummary[]>> | undefined;
  readonly marginRailActive?: boolean | undefined;
  readonly shouldSubmitReplyOnKeyDown?: ((event: React.KeyboardEvent) => boolean) | undefined;
  readonly onHoverComment?: ((commentId: EntityCommentId | null) => void) | undefined;
  readonly onReaderAnchorPositionsChange?: ((positions: readonly MarginaliaAnchorPosition[]) => void) | undefined;
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
  readonly taskEmbed?: ReturnType<typeof useDocumentTaskEmbedHandlers> | undefined;
}

function handleDocStageWikilinkClick(
  state: DocumentDetailState,
  targetSlugOrTitle: string,
  event?: MouseEvent | React.MouseEvent,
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
      state.navigation.openSidePeek(matchedId);
      return;
    }
  }
  state.stage.handleOpenWikilink(targetSlugOrTitle, event);
}

function buildArticleEditBridgeActions({
  state,
  doc,
  offlineEngine,
  taskEmbed,
  includeAiContext,
  onAiMenuActiveChange,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
  annotationUi,
}: DocumentDetailStageProps & {
  readonly offlineEngine: NonNullable<ReturnType<typeof useWebSyncActions>>["runtime"]["engine"] | null;
  readonly taskEmbed: ReturnType<typeof useDocumentTaskEmbedHandlers>;
  readonly includeAiContext: boolean;
  readonly onAiMenuActiveChange: (active: boolean) => void;
  readonly annotationUi?: ReturnType<typeof useOptionalDocumentAnnotationUi>;
}): React.ComponentProps<typeof DocumentArticleEditStage>["actions"] {
  const { t, client, navigation, queryClient, draft, stage, review } = state;
  const ctx = buildSharedCommentContext(state, doc, annotationUi);

  const handleCreateLinkedDocument = async ({ title, kind }: { readonly title: string; readonly kind: EditableDocumentKind }) => {
    try {
      const created = await client.documents.create({ spaceId: doc.spaceId, kind, title, contentMarkdown: kind === DOCUMENT_KINDS.byKey.Article ? `# ${title}\n\n` : undefined });
      await queryClient.refetchQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void invalidateQueryKey(queryClient, inkadeQueryKeys.workspaceSummary());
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
    const uploaded = await uploadDocumentAttachmentWithOfflineFallback({
      file,
      targetDocId: resolvedId,
      client,
      offlineEngine,
      queryClient,
    });
    if (!uploaded) throw new Error(t("document.createDocFailed"));
    return uploaded;
  };

  return {
    onAddComment: ctx.commentActions.onAddComment,
    onAiLookupStream: async ({ selectedText, prompt, fullMarkdown, onDelta, signal }) => {
      const resolvedDoc = state.documentId ? doc : await draft.ensureMaterializedDoc({ kind: "article" });
      if (!resolvedDoc) throw new Error(t("document.createDocFailed"));
      const contextMarkdown = buildOutboundRewriteContext(
        fullMarkdown,
        selectedText,
        includeAiContext,
      );
      return client.ai.rewriteStream(
        {
          documentId: resolvedDoc.id,
          mode: AI_REWRITE_MODES.byKey.Lookup,
          docTitle: resolvedDoc.title,
          action: AI_REWRITE_ACTIONS.byKey.Custom,
          prompt,
          selectedText,
          ...(contextMarkdown ? { contextMarkdown } : {}),
        },
        { onDelta, signal },
      );
    },
    onAiRewriteStream: async ({ action, prompt, selectedText, fullMarkdown, onDelta, signal }) => {
      const resolvedDoc = state.documentId ? doc : await draft.ensureMaterializedDoc({ kind: "article" });
      if (!resolvedDoc) throw new Error(t("document.createDocFailed"));
      const contextMarkdown = buildOutboundRewriteContext(
        fullMarkdown,
        selectedText,
        includeAiContext,
      );
      return client.ai.rewriteStream(
        {
          documentId: resolvedDoc.id,
          mode: AI_REWRITE_MODES.byKey.Rewrite,
          docTitle: resolvedDoc.title,
          action,
          ...(prompt ? { prompt } : {}),
          selectedText,
          ...(contextMarkdown ? { contextMarkdown } : {}),
        },
        { onDelta, signal },
      );
    },
    onAiMenuActiveChange,
    onAskAgent: ctx.askForAnchor,
    onAskFromComment: (comment) => ctx.askForAnchor({ quote: comment.anchor?.quote ?? "" }),
    onBatchSendComments: review.handleBatchSendComments,
    onBindAdeThread: (query) => {
      void (async () => {
        const resolvedDoc = state.documentId ? doc : await draft.ensureMaterializedDoc({ kind: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article" });
        if (!resolvedDoc) return;
        state.openDispatch({
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: resolvedDoc.id },
          spaceId: resolvedDoc.spaceId,
          title: resolvedDoc.title,
          excerpt: query.trim() || resolvedDoc.title,
          defaultTitle: query.trim() || resolvedDoc.title,
        });
      })();
    },
    onChangeMarkdown: draft.handleDraftMarkdownChange,
    onConvertToTask: (comment) => review.handleConvertCommentToTask(comment, doc.spaceId),
    onCreateComment: ctx.commentActions.onCreate,
    onCreateLinkedDocument: handleCreateLinkedDocument,
    onCreateMissingDoc: (title) => review.createMissingDocMutation.mutate(title),
    onDeleteComment: ctx.commentActions.onDelete,
    onDirtyChange: () => { if (!state.isReadOnly) { draft.setIsDirty(true); draft.setAutosaveStatus("unsaved"); } },
    onDispatchAde: ({ anchor, instruction }) => {
      void (async () => {
        const resolvedDoc = state.documentId ? doc : await draft.ensureMaterializedDoc({ kind: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "outline" : "article" });
        if (!resolvedDoc) return;
        state.openDispatch({
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: resolvedDoc.id },
          spaceId: resolvedDoc.spaceId,
          title: resolvedDoc.title,
          selectionAnchor: anchor,
          excerpt: instruction ? `${anchor.quote}\n\n${instruction}` : anchor.quote,
          defaultTitle: instruction ? instruction.slice(0, 72) : t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
        });
      })();
    },
    onExtractBlockToDocument: (payload) => {
      void (async () => {
        const sourceDoc = state.documentId ? doc : ((await draft.ensureMaterializedDoc({ kind: "article" })) ?? doc);
        await state.extractArticleSelectionToDoc({
          sourceDoc, markdown: payload.markdown, titleHint: payload.titleHint, replaceRange: payload.replaceRange,
          onReplaceSourceRange: (range, target) => stage.editorRef.current?.replaceRangeWithWikilink(range, target),
        });
      })();
    },
    onFindOpenChange: stage.setFindOpen,
    onFocusTitle: () => stage.titleRef.current?.focusEnd(),
    onHighlightSelection: ({ quote, color }) =>
      ctx.commentActions.onCreate({ quote, prefixContext: "", suffixContext: "", color: color === HIGHLIGHT_COLORS.byKey.Blue ? "sky" : color }),
    onIssueArtifactTicket,
    onModeChange: stage.setEditorMode,
    onOpenAiSettings: () => navigation.openSettings?.("rag"),
    onOpenBinding: (binding) => state.openBindingTarget(binding),
    onOpenDocument: (targetId) => navigation.openDocument(targetId),
    onOpenSecuritySettings,
    onOpenTask: taskEmbed.onOpenTask,
    onOpenWikilink: (target, event) => handleDocStageWikilinkClick(state, target, event),
    onPromoteChecklistToTask: state.isReadOnly ? undefined : taskEmbed.onPromoteChecklistToTask,
    onQueryInkadeView,
    onQuickCreateTask: state.isReadOnly ? undefined : taskEmbed.onQuickCreateTask,
    onReopenComment: ctx.commentActions.onReopen,
    onResolveConflict: () => state.openInspectorTarget("revisions"),
    onResolveComment: ctx.commentActions.onResolve,
    onSave: stage.handleImmediateSave,
    onScrollToComment: stage.scrollToComment,
    onSelectComment: ctx.commentActions.onSelect,
    onSendToAgent: review.handleSendCommentToAgent,
    onShowToolbarChange: stage.setShowFormatBar,
    onStatusFilterChange: ctx.commentActions.onStatusFilterChange,
    onSubmitArtifactComment,
    onToggleLinkedTask: review.handleToggleLinkedTask,
    onToggleTaskComplete: state.isReadOnly ? undefined : taskEmbed.onToggleTaskComplete,
    onUpdateComment: ctx.commentActions.onUpdate,
    onUploadError: (error, file) => inkadeNotifier.error(t("document.uploadAttachmentFailed", { filename: file.name }), error),
    onUploadFile: handleUploadFile,
    resolveTask: taskEmbed.resolveTask,
  };
}

function DocumentArticleEditBridge(
  props: DocumentDetailStageProps & {
    readonly offlineEngine: NonNullable<ReturnType<typeof useWebSyncActions>>["runtime"]["engine"] | null;
    readonly taskEmbed: ReturnType<typeof useDocumentTaskEmbedHandlers>;
    readonly resolveTagColor: ReturnType<typeof useWorkspaceTagColorResolver>;
  },
): React.ReactElement {
  const { state, doc } = props;
  const { draft, stage, review, t } = state;
  const { preferences } = useUserPreferences();
  const [includeAiContext, setIncludeAiContext] = useState(false);
  const [aiMenuActive, setAiMenuActive] = useState(false);
  const annotationUi = useOptionalDocumentAnnotationUi();
  const ctx = buildSharedCommentContext(state, doc, annotationUi);
  const actions = buildArticleEditBridgeActions({
    ...props,
    includeAiContext,
    onAiMenuActiveChange: setAiMenuActive,
    annotationUi,
  });
  const marginaliaUi = buildMarginaliaSharedUiProps(annotationUi);

  return (
    <>
      <DocumentArticleEditStage
        actions={actions}
        marginalia={{
          activeCommentId: annotationUi?.activeCommentId ?? stage.activeCommentId,
          anchorPositions: stage.editorAnchorPositions,
          marginaliaUi,
          batchSending: review.batchSendCommentsMutation.isPending,
          bindings: ctx.sharedBindings,
          bridgeSessions: stage.onlineBridgeSessions,
          comments: ctx.sharedComments,
          deliveryReceipts: review.deliveryReceipts,
          linkedTasksByCommentId: props.linkedTasksByCommentId,
          marginRailActive: props.marginRailActive,
          repliesByCommentId: ctx.repliesByCommentId,
          replyingCommentId: ctx.replyingCommentId,
          sendingCommentId: ctx.sendingCommentId,
          statusFilter: annotationUi?.statusFilter ?? stage.commentStatusFilter,
        }}
        session={{
          autosaveStatus: draft.autosaveStatus,
          doc,
          editorHostRef: stage.editorHostRef,
          onEditorHostChange: stage.setEditorHostEl,
          editorMode: stage.editorMode,
          editorRef: stage.editorRef,
          editorSessionKey: stage.editorSessionKey,
          effectiveTheme: stage.effectiveTheme,
          findOpen: stage.findOpen,
          hasConflict: review.hasConflict,
          conflictServerVersion: review.conflictServerDoc?.version,
          suppressConflictBanner: Boolean(
            review.hasConflict && review.conflictServerDoc && review.conflictDiff,
          ),
          isDirty: draft.isDirty,
          isReadOnly: state.isReadOnly,
          saving: review.saveMutation.isPending,
          showFormatBar: stage.showFormatBar,
          typographyPrefs: stage.typographyPrefs,
        }}
        workspace={{
          personalPrompts: preferences.personalPrompts.templates,
          resolveTagColor: props.resolveTagColor,
          showAiShortcuts: preferences.layout.showAiShortcuts,
          spaces: state.spaces,
          templates: state.dialogs.templatesQuery.data ?? [],
          workspaceDocs: state.workspaceDocs,
        }}
      />
      {(aiMenuActive || includeAiContext) && (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground"
          data-testid="ai-outbound-scope-notice"
        >
          <span>
            {includeAiContext
              ? t("outboundScope.withContext", { chars: AI_REWRITE_CONTEXT_EXCERPT_CHARS })
              : t("outboundScope.selectionOnly")}
          </span>
          <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
            <Checkbox
              checked={includeAiContext}
              data-testid="ai-outbound-include-context-toggle"
              onCheckedChange={(checked) => setIncludeAiContext(checked === true)}
            />
            <span>{t("outboundScope.includeContextToggle")}</span>
          </label>
        </div>
      )}
    </>
  );
}

function DocumentDetailStageBody(
  props: DocumentDetailStageProps & {
    readonly displayDoc: DocumentRecord;
    readonly offlineEngine: NonNullable<ReturnType<typeof useWebSyncActions>>["runtime"]["engine"] | null;
    readonly taskEmbed: ReturnType<typeof useDocumentTaskEmbedHandlers>;
  },
): React.ReactElement {
  const {
    state,
    doc,
    displayDoc,
    offlineEngine,
    taskEmbed,
    hoveredCommentId,
    onHoverComment,
    onReaderAnchorPositionsChange,
    onQueryInkadeView,
    onIssueArtifactTicket,
    onSubmitArtifactComment,
    onOpenSecuritySettings,
  } = props;
  const { draft, navigation, stage, review } = state;
  const annotationUi = useOptionalDocumentAnnotationUi();
  const resolveTagColor = useWorkspaceTagColorResolver();
  const marginaliaUi = useMemo(() => buildMarginaliaSharedUiProps(annotationUi), [annotationUi]);
  const outlineNodeIds = useMemo(
    () =>
      new Set(
        (stage.primaryOutlineNodesQuery.data ?? [])
          .filter((node) => node.deletedAt === null)
          .map((node) => String(node.id)),
      ),
    [stage.primaryOutlineNodesQuery.data],
  );

  if (DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities.supportsOutlineNodes) {
    return (
      <DocumentOutlineStage
        activePdfAnnotationId={stage.activePdfAnnotationId} activePdfPage={stage.activePdfPage}
        bindings={filterBindingsForDocumentOutline(review.bindingsQuery, doc.id, outlineNodeIds)} distillingPdfPage={stage.distillingPdfPage} doc={doc}
        editorSessionKey={stage.editorSessionKey} fetchPdfBytes={stage.fetchPdfBytes} findOpen={stage.findOpen}
        highlightedNodeId={stage.highlightedNodeId} isPending={Boolean(state.documentId && stage.primaryOutlineNodesQuery.isPending)}
        isReadOnly={state.isReadOnly} nodes={state.documentId ? (stage.primaryOutlineNodesQuery.data ?? []) : []}
        onBatchMutate={review.handlePrimaryOutlineBatch} onClickTag={(tag) => navigation.openLibrary({ tag })}
        onCopyBlockLink={(nodeId, deepLink) => stage.handleCopyBlockLink(nodeId, deepLink)}
        onCreateMirror={stage.handleCreateOutlineMirror} onCreatePdfAnnotation={stage.handleCreatePdfAnnotation}
        onDeletePdfAnnotation={stage.handleDeletePdfAnnotation}
        onDispatchNode={(node) => {
          void (async () => {
            const resolvedDoc = state.documentId ? doc : await draft.ensureMaterializedDoc({ kind: "outline" });
            if (!resolvedDoc) return;
            state.openDispatch({
              target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: resolvedDoc.id },
              spaceId: resolvedDoc.spaceId,
              title: resolvedDoc.title,
              nodeId: node.id,
              excerpt: node.contentText || node.contentMarkdown,
            });
          })();
        }}
        onDistillPdfPage={stage.handleDistillPdfPage} onFindOpenChange={stage.setFindOpen}
        onOpenBlockDeepLink={stage.handleOpenBlockDeepLink} onOpenDocument={(targetSlugOrId) => stage.handleOpenWikilink(targetSlugOrId)}
        onOpenMirroredSource={(mirrorId) => void stage.handleOpenMirroredSource(mirrorId)} onOpenPdfCitation={stage.handleOpenPdfCitation}
        onPromoteToArticle={(rootNode, subtree) => {
          void (async () => {
            const resolvedDoc = state.documentId ? doc : await draft.ensureMaterializedDoc({ kind: "outline" });
            if (!resolvedDoc) return;
            await state.promoteOutlineNode({ documentId: resolvedDoc.id, rootNode, subtree, preferredSpaceId: resolvedDoc.spaceId });
          })();
        }}
        onSearchWorkspaceNodes={stage.handleSearchWorkspaceNodes} outlineEditorRef={stage.outlineEditorRef}
        pdfAsset={stage.pdfAsset} resolveTagColor={resolveTagColor} workspaceDocs={state.workspaceDocs}
      />
    );
  }

  if (stage.editing) {
    return <DocumentArticleEditBridge key={stage.editorSessionKey} {...props} doc={displayDoc} offlineEngine={offlineEngine} resolveTagColor={resolveTagColor} taskEmbed={taskEmbed} />;
  }

  const ctx = buildSharedCommentContext(state, doc, annotationUi);
  return (
    <ArticleReader
      activeCommentId={annotationUi?.activeCommentId ?? stage.activeCommentId}
      agentActions={{
        batchSendingComments: review.batchSendCommentsMutation.isPending,
        onAskAgent: ctx.askForAnchor,
        onBatchSendComments: review.handleBatchSendComments,
        onMarkAgentUpdateRead: () => review.markAgentReadMutation.mutate(),
        onOpenBinding: (binding) => state.openBindingTarget(binding),
        onSendToAgent: review.handleSendCommentToAgent,
        onViewDiff: () => review.setShowAgentDiff((prev) => !prev),
      }}
      artifactActions={{ onIssueArtifactTicket, onQueryInkadeView, onSubmitArtifactComment }}
      bindings={ctx.sharedBindings} bridgeSessions={stage.onlineBridgeSessions}
      commentActions={{
        ...ctx.commentActions,
        onAnchorPositionsChange: onReaderAnchorPositionsChange,
      }}
      comments={ctx.sharedComments}
      deliveryReceipts={review.deliveryReceipts}
      document={{ ...displayDoc, unreadAgentUpdate: false }} embeddedInCanvas
      enableKeyboardNav={!review.showAgentDiff}
      hideTitleHeader hideTypographyControl
      hoveredCommentId={hoveredCommentId}
      linkedTasksByCommentId={props.linkedTasksByCommentId}
      marginaliaUi={marginaliaUi}
      marginRailActive={props.marginRailActive}
      navigationActions={{
        onCreateMissingDoc: (title) => review.createMissingDocMutation.mutate(title),
        onExcerptToDaily: (anchor, mdQuote) => void review.handleExcerptToDaily(anchor, mdQuote),
        onOpenDocument: (targetId) => navigation.openDocument(targetId),
        onOpenSecuritySettings,
        onOpenWikilink: (target, event) => handleDocStageWikilinkClick(state, target, event),
      }}
      onChangeTypographyPrefs={stage.handleTypographyChange}
      onConvertToTask={(comment) => review.handleConvertCommentToTask(comment, doc.spaceId)}
      onHoverComment={onHoverComment}
      onToggleLinkedTask={review.handleToggleLinkedTask}
      overlayOwnerId={state.overlayOwnerId}
      readerFont={stage.typographyPrefs.fontFamily}
      readerFontSize={stage.typographyPrefs.fontSize} readerMeasure={stage.typographyPrefs.measure}
      readOnly={state.isReadOnly}
      resolveTagColor={resolveTagColor}
      repliesByCommentId={ctx.repliesByCommentId}
      replyingCommentId={ctx.replyingCommentId}
      sendingCommentId={ctx.sendingCommentId}
      shouldSubmitReplyOnKeyDown={props.shouldSubmitReplyOnKeyDown}
      showMarginaliaRail={false} showToc={false}
      spaces={state.spaces} statusFilter={annotationUi?.statusFilter ?? stage.commentStatusFilter} suppressInnerSepiaBox
      taskActions={{
        resolveTask: taskEmbed.resolveTask,
        onToggleTaskComplete: state.isReadOnly ? undefined : taskEmbed.onToggleTaskComplete,
        onToggleChecklistItem: state.isReadOnly
          ? undefined
          : (itemIndex, nextChecked) => {
              const canonicalBody = stripLeadingDuplicateTitle(
                displayDoc.contentMarkdown,
                displayDoc.title,
              );
              const nextBody = toggleMarkdownChecklistAtIndex(canonicalBody, itemIndex, nextChecked);
              if (nextBody === null || nextBody === canonicalBody) return;
              draft.handleDraftMarkdownChange(nextBody);
              stage.handleImmediateSave(nextBody, doc.version);
            },
        onOpenTask: taskEmbed.onOpenTask,
      }}
      theme={stage.effectiveTheme} typographyPrefs={stage.typographyPrefs} workspaceDocs={state.workspaceDocs}
    />
  );
}

function DocumentDetailStageWithOwnTaskEmbed(
  props: DocumentDetailStageProps & {
    readonly displayDoc: DocumentRecord;
    readonly offlineEngine: NonNullable<ReturnType<typeof useWebSyncActions>>["runtime"]["engine"] | null;
  },
): React.ReactElement {
  const taskEmbed = useDocumentTaskEmbedHandlers(props.state, props.displayDoc);
  return <DocumentDetailStageBody {...props} taskEmbed={taskEmbed} />;
}

export function DocumentDetailStage(props: DocumentDetailStageProps): React.ReactElement {
  const { state, doc } = props;
  const webSync = useWebSyncActions();
  const offlineEngine =
    webSync && !webSync.isLocalStorageDegraded ? webSync.runtime.engine : null;
  const workspaceScope = resolveNewDocWorkspaceScope(state.client.getConnectionConfig().baseUrl);
  const displayDoc = useMemo<DocumentRecord>(() => {
    const restored = state.documentId
      ? readRestorableConflictEmergencyDraft(workspaceScope, asDocumentId(state.documentId))
      : null;
    if (!restored || doc.kind !== DOCUMENT_KINDS.byKey.Article) return doc;
    return { ...doc, contentMarkdown: restored.contentMarkdown };
  }, [doc, state.documentId, workspaceScope]);
  useResolveDomAttachmentImages(state.stage.primaryContentRef, webSync?.attachmentResolver, displayDoc.contentMarkdown);

  if (props.taskEmbed) {
    return (
      <DocumentDetailStageBody
        {...props}
        displayDoc={displayDoc}
        offlineEngine={offlineEngine}
        taskEmbed={props.taskEmbed}
      />
    );
  }
  return (
    <DocumentDetailStageWithOwnTaskEmbed
      {...props}
      displayDoc={displayDoc}
      offlineEngine={offlineEngine}
    />
  );
}
