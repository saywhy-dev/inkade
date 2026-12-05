import { parsePdfCitationUri, type CreatePdfAnnotationInput, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface UseDocumentPdfStudyOptions {
  readonly documentId?: DocumentId | undefined;
  readonly focusPage?: number | undefined;
  readonly focusAnnotationId?: string | undefined;
}

export function useDocumentPdfStudy({
  documentId,
  focusPage,
  focusAnnotationId,
}: UseDocumentPdfStudyOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();

  const pdfAssetQuery = useQuery({
    queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId ?? ("__none__" as DocumentId)),
    queryFn: async () => {
      if (!documentId) return null;
      const res = await client.pdf.getByDocument(documentId);
      return res.asset;
    },
    enabled: Boolean(documentId),
    staleTime: 30_000,
  });
  const pdfAsset = pdfAssetQuery.data ?? null;
  const [activePdfPage, setActivePdfPage] = useState<number | null>(focusPage ?? null);
  const [activePdfAnnotationId, setActivePdfAnnotationId] = useState<string | null>(
    focusAnnotationId ?? null,
  );
  const [distillingPdfPage, setDistillingPdfPage] = useState<number | null>(null);

  useEffect(() => {
    if (focusPage) setActivePdfPage(focusPage);
  }, [focusPage]);

  useEffect(() => {
    if (focusAnnotationId) setActivePdfAnnotationId(focusAnnotationId);
  }, [focusAnnotationId]);

  const fetchPdfBytes = useCallback(
    (assetIdToFetch: NonNullable<typeof pdfAsset>["id"]) => client.pdf.fetchBytes(assetIdToFetch),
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
        setActivePdfPage(input.page);
        setActivePdfAnnotationId(res.annotation.id);
        inkadeNotifier.success(t("pdfStudy.annotationAddedToast", { page: input.page }));
      } catch (err) {
        inkadeNotifier.error(t("pdfStudy.annotationAddFailedToast"), err);
      }
    },
    [client, documentId, pdfAsset, queryClient, t],
  );

  const handleDeletePdfAnnotation = useCallback(
    async (annotationId: string) => {
      if (!pdfAsset || !documentId) return;
      try {
        await client.pdf.deleteAnnotation(pdfAsset.id, annotationId);
        await queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId),
        });
        inkadeNotifier.success(t("pdfStudy.annotationRemovedToast"));
      } catch (err) {
        inkadeNotifier.error(t("pdfStudy.annotationAddFailedToast"), err);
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

  const handleOpenPdfCitation = useCallback(
    (uri: string) => {
      const parsed = parsePdfCitationUri(uri);
      if (!parsed) return;
      if (parsed.docId === documentId) {
        setActivePdfPage(parsed.page);
        const targetRect = parsed.rect;
        const matchingAnn = pdfAsset?.annotations.find(
          (ann) =>
            ann.page === parsed.page &&
            (!targetRect ||
              ann.rects.some(
                (r) =>
                  Math.abs(r.x - targetRect.x) < 0.02 && Math.abs(r.y - targetRect.y) < 0.02,
              )),
        );
        if (matchingAnn) {
          setActivePdfAnnotationId(matchingAnn.id);
        }
        return;
      }
      navigation.openDocument(parsed.docId, { page: parsed.page });
    },
    [documentId, navigation, pdfAsset?.annotations],
  );

  return {
    pdfAsset,
    activePdfPage,
    activePdfAnnotationId,
    distillingPdfPage,
    fetchPdfBytes,
    handleCreatePdfAnnotation,
    handleDeletePdfAnnotation,
    handleDistillPdfPage,
    handleOpenPdfCitation,
  };
}
