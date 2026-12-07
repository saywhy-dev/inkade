import {
  markdownToPlainText,
  resolveDocumentDisplayTitle,
  sha256Hex,
  stripLeadingDuplicateTitle,
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useLocalFirstOutlineBatch,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { extractReferencedAttachmentIds } from "@inkade/sync-engine";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import { resolveNewDocWorkspaceScope } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  clearStoredEmergencyArticleDraft,
  executeOutlineBatchWithUnloadSupport,
  usePageUnloadingRef,
} from "../shell/unload-draft-persistence.ts";
import type { DocumentDraftMetaPatch } from "./useDocumentMetaMutations.ts";

export interface DocumentConflictState {
  readonly serverDoc: DocumentRecord | null;
}

const conflictLatestDocMap = new WeakMap<object, DocumentRecord>();

function runDocOutlineBatch(options: {
  readonly execute: () => Promise<BatchOutlineNodesResult>;
  readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
  readonly onFullFailureInvalidate: () => void;
  readonly onPartialOrSuccessInvalidate?: () => void;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<BatchOutlineNodesResult | void> {
  return runDailyOutlineBatchWithRecovery({
    ...options,
    onErrorToast: (message, err) => inkadeNotifier.error(message, err),
  });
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
}

export function useDocumentSaveAndOutlineMutations({
  t,
  documentId,
  doc,
  splitDocId,
  ensureMaterializedDoc,
  onUpdateDraftMeta,
  onOutlineDraftSnapshot,
  onKeepaliveCreateDraft,
  latestDraftRef,
  setConflict,
  setIsDirty,
  setAutosaveStatus,
  onSaveSuccess,
}: UseDocumentSaveAndOutlineMutationsOptions) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const localTrashRestore = useLocalFirstTrashRestoreDocument();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();
  const workspaceScope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
  const isUnloadingRef = usePageUnloadingRef();

  const handlePrimaryOutlineBatch = useCallback(
    async (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> => {
      if (!doc) return;
      if (!documentId) {
        onOutlineDraftSnapshot?.(operations);
        if (isUnloadingRef.current) return;
      }
      const resolvedDocId = documentId ?? (await ensureMaterializedDoc?.({ kind: "outline" }))?.id;
      if (!resolvedDocId) return;
      const runOfflineBatch = async (): Promise<BatchOutlineNodesResult> => {
        const res = await localOutlineBatch.mutateAsync({
          documentId: resolvedDocId,
          operations,
        });
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), res.nodes);
        return {
          documentId: resolvedDocId,
          tempIdMap: res.tempIdMap,
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: res.nodes,
        };
      };
      const isOffline =
        (typeof navigator !== "undefined" && navigator.onLine === false) ||
        Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false);
      const currentNodes =
        queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(resolvedDocId)) ??
        [];
      const engine = syncCtx?.engine ?? null;
      return executeOutlineBatchWithUnloadSupport({
        client,
        documentId: resolvedDocId,
        operations,
        isUnloading: isUnloadingRef.current,
        isOffline,
        workspaceScope,
        currentNodes,
        applyNodesToCache: (nodes) =>
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nodes),
        executeOnlineBatch: () =>
          runDocOutlineBatch({
            execute: () =>
              client.outlineNodes.batch({ documentId: resolvedDocId, operations: [...operations] }),
            applyNodesToCache: (nodes) =>
              queryClient.setQueryData(inkadeQueryKeys.outlineNodes(resolvedDocId), nodes),
            onPartialOrSuccessInvalidate: () =>
              void queryClient.invalidateQueries({
                queryKey: inkadeQueryKeys.document(resolvedDocId),
              }),
            onFullFailureInvalidate: () =>
              void queryClient.invalidateQueries({
                queryKey: inkadeQueryKeys.outlineNodes(resolvedDocId),
              }),
            t,
          }),
        runOfflineBatch: engine ? runOfflineBatch : undefined,
        flushLocalDrafts: engine ? () => engine.flushLocalDraftsNow() : undefined,
        isNetworkFailure: (err) => Boolean(engine && isOfflineOrNetworkFailure(err, engine)),
      });
    },
    [
      client,
      doc,
      documentId,
      ensureMaterializedDoc,
      isUnloadingRef,
      localOutlineBatch,
      onOutlineDraftSnapshot,
      queryClient,
      syncCtx?.engine,
      t,
      workspaceScope,
    ],
  );

  const handleSplitOutlineBatch = useCallback(
    async (operations: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult | void> => {
      if (!splitDocId) return;
      return runDocOutlineBatch({
        execute: () => client.outlineNodes.batch({ documentId: splitDocId, operations: [...operations] }),
        applyNodesToCache: (nodes) => queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDocId), nodes),
        onFullFailureInvalidate: () => void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(splitDocId) }),
        t,
      });
    },
    [client.outlineNodes, queryClient, splitDocId, t],
  );

  const saveMutation = useMutation({
    networkMode: "always",
    mutationFn: async (payload: {
      readonly targetDocId: DocumentId;
      readonly markdown: string;
      readonly expectedVersion: number;
      readonly silent?: boolean;
    }) => {
      const queueOfflineContentSave = async (): Promise<DocumentRecord | null> => {
        if (!syncCtx?.engine) return null;
        const referencedAttachmentIds = extractReferencedAttachmentIds(payload.markdown);
        await syncCtx.engine.enqueueMutation({
          kind: "document.update_content",
          entityId: payload.targetDocId,
          baseVersion: payload.expectedVersion,
          contentMarkdown: payload.markdown,
          contentSha256: sha256Hex(payload.markdown),
          ...(referencedAttachmentIds.length > 0 ? { referencedAttachmentIds } : {}),
        });
        const cached =
          queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(payload.targetDocId)) ??
          (doc && doc.id === payload.targetDocId ? doc : null);
        if (!cached) return null;
        const nowIso = new Date().toISOString();
        const optimistic: DocumentRecord = {
          ...cached,
          contentMarkdown: payload.markdown,
          contentText: markdownToPlainText(payload.markdown),
          updatedAt: nowIso,
        };
        if (syncCtx.replicaStore) {
          const existing = await syncCtx.replicaStore.getEntity("document", payload.targetDocId);
          await syncCtx.replicaStore.applyEntriesMonotonic([
            {
              key: `document:${payload.targetDocId}`,
              entityType: "document",
              entityId: payload.targetDocId,
              spaceId: optimistic.spaceId,
              documentId: optimistic.id,
              syncSeq: existing?.syncSeq ?? 0,
              version: optimistic.version,
              updatedAt: nowIso,
              data: optimistic,
            },
          ]);
        }
        return optimistic;
      };

      if (
        syncCtx?.engine &&
        (syncCtx.engine.getState().online === false ||
          (typeof navigator !== "undefined" && navigator.onLine === false))
      ) {
        const queued = await queueOfflineContentSave();
        if (queued) return queued;
      }

      try {
        return await client.documents.update(payload.targetDocId, {
          contentMarkdown: payload.markdown,
          expectedVersion: payload.expectedVersion,
        });
      } catch (err) {
        if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
          const queued = await queueOfflineContentSave();
          if (queued) return queued;
        }
        if (err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
          const latest = await client.documents.get(payload.targetDocId).catch(() => null);
          if (latest) {
            const normalizedLatest = stripLeadingDuplicateTitle(latest.contentMarkdown, latest.title);
            if (latest.contentMarkdown === payload.markdown || normalizedLatest === payload.markdown) {
              return latest;
            }
            if (typeof err === "object" && err !== null) conflictLatestDocMap.set(err, latest);
          }
        }
        throw err;
      }
    },
    onSuccess: (updated, vars) => {
      clearStoredEmergencyArticleDraft(workspaceScope, vars.targetDocId);
      if (vars.targetDocId === documentId) onSaveSuccess?.(updated);
      queryClient.setQueryData(inkadeQueryKeys.document(vars.targetDocId), updated);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(vars.targetDocId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(vars.targetDocId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentGraph(vars.targetDocId, 2) });
      if (vars.targetDocId === documentId) {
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
          try {
            const latest = await client.documents.get(vars.targetDocId);
            setConflict({ serverDoc: latest });
          } catch {
            // ignore secondary fetch failure
          }
        }
        inkadeNotifier.error(t("document.conflictToastTitle"), t("document.conflictToastDesc"));
        return;
      }
      setAutosaveStatus("unsaved");
      inkadeNotifier.error(t("document.saveFailed"), err);
    },
  });

  const updateTitleMutation = useMutation({
    networkMode: "always",
    mutationFn: async (payload: { readonly targetDocId?: DocumentId | undefined; readonly title: string; readonly syncBacklinks: boolean }) => {
      const targetId = payload.targetDocId ?? documentId;
      if (!targetId) throw new Error("Missing targetDocId");
      const queueOfflineTitleUpdate = async (): Promise<DocumentRecord | null> => {
        if (!syncCtx?.engine) return null;
        const result = await localPatchMeta.mutateAsync({
          documentId: targetId,
          title: payload.title,
          syncBacklinks: payload.syncBacklinks,
        });
        return result.document;
      };
      const isOffline =
        Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false) ||
        (typeof navigator !== "undefined" && navigator.onLine === false);
      if (isOffline && syncCtx?.engine) {
        return queueOfflineTitleUpdate();
      }
      try {
        return await client.documents.update(targetId, { title: payload.title, syncBacklinks: payload.syncBacklinks });
      } catch (err) {
        if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
          return queueOfflineTitleUpdate();
        }
        throw err;
      }
    },
    onSuccess: (updated, vars) => {
      const targetId = vars.targetDocId ?? documentId;
      if (!targetId) return;
      if (updated) {
        queryClient.setQueryData(inkadeQueryKeys.document(targetId), updated);
      }
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(targetId) });
      if (targetId === documentId) setAutosaveStatus("saved");
    },
    onError: (err) => inkadeNotifier.error(t("document.titleUpdateFailed"), err),
  });

  const commitTitle = useCallback(
    (payload: { readonly targetDocId?: DocumentId | undefined; readonly title: string; readonly syncBacklinks: boolean; readonly keepalive?: boolean | undefined }): void => {
      const candidateTarget = payload.targetDocId && !payload.targetDocId.startsWith("doc_draft_") ? payload.targetDocId : undefined;
      const targetId = candidateTarget ?? documentId;
      if (!targetId) {
        onUpdateDraftMeta?.({ title: payload.title });
        if (payload.keepalive) onKeepaliveCreateDraft?.(payload.title);
        else if (payload.title.trim().length > 0) void ensureMaterializedDoc?.({ title: payload.title });
        return;
      }
      if (payload.keepalive) {
        const isOffline =
          Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false) ||
          (typeof navigator !== "undefined" && navigator.onLine === false);
        if (isOffline && syncCtx?.engine) {
          void localPatchMeta
            .mutateAsync({
              documentId: targetId,
              title: payload.title,
              syncBacklinks: payload.syncBacklinks,
            })
            .catch(() => undefined);
          return;
        }
        void client.documents
          .update(targetId, { title: payload.title, syncBacklinks: payload.syncBacklinks }, { keepalive: true })
          .catch((err) => {
            if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
              return localPatchMeta
                .mutateAsync({
                  documentId: targetId,
                  title: payload.title,
                  syncBacklinks: payload.syncBacklinks,
                })
                .catch(() => undefined);
            }
            return undefined;
          });
        return;
      }
      updateTitleMutation.mutate({ targetDocId: targetId, title: payload.title, syncBacklinks: payload.syncBacklinks });
    },
    [client.documents, documentId, ensureMaterializedDoc, localPatchMeta, onKeepaliveCreateDraft, onUpdateDraftMeta, syncCtx?.engine, updateTitleMutation],
  );

  const trashMutation = useMutation({
    networkMode: "always",
    mutationFn: async (): Promise<DocumentRecord> => {
      if (!documentId) throw new Error("Missing documentId");
      const queueOfflineTrash = async (): Promise<DocumentRecord | null> => {
        if (!syncCtx?.engine) return null;
        const result = await localTrashRestore.mutateAsync({ documentId, action: "trash" });
        return result.document;
      };
      const isOffline =
        Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false) ||
        (typeof navigator !== "undefined" && navigator.onLine === false);
      if (isOffline && syncCtx?.engine) {
        const queued = await queueOfflineTrash();
        if (queued) return queued;
      }
      try {
        return await client.documents.trash(documentId);
      } catch (err) {
        if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
          const queued = await queueOfflineTrash();
          if (queued) return queued;
        }
        throw err;
      }
    },
    onSuccess: (trashed) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      const displayTitle = resolveDocumentDisplayTitle(trashed, t("common.untitled"));
      inkadeNotifier.withUndo?.({
        title: t("document.trashedToast", { title: displayTitle }),
        onUndo: async () => {
          const isOffline =
            Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false) ||
            (typeof navigator !== "undefined" && navigator.onLine === false);
          if (isOffline && syncCtx?.engine) {
            await localTrashRestore.mutateAsync({ documentId: trashed.id, action: "restore" });
          } else {
            try {
              await client.documents.restore(trashed.id);
            } catch (err) {
              if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
                await localTrashRestore.mutateAsync({ documentId: trashed.id, action: "restore" });
              } else {
                throw err;
              }
            }
          }
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(trashed.id) });
          inkadeNotifier.success(t("document.restoredToast"), displayTitle);
        },
      });
      navigation.openLibrary();
    },
    onError: (err) => inkadeNotifier.error(t("document.trashFailed"), err),
  });

  return {
    handlePrimaryOutlineBatch,
    handleSplitOutlineBatch,
    saveMutation,
    updateTitleMutation,
    commitTitle,
    trashMutation,
  };
}
