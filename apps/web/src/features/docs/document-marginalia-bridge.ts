import type {
  CommentColor,
  DocumentRecord,
  EntityCommentId,
  SelectionAnchor,
  ThreadBindingId,
} from "@inkade/core";
import type {
  LinkedCommentTaskSummary,
  MarginaliaAnchorPosition,
  MarginaliaOverlayProps,
} from "@inkade/editor/core";
import type React from "react";
import { EMPTY_BINDINGS, EMPTY_COMMENTS } from "./types.ts";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export type { LinkedCommentTaskSummary };

export function buildSharedCommentContext(state: DocumentDetailState, doc: DocumentRecord) {
  const { t, stage, review } = state;
  const askForAnchor = (anchor: SelectionAnchor): void =>
    state.openDispatch({
      target: { entityType: "document", entityId: doc.id },
      spaceId: doc.spaceId,
      title: doc.title,
      selectionAnchor: anchor,
      excerpt: anchor.quote,
      defaultTitle: t("document.askPrefix", { quote: anchor.quote.slice(0, 60) }),
    });

  const onCreate = (input: {
    readonly quote: string;
    readonly prefixContext: string;
    readonly suffixContext: string;
    readonly color: CommentColor;
    readonly bodyMarkdown?: string | undefined;
    readonly mentionBindingId?: ThreadBindingId | undefined;
  }) =>
    review.createCommentMutation.mutate({
      quote: input.quote,
      prefixContext: input.prefixContext,
      suffixContext: input.suffixContext,
      color: input.color,
      ...(input.bodyMarkdown !== undefined ? { bodyMarkdown: input.bodyMarkdown } : {}),
      ...(input.mentionBindingId !== undefined ? { mentionBindingId: input.mentionBindingId } : {}),
    });

  const commentActions = {
    onAddComment: review.handleAddCommentReply,
    onCreate,
    onDelete: (id: Parameters<typeof review.deleteCommentMutation.mutate>[0]) =>
      review.deleteCommentMutation.mutate(id),
    onReopen: (commentId: EntityCommentId) =>
      review.reopenCommentMutation.mutate({ commentId, documentId: doc.id }),
    onResolve: (commentId: EntityCommentId) =>
      review.resolveCommentMutation.mutate({ commentId, documentId: doc.id }),
    onSelect: (commentId: EntityCommentId) => stage.setActiveCommentId(commentId),
    onSelectionQuoteChange: stage.setSelectedReaderQuote,
    onStatusFilterChange: stage.setCommentStatusFilter,
    onUpdate: (
      commentId: EntityCommentId,
      patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string },
    ) => review.updateCommentMutation.mutate({ commentId, patch }),
  };

  return {
    askForAnchor,
    commentActions,
    sharedBindings: review.bindingsQuery.data ?? EMPTY_BINDINGS,
    sharedComments: review.activeComments ?? EMPTY_COMMENTS,
    repliesByCommentId: review.repliesByCommentId,
    replyingCommentId: review.addReplyMutation.isPending
      ? (review.addReplyMutation.variables?.commentId ?? null)
      : null,
    sendingCommentId: review.sendCommentToAgentMutation.isPending
      ? (review.sendCommentToAgentMutation.variables?.commentId ?? null)
      : null,
  };
}

export function buildDocumentRailMarginaliaProps(params: {
  readonly state: DocumentDetailState;
  readonly doc: DocumentRecord;
  readonly anchorPositions: readonly MarginaliaAnchorPosition[];
  readonly hoveredCommentId: EntityCommentId | null;
  readonly linkedTasksByCommentId?: Readonly<Record<string, readonly LinkedCommentTaskSummary[]>> | undefined;
  readonly onHoverComment: (commentId: EntityCommentId | null) => void;
  readonly shouldSubmitOnKeyDown: (event: React.KeyboardEvent) => boolean;
}): MarginaliaOverlayProps {
  const {
    state,
    doc,
    anchorPositions,
    hoveredCommentId,
    linkedTasksByCommentId,
    onHoverComment,
    shouldSubmitOnKeyDown,
  } = params;
  const { stage, review } = state;
  const ctx = buildSharedCommentContext(state, doc);

  return {
    activeCommentId: stage.activeCommentId,
    anchorPositions,
    batchSending: review.batchSendCommentsMutation.isPending,
    bindings: ctx.sharedBindings,
    bridgeSessions: stage.onlineBridgeSessions,
    comments: ctx.sharedComments,
    deliveryReceipts: review.deliveryReceipts,
    docMarkdown: doc.contentMarkdown,
    docTitle: doc.title,
    hoveredCommentId,
    linkedTasksByCommentId,
    mode: "rail",
    onAddComment: ctx.commentActions.onAddComment,
    onAskFromComment: (comment) => ctx.askForAnchor({ quote: comment.anchor?.quote ?? "" }),
    onBatchSendComments: review.handleBatchSendComments,
    onConvertToTask: (comment) => review.handleConvertCommentToTask(comment, doc.spaceId),
    onDeleteComment: ctx.commentActions.onDelete,
    onHoverComment,
    onOpenBinding: (binding) => state.openBindingTarget(binding),
    onReopenComment: ctx.commentActions.onReopen,
    onResolveComment: ctx.commentActions.onResolve,
    onSelectComment: (commentId) => {
      if (stage.editing) {
        stage.scrollToComment(commentId);
      } else {
        stage.setActiveCommentId(commentId);
      }
    },
    onSendToAgent: review.handleSendCommentToAgent,
    onStatusFilterChange: ctx.commentActions.onStatusFilterChange,
    onToggleLinkedTask: review.handleToggleLinkedTask,
    onUpdateComment: ctx.commentActions.onUpdate,
    readOnly: state.isReadOnly,
    repliesByCommentId: ctx.repliesByCommentId,
    replyingCommentId: ctx.replyingCommentId,
    sendingCommentId: ctx.sendingCommentId,
    shouldSubmitOnKeyDown,
    statusFilter: stage.commentStatusFilter,
  };
}
