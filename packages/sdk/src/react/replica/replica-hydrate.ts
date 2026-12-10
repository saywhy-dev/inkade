import type { QueryClient } from "@tanstack/react-query";
import {
  isPlainRecord,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import type { DailyOutlineResponse, ListTasksParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { hydrateDocumentListsFromReplica } from "./replica-hydrate-lists.ts";
import { shouldAcceptReplicaContent } from "./replica-hydrate-freshness.ts";
import { invalidateOnlineDerivedCaches } from "./replica-hydrate-invalidations.ts";
import {
  hasBootstrappedReplica,
  readReplicaDailyOutline,
  readReplicaHighlights,
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
} from "./replica-readers.ts";
import {
  readReplicaDocumentSnapshot,
  readReplicaOutlineSnapshot,
} from "./replica-document-readers.ts";
import { readReplicaWorkspaceSummary } from "./replica-summary.ts";
import { readReplicaTasks } from "./replica-tasks.ts";

export { hydrateDocumentListsFromReplica } from "./replica-hydrate-lists.ts";

export interface HydrateQueryClientFromReplicaOptions {
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly online?: boolean | undefined;
  readonly updatedAt?: number | undefined;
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

function latestNodeUpdate(nodes: readonly OutlineNode[] | undefined): string {
  let latest = "";
  for (const node of nodes ?? []) {
    if (node.updatedAt > latest) latest = node.updatedAt;
  }
  return latest;
}

function outlineNodeSignature(nodes: readonly OutlineNode[] | undefined): string {
  if (!nodes || nodes.length === 0) return "";
  return nodes
    .map((node) =>
      [
        node.id,
        node.updatedAt,
        node.orderKey,
        node.checked ?? "",
        node.contentMarkdown,
        node.noteMarkdown ?? "",
        node.deletedAt ?? "",
      ].join("\u0000"),
    )
    .join("\n");
}

/**
 * Hydrates every targeted document, returning the ids whose cached copy actually differed from the
 * replica. That set — not "a pull happened" — drives list/revision/backlink/counter refetches, so a
 * local title save that already wrote the same version into `QueryCache` before poking sync does
 * not trigger a second round of refetches.
 */
async function hydrateDocumentDetailsFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  targetDocIds: ReadonlySet<DocumentId>,
  hasBootstrap: boolean,
  isOffline: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
  changedDocumentIds?: readonly DocumentId[],
): Promise<Set<DocumentId>> {
  const pulledDocIds = new Set<DocumentId>(changedDocumentIds ?? []);
  const appliedDocumentIds = new Set<DocumentId>();
  for (const docId of targetDocIds) {
    const snapshot = await readReplicaDocumentSnapshot(replicaStore, docId);
    const doc = snapshot?.document ?? null;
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
        appliedDocumentIds.add(docId);
      }
      if (doc.kind === "outline") {
        const outline = await readReplicaOutlineSnapshot(replicaStore, docId, snapshot?.syncSeq);
        const cachedNodes = queryClient.getQueryData<readonly OutlineNode[]>(
          inkadeQueryKeys.outlineNodes(docId),
        );
        if (
          shouldAcceptReplicaContent({
            isOffline,
            pulledNow: pulledDocIds.has(docId),
            cachedDocument: existingCached,
            replicaVersion: doc.version,
            replicaServerAuthoritative: outline.serverAuthoritative,
            replicaBootstrapped: hasBootstrap,
            cachedNodeCount: cachedNodes?.length ?? 0,
            replicaNodeCount: outline.nodes.length,
            cachedLatestNodeUpdate: latestNodeUpdate(cachedNodes),
            replicaLatestNodeUpdate: latestNodeUpdate(outline.nodes),
          })
        ) {
          if (outlineNodeSignature(cachedNodes) !== outlineNodeSignature(outline.nodes)) {
            appliedDocumentIds.add(docId);
          }
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(docId), outline.nodes, setDataOpts);
        }
        if (doc.dailyDate) {
          const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(
            inkadeQueryKeys.dailyOutline(doc.dailyDate),
          );
          if (
            shouldAcceptReplicaContent({
              isOffline,
              pulledNow: pulledDocIds.has(docId),
              cachedDocument: existingDaily?.document,
              replicaVersion: doc.version,
              replicaServerAuthoritative: outline.serverAuthoritative,
              replicaBootstrapped: hasBootstrap,
              cachedNodeCount: existingDaily?.nodes.length ?? 0,
              replicaNodeCount: outline.nodes.length,
              cachedLatestNodeUpdate: latestNodeUpdate(existingDaily?.nodes),
              replicaLatestNodeUpdate: latestNodeUpdate(outline.nodes),
            })
          ) {
            const dailyChanged =
              !existingDaily ||
              existingDaily.document.version !== doc.version ||
              outlineNodeSignature(existingDaily.nodes) !== outlineNodeSignature(outline.nodes);
            if (dailyChanged) appliedDocumentIds.add(docId);
            queryClient.setQueryData(
              inkadeQueryKeys.dailyOutline(doc.dailyDate),
              { document: doc, nodes: outline.nodes, created: false },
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
  return appliedDocumentIds;
}

async function hydrateDailyAndOfflineDerivedCaches(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  hasBootstrap: boolean,
  hasDocs: boolean,
  isOffline: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
  changedDocumentIds?: readonly DocumentId[],
): Promise<ReadonlySet<DocumentId>> {
  const pulledDocIds = new Set<DocumentId>(changedDocumentIds ?? []);
  const appliedDailyDocumentIds = new Set<DocumentId>();
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.dailyPrefix() })) {
    const date = q.queryKey[1];
    if (typeof date !== "string") continue;
    const daily = await readReplicaDailyOutline(replicaStore, date);
    if (!daily) continue;
    const outline = await readReplicaOutlineSnapshot(replicaStore, daily.document.id);
    const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(q.queryKey);
    if (
      shouldAcceptReplicaContent({
        isOffline,
        pulledNow: pulledDocIds.has(daily.document.id),
        cachedDocument: existingDaily?.document,
        replicaVersion: daily.document.version,
        replicaServerAuthoritative: outline.serverAuthoritative,
        replicaBootstrapped: hasBootstrap,
        cachedNodeCount: existingDaily?.nodes.length ?? 0,
        replicaNodeCount: daily.nodes.length,
        cachedLatestNodeUpdate: latestNodeUpdate(existingDaily?.nodes),
        replicaLatestNodeUpdate: latestNodeUpdate(daily.nodes),
      })
    ) {
      const dailyChanged =
        !existingDaily ||
        existingDaily.document.version !== daily.document.version ||
        outlineNodeSignature(existingDaily.nodes) !== outlineNodeSignature(daily.nodes);
      if (dailyChanged) appliedDailyDocumentIds.add(daily.document.id);
      queryClient.setQueryData(q.queryKey, daily, setDataOpts);
    }
  }

  if (!isOffline || (!hasBootstrap && !hasDocs)) return appliedDailyDocumentIds;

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
  return appliedDailyDocumentIds;
}

/** Bootstrap reached its final phase, so derived caches may be refetched. */
function isReplicaSteady(
  meta: { readonly bootstrapComplete?: boolean; readonly bootstrapPhase?: string } | null,
): boolean {
  return meta?.bootstrapComplete === true || meta?.bootstrapPhase === "ready";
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
  const appliedDocumentIds = await hydrateDocumentDetailsFromReplica(
    queryClient,
    replicaStore,
    targetDocIds,
    hasBootstrap,
    isOffline,
    setDataOpts,
    options.changedDocumentIds,
  );
  const appliedDailyDocumentIds = await hydrateDailyAndOfflineDerivedCaches(
    queryClient,
    replicaStore,
    hasBootstrap,
    docEntities.length > 0,
    isOffline,
    setDataOpts,
    options.changedDocumentIds,
  );
  for (const documentId of appliedDailyDocumentIds) appliedDocumentIds.add(documentId);

  if (!isOffline) {
    invalidateOnlineDerivedCaches(queryClient, {
      hasBootstrap,
      replicaSteady: isReplicaSteady(meta),
      ...(options.changedDocumentIds ? { changedDocumentIds: options.changedDocumentIds } : {}),
      appliedDocumentIds,
    });
  }
}
