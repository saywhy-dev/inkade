import { invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import type { DocumentId, DocumentRecord, DocumentStatus, ShareLinkId, SpaceId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useCreateShareLinkMutation,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
  useRevokeShareLinkMutation,
} from "@inkade/client-runtime";
import { presentUserFacingError } from "@inkade/ui";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
} from "../shell/document-version-guard.ts";
import {
  buildPropertiesPatch,
  buildTagsDiffPatch,
  getFollowUpMetaMutationId,
  recordFollowUpMetaMutation,
} from "../shared/mutation-helpers.ts";
import { computeExpiryIso, type ShareExpiryPreset } from "./inspector/helpers.ts";

export interface DocumentIdentityPatch {
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
}

export interface DocumentDraftMetaPatch extends DocumentIdentityPatch {
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
}

export interface UseDocumentMetaMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly ensureMaterializedDoc?: (() => Promise<DocumentRecord | null>) | undefined;
  readonly onUpdateDraftMeta?: ((patch: DocumentDraftMetaPatch) => void) | undefined;
  readonly shareExpiry?: ShareExpiryPreset | undefined;
}

function invalidateDocMetaCaches(
  queryClient: QueryClient,
  updated: DocumentRecord | null,
): readonly unknown[] {
  if (!updated) return [];
  queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
  return inkadeInvalidations.documentChanged(queryClient, {
    documentId: updated.id,
    kind: updated.kind,
  });
}

function useDocumentShareMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
  shareExpiry?: ShareExpiryPreset,
) {
  const queryClient = useQueryClient();
  const invalidateShareQueries = (): void => {
    void invalidateQueryKeys(queryClient, [
      ...(documentId ? [inkadeQueryKeys.shareLinks(documentId)] : []),
      inkadeQueryKeys.shareLinksPrefix(),
    ]);
  };

  const createShareLinkMutation = useCreateShareLinkMutation({
    onSuccess: () => {
      invalidateShareQueries();
      inkadeNotifier.success(t("inspector.shareLinkCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkCreateFailed"), err),
  });

  const buildSharePayload = (targetId: DocumentId) => ({
    documentId: targetId,
    ...(shareExpiry ? { expiresAt: computeExpiryIso(shareExpiry) } : {}),
  });

  const quickShareMutation = {
    ...createShareLinkMutation,
    mutate: () => {
      if (documentId) createShareLinkMutation.mutate(buildSharePayload(documentId));
    },
    mutateAsync: () => {
      if (!documentId) return Promise.reject(new Error("Draft document not yet created"));
      return createShareLinkMutation.mutateAsync(buildSharePayload(documentId));
    },
  };

  const revokeShareLinkMutation = useRevokeShareLinkMutation({
    onSuccess: () => {
      invalidateShareQueries();
      inkadeNotifier.success(t("inspector.shareLinkRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkRevokeFailed"), err),
  });

  return {
    createShareLinkMutation,
    quickShareMutation,
    revokeShareLinkMutation: revokeShareLinkMutation as {
      readonly mutate: (shareLinkId: ShareLinkId) => void;
      readonly mutateAsync: (shareLinkId: ShareLinkId) => Promise<unknown>;
      readonly isPending: boolean;
      readonly variables?: ShareLinkId | undefined;
    },
  };
}

function useDocumentMoveSpaceMutation({
  t,
  documentId,
  onUpdateDraftMeta,
}: Pick<UseDocumentMetaMutationsOptions, "t" | "documentId" | "onUpdateDraftMeta">) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();

  return useInkadeMutation<DocumentRecord | null, SpaceId>(
    {
      mutationFn: async (_client, spaceId) => {
        if (!documentId) {
          if (!onUpdateDraftMeta) throw new Error("Missing documentId");
          onUpdateDraftMeta({ spaceId });
          return null;
        }
        return (await localPatchMeta.mutateAsync({ documentId, spaceId })).document;
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        syncCtx?.engine ? [] : invalidateDocMetaCaches(qc, data),
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        if (updated) inkadeNotifier.success(t("document.movedSpace"));
      },
      onError: (err) => inkadeNotifier.error(t("document.moveSpaceFailed"), err),
    },
  );
}

function useDocumentIdentityMutation({
  t,
  documentId,
  ensureMaterializedDoc,
  onUpdateDraftMeta,
  reportMetaConflict,
}: Pick<UseDocumentMetaMutationsOptions, "t" | "documentId" | "ensureMaterializedDoc" | "onUpdateDraftMeta"> & {
  readonly reportMetaConflict: (err: unknown) => boolean;
}) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();
  return useInkadeMutation<DocumentRecord | null, DocumentIdentityPatch>(
    {
      mutationFn: async (_client, patch) => {
        let targetDocId = documentId;
        if (!targetDocId) {
          const materialized = ensureMaterializedDoc ? await ensureMaterializedDoc() : null;
          if (!materialized) {
            onUpdateDraftMeta?.(patch);
            return null;
          }
          targetDocId = materialized.id;
        }
        const version = readCachedDocumentVersion(queryClient, targetDocId);
        const followUpMutationId = getFollowUpMetaMutationId(queryClient, targetDocId, version);
        const res = await localPatchMeta.mutateAsync({
          documentId: targetDocId,
          ...patch,
          ...(version !== undefined ? { expectedVersion: version } : {}),
          ...(followUpMutationId ? { followUpMutationId } : {}),
        });
        recordFollowUpMetaMutation(queryClient, targetDocId, version, res);
        return res.document;
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        syncCtx?.engine ? [] : invalidateDocMetaCaches(qc, data),
    },
    {
      networkMode: "always",
      onError: (err) => {
        if (reportMetaConflict(err)) return;
        inkadeNotifier.error(t("document.saveFailed"), err);
      },
    },
  );
}

function useDocumentPropsMutation({
  t,
  documentId,
  onUpdateDraftMeta,
  expectedVersion,
  reportMetaConflict,
}: Pick<UseDocumentMetaMutationsOptions, "t" | "documentId" | "onUpdateDraftMeta"> & {
  readonly expectedVersion: () => number | undefined;
  readonly reportMetaConflict: (err: unknown) => boolean;
}) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  return useInkadeMutation<DocumentRecord | null, Record<string, unknown> | null>(
    {
      mutationFn: async (_client, properties) => {
        if (!documentId) {
          if (!onUpdateDraftMeta) throw new Error("Missing documentId");
          onUpdateDraftMeta({ properties });
          return null;
        }
        const version = expectedVersion();
        const existing = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId));
        const propertiesPatch = buildPropertiesPatch(existing?.properties, properties);
        const followUpMutationId = getFollowUpMetaMutationId(queryClient, documentId, version);
        const res = await localPatchMeta.mutateAsync({
          documentId,
          propertiesPatch,
          ...(version !== undefined ? { expectedVersion: version } : {}),
          ...(followUpMutationId ? { followUpMutationId } : {}),
        });
        recordFollowUpMetaMutation(queryClient, documentId, version, res);
        return res.document;
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        syncCtx?.engine ? [] : invalidateDocMetaCaches(qc, data),
    },
    {
      networkMode: "always",
      onError: (err) => {
        if (reportMetaConflict(err)) return;
        inkadeNotifier.error(t("document.saveFailed"), err);
      },
    },
  );
}

export function useDocumentMetaMutations({
  t,
  documentId,
  ensureMaterializedDoc,
  onUpdateDraftMeta,
  shareExpiry,
}: UseDocumentMetaMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  const expectedVersion = (): number | undefined =>
    documentId ? readCachedDocumentVersion(queryClient, documentId) : undefined;

  const reportMetaConflict = (err: unknown): boolean => {
    if (!documentId || !isDocumentVersionConflict(err)) return false;
    // local-first-document-meta already converged cache to authoritative server doc on 409.
    presentUserFacingError(undefined, {
      notifier: inkadeNotifier,
      title: t("document.conflictToastTitle"),
      fallbackDescription: t("document.conflictToastDesc"),
    });
    return true;
  };

  const updatePropsMutation = useDocumentPropsMutation({
    t,
    documentId,
    onUpdateDraftMeta,
    expectedVersion,
    reportMetaConflict,
  });

  const updateTagsMutation = useInkadeMutation<DocumentRecord | null, readonly string[]>(
    {
      mutationFn: async (_client, tags) => {
        if (!documentId) {
          if (!onUpdateDraftMeta) throw new Error("Missing documentId");
          onUpdateDraftMeta({ tags: [...tags] });
          return null;
        }
        const version = expectedVersion();
        const existing = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId));
        const diff = buildTagsDiffPatch(existing?.tags ?? [], tags);
        const followUpMutationId = getFollowUpMetaMutationId(queryClient, documentId, version);
        const res = await localPatchMeta.mutateAsync({
          documentId,
          ...diff,
          ...(version !== undefined ? { expectedVersion: version } : {}),
          ...(followUpMutationId ? { followUpMutationId } : {}),
        });
        recordFollowUpMetaMutation(queryClient, documentId, version, res);
        return res.document;
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) =>
        syncCtx?.engine ? [] : invalidateDocMetaCaches(qc, data),
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        if (updated) inkadeNotifier.success(t("document.tagsUpdated"));
      },
      onError: (err) => {
        if (reportMetaConflict(err)) return;
        inkadeNotifier.error(t("document.tagsUpdateFailed"), err);
      },
    },
  );

  const moveSpaceMutation = useDocumentMoveSpaceMutation({ t, documentId, onUpdateDraftMeta });
  const updateIdentityMutation = useDocumentIdentityMutation({
    t,
    documentId,
    ensureMaterializedDoc,
    onUpdateDraftMeta,
    reportMetaConflict,
  });

  return {
    updatePropsMutation,
    updateTagsMutation,
    updateIdentityMutation,
    moveSpaceMutation,
    ...useDocumentShareMutations(t, documentId, shareExpiry),
  };
}
