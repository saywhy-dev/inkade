import {
  asEntityCommentId,
  asOutlineNodeId,
  ID_PREFIXES,
  isPrefixedId,
  resolveDocumentDisplayTitle,
  safeDecodeUriComponent,
  type DocumentId,
  type DocumentSummary,
  type OutlineNodeId,
} from "@inkade/core";
import { findWorkspaceDocByTarget } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback } from "react";
import { useAppNavigation, useIsInsideSidePeek } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useOutlineMirrorActions } from "../shell/useOutlineMirrorActions.ts";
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
  setHighlightedNodeId,
}: UseDocumentMirrorAndLinksOptions) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const insideSidePeek = useIsInsideSidePeek();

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
      const hashIdx = targetSlugOrTitle.indexOf("#");
      const clean = (hashIdx >= 0 ? targetSlugOrTitle.slice(0, hashIdx) : targetSlugOrTitle).trim();
      const rawFragment = hashIdx >= 0 ? targetSlugOrTitle.slice(hashIdx + 1).trim() : "";
      const fragment = rawFragment ? safeDecodeUriComponent(rawFragment) : "";
      const matched = findWorkspaceDocByTarget(workspaceDocs, clean, (d) =>
        resolveDocumentDisplayTitle(d),
      );
      if (matched) {
        const anchorOptions = fragment
          ? isPrefixedId(ID_PREFIXES.outlineNode, fragment)
            ? { nodeId: asOutlineNodeId(fragment) }
            : isPrefixedId(ID_PREFIXES.entityComment, fragment)
              ? { comment: asEntityCommentId(fragment) }
              : { heading: fragment }
          : undefined;
        if (event && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          navigation.openSidePeek(matched.id, {
            ...(insideSidePeek ? { drillDown: true } : {}),
            ...anchorOptions,
          });
          return;
        }
        if (insideSidePeek) {
          navigation.openSidePeek(matched.id, { drillDown: true, ...anchorOptions });
          return;
        }
        navigation.openDocument(matched.id, anchorOptions);
      } else {
        inkadeNotifier.error(t("document.referencedDocNotFound", { target: targetSlugOrTitle }));
      }
    },
    [insideSidePeek, navigation, t, workspaceDocs],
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
