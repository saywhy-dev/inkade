import type {
  DocumentId,
  DocumentRecord,
  DocumentRevision,
  ShareLinkId,
  SpaceId,
  ThreadBindingId,
  UnlinkedMentionItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { computeExpiryIso, insertWikilinkOnce, type ShareExpiryPreset } from "./helpers.ts";

export interface UseInspectorMutationsOptions {
  readonly doc: DocumentRecord | null;
  readonly docId: DocumentId | null;
  readonly graphDepth: 1 | 2;
  readonly shareExpiry: ShareExpiryPreset;
  readonly setLinkingMentionKey: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setSelectedRevision: React.Dispatch<React.SetStateAction<DocumentRevision | null>>;
}

export function useInspectorMutations({
  doc,
  docId,
  graphDepth,
  shareExpiry,
  setLinkingMentionKey,
  setSelectedRevision,
}: UseInspectorMutationsOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();

  const invalidateDocQueries = (updated: DocumentRecord): void => {
    queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
    void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
  };

  const updatePropsMutation = useMutation({
    mutationFn: (properties: Record<string, unknown> | null) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.update(docId, { properties });
    },
    onSuccess: (updated) => {
      invalidateDocQueries(updated);
    },
    onError: (err) => inkadeNotifier.error(t("document.saveFailed"), err),
  });

  const updateTagsMutation = useMutation({
    mutationFn: (tags: readonly string[]) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.update(docId, { tags: [...tags] });
    },
    onSuccess: (updated) => {
      invalidateDocQueries(updated);
      inkadeNotifier.success(t("document.tagsUpdated"));
    },
    onError: (err) => inkadeNotifier.error(t("document.tagsUpdateFailed"), err),
  });

  const moveSpaceMutation = useMutation({
    mutationFn: (spaceId: SpaceId) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.update(docId, { spaceId });
    },
    onSuccess: (updated) => {
      invalidateDocQueries(updated);
      inkadeNotifier.success(t("document.movedSpace"));
    },
    onError: (err) => inkadeNotifier.error(t("document.moveSpaceFailed"), err),
  });

  const markReadMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) =>
      client.threadBindings.update(bindingId, { unreadResult: false }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
    },
    onError: (err) => inkadeNotifier.error(t("inspector.markReadFailed"), err),
  });

  const unbindMutation = useMutation({
    mutationFn: (bindingId: ThreadBindingId) => client.threadBindings.delete(bindingId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: [...inkadeQueryKeys.all, "thread-bindings"],
      });
      inkadeNotifier.success(t("inspector.unboundThread"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.unbindFailed"), err),
  });

  const restoreMutation = useMutation({
    mutationFn: (version: number) => {
      if (!docId) throw new Error("Missing docId");
      return client.documents.restoreRevision(docId, version);
    },
    onSuccess: (restored) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(restored.id) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(restored.id) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(restored.id) });
      if (doc?.dailyDate) {
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.dailyOutline(doc.dailyDate),
        });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      setSelectedRevision(null);
      inkadeNotifier.success(
        t("inspector.restoredToVersion", { version: restored.version }),
        t("inspector.restoredSnapshotDesc"),
      );
    },
    onError: (err) => inkadeNotifier.error(t("inspector.restoreRevisionFailed"), err),
  });

  const linkMentionMutation = useMutation({
    mutationFn: async (mention: UnlinkedMentionItem) => {
      if (!doc) return;
      if (mention.nodeId) {
        const nodes = await client.outlineNodes.list(mention.documentId);
        const targetNode = nodes.find((n) => n.id === mention.nodeId);
        if (!targetNode) throw new Error(t("inspector.mentionSourceMissing"));
        const updatedText = insertWikilinkOnce(targetNode.contentMarkdown, doc.title);
        if (!updatedText) throw new Error(t("inspector.mentionTextMissing"));
        await client.outlineNodes.update(targetNode.id, { contentMarkdown: updatedText });
      } else {
        const sourceDoc = await client.documents.get(mention.documentId);
        const updatedMd = insertWikilinkOnce(sourceDoc.contentMarkdown, doc.title);
        if (!updatedMd) throw new Error(t("inspector.mentionTextMissing"));
        await client.documents.update(sourceDoc.id, {
          contentMarkdown: updatedMd,
          expectedVersion: sourceDoc.version,
        });
      }
    },
    onSuccess: () => {
      setLinkingMentionKey(null);
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(docId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.unlinkedMentions(docId) });
        void queryClient.invalidateQueries({
          queryKey: inkadeQueryKeys.documentGraph(docId, graphDepth),
        });
      }
      inkadeNotifier.success(t("reader.linkedMentionToast"));
    },
    onError: (err) => {
      setLinkingMentionKey(null);
      inkadeNotifier.error(t("reader.linkMentionFailed"), err);
    },
  });

  const createShareMutation = useMutation({
    mutationFn: () => {
      if (!docId) throw new Error("Missing docId");
      return client.shareLinks.create({
        documentId: docId,
        expiresAt: computeExpiryIso(shareExpiry),
      });
    },
    onSuccess: () => {
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinks(docId) });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "share-links"] });
      inkadeNotifier.success(t("inspector.shareLinkCreated"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkCreateFailed"), err),
  });

  const revokeShareMutation = useMutation({
    mutationFn: (shareLinkId: ShareLinkId) => client.shareLinks.revoke(shareLinkId),
    onSuccess: () => {
      if (docId) {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.shareLinks(docId) });
      }
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "share-links"] });
      inkadeNotifier.success(t("inspector.shareLinkRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkRevokeFailed"), err),
  });

  return {
    updatePropsMutation,
    updateTagsMutation,
    moveSpaceMutation,
    markReadMutation,
    unbindMutation,
    restoreMutation,
    linkMentionMutation,
    createShareMutation,
    revokeShareMutation,
  };
}
