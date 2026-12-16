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
import { clearStoredEmergencyArticleDraft } from "../shell/unload-draft-persistence.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import { saveDocumentContentWithConflictHeal } from "./document-mutation-helpers.ts";
import { runOnlineWithLocalFirstFallback } from "../shared/mutation-helpers.ts";
import type { DocumentDraftMetaPatch } from "./useDocumentMetaMutations.ts";
import { useDocumentOutlineBatchMutations } from "./useDocumentOutlineBatchMutations.ts";
import { useDocumentTitleMutations } from "./useDocumentTitleMutations.ts";

export interface DocumentConflictState {
  readonly serverDoc: DocumentRecord | null;
}

const conflictLatestDocMap = new WeakMap<object, DocumentRecord>();
const saveAttemptSequence = new WeakMap<object, number>();
const queuedSaveMutationId = new WeakMap<object, string | null>();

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
  const syncCtx = useOptionalSyncEngine();
  const localSaveContent = useLocalFirstSaveDocumentContent();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const fallbackConflictRef = useRef<DocumentConflictState | null>(null);
  const activeConflictRef = conflictRef ?? fallbackConflictRef;
  const fallbackMutationAck = useDocumentMutationAckTracker();
  const mutationAck = options.mutationAck ?? fallbackMutationAck;

  return useInkadeMutation<DocumentRecord, SaveDocumentVariables>(
    {
      mutationFn: async (apiClient, payload) => {
        const sequence = mutationAck.beginAttempt(payload.targetDocId);
        saveAttemptSequence.set(payload, sequence);
        let queuedMutationId: string | null = null;
        const updated = await saveDocumentContentWithConflictHeal({
          client: apiClient,
          engine: syncCtx?.engine,
          payload,
          conflictLatestDocMap,
          runLocalFirst: async () => {
            const res = await localSaveContent.mutateAsync({
              documentId: payload.targetDocId,
              contentMarkdown: payload.markdown,
              baseVersion: payload.expectedVersion,
              immediate: true,
            });
            queuedMutationId = res.mutationId;
            return res.document ?? (doc && doc.id === payload.targetDocId ? { ...doc, contentMarkdown: payload.markdown } : null);
          },
        });
        queuedSaveMutationId.set(payload, queuedMutationId);
        return updated;
      },
      onSuccessInvalidate: ({ data: updated, variables: vars, queryClient }) => {
        queryClient.setQueryData(inkadeQueryKeys.document(vars.targetDocId), updated);
        return [
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(vars.targetDocId) }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(vars.targetDocId) }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentGraph(vars.targetDocId, 2) }),
        ];
      },
    },
    {
      networkMode: "always",
      onSuccess: (updated, vars) => {
        const sequence = saveAttemptSequence.get(vars) ?? 0;
        const queuedMutationId = queuedSaveMutationId.get(vars) ?? null;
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
          clearStoredEmergencyArticleDraft(workspaceScope, vars.targetDocId);
          clearConflictedEmergencyDraftMarker(workspaceScope, vars.targetDocId);
          onSaveSuccess?.(updated);
          setConflict(null);
          setIsDirty(false);
          setAutosaveStatus("saved");
        } else if (canCommit) {
          clearStoredEmergencyArticleDraft(workspaceScope, vars.targetDocId);
          clearConflictedEmergencyDraftMarker(workspaceScope, vars.targetDocId);
        }
        if (!vars.silent && canCommit) {
          inkadeNotifier.success(t("document.saved"), t("common.version", { version: updated.version }));
        }
      },
      onError: async (err, vars) => {
        const sequence = saveAttemptSequence.get(vars) ?? 0;
        if (err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
          mutationAck.record(vars.targetDocId, { sequence, mutationId: null, outcome: "conflict" });
          if (vars.targetDocId !== documentId) return;
          const cachedLatest = typeof err === "object" && err !== null ? conflictLatestDocMap.get(err) : undefined;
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
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();

  return useInkadeMutation<DocumentRecord, void>(
    {
      mutationFn: async (apiClient) => {
        if (!documentId) throw new Error("Missing documentId");
        return runOnlineWithLocalFirstFallback<DocumentRecord>({
          engine: syncCtx?.engine,
          runOnline: () => apiClient.documents.trash(documentId),
          runLocalFirst: async () =>
            (await localTrashRestore.mutateAsync({ documentId, action: "trash" })).document ?? doc,
        });
      },
      onSuccessInvalidate: ({ queryClient: qc }) => [qc.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() })],
    },
    {
      networkMode: "always",
      onSuccess: (trashed) => {
        const displayTitle = resolveDocumentDisplayTitle(trashed, t("common.untitled"));
        inkadeNotifier.withUndo?.({
          title: t("document.trashedToast", { title: displayTitle }),
          onUndo: async () => {
            await runOnlineWithLocalFirstFallback({
              engine: syncCtx?.engine,
              runOnline: () => client.documents.restore(trashed.id),
              runLocalFirst: async () => (await localTrashRestore.mutateAsync({ documentId: trashed.id, action: "restore" })).document ?? trashed,
            });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(trashed.id) });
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
  const { handlePrimaryOutlineBatch, handleSplitOutlineBatch } = useDocumentOutlineBatchMutations(options);
  const saveMutation = useDocumentSaveContentMutation(options);
  const { updateTitleMutation, commitTitle } = useDocumentTitleMutations(options);
  const trashMutation = useDocumentTrashMutation(options);

  return {
    handlePrimaryOutlineBatch,
    handleSplitOutlineBatch,
    saveMutation,
    updateTitleMutation,
    commitTitle,
    trashMutation,
  };
}
