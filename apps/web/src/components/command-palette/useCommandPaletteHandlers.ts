import type { DocumentId, DocumentRecord, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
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
  readonly openDispatchAdeDialog: (payload: {
    readonly documentId: DocumentId;
    readonly documentTitle: string;
    readonly excerpt: string;
  }) => void;
}

export function useCommandPaletteHandlers({
  pathname,
  isDesktopViewport,
  query,
  setQuery,
  activeSpaces,
  resolvedSpace,
  lockedSpaceId,
  setLockedSpaceId,
  quickTagFilter,
  setQuickTagFilter,
  docById,
  onBumpRecentVisits,
  openSplitDocument,
  openDispatchAdeDialog,
}: UseCommandPaletteHandlersOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigate = useNavigate();

  const handleSelectHit = async (hit: CommandPaletteSearchHit): Promise<void> => {
    recordRecentDocVisit(hit.documentId);
    onBumpRecentVisits();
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
        void navigate({
          to: "/daily/$date",
          params: { date: targetDoc.dailyDate },
          search: { nodeId: hit.nodeId },
        });
        return;
      }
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

  const handleDispatchAde = useCallback(
    (documentId: DocumentId, title: string) => {
      const existingDoc = docById.get(documentId);
      if (existingDoc?.kind === "outline" && existingDoc.dailyDate) {
        void navigate({ to: "/daily/$date", params: { date: existingDoc.dailyDate }, search: {} });
      } else {
        void navigate({ to: "/docs/$docId", params: { docId: documentId } });
      }
      openDispatchAdeDialog({
        documentId,
        documentTitle: existingDoc?.title ?? title,
        excerpt: existingDoc?.excerpt || title,
      });
    },
    [docById, navigate, openDispatchAdeDialog],
  );

  const handleTabAction = useCallback(
    (entry: CommandPaletteEntry | null): boolean => {
      const lockAndClear = (spaceId: SpaceId): true => {
        setLockedSpaceId(spaceId);
        setQuery("");
        return true;
      };
      if (entry?.entryType === "action" && entry.action.id.startsWith("go-space:")) {
        const matched = activeSpaces.find((s) => s.id === entry.action.id.slice("go-space:".length));
        if (matched) return lockAndClear(matched.id);
      }
      if (entry?.entryType === "document" && entry.document.spaceId) {
        if (activeSpaces.some((s) => s.id === entry.document.spaceId)) {
          return lockAndClear(entry.document.spaceId);
        }
      }
      if (entry?.entryType === "hit" && activeSpaces.some((s) => s.id === entry.hit.spaceId)) {
        return lockAndClear(entry.hit.spaceId);
      }
      if (resolvedSpace) return lockAndClear(resolvedSpace.id);
      const matched = matchSpaceByQuery(activeSpaces, query);
      return matched ? lockAndClear(matched.id) : false;
    },
    [activeSpaces, query, resolvedSpace, setLockedSpaceId, setQuery],
  );

  const handleBackspaceEmpty = useCallback((): boolean => {
    if (quickTagFilter) {
      setQuickTagFilter(null);
      return true;
    }
    if (!lockedSpaceId) return false;
    setLockedSpaceId(null);
    return true;
  }, [lockedSpaceId, quickTagFilter, setLockedSpaceId, setQuickTagFilter]);

  return {
    handleSelectHit,
    handleSelectDoc,
    handleOpenInSplit,
    handleDispatchAde,
    handleTabAction,
    handleBackspaceEmpty,
  };
}
