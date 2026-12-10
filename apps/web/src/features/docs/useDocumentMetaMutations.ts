import type { DocumentId, DocumentRecord, ShareLinkId, SpaceId } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useCreateShareLinkMutation,
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
  useRevokeShareLinkMutation,
} from "@inkade/sdk/react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  isDocumentVersionConflict,
  readCachedDocumentVersion,
  recoverFromDocumentVersionConflict,
} from "../shell/document-version-guard.ts";
import {
  buildPropertiesPatch,
  buildTagsDiffPatch,
  runOnlineWithLocalFirstFallback,
} from "./document-mutation-helpers.ts";
import { computeExpiryIso, type ShareExpiryPreset } from "./inspector/helpers.ts";

export interface DocumentDraftMetaPatch {
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
}

export interface UseDocumentMetaMutationsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly documentId?: DocumentId | undefined;
  readonly onUpdateDraftMeta?: ((patch: DocumentDraftMetaPatch) => void) | undefined;
  readonly shareExpiry?: ShareExpiryPreset | undefined;
}

function invalidateDocMetaCaches(
  queryClient: QueryClient,
  updated: DocumentRecord | null,
  includeSummary: boolean,
): readonly unknown[] {
  if (!updated) return [];
  queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
  return [
    queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
    ...(includeSummary ? [queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() })] : []),
  ];
}

function useDocumentShareMutations(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  documentId?: DocumentId,
  shareExpiry?: ShareExpiryPreset,
) {
  const queryClient = useQueryClient();
  const invalidateShareQueries = (): void => {
    if (documentId) {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinks(documentId) });
    }
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinksPrefix() });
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
      mutationFn: async (client, spaceId) => {
        if (!documentId) {
          if (!onUpdateDraftMeta) throw new Error("Missing documentId");
          onUpdateDraftMeta({ spaceId });
          return null;
        }
        return runOnlineWithLocalFirstFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () => client.documents.update(documentId, { spaceId }),
          runLocalFirst: async () => (await localPatchMeta.mutateAsync({ documentId, spaceId })).document,
        });
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) => invalidateDocMetaCaches(qc, data, false),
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

export function useDocumentMetaMutations({
  t,
  documentId,
  onUpdateDraftMeta,
  shareExpiry,
}: UseDocumentMetaMutationsOptions) {
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const sdkClient = useInkadeClient();
  const queryClient = useQueryClient();

  const expectedVersion = (): number | undefined =>
    documentId ? readCachedDocumentVersion(queryClient, documentId) : undefined;

  const recoverMetaConflict = async (err: unknown): Promise<boolean> => {
    if (!documentId || !isDocumentVersionConflict(err)) return false;
    await recoverFromDocumentVersionConflict({
      queryClient,
      documentId,
      t,
      fetchLatest: () => sdkClient.documents.get(documentId),
    });
    return true;
  };

  const updatePropsMutation = useInkadeMutation<DocumentRecord | null, Record<string, unknown> | null>(
    {
      mutationFn: async (client, properties) => {
        if (!documentId) {
          if (!onUpdateDraftMeta) throw new Error("Missing documentId");
          onUpdateDraftMeta({ properties });
          return null;
        }
        const version = expectedVersion();
        return runOnlineWithLocalFirstFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () =>
            client.documents.update(documentId, {
              properties,
              ...(version !== undefined ? { expectedVersion: version } : {}),
            }),
          runLocalFirst: async () => {
            const existing = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId));
            const propertiesPatch = buildPropertiesPatch(existing?.properties, properties);
            return (
              await localPatchMeta.mutateAsync({
                documentId,
                propertiesPatch,
                ...(version !== undefined ? { expectedVersion: version } : {}),
              })
            ).document;
          },
        });
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) => invalidateDocMetaCaches(qc, data, true),
    },
    {
      networkMode: "always",
      onError: async (err) => {
        if (await recoverMetaConflict(err)) return;
        inkadeNotifier.error(t("document.saveFailed"), err);
      },
    },
  );

  const updateTagsMutation = useInkadeMutation<DocumentRecord | null, readonly string[]>(
    {
      mutationFn: async (client, tags) => {
        if (!documentId) {
          if (!onUpdateDraftMeta) throw new Error("Missing documentId");
          onUpdateDraftMeta({ tags: [...tags] });
          return null;
        }
        const version = expectedVersion();
        return runOnlineWithLocalFirstFallback<DocumentRecord | null>({
          engine: syncCtx?.engine,
          runOnline: () =>
            client.documents.update(documentId, {
              tags: [...tags],
              ...(version !== undefined ? { expectedVersion: version } : {}),
            }),
          runLocalFirst: async () => {
            const existing = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId));
            const diff = buildTagsDiffPatch(existing?.tags ?? [], tags);
            return (
              await localPatchMeta.mutateAsync({
                documentId,
                ...diff,
                ...(version !== undefined ? { expectedVersion: version } : {}),
              })
            ).document;
          },
        });
      },
      onSuccessInvalidate: ({ data, queryClient: qc }) => invalidateDocMetaCaches(qc, data, true),
    },
    {
      networkMode: "always",
      onSuccess: (updated) => {
        if (updated) inkadeNotifier.success(t("document.tagsUpdated"));
      },
      onError: async (err) => {
        if (await recoverMetaConflict(err)) return;
        inkadeNotifier.error(t("document.tagsUpdateFailed"), err);
      },
    },
  );

  const moveSpaceMutation = useDocumentMoveSpaceMutation({ t, documentId, onUpdateDraftMeta });

  return {
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
    ...useDocumentShareMutations(t, documentId, shareExpiry),
  };
}
