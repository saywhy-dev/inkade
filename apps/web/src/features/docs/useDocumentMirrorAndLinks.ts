import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type OutlineNodeId,
} from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import type { SplitMode } from "./types.ts";

export interface UseDocumentMirrorAndLinksOptions {
  readonly documentId?: DocumentId | undefined;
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
  const navigation = useAppNavigation();

  const {
    handleSearchWorkspaceNodes,
    handleCreateOutlineMirror,
    handleCopyBlockLink,
    handleOpenBlockDeepLink,
    handleOpenMirroredSource,
  } = useOutlineMirrorActions({
    documentId,
    onHighlightLocalNode: setHighlightedNodeId,
  });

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
    (targetSlugOrTitle: string, event?: MouseEvent | React.MouseEvent): void => {
      const clean = targetSlugOrTitle.split("#")[0]?.trim() ?? "";
      const matched = findWorkspaceDocByTarget(workspaceDocs, clean, (d) =>
        resolveDocumentDisplayTitle(d),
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
