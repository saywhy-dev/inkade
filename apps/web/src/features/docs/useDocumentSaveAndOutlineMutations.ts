import { invalidateDocumentRevisionCaches, invalidateQueryKey, invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import type { EditableDocumentKind } from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type OutlineBatchOperation,
  type DocumentAutosaveStatus,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeMutation,
  useLocalFirstSaveDocumentContent,
  useLocalFirstTrashRestoreDocument,
  useDocumentMutationAckTracker,
  useOptionalSyncEngine,
  type DocumentMutationAckTracker,
} from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveCurrentDraftOwnerKey } from "../../lib/draft-owner-key.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  clearWebArticleEmergencyDraft,
  clearWebArticleEmergencyDraftIfUnchanged,
  clearWebOutlineEmergencyOps,
  readWebArticleEmergencyDraft,
} from "../shell/web-draft-safety-store.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import {
  evaluateDocumentSaveSettlement,
  type DocumentConflictState,
  type SaveAttemptSessionMeta,
} from "./document-session-conflict.ts";
import { saveDocumentContentWithConflictHeal } from "./document-mutation-helpers.ts";
import {
  SYNC_CONFLICT_RESOLVED_EVENT,
  type SyncConflictResolvedEventDetail,
} from "../sync/WorkspaceSyncOverlays.tsx";
import type { DocumentDraftMetaPatch } from "./useDocumentMetaMutations.ts";
import { useDocumentOutlineBatchMutations } from "./useDocumentOutlineBatchMutations.ts";
import { useDocumentTitleMutations } from "./useDocumentTitleMutations.ts";

export type { DocumentConflictState };

function clearEmergencyDraftAfterServerSave(args: {
  readonly workspaceScope: string;
  readonly ownerKey: string | undefined;
  readonly targetDocId: DocumentId;
  readonly savedMarkdown: string;
  readonly capturedSnapshot: SaveAttemptSessionMeta["capturedEmergencyDraft"];
  readonly stillSameDraft: boolean;
  readonly clearOrphanMarker: boolean;
}): void {
  const {
    workspaceScope,
    ownerKey,
    targetDocId,
    savedMarkdown,
    capturedSnapshot,
    stillSameDraft,
    clearOrphanMarker,
  } = args;
  let cleared = false;
  if (capturedSnapshot) {
    cleared = clearWebArticleEmergencyDraftIfUnchanged(
      workspaceScope,
      targetDocId,
      capturedSnapshot,
    );
  } else if (stillSameDraft) {
    const currentSnapshot = readWebArticleEmergencyDraft(workspaceScope, targetDocId);
    if (currentSnapshot && currentSnapshot.contentMarkdown === savedMarkdown) {
      cleared = clearWebArticleEmergencyDraftIfUnchanged(
        workspaceScope,
        targetDocId,
        currentSnapshot,
      );
    } else if (currentSnapshot === null && clearOrphanMarker) {
      clearConflictedEmergencyDraftMarker(workspaceScope, targetDocId, ownerKey);
      return;
    }
  }
  if (cleared) {
    clearConflictedEmergencyDraftMarker(workspaceScope, targetDocId, ownerKey);
  }
}

const queuedSaveResults = new WeakSet<object>();

export function isQueuedDocumentSaveResult(record: DocumentRecord | null | undefined): boolean {
  return record !== null && record !== undefined && queuedSaveResults.has(record);
}

export interface UseDocumentSaveAndOutlineMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly doc: DocumentRecord | null;
  readonly splitDocId: DocumentId | null;
  readonly ensureMaterializedDoc?:
    | ((overrides?: {
        readonly kind?: EditableDocumentKind | undefined;
        readonly title?: string | undefined;
        readonly contentMarkdown?: string | undefined;
      }) => Promise<DocumentRecord | null>)
    | undefined;
  readonly onUpdateDraftMeta?:
    | ((patch: DocumentDraftMetaPatch & { readonly title?: string | undefined }) => void)
    | undefined;
  readonly onOutlineDraftSnapshot?:
    | ((operations: readonly OutlineBatchOperation[]) => void)
    | undefined;
  readonly onKeepaliveCreateDraft?: ((title: string) => void) | undefined;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<
    React.SetStateAction<DocumentAutosaveStatus>
  >;
  readonly onSaveSuccess?: ((updated: DocumentRecord) => void) | undefined;
  readonly conflictRef?: React.MutableRefObject<DocumentConflictState | null> | undefined;
  readonly hasSyncConflictRef?: React.MutableRefObject<boolean> | undefined;
  readonly mutationAck?: DocumentMutationAckTracker | undefined;
}

interface SaveDocumentVariables {
  readonly targetDocId: DocumentId;
  readonly markdown: string;
  readonly expectedVersion: number;
  readonly baseCleanMarkdown?: string | undefined;
  readonly resolveConflictToken?: string | undefined;
  readonly resolveConflictVersion?: number | undefined;
  readonly silent?: boolean;
}

function useDocumentSaveContentMutation(
  options: Pick<
    UseDocumentSaveAndOutlineMutationsOptions,
    "t" | "documentId" | "doc" | "latestDraftRef" | "setConflict" | "setIsDirty" | "setAutosaveStatus" | "onSaveSuccess" | "conflictRef" | "hasSyncConflictRef" | "mutationAck"
  >,
) {
  const {
    t, documentId, doc, latestDraftRef, setConflict, setIsDirty, setAutosaveStatus, onSaveSuccess,
    conflictRef, hasSyncConflictRef,
  } = options;
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const localSaveContent = useLocalFirstSaveDocumentContent();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const fallbackConflictRef = useRef<DocumentConflictState | null>(null);
  const activeConflictRef = conflictRef ?? fallbackConflictRef;
  const fallbackMutationAck = useDocumentMutationAckTracker();
  const mutationAck = options.mutationAck ?? fallbackMutationAck;
  const conflictLatestDocMapRef = useRef(new WeakMap<object, DocumentRecord>());
  const saveAttemptMetaRef = useRef(new WeakMap<object, SaveAttemptSessionMeta>());
  const latestAttemptSeqByDocRef = useRef(new Map<DocumentId, number>());
  const inFlightSaveChainByDocRef = useRef(new Map<DocumentId, Promise<void>>());

  return useInkadeMutation<DocumentRecord, SaveDocumentVariables>(
    {
      mutationFn: async (apiClient, payload) => {
        const sequence = mutationAck.beginAttempt(payload.targetDocId);
        const attemptWorkspaceScope = resolveNewDocWorkspaceScope(
          apiClient.getConnectionConfig().baseUrl,
        );
        const attemptOwnerKey = resolveCurrentDraftOwnerKey(attemptWorkspaceScope);
        latestAttemptSeqByDocRef.current.set(payload.targetDocId, sequence);
        const capturedEmergencyDraft = readWebArticleEmergencyDraft(
          attemptWorkspaceScope,
          payload.targetDocId,
        );
        const attemptBase: SaveAttemptSessionMeta = {
          sequence,
          workspaceScope: attemptWorkspaceScope,
          ownerKey: attemptOwnerKey,
          targetDocId: payload.targetDocId,
          draftMarkdown: payload.markdown,
          resolveConflictToken: payload.resolveConflictToken ?? null,
          resolveConflictVersion: payload.resolveConflictVersion ?? null,
          queuedMutationId: null,
          capturedEmergencyDraft,
        };
        saveAttemptMetaRef.current.set(payload, attemptBase);
        const preSaveDoc =
          queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(payload.targetDocId)) ??
          (doc && doc.id === payload.targetDocId ? doc : null);
        let queuedMutationId: string | null = null;
        const previousSave = inFlightSaveChainByDocRef.current.get(payload.targetDocId) ?? Promise.resolve();
        let releaseSaveChain: () => void = () => undefined;
        const currentSaveGate = new Promise<void>((resolve) => {
          releaseSaveChain = resolve;
        });
        const chainedSave = previousSave.then(() => currentSaveGate);
        inFlightSaveChainByDocRef.current.set(payload.targetDocId, chainedSave);
        await previousSave;
        let updated: DocumentRecord;
        try {
          updated = await saveDocumentContentWithConflictHeal({
          client: apiClient,
          engine: syncCtx?.engine,
          payload,
          conflictLatestDocMap: conflictLatestDocMapRef.current,
          runLocalFirst: async () => {
            const res = await localSaveContent.mutateAsync({
              documentId: payload.targetDocId,
              contentMarkdown: payload.markdown,
              baseVersion: payload.expectedVersion,
              immediate: true,
              onQueued: (mutId) => {
                // Release dirty/navigation-blocker state as soon as the durable outbox row commits,
                // before asynchronous replica list hydration and observer macrotasks finish.
                queuedMutationId = mutId;
                const isLatestAttempt =
                  latestAttemptSeqByDocRef.current.get(payload.targetDocId) === sequence;
                const noActiveConflict =
                  activeConflictRef.current === null && !(hasSyncConflictRef?.current ?? false);
                if (
                  payload.targetDocId === documentId &&
                  isLatestAttempt &&
                  noActiveConflict &&
                  latestDraftRef.current === payload.markdown
                ) {
                  setIsDirty(false);
                  setAutosaveStatus("idle");
                }
              },
            });
            queuedMutationId = res.mutationId;
            if (queuedMutationId !== null) {
              // Preserve the pre-mutation server-confirmed baseline so offline queueing never
              // masquerades as a server-acked version/body advancement.
              const queuedResult = preSaveDoc ? { ...preSaveDoc } : res.document;
              if (queuedResult) {
                queuedSaveResults.add(queuedResult);
              }
              return queuedResult;
            }
            return res.document ?? preSaveDoc;
          },
          });
        } finally {
          releaseSaveChain();
          if (inFlightSaveChainByDocRef.current.get(payload.targetDocId) === chainedSave) {
            inFlightSaveChainByDocRef.current.delete(payload.targetDocId);
          }
        }
        saveAttemptMetaRef.current.set(payload, {
          ...attemptBase,
          queuedMutationId,
        });
        return updated;
      },
      onSuccessInvalidate: ({ data: updated, variables: vars, queryClient: qc }) => {
        if (saveAttemptMetaRef.current.get(vars)?.queuedMutationId) {
          return [];
        }
        qc.setQueryData(inkadeQueryKeys.document(vars.targetDocId), updated);
        return invalidateDocumentRevisionCaches(qc, {
          documentId: vars.targetDocId,
          includeDocument: false,
          includeDocuments: true,
          includeBacklinks: true,
          includeGraph: true,
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: (updated, vars) => {
        const meta = saveAttemptMetaRef.current.get(vars);
        const currentOwnerKey = resolveCurrentDraftOwnerKey(workspaceScope);
        const attempt: SaveAttemptSessionMeta = meta ?? {
          sequence: 0,
          workspaceScope,
          ownerKey: currentOwnerKey,
          targetDocId: vars.targetDocId,
          draftMarkdown: vars.markdown,
          resolveConflictToken: vars.resolveConflictToken ?? null,
          resolveConflictVersion: vars.resolveConflictVersion ?? null,
          queuedMutationId: null,
          capturedEmergencyDraft: null,
        };
        const accepted = mutationAck.record(vars.targetDocId, {
          sequence: attempt.sequence,
          mutationId: attempt.queuedMutationId,
          outcome: attempt.queuedMutationId ? "queued" : "applied",
        });
        const settlement = evaluateDocumentSaveSettlement({
          attempt,
          currentWorkspaceScope: workspaceScope,
          currentOwnerKey,
          activeDocumentId: documentId,
          latestDraftMarkdown: latestDraftRef.current,
          activeConflict: activeConflictRef.current,
          hasOutboxSyncConflict: hasSyncConflictRef?.current ?? false,
          ackAccepted: accepted,
        });

        if (settlement.isActiveDocument) {
          if (!settlement.canCommit || !settlement.stillSameDraft) {
            if (settlement.queuedSameDraft) {
              setIsDirty(false);
              setAutosaveStatus("idle");
              return;
            }
            if (
              settlement.canCommit &&
              settlement.restConflictResolved &&
              attempt.resolveConflictToken !== null
            ) {
              onSaveSuccess?.(updated);
              setConflict(null);
            }
            setIsDirty(!settlement.stillSameDraft);
            setAutosaveStatus("unsaved");
            return;
          }
          if (settlement.shouldClearEmergencyDraft && settlement.sameSessionScope) {
            clearEmergencyDraftAfterServerSave({
              workspaceScope: attempt.workspaceScope,
              ownerKey: attempt.ownerKey,
              targetDocId: vars.targetDocId,
              savedMarkdown: vars.markdown,
              capturedSnapshot: attempt.capturedEmergencyDraft,
              stillSameDraft: settlement.stillSameDraft,
              clearOrphanMarker: settlement.shouldClearOrphanMarker,
            });
          }
          onSaveSuccess?.(updated);
          setConflict(null);
          setIsDirty(false);
          setAutosaveStatus("saved");
        } else if (settlement.shouldClearEmergencyDraft) {
          clearEmergencyDraftAfterServerSave({
            workspaceScope: attempt.workspaceScope,
            ownerKey: attempt.ownerKey,
            targetDocId: vars.targetDocId,
            savedMarkdown: vars.markdown,
            capturedSnapshot: attempt.capturedEmergencyDraft,
            stillSameDraft: false,
            clearOrphanMarker: false,
          });
        }
        if (!vars.silent && settlement.canCommit) {
          inkadeNotifier.success(t("document.saved"), t("common.version", { version: updated.version }));
        }
      },
      onError: async (err, vars) => {
        const sequence = saveAttemptMetaRef.current.get(vars)?.sequence ?? 0;
        if (err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
          mutationAck.record(vars.targetDocId, { sequence, mutationId: null, outcome: "conflict" });
          if (vars.targetDocId !== documentId) return;
          const cachedLatest =
            typeof err === "object" && err !== null
              ? conflictLatestDocMapRef.current.get(err)
              : undefined;
          setConflict({ serverDoc: cachedLatest ?? null });
          setAutosaveStatus("unsaved");
          if (!cachedLatest) {
            const latest = await client.documents.get(vars.targetDocId).catch(() => null);
            if (latest) {
              setConflict((prev) => (prev && prev.serverDoc === null ? { ...prev, serverDoc: latest } : prev));
            }
          }
          presentUserFacingError(undefined, {
            notifier: inkadeNotifier,
            title: t("document.conflictToastTitle"),
            fallbackDescription: t("document.conflictToastDesc"),
          });
          return;
        }
        mutationAck.record(vars.targetDocId, { sequence, mutationId: null, outcome: "failed" });
        if (vars.targetDocId !== documentId) return;
        setAutosaveStatus("unsaved");
        inkadeNotifier.error(t("document.saveFailed"), err);
      },
    },
  );
}

function useDocumentTrashMutation(
  options: Pick<UseDocumentSaveAndOutlineMutationsOptions, "t" | "documentId" | "doc">,
) {
  const { t, documentId, doc } = options;
  const syncCtx = useOptionalSyncEngine();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();

  return useInkadeMutation<DocumentRecord, void>(
    {
      mutationFn: async () => {
        if (!documentId) throw new Error("Missing documentId");
        const trashed = (await localTrashRestore.mutateAsync({ documentId, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash })).document ?? doc;
        if (!trashed) throw new Error("Document not found");
        return trashed;
      },
      onSuccessInvalidate: ({ queryClient: qc }) =>
        syncCtx?.engine ? [] : [invalidateQueryKey(qc, inkadeQueryKeys.documentsPrefix())],
    },
    {
      networkMode: "always",
      onSuccess: (trashed) => {
        const displayTitle = resolveDocumentDisplayTitle(trashed, t("common.untitled"));
        inkadeNotifier.withUndo?.({
          title: t("document.trashedToast", { title: displayTitle }),
          onUndo: async () => {
            await localTrashRestore.mutateAsync({ documentId: trashed.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore });
            if (!syncCtx?.engine) {
              void invalidateQueryKeys(queryClient, [
                inkadeQueryKeys.documentsPrefix(),
                inkadeQueryKeys.document(trashed.id),
              ]);
            }
            inkadeNotifier.success(t("document.restoredToast"), displayTitle);
          },
        });
        navigation.openLibrary();
      },
      onError: (err) => inkadeNotifier.error(t("document.trashFailed"), err),
    },
  );
}

export function useDocumentSaveAndOutlineMutations(options: UseDocumentSaveAndOutlineMutationsOptions) {
  const { handlePrimaryOutlineBatch } = useDocumentOutlineBatchMutations(options);
  const saveMutation = useDocumentSaveContentMutation(options);
  const { updateTitleMutation, commitTitle } = useDocumentTitleMutations(options);
  const trashMutation = useDocumentTrashMutation(options);

  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const latestOptionsRef = useRef(options);
  useLayoutEffect(() => {
    latestOptionsRef.current = options;
  });

  useEffect(() => {
    const activeDocId = options.documentId;
    if (!activeDocId || typeof window === "undefined") return;
    let cancelled = false;
    const handleResolved = (evt: Event): void => {
      const detail = (evt as CustomEvent<SyncConflictResolvedEventDetail>).detail;
      if (!detail) return;
      if (detail.entityId !== activeDocId && detail.documentId !== activeDocId) return;
      const current = latestOptionsRef.current;
      const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
      const ownerKey = resolveCurrentDraftOwnerKey(workspaceScope);
      clearWebArticleEmergencyDraft(workspaceScope, activeDocId);
      clearWebOutlineEmergencyOps(workspaceScope, activeDocId);
      clearConflictedEmergencyDraftMarker(workspaceScope, activeDocId, ownerKey);

      const isFullDocumentConflict = detail.entityType === CORE_ENTITY_TYPES.byKey.Document;
      const cachedDoc =
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(activeDocId)) ??
        (current.doc && current.doc.id === activeDocId ? current.doc : null);
      const resolvedAt = new Date().toISOString();

      // Apply full-document resolution synchronously so an immediate F5 / pagehide never
      // sees stale dirty refs, and never overwrite an Outline document's body with a node text.
      if (isFullDocumentConflict && detail.resolvedMarkdown !== undefined) {
        const nextBody = cachedDoc
          ? stripLeadingDuplicateTitle(detail.resolvedMarkdown, cachedDoc.title)
          : detail.resolvedMarkdown;
        current.latestDraftRef.current = nextBody;
        if (cachedDoc) {
          const updatedDoc: DocumentRecord = {
            ...cachedDoc,
            contentMarkdown: detail.resolvedMarkdown,
            updatedAt: resolvedAt,
          };
          queryClient.setQueryData(inkadeQueryKeys.document(activeDocId), updatedDoc);
          current.onSaveSuccess?.(updatedDoc);
        }
      }
      current.setConflict(null);
      current.setIsDirty(false);
      current.setAutosaveStatus("saved");

      if (isFullDocumentConflict && syncCtx?.replicaStore) {
        void syncCtx.replicaStore
          .getEntity<DocumentRecord>("document", activeDocId)
          .then((entry) => {
            if (cancelled) return;
            const replicaDoc = entry?.data;
            if (!replicaDoc) return;
            const latest = latestOptionsRef.current;
            const nextDoc: DocumentRecord =
              detail.resolvedMarkdown !== undefined
                ? {
                    ...replicaDoc,
                    contentMarkdown: detail.resolvedMarkdown,
                    updatedAt: replicaDoc.updatedAt > resolvedAt ? replicaDoc.updatedAt : resolvedAt,
                  }
                : replicaDoc;
            const nextBody = stripLeadingDuplicateTitle(nextDoc.contentMarkdown, nextDoc.title);
            latest.latestDraftRef.current = nextBody;
            queryClient.setQueryData(inkadeQueryKeys.document(activeDocId), nextDoc);
            latest.onSaveSuccess?.(nextDoc);
            latest.setConflict(null);
            latest.setIsDirty(false);
            latest.setAutosaveStatus("saved");
          })
          .catch((err: unknown) => {
            console.warn("[doc-mutations] replica refresh after conflict resolution failed", err);
          });
      }
    };
    window.addEventListener(SYNC_CONFLICT_RESOLVED_EVENT, handleResolved);
    return () => {
      cancelled = true;
      window.removeEventListener(SYNC_CONFLICT_RESOLVED_EVENT, handleResolved);
    };
  }, [client, options.documentId, queryClient, syncCtx?.replicaStore]);

  return {
    handlePrimaryOutlineBatch,
    saveMutation,
    updateTitleMutation,
    commitTitle,
    trashMutation,
  };
}

export interface UseConflictResolvedUnloadGuardOptions {
  readonly documentId: DocumentId | undefined;
  readonly draftMarkdown: string;
  readonly isDirty: boolean;
  readonly workspaceScope: string;
  readonly currentDocRef: React.RefObject<DocumentRecord | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly lastCleanServerBodyRef: React.MutableRefObject<string | null>;
  readonly lastScheduledDraftSignatureRef: React.MutableRefObject<string | null>;
  readonly lastUnloadFlushSignatureRef: React.MutableRefObject<string | null>;
  readonly recoveredCommittedMarkdownRef: React.MutableRefObject<string | null>;
  readonly cancelDebouncedAutosave: () => void;
  readonly clearLargeThrottleTimer: () => void;
  readonly clearDraftSafetyKeys: (docId: DocumentId) => void;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
}

/**
 * Synchronously cancels autosave and suppresses unload emergency-draft resurrection when a sync
 * conflict resolves (e.g. pressing F5 10ms after Manual Merge / Accept Server / Keep Local).
 */
export function useConflictResolvedUnloadGuard(
  opts: UseConflictResolvedUnloadGuardOptions,
): React.MutableRefObject<boolean> {
  const {
    documentId, draftMarkdown, isDirty, workspaceScope, currentDocRef, latestDraftRef,
    lastCleanServerBodyRef, lastScheduledDraftSignatureRef, lastUnloadFlushSignatureRef,
    recoveredCommittedMarkdownRef, cancelDebouncedAutosave, clearLargeThrottleTimer,
    clearDraftSafetyKeys, setDraftMarkdown, setConflict, setIsDirty, setAutosaveStatus,
  } = opts;
  const suppressRef = useRef(false);
  const suppressedDraftRef = useRef<string | null>(null);
  const prevDocIdRef = useRef(documentId);

  useEffect(() => {
    if (prevDocIdRef.current !== documentId) {
      prevDocIdRef.current = documentId;
      suppressRef.current = false;
      suppressedDraftRef.current = null;
    }
  }, [documentId]);

  useEffect(() => {
    if (!documentId || typeof window === "undefined") return;
    const handleResolved = (evt: Event): void => {
      const detail = (evt as CustomEvent<SyncConflictResolvedEventDetail>).detail;
      if (!detail || (detail.entityId !== documentId && detail.documentId !== documentId)) return;
      cancelDebouncedAutosave();
      clearLargeThrottleTimer();
      lastScheduledDraftSignatureRef.current = null;
      lastUnloadFlushSignatureRef.current = null;
      recoveredCommittedMarkdownRef.current = null;
      suppressRef.current = true;
      suppressedDraftRef.current = draftMarkdown;
      clearDraftSafetyKeys(documentId);
      if (detail.entityType === CORE_ENTITY_TYPES.byKey.Document && detail.resolvedMarkdown !== undefined) {
        const currentDoc = currentDocRef.current;
        const nextBody = currentDoc
          ? stripLeadingDuplicateTitle(detail.resolvedMarkdown, currentDoc.title)
          : detail.resolvedMarkdown;
        lastCleanServerBodyRef.current = nextBody;
        latestDraftRef.current = nextBody;
        suppressedDraftRef.current = nextBody;
        setDraftMarkdown(nextBody);
        setConflict(null);
        setIsDirty(false);
        setAutosaveStatus("saved");
      }
    };
    window.addEventListener(SYNC_CONFLICT_RESOLVED_EVENT, handleResolved);
    return () => {
      window.removeEventListener(SYNC_CONFLICT_RESOLVED_EVENT, handleResolved);
    };
  }, [
    cancelDebouncedAutosave, clearDraftSafetyKeys, clearLargeThrottleTimer, currentDocRef,
    documentId, draftMarkdown, lastCleanServerBodyRef, lastScheduledDraftSignatureRef,
    lastUnloadFlushSignatureRef, latestDraftRef, recoveredCommittedMarkdownRef,
    setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty, workspaceScope,
  ]);

  useEffect(() => {
    if (
      suppressRef.current &&
      isDirty &&
      suppressedDraftRef.current !== null &&
      draftMarkdown !== suppressedDraftRef.current
    ) {
      suppressRef.current = false;
      suppressedDraftRef.current = null;
    }
  }, [draftMarkdown, isDirty]);

  return suppressRef;
}
