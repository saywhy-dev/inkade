import {
  asTaskTargetId,
  type BatchSendHighlightsMode,
  type BatchSendHighlightsResult,
  type BridgeSessionId,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type HighlightAnchorKind,
  type HighlightColor,
  type HighlightComment,
  type HighlightId,
  type SpaceId,
  type ThreadBindingId,
} from "@inkade/core";
import type { MarginaliaDeliveryReceipt } from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeMutation,
  useLocalFirstHighlightMutations,
  useOptionalSyncEngine,
  useReopenHighlightMutation,
  useResolveHighlightMutation,
  useSendHighlightToAgentMutation,
  type AddHighlightCommentVariables,
} from "@inkade/sdk/react";
import type React from "react";
import { useCallback, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface UseDocumentHighlightMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setReviewMode?: React.Dispatch<React.SetStateAction<"inline" | "diff">> | undefined;
  readonly onBatchRevisionReady?:
    | ((input: {
        readonly updatedDocument: DocumentRecord;
        readonly matchedHighlightIds: readonly HighlightId[];
      }) => void)
    | undefined;
}

interface CreateHighlightPayload {
  readonly anchorKind?: HighlightAnchorKind | undefined;
  readonly quote: string;
  readonly prefixContext: string;
  readonly suffixContext: string;
  readonly color: HighlightColor;
  readonly noteMarkdown?: string;
}

interface UpdateHighlightPayload {
  readonly highlightId: HighlightId;
  readonly patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string };
}

interface BatchSendPayload {
  readonly targetDocId: DocumentId;
  readonly highlightIds: readonly HighlightId[];
  readonly mode: BatchSendHighlightsMode;
}

function useLocalHighlightCrudMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
) {
  const localHighlights = useLocalFirstHighlightMutations();

  const createHighlightMutation = useInkadeMutation<DocumentHighlight, CreateHighlightPayload>(
    {
      mutationFn: async (_client, input) => {
        if (!documentId) throw new Error("Missing documentId");
        return (await localHighlights.create.mutateAsync({ documentId, input })).highlight;
      },
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.highlightCreated")),
      onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
    },
  );

  const updateHighlightMutation = useInkadeMutation<DocumentHighlight | null, UpdateHighlightPayload>(
    {
      mutationFn: async (_client, payload) => {
        if (!documentId) throw new Error("Missing documentId");
        return (
          await localHighlights.patch.mutateAsync({
            highlightId: payload.highlightId,
            documentId,
            patch: payload.patch,
          })
        ).highlight;
      },
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.highlightUpdated")),
      onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
    },
  );

  const deleteHighlightMutation = useInkadeMutation<
    { readonly mutationId: string | null },
    HighlightId
  >(
    {
      mutationFn: (_client, highlightId) => {
        if (!documentId) return Promise.reject(new Error("Missing documentId"));
        return localHighlights.remove.mutateAsync({ highlightId, documentId });
      },
      onSuccessInvalidate: ({ queryClient }) =>
        documentId
          ? [queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.commentThreads(documentId, "all") })]
          : [],
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.highlightDeleted")),
      onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
    },
  );

  const addCommentMutation = useInkadeMutation<HighlightComment, AddHighlightCommentVariables>(
    {
      mutationFn: async (_client, vars) => {
        const resolvedDocId = vars.documentId ?? documentId;
        if (!resolvedDocId) throw new Error("Missing documentId");
        return (
          await localHighlights.createComment.mutateAsync({
            highlightId: vars.highlightId,
            documentId: resolvedDocId,
            bodyMarkdown: vars.input.bodyMarkdown,
            ...(vars.input.authorName !== undefined ? { authorName: vars.input.authorName } : {}),
          })
        ).comment;
      },
      onSuccessInvalidate: ({ variables, queryClient }) => {
        const resolvedDocId = variables.documentId ?? documentId;
        return resolvedDocId
          ? [queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.commentThreads(resolvedDocId, "all") })]
          : [];
      },
    },
    {
      networkMode: "always",
      onSuccess: () => inkadeNotifier.success(t("document.commentAdded")),
      onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err),
    },
  );

  return { createHighlightMutation, updateHighlightMutation, deleteHighlightMutation, addCommentMutation };
}

function useHighlightBatchSendMutation(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>,
  setReviewMode: React.Dispatch<React.SetStateAction<"inline" | "diff">> | undefined,
  onBatchRevisionReady: UseDocumentHighlightMutationsOptions["onBatchRevisionReady"],
  flushPendingLocalHighlights: () => Promise<void>,
) {
  return useInkadeMutation<BatchSendHighlightsResult, BatchSendPayload>(
    {
      mutationFn: async (client, payload) => {
        await flushPendingLocalHighlights();
        return client.highlights.batchSend(payload.targetDocId, {
          highlightIds: [...payload.highlightIds],
          mode: payload.mode,
        });
      },
      onSuccessInvalidate: ({ data: result, queryClient }) => {
        const tasks: unknown[] = [
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.commentThreads(result.documentId) }),
        ];
        if (result.mode === "ai_rewrite" && result.updatedDocument) {
          queryClient.setQueryData(inkadeQueryKeys.document(result.documentId), result.updatedDocument);
          tasks.push(queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(result.documentId) }));
        }
        return tasks;
      },
    },
    {
      onSuccess: (result) => {
        if (result.mode === "ai_rewrite" && result.updatedDocument) {
          onBatchRevisionReady?.({
            updatedDocument: result.updatedDocument,
            matchedHighlightIds: result.matchedHighlightIds,
          });
          setReviewMode?.("inline");
          setShowAgentDiff(true);
          inkadeNotifier.success(t("document.batchAiReviseReadyToast", { count: result.matchedHighlightIds.length }));
          return;
        }
        inkadeNotifier.success(
          result.deliveryTarget === "unowned"
            ? t("document.batchSentToAgentUnownedToast", { count: result.matchedHighlightIds.length })
            : t("document.batchSentToAgentBoundToast", { count: result.matchedHighlightIds.length }),
        );
      },
      onError: (err) => inkadeNotifier.error(t("document.batchSendFailedToast"), err),
    },
  );
}

function useHighlightTaskMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
) {
  const convertHighlightToTaskMutation = useInkadeMutation(
    {
      mutationFn: (
        client,
        payload: { readonly highlight: DocumentHighlight; readonly spaceId?: SpaceId | undefined },
      ) => {
        const quoteText = payload.highlight.quote.trim();
        const title = (payload.highlight.noteMarkdown.trim() || quoteText || t("common.untitled")).slice(0, 200);
        return client.tasks.create({
          title,
          ...(payload.spaceId ? { spaceId: payload.spaceId } : {}),
          ...(documentId ? { sourceDocId: documentId } : {}),
          sourceHighlightId: payload.highlight.id,
          ...(quoteText ? { noteMarkdown: `> ${quoteText}` } : {}),
          parseQuickSyntax: false,
        });
      },
      onSuccessInvalidate: ({ queryClient }) => [...inkadeInvalidations.taskChanged(queryClient)],
    },
    {
      onSuccess: () => inkadeNotifier.success(t("document.linkedTaskCreated")),
      onError: (err) => inkadeNotifier.error(t("composer.taskCreateFailed"), err),
    },
  );

  const toggleLinkedTaskMutation = useInkadeMutation(
    {
      mutationFn: (client, payload: { readonly taskId: string; readonly nextChecked: boolean }) =>
        client.tasks.update(asTaskTargetId(payload.taskId), { checked: payload.nextChecked }),
      onSuccessInvalidate: ({ queryClient }) => [...inkadeInvalidations.taskChanged(queryClient)],
    },
    {
      onError: (err) => inkadeNotifier.error(t("tasks.toggleFailed"), err),
    },
  );

  return { convertHighlightToTaskMutation, toggleLinkedTaskMutation };
}

function useHighlightReviewActions({
  t,
  setDeliveryReceipts,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly setDeliveryReceipts: React.Dispatch<React.SetStateAction<Readonly<Record<string, MarginaliaDeliveryReceipt>>>>;
}) {
  const sendHighlightToAgentMutation = useSendHighlightToAgentMutation({
    onSuccess: (result) => {
      setDeliveryReceipts((prev) => ({
        ...prev,
        [result.highlight.id]: {
          deliveryTarget: result.deliveryTarget,
          wakeStatus: result.wakeEvent.deliveryStatus,
          agentLabel: result.wakeEvent.targetAdeKind ?? result.wakeEvent.senderName,
        },
      }));
      inkadeNotifier.success(
        result.deliveryTarget === "unowned" ? t("document.sentToAgentUnowned") : t("document.sentToAgentBound"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("document.sentToAgentFailed"), err),
  });
  const resolveHighlightMutation = useResolveHighlightMutation({
    onSuccess: () => inkadeNotifier.success(t("document.threadResolved")),
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });
  const reopenHighlightMutation = useReopenHighlightMutation({
    onSuccess: () => inkadeNotifier.success(t("document.threadReopened")),
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });
  return { sendHighlightToAgentMutation, resolveHighlightMutation, reopenHighlightMutation };
}

export function useDocumentHighlightMutations({
  t,
  documentId,
  setShowAgentDiff,
  setReviewMode,
  onBatchRevisionReady,
}: UseDocumentHighlightMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const [deliveryReceipts, setDeliveryReceipts] = useState<
    Readonly<Record<string, MarginaliaDeliveryReceipt>>
  >({});
  const crud = useLocalHighlightCrudMutations(t, documentId);

  const flushPendingLocalHighlights = useCallback(async () => {
    const engine = syncCtx?.engine;
    if (engine && engine.getState().online && engine.getState().pendingCount > 0) {
      await engine.syncNow().catch(() => undefined);
    }
  }, [syncCtx?.engine]);

  const { sendHighlightToAgentMutation, resolveHighlightMutation, reopenHighlightMutation } =
    useHighlightReviewActions({ t, setDeliveryReceipts });
  const batchSendHighlightsMutation = useHighlightBatchSendMutation(
    t, setShowAgentDiff, setReviewMode, onBatchRevisionReady, flushPendingLocalHighlights,
  );
  const { convertHighlightToTaskMutation, toggleLinkedTaskMutation } = useHighlightTaskMutations(t, documentId);

  const handleBatchSendHighlights = useCallback(
    async (input: { readonly highlightIds: readonly HighlightId[]; readonly mode: BatchSendHighlightsMode }) => {
      if (!documentId || input.highlightIds.length === 0) return;
      await batchSendHighlightsMutation.mutateAsync({
        targetDocId: documentId,
        highlightIds: input.highlightIds,
        mode: input.mode,
      });
    },
    [batchSendHighlightsMutation, documentId],
  );

  const handleAddHighlightComment = useCallback(
    async (highlightId: HighlightId, bodyMarkdown: string) => {
      if (!documentId) return;
      await crud.addCommentMutation.mutateAsync({ highlightId, documentId, input: { bodyMarkdown } });
    },
    [crud.addCommentMutation, documentId],
  );

  const handleSendHighlightToAgent = useCallback(
    async (
      highlightId: HighlightId,
      options?: {
        readonly bridgeSessionId?: BridgeSessionId | null | undefined;
        readonly bindingId?: ThreadBindingId | null | undefined;
        readonly bodyMarkdown?: string | undefined;
      },
    ) => {
      if (!documentId) return;
      await flushPendingLocalHighlights();
      await sendHighlightToAgentMutation.mutateAsync({
        highlightId,
        documentId,
        input: {
          ...(options?.bridgeSessionId !== undefined ? { bridgeSessionId: options.bridgeSessionId } : {}),
          ...(options?.bindingId !== undefined ? { bindingId: options.bindingId } : {}),
          ...(options?.bodyMarkdown ? { bodyMarkdown: options.bodyMarkdown } : {}),
        },
      });
    },
    [documentId, flushPendingLocalHighlights, sendHighlightToAgentMutation],
  );

  const handleConvertHighlightToTask = useCallback(
    async (highlight: DocumentHighlight, spaceId?: SpaceId) => {
      if (!documentId) return;
      await convertHighlightToTaskMutation.mutateAsync({ highlight, spaceId });
    },
    [convertHighlightToTaskMutation, documentId],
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
    sendHighlightToAgentMutation,
    resolveHighlightMutation,
    reopenHighlightMutation,
    batchSendHighlightsMutation,
    convertHighlightToTaskMutation,
    toggleLinkedTaskMutation,
    handleBatchSendHighlights,
    handleAddHighlightComment,
    handleSendHighlightToAgent,
    handleConvertHighlightToTask,
    handleToggleLinkedTask,
  };
}
