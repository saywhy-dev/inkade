import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  ThreadBindingId,
} from "@inkade/core";
import {
  AgentMentionInlineMenu,
  AgentMentionPickerTriggerButton,
  AgentMentionSelectedPill,
  MarginaliaBatchBar,
  MarginaliaBatchHeaderToggle,
  MarginaliaFilterBar,
  partitionMarginaliaComments,
  useAgentMentionComposer,
  useMarginaliaCardRenderer,
  useMarginaliaSelection,
  type MarginaliaOverlayProps,
} from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, ConfirmActionDialog, Empty, EmptyDescription, EmptyHeader, EmptyMedia, TabsPanel, Textarea } from "@inkade/ui";
import { ChatIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../../lib/send-key.ts";
import { isImeReactKeyEvent } from "../../../lib/shortcuts.ts";
import type { useInspectorAnnotationsData } from "./useInspectorAnnotationsData.ts";

export interface InspectorAnnotationsTabProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly annotations: ReturnType<typeof useInspectorAnnotationsData>;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onAskFromComment?: ((comment: EntityCommentRecord) => void) | undefined;
}

function scrollToCommentMarkInCanvas(commentId: EntityCommentId): void {
  if (typeof document === "undefined") return;
  const escaped = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(commentId) : commentId;
  const el =
    document.querySelector<HTMLElement>(`[data-slot="document-canvas"] mark[data-comment-id="${escaped}"]`) ??
    document.querySelector<HTMLElement>(`mark[data-comment-id="${escaped}"]`) ??
    document.querySelector<HTMLElement>(`[data-slot="document-canvas"] mark[data-highlight-id="${escaped}"]`) ??
    document.querySelector<HTMLElement>(`mark[data-highlight-id="${escaped}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
}

function DocumentDiscussionComposer({
  bindings,
  onlineBridgeSessions,
  creating,
  sendMessageKey,
  onSubmitDiscussion,
}: {
  readonly bindings: readonly AdeThreadBinding[];
  readonly onlineBridgeSessions: readonly BridgeSessionRecord[];
  readonly creating: boolean;
  readonly sendMessageKey: ReturnType<typeof useSendMessageKey>;
  readonly onSubmitDiscussion: (input: {
    readonly bodyMarkdown: string;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [draft, setDraft] = useState("");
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

  const submitNow = (): void => {
    const trimmed = structuredPayload.bodyMarkdown.trim();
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
        clearMentionSelection();
      },
      () => undefined,
    );
  };

  return (
    <form
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background p-2.5"
      data-testid="inspector-doc-discussion-form"
      onSubmit={(e) => {
        e.preventDefault();
        submitNow();
      }}
    >
      <Textarea
        aria-label={t("document.discussionsTitle")}
        className="min-h-16 resize-y text-xs"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (isImeReactKeyEvent(e)) return;
          if (shouldSubmitWithSendKey(e, sendMessageKey)) {
            e.preventDefault();
            submitNow();
          }
        }}
        placeholder={placeholder}
        value={draft}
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

function AnnotationsSectionsList({
  entityDiscussions,
  anchoredComments,
  renderCard,
}: {
  readonly entityDiscussions: readonly EntityCommentRecord[];
  readonly anchoredComments: readonly EntityCommentRecord[];
  readonly renderCard: (comment: EntityCommentRecord) => React.ReactElement;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (entityDiscussions.length === 0 && anchoredComments.length === 0) {
    return (
      <Empty className="py-6" density="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon"><ChatIcon /></EmptyMedia>
          <EmptyDescription>{t("reader.sidebarHighlightsEmpty")}</EmptyDescription>
        </EmptyHeader>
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
  const totalReplies = useMemo(
    () =>
      filteredComments.reduce(
        (sum, comment) =>
          sum + (repliesByCommentId[comment.id] ?? []).filter((r) => r.deletedAt === null).length,
        0,
      ),
    [filteredComments, repliesByCommentId],
  );
  const totalMessages = filteredComments.length + totalReplies;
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
      scrollToCommentMarkInCanvas(commentId);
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
          sendMessageKey={sendMessageKey}
        />
      ) : null}
      {comments.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <p
            className="text-[11px] font-medium tabular-nums text-muted-foreground"
            data-testid="inspector-annotations-summary"
          >
            {totalReplies > 0
              ? t("inspector.annotationsSummaryWithMessages", {
                  threads: filteredComments.length,
                  messages: totalMessages,
                })
              : t("inspector.annotationsSummaryThreadsOnly", { threads: filteredComments.length })}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <MarginaliaFilterBar comments={comments} onChange={selection.setStatusFilter} statusFilter={selection.statusFilter} />
            {selection.selectable ? (
              <MarginaliaBatchHeaderToggle allOpenSelected={selection.allOpenSelected} onToggleAll={selection.handleSelectAllOpen} openCount={selection.openComments.length} />
            ) : null}
          </div>
        </div>
      ) : null}
      <AnnotationsSectionsList anchoredComments={anchoredComments} entityDiscussions={entityDiscussions} renderCard={renderCard} />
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
