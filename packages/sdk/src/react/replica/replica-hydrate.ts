import type { QueryClient } from "@tanstack/react-query";
import {
  isPlainRecord,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import type { DailyOutlineResponse, ListDocumentsParams, ListTasksParams } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  hasBootstrappedReplica,
  readReplicaDailyOutline,
  readReplicaDocument,
  readReplicaDocuments,
  readReplicaHighlights,
  readReplicaOutlineNodes,
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
} from "./replica-readers.ts";
import { buildHydratedInfinitePages } from "./replica-hydrate-pages.ts";
import { readReplicaWorkspaceSummary } from "./replica-summary.ts";
import { readReplicaTasks } from "./replica-tasks.ts";

export interface HydrateQueryClientFromReplicaOptions {
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly online?: boolean | undefined;
  readonly updatedAt?: number | undefined;
}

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

function isTaskListFilterQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "tasks", ListTasksParams] {
  return queryKey.length === 3 && queryKey[0] === "inkade" && queryKey[1] === "tasks" && isPlainRecord(queryKey[2]);
}

function isTemplateListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "templates", { readonly kind?: DocumentKind | undefined }] {
  return queryKey.length === 3 && queryKey[0] === "inkade" && queryKey[1] === "templates" && isPlainRecord(queryKey[2]);
}

function shouldOverwriteDaily(
  isOffline: boolean,
  existing: DailyOutlineResponse | undefined,
  nextVersion: number,
  nextNodeCount: number,
): boolean {
  return (
    isOffline || !existing || nextVersion > existing.document.version ||
    (nextVersion === existing.document.version && nextNodeCount > existing.nodes.length)
  );
}

function mergeMonotonicOnlineDocumentList(
  existing: readonly DocumentSummary[],
  replicaList: readonly DocumentSummary[],
): readonly DocumentSummary[] | null {
  const replicaById = new Map(replicaList.map((doc) => [doc.id, doc] as const));
  let changed = false;
  const next = existing.map((cached) => {
    const incoming = replicaById.get(cached.id);
    if (incoming && incoming.version > cached.version) {
      changed = true;
      return incoming;
    }
    return cached;
  });
  return changed ? next : null;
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
}

function collectTargetDocumentIds(
  queryClient: QueryClient,
  docEntities: readonly StoredSyncEntity[],
  changedDocumentIds?: readonly DocumentId[],
): Set<DocumentId> {
  const targetDocIds = new Set<DocumentId>();
  if (changedDocumentIds && changedDocumentIds.length > 0) {
    for (const id of changedDocumentIds) targetDocIds.add(id);
    return targetDocIds;
  }
  for (const entity of docEntities) targetDocIds.add(entity.entityId as DocumentId);
  const prefixes = [
    inkadeQueryKeys.documentPrefix(),
    inkadeQueryKeys.outlineNodesPrefix(),
    inkadeQueryKeys.highlightsPrefix(),
  ];
  for (const prefix of prefixes) {
    for (const q of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
      if (typeof q.queryKey[1] === "string") targetDocIds.add(q.queryKey[1] as DocumentId);
    }
  }
  return targetDocIds;
}

async function hydrateDocumentDetailsFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  targetDocIds: ReadonlySet<DocumentId>,
  hasBootstrap: boolean,
  isOffline: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
): Promise<void> {
  for (const docId of targetDocIds) {
    const doc = await readReplicaDocument(replicaStore, docId);
    if (doc) {
      const existingCached = queryClient.getQueryData<DocumentRecord>(
        inkadeQueryKeys.document(docId),
      );
      /**
       * Strictly newer only. Equal versions can hold different content (a REST response just
       * fetched from the server vs. a replica that has not pulled yet); accepting the replica
       * on `>=` lets that stale copy evict the authoritative QueryCache entry, so a reload
       * shows an older title. `version` is monotonic for every substantive write since the
       * repository now advances it for metadata changes too.
       */
      if (!existingCached || doc.version > existingCached.version) {
        queryClient.setQueryData(inkadeQueryKeys.document(docId), doc, setDataOpts);
      }
      if (doc.kind === "outline") {
        const nodes = await readReplicaOutlineNodes(replicaStore, docId);
        const cachedNodeLen =
          queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(docId))
            ?.length ?? 0;
        const canOverwriteOutline =
          isOffline ||
          !existingCached ||
          doc.version > existingCached.version ||
          (doc.version === existingCached.version && nodes.length > cachedNodeLen);
        if (canOverwriteOutline) {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(docId), nodes, setDataOpts);
        }
        if (doc.dailyDate) {
          const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(
            inkadeQueryKeys.dailyOutline(doc.dailyDate),
          );
          if (shouldOverwriteDaily(isOffline, existingDaily, doc.version, nodes.length)) {
            queryClient.setQueryData(
              inkadeQueryKeys.dailyOutline(doc.dailyDate),
              { document: doc, nodes, created: false },
              setDataOpts,
            );
          }
        }
      }
    }
    const highlights = await readReplicaHighlights(replicaStore, docId);
    if (hasBootstrap || highlights.length > 0 || doc !== null) {
      queryClient.setQueryData(inkadeQueryKeys.highlights(docId), highlights, setDataOpts);
    }
  }
}

async function hydrateDailyAndOfflineDerivedCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  hasBootstrap: boolean,
  hasDocs: boolean,
  isOffline: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
): Promise<void> {
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.dailyPrefix() })) {
    const date = q.queryKey[1];
    if (typeof date !== "string") continue;
    const daily = await readReplicaDailyOutline(replicaStore, date);
    if (!daily) continue;
    const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(q.queryKey);
    if (shouldOverwriteDaily(isOffline, existingDaily, daily.document.version, daily.nodes.length)) {
      queryClient.setQueryData(q.queryKey, daily, setDataOpts);
    }
  }

  if (!isOffline || (!hasBootstrap && !hasDocs)) return;

  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.tasksPrefix() })) {
    if (!isTaskListFilterQueryKey(q.queryKey)) continue;
    const tasks = await readReplicaTasks(replicaStore, q.queryKey[2]);
    if (tasks !== null) queryClient.setQueryData(q.queryKey, tasks, setDataOpts);
  }
  if (queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.workspaceSummary() })) {
    const summary = await readReplicaWorkspaceSummary(replicaStore);
    if (summary !== null) {
      queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), summary, setDataOpts);
    }
  }
}

function invalidateOnlineDerivedCaches(
  queryClient: QueryClient,
  hasBootstrap: boolean,
  changedDocumentIds?: readonly DocumentId[],
): void {
  const hasChangedDocuments = Boolean(changedDocumentIds && changedDocumentIds.length > 0);
  const replicaHydratedPrefixes: readonly (readonly unknown[])[] = [
    ...(hasChangedDocuments ? [] : [inkadeQueryKeys.documentsPrefix()]),
    inkadeQueryKeys.spacesPrefix(),
    inkadeQueryKeys.savedViews(),
    inkadeQueryKeys.templatesPrefix(),
    inkadeQueryKeys.dailyPrefix(),
    ...(changedDocumentIds ?? []).flatMap((docId) => [
      inkadeQueryKeys.document(docId),
      inkadeQueryKeys.outlineNodes(docId),
      inkadeQueryKeys.highlights(docId),
    ]),
  ];
  for (const queryKey of replicaHydratedPrefixes) {
    void queryClient.invalidateQueries({ queryKey, refetchType: "none" });
  }

  if (hasChangedDocuments && changedDocumentIds) {
    // Online sync ticks intentionally avoid overwriting server-authoritative document lists from
    // the local replica, so once real document mutations land (`sync/push` or `sync/pull`),
    // active document list queries must refetch to converge on the authoritative server version.
    void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
    for (const documentId of changedDocumentIds) {
      inkadeInvalidations.graph(queryClient, documentId);
      inkadeInvalidations.taskChanged(queryClient);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(documentId) });
    }
  } else if (hasBootstrap) {
    inkadeInvalidations.workspaceCounters(queryClient);
    inkadeInvalidations.searchIndex(queryClient);
    inkadeInvalidations.graph(queryClient);
    inkadeInvalidations.taskChanged(queryClient);
  }
}

/**
 * Pushes fresh data from `LocalReplicaStore` into TanStack `QueryClient` and marks affected
 * queries stale without wiping cached views when offline.
 */
export async function hydrateQueryClientFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: HydrateQueryClientFromReplicaOptions = {},
): Promise<void> {
  const [meta, spaces, activeSpaces, savedViews, templates, docEntities] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaSpaces(replicaStore, { includeArchived: true }),
    readReplicaSpaces(replicaStore, { includeArchived: false }),
    readReplicaSavedViews(replicaStore),
    readReplicaTemplates(replicaStore),
    replicaStore.listEntities("document"),
  ]);

  const hasBootstrap = hasBootstrappedReplica(meta);
  const setDataOpts =
    options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  const isOffline = options.online === false;

  const setListSafely = <T,>(queryKey: readonly unknown[], value: T): void => {
    if (isOffline) {
      queryClient.setQueryData(queryKey, value, setDataOpts);
      return;
    }
    if (queryClient.getQueryData(queryKey) === undefined) {
      queryClient.setQueryData(queryKey, value, setDataOpts ?? { updatedAt: 0 });
    }
  };

  if (hasBootstrap || spaces.length > 0) {
    setListSafely(inkadeQueryKeys.spaces(false), activeSpaces);
    setListSafely(inkadeQueryKeys.spaces(true), spaces);
  }
  if (hasBootstrap || savedViews.length > 0) {
    setListSafely(inkadeQueryKeys.savedViews(), savedViews);
  }
  if (hasBootstrap || templates.length > 0) {
    setListSafely(inkadeQueryKeys.templates(undefined), templates);
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.templatesPrefix() })) {
      if (!isTemplateListQueryKey(q.queryKey)) continue;
      const kind = q.queryKey[2].kind;
      if (kind !== undefined) {
        setListSafely(q.queryKey, templates.filter((t) => t.kind === kind));
      }
    }
  }
  if (hasBootstrap || docEntities.length > 0) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore, {
      ...(options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
      online: !isOffline,
    });
  }

  const targetDocIds = collectTargetDocumentIds(queryClient, docEntities, options.changedDocumentIds);
  await hydrateDocumentDetailsFromReplica(
    queryClient,
    replicaStore,
    targetDocIds,
    hasBootstrap,
    isOffline,
    setDataOpts,
  );
  await hydrateDailyAndOfflineDerivedCaches(
    queryClient,
    replicaStore,
    hasBootstrap,
    docEntities.length > 0,
    isOffline,
    setDataOpts,
  );

  if (!isOffline) {
    invalidateOnlineDerivedCaches(queryClient, hasBootstrap, options.changedDocumentIds);
  }
}
