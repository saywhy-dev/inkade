import {
  normalizeTagKey,
  type DocumentId,
  type DocumentRecord,
  type ShareLinkId,
  type SpaceId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useCreateShareLinkMutation,
  useInkadeClient,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
  useRevokeShareLinkMutation,
} from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";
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

export function useDocumentMetaMutations({
  t,
  documentId,
  onUpdateDraftMeta,
  shareExpiry,
}: UseDocumentMetaMutationsOptions) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const localPatchMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  const isOfflineNow = (): boolean =>
    Boolean(syncCtx?.engine && syncCtx.engine.getState().online === false) ||
    (typeof navigator !== "undefined" && navigator.onLine === false);

  const applyDocUpdateToCache = (updated: DocumentRecord, includeSummary: boolean): void => {
    queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
    if (includeSummary) {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
    }
  };

  const invalidateShareQueries = (): void => {
    if (documentId) {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinks(documentId) });
    }
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinksPrefix() });
  };

  const updatePropsMutation = useMutation({
    networkMode: "always",
    mutationFn: async (properties: Record<string, unknown> | null) => {
      if (!documentId) {
        if (!onUpdateDraftMeta) throw new Error("Missing documentId");
        onUpdateDraftMeta({ properties });
        return null;
      }
      const queueOfflineProps = async (): Promise<DocumentRecord | null> => {
        if (!syncCtx?.engine) return null;
        const existingDoc = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId));
        const prevProps = existingDoc?.properties ?? {};
        const propertiesPatch: Record<string, unknown> = {};
        for (const key of Object.keys(prevProps)) {
          if (!properties || !(key in properties) || properties[key] === null || properties[key] === undefined) {
            propertiesPatch[key] = null;
          }
        }
        if (properties) {
          for (const [key, value] of Object.entries(properties)) {
            propertiesPatch[key] = value;
          }
        }
        const res = await localPatchMeta.mutateAsync({ documentId, propertiesPatch });
        return res.document;
      };
      if (isOfflineNow() && syncCtx?.engine) {
        return queueOfflineProps();
      }
      try {
        return await client.documents.update(documentId, { properties });
      } catch (err) {
        if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
          return queueOfflineProps();
        }
        throw err;
      }
    },
    onSuccess: (updated) => {
      if (!updated) return;
      applyDocUpdateToCache(updated, true);
    },
    onError: (err) => inkadeNotifier.error(t("document.saveFailed"), err),
  });

  const updateTagsMutation = useMutation({
    networkMode: "always",
    mutationFn: async (tags: readonly string[]) => {
      if (!documentId) {
        if (!onUpdateDraftMeta) throw new Error("Missing documentId");
        onUpdateDraftMeta({ tags: [...tags] });
        return null;
      }
      const queueOfflineTags = async (): Promise<DocumentRecord | null> => {
        if (!syncCtx?.engine) return null;
        const existingDoc = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId));
        const prevTags = existingDoc?.tags ?? [];
        const prevKeys = new Set(prevTags.map(normalizeTagKey));
        const nextKeys = new Set(tags.map(normalizeTagKey));
        const addTags = tags.filter((tag) => !prevKeys.has(normalizeTagKey(tag)));
        const removeTags = prevTags.filter((tag) => !nextKeys.has(normalizeTagKey(tag)));
        const res = await localPatchMeta.mutateAsync({
          documentId,
          ...(addTags.length > 0 ? { addTags } : {}),
          ...(removeTags.length > 0 ? { removeTags } : {}),
        });
        return res.document;
      };
      if (isOfflineNow() && syncCtx?.engine) {
        return queueOfflineTags();
      }
      try {
        return await client.documents.update(documentId, { tags: [...tags] });
      } catch (err) {
        if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
          return queueOfflineTags();
        }
        throw err;
      }
    },
    onSuccess: (updated) => {
      if (!updated) return;
      applyDocUpdateToCache(updated, true);
      inkadeNotifier.success(t("document.tagsUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.tagsUpdateFailed"), err),
  });

  const moveSpaceMutation = useMutation({
    networkMode: "always",
    mutationFn: async (spaceId: SpaceId) => {
      if (!documentId) {
        if (!onUpdateDraftMeta) throw new Error("Missing documentId");
        onUpdateDraftMeta({ spaceId });
        return null;
      }
      const queueOfflineMove = async (): Promise<DocumentRecord | null> => {
        if (!syncCtx?.engine) return null;
        const res = await localPatchMeta.mutateAsync({ documentId, spaceId });
        return res.document;
      };
      if (isOfflineNow() && syncCtx?.engine) {
        return queueOfflineMove();
      }
      try {
        return await client.documents.update(documentId, { spaceId });
      } catch (err) {
        if (syncCtx?.engine && isOfflineOrNetworkFailure(err, syncCtx.engine)) {
          return queueOfflineMove();
        }
        throw err;
      }
    },
    onSuccess: (updated) => {
      if (!updated) return;
      applyDocUpdateToCache(updated, false);
      inkadeNotifier.success(t("document.movedSpace"));
    },
    onError: (err) => inkadeNotifier.error(t("document.moveSpaceFailed"), err),
  });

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
      if (!documentId) return;
      createShareLinkMutation.mutate(buildSharePayload(documentId));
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
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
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
