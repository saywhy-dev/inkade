import type { DocumentId, DocumentRecord } from "@inkade/core";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
} from "../shell/document-version-guard.ts";
import {
  getFollowUpMetaMutationId,
  recordFollowUpMetaMutation,
} from "../shared/mutation-helpers.ts";
import type { UseDocumentSaveAndOutlineMutationsOptions } from "./useDocumentSaveAndOutlineMutations.ts";

interface UpdateTitleVariables {
  readonly targetDocId?: DocumentId | undefined;
  readonly title: string;
  readonly syncBacklinks?: boolean | undefined;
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
      mutationFn: async (_apiClient, payload) => {
        const targetId = payload.targetDocId ?? documentId;
        if (!targetId) throw new Error("Missing targetDocId");
        const expectedVersion =
          readCachedDocumentVersion(queryClient, targetId) ??
          (doc && doc.id === targetId ? doc.version : undefined);
        const followUpMutationId = getFollowUpMetaMutationId(queryClient, targetId, expectedVersion);
        const res = await localPatchMeta.mutateAsync({
          documentId: targetId,
          title: payload.title,
          syncBacklinks: payload.syncBacklinks,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          ...(followUpMutationId ? { followUpMutationId } : {}),
        });
        recordFollowUpMetaMutation(queryClient, targetId, expectedVersion, res);
        return res.document;
      },
      onSuccessInvalidate: ({ data: updated, variables: vars, queryClient: qc }) => {
        const targetId = vars.targetDocId ?? documentId;
        if (!targetId || syncCtx?.engine) return [];
        if (updated) qc.setQueryData(inkadeQueryKeys.document(targetId), updated);
        return inkadeInvalidations.documentChanged(qc, {
          documentId: targetId,
          kind: updated?.kind,
        });
      },
    },
    {
      networkMode: "always",
      onError: (err, vars) => {
        const targetId = vars.targetDocId ?? documentId;
        if (targetId && isDocumentVersionConflict(err)) {
          // local-first-document-meta already converged cache to authoritative server doc on 409.
          presentUserFacingError(undefined, {
            notifier: inkadeNotifier,
            title: t("document.conflictToastTitle"),
            fallbackDescription: t("document.conflictToastDesc"),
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
          (doc && doc.id === targetId ? doc.version : undefined);
        if (syncCtx?.engine) {
          const followUpMutationId = getFollowUpMetaMutationId(queryClient, targetId, expectedVersion);
          void localPatchMeta
            .mutateAsync({
              documentId: targetId,
              title: payload.title,
              syncBacklinks: payload.syncBacklinks,
              ...(expectedVersion !== undefined ? { expectedVersion } : {}),
              ...(followUpMutationId ? { followUpMutationId } : {}),
            })
            .then((res) => recordFollowUpMetaMutation(queryClient, targetId, expectedVersion, res))
            .catch(() => undefined);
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
          .catch(() => undefined);
        return;
      }
      updateTitleMutation.mutate({ targetDocId: targetId, title: payload.title, syncBacklinks: payload.syncBacklinks });
    },
    [client.documents, doc, documentId, ensureMaterializedDoc, localPatchMeta, onKeepaliveCreateDraft, onUpdateDraftMeta, queryClient, syncCtx?.engine, updateTitleMutation],
  );

  return { updateTitleMutation, commitTitle };
}
