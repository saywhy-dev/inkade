import type { QueryClient } from "@tanstack/react-query";
import {
  isPlainRecord,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { queryAllReplicaEntitiesByAst } from "./replica-ast-query.ts";
import { reconcileTrackedDailyPlaceholders } from "./daily-placeholder-tracker.ts";
import {
  syncCommentCachesFromReplica,
  syncNonDocCachesFromReplica,
} from "./replica-cache-sync.ts";
import {
  readReplicaDocumentSnapshot,
  readReplicaOutlineSnapshot,
} from "./replica-document-readers.ts";
import { shouldAcceptReplicaContent } from "./replica-hydrate-freshness.ts";
import {
  collectChangedNonDocEntityTypes,
  invalidateOnlineDerivedCaches,
} from "./replica-hydrate-invalidations.ts";
import { hydrateDocumentListsFromReplica } from "./replica-hydrate-lists.ts";
import { readReplicaProjectsWithTaskStats } from "./replica-project-stats.ts";
import {
  hasBootstrappedReplica,
  readReplicaDailyOutline,
  readReplicaEntityComments,
  readReplicaPropertySchemas,
  readReplicaSavedViews,
  readReplicaSpaces,
  readReplicaTemplates,
  readReplicaWorkflowStates,
} from "./replica-readers.ts";
import { readReplicaWorkspaceSummary } from "./replica-summary.ts";

export { hydrateDocumentListsFromReplica } from "./replica-hydrate-lists.ts";

export interface HydrateQueryClientFromReplicaOptions {
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly online?: boolean | undefined;
  readonly updatedAt?: number | undefined;
  readonly hasPendingOutbox?: boolean | undefined;
}

function isTemplateListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "templates", { readonly kind?: DocumentKind | undefined }] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "templates" &&
    isPlainRecord(queryKey[2])
  );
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
  for (const prefix of [inkadeQueryKeys.documentPrefix(), inkadeQueryKeys.outlineNodesPrefix()]) {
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

function recordDocVersionIfHigher(
  maxById: Map<string, number>,
  item: unknown,
): void {
  if (!isPlainRecord(item)) return;
  const id = item.id;
  const version = item.version;
  if (typeof id === "string" && typeof version === "number" && Number.isFinite(version)) {
    const prev = maxById.get(id);
    if (prev === undefined || version > prev) {
      maxById.set(id, version);
    }
  }
}

function collectCachedDocumentListMaxVersions(queryClient: QueryClient): Map<string, number> {
  const maxById = new Map<string, number>();
  const recordList = (list: unknown): void => {
    if (Array.isArray(list)) {
      for (const item of list) recordDocVersionIfHigher(maxById, item);
      return;
    }
    if (isPlainRecord(list) && Array.isArray(list.documents)) {
      for (const item of list.documents) recordDocVersionIfHigher(maxById, item);
    }
  };
  for (const [, data] of queryClient.getQueriesData({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    if (isPlainRecord(data) && Array.isArray(data.pages)) {
      for (const page of data.pages) recordList(page);
    } else {
      recordList(data);
    }
  }
  return maxById;
}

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
  const maxListVersions = isOffline ? null : collectCachedDocumentListMaxVersions(queryClient);
  for (const docId of targetDocIds) {
    const snapshot = await readReplicaDocumentSnapshot(replicaStore, docId);
    const doc = snapshot?.document ?? null;
    if (doc) {
      const docKey = inkadeQueryKeys.document(docId);
      const existingCached = queryClient.getQueryData<DocumentRecord>(docKey);
      const maxListVersion = maxListVersions?.get(docId);
      const listHasNewerServerVersion =
        !isOffline && maxListVersion !== undefined && doc.version < maxListVersion;
      if (
        !listHasNewerServerVersion &&
        (isOffline || queryClient.getQueryState(docKey)?.status !== "error") &&
        (!existingCached || doc.version > existingCached.version)
      ) {
        queryClient.setQueryData(docKey, doc, setDataOpts);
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
          if (isOffline || queryClient.getQueryState(inkadeQueryKeys.outlineNodes(docId))?.status !== "error") {
            if (outlineNodeSignature(cachedNodes) !== outlineNodeSignature(outline.nodes)) {
              appliedDocumentIds.add(docId);
            }
            queryClient.setQueryData(inkadeQueryKeys.outlineNodes(docId), outline.nodes, setDataOpts);
          }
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
            if (isOffline || queryClient.getQueryState(inkadeQueryKeys.dailyOutline(doc.dailyDate))?.status !== "error") {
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
    }
      const baseCommentsKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId });
      const comments = await readReplicaEntityComments(replicaStore, { targetType: "document", targetId: docId });
      if (hasBootstrap || comments.length > 0 || doc !== null) {
        if (!queryClient.getQueryCache().find({ queryKey: baseCommentsKey })) {
          queryClient.setQueryData(baseCommentsKey, comments, setDataOpts);
        }
        await syncCommentCachesFromReplica(queryClient, replicaStore, { targetType: "document", targetId: docId }, isOffline ? setDataOpts : { ...(setDataOpts ?? {}), skipUnsettled: true });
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
      if (isOffline || q.state.status !== "error") {
        const dailyChanged =
          !existingDaily ||
          existingDaily.document.version !== daily.document.version ||
          outlineNodeSignature(existingDaily.nodes) !== outlineNodeSignature(daily.nodes);
        if (dailyChanged) appliedDailyDocumentIds.add(daily.document.id);
        queryClient.setQueryData(q.queryKey, daily, setDataOpts);
      }
    }
  }

  if (!isOffline || (!hasBootstrap && !hasDocs)) return appliedDailyDocumentIds;

  await syncNonDocCachesFromReplica(queryClient, replicaStore, undefined, setDataOpts);
  if (queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.workspaceSummary() })) {
    const summary = await readReplicaWorkspaceSummary(replicaStore);
    if (summary !== null) {
      queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), summary, setDataOpts);
    }
  }
  return appliedDailyDocumentIds;
}

function isReplicaSteady(
  meta: { readonly bootstrapComplete?: boolean; readonly bootstrapPhase?: string } | null,
): boolean {
  return meta?.bootstrapComplete === true || meta?.bootstrapPhase === "ready";
}

async function hydrateOnlineNonDocDeltasAndInvalidate(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly meta: Parameters<typeof collectChangedNonDocEntityTypes>[2];
  readonly hasBootstrap: boolean;
  readonly options: HydrateQueryClientFromReplicaOptions;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
  readonly appliedDocumentIds: ReadonlySet<DocumentId>;
}): Promise<void> {
  const { queryClient, replicaStore, meta, hasBootstrap, options, setDataOpts, appliedDocumentIds } =
    params;
  const hasPendingOutbox = options.hasPendingOutbox === true;
  const changedNonDocEntityTypes = await collectChangedNonDocEntityTypes(
    queryClient,
    replicaStore,
    meta,
    false,
    hasPendingOutbox,
  );
  if (!hasPendingOutbox && changedNonDocEntityTypes.size > 0) {
    await syncNonDocCachesFromReplica(
      queryClient,
      replicaStore,
      changedNonDocEntityTypes,
      { ...(setDataOpts ?? {}), skipUnsettled: true },
    );
  }
  invalidateOnlineDerivedCaches(queryClient, {
    hasBootstrap,
    replicaSteady: isReplicaSteady(meta),
    ...(options.changedDocumentIds ? { changedDocumentIds: options.changedDocumentIds } : {}),
    appliedDocumentIds,
    changedNonDocEntityTypes,
    hasPendingOutbox,
  });
}

/** Pushes fresh V2 data from `LocalReplicaStore` into `QueryClient` without wiping offline views. */
export async function hydrateQueryClientFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: HydrateQueryClientFromReplicaOptions = {},
): Promise<void> {
  const [meta, spaces, activeSpaces, projects, workflowStates, propertySchemas, savedViews, templates, docEntities] =
    await Promise.all([
      replicaStore.getMeta(),
      readReplicaSpaces(replicaStore, { includeArchived: true }),
      readReplicaSpaces(replicaStore, { includeArchived: false }),
      readReplicaProjectsWithTaskStats(replicaStore),
      readReplicaWorkflowStates(replicaStore),
      readReplicaPropertySchemas(replicaStore),
      readReplicaSavedViews(replicaStore),
      readReplicaTemplates(replicaStore),
      queryAllReplicaEntitiesByAst(
        replicaStore,
        { entityTypes: ["document"], includeSystem: true, includeTrashed: true },
        () => replicaStore.listEntities("document"),
      ),
    ]);

  const hasBootstrap = hasBootstrappedReplica(meta);
  const setDataOpts =
    options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  const isOffline = options.online === false;
  await reconcileTrackedDailyPlaceholders(queryClient, replicaStore, setDataOpts);

  const setListSafely = <T,>(queryKey: readonly unknown[], value: T): void => {
    if (isOffline) { queryClient.setQueryData(queryKey, value, setDataOpts); return; }
    if (queryClient.getQueryState(queryKey)?.status === "error") return;
    if (queryClient.getQueryData(queryKey) === undefined) {
      queryClient.setQueryData(queryKey, value, setDataOpts ?? { updatedAt: 0 });
    }
  };

  if (hasBootstrap || spaces.length > 0) {
    setListSafely(inkadeQueryKeys.spaces(false), activeSpaces);
    setListSafely(inkadeQueryKeys.spaces(true), spaces);
  }
  if (hasBootstrap || projects.length > 0) {
    setListSafely(inkadeQueryKeys.projects({}), projects);
  }
  if (hasBootstrap || workflowStates.length > 0) {
    setListSafely(inkadeQueryKeys.workflowStates({}), workflowStates);
  }
  if (hasBootstrap || propertySchemas.length > 0) {
    setListSafely(inkadeQueryKeys.propertySchemas({}), propertySchemas);
  }
  if (hasBootstrap || savedViews.length > 0) {
    setListSafely(inkadeQueryKeys.savedViews(), savedViews);
  }
  if (hasBootstrap || templates.length > 0) {
    setListSafely(inkadeQueryKeys.templates(undefined), templates);
    for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.templatesPrefix() })) {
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
    await hydrateOnlineNonDocDeltasAndInvalidate({
      queryClient,
      replicaStore,
      meta,
      hasBootstrap,
      options,
      setDataOpts,
      appliedDocumentIds,
    });
  }
}
