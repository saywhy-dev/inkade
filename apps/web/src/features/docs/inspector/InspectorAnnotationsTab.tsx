import {
  COMMENT_STATUS_FILTERS,
  COMMENT_STATUSES,
  type AdeThreadBinding,
  type BridgeSessionRecord,
  type DocumentRecord,
  type EntityCommentId,
  type EntityCommentRecord,
  type ThreadBindingId,
} from "@inkade/core";
import {
  RichMarkdownComposer,
  type RichMarkdownComposerHandle,
} from "@inkade/editor/composer";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
  MarginaliaBatchBar,
  MarginaliaBatchHeaderToggle,
  partitionMarginaliaComments,
  useAgentMentionComposer,
  useMarginaliaCardRenderer,
  useMarginaliaSelection,
  type MarginaliaOverlayProps,
  type MarginaliaStatusFilter,
} from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, ConfirmActionDialog, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, TabsPanel } from "@inkade/ui";
import { ChatIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../../lib/send-key.ts";
import type { useInspectorAnnotationsData } from "./useInspectorAnnotationsData.ts";

export interface InspectorAnnotationsTabProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly annotations: ReturnType<typeof useInspectorAnnotationsData>;
  readonly containerRef?: { readonly current: HTMLElement | null } | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onAskFromComment?: ((comment: EntityCommentRecord) => void) | undefined;
}

function scrollToCommentMarkInCanvas(
  containerRef: { readonly current: HTMLElement | null } | undefined,
  commentId: EntityCommentId,
): void {
  const container = containerRef?.current;
  if (!container) return;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(commentId) : commentId;
  const el =
    container.querySelector<HTMLElement>(`mark[data-comment-id="${escaped}"]`) ??
    container.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function DocumentDiscussionComposer({
  bindings,
  onlineBridgeSessions,
  creating,
  onSubmitDiscussion,
}: {
  readonly bindings: readonly AdeThreadBinding[];
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly creating: boolean;
  readonly onSubmitDiscussion: (input: {
    readonly bodyMarkdown: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [draft, setDraft] = useState("");
  const composerRef = useRef<RichMarkdownComposerHandle | null>(null);
  const {
    mentionCandidates,
    filteredMentionCandidates,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    hasAgentSurface,
    handleSelectMentionCandidate,
    clearMentionSelection,
  } = useAgentMentionComposer({
    draft,
    onDraftChange: setDraft,
    bindings,
    onlineBridgeSessions,
  });

  const placeholder = hasAgentSurface
    ? t("document.addDiscussionPlaceholder")
    : (t as unknown as (key: string) => string)("document.addDiscussionNeutralPlaceholder");

  const submitNow = (markdownOverride?: string): void => {
    const rawCandidate =
      markdownOverride ?? composerRef.current?.flushMarkdown() ?? structuredPayload.bodyMarkdown;
    const trimmed = (
      structuredPayload.mentionBindingId ? structuredPayload.bodyMarkdown : rawCandidate
    ).trim();
    if (!trimmed || creating) return;
    // Clear the composer only after the mutation succeeds; failures keep the typed text.
    void onSubmitDiscussion({
      bodyMarkdown: trimmed,
      ...(structuredPayload.mentionBindingId
        ? { mentionBindingId: structuredPayload.mentionBindingId }
        : {}),
    }).then(
      () => {
        setDraft("");
        composerRef.current?.clear();
        clearMentionSelection();
      },
      () => undefined,
    );
  };

  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background p-2.5 transition-colors focus-within:border-[var(--border-focus)]"
      data-testid="inspector-doc-discussion-form"
      onSubmit={(e) => {
        e.preventDefault();
        submitNow();
      }}
    >
      <RichMarkdownComposer
        ariaLabel={placeholder}
        maxHeightClassName="max-h-40"
        minRows={2}
        onChange={setDraft}
        onSubmit={({ markdown }) => submitNow(markdown)}
        placeholder={placeholder}
        preset="compact"
        ref={composerRef}
        testId="inspector-doc-discussion-editor"
        value={draft}
        variant="borderless"
      />
      {showMentionMenu && (
        <AgentMentionInlineMenu
          candidates={filteredMentionCandidates}
          onSelectCandidate={handleSelectMentionCandidate}
        />
      )}
      {selectedMentionCandidate && (
        <AgentMentionSelectedPill
          candidate={selectedMentionCandidate}
          onClear={clearMentionSelection}
        />
      )}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">{t("document.discussionsTitle")}</span>
          {mentionCandidates.length > 0 && (
            <AgentMentionPickerTriggerButton
              onToggle={() => setMentionPickerOpen((prev) => !prev)}
              open={mentionPickerOpen}
              testId="inspector-discussion-mention-trigger"
            />
          )}
        </div>
        <Button
          data-testid="inspector-post-discussion-btn"
          disabled={!draft.trim()}
          loading={creating}
          size="xs"
          type="submit"
          variant="default"
        >
          <SendIcon className="size-3" />
          <span>{t("document.postDiscussionBtn")}</span>
        </Button>
      </div>
    </form>
  );
}

function InspectorAnnotationsFilterBar({
  comments,
  statusFilter,
  onChange,
}: {
  readonly comments: readonly EntityCommentRecord[];
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onChange: (next: MarginaliaStatusFilter) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const activeComments = comments.filter((c) => c.deletedAt === null && c.parentId === null);
  if (activeComments.length === 0) return null;
  const openCount = activeComments.filter((c) => c.status !== COMMENT_STATUSES.byKey.Resolved).length;
  const filterItems: readonly { readonly key: MarginaliaStatusFilter; readonly label: string }[] = [
    { key: COMMENT_STATUS_FILTERS.byKey.All, label: `${t("reader.commentFilterAll")} (${activeComments.length})` },
    { key: COMMENT_STATUS_FILTERS.byKey.Open, label: `${t("reader.commentFilterOpen")} (${openCount})` },
    { key: COMMENT_STATUS_FILTERS.byKey.Resolved, label: `${t("reader.commentFilterResolved")} (${activeComments.length - openCount})` },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="marginalia-status-filter">
      {filterItems.map((item) => {
        const active = statusFilter === item.key;
        return (
          <button
            aria-pressed={active}
            className={cn(
              "cursor-pointer rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]",
              active
                ? "border-primary/45 bg-primary/10 font-semibold text-foreground shadow-xs"
                : "border-transparent font-medium text-muted-foreground hover:border-border/60 hover:bg-accent/50 hover:text-foreground",
            )}
            key={item.key}
            onClick={() => onChange(item.key)}
            type="button"
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

function resolveFilterLabel(
  statusFilter: MarginaliaStatusFilter,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (statusFilter === COMMENT_STATUS_FILTERS.byKey.Open) return t("reader.commentFilterOpen");
  if (statusFilter === COMMENT_STATUS_FILTERS.byKey.Resolved) return t("reader.commentFilterResolved");
  return t("reader.commentFilterAll");
}

function AnnotationsSectionsList({
  totalCommentsCount,
  statusFilter,
  onResetFilter,
  entityDiscussions,
  anchoredComments,
  renderCard,
}: {
  readonly totalCommentsCount: number;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly onResetFilter: () => void;
  readonly entityDiscussions: readonly EntityCommentRecord[];
  readonly anchoredComments: readonly EntityCommentRecord[];
  readonly renderCard: (comment: EntityCommentRecord) => React.ReactElement;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (entityDiscussions.length === 0 && anchoredComments.length === 0) {
    const isFilteredEmpty = totalCommentsCount > 0 && statusFilter !== COMMENT_STATUS_FILTERS.byKey.All;
    return (
      <Empty className="py-6" data-testid={isFilteredEmpty ? "inspector-annotations-filter-empty" : "inspector-annotations-empty"} density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon"><ChatIcon /></EmptyMedia>
          <EmptyDescription>
            {isFilteredEmpty ? t("library.highlightsEmptyTitle") : t("reader.sidebarHighlightsEmpty")}
          </EmptyDescription>
        </EmptyHeader>
        {isFilteredEmpty ? (
          <EmptyContent>
            <Button
              data-testid="inspector-annotations-reset-filter"
              onClick={onResetFilter}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("inbox.showAllItems")}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    );
  }
  return (
    <>
      {entityDiscussions.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="inspector-doc-discussions-list">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>{t("document.discussionsTitle")}</span>
            <span className="font-mono tabular-nums">{entityDiscussions.length}</span>
          </div>
          {entityDiscussions.map((c) => renderCard(c))}
        </section>
      ) : null}
      {anchoredComments.length > 0 ? (
        <section className="flex flex-col gap-2" data-testid="inspector-anchored-highlights-list">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            <span>{t("reader.marginaliaTitle")}</span>
            <span className="font-mono tabular-nums">{anchoredComments.length}</span>
          </div>
          {anchoredComments.map((c) => renderCard(c))}
        </section>
      ) : null}
    </>
  );
}

export function InspectorAnnotationsTab({
  doc,
  isReadOnly,
  bindings,
  annotations,
  containerRef,
  onOpenBinding,
  onAskFromComment,
}: InspectorAnnotationsTabProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sendMessageKey = useSendMessageKey();
  const { annotationUi } = annotations;
  const { comments, repliesByCommentId, onlineBridgeSessions, activeCommentId } = annotations;
  const claimEditingSurface = annotationUi.claimEditingSurface;
  const releaseEditingSurface = annotationUi.releaseEditingSurface;
  useEffect(() => {
    claimEditingSurface("inspector");
    return () => {
      releaseEditingSurface("inspector");
    };
  }, [claimEditingSurface, releaseEditingSurface]);

  const shouldSubmitOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const selection = useMarginaliaSelection({
    comments,
    repliesByCommentId,
    readOnly: isReadOnly,
    statusFilter: annotationUi.statusFilter,
    onStatusFilterChange: annotationUi.setStatusFilter,
    selectedIds: annotationUi.selectedIds,
    onSelectedIdsChange: annotationUi.setSelectedIds,
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    onBatchSendComments: annotations.batchSendComments,
  });
  const filteredComments = selection.filteredComments;
  const totalAllReplies = useMemo(
    () =>
      comments.reduce(
        (sum, comment) =>
          sum + (repliesByCommentId[comment.id] ?? []).filter((r) => r.deletedAt === null).length,
        0,
      ),
    [comments, repliesByCommentId],
  );
  const totalAllMessages = comments.length + totalAllReplies;
  const isFiltered = selection.statusFilter !== COMMENT_STATUS_FILTERS.byKey.All;
  const totalSummaryText =
    totalAllReplies > 0
      ? t("inspector.annotationsSummaryWithMessages", {
          threads: comments.length,
          messages: totalAllMessages,
        })
      : t("inspector.annotationsSummaryThreadsOnly", { threads: comments.length });
  const summaryDisplay = isFiltered
    ? `${totalSummaryText} · ${resolveFilterLabel(selection.statusFilter, t)} ${filteredComments.length}/${comments.length}`
    : totalSummaryText;
  const { anchoredComments, entityDiscussions } = useMemo(
    () => partitionMarginaliaComments(filteredComments),
    [filteredComments],
  );
  const editingCommentId =
    annotationUi.editingSurface === "inspector" ? annotationUi.editingCommentId : null;
  const onEditingCommentChange = useCallback(
    (next: EntityCommentId | null) => {
      if (next) annotationUi.beginEditing(next, "inspector");
      else annotationUi.endEditing("inspector");
    },
    [annotationUi],
  );

  const resolvedOnAskFromComment = annotations.onAskFromComment ?? onAskFromComment;

  const overlayProxyProps: MarginaliaOverlayProps = {
    comments,
    repliesByCommentId,
    bindings,
    bridgeSessions: onlineBridgeSessions,
    anchorPositions: [],
    activeCommentId,
    editingCommentId,
    onEditingCommentChange,
    expandedIds: annotationUi.expandedIds,
    onToggleExpandedId: annotationUi.toggleExpandedId,
    bodyDraftsById: annotationUi.bodyDraftsById,
    onBodyDraftChange: annotationUi.setBodyDraft,
    replyDraftsById: annotationUi.replyDraftsById,
    onReplyDraftChange: annotationUi.setReplyDraft,
    sendingCommentId: annotations.sendingCommentId,
    replyingCommentId: annotations.replyingCommentId,
    deliveryReceipts: annotations.deliveryReceipts,
    linkedTasksByCommentId: annotations.linkedTasksByCommentId,
    readOnly: isReadOnly,
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    shouldSubmitOnKeyDown,
    onSelectComment: (commentId) => {
      annotationUi.setActiveCommentId(commentId);
      scrollToCommentMarkInCanvas(containerRef, commentId);
    },
    onUpdateComment: (commentId, patch) => annotations.updateComment({ commentId, patch }),
    onDeleteComment: (commentId) => annotations.deleteComment(commentId),
    onAddComment: annotations.addComment,
    onSendToAgent: annotations.sendToAgent,
    onResolveComment: (commentId) => annotations.resolveComment({ commentId, documentId: doc.id }),
    onReopenComment: (commentId) => annotations.reopenComment({ commentId, documentId: doc.id }),
    onOpenBinding,
    onAskFromComment: resolvedOnAskFromComment,
    onConvertToTask: annotations.convertToTask,
    onToggleLinkedTask: annotations.toggleLinkedTask,
    onBatchSendComments: annotations.batchSendComments,
    batchSending: annotations.batchSending,
  };

  const renderCard = useMarginaliaCardRenderer({
    props: overlayProxyProps,
    onlineBridgeSessions,
    getCardRefCallback: () => () => {},
    selectable: selection.selectable,
    selectedIds: selection.selectedIds,
    onToggleSelected: selection.toggleSelectComment,
    editingCommentId,
    onEditingCommentChange,
    expandedIds: annotationUi.expandedIds,
    onToggleExpandedId: annotationUi.toggleExpandedId,
    bodyDraftsById: annotationUi.bodyDraftsById,
    onBodyDraftChange: annotationUi.setBodyDraft,
    onBodyDraftClear: annotationUi.clearBodyDraft,
    replyDraftsById: annotationUi.replyDraftsById,
    onReplyDraftChange: annotationUi.setReplyDraft,
  });

  return (
    <TabsPanel className="flex flex-col gap-3" data-testid="inspector-annotations-panel" value="annotations">
      {!isReadOnly ? (
        <DocumentDiscussionComposer
          bindings={bindings}
          creating={annotations.creatingDiscussion}
          onSubmitDiscussion={(payload) => annotations.createDocumentDiscussion(payload)}
          onlineBridgeSessions={onlineBridgeSessions}
        />
      ) : null}
      {comments.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p
            className="text-[11px] font-medium tabular-nums text-muted-foreground"
            data-testid="inspector-annotations-summary"
          >
            {summaryDisplay}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <InspectorAnnotationsFilterBar comments={comments} onChange={selection.setStatusFilter} statusFilter={selection.statusFilter} />
            {selection.selectable ? (
              <MarginaliaBatchHeaderToggle allOpenSelected={selection.allOpenSelected} onToggleAll={selection.handleSelectAllOpen} openCount={selection.openComments.length} />
            ) : null}
          </div>
        </div>
      ) : null}
      <AnnotationsSectionsList
        anchoredComments={anchoredComments}
        entityDiscussions={entityDiscussions}
        onResetFilter={() => selection.setStatusFilter(COMMENT_STATUS_FILTERS.byKey.All)}
        renderCard={renderCard}
        statusFilter={selection.statusFilter}
        totalCommentsCount={comments.length}
      />
      {selection.selectable ? (
        <MarginaliaBatchBar batchSending={annotations.batchSending} copiedBatch={selection.copiedBatch} hasBatchSend onBatchSend={(sendMode) => void selection.handleBatchSend(sendMode)} onClearSelection={selection.clearSelection} onCopyChecklist={selection.handleCopyBatchChecklist} selectedCount={selection.selectedCount} />
      ) : null}
      <ConfirmActionDialog
        confirmLabel={t("common.delete")}
        description={t("document.deleteHighlightConfirmDesc")}
        destructive
        onConfirm={() => void annotations.confirmDeleteComment()}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !annotations.deletingComment) annotations.clearPendingDeleteComment();
        }}
        open={annotations.pendingDeleteCommentId !== null}
        pending={annotations.deletingComment}
        testId="inspector-highlight-delete-confirm"
        title={t("document.deleteHighlightConfirmTitle")}
      />
    </TabsPanel>
  );
}
