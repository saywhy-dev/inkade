import {
  asDocumentId,
  SYNC_MUTATION_STATUSES,
  type DocumentId,
  type DocumentRecord,
  type ParsedOutlineBatchOperation,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useDocumentMutationAckTracker,
  useDocumentSyncStatus,
  useLocalFirstOutlineBatch,
  useLocalFirstSaveDocumentContent,
  useOptionalSyncEngine,
  type DocumentAutosaveStatus,
} from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent, SyncEngineState } from "@inkade/sync-engine";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  clearCrashDraft,
  findRecoverableCrashDraft,
  resolveMobileCrashDraftOwnerKey,
  shouldClearCrashDraftAfterSaveSettlement,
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
    if (document) clearCrashDraft(document.id, resolveMobileCrashDraftOwnerKey());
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
      clearCrashDraft(restored.id, resolveMobileCrashDraftOwnerKey());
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

interface PendingCrashDraftSettlement {
  readonly mutationId: string;
  readonly documentId: DocumentId;
  readonly ownerKey: string;
  readonly attemptSeq: number;
  readonly savedMarkdown: string;
}

function useDocumentSaveMutations(args: {
  readonly documentId: DocumentId | undefined;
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
    documentId,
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
  const syncCtx = useOptionalSyncEngine();
  const mutationAck = useDocumentMutationAckTracker();
  const pendingSettlementsRef = useRef<Map<string, PendingCrashDraftSettlement>>(new Map());
  const activeDocIdRef = useRef<string | null>(documentId ?? document?.id ?? null);
  useLayoutEffect(() => {
    activeDocIdRef.current = documentId ?? document?.id ?? null;
  }, [document?.id, documentId]);

  const reconcilePendingSettlements = useCallback(async (): Promise<void> => {
    const engine = syncCtx?.engine;
    if (!engine || pendingSettlementsRef.current.size === 0) return;
    for (const entry of [...pendingSettlementsRef.current.values()]) {
      const settlement = await engine.getMutationSettlement({
        entityType: "document",
        entityId: entry.documentId,
        mutationId: entry.mutationId,
      });
      if (settlement.status === SYNC_MUTATION_STATUSES.byKey.Applied) {
        pendingSettlementsRef.current.delete(entry.mutationId);
        mutationAck.record(entry.documentId, {
          sequence: entry.attemptSeq,
          mutationId: entry.mutationId,
          outcome: "applied",
        });
        if (
          shouldClearCrashDraftAfterSaveSettlement({
            ownerKey: entry.ownerKey,
            savedDocumentId: entry.documentId,
            activeDocumentId: activeDocIdRef.current,
            savedMarkdown: entry.savedMarkdown,
            latestDraftMarkdown: latestDraftMarkdownRef.current,
            result: { mutationId: entry.mutationId, document: null },
            settlementStatus: settlement.status,
          })
        ) {
          cancelPendingCrashDraft();
          clearCrashDraft(entry.documentId, entry.ownerKey);
        }
        continue;
      }
      if (settlement.status === SYNC_MUTATION_STATUSES.byKey.Conflict) {
        pendingSettlementsRef.current.delete(entry.mutationId);
        mutationAck.record(entry.documentId, {
          sequence: entry.attemptSeq,
          mutationId: entry.mutationId,
          outcome: "conflict",
        });
        continue;
      }
      if (settlement.status === "rejected" || settlement.status === "discarded") {
        pendingSettlementsRef.current.delete(entry.mutationId);
        mutationAck.record(entry.documentId, {
          sequence: entry.attemptSeq,
          mutationId: entry.mutationId,
          outcome: "failed",
        });
      }
    }
  }, [cancelPendingCrashDraft, latestDraftMarkdownRef, mutationAck, syncCtx?.engine]);

  useEffect(() => {
    const engine = syncCtx?.engine;
    if (!engine) return;
    void reconcilePendingSettlements();
    return engine.subscribe(() => {
      void reconcilePendingSettlements();
    });
  }, [reconcilePendingSettlements, syncCtx?.engine]);

  useEffect(() => {
    if (pendingSettlementsRef.current.size === 0) return;
    void reconcilePendingSettlements();
  }, [reconcilePendingSettlements, syncState?.lastSeq, syncState?.pendingCount, syncState?.inFlightCount]);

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
      const targetDocId = asDocumentId(payload.documentId);
      const saveOwnerKey = resolveMobileCrashDraftOwnerKey();
      const attemptSeq = mutationAck.beginAttempt(targetDocId);
      latestDraftMarkdownRef.current = payload.markdown;
      latestBaseVersionRef.current = payload.expectedVersion;
      scheduleCrashDraftSave({
        docId: payload.documentId,
        baseVersion: payload.expectedVersion,
        markdown: payload.markdown,
      });
      saveContentMutation.mutate(
        {
          documentId: targetDocId,
          contentMarkdown: payload.markdown,
          baseVersion: payload.expectedVersion,
          immediate: true,
        },
        {
          onSuccess: (result) => {
            const settle = async (): Promise<void> => {
              const settlementStatus =
                result.mutationId && syncCtx?.engine
                  ? (
                      await syncCtx.engine.getMutationSettlement({
                        entityType: "document",
                        entityId: targetDocId,
                        mutationId: result.mutationId,
                      })
                    ).status
                  : undefined;
              if (result.mutationId) {
                const isApplied = settlementStatus === SYNC_MUTATION_STATUSES.byKey.Applied;
                mutationAck.record(targetDocId, {
                  sequence: attemptSeq,
                  mutationId: result.mutationId,
                  outcome: isApplied ? "applied" : "queued",
                });
                if (!isApplied && saveOwnerKey) {
                  pendingSettlementsRef.current.set(result.mutationId, {
                    mutationId: result.mutationId,
                    documentId: targetDocId,
                    ownerKey: saveOwnerKey,
                    attemptSeq,
                    savedMarkdown: payload.markdown,
                  });
                }
              } else if (result.document) {
                mutationAck.record(targetDocId, {
                  sequence: attemptSeq,
                  mutationId: null,
                  outcome: "applied",
                });
              }
              if (latestDraftMarkdownRef.current !== payload.markdown) return;
              if (
                shouldClearCrashDraftAfterSaveSettlement({
                  ownerKey: saveOwnerKey,
                  savedDocumentId: payload.documentId,
                  activeDocumentId: activeDocIdRef.current,
                  savedMarkdown: payload.markdown,
                  latestDraftMarkdown: latestDraftMarkdownRef.current,
                  result,
                  settlementStatus,
                })
              ) {
                cancelPendingCrashDraft();
                clearCrashDraft(payload.documentId, saveOwnerKey);
              }
              if (result.mutationId || result.document) {
                setIsDirty(false);
              }
            };
            void settle();
          },
          onError: () => {
            mutationAck.record(targetDocId, {
              sequence: attemptSeq,
              mutationId: null,
              outcome: "failed",
            });
          },
        },
      );
    },
    [
      cancelPendingCrashDraft,
      latestBaseVersionRef,
      latestDraftMarkdownRef,
      mutationAck,
      saveContentMutation,
      scheduleCrashDraftSave,
      setIsDirty,
      syncCtx?.engine,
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

  const isSaving = saveContentMutation.isPending || outlineBatchMutation.isPending;
  let autosaveStatus: DocumentAutosaveStatus = "saved";
  if (isSaving) autosaveStatus = "saving";
  else if (isDirty) autosaveStatus = "unsaved";
  const documentSync = useDocumentSyncStatus({
    documentId: documentId ?? document?.id ?? null,
    isDirty,
    autosaveStatus,
    localOnly: !isOnline,
    mutationAck,
  });

  const headerSync = useMemo(
    () =>
      resolveDocumentHeaderSyncStatus({
        isDirty,
        isSaving,
        isOnline,
        documentSyncStatus: documentSync.status,
        syncPhase: syncState?.phase,
      }),
    [documentSync.status, isDirty, isOnline, isSaving, syncState?.phase],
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
    const ownerKey = resolveMobileCrashDraftOwnerKey();
    if (!ownerKey) return;
    checkedDraftDocIdRef.current = document.id;
    const found = findRecoverableCrashDraft(document, { ownerKey });
    if (found) setRecoverableDraft(found);
  }, [document, latestDraftMarkdownRef]);

  const { handleSaveMarkdown, handleOutlineBatch, headerSync } = useDocumentSaveMutations({
    documentId,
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
