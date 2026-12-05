import {
  asDocumentId,
  asOutlineNodeId,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
  type ViewQueryRequestInput,
} from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import { ArticleReader } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeBacklinks, useInkadeUnlinkedMentions } from "@inkade/sdk/react";
import {
  Button,
  cn,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
} from "@inkade/ui";
import { ChatSquareIcon } from "@solar-icons/react/linear/chat-square";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { useCallback } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { DocumentDetailSkeleton } from "../shell/ViewSkeletons.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { BacklinksPanel } from "./BacklinksPanel.tsx";
import { ContextualRelatedBadge } from "./ContextualRelatedBadge.tsx";
import { DocumentArticleEditStage } from "./DocumentArticleEditStage.tsx";
import { selectDocumentHeaderBarProps, selectDocumentReviewPanelsProps } from "./document-detail-adapters.ts";
import { DocumentHeaderBar } from "./DocumentHeaderBar.tsx";
import { DocumentOutlineSidebarPanel } from "./DocumentOutlineSidebarPanel.tsx";
import { DocumentOutlineStage } from "./DocumentOutlineStage.tsx";
import { DocumentReviewPanels } from "./DocumentReviewPanels.tsx";
import { DocumentShareDialog, MobileTocDrawer } from "./DocumentShareAndTocDrawers.tsx";
import { NewDocStarterStrip } from "./NewDocStarterStrip.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import { PresentationModal } from "./PresentationModal.tsx";
import { type DocumentDetailViewProps, EMPTY_BINDINGS, EMPTY_HIGHLIGHTS } from "./types.ts";
import { type DocumentDetailState, useDocumentDetailState } from "./useDocumentDetailState.ts";
import { useContextualResurfacing } from "./useContextualResurfacing.ts";
import { useLinkMentionMutation } from "./useLinkMentionMutation.ts";

function EmbeddedDocumentBacklinks({
  doc,
  workspaceDocs,
  spaces,
  isReadOnly,
  onNavigate,
}: {
  readonly doc: DocumentRecord;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly isReadOnly: boolean;
  readonly onNavigate: (sourceDocumentId: string, sourceNodeId: string | null) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const backlinksQuery = useInkadeBacklinks(doc.id);
  const unlinkedMentionsQuery = useInkadeUnlinkedMentions(isReadOnly ? undefined : doc.id);
  const { linkingMentionKey, handleLinkMention } = useLinkMentionMutation({
    doc,
    docId: doc.id,
  });

  const links = backlinksQuery.data ?? [];
  const mentions = unlinkedMentionsQuery.data ?? [];
  if (links.length === 0 && mentions.length === 0) {
    return null;
  }

  return (
    <section
      className="mt-8 flex flex-col gap-3 border-t border-border/60 pt-6"
      data-testid="embedded-document-backlinks"
    >
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        <LinkMinimalistic2Icon className="size-3.5" />
        <span>{t("reader.graphLinksTab")}</span>
      </div>
      <BacklinksPanel
        linkingMentionKey={linkingMentionKey}
        links={links}
        onLinkMention={isReadOnly ? undefined : handleLinkMention}
        onNavigate={onNavigate}
        sourceDocuments={workspaceDocs}
        spaces={spaces}
        unlinkedMentions={mentions}
        variant="embedded"
      />
    </section>
  );
}

export type { DocumentDetailViewProps };

function DocumentStatusFooter({
  doc,
  readingStats,
  revisionCount,
  sepia,
  onOpenRevisions,
  contextualBadge,
}: {
  readonly doc: DocumentRecord;
  readonly readingStats: DocumentDetailState["readingStats"];
  readonly revisionCount: number;
  readonly sepia: boolean;
  readonly onOpenRevisions: () => void;
  readonly contextualBadge?: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <footer
      className={cn(
        "flex shrink-0 flex-nowrap items-center justify-between gap-2 border-t border-[var(--inkade-divider)] bg-background px-4 py-1.5 text-[11px] text-foreground/75 lg:px-8",
        sepia && "inkade-paper-sepia",
      )}
      data-testid="document-status-bar"
    >
      <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap tabular-nums">
        {doc.kind !== "outline" && (
          <>
            <span className="truncate">{t("document.statusWordCharCount", { words: readingStats.wordCount, chars: readingStats.charCount })}</span>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            <span className="hidden sm:inline">{t("reader.readingTime", { minutes: readingStats.minutes })}</span>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {contextualBadge}
        <button className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono transition-colors hover:bg-accent hover:text-foreground" onClick={onOpenRevisions} title={t("document.statusRevisionsCount", { count: revisionCount })} type="button">
          <span>{t("common.version", { version: doc.version })}</span>
        </button>
      </div>
    </footer>
  );
}

function DocumentContextualAiButton({ onDispatch }: { readonly onDispatch: () => void }): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="pointer-events-auto absolute right-5 bottom-4 z-10 hidden lg:block">
      <Menu>
        <MenuTrigger render={<Button aria-label={t("document.contextualAiAria")} className="rounded-full border border-border/60 bg-background/90 text-muted-foreground shadow-xs backdrop-blur-xs hover:text-foreground" data-testid="document-contextual-ai-btn" size="icon-sm" title={t("document.contextualAiAria")} variant="ghost" />}>
          <SparklesIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuItem onClick={() => useWorkspaceShellStore.getState().toggleRightRail("ask")}>
            <ChatSquareIcon /><span>{t("document.contextualAskAction")}</span>
          </MenuItem>
          <MenuItem onClick={onDispatch}><PlaneIcon /><span>{t("document.contextualDispatchAction")}</span></MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}

function DocumentDetailStage({
  state,
  doc,
  onQueryInkadeView,
  onIssueArtifactTicket,
  onSubmitArtifactComment,
  onOpenSecuritySettings,
}: {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly onQueryInkadeView: (spec: ViewQueryRequestInput) => ReturnType<DocumentDetailState["client"]["views"]["query"]>;
  readonly onIssueArtifactTicket: (id: Parameters<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>[0]) => ReturnType<DocumentDetailState["client"]["artifacts"]["issueSandboxTicket"]>;
  readonly onSubmitArtifactComment: (id: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[0], input: Parameters<DocumentDetailState["client"]["artifacts"]["submitComment"]>[1]) => ReturnType<DocumentDetailState["client"]["artifacts"]["submitComment"]>;
  readonly onOpenSecuritySettings: () => void;
}): React.ReactElement {
  const { t, client, navigation, queryClient } = state;

  if (doc.kind === "outline") {
    return (
      <DocumentOutlineStage
        activePdfAnnotationId={state.activePdfAnnotationId}
        activePdfPage={state.activePdfPage}
        bindings={state.bindingsQuery.data ?? []}
        distillingPdfPage={state.distillingPdfPage}
        doc={doc}
        editorSessionKey={state.editorSessionKey}
        fetchPdfBytes={state.fetchPdfBytes}
        findOpen={state.findOpen}
        highlightedNodeId={state.highlightedNodeId}
        isPending={Boolean(state.documentId && state.primaryOutlineNodesQuery.isPending)}
        isReadOnly={state.isReadOnly}
        nodes={state.documentId ? (state.primaryOutlineNodesQuery.data ?? []) : []}
        onBatchMutate={state.handlePrimaryOutlineBatch}
        onFindOpenChange={state.setFindOpen}
        onClickTag={(tag) => navigation.openLibrary({ tag })}
        onCopyBlockLink={(nodeId, deepLink) => state.handleCopyBlockLink(nodeId, deepLink)}
        onCreateMirror={state.handleCreateOutlineMirror}
        onCreatePdfAnnotation={state.handleCreatePdfAnnotation}
        onDeletePdfAnnotation={state.handleDeletePdfAnnotation}
        onDispatchNode={(node) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, nodeId: node.id, excerpt: node.contentText || node.contentMarkdown })}
        onDistillPdfPage={state.handleDistillPdfPage}
        onOpenBlockDeepLink={state.handleOpenBlockDeepLink}
        onOpenDocument={(targetSlugOrId) => state.handleOpenWikilink(targetSlugOrId)}
        onOpenMirroredSource={(mirrorId) => void state.handleOpenMirroredSource(mirrorId)}
        onOpenPdfCitation={state.handleOpenPdfCitation}
        onPromoteToArticle={(rootNode, subtree) =>
          void state.promoteOutlineNode({
            documentId: doc.id,
            rootNode,
            subtree,
            preferredSpaceId: doc.spaceId,
          })
        }
        onSearchWorkspaceNodes={state.handleSearchWorkspaceNodes}
        outlineEditorRef={state.outlineEditorRef}
        pdfAsset={state.pdfAsset}
        workspaceDocs={state.workspaceDocs}
      />
    );
  }

  if (state.editing) {
    return (
      <DocumentArticleEditStage
        activeHighlightId={state.activeHighlightId}
        autosaveStatus={state.autosaveStatus}
        bindings={state.bindingsQuery.data ?? EMPTY_BINDINGS}
        bridgeSessions={state.onlineBridgeSessions}
        commentsByHighlightId={state.commentsByHighlightId}
        deliveryReceipts={state.deliveryReceipts}
        doc={doc}
        editorAnchorPositions={state.editorAnchorPositions}
        editorHostRef={state.editorHostRef}
        editorMode={state.editorMode}
        editorRef={state.editorRef}
        editorSessionKey={state.editorSessionKey}
        effectiveTheme={state.effectiveTheme}
        findOpen={state.findOpen}
        hasConflict={state.hasConflict}
        highlightStatusFilter={state.highlightStatusFilter}
        highlights={state.highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
        isDirty={state.isDirty}
        isReadOnly={state.isReadOnly}
        onAddHighlightComment={state.handleAddHighlightComment}
        batchSendingHighlights={state.batchSendHighlightsMutation.isPending}
        onBatchSendHighlights={state.handleBatchSendHighlights}
        onAiRewriteStream={({ action, prompt, selectedText, fullMarkdown, onDelta, signal }) =>
          client.ai.rewriteStream({ documentId: doc.id, docTitle: doc.title, action, ...(prompt ? { prompt } : {}), selectedText, contextMarkdown: fullMarkdown }, { onDelta, signal })
        }
        onAskAgent={(anchor) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, selectionAnchor: anchor, excerpt: anchor.quote, defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }) })}
        onAskFromHighlight={(hl) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, selectionAnchor: { quote: hl.quote }, excerpt: hl.quote, defaultTitle: t("document.askPrefix", { quote: hl.quote.slice(0, 60) }) })}
        onBindAdeThread={(query) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, excerpt: query.trim() || doc.title, defaultTitle: query.trim() || doc.title })}
        onChangeMarkdown={state.handleDraftMarkdownChange}
        onDirtyChange={() => { if (!state.isReadOnly) { state.setIsDirty(true); state.setAutosaveStatus("unsaved"); } }}
        onCreateHighlight={(input) =>
          state.createHighlightMutation.mutate({
            quote: input.quote,
            prefixContext: input.prefixContext,
            suffixContext: input.suffixContext,
            color: input.color,
            ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
          })
        }
        onCreateLinkedDocument={async ({ title, kind }) => {
          try {
            const created = await client.documents.create({ spaceId: doc.spaceId, kind, title, contentMarkdown: kind === "article" ? `# ${title}\n\n` : undefined });
            await queryClient.refetchQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
            inkadeNotifier.success(t("document.createdFromWikilink", { title: created.title }));
            return { id: created.id, title: created.title };
          } catch (err) {
            inkadeNotifier.error(t("document.createDocFailed"), err);
            return null;
          }
        }}
        onCreateMissingDoc={(title) => state.createMissingDocMutation.mutate(title)}
        onDeleteHighlight={(id) => state.deleteHighlightMutation.mutate(id)}
        onDispatchAde={({ anchor, instruction }) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, selectionAnchor: anchor, excerpt: instruction ? `${anchor.quote}\n\n${instruction}` : anchor.quote, defaultTitle: instruction ? instruction.slice(0, 72) : t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }) })}
        onExtractBlockToDocument={(payload) => {
          void (async () => {
            const sourceDoc = state.documentId
              ? doc
              : ((await state.ensureMaterializedDoc({ kind: "article" })) ?? doc);
            await state.extractArticleSelectionToDoc({
              sourceDoc,
              markdown: payload.markdown,
              titleHint: payload.titleHint,
              replaceRange: payload.replaceRange,
              onReplaceSourceRange: (range, target) =>
                state.editorRef.current?.replaceRangeWithWikilink?.(range, target),
            });
          })();
        }}
        onFindOpenChange={state.setFindOpen}
        onFocusTitle={() => state.titleRef.current?.focusEnd()}
        onHighlightSelection={({ quote, color }) => state.createHighlightMutation.mutate({ quote, prefixContext: "", suffixContext: "", color })}
        onIssueArtifactTicket={onIssueArtifactTicket}
        onModeChange={state.setEditorMode}
        onOpenAiSettings={() => navigation.openSettings?.("rag")}
        onOpenBinding={(binding) => state.openBindingTarget(binding)}
        onOpenDocument={(targetId) => navigation.openDocument(targetId)}
        onOpenSecuritySettings={onOpenSecuritySettings}
        onOpenWikilink={state.handleOpenWikilink}
        onQueryInkadeView={onQueryInkadeView}
        onReopenHighlight={(highlightId) => state.reopenHighlightMutation.mutate({ highlightId, documentId: doc.id })}
        onResolveConflict={() => state.openInspectorTarget("revisions")}
        onResolveHighlight={(highlightId) => state.resolveHighlightMutation.mutate({ highlightId, documentId: doc.id })}
        onSave={state.handleImmediateSave}
        onScrollToHighlight={state.scrollToHighlight}
        onSelectHighlight={(hlId) => state.setActiveHighlightId(hlId)}
        onSendToAgent={state.handleSendHighlightToAgent}
        onShowToolbarChange={state.setShowFormatBar}
        onStatusFilterChange={state.setHighlightStatusFilter}
        onSubmitArtifactComment={onSubmitArtifactComment}
        onUpdateHighlight={(highlightId, patch) => state.updateHighlightMutation.mutate({ highlightId, patch })}
        onUploadError={(error, file) =>
          inkadeNotifier.error(t("document.uploadAttachmentFailed", { filename: file.name }), error)
        }
        onUploadFile={async (file) => {
          const resolvedId =
            state.documentId ?? (await state.ensureMaterializedDoc({ kind: "article" }))?.id;
          if (!resolvedId) {
            throw new Error(t("document.createDocFailed"));
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          const uploaded = await client.attachments.upload({ documentId: resolvedId, filename: file.name, mimeType: file.type || "application/octet-stream", data: bytes });
          return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename };
        }}
        replyingHighlightId={state.addCommentMutation.isPending ? (state.addCommentMutation.variables?.highlightId ?? null) : null}
        saving={state.saveMutation.isPending}
        sendingHighlightId={state.sendHighlightToAgentMutation.isPending ? (state.sendHighlightToAgentMutation.variables?.highlightId ?? null) : null}
        showFormatBar={state.showFormatBar}
        showInlineMarginalia={state.anyRightRailOpen || state.isSplitOpen || !state.isXlUp}
        showRailMarginalia={!state.anyRightRailOpen && !state.isSplitOpen}
        spaces={state.spaces}
        templates={state.templatesQuery.data ?? []}
        typographyPrefs={state.typographyPrefs}
        workspaceDocs={state.workspaceDocs}
      />
    );
  }

  return (
    <ArticleReader
      activeHighlightId={state.activeHighlightId}
      agentActions={{
        batchSendingHighlights: state.batchSendHighlightsMutation.isPending,
        onAskAgent: (anchor) => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, selectionAnchor: anchor, excerpt: anchor.quote, defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }) }),
        onBatchSendHighlights: state.handleBatchSendHighlights,
        onMarkAgentUpdateRead: () => state.markAgentReadMutation.mutate(),
        onOpenBinding: (binding) => state.openBindingTarget(binding),
        onSendToAgent: state.handleSendHighlightToAgent,
        onViewDiff: () => { state.setReviewMode("inline"); state.setShowAgentDiff((prev) => !prev); },
      }}
      artifactActions={{ onIssueArtifactTicket, onQueryInkadeView, onSubmitArtifactComment }}
      bindings={state.bindingsQuery.data ?? EMPTY_BINDINGS}
      bridgeSessions={state.onlineBridgeSessions}
      commentsByHighlightId={state.commentsByHighlightId}
      deliveryReceipts={state.deliveryReceipts}
      document={{ ...doc, unreadAgentUpdate: false }}
      enableKeyboardNav={!state.showAgentDiff}
      hideTitleHeader
      hideTypographyControl
      highlightActions={{
        onAddComment: state.handleAddHighlightComment,
        onCreate: (input) =>
          state.createHighlightMutation.mutate({
            quote: input.quote,
            prefixContext: input.prefixContext,
            suffixContext: input.suffixContext,
            color: input.color,
            ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
          }),
        onDelete: (id) => state.deleteHighlightMutation.mutate(id),
        onReopen: (highlightId) => state.reopenHighlightMutation.mutate({ highlightId, documentId: doc.id }),
        onResolve: (highlightId) => state.resolveHighlightMutation.mutate({ highlightId, documentId: doc.id }),
        onSelect: (hlId) => state.setActiveHighlightId(hlId),
        onSelectionQuoteChange: state.setSelectedReaderQuote,
        onStatusFilterChange: state.setHighlightStatusFilter,
        onUpdate: (highlightId, patch) => state.updateHighlightMutation.mutate({ highlightId, patch }),
      }}
      highlights={state.highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
      navigationActions={{
        onCreateMissingDoc: (title) => state.createMissingDocMutation.mutate(title),
        onExcerptToDaily: (anchor, mdQuote) => void state.handleExcerptToDaily(anchor, mdQuote),
        onOpenDocument: (targetId) => navigation.openDocument(targetId),
        onOpenSecuritySettings,
        onOpenWikilink: state.handleOpenWikilink,
      }}
      onChangeTypographyPrefs={state.handleTypographyChange}
      readOnly={state.isReadOnly}
      readerFont={state.typographyPrefs.fontFamily}
      readerFontSize={state.typographyPrefs.fontSize}
      readerMeasure={state.typographyPrefs.measure}
      replyingHighlightId={state.addCommentMutation.isPending ? (state.addCommentMutation.variables?.highlightId ?? null) : null}
      sendingHighlightId={state.sendHighlightToAgentMutation.isPending ? (state.sendHighlightToAgentMutation.variables?.highlightId ?? null) : null}
      showMarginaliaRail={!state.anyRightRailOpen && !state.isSplitOpen}
      showToc={false}
      spaces={state.spaces}
      statusFilter={state.highlightStatusFilter}
      suppressInnerSepiaBox
      theme={state.effectiveTheme}
      typographyPrefs={state.typographyPrefs}
      workspaceDocs={state.workspaceDocs}
    />
  );
}

export function DocumentDetailView(props: DocumentDetailViewProps): React.ReactElement {
  useKatexStylesheet();
  const state = useDocumentDetailState(props);
  const { t, client, navigation, environment, docQuery, doc } = state;

  const handleQueryInkadeView = useCallback((spec: ViewQueryRequestInput) => client.views.query(spec), [client]);
  const handleIssueArtifactTicket = useCallback(
    (artifactId: Parameters<typeof client.artifacts.issueSandboxTicket>[0]) => client.artifacts.issueSandboxTicket(artifactId),
    [client],
  );
  const handleSubmitArtifactComment = useCallback(
    (artifactId: Parameters<typeof client.artifacts.submitComment>[0], input: Parameters<typeof client.artifacts.submitComment>[1]) =>
      client.artifacts.submitComment(artifactId, input),
    [client],
  );
  const handleOpenSecuritySettings = useCallback(() => navigation.openSettings?.("security"), [navigation]);
  const contextualResurfacing = useContextualResurfacing({
    enabled: Boolean(doc && doc.kind !== "outline" && !state.pdfAsset && !environment.embed),
    text: state.editing ? state.draftMarkdown || doc?.contentMarkdown || "" : doc?.contentMarkdown || "",
    title: doc?.title,
    currentDocId: state.documentId,
    workspaceDocs: state.workspaceDocs,
  });

  const wrapWorkspace = (content: React.ReactElement, header?: React.ReactElement): React.ReactElement =>
    state.embeddedInList ? content : (
      <WorkspaceLayout
        header={header}
        paneManaged
        {...(doc && state.documentId ? { rightRail: { toc: <DocumentOutlineSidebarPanel bindings={state.bindingsQuery.data ?? EMPTY_BINDINGS} highlights={state.highlightsQuery.data ?? EMPTY_HIGHLIGHTS} onOpenThreadsTab={state.handleOpenThreadsTab} onScrollToHeading={state.scrollToHeading} onScrollToHighlight={state.scrollToHighlight} store={state.activeHeadingStore} toc={state.toc} />, inspectorDocument: doc } } : {})}
      >{content}</WorkspaceLayout>
    );

  if (!doc && docQuery.isPending) return wrapWorkspace(<DocumentDetailSkeleton isSplitOpen={state.isLgUp && state.splitMode !== "closed"} />);
  if (!doc && docQuery.isError) {
    return wrapWorkspace(
      <div className="mx-auto flex max-w-xl flex-col items-center justify-center p-8">
        <Empty className="w-full rounded-xl border border-dashed py-12">
          <EmptyHeader><EmptyMedia variant="icon"><DangerTriangleIcon /></EmptyMedia><EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle><EmptyDescription>{docQuery.error instanceof Error ? docQuery.error.message : t("document.loadFailedDesc")}</EmptyDescription></EmptyHeader>
          <Button onClick={() => void docQuery.refetch()} size="sm">{t("common.retry")}</Button>
        </Empty>
      </div>,
    );
  }
  if (!doc) return wrapWorkspace(<div className="p-8 text-center text-sm text-muted-foreground">{t("document.notFoundOrForbidden")}</div>);
  if (doc.kind === "outline" && doc.dailyDate) return <DailyOutlineView date={doc.dailyDate} embedded={state.embeddedInList} hideHeader={state.suppressEmbeddedDailyHeader} readonly={state.isReadOnly} />;

  const measureClass = state.pdfAsset
    ? "max-w-none"
    : cn(
        resolveWidthContainerClass({ kind: "reader", measure: state.readerMeasure }),
        state.readerMeasure === "full" && state.toc.length >= 2 && "xl:pr-16",
      );

  return wrapWorkspace(
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        {state.embeddedInList && <DocumentHeaderBar {...selectDocumentHeaderBarProps(state, "bar")} />}
        <div className="relative min-h-0 min-w-0 flex-1">
          <ScrollArea className="h-full min-h-0 w-full min-w-0" contentClassName="w-full min-w-0 max-w-full" overscrollContain viewportClassName="overflow-x-hidden" viewportRef={state.primaryScrollRef}>
            <div className={cn("min-h-full w-full min-w-0 max-w-full", state.typographyPrefs.paper === "sepia" && "inkade-paper-sepia")} data-paper={state.typographyPrefs.paper === "sepia" ? "sepia" : undefined} data-slot="document-canvas">
              <div className="w-full min-w-0 max-w-full px-4 lg:px-8">
                <div className={cn("mx-auto flex w-full min-w-0 max-w-full flex-col gap-3 pb-6", !state.pdfAsset && !state.embeddedInList ? "pt-6 sm:pt-10" : "pt-3", measureClass)}>
                  <DocumentHeaderBar {...selectDocumentHeaderBarProps(state, "hero")} />
                  {state.showStarterStrip && (
                    <NewDocStarterStrip
                      activeKind={state.draftKind}
                      busy={state.starterBusy}
                      initialStarterAction={state.initialStarterAction}
                      onApplyTemplate={(tplId) => void state.handleStarterApplyTemplate(tplId)}
                      onClipUrl={(url) => void state.handleStarterClipUrl(url)}
                      onImportFile={(file) => void state.handleStarterImportFile(file)}
                      onSelectBlankArticle={state.handleStarterSelectBlankArticle}
                      onSelectOutline={state.handleStarterSelectOutline}
                      onVoiceTranscribed={(res) => {
                        if (res.document) {
                          navigation.openDocument(res.document.id);
                        }
                      }}
                      spaceId={doc.spaceId}
                      templates={state.allTemplatesQuery.data ?? []}
                      userNotesMarkdown={state.draftMarkdown}
                    />
                  )}
                  <DocumentReviewPanels {...selectDocumentReviewPanelsProps(state)} />
                  <div className="relative flex min-w-0 max-w-full items-start gap-4">
                    <div className="min-w-0 max-w-full flex-1" data-reader-font={state.typographyPrefs.fontFamily} data-reader-measure={state.typographyPrefs.measure} ref={state.primaryContentRef} style={{ fontFamily: state.typographyPrefs.fontFamily === "serif" ? "var(--font-serif)" : state.typographyPrefs.fontFamily === "mono" ? "var(--font-mono)" : undefined }}>
                      {doc.kind !== "outline" && !state.editing && <DocumentFindBar canReplace={false} containerRef={state.primaryContentRef} onClose={() => state.setFindOpen(false)} open={state.findOpen} />}
                      <DocumentDetailStage doc={doc} onIssueArtifactTicket={handleIssueArtifactTicket} onOpenSecuritySettings={handleOpenSecuritySettings} onQueryInkadeView={handleQueryInkadeView} onSubmitArtifactComment={handleSubmitArtifactComment} state={state} />
                      {Boolean(state.documentId) && !state.pdfAsset && (
                        <EmbeddedDocumentBacklinks
                          doc={doc}
                          isReadOnly={state.isReadOnly}
                          onNavigate={(sourceDocumentId, sourceNodeId) =>
                            navigation.openDocument(
                              asDocumentId(sourceDocumentId),
                              sourceNodeId ? { nodeId: asOutlineNodeId(sourceNodeId) } : undefined,
                            )
                          }
                          spaces={state.spaces}
                          workspaceDocs={state.workspaceDocs}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </ScrollArea>
          {doc.kind !== "outline" && state.toc.length >= 2 && (
            <div className="pointer-events-auto absolute top-14 right-3 z-10 hidden xl:block">
              <OutlineTickScrubber ariaLabel={t("reader.tickScrubberAria")} isSplitOpen={state.isSplitOpen} onScrollToHeading={state.scrollToHeading} outlineTitle={t("reader.sidebarOutlineTitle")} store={state.activeHeadingStore} toc={state.toc} />
            </div>
          )}
          {!environment.embed && !state.isReadOnly && doc.kind !== "outline" && Boolean(state.documentId) && (
            <DocumentContextualAiButton onDispatch={() => state.openDispatch({ documentId: doc.id, documentTitle: doc.title, excerpt: doc.excerpt || doc.contentText.slice(0, 240) })} />
          )}
        </div>
        {Boolean(state.documentId) && (
          <DocumentStatusFooter
            contextualBadge={
              <ContextualRelatedBadge
                hits={contextualResurfacing.hits}
                onDismiss={contextualResurfacing.dismissHit}
                onInsertWikilink={
                  !state.isReadOnly && doc.kind !== "outline"
                    ? (hit) => {
                        const base =
                          (state.editing
                            ? state.editorRef.current?.flushMarkdown() ?? state.draftMarkdown
                            : doc.contentMarkdown) || "";
                        const linkToken = `[[${hit.title}]]`;
                        const nextMarkdown = base.trimEnd()
                          ? `${base.trimEnd()}\n\n${linkToken}\n`
                          : `${linkToken}\n`;
                        state.handleDraftMarkdownChange(nextMarkdown);
                        state.handleImmediateSave(nextMarkdown, doc.version);
                        contextualResurfacing.dismissHit(hit.documentId);
                      }
                    : undefined
                }
                onOpenDocument={(targetId) => navigation.openDocument(targetId)}
                onOpenSplit={(targetId) => useWorkspaceShellStore.getState().openSplitDocument(targetId)}
              />
            }
            doc={doc}
            onOpenRevisions={() => state.openInspectorTarget("revisions")}
            readingStats={state.readingStats}
            revisionCount={state.revisionCount}
            sepia={state.typographyPrefs.paper === "sepia"}
          />
        )}
      </div>
      <MobileTocDrawer onOpenChange={state.setMobileTocOpen} onScrollToHeading={state.scrollToHeading} open={state.mobileTocOpen} toc={state.toc} visible={doc.kind !== "outline"} />
      <DocumentShareDialog activeShareLinks={state.activeShareLinks} buildPublicShareUrl={state.buildPublicShareUrl} creatingLink={state.quickShareMutation.isPending} docTitle={doc.title} isPendingLinks={state.shareLinksQuery.isPending} onCreateShareLink={() => state.quickShareMutation.mutate()} onOpenChange={state.setShareOpen} onOpenInspector={() => { state.setShareOpen(false); state.openInspectorTarget("share"); }} onRevokeShareLink={(shareLinkId) => state.revokeShareLinkMutation.mutate(shareLinkId)} open={state.shareOpen} revokingShareLinkId={state.revokeShareLinkMutation.isPending ? (state.revokeShareLinkMutation.variables ?? null) : null} />
      <DispatchAdeDialog onClose={() => state.setDispatchTarget(null)} target={state.dispatchTarget} />
      {doc.kind !== "outline" && (
        <PresentationModal bindings={state.bindingsQuery.data ?? EMPTY_BINDINGS} markdown={state.editing ? state.draftMarkdown || doc.contentMarkdown : doc.contentMarkdown} onIssueArtifactTicket={handleIssueArtifactTicket} onOpenChange={state.setPresentationOpen} onOpenDocument={(targetId) => { state.setPresentationOpen(false); navigation.openDocument(targetId); }} onOpenSecuritySettings={handleOpenSecuritySettings} onOpenWikilink={(targetSlugOrTitle, event) => { state.setPresentationOpen(false); state.handleOpenWikilink(targetSlugOrTitle, event); }} onQueryInkadeView={handleQueryInkadeView} onSubmitArtifactComment={handleSubmitArtifactComment} open={state.presentationOpen} spaces={state.spaces} theme={state.effectiveTheme} title={doc.title} typographyPrefs={state.typographyPrefs} workspaceDocs={state.workspaceDocs} />
      )}
    </div>,
    <DocumentHeaderBar {...selectDocumentHeaderBarProps(state, "bar")} />,
  );
}
