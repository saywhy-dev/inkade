import {
  asDocumentId,
  type DocumentId,
  type DocumentRecord,
  type ParsedOutlineBatchOperation,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useLocalFirstOutlineBatch,
  useLocalFirstSaveDocumentContent,
} from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent, SyncEngineState } from "@inkade/sync-engine";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { useOptionalMobileObjectReplicaController } from "../providers/MobileSdkSyncProvider.tsx";
import { useAppStore } from "../store/app-store.ts";
import {
  clearCrashDraft,
  findRecoverableCrashDraft,
  type MobileCrashDraft,
} from "./crash-drafts.ts";
import {
  resolveDocumentHeaderSyncStatus,
  toMobileCanvasDocumentUpdateMessage,
} from "./editor-canvas-mappers.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";
import {
  useCrashDraftPersistence,
  type PendingCrashDraftSnapshot,
} from "./useCrashDraftPersistence.ts";

export interface UseDocumentSaveLifecycleParams {
  readonly documentId: DocumentId | undefined;
  readonly document: DocumentRecord | undefined;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly latestDraftMarkdownRef: React.MutableRefObject<string | null>;
  readonly isOnline: boolean;
  readonly syncState: SyncEngineState | null;
  readonly rebaseAppliedRef?: React.MutableRefObject<((event: ActiveEditorRebaseEvent) => void) | null> | undefined;
}

function useDocumentRecoveryActions(args: {
  readonly document: DocumentRecord | undefined;
  readonly recoverableDraft: MobileCrashDraft | null;
  readonly setRecoverableDraft: React.Dispatch<React.SetStateAction<MobileCrashDraft | null>>;
  readonly setIsDirty: (dirty: boolean) => void;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly latestDraftMarkdownRef: React.MutableRefObject<string | null>;
  readonly latestBaseVersionRef: React.MutableRefObject<number>;
  readonly cancelPendingCrashDraft: () => void;
  readonly handleSaveMarkdown: (payload: {
    readonly documentId: string;
    readonly markdown: string;
    readonly expectedVersion: number;
  }) => void;
}) {
  const {
    document,
    recoverableDraft,
    setRecoverableDraft,
    setIsDirty,
    canvasRef,
    latestDraftMarkdownRef,
    latestBaseVersionRef,
    cancelPendingCrashDraft,
    handleSaveMarkdown,
  } = args;
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const handleRestoreCrashDraft = useCallback((): void => {
    if (!document || !recoverableDraft) return;
    const restoredMarkdown = recoverableDraft.markdown;
    const restoredDoc: DocumentRecord = { ...document, contentMarkdown: restoredMarkdown };
    latestDraftMarkdownRef.current = restoredMarkdown;
    setRecoverableDraft(null);
    canvasRef.current?.sendMessage(toMobileCanvasDocumentUpdateMessage({ document: restoredDoc }));
    handleSaveMarkdown({
      documentId: document.id,
      markdown: restoredMarkdown,
      expectedVersion: document.version,
    });
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("document.starterOfflineDraftRestored"), tone: "success" });
  }, [
    canvasRef,
    document,
    handleSaveMarkdown,
    hapticsEnabled,
    latestDraftMarkdownRef,
    recoverableDraft,
    setRecoverableDraft,
    showToast,
    t,
  ]);

  const handleDiscardCrashDraft = useCallback((): void => {
    if (document) clearCrashDraft(document.id);
    cancelPendingCrashDraft();
    setRecoverableDraft(null);
  }, [cancelPendingCrashDraft, document, setRecoverableDraft]);

  const handleRebaseApplied = useCallback(
    (event: ActiveEditorRebaseEvent): void => {
      latestDraftMarkdownRef.current = event.mergedContentMarkdown;
      latestBaseVersionRef.current = event.mergedVersion;
      cancelPendingCrashDraft();
      setIsDirty(false);
      setRecoverableDraft(null);
    },
    [cancelPendingCrashDraft, latestBaseVersionRef, latestDraftMarkdownRef, setIsDirty, setRecoverableDraft],
  );

  const handleRevisionRestored = useCallback(
    (restored: DocumentRecord): void => {
      latestDraftMarkdownRef.current = restored.contentMarkdown;
      latestBaseVersionRef.current = restored.version;
      cancelPendingCrashDraft();
      clearCrashDraft(restored.id);
      setIsDirty(false);
      setRecoverableDraft(null);
      canvasRef.current?.sendMessage(toMobileCanvasDocumentUpdateMessage({ document: restored }));
    },
    [cancelPendingCrashDraft, canvasRef, latestBaseVersionRef, latestDraftMarkdownRef, setIsDirty, setRecoverableDraft],
  );

  return {
    handleRestoreCrashDraft,
    handleDiscardCrashDraft,
    handleRebaseApplied,
    handleRevisionRestored,
  };
}

function useDocumentSaveMutations(args: {
  readonly document: DocumentRecord | undefined;
  readonly isDirty: boolean;
  readonly setIsDirty: (dirty: boolean) => void;
  readonly isOnline: boolean;
  readonly syncState: SyncEngineState | null;
  readonly latestDraftMarkdownRef: React.MutableRefObject<string | null>;
  readonly latestBaseVersionRef: React.MutableRefObject<number>;
  readonly scheduleCrashDraftSave: (snapshot: PendingCrashDraftSnapshot) => void;
  readonly cancelPendingCrashDraft: () => void;
}) {
  const {
    document,
    isDirty,
    setIsDirty,
    isOnline,
    syncState,
    latestDraftMarkdownRef,
    latestBaseVersionRef,
    scheduleCrashDraftSave,
    cancelPendingCrashDraft,
  } = args;
  const { t } = useInkadeTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const replicaController = useOptionalMobileObjectReplicaController();

  const saveContentMutation = useLocalFirstSaveDocumentContent({
    onError: () => showToast({ message: t("document.saveFailed"), tone: "error" }),
  });
  const outlineBatchMutation = useLocalFirstOutlineBatch({
    onError: () => showToast({ message: t("document.saveFailed"), tone: "error" }),
  });

  const handleSaveMarkdown = useCallback(
    (payload: {
      readonly documentId: string;
      readonly markdown: string;
      readonly expectedVersion: number;
    }): void => {
      latestDraftMarkdownRef.current = payload.markdown;
      latestBaseVersionRef.current = payload.expectedVersion;
      replicaController?.applyPendingOverlay("document", payload.documentId, {
        contentMarkdown: payload.markdown,
      });
      scheduleCrashDraftSave({
        docId: payload.documentId,
        baseVersion: payload.expectedVersion,
        markdown: payload.markdown,
      });
      saveContentMutation.mutate(
        {
          documentId: asDocumentId(payload.documentId),
          contentMarkdown: payload.markdown,
          baseVersion: payload.expectedVersion,
          immediate: true,
        },
        {
          onSuccess: () => {
            replicaController?.clearPendingOverlay("document", payload.documentId);
            if (latestDraftMarkdownRef.current === payload.markdown) {
              cancelPendingCrashDraft();
              clearCrashDraft(payload.documentId);
              setIsDirty(false);
            }
          },
        },
      );
    },
    [
      cancelPendingCrashDraft,
      latestBaseVersionRef,
      latestDraftMarkdownRef,
      replicaController,
      saveContentMutation,
      scheduleCrashDraftSave,
      setIsDirty,
    ],
  );

  const handleOutlineBatch = useCallback(
    (payload: {
      readonly documentId: string;
      readonly operations: readonly ParsedOutlineBatchOperation[];
    }): void => {
      if (payload.operations.length === 0) return;
      outlineBatchMutation.mutate({
        documentId: asDocumentId(payload.documentId),
        ...(document?.dailyDate ? { dailyDate: document.dailyDate } : {}),
        operations: payload.operations,
      });
    },
    [document?.dailyDate, outlineBatchMutation],
  );

  const headerSync = useMemo(
    () =>
      resolveDocumentHeaderSyncStatus({
        isDirty,
        isSaving: saveContentMutation.isPending || outlineBatchMutation.isPending,
        isOnline,
        syncPhase: syncState?.phase,
        conflictCount: syncState?.conflictCount,
        pendingCount: syncState?.pendingCount,
      }),
    [
      isDirty,
      isOnline,
      outlineBatchMutation.isPending,
      saveContentMutation.isPending,
      syncState?.conflictCount,
      syncState?.pendingCount,
      syncState?.phase,
    ],
  );

  return { handleSaveMarkdown, handleOutlineBatch, headerSync };
}

/**
 * Manages document content saves, outline batch saves, SQLite crash-draft persistence & recovery,
 * and header sync status derivation.
 */
export function useDocumentSaveLifecycle({
  documentId,
  document,
  canvasRef,
  latestDraftMarkdownRef,
  isOnline,
  syncState,
  rebaseAppliedRef,
}: UseDocumentSaveLifecycleParams) {
  const [isDirty, setIsDirtyState] = useState(false);
  const [recoverableDraft, setRecoverableDraft] = useState<MobileCrashDraft | null>(null);
  const isDirtyRef = useRef(false);
  const latestBaseVersionRef = useRef(document?.version ?? 1);
  const checkedDraftDocIdRef = useRef<string | null>(null);

  const setIsDirty = useCallback((dirty: boolean): void => {
    isDirtyRef.current = dirty;
    setIsDirtyState(dirty);
  }, []);

  const { scheduleCrashDraftSave, cancelPendingCrashDraft } = useCrashDraftPersistence(
    document,
    isDirtyRef,
    latestDraftMarkdownRef,
    latestBaseVersionRef,
    canvasRef,
  );

  useEffect(() => {
    isDirtyRef.current = false;
    setIsDirtyState(false);
    setRecoverableDraft(null);
    checkedDraftDocIdRef.current = null;
    latestDraftMarkdownRef.current = null;
    cancelPendingCrashDraft();
  }, [cancelPendingCrashDraft, documentId, latestDraftMarkdownRef]);

  useEffect(() => {
    if (!document) return;
    if (!isDirtyRef.current) {
      latestDraftMarkdownRef.current = document.contentMarkdown;
      latestBaseVersionRef.current = document.version;
    }
    if (checkedDraftDocIdRef.current === document.id) return;
    checkedDraftDocIdRef.current = document.id;
    const found = findRecoverableCrashDraft(document);
    if (found) setRecoverableDraft(found);
  }, [document, latestDraftMarkdownRef]);

  const { handleSaveMarkdown, handleOutlineBatch, headerSync } = useDocumentSaveMutations({
    document,
    isDirty,
    setIsDirty,
    isOnline,
    syncState,
    latestDraftMarkdownRef,
    latestBaseVersionRef,
    scheduleCrashDraftSave,
    cancelPendingCrashDraft,
  });

  const recovery = useDocumentRecoveryActions({
    document,
    recoverableDraft,
    setRecoverableDraft,
    setIsDirty,
    canvasRef,
    latestDraftMarkdownRef,
    latestBaseVersionRef,
    cancelPendingCrashDraft,
    handleSaveMarkdown,
  });

  const persistCrashDraftNow = useCallback((): void => {
    if (!document || !isDirtyRef.current) return;
    scheduleCrashDraftSave({
      docId: document.id,
      baseVersion: latestBaseVersionRef.current,
      markdown: latestDraftMarkdownRef.current ?? document.contentMarkdown,
    });
  }, [document, latestDraftMarkdownRef, scheduleCrashDraftSave]);

  useLayoutEffect(() => {
    if (rebaseAppliedRef) rebaseAppliedRef.current = recovery.handleRebaseApplied;
  }, [rebaseAppliedRef, recovery.handleRebaseApplied]);

  return {
    isDirty,
    setIsDirty,
    recoverableDraft,
    headerSync,
    handleSaveMarkdown,
    handleOutlineBatch,
    persistCrashDraftNow,
    ...recovery,
  };
}
