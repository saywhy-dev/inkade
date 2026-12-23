import {
  asDocumentId,
  DOCUMENT_AUTOSAVE_STATUSES,
  SYNC_MUTATION_STATUSES,
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
  type ParsedOutlineBatchOperation,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useDocumentMutationAckTracker,
  useDocumentSyncStatus,
  useLocalFirstSaveDocumentContent,
  useOptionalSyncEngine,
  type DocumentAutosaveStatus,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import type { ActiveEditorRebaseEvent, SyncEngineState } from "@inkade/sync-engine";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { triggerOutcomeHaptic } from "../lib/haptics.ts";
import { useMobileWorkspaceDataAdapter } from "../providers/MobileSdkSyncProvider.tsx";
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

interface LocalDocumentSaveSettlementParams {
  readonly adapter: WorkspaceDataAdapter;
  readonly document: DocumentRecord;
  readonly payload: {
    readonly documentId: string;
    readonly markdown: string;
    readonly expectedVersion: number;
  };
  readonly latestDraftMarkdownRef: React.MutableRefObject<string | null>;
  readonly activeDocIdRef: React.RefObject<string | null>;
  readonly saveOwnerKey: string | undefined;
  readonly cancelPendingCrashDraft: () => void;
  readonly setIsDirty: (dirty: boolean) => void;
  readonly recordApplied: () => void;
  readonly recordFailed: () => void;
  readonly showErrorToast: () => void;
}

async function settleLocalDocumentSave(params: LocalDocumentSaveSettlementParams): Promise<void> {
  const { document, payload } = params;
  try {
    await params.adapter.documents.update(asDocumentId(payload.documentId), {
      contentMarkdown: payload.markdown,
      expectedVersion: payload.expectedVersion,
    });
    params.recordApplied();
    if (params.latestDraftMarkdownRef.current !== payload.markdown) return;
    if (
      shouldClearCrashDraftAfterSaveSettlement({
        ownerKey: params.saveOwnerKey,
        savedDocumentId: payload.documentId,
        activeDocumentId: params.activeDocIdRef.current,
        savedMarkdown: payload.markdown,
        latestDraftMarkdown: params.latestDraftMarkdownRef.current,
        result: { mutationId: null, document },
      })
    ) {
      params.cancelPendingCrashDraft();
      clearCrashDraft(payload.documentId, params.saveOwnerKey);
    }
    params.setIsDirty(false);
  } catch (error) {
    params.recordFailed();
    console.warn("[mobile-document-save] local vault save failed", error);
    params.showErrorToast();
  }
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
  const queryClient = useQueryClient();
  const showToast = useAppStore((s) => s.showToast);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const adapter = useMobileWorkspaceDataAdapter();
  const localOnlyMode = adapter?.mode === "local_only" || sessionMode === "local_only";
  const syncCtx = useOptionalSyncEngine();
  const mutationAck = useDocumentMutationAckTracker();
  const pendingSettlementsRef = useRef<Map<string, PendingCrashDraftSettlement>>(new Map());
  const reconcilingRef = useRef(false);
  const reconcileQueuedRef = useRef(false);
  const localSaveCountRef = useRef(0);
  const mountedRef = useRef(true);
  const [localSavePendingCount, setLocalSavePendingCount] = useState(0);
  const activeDocIdRef = useRef<string | null>(documentId ?? document?.id ?? null);
  useLayoutEffect(() => {
    activeDocIdRef.current = documentId ?? document?.id ?? null;
  }, [document?.id, documentId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const trackLocalSave = useCallback(async <T,>(run: () => Promise<T>): Promise<T> => {
    localSaveCountRef.current += 1;
    if (mountedRef.current) {
      setLocalSavePendingCount(localSaveCountRef.current);
    }
    try {
      return await run();
    } finally {
      localSaveCountRef.current = Math.max(0, localSaveCountRef.current - 1);
      if (mountedRef.current) {
        setLocalSavePendingCount(localSaveCountRef.current);
      }
    }
  }, []);

  const reconcilePendingSettlements = useCallback(async (): Promise<void> => {
    const engine = syncCtx?.engine;
    if (!engine || pendingSettlementsRef.current.size === 0) return;
    if (reconcilingRef.current) {
      reconcileQueuedRef.current = true;
      return;
    }
    reconcilingRef.current = true;
    try {
      do {
        reconcileQueuedRef.current = false;
        for (const entry of [...pendingSettlementsRef.current.values()]) {
          let settlement: Awaited<ReturnType<typeof engine.getMutationSettlement>>;
          try {
            settlement = await engine.getMutationSettlement({
              entityType: CORE_ENTITY_TYPES.byKey.Document,
              entityId: entry.documentId,
              mutationId: entry.mutationId,
            });
          } catch (error) {
            console.warn("[mobile-document-save] failed checking mutation settlement", error);
            continue;
          }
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
      } while (reconcileQueuedRef.current && pendingSettlementsRef.current.size > 0);
    } finally {
      reconcilingRef.current = false;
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

  const handleSaveMarkdown = useCallback(
    (payload: {
      readonly documentId: string;
      readonly markdown: string;
      readonly expectedVersion: number;
    }): void => {
      const targetDocId = asDocumentId(payload.documentId);
      const saveOwnerKey = resolveMobileCrashDraftOwnerKey();
      const attemptSeq = mutationAck.beginAttempt(targetDocId);
      if (localOnlyMode) {
        if (!adapter || !document) {
          mutationAck.record(targetDocId, {
            sequence: attemptSeq,
            mutationId: null,
            outcome: "failed",
          });
          showToast({ message: t("document.saveFailed"), tone: "error" });
          return;
        }
        latestDraftMarkdownRef.current = payload.markdown;
        latestBaseVersionRef.current = payload.expectedVersion;
        scheduleCrashDraftSave({
          docId: payload.documentId,
          baseVersion: payload.expectedVersion,
          markdown: payload.markdown,
        });
        void trackLocalSave(() =>
          settleLocalDocumentSave({
            adapter,
            document,
            payload,
            latestDraftMarkdownRef,
            activeDocIdRef,
            saveOwnerKey,
            cancelPendingCrashDraft,
            setIsDirty,
            recordApplied: () =>
              mutationAck.record(targetDocId, {
                sequence: attemptSeq,
                mutationId: null,
                outcome: "applied",
              }),
            recordFailed: () =>
              mutationAck.record(targetDocId, {
                sequence: attemptSeq,
                mutationId: null,
                outcome: "failed",
              }),
            showErrorToast: () => showToast({ message: t("document.saveFailed"), tone: "error" }),
          }),
        );
        return;
      }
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
                        entityType: CORE_ENTITY_TYPES.byKey.Document,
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
      adapter,
      cancelPendingCrashDraft,
      document,
      latestBaseVersionRef,
      latestDraftMarkdownRef,
      localOnlyMode,
      mutationAck,
      saveContentMutation,
      scheduleCrashDraftSave,
      setIsDirty,
      showToast,
      syncCtx?.engine,
      t,
      trackLocalSave,
    ],
  );

  const handleOutlineBatch = useCallback(
    (payload: {
      readonly documentId: string;
      readonly operations: readonly ParsedOutlineBatchOperation[];
    }): void | Promise<BatchOutlineNodesResult | void> => {
      if (payload.operations.length === 0) return;
      if (!adapter) {
        showToast({ message: t("document.saveFailed"), tone: "error" });
        return;
      }
      const targetDocId = asDocumentId(payload.documentId);
      return trackLocalSave(async () => {
        try {
          const res = await adapter.outlineNodes.batch(
            targetDocId,
            payload.operations,
            document?.dailyDate ? { dailyDate: document.dailyDate } : undefined,
          );
          if (adapter.mode === "connected") {
            void Promise.allSettled(inkadeInvalidations.outlineChanged(queryClient, targetDocId));
          }
          return res;
        } catch (error) {
          console.warn("[mobile-document-save] outline batch failed", error);
          showToast({ message: t("document.saveFailed"), tone: "error" });
          return undefined;
        }
      });
    },
    [adapter, document?.dailyDate, queryClient, showToast, t, trackLocalSave],
  );

  const isSaving = saveContentMutation.isPending || localSavePendingCount > 0;
  let autosaveStatus: DocumentAutosaveStatus = DOCUMENT_AUTOSAVE_STATUSES.byKey.Saved;
  if (isSaving) autosaveStatus = DOCUMENT_AUTOSAVE_STATUSES.byKey.Saving;
  else if (isDirty) autosaveStatus = DOCUMENT_AUTOSAVE_STATUSES.byKey.Unsaved;
  const documentSync = useDocumentSyncStatus({
    documentId: documentId ?? document?.id ?? null,
    isDirty,
    autosaveStatus,
    localOnly: localOnlyMode,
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
