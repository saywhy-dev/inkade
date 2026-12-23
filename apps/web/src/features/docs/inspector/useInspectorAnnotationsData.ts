import type {
  DocumentId,
  DocumentRecord,
  EntityCommentRecord,
  SpaceId,
  ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeBridgeSessions,
  useInkadeEntityComments,
  usePendingCreateEntity,
} from "@inkade/client-runtime";
import { useCallback, useMemo } from "react";
import {
  useFallbackDocumentAnnotationUiState,
  useOptionalDocumentAnnotationUi,
} from "../../shared/document-annotation-ui-context.tsx";
import { useLinkedTasksByCommentId } from "../document-marginalia-bridge.ts";
import { useDocumentHighlightMutations } from "../useDocumentHighlightMutations.ts";
import { partitionEntityComments } from "../useDocumentSecondaryQueries.ts";
import { BRIDGE_SESSION_STATUSES, COMMENT_ANCHOR_KINDS, COMMENT_COLORS, CORE_ENTITY_TYPES } from "@inkade/core";

export function useInspectorAnnotationsData({
  open,
  doc = null,
  documentId,
  spaceId,
  isReadOnly,
}: {
  readonly open: boolean;
  readonly doc?: DocumentRecord | null | undefined;
  readonly documentId: DocumentId | null;
  readonly spaceId?: SpaceId | undefined;
  readonly isReadOnly: boolean;
}) {
  const { t } = useInkadeTranslation();
  const fallbackAnnotationUi = useFallbackDocumentAnnotationUiState();
  const sharedAnnotationUi = useOptionalDocumentAnnotationUi();
  const annotationUi = sharedAnnotationUi ?? fallbackAnnotationUi;
  const pendingCreate = usePendingCreateEntity(documentId ?? undefined);

  const commentsQuery = useInkadeEntityComments(
    open && documentId && !pendingCreate ? { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: documentId, limit: 200 } : {},
    { enabled: Boolean(open && documentId) && !pendingCreate },
  );
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: BRIDGE_SESSION_STATUSES.byKey.Online },
    { enabled: Boolean(open && !isReadOnly) },
  );
  const linkedTasksByCommentId = useLinkedTasksByCommentId(
    doc,
    Boolean(open && documentId),
    t("common.untitled"),
  );

  const mutations = useDocumentHighlightMutations({
    t,
    documentId: documentId ?? undefined,
    spaceId,
    setShowAgentDiff: annotationUi.setShowAgentDiff,
    deliveryReceipts: annotationUi.deliveryReceipts,
    setDeliveryReceipts: annotationUi.setDeliveryReceipts,
    onBatchRevisionReady: annotationUi.onBatchRevisionReady,
  });

  const { activeComments, repliesByCommentId } = useMemo(
    () => partitionEntityComments(commentsQuery.data ?? []),
    [commentsQuery.data],
  );

  const onlineBridgeSessions = bridgeSessionsQuery.data ?? [];

  const createDocumentDiscussion = useCallback(
    async (input: {
      readonly bodyMarkdown: string;
      readonly mentionBindingId?: ThreadBindingId | undefined;
    }): Promise<void> => {
      const trimmed = input.bodyMarkdown.trim();
      if (!trimmed || !documentId) return;
      const created = await mutations.createCommentMutation.mutateAsync({
        anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
        quote: "",
        prefixContext: "",
        suffixContext: "",
        color: COMMENT_COLORS.byKey.Amber,
        bodyMarkdown: trimmed,
        ...(input.mentionBindingId ? { mentionBindingId: input.mentionBindingId } : {}),
      });
      if (input.mentionBindingId) {
        await mutations.handleSendCommentToAgent(created.id, {
          mentionBindingId: input.mentionBindingId,
          bodyMarkdown: trimmed,
        });
      }
    },
    [documentId, mutations],
  );

  return {
    comments: activeComments,
    repliesByCommentId,
    onlineBridgeSessions,
    annotationUi,
    activeCommentId: annotationUi.activeCommentId,
    setActiveCommentId: annotationUi.setActiveCommentId,
    statusFilter: annotationUi.statusFilter,
    setStatusFilter: annotationUi.setStatusFilter,
    createDocumentDiscussion,
    creatingDiscussion:
      mutations.createCommentMutation.isPending || mutations.sendCommentToAgentMutation.isPending,
    updateComment: mutations.updateCommentMutation.mutateAsync,
    deleteComment: mutations.requestDeleteComment,
    pendingDeleteCommentId: mutations.pendingDeleteCommentId,
    confirmDeleteComment: mutations.handleConfirmDeleteComment,
    clearPendingDeleteComment: mutations.clearPendingDeleteComment,
    deletingComment: mutations.deleteCommentMutation.isPending,
    resolveComment: mutations.resolveCommentMutation.mutate,
    reopenComment: mutations.reopenCommentMutation.mutate,
    addComment: mutations.handleAddCommentReply,
    sendToAgent: mutations.handleSendCommentToAgent,
    batchSendComments: mutations.handleBatchSendComments,
    batchSending: mutations.batchSendCommentsMutation.isPending,
    sendingCommentId: mutations.sendCommentToAgentMutation.isPending
      ? (mutations.sendCommentToAgentMutation.variables?.commentId ?? null)
      : null,
    replyingCommentId: mutations.addReplyMutation.isPending
      ? (mutations.addReplyMutation.variables?.commentId ?? null)
      : null,
    deliveryReceipts: mutations.deliveryReceipts,
    linkedTasksByCommentId,
    onAskFromComment: annotationUi.onAskFromComment,
    convertToTask: (comment: EntityCommentRecord) =>
      mutations.handleConvertCommentToTask(comment, spaceId),
    toggleLinkedTask: mutations.handleToggleLinkedTask,
  };
}
