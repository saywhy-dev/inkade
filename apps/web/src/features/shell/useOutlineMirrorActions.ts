import {
  buildOutlineBlockDeepLink,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
  parseOutlineBlockDeepLink,
} from "@inkade/core";
import type { WorkspaceOutlineSearchMatch } from "@inkade/editor";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { copyTextWithHostFallback } from "./embed-host-bridge.ts";
import { useAppNavigation } from "./navigation.ts";
import { inkadeNotifier } from "./notifier.ts";

export interface UseOutlineMirrorActionsOptions {
  readonly documentId: DocumentId | null | undefined;
  readonly onHighlightLocalNode?: ((nodeId: OutlineNodeId) => void) | undefined;
}

export function useOutlineMirrorActions({
  documentId,
  onHighlightLocalNode,
}: UseOutlineMirrorActionsOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();

  const handleSearchWorkspaceNodes = useCallback(
    async (query: string): Promise<readonly WorkspaceOutlineSearchMatch[]> => {
      const res = await client.outlineNodes.search(query, 20);
      return res.map((m) => ({
        node: m.node,
        documentId: m.documentId,
        documentTitle: m.documentTitle,
      }));
    },
    [client],
  );

  const handleCreateOutlineMirror = useCallback(
    async (
      sourceNode: OutlineNode,
      placement: {
        readonly targetDocumentId: DocumentId;
        readonly parentNodeId?: OutlineNodeId | null | undefined;
        readonly afterNodeId?: OutlineNodeId | undefined;
      },
    ): Promise<OutlineNode | void> => {
      try {
        const res = await client.outlineNodes.mirror(sourceNode.id, {
          targetDocumentId: placement.targetDocumentId,
          parentNodeId: placement.parentNodeId ?? null,
          ...(placement.afterNodeId ? { afterNodeId: placement.afterNodeId } : {}),
        });
        const invalidations: Array<Promise<void>> = [
          queryClient.invalidateQueries({
            queryKey: inkadeQueryKeys.outlineNodes(placement.targetDocumentId),
          }),
          queryClient.invalidateQueries({
            queryKey: [...inkadeQueryKeys.all, "daily"],
          }),
          queryClient.invalidateQueries({
            queryKey: [...inkadeQueryKeys.all, "tasks"],
          }),
          queryClient.invalidateQueries({
            queryKey: inkadeQueryKeys.workspaceSummary(),
          }),
        ];
        if (documentId) {
          invalidations.push(
            queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
          );
        }
        await Promise.all(invalidations);
        inkadeNotifier.success(t("mirrorNode.mirrorCreatedToast"));
        return res.node;
      } catch (err) {
        if (err instanceof InkadeApiError && err.code === "INVALID_PARENT_CYCLE") {
          inkadeNotifier.error(t("mirrorNode.mirrorCycleErrorToast"), err);
        } else {
          inkadeNotifier.error(t("mirrorNode.mirrorCreateFailedToast"), err);
        }
      }
    },
    [client, documentId, queryClient, t],
  );

  const handleCopyBlockLink = useCallback(
    (nodeId: OutlineNodeId, deepLinkUri?: string) => {
      const uri = deepLinkUri ?? (documentId ? buildOutlineBlockDeepLink(documentId, nodeId) : null);
      if (!uri) return;
      void copyTextWithHostFallback(uri)
        .then((copied) => {
          if (copied) {
            inkadeNotifier.success(t("mirrorNode.blockLinkCopiedToast", { link: uri }));
          } else {
            inkadeNotifier.error(t("controlUi.copyFailed"), t("common.pleaseRetry"));
          }
        })
        .catch((err: unknown) => {
          inkadeNotifier.error(t("controlUi.copyFailed"), err);
        });
    },
    [documentId, t],
  );

  const handleOpenBlockDeepLink = useCallback(
    (uri: string) => {
      const parsed = parseOutlineBlockDeepLink(uri);
      if (!parsed) return;
      if (documentId && parsed.docId === documentId && onHighlightLocalNode) {
        onHighlightLocalNode(parsed.nodeId);
        return;
      }
      navigation.openDocument(parsed.docId, { nodeId: parsed.nodeId });
    },
    [documentId, navigation, onHighlightLocalNode],
  );

  const handleOpenMirroredSource = useCallback(
    async (mirrorOfNodeId: OutlineNodeId) => {
      const matches = await client.outlineNodes.search(mirrorOfNodeId, 5).catch(() => []);
      const found = matches.find((m) => m.node.id === mirrorOfNodeId);
      if (found) {
        navigation.openDocument(found.documentId, { nodeId: mirrorOfNodeId });
      }
    },
    [client, navigation],
  );

  return {
    handleSearchWorkspaceNodes,
    handleCreateOutlineMirror,
    handleCopyBlockLink,
    handleOpenBlockDeepLink,
    handleOpenMirroredSource,
  };
}
