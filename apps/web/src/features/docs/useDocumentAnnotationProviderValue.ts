import { CORE_ENTITY_TYPES, type DocumentRecord } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { useMemo } from "react";
import type { DocumentAnnotationUiState } from "../shared/document-annotation-ui-context.tsx";
import type { DocumentDetailState } from "./useDocumentDetailState.ts";

export interface UseDocumentAnnotationProviderValueArgs {
  readonly annotationUi: DocumentAnnotationUiState;
  readonly doc: DocumentRecord | null;
  readonly openDispatch: DocumentDetailState["openDispatch"];
  readonly deliveryReceipts: DocumentDetailState["review"]["deliveryReceipts"];
  readonly setDeliveryReceipts: DocumentDetailState["review"]["setDeliveryReceipts"];
  readonly setShowAgentDiff: DocumentDetailState["review"]["setShowAgentDiff"];
  readonly onBatchRevisionReady: DocumentDetailState["review"]["onBatchRevisionReady"];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}

/**
 * Derives a referentially stable annotation context value from primitive doc identity fields
 * and memoized callbacks so body/version updates or unrelated detail state churn do not
 * invalidate every consumer of DocumentAnnotationUiProvider.
 */
export function useDocumentAnnotationProviderValue({
  annotationUi,
  doc,
  openDispatch,
  deliveryReceipts,
  setDeliveryReceipts,
  setShowAgentDiff,
  onBatchRevisionReady,
  t,
}: UseDocumentAnnotationProviderValueArgs): DocumentAnnotationUiState {
  const docId = doc?.id;
  const docSpaceId = doc?.spaceId;
  const docTitle = doc?.title;

  const onAskFromComment = useMemo(
    () =>
      docId && docSpaceId
        ? (comment: Parameters<NonNullable<DocumentAnnotationUiState["onAskFromComment"]>>[0]) => {
            const quote = comment.anchor?.quote ?? "";
            openDispatch({
              target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: docId },
              spaceId: docSpaceId,
              title: docTitle ?? "",
              selectionAnchor: { quote },
              excerpt: quote,
              defaultTitle: t("document.askPrefix", { quote: quote.slice(0, 60) }),
            });
          }
        : undefined,
    [docId, docSpaceId, docTitle, openDispatch, t],
  );

  return useMemo<DocumentAnnotationUiState>(
    () => ({
      ...annotationUi,
      deliveryReceipts,
      setDeliveryReceipts,
      setShowAgentDiff,
      onBatchRevisionReady,
      onAskFromComment,
    }),
    [
      annotationUi,
      deliveryReceipts,
      onAskFromComment,
      onBatchRevisionReady,
      setDeliveryReceipts,
      setShowAgentDiff,
    ],
  );
}
