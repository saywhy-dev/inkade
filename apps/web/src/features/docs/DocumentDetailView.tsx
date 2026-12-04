import type { ViewQueryRequestInput } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { ArticleEditor } from "@inkade/editor/article";
import { DocumentFindBar, MarginaliaOverlay } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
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
import { PresentationModal } from "./PresentationModal.tsx";
import { ChatSquareIcon } from "@solar-icons/react/linear/chat-square";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { PlaneIcon } from "@solar-icons/react/linear/plane";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { lazy, Suspense, useCallback } from "react";

const LazyPdfStudyViewer = lazy(() =>
  import("./PdfStudyViewer.tsx").then((mod) => ({ default: mod.PdfStudyViewer })),
);
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { DispatchAdeDialog } from "../shell/DispatchAdeDialog.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import {
  DocumentDetailSkeleton,
  OutlineTreeSkeleton,
} from "../shell/ViewSkeletons.tsx";
import { DailyOutlineView } from "../daily/DailyOutlineView.tsx";
import { DocumentHeaderBar } from "./DocumentHeaderBar.tsx";
import { DocumentOutlineSidebarPanel } from "./DocumentOutlineSidebarPanel.tsx";
import { DocumentReviewPanels } from "./DocumentReviewPanels.tsx";
import {
  DocumentShareDialog,
  MobileTocDrawer,
} from "./DocumentShareAndTocDrawers.tsx";
import { OutlineTickScrubber } from "./OutlineTickScrubber.tsx";
import {
  type DocumentDetailViewProps,
  EMPTY_BINDINGS,
  EMPTY_HIGHLIGHTS,
} from "./types.ts";
import { useDocumentDetailState } from "./useDocumentDetailState.ts";

export type { DocumentDetailViewProps };

export function DocumentDetailView(props: DocumentDetailViewProps): React.ReactElement {
  useKatexStylesheet();
  const state = useDocumentDetailState(props);
  const {
    t,
    client,
    navigation,
    environment,
    queryClient,
    isReadOnly,
    inspectorOpen,
    effectiveTheme,
    typographyPrefs,
    readerMeasure,
    isLgUp,
    isXlUp,
    editorMode,
    setEditorMode,
    showFormatBar,
    setShowFormatBar,
    findOpen,
    setFindOpen,
    highlightedNodeId,
    activeHighlightId,
    setActiveHighlightId,
    highlightStatusFilter,
    setHighlightStatusFilter,
    setSelectedReaderQuote,
    commentsByHighlightId,
    onlineBridgeSessions,
    showAgentDiff,
    setShowAgentDiff,
    setReviewMode,
    hasConflict,
    dispatchTarget,
    setDispatchTarget,
    mobileTocOpen,
    setMobileTocOpen,
    shareOpen,
    setShareOpen,
    primaryScrollRef,
    primaryContentRef,
    editorRef,
    titleRef,
    activeHeadingStore,
    latestDraftRef,
    setDraftMarkdown,
    isDirty,
    setIsDirty,
    autosaveStatus,
    editorHostRef,
    editorAnchorPositions,
    splitMode,
    spaces,
    workspaceDocs,
    docQuery,
    doc,
    pdfAsset,
    activePdfPage,
    activePdfAnnotationId,
    distillingPdfPage,
    fetchPdfBytes,
    handleCreatePdfAnnotation,
    handleDeletePdfAnnotation,
    handleDistillPdfPage,
    handleOpenPdfCitation,
    handleSearchWorkspaceNodes,
    handleCreateOutlineMirror,
    handleCopyBlockLink,
    handleOpenBlockDeepLink,
    handleOpenMirroredSource,
    editing,
    bindingsQuery,
    highlightsQuery,
    templatesQuery,
    primaryOutlineNodesQuery,
    shareLinksQuery,
    canonicalEditorBody,
    toc,
    readingStats,
    embeddedInList,
    isSplitOpen,
    activeShareLinks,
    buildPublicShareUrl,
    revisionCount,
    openDispatch,
    openBindingTarget,
    handleTypographyChange,
    handleImmediateSave,
    handleOpenWikilink,
    scrollToHeading,
    scrollToHighlight,
    handleOpenThreadsTab,
    quickShareMutation,
    revokeShareLinkMutation,
    handlePrimaryOutlineBatch,
    saveMutation,
    markAgentReadMutation,
    createHighlightMutation,
    updateHighlightMutation,
    deleteHighlightMutation,
    deliveryReceipts,
    addCommentMutation,
    sendHighlightToAgentMutation,
    handleAddHighlightComment,
    handleSendHighlightToAgent,
    resolveHighlightMutation,
    reopenHighlightMutation,
    createMissingDocMutation,
    handleExcerptToDaily,
    openInspectorTarget,
  } = state;

  const handleQueryInkadeView = useCallback(
    (spec: ViewQueryRequestInput) => client.views.query(spec),
    [client],
  );

  const handleIssueArtifactTicket = useCallback(
    (artifactId: Parameters<typeof client.artifacts.issueSandboxTicket>[0]) =>
      client.artifacts.issueSandboxTicket(artifactId),
    [client],
  );

  const handleSubmitArtifactComment = useCallback(
    (
      artifactId: Parameters<typeof client.artifacts.submitComment>[0],
      input: Parameters<typeof client.artifacts.submitComment>[1],
    ) => client.artifacts.submitComment(artifactId, input),
    [client],
  );

  const handleOpenSecuritySettings = useCallback(() => {
    navigation.openSettings?.("security");
  }, [navigation]);

  const wrapWorkspace = (
    content: React.ReactElement,
    header?: React.ReactElement,
  ): React.ReactElement =>
    embeddedInList ? (
      content
    ) : (
      <WorkspaceLayout
        header={header}
        paneManaged
        {...(doc
          ? {
              rightRail: {
                toc: (
                  <DocumentOutlineSidebarPanel
                    bindings={bindingsQuery.data ?? EMPTY_BINDINGS}
                    highlights={highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
                    onOpenThreadsTab={handleOpenThreadsTab}
                    onScrollToHeading={scrollToHeading}
                    onScrollToHighlight={scrollToHighlight}
                    store={activeHeadingStore}
                    toc={toc}
                  />
                ),
                inspectorDocument: doc,
              },
            }
          : {})}
      >
        {content}
      </WorkspaceLayout>
    );

  if (docQuery.isPending) {
    return wrapWorkspace(<DocumentDetailSkeleton isSplitOpen={isLgUp && splitMode !== "closed"} />);
  }

  if (docQuery.isError) {
    return wrapWorkspace(
      <div className="mx-auto flex max-w-xl flex-col items-center justify-center p-8">
        <Empty className="w-full rounded-xl border border-dashed py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <DangerTriangleIcon />
            </EmptyMedia>
            <EmptyTitle>{t("document.loadFailedTitle")}</EmptyTitle>
            <EmptyDescription>
              {docQuery.error instanceof Error
                ? docQuery.error.message
                : t("document.loadFailedDesc")}
            </EmptyDescription>
          </EmptyHeader>
          <Button onClick={() => void docQuery.refetch()} size="sm">
            {t("common.retry")}
          </Button>
        </Empty>
      </div>,
    );
  }

  if (!doc) {
    return wrapWorkspace(
      <div className="p-8 text-center text-sm text-muted-foreground">
        {t("document.notFoundOrForbidden")}
      </div>,
    );
  }

  if (doc.kind === "outline" && doc.dailyDate) {
    return (
      <DailyOutlineView
        date={doc.dailyDate}
        embedded={embeddedInList}
        readonly={isReadOnly}
      />
    );
  }

  const primaryScrollContent = (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {embeddedInList && <DocumentHeaderBar part="bar" state={state} />}

      <div className="relative min-h-0 min-w-0 flex-1">
        <ScrollArea
          className="h-full min-h-0 w-full min-w-0 [&_[data-slot=scroll-area-content]]:w-full [&_[data-slot=scroll-area-content]]:max-w-full"
          overscrollContain
          viewportClassName="overflow-x-hidden"
          viewportRef={primaryScrollRef}
        >
          <div
            className={cn(
              "min-h-full w-full min-w-0 max-w-full",
              typographyPrefs.paper === "sepia" && "inkade-paper-sepia",
            )}
            data-paper={typographyPrefs.paper === "sepia" ? "sepia" : undefined}
            data-slot="document-canvas"
          >
            <div className="w-full min-w-0 max-w-full px-4 lg:px-8">
              <div
                className={cn(
                  "mx-auto flex w-full min-w-0 max-w-full flex-col gap-3 pb-6",
                  !pdfAsset && !embeddedInList ? "pt-6 sm:pt-10" : "pt-3",
                  pdfAsset
                    ? "max-w-none"
                    : isSplitOpen
                      ? "max-w-4xl"
                      : readerMeasure === "full"
                        ? cn("max-w-none", toc.length >= 2 && "xl:pr-16")
                        : readerMeasure === "88ch"
                          ? "max-w-[920px]"
                          : readerMeasure === "65ch"
                            ? "max-w-[680px]"
                            : "max-w-[760px]",
                )}
              >
              <DocumentHeaderBar part="hero" state={state} />

              <DocumentReviewPanels state={state} />

              <div className="relative flex min-w-0 max-w-full items-start gap-4">
              <div
                className="min-w-0 max-w-full flex-1"
                data-reader-font={typographyPrefs.fontFamily}
                data-reader-measure={typographyPrefs.measure}
                ref={primaryContentRef}
                style={{
                  fontFamily:
                    typographyPrefs.fontFamily === "serif"
                      ? "var(--font-serif)"
                      : typographyPrefs.fontFamily === "mono"
                        ? "var(--font-mono)"
                        : undefined,
                }}
              >
                {(doc.kind === "outline" || !editing) && (
                  <DocumentFindBar
                    canReplace={false}
                    containerRef={primaryContentRef}
                    onClose={() => setFindOpen(false)}
                    open={findOpen}
                  />
                )}
                {doc.kind === "outline" ? (
                  primaryOutlineNodesQuery.isPending ? (
                    <OutlineTreeSkeleton rows={6} showToolbar />
                  ) : pdfAsset ? (
                    <div
                      className="grid grid-cols-1 gap-4 lg:grid-cols-2"
                      data-slot="pdf-study-split"
                    >
                      <div className="flex h-[65vh] min-h-[420px] flex-col overflow-hidden rounded-xl border border-border/80 bg-muted/20 lg:sticky lg:top-3 lg:h-[calc(100vh-10.5rem)]">
                        <Suspense
                          fallback={
                            <div className="flex h-full items-center justify-center p-6 text-xs text-muted-foreground">
                              {t("pdfStudy.loadingPdf")}
                            </div>
                          }
                        >
                          <LazyPdfStudyViewer
                            annotations={pdfAsset.annotations}
                            assetId={pdfAsset.id}
                            distillingPage={distillingPdfPage}
                            fetchPdfBytes={fetchPdfBytes}
                            focusAnnotationId={activePdfAnnotationId}
                            focusPage={activePdfPage}
                            onCreateAnnotation={handleCreatePdfAnnotation}
                            onDeleteAnnotation={handleDeletePdfAnnotation}
                            onDistillPage={handleDistillPdfPage}
                            readOnly={isReadOnly}
                          />
                        </Suspense>
                      </div>
                      <div className="min-w-0">
                        <ProseMirrorOutlineEditor
                          bindings={bindingsQuery.data ?? []}
                          documentId={doc.id}
                          hideRootBreadcrumbTitle
                          highlightedNodeId={highlightedNodeId}
                          nodes={primaryOutlineNodesQuery.data ?? []}
                          onBatchMutate={handlePrimaryOutlineBatch}
                          onClickTag={(tag) => navigation.openLibrary({ tag })}
                          onCopyBlockLink={(nodeId, deepLink) =>
                            handleCopyBlockLink(nodeId, deepLink)
                          }
                          onCreateMirror={handleCreateOutlineMirror}
                          onDispatchToAde={(node) =>
                            openDispatch({
                              documentId: doc.id,
                              documentTitle: doc.title,
                              nodeId: node.id,
                              excerpt: node.contentText || node.contentMarkdown,
                            })
                          }
                          onOpenBlockDeepLink={handleOpenBlockDeepLink}
                          onOpenDocument={(targetSlugOrId) => handleOpenWikilink(targetSlugOrId)}
                          onOpenMirroredSource={(mirrorId) => void handleOpenMirroredSource(mirrorId)}
                          onOpenPdfCitation={handleOpenPdfCitation}
                          onSearchWorkspaceNodes={handleSearchWorkspaceNodes}
                          readOnly={isReadOnly}
                          rootTitle={doc.title}
                          workspaceDocs={workspaceDocs}
                        />
                        {(primaryOutlineNodesQuery.data ?? []).length <= 1 ? (
                          <p className="mt-3 rounded-lg border border-dashed border-border/75 bg-muted/15 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                            {t("pdfStudy.outlineCompanionHint")}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <ProseMirrorOutlineEditor
                      bindings={bindingsQuery.data ?? []}
                      documentId={doc.id}
                      hideRootBreadcrumbTitle
                      highlightedNodeId={highlightedNodeId}
                      nodes={primaryOutlineNodesQuery.data ?? []}
                      onBatchMutate={handlePrimaryOutlineBatch}
                      onClickTag={(tag) => navigation.openLibrary({ tag })}
                      onCopyBlockLink={(nodeId, deepLink) =>
                        handleCopyBlockLink(nodeId, deepLink)
                      }
                      onCreateMirror={handleCreateOutlineMirror}
                      onDispatchToAde={(node) =>
                        openDispatch({
                          documentId: doc.id,
                          documentTitle: doc.title,
                          nodeId: node.id,
                          excerpt: node.contentText || node.contentMarkdown,
                        })
                      }
                      onOpenBlockDeepLink={handleOpenBlockDeepLink}
                      onOpenDocument={(targetSlugOrId) => handleOpenWikilink(targetSlugOrId)}
                      onOpenMirroredSource={(mirrorId) => void handleOpenMirroredSource(mirrorId)}
                      onOpenPdfCitation={handleOpenPdfCitation}
                      onSearchWorkspaceNodes={handleSearchWorkspaceNodes}
                      readOnly={isReadOnly}
                      rootTitle={doc.title}
                      workspaceDocs={workspaceDocs}
                    />
                  )
                ) : editing ? (
                  <div className="flex min-w-0 max-w-full items-start gap-6">
                    <div className="min-w-0 max-w-full flex-1" ref={editorHostRef}>
                      <ArticleEditor
                        activeHighlightId={activeHighlightId}
                        autosaveStatus={autosaveStatus}
                        bindings={bindingsQuery.data ?? EMPTY_BINDINGS}
                        borderless
                        defaultShowToolbar={false}
                        document={doc}
                        findOpen={findOpen}
                        fontSize={typographyPrefs.fontSize}
                        hasVersionConflict={hasConflict}
                        hideTopChrome
                        highlights={highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
                        isDirty={isDirty}
                        mentionDocuments={workspaceDocs}
                        mode={editorMode}
                        onAiRewriteStream={({
                          action,
                          prompt,
                          selectedText,
                          fullMarkdown,
                          onDelta,
                          signal,
                        }) =>
                          client.ai.rewriteStream(
                            {
                              documentId: doc.id,
                              docTitle: doc.title,
                              action,
                              ...(prompt ? { prompt } : {}),
                              selectedText,
                              contextMarkdown: fullMarkdown,
                            },
                            { onDelta, signal },
                          )
                        }
                        onAskAgent={(anchor) =>
                          openDispatch({
                            documentId: doc.id,
                            documentTitle: doc.title,
                            selectionAnchor: anchor,
                            excerpt: anchor.quote,
                            defaultTitle: t("document.askPrefix", {
                              quote: anchor.quote.slice(0, 60),
                            }),
                          })
                        }
                        onBindAdeThread={(query) =>
                          openDispatch({
                            documentId: doc.id,
                            documentTitle: doc.title,
                            excerpt: query.trim() || doc.title,
                            defaultTitle: query.trim() || doc.title,
                          })
                        }
                        onChangeMarkdown={(next) => {
                          latestDraftRef.current = next;
                          setDraftMarkdown(next);
                          setIsDirty(next !== canonicalEditorBody);
                        }}
                        onCreateHighlight={(input) =>
                          createHighlightMutation.mutate({
                            quote: input.quote,
                            prefixContext: input.prefixContext,
                            suffixContext: input.suffixContext,
                            color: input.color,
                            ...(input.noteMarkdown !== undefined
                              ? { noteMarkdown: input.noteMarkdown }
                              : {}),
                          })
                        }
                        onCreateLinkedDocument={async ({ title, kind }) => {
                          try {
                            const created = await client.documents.create({
                              spaceId: doc.spaceId,
                              kind,
                              title,
                              contentMarkdown: kind === "article" ? `# ${title}\n\n` : undefined,
                            });
                            await queryClient.refetchQueries({
                              queryKey: [...inkadeQueryKeys.all, "documents"],
                            });
                            void queryClient.invalidateQueries({
                              queryKey: inkadeQueryKeys.workspaceSummary(),
                            });
                            inkadeNotifier.success(
                              t("document.createdFromWikilink", { title: created.title }),
                            );
                            return { id: created.id, title: created.title };
                          } catch (err) {
                            inkadeNotifier.error(t("document.createDocFailed"), err);
                            return null;
                          }
                        }}
                        onCreateMissingDoc={(title) => createMissingDocMutation.mutate(title)}
                        onDispatchAde={({ anchor, instruction }) =>
                          openDispatch({
                            documentId: doc.id,
                            documentTitle: doc.title,
                            selectionAnchor: anchor,
                            excerpt: instruction ? `${anchor.quote}\n\n${instruction}` : anchor.quote,
                            defaultTitle: instruction
                              ? instruction.slice(0, 72)
                              : t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
                          })
                        }
                        onFindOpenChange={setFindOpen}
                        onFocusTitle={() => titleRef.current?.focusEnd()}
                        onHighlightSelection={({ quote, color }) =>
                          createHighlightMutation.mutate({
                            quote,
                            prefixContext: "",
                            suffixContext: "",
                            color,
                          })
                        }
                        onIssueArtifactTicket={handleIssueArtifactTicket}
                        onModeChange={setEditorMode}
                        onOpenAiSettings={() => navigation.openSettings?.("rag")}
                        onOpenBinding={(binding) => {
                          openBindingTarget(binding);
                        }}
                        onOpenDocument={(targetId) => navigation.openDocument(targetId)}
                        onOpenSecuritySettings={handleOpenSecuritySettings}
                        onOpenWikilink={handleOpenWikilink}
                        onQueryInkadeView={handleQueryInkadeView}
                        onSubmitArtifactComment={handleSubmitArtifactComment}
                        onResolveConflict={() => openInspectorTarget("revisions")}
                        onSave={handleImmediateSave}
                        onSelectHighlight={(hlId) => setActiveHighlightId(hlId)}
                        onShowToolbarChange={setShowFormatBar}
                        onUploadFile={async (file) => {
                          const bytes = new Uint8Array(await file.arrayBuffer());
                          const uploaded = await client.attachments.upload({
                            documentId: doc.id,
                            filename: file.name,
                            mimeType: file.type || "application/octet-stream",
                            data: bytes,
                          });
                          return {
                            url: uploaded.downloadUrl,
                            filename: uploaded.attachment.filename,
                          };
                        }}
                        paperMode={typographyPrefs.paper}
                        readerFont={typographyPrefs.fontFamily}
                        readerMeasure={typographyPrefs.measure}
                        ref={editorRef}
                        saving={saveMutation.isPending}
                        serverSyncToken={doc.updatedAt}
                        showToolbar={showFormatBar}
                        spaces={spaces}
                        stripDuplicateTitle
                        suppressInnerSepiaBox
                        templates={templatesQuery.data ?? []}
                        theme={effectiveTheme}
                        workspaceDocs={workspaceDocs}
                      />

                      {(inspectorOpen || isSplitOpen || !isXlUp) &&
                        ((highlightsQuery.data ?? EMPTY_HIGHLIGHTS).length > 0 ||
                          (bindingsQuery.data ?? EMPTY_BINDINGS).some((b) =>
                            Boolean(b.selectionAnchor?.quote),
                          )) && (
                          <MarginaliaOverlay
                            activeHighlightId={activeHighlightId}
                            anchorPositions={editorAnchorPositions}
                            bindings={bindingsQuery.data ?? EMPTY_BINDINGS}
                            bridgeSessions={onlineBridgeSessions}
                            commentsByHighlightId={commentsByHighlightId}
                            deliveryReceipts={deliveryReceipts}
                            highlights={highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
                            mode="inline"
                            onAddComment={handleAddHighlightComment}
                            onAskFromHighlight={(hl) =>
                              openDispatch({
                                documentId: doc.id,
                                documentTitle: doc.title,
                                selectionAnchor: { quote: hl.quote },
                                excerpt: hl.quote,
                                defaultTitle: t("document.askPrefix", {
                                  quote: hl.quote.slice(0, 60),
                                }),
                              })
                            }
                            onDeleteHighlight={(id) => deleteHighlightMutation.mutate(id)}
                            onOpenBinding={(binding) => {
                              openBindingTarget(binding);
                            }}
                            onReopenHighlight={(highlightId) =>
                              reopenHighlightMutation.mutate({ highlightId, documentId: doc.id })
                            }
                            onResolveHighlight={(highlightId) =>
                              resolveHighlightMutation.mutate({ highlightId, documentId: doc.id })
                            }
                            onSelectHighlight={scrollToHighlight}
                            onSendToAgent={handleSendHighlightToAgent}
                            onStatusFilterChange={setHighlightStatusFilter}
                            onUpdateHighlight={(highlightId, patch) =>
                              updateHighlightMutation.mutate({ highlightId, patch })
                            }
                            readOnly={isReadOnly}
                            replyingHighlightId={
                              addCommentMutation.isPending
                                ? (addCommentMutation.variables?.highlightId ?? null)
                                : null
                            }
                            sendingHighlightId={
                              sendHighlightToAgentMutation.isPending
                                ? (sendHighlightToAgentMutation.variables?.highlightId ?? null)
                                : null
                            }
                            statusFilter={highlightStatusFilter}
                          />
                        )}
                    </div>

                    {!inspectorOpen &&
                      !isSplitOpen &&
                      ((highlightsQuery.data ?? EMPTY_HIGHLIGHTS).length > 0 ||
                        (bindingsQuery.data ?? EMPTY_BINDINGS).some((b) =>
                          Boolean(b.selectionAnchor?.quote),
                        )) && (
                        <div className="hidden flex-col gap-6 xl:flex">
                          <MarginaliaOverlay
                            activeHighlightId={activeHighlightId}
                            anchorPositions={editorAnchorPositions}
                            bindings={bindingsQuery.data ?? EMPTY_BINDINGS}
                            bridgeSessions={onlineBridgeSessions}
                            commentsByHighlightId={commentsByHighlightId}
                            deliveryReceipts={deliveryReceipts}
                            highlights={highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
                            mode="rail"
                            onAddComment={handleAddHighlightComment}
                            onAskFromHighlight={(hl) =>
                              openDispatch({
                                documentId: doc.id,
                                documentTitle: doc.title,
                                selectionAnchor: { quote: hl.quote },
                                excerpt: hl.quote,
                                defaultTitle: t("document.askPrefix", {
                                  quote: hl.quote.slice(0, 60),
                                }),
                              })
                            }
                            onDeleteHighlight={(id) => deleteHighlightMutation.mutate(id)}
                            onOpenBinding={(binding) => {
                              openBindingTarget(binding);
                            }}
                            onReopenHighlight={(highlightId) =>
                              reopenHighlightMutation.mutate({ highlightId, documentId: doc.id })
                            }
                            onResolveHighlight={(highlightId) =>
                              resolveHighlightMutation.mutate({ highlightId, documentId: doc.id })
                            }
                            onSelectHighlight={scrollToHighlight}
                            onSendToAgent={handleSendHighlightToAgent}
                            onStatusFilterChange={setHighlightStatusFilter}
                            onUpdateHighlight={(highlightId, patch) =>
                              updateHighlightMutation.mutate({ highlightId, patch })
                            }
                            readOnly={isReadOnly}
                            replyingHighlightId={
                              addCommentMutation.isPending
                                ? (addCommentMutation.variables?.highlightId ?? null)
                                : null
                            }
                            sendingHighlightId={
                              sendHighlightToAgentMutation.isPending
                                ? (sendHighlightToAgentMutation.variables?.highlightId ?? null)
                                : null
                            }
                            statusFilter={highlightStatusFilter}
                          />
                        </div>
                      )}
                  </div>
                ) : (
                  <ArticleReader
                    activeHighlightId={activeHighlightId}
                    bindings={bindingsQuery.data ?? EMPTY_BINDINGS}
                    bridgeSessions={onlineBridgeSessions}
                    commentsByHighlightId={commentsByHighlightId}
                    deliveryReceipts={deliveryReceipts}
                    document={{ ...doc, unreadAgentUpdate: false }}
                    enableKeyboardNav={!showAgentDiff}
                    hideTitleHeader
                    highlights={highlightsQuery.data ?? EMPTY_HIGHLIGHTS}
                    onAddComment={handleAddHighlightComment}
                    onAskAgent={(anchor) =>
                      openDispatch({
                        documentId: doc.id,
                        documentTitle: doc.title,
                        selectionAnchor: anchor,
                        excerpt: anchor.quote,
                        defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
                      })
                    }
                    onChangeTypographyPrefs={handleTypographyChange}
                    onCreateHighlight={(input) => createHighlightMutation.mutate(input)}
                    onCreateMissingDoc={(title) => createMissingDocMutation.mutate(title)}
                    onDeleteHighlight={(id) => deleteHighlightMutation.mutate(id)}
                    onExcerptToDaily={(anchor, mdQuote) =>
                      void handleExcerptToDaily(anchor, mdQuote)
                    }
                    onIssueArtifactTicket={handleIssueArtifactTicket}
                    onMarkAgentUpdateRead={() => markAgentReadMutation.mutate()}
                    onOpenBinding={(binding) => {
                      openBindingTarget(binding);
                    }}
                    onOpenDocument={(targetId) => navigation.openDocument(targetId)}
                    onOpenSecuritySettings={handleOpenSecuritySettings}
                    onOpenWikilink={handleOpenWikilink}
                    onQueryInkadeView={handleQueryInkadeView}
                    onReopenHighlight={(highlightId) =>
                      reopenHighlightMutation.mutate({ highlightId, documentId: doc.id })
                    }
                    onResolveHighlight={(highlightId) =>
                      resolveHighlightMutation.mutate({ highlightId, documentId: doc.id })
                    }
                    onSelectHighlight={(hlId) => setActiveHighlightId(hlId)}
                    onSelectionQuoteChange={setSelectedReaderQuote}
                    onSendToAgent={handleSendHighlightToAgent}
                    onStatusFilterChange={setHighlightStatusFilter}
                    onSubmitArtifactComment={handleSubmitArtifactComment}
                    onUpdateHighlight={(highlightId, patch) =>
                      updateHighlightMutation.mutate({ highlightId, patch })
                    }
                    onViewDiff={() => {
                      setReviewMode("inline");
                      setShowAgentDiff((prev) => !prev);
                    }}
                    readOnly={isReadOnly}
                    readerFont={typographyPrefs.fontFamily}
                    readerFontSize={typographyPrefs.fontSize}
                    readerMeasure={typographyPrefs.measure}
                    replyingHighlightId={
                      addCommentMutation.isPending
                        ? (addCommentMutation.variables?.highlightId ?? null)
                        : null
                    }
                    sendingHighlightId={
                      sendHighlightToAgentMutation.isPending
                        ? (sendHighlightToAgentMutation.variables?.highlightId ?? null)
                        : null
                    }
                    showMarginaliaRail={!inspectorOpen && !isSplitOpen}
                    showToc={false}
                    spaces={spaces}
                    statusFilter={highlightStatusFilter}
                    suppressInnerSepiaBox
                    theme={effectiveTheme}
                    typographyPrefs={typographyPrefs}
                    workspaceDocs={workspaceDocs}
                  />
                )}
              </div>
            </div>
            </div>
            </div>
          </div>
        </ScrollArea>

        {doc.kind !== "outline" && toc.length >= 2 && (
          <div className="pointer-events-auto absolute top-14 right-3 z-10 hidden xl:block">
            <OutlineTickScrubber
              ariaLabel={t("reader.tickScrubberAria")}
              isSplitOpen={isSplitOpen}
              onScrollToHeading={scrollToHeading}
              outlineTitle={t("reader.sidebarOutlineTitle")}
              store={activeHeadingStore}
              toc={toc}
            />
          </div>
        )}

        {!environment.embed && !isReadOnly && doc.kind !== "outline" && (
          <div className="pointer-events-auto absolute right-5 bottom-4 z-10 hidden lg:block">
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label={t("document.contextualAiAria")}
                    className="rounded-full border border-border/60 bg-background/90 text-muted-foreground shadow-xs backdrop-blur-xs hover:text-foreground"
                    data-testid="document-contextual-ai-btn"
                    size="icon-sm"
                    title={t("document.contextualAiAria")}
                    variant="ghost"
                  />
                }
              >
                <SparklesIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end" side="top">
                <MenuItem
                  onClick={() => useWorkspaceShellStore.getState().toggleRightRail("ask")}
                >
                  <ChatSquareIcon />
                  <span>{t("document.contextualAskAction")}</span>
                </MenuItem>
                <MenuItem
                  onClick={() =>
                    openDispatch({
                      documentId: doc.id,
                      documentTitle: doc.title,
                      excerpt: doc.excerpt || doc.contentText.slice(0, 240),
                    })
                  }
                >
                  <PlaneIcon />
                  <span>{t("document.contextualDispatchAction")}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
        )}
      </div>

      <footer
        className="flex shrink-0 flex-nowrap items-center justify-between gap-2 border-t border-border/60 bg-background px-4 py-1.5 text-[11px] text-foreground/75 lg:px-6"
        data-testid="document-status-bar"
      >
        <div className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap tabular-nums">
          {doc.kind !== "outline" && (
            <>
              <span className="truncate">
                {t("document.statusWordCharCount", {
                  words: readingStats.wordCount,
                  chars: readingStats.charCount,
                })}
              </span>
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="hidden sm:inline">
                {t("reader.readingTime", { minutes: readingStats.minutes })}
              </span>
            </>
          )}
        </div>

        <button
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => openInspectorTarget("revisions")}
          title={t("document.statusRevisionsCount", { count: revisionCount })}
          type="button"
        >
          <span>{t("common.version", { version: doc.version })}</span>
        </button>
      </footer>
    </div>
  );

  return wrapWorkspace(
    <div className="flex h-full min-h-0 w-full overflow-hidden">
      {primaryScrollContent}

      <MobileTocDrawer
        onOpenChange={setMobileTocOpen}
        onScrollToHeading={scrollToHeading}
        open={mobileTocOpen}
        toc={toc}
        visible={doc.kind !== "outline"}
      />

      <DocumentShareDialog
        activeShareLinks={activeShareLinks}
        buildPublicShareUrl={buildPublicShareUrl}
        creatingLink={quickShareMutation.isPending}
        docTitle={doc.title}
        isPendingLinks={shareLinksQuery.isPending}
        onCreateShareLink={() => quickShareMutation.mutate()}
        onOpenChange={setShareOpen}
        onOpenInspector={() => {
          setShareOpen(false);
          openInspectorTarget("share");
        }}
        onRevokeShareLink={(shareLinkId) => revokeShareLinkMutation.mutate(shareLinkId)}
        open={shareOpen}
        revokingShareLinkId={
          revokeShareLinkMutation.isPending ? (revokeShareLinkMutation.variables ?? null) : null
        }
      />

      <DispatchAdeDialog onClose={() => setDispatchTarget(null)} target={dispatchTarget} />

      {doc.kind !== "outline" && (
        <PresentationModal
          bindings={bindingsQuery.data ?? EMPTY_BINDINGS}
          markdown={editing ? state.draftMarkdown || doc.contentMarkdown : doc.contentMarkdown}
          onIssueArtifactTicket={handleIssueArtifactTicket}
          onOpenChange={state.setPresentationOpen}
          onOpenDocument={(targetId) => {
            state.setPresentationOpen(false);
            navigation.openDocument(targetId);
          }}
          onOpenSecuritySettings={handleOpenSecuritySettings}
          onOpenWikilink={(targetSlugOrTitle, event) => {
            state.setPresentationOpen(false);
            handleOpenWikilink(targetSlugOrTitle, event);
          }}
          onQueryInkadeView={handleQueryInkadeView}
          onSubmitArtifactComment={handleSubmitArtifactComment}
          open={state.presentationOpen}
          spaces={spaces}
          theme={effectiveTheme}
          title={doc.title}
          typographyPrefs={typographyPrefs}
          workspaceDocs={workspaceDocs}
        />
      )}
    </div>,
    <DocumentHeaderBar part="bar" state={state} />,
  );
}
