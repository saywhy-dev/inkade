import {
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  isPrefixedId,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { readDocumentReplicaFirst } from "../../lib/replica-read-helpers.ts";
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
  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const navigation = useAppNavigation();

  const handleSelectHit = async (hit: CommandPaletteSearchHit): Promise<void> => {
    if (hit.entityType === CORE_ENTITY_TYPES.byKey.Project) {
      navigation.openProject(asProjectId(hit.projectId ?? hit.entityId));
      return;
    }
    if (hit.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      const taskId = isPrefixedId(ID_PREFIXES.task, hit.entityId)
        ? asTaskId(hit.entityId)
        : undefined;
      navigation.openTasks(taskId ? { taskId } : undefined);
      return;
    }
    if (hit.entityType === CORE_ENTITY_TYPES.byKey.Space) {
      const targetSpaceId = isPrefixedId(ID_PREFIXES.space, hit.entityId)
        ? asSpaceId(hit.entityId)
        : hit.spaceId;
      navigation.openSpace(targetSpaceId);
      return;
    }
    if (!hit.documentId) {
      navigation.openLibrary();
      return;
    }
    recordRecentDocVisit(hit.documentId);
    onBumpRecentVisits();
    if (hit.entityType === CORE_ENTITY_TYPES.byKey.EntityComment) {
      navigation.openDocument(hit.documentId, { comment: asEntityCommentId(hit.entityId) });
      return;
    }
    if (hit.entityType === CORE_ENTITY_TYPES.byKey.OutlineNode && hit.nodeId) {
      let targetDoc: DocumentSummary | DocumentRecord | undefined =
        docById.get(hit.documentId) ??
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(hit.documentId));
      if (!targetDoc) {
        try {
          targetDoc = await readDocumentReplicaFirst({
            client,
            documentId: hit.documentId,
            syncCtx,
            queryClient,
          });
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
          targetDoc = undefined;
        }
      }
      if (targetDoc?.kind === DOCUMENT_KINDS.byKey.Outline && targetDoc.dailyDate) {
        navigation.openDaily(targetDoc.dailyDate, { nodeId: hit.nodeId });
        return;
      }
      navigation.openDocument(hit.documentId, { nodeId: hit.nodeId });
      return;
    }
    navigation.openDocument(hit.documentId);
  };

  const handleSelectDoc = (documentId: DocumentId): void => {
    recordRecentDocVisit(documentId);
    onBumpRecentVisits();
    const doc = docById.get(documentId);
    if (doc?.kind === DOCUMENT_KINDS.byKey.Outline && doc.dailyDate) {
      navigation.openDaily(doc.dailyDate);
      return;
    }
    navigation.openDocument(documentId);
  };

  const handleOpenInSplit = useCallback(
    (documentId: DocumentId) => {
      recordRecentDocVisit(documentId);
      onBumpRecentVisits();
      openSplitDocument(documentId);
      if (!isDesktopViewport && !pathname.startsWith("/docs/")) {
        navigation.openDocument(documentId);
      }
    },
    [isDesktopViewport, navigation, onBumpRecentVisits, openSplitDocument, pathname],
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
      if (existingDoc?.kind === DOCUMENT_KINDS.byKey.Outline && existingDoc.dailyDate) {
        navigation.openDaily(existingDoc.dailyDate);
      } else {
        navigation.openDocument(documentId);
      }
      openDispatchAdeDialog({
        target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: documentId },
        ...(existingDoc?.spaceId ? { spaceId: existingDoc.spaceId } : {}),
        title: existingDoc?.title ?? title,
        excerpt: existingDoc?.excerpt || title,
      });
    },
    [docById, navigation, openDispatchAdeDialog],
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
