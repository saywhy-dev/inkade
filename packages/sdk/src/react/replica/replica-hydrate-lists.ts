import type { DocumentSummary } from "@inkade/core";
import { isPlainRecord } from "@inkade/core/pure";
import type { QueryClient } from "@tanstack/react-query";
import type { ListDocumentsParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import {
  buildHydratedInfinitePages,
  mergeMonotonicOnlineDocumentList,
  pruneDeletedFromInfiniteDocumentPages,
} from "./replica-hydrate-pages.ts";
import { isInfiniteDocumentListQueryKey } from "../queries/document-cache-helpers.ts";
import { hasBootstrappedReplica, readReplicaDocuments } from "./replica-readers.ts";
import { syncInboxFeedCachesFromReplica } from "./replica-inbox-feed-sync.ts";

async function readServerAuthDocIds(
  replicaStore: LocalReplicaStore,
  docIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const auth = new Set<string>();
  const uniqueIds = [...new Set(docIds)];
  if (uniqueIds.length === 0) return auth;
  const entities = replicaStore.getEntitiesByKeys
    ? await replicaStore.getEntitiesByKeys(uniqueIds.map((id) => `document:${id}`))
    : (await Promise.all(uniqueIds.map((id) => replicaStore.getEntity("document", id)))).filter(
        (entity): entity is NonNullable<typeof entity> => entity !== null,
      );
  for (const entity of entities) {
    if (entity.syncSeq > 0) auth.add(entity.entityId);
  }
  return auth;
}

function isDocumentListFilterQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams] {
  return queryKey.length === 3 && queryKey[0] === "inkade" && queryKey[1] === "documents" && isPlainRecord(queryKey[2]);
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
    readonly activeOnly?: boolean | undefined;
    readonly deletedDocumentIds?: ReadonlySet<string> | undefined;
    readonly deletedSpaceIds?: ReadonlySet<string> | undefined;
    readonly replaceDocumentIds?: ReadonlySet<string> | undefined;
    readonly pulledDocumentIds?: ReadonlySet<string> | undefined;
    readonly serverAuthoritativeIds?: ReadonlySet<string> | undefined;
    readonly hasBootstrap?: boolean | undefined;
    readonly viewerUserId?: string | null | undefined;
  },
): Promise<void> {
  const preserveExistingOnlineLists = options?.online === true;
  const activeOnly = options?.activeOnly === true;
  const deletedDocIds = options?.deletedDocumentIds;
  const deletedSpaceIds = options?.deletedSpaceIds;
  const replaceDocumentIds = options?.replaceDocumentIds;
  const pulledDocumentIds = options?.pulledDocumentIds;
  const hasBootstrap =
    options?.hasBootstrap !== undefined
      ? options.hasBootstrap
      : preserveExistingOnlineLists
        ? hasBootstrappedReplica(await replicaStore.getMeta())
        : false;
  const hasExplicitDeletions =
    (deletedDocIds?.size ?? 0) > 0 || (deletedSpaceIds?.size ?? 0) > 0;
  const hasExplicitReplacements = Boolean(replaceDocumentIds && replaceDocumentIds.size > 0);
  const setDataOpts =
    options?.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  /**
   * Online background sync ticks never replace server-authoritative lists (preserving FTS5 `q`
   * rankings and freshly REST-created docs not yet pulled into the replica), but they do
   * upgrade existing list rows via `shouldAcceptReplicaContent` and prune explicitly deleted docs/spaces.
   */
  const setListSafely = async (
    queryKey: readonly unknown[],
    value: readonly DocumentSummary[],
  ): Promise<void> => {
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
    const baseExisting = hasExplicitDeletions
      ? existing.filter(
          (doc) =>
            !(deletedDocIds?.has(doc.id) || deletedSpaceIds?.has(doc.spaceId)),
        )
      : existing;
    const prunedChanged = baseExisting.length !== existing.length;
    const serverAuthoritativeIds =
      options?.serverAuthoritativeIds ??
      (hasBootstrap
        ? undefined
        : await readServerAuthDocIds(
            replicaStore,
            baseExisting.map((doc) => doc.id),
          ));
    const upgraded = mergeMonotonicOnlineDocumentList(baseExisting, value, {
      replaceDocumentIds,
      pulledDocumentIds,
      serverAuthoritativeIds,
      hasBootstrap,
    });
    if (upgraded) {
      queryClient.setQueryData(queryKey, upgraded, setDataOpts);
    } else if (prunedChanged) {
      queryClient.setQueryData(queryKey, baseExisting, setDataOpts);
    }
  };
  const cachedQueries = queryClient
    .getQueryCache()
    .findAll({
      queryKey: inkadeQueryKeys.documentsPrefix(),
      type: activeOnly ? "active" : "all",
    });

  if (!activeOnly) {
    const defaultList = await readReplicaDocuments(replicaStore, {});
    await setListSafely(inkadeQueryKeys.documents({}), defaultList);
  }

  for (const query of cachedQueries) {
    if (isDocumentListFilterQueryKey(query.queryKey)) {
      const filter = query.queryKey[2];
      if (!activeOnly && Object.keys(filter).length === 0) continue;
      if (
        preserveExistingOnlineLists &&
        filter.trashedOnly === true &&
        !hasExplicitDeletions &&
        !hasExplicitReplacements
      ) {
        continue;
      }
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
      await setListSafely(query.queryKey, filtered);
      continue;
    }
    if ((!preserveExistingOnlineLists || hasExplicitDeletions) && isInfiniteDocumentListQueryKey(query.queryKey)) {
      if (query.state.data === undefined && query.state.fetchStatus === "fetching") {
        continue;
      }
      const filter = query.queryKey[2];
      if (preserveExistingOnlineLists) {
        if (query.state.status === "error" || query.state.data === undefined) {
          continue;
        }
        const pruned = pruneDeletedFromInfiniteDocumentPages(
          query.state.data,
          deletedDocIds,
          deletedSpaceIds,
        );
        if (pruned) {
          queryClient.setQueryData(query.queryKey, pruned, setDataOpts);
        }
        continue;
      }
      const filtered = await readReplicaDocuments(replicaStore, filter);
      queryClient.setQueryData(
        query.queryKey,
        buildHydratedInfinitePages(filtered, filter, query.state.data),
        setDataOpts,
      );
    }
  }
  await syncInboxFeedCachesFromReplica(queryClient, replicaStore, {
    online: options?.online,
    activeOnly,
    deletedDocumentIds: deletedDocIds,
    replaceDocumentIds,
    pulledDocumentIds,
    serverAuthoritativeIds: options?.serverAuthoritativeIds,
    hasBootstrap,
    viewerUserId: options?.viewerUserId,
  });
}

