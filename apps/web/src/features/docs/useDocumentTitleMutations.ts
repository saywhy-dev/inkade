import type { DocumentId, DocumentRecord } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
  recoverFromDocumentVersionConflict,
} from "../shell/document-version-guard.ts";
import { isSyncOfflineNow, runOnlineWithLocalFirstFallback } from "./document-mutation-helpers.ts";
import type { UseDocumentSaveAndOutlineMutationsOptions } from "./useDocumentSaveAndOutlineMutations.ts";

const titleMutationStartedAt = new WeakMap<object, number>();

interface UpdateTitleVariables {
  readonly targetDocId?: DocumentId | undefined;
  readonly title: string;
  readonly syncBacklinks: boolean;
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

export function useDocumentTitleMutations(
  options: Pick<
    UseDocumentSaveAndOutlineMutationsOptions,
    "t" | "documentId" | "doc" | "ensureMaterializedDoc" | "onUpdateDraftMeta" | "onKeepaliveCreateDraft"
  >,
) {
  const { t, documentId, doc, ensureMaterializedDoc, onUpdateDraftMeta, onKeepaliveCreateDraft } = options;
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
