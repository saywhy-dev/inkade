import type { DocumentId, DocumentRecord, OutlineNode, OutlineNodeId, TemplateId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { withDailyReviewedAt } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useBoundMutation } from "../shell/useBoundMutation.ts";
import { markDailyTemplateApplied } from "./daily-storage.ts";

/**
 * Daily review status, template application, and Serendipity quote-to-today actions.
 */
export function useDailyReviewAndTemplateMutations({
  t,
  activeDate,
  dailyDoc,
  quotingDocId,
  setQuotingDocId,
  createNodeMutateAsync,
}: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly activeDate: string;
  readonly dailyDoc: DocumentRecord | null;
  readonly quotingDocId: DocumentId | null;
  readonly setQuotingDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly createNodeMutateAsync: (input: {
    readonly documentId: DocumentId;
    readonly parentNodeId: OutlineNodeId | null;
    readonly contentMarkdown: string;
    readonly checked: boolean | null;
    readonly collapsed: boolean;
    readonly authorType: "human";
  }) => Promise<OutlineNode>;
}) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();
  const bound = { activeDate, dailyDoc, dailyDocId: dailyDoc?.id ?? null };

  const toggleReviewedMutation = useBoundMutation<DocumentRecord | null, Error, boolean, typeof bound>({
    bound,
    mutationFn: async (nextReviewed, currentBound) => {
      if (!currentBound.dailyDoc) return null;
      const nextValue = nextReviewed ? new Date().toISOString() : null;
      const nextProps = withDailyReviewedAt(currentBound.dailyDoc.properties, nextValue);
      if (syncCtx?.engine) {
        const res = await patchDocMeta.mutateAsync({
          documentId: currentBound.dailyDoc.id,
          propertiesPatch: nextProps,
        });
        return res.document ?? { ...currentBound.dailyDoc, properties: nextProps };
      }
      return client.documents.update(currentBound.dailyDoc.id, { properties: nextProps });
    },
    successTitle: (_data, nextReviewed) =>
      nextReviewed ? t("daily.reviewedToast") : t("daily.unreviewedToast"),
    errorTitle: () => t("daily.reviewedUpdateFailed"),
    onSuccess: (updated, _input, _ctx, currentBound) => {
      if (!updated) return;
      queryClient.setQueryData<DailyOutlineResponse>(
        inkadeQueryKeys.dailyOutline(currentBound.activeDate),
        (prev) => (prev ? { ...prev, document: updated } : prev),
      );
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(updated.id) });
    },
  });

  const applyTemplateMutation = useBoundMutation<
    Awaited<ReturnType<typeof client.templates.apply>>,
    Error,
    TemplateId,
    typeof bound
  >({
    bound,
    mutationFn: (templateId, currentBound) =>
      client.templates.apply(templateId, { dailyDate: currentBound.activeDate }),
    successTitle: () => t("daily.templateApplied"),
    errorTitle: () => t("daily.templateApplyFailed"),
    onSuccess: (res, _templateId, _ctx, currentBound) => {
      if (currentBound.dailyDocId) markDailyTemplateApplied(currentBound.dailyDocId);
      const queryKey = inkadeQueryKeys.dailyOutline(currentBound.activeDate);
      if (res.nodes) {
        queryClient.setQueryData<DailyOutlineResponse>(queryKey, (prev) =>
          prev ? { ...prev, nodes: res.nodes ?? prev.nodes } : prev,
        );
      }
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    },
  });

  const handleQuoteToToday = useCallback(
    async (doc: { readonly id: DocumentId; readonly title: string }): Promise<void> => {
      if (!dailyDoc || quotingDocId) return;
      setQuotingDocId(doc.id);
      try {
        await createNodeMutateAsync({
          documentId: dailyDoc.id,
          parentNodeId: null,
          contentMarkdown: `[[${doc.title}]]`,
          checked: null,
          collapsed: false,
          authorType: "human",
        });
        inkadeNotifier.success(t("daily.serendipityQuotedToast", { title: doc.title }));
      } catch {
        // Error toast already reported by createNodeMutation
      } finally {
        setQuotingDocId(null);
      }
    },
    [createNodeMutateAsync, dailyDoc, quotingDocId, setQuotingDocId, t],
  );

  return {
    toggleReviewedMutation,
    applyTemplateMutation,
    handleQuoteToToday,
  };
}
