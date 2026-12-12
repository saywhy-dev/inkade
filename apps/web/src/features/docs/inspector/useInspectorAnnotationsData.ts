import type { DocumentId, EntityCommentId, EntityCommentRecord, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeBridgeSessions, useInkadeEntityComments, usePendingCreateEntity } from "@inkade/sdk/react";
import { useCallback, useMemo, useState } from "react";
import { useDocumentHighlightMutations } from "../useDocumentHighlightMutations.ts";
import { partitionEntityComments } from "../useDocumentSecondaryQueries.ts";

const NOOP_SET_DIFF = (): void => {};

export function useInspectorAnnotationsData({
  open,
  documentId,
  spaceId,
  isReadOnly,
}: {
  readonly open: boolean;
  readonly documentId: DocumentId | null;
  readonly spaceId?: SpaceId | undefined;
  readonly isReadOnly: boolean;
}) {
  const { t } = useInkadeTranslation();
  const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
  const pendingCreate = usePendingCreateEntity(documentId ?? undefined);

  const commentsQuery = useInkadeEntityComments(
    open && documentId && !pendingCreate ? { targetType: "document", targetId: documentId, limit: 200 } : {},
    { enabled: Boolean(open && documentId) && !pendingCreate },
  );
  const bridgeSessionsQuery = useInkadeBridgeSessions(
    { status: "online" },
    { enabled: Boolean(open && !isReadOnly) },
  );

  const mutations = useDocumentHighlightMutations({
    t,
    documentId: documentId ?? undefined,
    spaceId,
    setShowAgentDiff: NOOP_SET_DIFF,
  });

  const { activeComments, repliesByCommentId } = useMemo(
    () => partitionEntityComments(commentsQuery.data ?? []),
    [commentsQuery.data],
  );

  const onlineBridgeSessions = bridgeSessionsQuery.data ?? [];

  const createDocumentDiscussion = useCallback(
    async (bodyMarkdown: string): Promise<void> => {
      const trimmed = bodyMarkdown.trim();
      if (!trimmed || !documentId) return;
      await mutations.createCommentMutation.mutateAsync({
        anchorKind: "entity",
        quote: "",
        prefixContext: "",
        suffixContext: "",
        color: "amber",
        bodyMarkdown: trimmed,
      });
    },
    [documentId, mutations.createCommentMutation],
  );

  return {
    comments: activeComments,
    repliesByCommentId,
    onlineBridgeSessions,
    activeCommentId,
    setActiveCommentId,
    createDocumentDiscussion,
    creatingDiscussion: mutations.createCommentMutation.isPending,
    updateComment: mutations.updateCommentMutation.mutate,
    deleteComment: mutations.deleteCommentMutation.mutate,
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
    convertToTask: (comment: EntityCommentRecord) =>
      mutations.handleConvertCommentToTask(comment, spaceId),
    toggleLinkedTask: mutations.handleToggleLinkedTask,
  };
}
