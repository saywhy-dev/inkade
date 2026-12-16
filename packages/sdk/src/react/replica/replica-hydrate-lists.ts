import { isPlainRecord, type DocumentSummary } from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import type { ListDocumentsParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  buildHydratedInfinitePages,
  mergeMonotonicOnlineDocumentList,
} from "./replica-hydrate-pages.ts";
import { readReplicaDocuments } from "./replica-readers.ts";
import { syncInboxFeedCachesFromReplica } from "./replica-inbox-feed-sync.ts";

function isDocumentListFilterQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams] {
  return queryKey.length === 3 && queryKey[0] === "inkade" && queryKey[1] === "documents" && isPlainRecord(queryKey[2]);
}

function isInfiniteDocumentListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams, "infinite"] {
  return (
    queryKey.length === 4 && queryKey[0] === "inkade" && queryKey[1] === "documents" &&
    isPlainRecord(queryKey[2]) && queryKey[3] === "infinite"
  );
}

/**
 * Refreshes every active/cached `documents` query key (including paginated infinite library keys
 * and trashed lists) in `QueryClient` from `LocalReplicaStore` without wiping cached data.
 */
export async function hydrateDocumentListsFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options?: {
    readonly updatedAt?: number | undefined;
    readonly online?: boolean | undefined;
  },
): Promise<void> {
  const isOffline = options?.online === false;
  const preserveExistingOnlineLists = options?.online === true;
  const setDataOpts =
    options?.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  /**
   * Online background sync ticks never replace server-authoritative lists (preserving FTS5 `q`
   * rankings and freshly REST-created docs not yet pulled into the replica), but they do
   * monotonically upgrade existing list rows when the synced replica carries a strictly newer
   * server version (`incoming.version > cached.version`).
   */
  const setListSafely = (
    queryKey: readonly unknown[],
    value: readonly DocumentSummary[],
  ): void => {
    if (!preserveExistingOnlineLists) {
      queryClient.setQueryData(queryKey, value, setDataOpts);
      return;
    }
    if (queryClient.getQueryState(queryKey)?.status === "error") return;
    const existing = queryClient.getQueryData<readonly DocumentSummary[]>(queryKey);
    if (existing === undefined) {
      queryClient.setQueryData(queryKey, value, setDataOpts ?? { updatedAt: 0 });
      return;
    }
    const upgraded = mergeMonotonicOnlineDocumentList(existing, value);
    if (upgraded) {
      queryClient.setQueryData(queryKey, upgraded, setDataOpts);
    }
  };
  const cachedQueries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() });

  const defaultList = await readReplicaDocuments(replicaStore, {});
  setListSafely(inkadeQueryKeys.documents({}), defaultList);

  for (const query of cachedQueries) {
    if (isDocumentListFilterQueryKey(query.queryKey)) {
      const filter = query.queryKey[2];
      if (Object.keys(filter).length === 0) continue;
      if (!isOffline && filter.trashedOnly === true) continue;
      // Online FTS5 search lists (`q`) cannot be replicated by substring matching: never touch
      // an already-populated server search list during an online sync tick.
      if (
        preserveExistingOnlineLists &&
        query.state.data !== undefined &&
        Boolean(filter.q?.trim())
      ) {
        continue;
      }
      const filtered = await readReplicaDocuments(replicaStore, filter);
      setListSafely(query.queryKey, filtered);
      continue;
    }
    if (isOffline && isInfiniteDocumentListQueryKey(query.queryKey)) {
      if (query.state.data === undefined && query.state.fetchStatus === "fetching") {
        continue;
      }
      const filter = query.queryKey[2];
      const filtered = await readReplicaDocuments(replicaStore, filter);
      queryClient.setQueryData(
        query.queryKey,
        buildHydratedInfinitePages(filtered, filter.trashedOnly, query.state.data),
        setDataOpts,
      );
    }
  }
  await syncInboxFeedCachesFromReplica(queryClient, replicaStore, options);
}

