import {
  buildOutlineBlockDeepLink,
  parseOutlineBlockDeepLink,
  type DocumentId,
  type DocumentSummary,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import type { WorkspaceOutlineSearchMatch } from "@inkade/editor";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import type { SplitMode } from "./types.ts";

export interface UseDocumentMirrorAndLinksOptions {
  readonly documentId: DocumentId;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly isLgUp: boolean;
  readonly setHighlightedNodeId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
}

export function useDocumentMirrorAndLinks({
  documentId,
  workspaceDocs,
  isLgUp,
  setHighlightedNodeId,
}: UseDocumentMirrorAndLinksOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const queryClient = useQueryClient();

  const globalSplitOpen = useWorkspaceTabsStore((s) => s.splitOpen);
  const globalSplitMode = useWorkspaceTabsStore((s) => s.splitMode);
  const splitDocId = useWorkspaceTabsStore((s) => s.splitDocId);
  const splitMode: SplitMode = globalSplitOpen ? globalSplitMode : "closed";

  const setSplitMode = useCallback((next: React.SetStateAction<SplitMode>) => {
    const currentState = useWorkspaceTabsStore.getState();
    const prev: SplitMode = currentState.splitOpen ? currentState.splitMode : "closed";
    const resolved = typeof next === "function" ? next(prev) : next;
    currentState.setSplitMode(resolved);
  }, []);

  const setSplitDocId = useCallback((next: React.SetStateAction<DocumentId | null>) => {
    const currentState = useWorkspaceTabsStore.getState();
    const resolved = typeof next === "function" ? next(currentState.splitDocId) : next;
    currentState.setSplitDocId(resolved);
  }, []);

  const handleOpenWikilink = useCallback(
    (targetSlugOrTitle: string, event?: React.MouseEvent): void => {
      const clean = targetSlugOrTitle.split("#")[0]?.trim().toLowerCase() ?? "";
      const matched = workspaceDocs.find(
        (d) =>
          d.id.toLowerCase() === clean ||
          d.slug.toLowerCase() === clean ||
          d.title.toLowerCase() === clean,
      );
      if (matched) {
        if (event && (event.metaKey || event.ctrlKey) && isLgUp) {
          useWorkspaceShellStore.getState().openSplitDocument(matched.id);
          return;
        }
        navigation.openDocument(matched.id);
      } else {
        inkadeNotifier.error(t("document.referencedDocNotFound", { target: targetSlugOrTitle }));
      }
    },
    [isLgUp, navigation, t, workspaceDocs],
  );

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
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: inkadeQueryKeys.outlineNodes(placement.targetDocumentId),
          }),
          queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
        ]);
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
      const uri = deepLinkUri ?? buildOutlineBlockDeepLink(documentId, nodeId);
      inkadeNotifier.success(t("mirrorNode.blockLinkCopiedToast", { link: uri }));
    },
    [documentId, t],
  );

  const handleOpenBlockDeepLink = useCallback(
    (uri: string) => {
      const parsed = parseOutlineBlockDeepLink(uri);
      if (!parsed) return;
      if (parsed.docId === documentId) {
        setHighlightedNodeId(parsed.nodeId);
        return;
      }
      navigation.openDocument(parsed.docId, { nodeId: parsed.nodeId });
    },
    [documentId, navigation, setHighlightedNodeId],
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
    splitMode,
    setSplitMode,
    splitDocId,
    setSplitDocId,
    handleOpenWikilink,
    handleSearchWorkspaceNodes,
    handleCreateOutlineMirror,
    handleCopyBlockLink,
    handleOpenBlockDeepLink,
    handleOpenMirroredSource,
  };
}
