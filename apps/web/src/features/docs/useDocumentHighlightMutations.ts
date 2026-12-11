import type {
  BatchSendHighlightsMode,
  BatchSendHighlightsResult,
  BridgeSessionId,
  DocumentHighlight,
  DocumentId,
  DocumentRecord,
  HighlightAnchorKind,
  HighlightColor,
  HighlightComment,
  HighlightId,
  ThreadBindingId,
} from "@inkade/core";
import type { MarginaliaDeliveryReceipt } from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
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
        result.deliveryTarget === "unowned"
          ? t("document.sentToAgentUnowned")
          : t("document.sentToAgentBound"),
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

  const batchSendHighlightsMutation = useHighlightBatchSendMutation(
    t,
    setShowAgentDiff,
    setReviewMode,
    onBatchRevisionReady,
    flushPendingLocalHighlights,
  );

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

  return {
    ...crud,
    deliveryReceipts,
    sendHighlightToAgentMutation,
    resolveHighlightMutation,
    reopenHighlightMutation,
    batchSendHighlightsMutation,
    handleBatchSendHighlights,
    handleAddHighlightComment,
    handleSendHighlightToAgent,
  };
}
