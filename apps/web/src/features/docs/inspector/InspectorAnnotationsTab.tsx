import type {
  AdeThreadBinding,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
} from "@inkade/core";
import {
  MarginaliaBatchBar,
  MarginaliaBatchHeaderToggle,
  MarginaliaFilterBar,
  partitionMarginaliaComments,
  useMarginaliaCardRenderer,
  useMarginaliaSelection,
  type MarginaliaOverlayProps,
} from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, TabsPanel, Textarea } from "@inkade/ui";
import { ChatIcon, SendIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { shouldSubmitWithSendKey, useSendMessageKey } from "../../../lib/send-key.ts";
import type { useInspectorAnnotationsData } from "./useInspectorAnnotationsData.ts";

export interface InspectorAnnotationsTabProps {
  readonly doc: DocumentRecord;
  readonly isReadOnly: boolean;
  readonly bindings: readonly AdeThreadBinding[];
  readonly annotations: ReturnType<typeof useInspectorAnnotationsData>;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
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
  creating,
  sendMessageKey,
  onSubmitDiscussion,
}: {
  readonly creating: boolean;
  readonly sendMessageKey: ReturnType<typeof useSendMessageKey>;
  readonly onSubmitDiscussion: (bodyMarkdown: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [draft, setDraft] = useState("");

  const submitNow = (): void => {
    const trimmed = draft.trim();
    if (!trimmed || creating) return;
    setDraft("");
    onSubmitDiscussion(trimmed);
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
          if (e.nativeEvent.isComposing) return;
          if (shouldSubmitWithSendKey(e, sendMessageKey)) {
            e.preventDefault();
            submitNow();
          }
        }}
        placeholder={t("document.addDiscussionPlaceholder")}
        value={draft}
      />
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">{t("document.discussionsTitle")}</span>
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
}: InspectorAnnotationsTabProps): React.ReactElement {
  const sendMessageKey = useSendMessageKey();
  const [editingCommentId, setEditingCommentId] = useState<EntityCommentId | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const { comments, repliesByCommentId, onlineBridgeSessions, activeCommentId, setActiveCommentId } = annotations;

  const shouldSubmitOnKeyDown = useCallback(
    (event: React.KeyboardEvent) => shouldSubmitWithSendKey(event, sendMessageKey),
    [sendMessageKey],
  );
  const selection = useMarginaliaSelection({
    comments,
    repliesByCommentId,
    readOnly: isReadOnly,
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    onBatchSendComments: annotations.batchSendComments,
  });
  const { anchoredComments, entityDiscussions } = useMemo(
    () => partitionMarginaliaComments(selection.filteredComments),
    [selection.filteredComments],
  );
  const toggleExpandedId = useCallback((commentId: EntityCommentId, currentlyExpanded: boolean) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (currentlyExpanded) next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  }, []);

  const overlayProxyProps: MarginaliaOverlayProps = {
    comments,
    repliesByCommentId,
    bindings,
    bridgeSessions: onlineBridgeSessions,
    anchorPositions: [],
    activeCommentId,
    sendingCommentId: annotations.sendingCommentId,
    replyingCommentId: annotations.replyingCommentId,
    deliveryReceipts: annotations.deliveryReceipts,
    readOnly: isReadOnly,
    docTitle: doc.title,
    docMarkdown: doc.contentMarkdown,
    shouldSubmitOnKeyDown,
    onSelectComment: (commentId) => {
      setActiveCommentId(commentId);
      scrollToCommentMarkInCanvas(commentId);
    },
    onUpdateComment: (commentId, patch) => annotations.updateComment({ commentId, patch }),
    onDeleteComment: (commentId) => annotations.deleteComment(commentId),
    onAddComment: annotations.addComment,
    onSendToAgent: annotations.sendToAgent,
    onResolveComment: (commentId) => annotations.resolveComment({ commentId, documentId: doc.id }),
    onReopenComment: (commentId) => annotations.reopenComment({ commentId, documentId: doc.id }),
    onOpenBinding,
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
    onEditingCommentChange: setEditingCommentId,
    expandedIds,
    onToggleExpandedId: toggleExpandedId,
  });

  return (
    <TabsPanel className="flex flex-col gap-3" data-testid="inspector-annotations-panel" value="annotations">
      {!isReadOnly ? (
        <DocumentDiscussionComposer
          creating={annotations.creatingDiscussion}
          onSubmitDiscussion={(body) => {
            void annotations.createDocumentDiscussion(body).catch(() => {
              // intentional-fallback: error toast handled inside useDocumentHighlightMutations
            });
          }}
          sendMessageKey={sendMessageKey}
        />
      ) : null}
      {comments.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <MarginaliaFilterBar comments={comments} onChange={selection.setStatusFilter} statusFilter={selection.statusFilter} />
          {selection.selectable ? (
            <MarginaliaBatchHeaderToggle allOpenSelected={selection.allOpenSelected} onToggleAll={selection.handleSelectAllOpen} openCount={selection.openComments.length} />
          ) : null}
        </div>
      ) : null}
      <AnnotationsSectionsList anchoredComments={anchoredComments} entityDiscussions={entityDiscussions} renderCard={renderCard} />
      {selection.selectable ? (
        <MarginaliaBatchBar batchSending={annotations.batchSending} copiedBatch={selection.copiedBatch} hasBatchSend onBatchSend={(sendMode) => void selection.handleBatchSend(sendMode)} onClearSelection={selection.clearSelection} onCopyChecklist={selection.handleCopyBatchChecklist} selectedCount={selection.selectedCount} />
      ) : null}
    </TabsPanel>
  );
}
