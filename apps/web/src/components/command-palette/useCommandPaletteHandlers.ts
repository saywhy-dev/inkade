import {
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  ID_PREFIXES,
  isPrefixedId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import type { DispatchThreadTarget } from "../../features/shell/workspace-shell-store.ts";
import { matchSpaceByQuery, recordRecentDocVisit } from "./command-helpers.ts";
import type { CommandPaletteEntry, CommandPaletteSearchHit } from "./command-palette-types.tsx";

export interface UseCommandPaletteHandlersOptions {
  readonly pathname: string;
  readonly isDesktopViewport: boolean;
  readonly query: string;
  readonly setQuery: (query: string) => void;
  readonly activeSpaces: readonly Space[];
  readonly resolvedSpace: Space | null;
  readonly lockedSpaceId: SpaceId | null;
  readonly setLockedSpaceId: (spaceId: SpaceId | null) => void;
  readonly quickTagFilter: string | null;
  readonly setQuickTagFilter: (tag: string | null) => void;
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly onBumpRecentVisits: () => void;
  readonly openSplitDocument: (docId: DocumentId) => void;
  readonly openDispatchAdeDialog: (target: DispatchThreadTarget) => void;
}

function resolveTabLockSpaceId(
  entry: CommandPaletteEntry | null,
  activeSpaces: readonly Space[],
  resolvedSpace: Space | null,
  query: string,
): SpaceId | null {
  if (entry?.entryType === "action" && entry.action.id.startsWith("go-space:")) {
    const matched = activeSpaces.find((s) => s.id === entry.action.id.slice("go-space:".length));
    if (matched) return matched.id;
  }
  if (entry?.entryType === "document" && entry.document.spaceId) {
    if (activeSpaces.some((s) => s.id === entry.document.spaceId)) return entry.document.spaceId;
  }
  if (entry?.entryType === "hit" && activeSpaces.some((s) => s.id === entry.hit.spaceId)) {
    return entry.hit.spaceId;
  }
  if (resolvedSpace) return resolvedSpace.id;
  return matchSpaceByQuery(activeSpaces, query)?.id ?? null;
}

export function useCommandPaletteHandlers({
  pathname, isDesktopViewport, query, setQuery, activeSpaces, resolvedSpace,
  lockedSpaceId, setLockedSpaceId, quickTagFilter, setQuickTagFilter,
  docById, onBumpRecentVisits, openSplitDocument, openDispatchAdeDialog,
}: UseCommandPaletteHandlersOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigate = useNavigate();
  const navigation = useAppNavigation();

  const handleSelectHit = async (hit: CommandPaletteSearchHit): Promise<void> => {
    if (hit.entityType === "project") {
      void navigate({
        to: "/projects/$projectId",
        params: { projectId: asProjectId(hit.projectId ?? hit.entityId) },
      });
      return;
    }
    if (hit.entityType === "task") {
      const taskId = isPrefixedId(ID_PREFIXES.task, hit.entityId)
        ? asTaskId(hit.entityId)
        : undefined;
      void navigate({
        to: "/tasks",
        ...(taskId ? { search: { taskId } } : {}),
      });
      return;
    }
    if (hit.entityType === "space") {
      const targetSpaceId = isPrefixedId(ID_PREFIXES.space, hit.entityId)
        ? asSpaceId(hit.entityId)
        : hit.spaceId;
      void navigate({
        to: "/spaces/$spaceId",
        params: { spaceId: targetSpaceId },
      });
      return;
    }
    if (!hit.documentId) {
      void navigate({ to: "/library" });
      return;
    }
    recordRecentDocVisit(hit.documentId);
    onBumpRecentVisits();
    if (hit.entityType === "entity_comment") {
      void navigate({
        to: "/docs/$docId",
        params: { docId: hit.documentId },
        search: { comment: asEntityCommentId(hit.entityId) },
      });
      return;
    }
    if (hit.entityType === "outline_node" && hit.nodeId) {
      let targetDoc: DocumentSummary | DocumentRecord | undefined = docById.get(hit.documentId);
      if (!targetDoc) {
        try {
          targetDoc = await client.documents.get(hit.documentId);
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
          targetDoc = undefined;
        }
      }
      if (targetDoc?.kind === "outline" && targetDoc.dailyDate) {
        void navigate({ to: "/daily/$date", params: { date: targetDoc.dailyDate }, search: { nodeId: hit.nodeId } });
        return;
      }
      void navigate({
        to: "/docs/$docId",
        params: { docId: hit.documentId },
        search: { nodeId: hit.nodeId },
      });
      return;
    }
    void navigate({ to: "/docs/$docId", params: { docId: hit.documentId } });
  };

  const handleSelectDoc = (documentId: DocumentId): void => {
    recordRecentDocVisit(documentId);
    onBumpRecentVisits();
    const doc = docById.get(documentId);
    if (doc?.kind === "outline" && doc.dailyDate) {
      void navigate({ to: "/daily/$date", params: { date: doc.dailyDate }, search: {} });
      return;
    }
    void navigate({ to: "/docs/$docId", params: { docId: documentId } });
  };

  const handleOpenInSplit = useCallback(
    (documentId: DocumentId) => {
      recordRecentDocVisit(documentId);
      onBumpRecentVisits();
      openSplitDocument(documentId);
      if (!isDesktopViewport && !pathname.startsWith("/docs/")) {
        void navigate({ to: "/docs/$docId", params: { docId: documentId } });
      }
    },
    [isDesktopViewport, navigate, onBumpRecentVisits, openSplitDocument, pathname],
  );

  const handleOpenInSidePeek = useCallback(
    (documentId: DocumentId) => {
      recordRecentDocVisit(documentId);
      onBumpRecentVisits();
      navigation.openSidePeek(documentId);
    },
    [navigation, onBumpRecentVisits],
  );

  const handleDispatchAde = useCallback(
    (documentId: DocumentId, title: string) => {
      const existingDoc = docById.get(documentId);
      if (existingDoc?.kind === "outline" && existingDoc.dailyDate) {
        void navigate({ to: "/daily/$date", params: { date: existingDoc.dailyDate }, search: {} });
      } else {
        void navigate({ to: "/docs/$docId", params: { docId: documentId } });
      }
      openDispatchAdeDialog({
        target: { entityType: "document", entityId: documentId },
        ...(existingDoc?.spaceId ? { spaceId: existingDoc.spaceId } : {}),
        title: existingDoc?.title ?? title,
        excerpt: existingDoc?.excerpt || title,
      });
    },
    [docById, navigate, openDispatchAdeDialog],
  );

  const handleTabAction = useCallback(
    (entry: CommandPaletteEntry | null): boolean => {
      const targetSpaceId = resolveTabLockSpaceId(entry, activeSpaces, resolvedSpace, query);
      if (!targetSpaceId) return false;
      setLockedSpaceId(targetSpaceId);
      setQuery("");
      return true;
    },
    [activeSpaces, query, resolvedSpace, setLockedSpaceId, setQuery],
  );

  const handleBackspaceEmpty = useCallback((): boolean => {
    if (quickTagFilter) { setQuickTagFilter(null); return true; }
    if (!lockedSpaceId) return false;
    setLockedSpaceId(null);
    return true;
  }, [lockedSpaceId, quickTagFilter, setLockedSpaceId, setQuickTagFilter]);

  return { handleSelectHit, handleSelectDoc, handleOpenInSplit, handleOpenInSidePeek, handleDispatchAde, handleTabAction, handleBackspaceEmpty };
}
