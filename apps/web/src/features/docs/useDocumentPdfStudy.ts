import {
  parsePdfCitationUri,
  type CreatePdfAnnotationInput,
  type DocumentAsset,
  type DocumentId,
  type PdfAnnotation,
  type PdfRect,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { nullableIdQuery, usePendingCreateEntity } from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface UseDocumentPdfStudyOptions {
  readonly documentId?: DocumentId | undefined;
  readonly focusPage?: number | undefined;
  readonly focusAnnotationId?: string | undefined;
}

function findMatchingCitationAnnotation(
  annotations: readonly PdfAnnotation[] | undefined,
  page: number,
  targetRect?: PdfRect | null,
): PdfAnnotation | undefined {
  return annotations?.find(
    (ann) =>
      ann.page === page &&
      (!targetRect ||
        ann.rects.some((r) => Math.abs(r.x - targetRect.x) < 0.02 && Math.abs(r.y - targetRect.y) < 0.02)),
  );
}

function usePdfAssetActions({
  documentId,
  pdfAsset,
  onAnnotationCreated,
}: {
  readonly documentId?: DocumentId | undefined;
  readonly pdfAsset: DocumentAsset | null;
  readonly onAnnotationCreated: (page: number, annotationId: string) => void;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [distillingPdfPage, setDistillingPdfPage] = useState<number | null>(null);

  const fetchPdfBytes = useCallback(
    (assetIdToFetch: DocumentAsset["id"]) => client.pdf.fetchBytes(assetIdToFetch),
    [client],
  );

  const handleCreatePdfAnnotation = useCallback(
    async (input: CreatePdfAnnotationInput) => {
      if (!pdfAsset || !documentId) return;
      try {
        const res = await client.pdf.createAnnotation(pdfAsset.id, input);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId) }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
        ]);
        onAnnotationCreated(input.page, res.annotation.id);
        inkadeNotifier.success(t("pdfStudy.annotationAddedToast", { page: input.page }));
      } catch (err) {
        inkadeNotifier.error(t("pdfStudy.annotationAddFailedToast"), err);
        throw err;
      }
    },
    [client, documentId, onAnnotationCreated, pdfAsset, queryClient, t],
  );

  const handleDeletePdfAnnotation = useCallback(
    async (annotationId: string) => {
      if (!pdfAsset || !documentId) return;
      try {
        await client.pdf.deleteAnnotation(pdfAsset.id, annotationId);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId) }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
        ]);
        inkadeNotifier.success(t("pdfStudy.annotationRemovedToast"));
      } catch (err) {
        inkadeNotifier.error(t("pdfStudy.annotationDeleteFailedToast"), err);
        throw err;
      }
    },
    [client, documentId, pdfAsset, queryClient, t],
  );

  const handleDistillPdfPage = useCallback(
    async (page: number) => {
      if (!pdfAsset || !documentId) return;
      setDistillingPdfPage(page);
      try {
        await client.pdf.distillPage(pdfAsset.id, { page });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId) }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
        ]);
        inkadeNotifier.success(t("pdfStudy.distillSuccessToast", { page }));
      } catch (err) {
        inkadeNotifier.error(t("pdfStudy.distillFailedToast"), err);
      } finally {
        setDistillingPdfPage(null);
      }
    },
    [client, documentId, pdfAsset, queryClient, t],
  );

  return {
    distillingPdfPage,
    fetchPdfBytes,
    handleCreatePdfAnnotation,
    handleDeletePdfAnnotation,
    handleDistillPdfPage,
  };
}

export function useDocumentPdfStudy({
  documentId,
  focusPage,
  focusAnnotationId,
}: UseDocumentPdfStudyOptions) {
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const pendingCreate = usePendingCreateEntity(documentId);

  const pdfAssetQuery = useQuery<DocumentAsset | null>(
    nullableIdQuery<DocumentAsset | null, DocumentId>(
      pendingCreate ? undefined : documentId,
      inkadeQueryKeys.pdfAssetByDocumentPrefix(),
      "documentId is required",
      (docId) => ({
        queryKey: inkadeQueryKeys.pdfAssetByDocument(docId),
        queryFn: async () => (await client.pdf.getByDocument(docId)).asset,
      }),
      { staleTime: 30_000 },
    ),
  );
  const pdfAsset = pdfAssetQuery.data ?? null;
  const focusPageKey = `${documentId ?? ""}:${focusPage ?? ""}`;
  const focusAnnotationKey = `${documentId ?? ""}:${focusAnnotationId ?? ""}`;
  const [pageOverride, setPageOverride] = useState<{ readonly key: string; readonly value: number | null } | null>(null);
  const [annotationOverride, setAnnotationOverride] = useState<{ readonly key: string; readonly value: string | null } | null>(null);

  const handleAnnotationCreated = useCallback(
    (page: number, annotationId: string) => {
      setPageOverride({ key: focusPageKey, value: page });
      setAnnotationOverride({ key: focusAnnotationKey, value: annotationId });
    },
    [focusAnnotationKey, focusPageKey],
  );

  const actions = usePdfAssetActions({ documentId, pdfAsset, onAnnotationCreated: handleAnnotationCreated });

  const handleOpenPdfCitation = useCallback(
    (uri: string) => {
      const parsed = parsePdfCitationUri(uri);
      if (!parsed) return;
      if (parsed.docId === documentId) {
        setPageOverride({ key: focusPageKey, value: parsed.page });
        const matchingAnn = findMatchingCitationAnnotation(pdfAsset?.annotations, parsed.page, parsed.rect);
        if (matchingAnn) setAnnotationOverride({ key: focusAnnotationKey, value: matchingAnn.id });
        return;
      }
      navigation.openDocument(parsed.docId, { page: parsed.page });
    },
    [documentId, focusAnnotationKey, focusPageKey, navigation, pdfAsset?.annotations],
  );

  return {
    pdfAsset,
    activePdfPage: pageOverride?.key === focusPageKey ? pageOverride.value : (focusPage ?? null),
    activePdfAnnotationId: annotationOverride?.key === focusAnnotationKey ? annotationOverride.value : (focusAnnotationId ?? null),
    ...actions,
    handleOpenPdfCitation,
  };
}
