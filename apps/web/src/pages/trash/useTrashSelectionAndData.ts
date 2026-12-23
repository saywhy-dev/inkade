import {
  executeReplicaFirstQuery,
  readReplicaDocuments,
  useInkadeSpaces,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
import type { DocumentId, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeClient } from "@inkade/sdk/react";
import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import {
  dedupeTrashPages,
  fetchTrashPage,
  removeDocumentFromTrashPages,
  toTrashDeleteTargetKey,
  TRASH_QUERY_KEY,
  type TrashPageChunk,
} from "./trash-pagination.ts";

function useTrashDocumentsInfiniteQuery(emptyErrorMessage: string) {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();

  return useInfiniteQuery<
    TrashPageChunk,
    Error,
    InfiniteData<TrashPageChunk, string | null>,
    typeof TRASH_QUERY_KEY,
    string | null
  >({
    queryKey: TRASH_QUERY_KEY,
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      executeReplicaFirstQuery<TrashPageChunk>({
        syncCtx,
        forceRemote: true,
        fetchRemote: () =>
          fetchTrashPage({
            listPage: (input) => client.documents.listPage(input),
            cursor: pageParam,
          }),
        readReplica: async (replicaStore) => {
          const [meta, trashed] = await Promise.all([
            replicaStore.getMeta(),
            readReplicaDocuments(replicaStore, { trashedOnly: true }),
          ]);
          const hasBootstrap =
            meta?.bootstrapComplete === true ||
            meta?.bootstrapPhase === "hot" ||
            meta?.bootstrapPhase === "full";
          if (!hasBootstrap && trashed.length === 0) return null;
          return {
            documents: trashed,
            total: trashed.length,
            hasMore: false,
            nextCursor: null,
          };
        },
        emptyErrorMessage,
      }),
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
}

export function useTrashSelectionAndData(params: {
  readonly emptyErrorMessage: string;
  readonly pendingRestoreIds: ReadonlySet<DocumentId>;
}) {
  const { emptyErrorMessage, pendingRestoreIds } = params;
  const queryClient = useQueryClient();
  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const docsQuery = useTrashDocumentsInfiniteQuery(emptyErrorMessage);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const spaceById = useMemo(() => {
    const map = new Map<SpaceId, Space>();
    if (spacesQuery.data) {
      for (const space of spacesQuery.data) map.set(space.id, space);
    }
    return map;
  }, [spacesQuery.data]);
  const rawTrashedDocs = useMemo(() => {
    if (!docsQuery.data) return [];
    return dedupeTrashPages(docsQuery.data.pages);
  }, [docsQuery.data]);
  const trashedDocs = useMemo(
    () => rawTrashedDocs.filter((doc) => !pendingRestoreIds.has(doc.id)),
    [pendingRestoreIds, rawTrashedDocs],
  );
  const filteredPendingRestoreCount = rawTrashedDocs.length - trashedDocs.length;
  const totalTrashedCount = useMemo(() => {
    const pages = docsQuery.data?.pages;
    if (!pages || pages.length === 0) return trashedDocs.length;
    const rawTotal = pages[pages.length - 1]?.total ?? rawTrashedDocs.length;
    return Math.max(trashedDocs.length, rawTotal - filteredPendingRestoreCount);
  }, [docsQuery.data, filteredPendingRestoreCount, rawTrashedDocs.length, trashedDocs.length]);
  const visibleSelectedDocs = useMemo(
    () =>
      trashedDocs.filter((doc) =>
        selectedKeys.has(toTrashDeleteTargetKey(doc.id, doc.trashGeneration)),
      ),
    [selectedKeys, trashedDocs],
  );
  const visibleSelectedIds = useMemo(
    () => visibleSelectedDocs.map((doc) => doc.id),
    [visibleSelectedDocs],
  );
  const allSelected = trashedDocs.length > 0 && visibleSelectedDocs.length === trashedDocs.length;

  const removeFromCache = useCallback(
    (documentId: DocumentId) => {
      queryClient.setQueryData<InfiniteData<TrashPageChunk, string | null>>(TRASH_QUERY_KEY, (old) =>
        removeDocumentFromTrashPages(old, documentId),
      );
    },
    [queryClient],
  );
  const removeFromSelectionByIds = useCallback((documentIds: readonly DocumentId[]) => {
    const removedPrefixes = documentIds.map((id) => `${id}\u0000`);
    setSelectedKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (removedPrefixes.some((prefix) => key.startsWith(prefix))) changed = true;
        else next.add(key);
      }
      return changed ? next : prev;
    });
  }, []);
  const removeFromSelectionKeys = useCallback((keys: readonly string[]) => {
    const removed = new Set(keys);
    setSelectedKeys((prev) => {
      if (![...removed].some((key) => prev.has(key))) return prev;
      const next = new Set(prev);
      for (const key of removed) next.delete(key);
      return next;
    });
  }, []);
  const toggleSelected = useCallback((doc: DocumentSummary) => {
    const key = toTrashDeleteTargetKey(doc.id, doc.trashGeneration);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const toggleAll = useCallback(() => {
    setSelectedKeys((prev) => {
      if (trashedDocs.length === 0) return prev;
      const available = new Set(
        trashedDocs.map((doc) => toTrashDeleteTargetKey(doc.id, doc.trashGeneration)),
      );
      const allVisibleSelected = trashedDocs.every((doc) =>
        prev.has(toTrashDeleteTargetKey(doc.id, doc.trashGeneration)),
      );
      return allVisibleSelected
        ? new Set([...prev].filter((key) => !available.has(key)))
        : new Set([...prev, ...available]);
    });
  }, [trashedDocs]);

  return {
    docsQuery,
    spaceById,
    trashedDocs,
    totalTrashedCount,
    selectedKeys,
    visibleSelectedDocs,
    visibleSelectedIds,
    allSelected,
    removeFromCache,
    removeFromSelectionByIds,
    removeFromSelectionKeys,
    toggleSelected,
    toggleAll,
  };
}
