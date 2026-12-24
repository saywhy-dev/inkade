import { asSpaceId, QUICK_CAPTURE_DESTINATIONS, QUICK_CAPTURE_INTENTS, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { uploadQuickCaptureAttachment } from "../../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
import type { useAppNavigation } from "../../features/shell/navigation.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  formatAttachmentMarkdownLink,
  isImageAttachment,
  isPdfAttachment,
  type PendingComposerAttachment,
  type QuickCaptureFormValues,
  type ReadyComposerAttachment,
} from "./quick-capture-types.ts";
import { useAttachmentBindingRecovery } from "./use-attachment-binding-recovery.ts";

function withReuploadedAttachment(
  prev: readonly PendingComposerAttachment[],
  localId: string,
  uploaded: ReadyComposerAttachment,
): readonly PendingComposerAttachment[] {
  return prev.map((item) =>
    item.localId === localId
      ? {
          ...item,
          attachmentId: uploaded.attachmentId,
          filename: uploaded.filename,
          mimeType: uploaded.mimeType,
          byteSize: uploaded.byteSize,
          downloadUrl: uploaded.downloadUrl,
          status: "ready" as const,
          errorMessage: undefined,
        }
      : item,
  );
}

export interface UseQuickCaptureAttachmentsParams {
  readonly getValues: () => QuickCaptureFormValues;
  readonly insertMarkdownAtCursor: (snippet: string) => void;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly expandInFlightRef: React.MutableRefObject<boolean>;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly clearDraft?: (() => void) | undefined;
  readonly onClose: () => void;
}

function toReadyAttachment(item: PendingComposerAttachment): ReadyComposerAttachment | null {
  if (item.status !== "ready" || !item.attachmentId || !item.downloadUrl) return null;
  return {
    localId: item.localId,
    attachmentId: item.attachmentId,
    filename: item.filename,
    mimeType: item.mimeType,
    byteSize: item.byteSize,
    downloadUrl: item.downloadUrl,
    insertedInline: item.insertedInline,
  };
}

function useAttachmentUploadHandlers(params: {
  readonly fileMapRef: React.MutableRefObject<Map<string, File>>;
  readonly seqRef: React.MutableRefObject<number>;
  readonly uploadEpochRef: React.MutableRefObject<number>;
  readonly updateItems: (
    updater: (prev: readonly PendingComposerAttachment[]) => readonly PendingComposerAttachment[],
  ) => void;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const { fileMapRef, seqRef, uploadEpochRef, updateItems } = params;

  const markReady = useCallback(
    (localId: string, uploaded: Awaited<ReturnType<typeof uploadQuickCaptureAttachment>>) => {
      updateItems((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? {
                ...item,
                attachmentId: uploaded.attachment.id,
                filename: uploaded.attachment.filename,
                mimeType: uploaded.attachment.mimeType,
                byteSize: uploaded.attachment.byteSize,
                downloadUrl: uploaded.downloadUrl,
                status: "ready",
              }
            : item,
        ),
      );
    },
    [updateItems],
  );

  const markError = useCallback(
    (localId: string, err: unknown) => {
      const message = err instanceof Error ? err.message : t("common.unknownError");
      updateItems((prev) =>
        prev.map((item) => (item.localId === localId ? { ...item, status: "error", errorMessage: message } : item)),
      );
    },
    [t, updateItems],
  );

  const stageFilePlaceholder = useCallback(
    (file: File, insertedInline: boolean): PendingComposerAttachment => {
      seqRef.current += 1;
      const localId = `qc_att_${Date.now().toString(36)}_${seqRef.current}`;
      fileMapRef.current.set(localId, file);
      return {
        localId,
        filename: file.name || `attachment-${seqRef.current}`,
        mimeType: file.type || "application/octet-stream",
        byteSize: file.size,
        status: "uploading",
        insertedInline,
      };
    },
    [fileMapRef, seqRef],
  );

  const uploadFiles = useCallback(
    async (files: readonly File[]): Promise<void> => {
      if (files.length === 0) return;
      const startedEpoch = uploadEpochRef.current;
      const batch = files.map((file) => ({ file, placeholder: stageFilePlaceholder(file, false) }));
      updateItems((prev) => [...prev, ...batch.map((entry) => entry.placeholder)]);
      await Promise.all(
        batch.map(async (entry) => {
          try {
            const uploaded = await uploadQuickCaptureAttachment(client, entry.file);
            if (uploadEpochRef.current !== startedEpoch) return;
            markReady(entry.placeholder.localId, uploaded);
          } catch (err) {
            if (uploadEpochRef.current !== startedEpoch) return;
            markError(entry.placeholder.localId, err);
            inkadeNotifier.error(t("dialogs.imageUploadFailed"), err);
          }
        }),
      );
    },
    [client, markError, markReady, stageFilePlaceholder, t, updateItems, uploadEpochRef],
  );

  const handleComposerUploadFile = useCallback(
    async (file: File): Promise<{ readonly url: string; readonly filename: string }> => {
      const startedEpoch = uploadEpochRef.current;
      const placeholder = stageFilePlaceholder(file, true);
      updateItems((prev) => [...prev, placeholder]);
      try {
        const uploaded = await uploadQuickCaptureAttachment(client, file);
        if (uploadEpochRef.current === startedEpoch) {
          markReady(placeholder.localId, uploaded);
        }
        return { url: uploaded.downloadUrl, filename: uploaded.attachment.filename };
      } catch (err) {
        if (uploadEpochRef.current === startedEpoch) {
          markError(placeholder.localId, err);
        }
        throw err;
      }
    },
    [client, markError, markReady, stageFilePlaceholder, updateItems, uploadEpochRef],
  );

  return { uploadFiles, handleComposerUploadFile };
}

function useSinglePdfStudyImport(params: {
  readonly singlePdfCandidate: ReadyComposerAttachment | null;
  readonly fileMapRef: React.RefObject<Map<string, File>>;
  readonly getValues: () => QuickCaptureFormValues;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly expandInFlightRef: React.MutableRefObject<boolean>;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly onClose: () => void;
  readonly clearAttachments: () => void;
  readonly clearDraft?: (() => void) | undefined;
}) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [importingPdf, setImportingPdf] = useState(false);
  const {
    singlePdfCandidate, fileMapRef, getValues, defaultInboxSpaceId,
    defaultWritableSpaceId, expandInFlightRef, navigation, onClose, clearAttachments, clearDraft,
  } = params;

  const importSinglePdfAsStudy = useCallback(async (): Promise<void> => {
    if (!singlePdfCandidate || importingPdf) return;
    const file = fileMapRef.current.get(singlePdfCandidate.localId);
    if (!file) return;
    const values = getValues();
    let targetSpaceId = defaultWritableSpaceId;
    if (values.intent === QUICK_CAPTURE_INTENTS.byKey.Note && values.destination === QUICK_CAPTURE_DESTINATIONS.byKey.Inbox) targetSpaceId = defaultInboxSpaceId;
    else if (values.spaceId.trim()) targetSpaceId = asSpaceId(values.spaceId.trim());
    setImportingPdf(true);
    try {
      const res = await client.pdf.upload({ file, filename: singlePdfCandidate.filename, spaceId: targetSpaceId });
      await Promise.all([
        ...inkadeInvalidations.documentChanged(queryClient, { documentId: res.document.id, kind: res.document.kind }),
        ...inkadeInvalidations.pdfAssetChanged(queryClient, { assetId: res.asset.id, documentId: res.document.id }),
      ]);
      if (clearDraft) clearDraft();
      else clearQuickCaptureDraft();
      clearAttachments();
      if (res.asset.pageCount === 0) {
        inkadeNotifier.success(t("pdfStudy.uploadPdfProcessingToast"));
      } else {
        inkadeNotifier.success(t("pdfStudy.uploadPdfSuccessToast", { pages: res.asset.pageCount }));
      }
      expandInFlightRef.current = true;
      onClose();
      navigation.openDocument(res.document.id);
    } catch (err) {
      inkadeNotifier.error(t("pdfStudy.uploadPdfFailedToast"), err);
    } finally {
      setImportingPdf(false);
    }
  }, [clearAttachments, clearDraft, client, defaultInboxSpaceId, defaultWritableSpaceId, expandInFlightRef, fileMapRef, getValues, importingPdf, navigation, onClose, queryClient, singlePdfCandidate, t]);

  return { importingPdf, importSinglePdfAsStudy };
}

/**
 * Owns universal attachment upload, tray lifecycle, inline Markdown insertion,
 * atomic document binding on submit, and single-PDF study workspace import.
 */
export function useQuickCaptureAttachments(params: UseQuickCaptureAttachmentsParams) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const [items, setItems] = useState<readonly PendingComposerAttachment[]>([]);
  const itemsRef = useRef<readonly PendingComposerAttachment[]>(items);
  const fileMapRef = useRef<Map<string, File>>(new Map());
  const seqRef = useRef(0);
  const uploadEpochRef = useRef(0);

  const updateItems = useCallback(
    (updater: (prev: readonly PendingComposerAttachment[]) => readonly PendingComposerAttachment[]) => {
      setItems((prev) => {
        const next = updater(prev);
        itemsRef.current = next;
        return next;
      });
    },
    [],
  );

  const { uploadFiles, handleComposerUploadFile } = useAttachmentUploadHandlers({ fileMapRef, seqRef, uploadEpochRef, updateItems });

  const { removePendingFailure, ...binding } = useAttachmentBindingRecovery({
    client,
    syncEngine: syncCtx?.engine ?? null,
    replicaStore: syncCtx?.replicaStore ?? null,
    queryClient,
    getReadyAttachments: () => itemsRef.current.map(toReadyAttachment).filter((item): item is ReadyComposerAttachment => item !== null),
    getOriginalFile: (localId) => fileMapRef.current.get(localId) ?? null,
    onItemReuploaded: (localId, uploaded) =>
      updateItems((prev) => withReuploadedAttachment(prev, localId, uploaded)),
    onMissingOriginals: (localIds) => {
      const missing = new Set(localIds);
      fileMapRef.current = new Map([...fileMapRef.current].filter(([localId]) => !missing.has(localId)));
      updateItems((prev) => prev.filter((item) => !missing.has(item.localId)));
    },
    onRecovered: () => {
      if (params.clearDraft) params.clearDraft();
      else clearQuickCaptureDraft();
      clearAttachments();
      params.onClose();
    },
  });

  const removeAttachment = useCallback((localId: string): void => {
    fileMapRef.current.delete(localId);
    updateItems((prev) => prev.filter((item) => item.localId !== localId));
    removePendingFailure(localId);
  }, [removePendingFailure, updateItems]);

  const insertAttachmentInline = useCallback((localId: string): void => {
    const target = itemsRef.current.find((item) => item.localId === localId);
    const ready = target ? toReadyAttachment(target) : null;
    if (!ready) return;
    params.insertMarkdownAtCursor(
      formatAttachmentMarkdownLink({ filename: ready.filename, downloadUrl: ready.downloadUrl, mimeType: ready.mimeType }),
    );
    updateItems((prev) => prev.map((item) => (item.localId === localId ? { ...item, insertedInline: true } : item)));
    if (isImageAttachment(ready.mimeType, ready.filename)) inkadeNotifier.success(t("dialogs.imageUploaded"));
  }, [params, t, updateItems]);

  const clearAttachments = useCallback((): void => {
    uploadEpochRef.current += 1;
    fileMapRef.current.clear();
    itemsRef.current = [];
    setItems([]);
    binding.clearRecovery();
  }, [binding]);

  const getReadyAttachments = useCallback(
    (): readonly ReadyComposerAttachment[] =>
      itemsRef.current.map(toReadyAttachment).filter((item): item is ReadyComposerAttachment => item !== null),
    [],
  );

  const uploading = useMemo(() => items.some((item) => item.status === "uploading"), [items]);
  const singlePdfCandidate = useMemo<ReadyComposerAttachment | null>(() => {
    if (items.length !== 1 || !items[0]) return null;
    const ready = toReadyAttachment(items[0]);
    if (!ready || !isPdfAttachment(ready.mimeType, ready.filename)) return null;
    return fileMapRef.current.has(ready.localId) ? ready : null;
  }, [items]);

  const { importingPdf, importSinglePdfAsStudy } = useSinglePdfStudyImport({
    singlePdfCandidate,
    fileMapRef,
    getValues: params.getValues,
    defaultInboxSpaceId: params.defaultInboxSpaceId,
    defaultWritableSpaceId: params.defaultWritableSpaceId,
    expandInFlightRef: params.expandInFlightRef,
    navigation: params.navigation,
    onClose: params.onClose,
    clearAttachments,
    clearDraft: params.clearDraft,
  });

  return {
    items,
    uploading,
    singlePdfCandidate,
    importingPdf,
    ...binding,
    uploadFiles,
    handleComposerUploadFile,
    removeAttachment,
    insertAttachmentInline,
    clearAttachments,
    getReadyAttachments,
    importSinglePdfAsStudy,
  };
}
