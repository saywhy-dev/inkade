import type {
  DocumentId,
  DocumentRecord,
  ShareLinkId,
  SpaceId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useCreateShareLinkMutation,
  useInkadeClient,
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
  const queryClient = useQueryClient();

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
    mutationFn: async (properties: Record<string, unknown> | null) => {
      if (!documentId) {
        if (!onUpdateDraftMeta) throw new Error("Missing documentId");
        onUpdateDraftMeta({ properties });
        return null;
      }
      return client.documents.update(documentId, { properties });
    },
    onSuccess: (updated) => {
      if (!updated) return;
      applyDocUpdateToCache(updated, true);
    },
    onError: (err) => inkadeNotifier.error(t("document.saveFailed"), err),
  });

  const updateTagsMutation = useMutation({
    mutationFn: async (tags: readonly string[]) => {
      if (!documentId) {
        if (!onUpdateDraftMeta) throw new Error("Missing documentId");
        onUpdateDraftMeta({ tags: [...tags] });
        return null;
      }
      return client.documents.update(documentId, { tags: [...tags] });
    },
    onSuccess: (updated) => {
      if (!updated) return;
      applyDocUpdateToCache(updated, true);
      inkadeNotifier.success(t("document.tagsUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.tagsUpdateFailed"), err),
  });

  const moveSpaceMutation = useMutation({
    mutationFn: async (spaceId: SpaceId) => {
      if (!documentId) {
        if (!onUpdateDraftMeta) throw new Error("Missing documentId");
        onUpdateDraftMeta({ spaceId });
        return null;
      }
      return client.documents.update(documentId, { spaceId });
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
