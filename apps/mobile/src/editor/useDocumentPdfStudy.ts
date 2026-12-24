import type {
  CreatePdfAnnotationInput,
  DocumentAsset,
  DocumentId,
  HighlightColor,
  PdfAnnotation,
  PdfDistillPageResult,
  PdfRect,
} from "@inkade/core";
import type { MobilePdfStudyView } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";
import { MOBILE_PDF_STUDY_VIEWS } from "@inkade/core/pure";

const MIN_PDF_ZOOM = 0.75;
const MAX_PDF_ZOOM = 2.0;
const PDF_ZOOM_STEP = 0.25;

type PdfMutationState =
  | { readonly kind: "idle" }
  | { readonly kind: "creating_annotation" }
  | { readonly kind: "deleting_annotation"; readonly annotationId: string }
  | { readonly kind: "distilling"; readonly page: number };

const DEFAULT_HIGHLIGHT_RECT: PdfRect = {
  x: 0.08,
  y: 0.14,
  width: 0.84,
  height: 0.05,
};

export interface UseDocumentPdfStudyParams {
  readonly documentId: DocumentId | undefined;
  readonly isConnected: boolean;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly initialPage?: number | undefined;
}

export interface DocumentPdfStudyState {
  readonly asset: DocumentAsset | null;
  readonly hasAsset: boolean;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly activeView: MobilePdfStudyView;
  readonly currentPage: number;
  readonly pageCount: number;
  readonly zoomScale: number;
  readonly canPrevPage: boolean;
  readonly canNextPage: boolean;
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
  readonly pageAnnotations: readonly PdfAnnotation[];
  readonly currentPageText: string;
  readonly creatingAnnotation: boolean;
  readonly deletingAnnotationId: string | null;
  readonly distillingPage: number | null;
  readonly distillErrorPage: number | null;
  readonly setActiveView: (next: MobilePdfStudyView) => void;
  readonly setPage: (page: number) => void;
  readonly prevPage: () => void;
  readonly nextPage: () => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly createHighlight: (input: {
    readonly quote: string;
    readonly color: HighlightColor;
    readonly rects?: readonly PdfRect[] | undefined;
  }) => Promise<boolean>;
  readonly deleteHighlight: (annotationId: string) => Promise<boolean>;
  readonly distillCurrentPage: () => Promise<PdfDistillPageResult | null>;
  readonly refetchAsset: () => void;
}

/**
 * Coordinates Single-Screen PDF Study state (`client.pdf.getByDocument`, page/zoom controls,
 * 4-color highlight annotations, and per-page AI distillation) with zero pdf.worker dependency.
 */
export function useDocumentPdfStudy({
  documentId,
  isConnected,
  canvasRef,
  initialPage,
}: UseDocumentPdfStudyParams): DocumentPdfStudyState {
  const { t } = useInkadeTranslation();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const normalizedInitialPage =
    typeof initialPage === "number" && Number.isFinite(initialPage) && initialPage >= 1
      ? Math.round(initialPage)
      : undefined;

  const [activeView, setActiveViewState] = useState<MobilePdfStudyView>(
    normalizedInitialPage ? "pdf" : "outline",
  );
  const [currentPage, setCurrentPage] = useState(normalizedInitialPage ?? 1);
  const [zoomScale, setZoomScale] = useState(1);
  const [mutationState, setMutationState] = useState<PdfMutationState>({ kind: "idle" });
  const [distillErrorPage, setDistillErrorPage] = useState<number | null>(null);
  const warnedOutOfRangePageKeyRef = useRef<string | null>(null);
  const requestEpochRef = useRef(0);
  const creatingAnnotation = mutationState.kind === "creating_annotation";
  const deletingAnnotationId =
    mutationState.kind === "deleting_annotation" ? mutationState.annotationId : null;
  const distillingPage = mutationState.kind === "distilling" ? mutationState.page : null;

  useEffect(() => {
    requestEpochRef.current += 1;
    setActiveViewState(normalizedInitialPage ? "pdf" : "outline");
    setCurrentPage(normalizedInitialPage ?? 1);
    setZoomScale(1);
    setMutationState({ kind: "idle" });
    setDistillErrorPage(null);
    return () => {
      requestEpochRef.current += 1;
    };
  }, [documentId, normalizedInitialPage]);

  const assetQuery = useQuery({
    queryKey: documentId
      ? inkadeQueryKeys.pdfAssetByDocument(documentId)
      : [...inkadeQueryKeys.pdfAssetByDocumentPrefix(), null],
    enabled: Boolean(documentId) && isConnected && Boolean(sdkCtx?.client),
    queryFn: async (): Promise<DocumentAsset | null> => {
      if (!documentId || !sdkCtx?.client) return null;
      const res = await sdkCtx.client.pdf.getByDocument(documentId);
      return res.asset ?? null;
    },
  });

  const asset = assetQuery.data ?? null;
  const hasAsset = asset !== null;
  const pageCount = Math.max(1, asset?.pageCount ?? 1);
  const clampedPage = Math.max(1, Math.min(currentPage, pageCount));

  useEffect(() => {
    if (!documentId || !asset || !normalizedInitialPage || asset.pageCount <= 0) return;
    if (normalizedInitialPage <= asset.pageCount) return;
    const key = `${documentId}:${normalizedInitialPage}`;
    if (warnedOutOfRangePageKeyRef.current === key) return;
    warnedOutOfRangePageKeyRef.current = key;
    showToast({
      message: t("mobile.doc.anchorPageOutOfRangeToast", { page: asset.pageCount }),
      tone: "warning",
    });
  }, [asset, documentId, normalizedInitialPage, showToast, t]);

  const setActiveView = useCallback(
    (next: MobilePdfStudyView): void => {
      void triggerSelectionHaptic(hapticsEnabled);
      setActiveViewState(next);
      canvasRef.current?.setPdfStudyView(next, clampedPage);
    },
    [canvasRef, clampedPage, hapticsEnabled],
  );

  const setPage = useCallback(
    (page: number): void => {
      const next = Math.max(1, Math.min(pageCount, Math.round(page)));
      setCurrentPage(next);
      if (activeView === MOBILE_PDF_STUDY_VIEWS.byKey.Pdf) {
        canvasRef.current?.setPdfStudyView("pdf", next);
      }
    },
    [activeView, canvasRef, pageCount],
  );

  const prevPage = useCallback(() => setPage(clampedPage - 1), [clampedPage, setPage]);
  const nextPage = useCallback(() => setPage(clampedPage + 1), [clampedPage, setPage]);

  const zoomIn = useCallback(() => {
    setZoomScale((prev) =>
      Math.min(MAX_PDF_ZOOM, Math.round((prev + PDF_ZOOM_STEP) * 100) / 100),
    );
  }, []);

  const zoomOut = useCallback(() => {
    setZoomScale((prev) =>
      Math.max(MIN_PDF_ZOOM, Math.round((prev - PDF_ZOOM_STEP) * 100) / 100),
    );
  }, []);

  const invalidatePdfAndOutline = useCallback(async () => {
    if (!documentId) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.pdfAssetByDocument(documentId) }),
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
    ]).catch(() => {
      /* Best-effort cache invalidation after PDF mutation. */
    });
  }, [documentId, queryClient]);

  const createHighlight = useCallback(
    async (input: {
      readonly quote: string;
      readonly color: HighlightColor;
      readonly rects?: readonly PdfRect[] | undefined;
    }): Promise<boolean> => {
      const client = sdkCtx?.client;
      const cleanQuote = input.quote.trim();
      if (!client || !asset || !documentId || !cleanQuote || mutationState.kind !== "idle") {
        return false;
      }
      const epoch = requestEpochRef.current;
      setMutationState({ kind: "creating_annotation" });
      try {
        const payload: CreatePdfAnnotationInput = {
          page: clampedPage,
          rects: input.rects && input.rects.length > 0 ? [...input.rects] : [DEFAULT_HIGHLIGHT_RECT],
          quote: cleanQuote,
          color: input.color,
          createCompanionNode: true,
        };
        await client.pdf.createAnnotation(asset.id, payload);
        if (epoch !== requestEpochRef.current) return false;
        await invalidatePdfAndOutline();
        if (epoch !== requestEpochRef.current) return false;
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.pdf.highlightSaved"), tone: "success" });
        return true;
      } catch {
        if (epoch !== requestEpochRef.current) return false;
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.pdf.highlightFailed"), tone: "error" });
        return false;
      } finally {
        if (epoch === requestEpochRef.current) {
          setMutationState((prev) => (prev.kind === "creating_annotation" ? { kind: "idle" } : prev));
        }
      }
    },
    [asset, clampedPage, documentId, hapticsEnabled, invalidatePdfAndOutline, mutationState.kind, sdkCtx?.client, showToast, t],
  );

  const deleteHighlight = useCallback(
    async (annotationId: string): Promise<boolean> => {
      const client = sdkCtx?.client;
      if (!client || !asset || !documentId || mutationState.kind !== "idle") return false;
      const epoch = requestEpochRef.current;
      setMutationState({ kind: "deleting_annotation", annotationId });
      try {
        await client.pdf.deleteAnnotation(asset.id, annotationId);
        if (epoch !== requestEpochRef.current) return false;
        await invalidatePdfAndOutline();
        if (epoch !== requestEpochRef.current) return false;
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        return true;
      } catch {
        if (epoch !== requestEpochRef.current) return false;
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.pdf.highlightFailed"), tone: "error" });
        return false;
      } finally {
        if (epoch === requestEpochRef.current) {
          setMutationState((prev) =>
            prev.kind === "deleting_annotation" && prev.annotationId === annotationId
              ? { kind: "idle" }
              : prev,
          );
        }
      }
    },
    [asset, documentId, hapticsEnabled, invalidatePdfAndOutline, mutationState.kind, sdkCtx?.client, showToast, t],
  );

  const distillCurrentPage = useCallback(async (): Promise<PdfDistillPageResult | null> => {
    const client = sdkCtx?.client;
    if (!client || !asset || !documentId || mutationState.kind !== "idle") return null;
    const epoch = requestEpochRef.current;
    const targetPage = clampedPage;
    setDistillErrorPage(null);
    setMutationState({ kind: "distilling", page: targetPage });
    try {
      const result = await client.pdf.distillPage(asset.id, { page: targetPage });
      if (epoch !== requestEpochRef.current) return null;
      await invalidatePdfAndOutline();
      if (epoch !== requestEpochRef.current) return null;
      setDistillErrorPage(null);
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.pdf.distillSuccess"), tone: "success" });
      return result;
    } catch {
      if (epoch !== requestEpochRef.current) return null;
      setDistillErrorPage(targetPage);
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.pdf.distillFailed"), tone: "error" });
      return null;
    } finally {
      if (epoch === requestEpochRef.current) {
        setMutationState((prev) =>
          prev.kind === "distilling" && prev.page === targetPage ? { kind: "idle" } : prev,
        );
      }
    }
  }, [asset, clampedPage, documentId, hapticsEnabled, invalidatePdfAndOutline, mutationState.kind, sdkCtx?.client, showToast, t]);

  const pageAnnotations = useMemo(
    () => (asset?.annotations ?? []).filter((ann) => ann.page === clampedPage),
    [asset?.annotations, clampedPage],
  );

  const currentPageText = useMemo(() => {
    const matched = asset?.extractedPages?.find((p) => p.page === clampedPage);
    return matched?.text ?? "";
  }, [asset?.extractedPages, clampedPage]);

  return {
    asset,
    hasAsset,
    isLoading: assetQuery.isLoading,
    isError: assetQuery.isError,
    activeView,
    currentPage: clampedPage,
    pageCount,
    zoomScale,
    canPrevPage: clampedPage > 1,
    canNextPage: clampedPage < pageCount,
    canZoomIn: zoomScale < MAX_PDF_ZOOM,
    canZoomOut: zoomScale > MIN_PDF_ZOOM,
    pageAnnotations,
    currentPageText,
    creatingAnnotation,
    deletingAnnotationId,
    distillingPage,
    distillErrorPage,
    setActiveView,
    setPage,
    prevPage,
    nextPage,
    zoomIn,
    zoomOut,
    createHighlight,
    deleteHighlight,
    distillCurrentPage,
    refetchAsset: () => {
      void assetQuery.refetch();
    },
  };
}
