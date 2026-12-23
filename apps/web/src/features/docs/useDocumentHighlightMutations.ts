import type {
  BridgeSessionId,
  CommentAnchorKind,
  CommentColor,
  DocumentId,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  SpaceId,
  ThreadBindingId,
} from "@inkade/core";
import type {
  BatchSendCommentsMode,
  CommentReplyMentionContext,
  MarginaliaDeliveryReceipt,
} from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useDispatchEntityCommentMutation,
  useInkadeMutation,
  useLocalFirstEntityCommentMutations,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import type React from "react";
import { useCallback, useState } from "react";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  useCommentBatchSendMutation,
  useCommentTaskMutations,
} from "./useDocumentCommentBatchAndTaskMutations.ts";
import { COMMENT_ANCHOR_KINDS, ignoreExpectedError, CORE_ENTITY_TYPES } from "@inkade/core";

export interface UseDocumentHighlightMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly ensureMaterializedDoc?: (() => Promise<DocumentRecord | null>) | undefined;
  readonly setShowAgentDiff?: React.Dispatch<React.SetStateAction<boolean>> | undefined;
  readonly deliveryReceipts?: Readonly<Record<string, MarginaliaDeliveryReceipt>> | undefined;
  readonly setDeliveryReceipts?:
    | React.Dispatch<React.SetStateAction<Readonly<Record<string, MarginaliaDeliveryReceipt>>>>
    | undefined;
  readonly onBatchRevisionReady?:
    | ((input: {
        readonly updatedDocument: DocumentRecord;
        readonly matchedCommentIds: readonly EntityCommentId[];
      }) => void)
    | undefined;
}

interface CreateCommentPayload {
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly quote: string;
  readonly prefixContext: string;
  readonly suffixContext: string;
  readonly color: CommentColor;
  readonly bodyMarkdown?: string | undefined;
  readonly mentionBindingId?: ThreadBindingId | undefined;
}

interface UpdateCommentPayload {
  readonly commentId: EntityCommentId;
  readonly patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string };
}

function useLocalCommentCreateAndUpdateMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
  spaceId?: SpaceId,
  ensureMaterializedDoc?: () => Promise<DocumentRecord | null>,
) {
  const localComments = useLocalFirstEntityCommentMutations();

  const createCommentMutation = useInkadeMutation<EntityCommentRecord, CreateCommentPayload>(
    {
      mutationFn: async (_client, input) => {
        const materialized = documentId ? null : await ensureMaterializedDoc?.();
        const targetDocumentId = documentId ?? materialized?.id;
        const targetSpaceId = spaceId ?? materialized?.spaceId;
        if (!targetDocumentId) throw new Error("Missing documentId");
        const anchorKind: CommentAnchorKind = input.anchorKind ?? (input.quote.trim() ? "text_quote" : "entity");
        const created = (
          await localComments.create.mutateAsync({
            ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
            input: {
              targetType: CORE_ENTITY_TYPES.byKey.Document,
              targetId: targetDocumentId,
              anchorKind,
              color: input.color,
              anchor: anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote ? { quote: input.quote, prefixContext: input.prefixContext, suffixContext: input.suffixContext } : null,
              bodyMarkdown: input.bodyMarkdown ?? "",
              ...(input.mentionBindingId ? { bindingId: input.mentionBindingId } : {}),
            },
          })
        ).comment;
        if (!created) throw new Error("Comment creation returned null");
        return created;
      },
    },
    { networkMode: "always", onSuccess: () => inkadeNotifier.success(t("document.highlightCreated")), onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err) },
  );

  const updateCommentMutation = useInkadeMutation<EntityCommentRecord | null, UpdateCommentPayload>(
    {
      mutationFn: async (_client, payload) => {
        if (!documentId) throw new Error("Missing documentId");
        return (await localComments.update.mutateAsync({ commentId: payload.commentId, patch: payload.patch })).comment;
      },
    },
    { networkMode: "always", onSuccess: () => inkadeNotifier.success(t("document.highlightUpdated")), onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err) },
  );
  return { createCommentMutation, updateCommentMutation };
}

function useLocalCommentDeleteAndReplyMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
  spaceId?: SpaceId,
) {
  const localComments = useLocalFirstEntityCommentMutations();

  const deleteCommentMutation = useInkadeMutation<{ readonly mutationId: string | null }, EntityCommentId>(
    {
      mutationFn: (_client, commentId) =>
        documentId ? localComments.remove.mutateAsync({ commentId, targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: documentId }) : Promise.reject(new Error("Missing documentId")),
    },
    { networkMode: "always", onSuccess: () => inkadeNotifier.success(t("document.highlightDeleted")), onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err) },
  );

  const addReplyMutation = useInkadeMutation<
    EntityCommentRecord | null,
    { readonly commentId: EntityCommentId; readonly bodyMarkdown: string; readonly mention?: CommentReplyMentionContext | undefined }
  >(
    {
      mutationFn: async (_client, vars) => {
        if (!documentId) throw new Error("Missing documentId");
        const reply = (
          await localComments.reply.mutateAsync({
            commentId: vars.commentId,
            targetType: CORE_ENTITY_TYPES.byKey.Document,
            targetId: documentId,
            ...(spaceId ? { spaceId } : {}),
            input: { bodyMarkdown: vars.bodyMarkdown, ...(vars.mention?.mentionBindingId ? { mentionBindingId: vars.mention.mentionBindingId } : {}) },
          })
        ).comment;
        return reply;
      },
    },
    { networkMode: "always", onSuccess: () => inkadeNotifier.success(t("document.commentAdded")), onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err) },
  );
  return { deleteCommentMutation, addReplyMutation };
}

function useLocalCommentCrudMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
  spaceId?: SpaceId,
  ensureMaterializedDoc?: () => Promise<DocumentRecord | null>,
) {
  return {
    ...useLocalCommentCreateAndUpdateMutations(t, documentId, spaceId, ensureMaterializedDoc),
    ...useLocalCommentDeleteAndReplyMutations(t, documentId, spaceId),
  };
}

function useCommentReviewActions({
  t,
  documentId,
  setDeliveryReceipts,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly setDeliveryReceipts: React.Dispatch<React.SetStateAction<Readonly<Record<string, MarginaliaDeliveryReceipt>>>>;
}) {
  const localComments = useLocalFirstEntityCommentMutations();
  const sendCommentToAgentMutation = useDispatchEntityCommentMutation({
    onSuccess: (result) => {
      const deliveryTarget = result.wakeEvent?.bindingId
        ? "bound_session"
        : result.binding
          ? "bound_session"
          : "unowned";
      setDeliveryReceipts((prev) => ({
        ...prev,
        [result.comment.id]: {
          deliveryTarget,
          wakeStatus: result.wakeEvent?.deliveryStatus,
          agentLabel: result.binding?.title ?? result.wakeEvent?.senderName,
        },
      }));
      inkadeNotifier.success(
        deliveryTarget === "unowned" ? t("document.sentToAgentUnowned") : t("document.sentToAgentBound"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("document.sentToAgentFailed"), err),
  });

  const resolveCommentMutation = useInkadeMutation<
    { readonly comment: EntityCommentRecord | null; readonly mutationId: string | null },
    { readonly commentId: EntityCommentId; readonly documentId?: DocumentId | undefined }
  >(
    {
      mutationFn: (_client, vars) => localComments.resolve.mutateAsync(vars.commentId),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        data.mutationId
          ? []
          : inkadeInvalidations.entityCommentChanged(queryClient, {
              targetType: CORE_ENTITY_TYPES.byKey.Document,
              targetId: variables.documentId ?? documentId,
              commentId: variables.commentId,
            }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.threadResolved")),
      onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
    },
  );

  const reopenCommentMutation = useInkadeMutation<
    { readonly comment: EntityCommentRecord | null; readonly mutationId: string | null },
    { readonly commentId: EntityCommentId; readonly documentId?: DocumentId | undefined }
  >(
    {
      mutationFn: (_client, vars) => localComments.reopen.mutateAsync(vars.commentId),
      onSuccessInvalidate: ({ data, variables, queryClient }) =>
        data.mutationId
          ? []
          : inkadeInvalidations.entityCommentChanged(queryClient, {
              targetType: CORE_ENTITY_TYPES.byKey.Document,
              targetId: variables.documentId ?? documentId,
              commentId: variables.commentId,
            }),
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.threadReopened")),
      onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
    },
  );

  return { sendCommentToAgentMutation, resolveCommentMutation, reopenCommentMutation };
}

export function useDocumentHighlightMutations({
  t,
  documentId,
  spaceId,
  ensureMaterializedDoc,
  setShowAgentDiff,
  deliveryReceipts: externalDeliveryReceipts,
  setDeliveryReceipts: externalSetDeliveryReceipts,
  onBatchRevisionReady,
}: UseDocumentHighlightMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const docKey = documentId ?? null;
  const [receiptSnapshot, setReceiptSnapshot] = useState<{
    readonly documentId: DocumentId | null;
    readonly receipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  }>(() => ({ documentId: docKey, receipts: {} }));
  const localDeliveryReceipts =
    receiptSnapshot.documentId === docKey ? receiptSnapshot.receipts : {};
  const setLocalDeliveryReceipts = useCallback<
    React.Dispatch<React.SetStateAction<Readonly<Record<string, MarginaliaDeliveryReceipt>>>>
  >(
    (next) => {
      setReceiptSnapshot((prev) => {
        const base = prev.documentId === docKey ? prev.receipts : {};
        const resolved = typeof next === "function" ? next(base) : next;
        return resolved === base && prev.documentId === docKey
          ? prev
          : { documentId: docKey, receipts: resolved };
      });
    },
    [docKey],
  );
  const deliveryReceipts = externalDeliveryReceipts ?? localDeliveryReceipts;
  const setDeliveryReceipts = externalSetDeliveryReceipts ?? setLocalDeliveryReceipts;
  const crud = useLocalCommentCrudMutations(t, documentId, spaceId, ensureMaterializedDoc);

  const flushPendingLocalComments = useCallback(async () => {
    const engine = syncCtx?.engine;
    if (engine && engine.getState().online && engine.getState().pendingCount > 0) {
      await engine.syncNow().catch((err: unknown) => {
        // syncNow records cycle failures into engine lastError and diagnostics.
        ignoreExpectedError(err, "optimistic_secondary");
      });
    }
  }, [syncCtx?.engine]);

  const { sendCommentToAgentMutation, resolveCommentMutation, reopenCommentMutation } =
    useCommentReviewActions({ t, documentId, setDeliveryReceipts });

  // Deletion is irreversible: callers request it, and the owning view confirms through
  // `ConfirmActionDialog` before the mutation fires.
  const deleteCommentConfirm = usePendingConfirm<EntityCommentId>(
    (commentId) => crud.deleteCommentMutation.mutateAsync(commentId),
    { externalPending: crud.deleteCommentMutation.isPending },
  );
  const batchSendCommentsMutation = useCommentBatchSendMutation(
    t, setShowAgentDiff, onBatchRevisionReady, flushPendingLocalComments,
  );
  const { convertCommentToTaskMutation, toggleLinkedTaskMutation } = useCommentTaskMutations(
    t,
    documentId,
    spaceId,
  );

  const handleBatchSendComments = useCallback(
    async (input: { readonly commentIds: readonly EntityCommentId[]; readonly mode: BatchSendCommentsMode }) => {
      if (!documentId || input.commentIds.length === 0) return;
      await batchSendCommentsMutation.mutateAsync({
        targetDocId: documentId,
        commentIds: input.commentIds,
        mode: input.mode,
      });
    },
    [batchSendCommentsMutation, documentId],
  );

  const handleAddCommentReply = useCallback(
    async (commentId: EntityCommentId, bodyMarkdown: string, mention?: CommentReplyMentionContext) => {
      if (!documentId) return;
      await crud.addReplyMutation.mutateAsync({ commentId, bodyMarkdown, mention });
    },
    [crud.addReplyMutation, documentId],
  );

  const handleSendCommentToAgent = useCallback(
    async (
      commentId: EntityCommentId,
      options?: {
        readonly bridgeSessionId?: BridgeSessionId | null | undefined;
        readonly bindingId?: ThreadBindingId | null | undefined;
        readonly bodyMarkdown?: string | undefined;
        readonly mentionBindingId?: ThreadBindingId | null | undefined;
      },
    ) => {
      if (!documentId) return;
      await flushPendingLocalComments();
      const resolvedBindingId =
        options?.bindingId !== undefined ? options.bindingId : options?.mentionBindingId;
      await sendCommentToAgentMutation.mutateAsync({
        commentId,
        targetType: CORE_ENTITY_TYPES.byKey.Document,
        targetId: documentId,
        input: {
          ...(options?.bridgeSessionId !== undefined ? { bridgeSessionId: options.bridgeSessionId } : {}),
          ...(resolvedBindingId !== undefined ? { bindingId: resolvedBindingId } : {}),
          ...(options?.bodyMarkdown ? { bodyMarkdown: options.bodyMarkdown } : {}),
        },
      });
    },
    [documentId, flushPendingLocalComments, sendCommentToAgentMutation],
  );

  const handleConvertCommentToTask = useCallback(
    async (comment: EntityCommentRecord, targetSpaceId?: SpaceId) => {
      if (!documentId) return;
      await convertCommentToTaskMutation.mutateAsync({ comment, spaceId: targetSpaceId });
    },
    [convertCommentToTaskMutation, documentId],
  );

  const handleToggleLinkedTask = useCallback(
    async (taskId: string, nextChecked: boolean) => {
      await toggleLinkedTaskMutation.mutateAsync({ taskId, nextChecked });
    },
    [toggleLinkedTaskMutation],
  );

  return {
    ...crud,
    deliveryReceipts,
    setDeliveryReceipts,
    sendCommentToAgentMutation,
    resolveCommentMutation,
    reopenCommentMutation,
    batchSendCommentsMutation,
    convertCommentToTaskMutation,
    toggleLinkedTaskMutation,
    handleBatchSendComments,
    handleAddCommentReply,
    handleSendCommentToAgent,
    handleConvertCommentToTask,
    handleToggleLinkedTask,
    pendingDeleteCommentId: deleteCommentConfirm.target,
    deletingComment: deleteCommentConfirm.pending,
    requestDeleteComment: deleteCommentConfirm.requestOpen,
    clearPendingDeleteComment: deleteCommentConfirm.close,
    handleConfirmDeleteComment: deleteCommentConfirm.confirm,
  };
}
