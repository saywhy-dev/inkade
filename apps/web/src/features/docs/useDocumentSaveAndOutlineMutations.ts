import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type OutlineBatchOperation,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstSaveDocumentContent,
  useLocalFirstTrashRestoreDocument,
  useDocumentMutationAckTracker,
  useOptionalSyncEngine,
  type DocumentMutationAckTracker,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useRef } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  clearStoredEmergencyArticleDraftIfUnchanged,
  readStoredEmergencyArticleDraft,
  type StoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import { saveDocumentContentWithConflictHeal } from "./document-mutation-helpers.ts";
import type { DocumentDraftMetaPatch } from "./useDocumentMetaMutations.ts";
import { useDocumentOutlineBatchMutations } from "./useDocumentOutlineBatchMutations.ts";
import { useDocumentTitleMutations } from "./useDocumentTitleMutations.ts";

export interface DocumentConflictState {
  readonly serverDoc: DocumentRecord | null;
}

interface SaveAttemptMeta {
  readonly sequence: number;
  readonly queuedMutationId: string | null;
  readonly capturedEmergencyDraft: StoredEmergencyArticleDraft | null;
}

function clearEmergencyDraftAfterServerSave(args: {
  readonly workspaceScope: string;
  readonly targetDocId: DocumentId;
  readonly savedMarkdown: string;
  readonly capturedSnapshot: StoredEmergencyArticleDraft | null;
  readonly stillSameDraft: boolean;
}): void {
  const { workspaceScope, targetDocId, savedMarkdown, capturedSnapshot, stillSameDraft } = args;
  let cleared = false;
  if (capturedSnapshot) {
    cleared = clearStoredEmergencyArticleDraftIfUnchanged(
      workspaceScope,
      targetDocId,
      capturedSnapshot,
    );
  } else if (stillSameDraft) {
    const currentSnapshot = readStoredEmergencyArticleDraft(workspaceScope, targetDocId);
    if (currentSnapshot && currentSnapshot.contentMarkdown === savedMarkdown) {
      cleared = clearStoredEmergencyArticleDraftIfUnchanged(
        workspaceScope,
        targetDocId,
        currentSnapshot,
      );
    }
  }
  if (cleared) {
    clearConflictedEmergencyDraftMarker(workspaceScope, targetDocId);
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
        readonly kind?: "article" | "outline" | undefined;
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
    React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">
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
  const saveAttemptMetaRef = useRef(new WeakMap<object, SaveAttemptMeta>());
  const latestAttemptSeqByDocRef = useRef(new Map<DocumentId, number>());

  return useInkadeMutation<DocumentRecord, SaveDocumentVariables>(
    {
      mutationFn: async (apiClient, payload) => {
        const sequence = mutationAck.beginAttempt(payload.targetDocId);
        latestAttemptSeqByDocRef.current.set(payload.targetDocId, sequence);
        const capturedEmergencyDraft = readStoredEmergencyArticleDraft(
          workspaceScope,
          payload.targetDocId,
        );
        saveAttemptMetaRef.current.set(payload, {
          sequence,
          queuedMutationId: null,
          capturedEmergencyDraft,
        });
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
          sequence,
          queuedMutationId,
          capturedEmergencyDraft,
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
        const sequence = meta?.sequence ?? 0;
        const queuedMutationId = meta?.queuedMutationId ?? null;
        const accepted = mutationAck.record(vars.targetDocId, {
          sequence,
          mutationId: queuedMutationId,
          outcome: queuedMutationId ? "queued" : "applied",
        });
        const activeConflict = activeConflictRef.current;
        const unresolvedRestConflict =
          activeConflict !== null && (!activeConflict.serverDoc || updated.version <= activeConflict.serverDoc.version);
        const unresolvedSyncConflict = hasSyncConflictRef?.current ?? false;
        const canCommit = accepted && !queuedMutationId && !unresolvedRestConflict && !unresolvedSyncConflict;

        if (vars.targetDocId === documentId) {
          const stillSameDraft = latestDraftRef.current === vars.markdown;
          const queuedSameDraft = accepted && Boolean(queuedMutationId) && stillSameDraft;
          if (!canCommit || !stillSameDraft) {
            if (queuedSameDraft) {
              setIsDirty(false);
              setAutosaveStatus("idle");
              return;
            }
            setIsDirty(!stillSameDraft);
            setAutosaveStatus("unsaved");
            return;
          }
          clearEmergencyDraftAfterServerSave({
            workspaceScope,
            targetDocId: vars.targetDocId,
            savedMarkdown: vars.markdown,
            capturedSnapshot: meta?.capturedEmergencyDraft ?? null,
            stillSameDraft,
          });
          onSaveSuccess?.(updated);
          setConflict(null);
          setIsDirty(false);
          setAutosaveStatus("saved");
        } else if (canCommit) {
          clearEmergencyDraftAfterServerSave({
            workspaceScope,
            targetDocId: vars.targetDocId,
            savedMarkdown: vars.markdown,
            capturedSnapshot: meta?.capturedEmergencyDraft ?? null,
            stillSameDraft: false,
          });
        }
        if (!vars.silent && canCommit) {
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
            if (latest) setConflict({ serverDoc: latest });
          }
          inkadeNotifier.error(t("document.conflictToastTitle"), t("document.conflictToastDesc"));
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
        const trashed = (await localTrashRestore.mutateAsync({ documentId, action: "trash" })).document ?? doc;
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
            await localTrashRestore.mutateAsync({ documentId: trashed.id, action: "restore" });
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
