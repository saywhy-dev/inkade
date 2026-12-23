import type { DocumentId, DocumentRecord, OutlineNode, OutlineNodeId, TemplateId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useLocalFirstPatchDocumentMeta } from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { buildPropertiesPatch } from "../shared/mutation-helpers.ts";
import { withDailyReviewedAt } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useBoundMutation } from "../shell/useBoundMutation.ts";
import { isDocumentVersionConflict } from "../shell/document-version-guard.ts";
import { markDailyTemplateApplied } from "./daily-storage.ts";

function useDailyApplyTemplateMutation(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  bound: { readonly activeDate: string; readonly dailyDocId: DocumentId | null },
) {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  return useBoundMutation<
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
}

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
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();
  const bound = { activeDate, dailyDoc, dailyDocId: dailyDoc?.id ?? null };

  const toggleReviewedMutation = useBoundMutation<DocumentRecord | null, Error, boolean, typeof bound>({
    bound,
    mutationFn: async (nextReviewed, currentBound) => {
      if (!currentBound.dailyDoc) return null;
      const nextValue = nextReviewed ? new Date().toISOString() : null;
      const nextProps = withDailyReviewedAt(currentBound.dailyDoc.properties, nextValue);
      const propertiesPatch = buildPropertiesPatch(currentBound.dailyDoc.properties, nextProps);
      const expectedVersion = currentBound.dailyDoc.version;
      const res = await patchDocMeta.mutateAsync({
        documentId: currentBound.dailyDoc.id,
        propertiesPatch,
        expectedVersion,
      });
      return res.document ?? { ...currentBound.dailyDoc, properties: nextProps };
    },
    successTitle: (_data, nextReviewed) =>
      nextReviewed ? t("daily.reviewedToast") : t("daily.unreviewedToast"),
    // A version conflict shows the shared conflict toast instead of the generic failure copy.
    errorTitle: (error) =>
      isDocumentVersionConflict(error) ? null : t("daily.reviewedUpdateFailed"),
    onError: (error, _input, _ctx, currentBound) => {
      if (!currentBound.dailyDoc?.id || !isDocumentVersionConflict(error)) return;
      // local-first-document-meta already converged cache to authoritative server doc on 409.
      presentUserFacingError(undefined, {
        notifier: inkadeNotifier,
        title: t("document.conflictToastTitle"),
        fallbackDescription: t("document.conflictToastDesc"),
      });
    },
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

  const applyTemplateMutation = useDailyApplyTemplateMutation(t, bound);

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
