import type { EditableDocumentKind } from "@inkade/core";
import {
  resolveDocumentDisplayTitle,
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
import { useRef } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveCurrentDraftOwnerKey } from "../../lib/draft-owner-key.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  clearWebArticleEmergencyDraftIfUnchanged,
  readWebArticleEmergencyDraft,
} from "../shell/web-draft-safety-store.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import {
  evaluateDocumentSaveSettlement,
  type DocumentConflictState,
  type SaveAttemptSessionMeta,
} from "./document-session-conflict.ts";
import { saveDocumentContentWithConflictHeal } from "./document-mutation-helpers.ts";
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
        const updated = await saveDocumentContentWithConflictHeal({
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
        return [
          qc.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
          qc.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(vars.targetDocId) }),
          qc.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(vars.targetDocId) }),
          qc.invalidateQueries({ queryKey: inkadeQueryKeys.documentGraph(vars.targetDocId, 2) }),
        ];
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
        syncCtx?.engine ? [] : [qc.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() })],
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
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(trashed.id) });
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

  return {
    handlePrimaryOutlineBatch,
    saveMutation,
    updateTitleMutation,
    commitTitle,
    trashMutation,
  };
}
