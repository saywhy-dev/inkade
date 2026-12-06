import type {
  BatchSendHighlightsMode,
  BridgeSessionId,
  DocumentId,
  DocumentRecord,
  HighlightColor,
  HighlightId,
  ThreadBindingId,
} from "@inkade/core";
import type { MarginaliaDeliveryReceipt } from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useAddHighlightCommentMutation,
  useInkadeClient,
  useReopenHighlightMutation,
  useResolveHighlightMutation,
  useSendHighlightToAgentMutation,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface UseDocumentHighlightMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setReviewMode?: React.Dispatch<React.SetStateAction<"inline" | "diff">> | undefined;
  readonly onBatchRevisionReady?: ((input: {
    readonly updatedDocument: DocumentRecord;
    readonly matchedHighlightIds: readonly HighlightId[];
  }) => void) | undefined;
}

export function useDocumentHighlightMutations({
  t,
  documentId,
  setShowAgentDiff,
  setReviewMode,
  onBatchRevisionReady,
}: UseDocumentHighlightMutationsOptions) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [deliveryReceipts, setDeliveryReceipts] = useState<
    Readonly<Record<string, MarginaliaDeliveryReceipt>>
  >({});

  const createHighlightMutation = useMutation({
    mutationFn: (input: {
      readonly quote: string;
      readonly prefixContext: string;
      readonly suffixContext: string;
      readonly color: HighlightColor;
      readonly noteMarkdown?: string;
    }) => {
      if (!documentId) return Promise.reject(new Error("Missing documentId"));
      return client.highlights.create(documentId, input);
    },
    onSuccess: () => {
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.highlights(documentId) });
      }
      inkadeNotifier.success(t("document.highlightCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const updateHighlightMutation = useMutation({
    mutationFn: (payload: {
      readonly highlightId: HighlightId;
      readonly patch: { readonly color?: HighlightColor; readonly noteMarkdown?: string };
    }) => client.highlights.update(payload.highlightId, payload.patch),
    onSuccess: () => {
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.highlights(documentId) });
      }
      inkadeNotifier.success(t("document.highlightUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const deleteHighlightMutation = useMutation({
    mutationFn: (highlightId: HighlightId) => client.highlights.delete(highlightId),
    onSuccess: () => {
      if (documentId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.highlights(documentId) });
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.commentThreads(documentId, "all"),
        });
      }
      inkadeNotifier.success(t("document.highlightDeleted"));
    },
    onError: (err) => inkadeNotifier.error(t("document.highlightFailed"), err),
  });

  const addCommentMutation = useAddHighlightCommentMutation({
    onSuccess: () => inkadeNotifier.success(t("document.commentAdded")),
    onError: (err) => inkadeNotifier.error(t("document.commentFailed"), err),
  });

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

  const batchSendHighlightsMutation = useMutation({
    mutationFn: (payload: {
      readonly targetDocId: DocumentId;
      readonly highlightIds: readonly HighlightId[];
      readonly mode: BatchSendHighlightsMode;
    }) =>
      client.highlights.batchSend(payload.targetDocId, {
        highlightIds: [...payload.highlightIds],
        mode: payload.mode,
      }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({
        queryKey: inkadeQueryKeys.commentThreads(result.documentId),
      });
      if (result.mode === "ai_rewrite" && result.updatedDocument) {
        queryClient.setQueryData(inkadeQueryKeys.document(result.documentId), result.updatedDocument);
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(result.documentId) });
        onBatchRevisionReady?.({
          updatedDocument: result.updatedDocument,
          matchedHighlightIds: result.matchedHighlightIds,
        });
        setReviewMode?.("inline");
        setShowAgentDiff(true);
        inkadeNotifier.success(
          t("document.batchAiReviseReadyToast", { count: result.matchedHighlightIds.length }),
        );
        return;
      }
      inkadeNotifier.success(
        result.deliveryTarget === "unowned"
          ? t("document.batchSentToAgentUnownedToast", { count: result.matchedHighlightIds.length })
          : t("document.batchSentToAgentBoundToast", { count: result.matchedHighlightIds.length }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("document.batchSendFailedToast"), err),
  });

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
      await addCommentMutation.mutateAsync({
        highlightId,
        documentId,
        input: { bodyMarkdown },
      });
    },
    [addCommentMutation, documentId],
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
    [documentId, sendHighlightToAgentMutation],
  );

  return {
    createHighlightMutation,
    updateHighlightMutation,
    deleteHighlightMutation,
    deliveryReceipts,
    addCommentMutation,
    sendHighlightToAgentMutation,
    resolveHighlightMutation,
    reopenHighlightMutation,
    batchSendHighlightsMutation,
    handleBatchSendHighlights,
    handleAddHighlightComment,
    handleSendHighlightToAgent,
  };
}
