import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentRecord,
  type OutlineBatchOperation,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstSaveDocumentContent,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
  recoverFromDocumentVersionConflict,
} from "../shell/document-version-guard.ts";
import { clearStoredEmergencyArticleDraft } from "../shell/unload-draft-persistence.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import {
  isSyncOfflineNow,
  runOnlineWithLocalFirstFallback,
  saveDocumentContentWithConflictHeal,
} from "./document-mutation-helpers.ts";
import type { DocumentDraftMetaPatch } from "./useDocumentMetaMutations.ts";
import { useDocumentOutlineBatchMutations } from "./useDocumentOutlineBatchMutations.ts";

export interface DocumentConflictState {
  readonly serverDoc: DocumentRecord | null;
}

const conflictLatestDocMap = new WeakMap<object, DocumentRecord>();
const titleMutationStartedAt = new WeakMap<object, number>();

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
}

interface SaveDocumentVariables {
  readonly targetDocId: DocumentId;
  readonly markdown: string;
  readonly expectedVersion: number;
  readonly silent?: boolean;
}

interface UpdateTitleVariables {
  readonly targetDocId?: DocumentId | undefined;
  readonly title: string;
  readonly syncBacklinks: boolean;
}

function useDocumentSaveContentMutation(
  options: Pick<
    UseDocumentSaveAndOutlineMutationsOptions,
    "t" | "documentId" | "doc" | "latestDraftRef" | "setConflict" | "setIsDirty" | "setAutosaveStatus" | "onSaveSuccess"
  >,
) {
  const { t, documentId, doc, latestDraftRef, setConflict, setIsDirty, setAutosaveStatus, onSaveSuccess } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localSaveContent = useLocalFirstSaveDocumentContent();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);

  return useInkadeMutation<DocumentRecord, SaveDocumentVariables>(
    {
      mutationFn: (apiClient, payload) =>
        saveDocumentContentWithConflictHeal({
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
            return res.document ?? (doc && doc.id === payload.targetDocId ? { ...doc, contentMarkdown: payload.markdown } : null);
          },
        }),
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
        clearStoredEmergencyArticleDraft(workspaceScope, vars.targetDocId);
        clearConflictedEmergencyDraftMarker(workspaceScope, vars.targetDocId);
        if (vars.targetDocId === documentId) {
          onSaveSuccess?.(updated);
          setConflict(null);
          const stillSameDraft = latestDraftRef.current === vars.markdown;
          setIsDirty(!stillSameDraft);
          setAutosaveStatus(stillSameDraft ? "saved" : "unsaved");
        }
        if (!vars.silent) {
          inkadeNotifier.success(t("document.saved"), t("common.version", { version: updated.version }));
        }
      },
      onError: async (err, vars) => {
        if (vars.targetDocId !== documentId) return;
        if (err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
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
        setAutosaveStatus("unsaved");
        inkadeNotifier.error(t("document.saveFailed"), err);
      },
    },
  );
}

function hasQueryRefreshedAfterTitleMutation(
  query: { readonly state: { readonly dataUpdatedAt: number; readonly data: unknown } },
  startedAt: number,
  updated: DocumentRecord | null,
): boolean {
  if (startedAt <= 0 || query.state.dataUpdatedAt < startedAt) return false;
  if (updated && Array.isArray(query.state.data)) {
    const match = (query.state.data as ReadonlyArray<{ readonly id?: unknown; readonly version?: unknown; readonly title?: unknown }>)
      .find((item) => item && typeof item === "object" && item.id === updated.id);
    if (match && ((typeof match.version === "number" && match.version < updated.version) || match.title !== updated.title)) {
      return false;
    }
  }
  return true;
}

function useDocumentTitleMutations(
  options: Pick<
    UseDocumentSaveAndOutlineMutationsOptions,
    "t" | "documentId" | "doc" | "ensureMaterializedDoc" | "onUpdateDraftMeta" | "onKeepaliveCreateDraft" | "setAutosaveStatus"
  >,
) {
  const { t, documentId, doc, ensureMaterializedDoc, onUpdateDraftMeta, onKeepaliveCreateDraft, setAutosaveStatus } = options;
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  const updateTitleMutation = useInkadeMutation<DocumentRecord | null, UpdateTitleVariables>(
    {
      mutationFn: async (apiClient, payload) => {
        titleMutationStartedAt.set(payload, Date.now());
        const targetId = payload.targetDocId ?? documentId;
        if (!targetId) throw new Error("Missing targetDocId");
        const expectedVersion =
          readCachedDocumentVersion(queryClient, targetId) ??
          (doc?.id === targetId ? doc.version : undefined);
        return runOnlineWithLocalFirstFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () =>
            apiClient.documents.update(targetId, {
              title: payload.title,
              syncBacklinks: payload.syncBacklinks,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            }),
          runLocalFirst: async () =>
            (
              await localPatchMeta.mutateAsync({
                documentId: targetId,
                title: payload.title,
                syncBacklinks: payload.syncBacklinks,
                ...(expectedVersion !== undefined ? { expectedVersion } : {}),
              })
            ).document,
        });
      },
      onSuccessInvalidate: ({ data: updated, variables: vars, queryClient: qc }) => {
        const targetId = vars.targetDocId ?? documentId;
        if (!targetId) return [];
        if (updated) qc.setQueryData(inkadeQueryKeys.document(targetId), updated);
        const startedAt = titleMutationStartedAt.get(vars) ?? 0;
        const needsRefresh = (q: { readonly state: { readonly dataUpdatedAt: number; readonly data: unknown } }) =>
          !hasQueryRefreshedAfterTitleMutation(q, startedAt, updated);
        return [
          qc.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix(), predicate: needsRefresh }),
          qc.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(targetId), predicate: needsRefresh }),
        ];
      },
    },
    {
      networkMode: "always",
      onSuccess: (_updated, vars) => { if ((vars.targetDocId ?? documentId) === documentId) setAutosaveStatus("saved"); },
      onError: async (err, vars) => {
        const targetId = vars.targetDocId ?? documentId;
        if (targetId && isDocumentVersionConflict(err)) {
          await recoverFromDocumentVersionConflict({
            queryClient,
            documentId: targetId,
            t,
            fetchLatest: () => client.documents.get(targetId),
          });
          return;
        }
        inkadeNotifier.error(t("document.titleUpdateFailed"), err);
      },
    },
  );

  const commitTitle = useCallback(
    (payload: UpdateTitleVariables & { readonly keepalive?: boolean | undefined }): void => {
      const candidateTarget = payload.targetDocId && !payload.targetDocId.startsWith("doc_draft_") ? payload.targetDocId : undefined;
      const targetId = candidateTarget ?? documentId;
      if (!targetId) {
        onUpdateDraftMeta?.({ title: payload.title });
        if (payload.keepalive) onKeepaliveCreateDraft?.(payload.title);
        else if (payload.title.trim().length > 0) void ensureMaterializedDoc?.({ title: payload.title });
        return;
      }
      if (payload.keepalive) {
        const expectedVersion =
          readCachedDocumentVersion(queryClient, targetId) ??
          (doc?.id === targetId ? doc.version : undefined);
        const queueTitle = () =>
          localPatchMeta
            .mutateAsync({
              documentId: targetId,
              title: payload.title,
              syncBacklinks: payload.syncBacklinks,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            })
            .catch(() => undefined);
        if (isSyncOfflineNow(syncCtx?.engine) && syncCtx?.engine) {
          void queueTitle();
          return;
        }
        void client.documents
          .update(
            targetId,
            {
              title: payload.title,
              syncBacklinks: payload.syncBacklinks,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
            },
            { keepalive: true },
          )
          .catch((err) => (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine) ? queueTitle() : undefined));
        return;
      }
      updateTitleMutation.mutate({ targetDocId: targetId, title: payload.title, syncBacklinks: payload.syncBacklinks });
    },
    [client.documents, doc, documentId, ensureMaterializedDoc, localPatchMeta, onKeepaliveCreateDraft, onUpdateDraftMeta, queryClient, syncCtx?.engine, updateTitleMutation],
  );

  return { updateTitleMutation, commitTitle };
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
