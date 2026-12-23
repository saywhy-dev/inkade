import type { QueryClient } from "@tanstack/react-query";
import type {
  DocumentId,
  DocumentRecord,
  OpenEntityType,
  OutlineNode,
} from "@inkade/core";
import { CORE_ENTITY_TYPES, DOCUMENT_KINDS, isPlainRecord } from "@inkade/core/pure";
import type { LocalReplicaStore, ReplicaSyncMeta } from "@inkade/sync-engine";
import type { DailyOutlineResponse } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { queryReplicaSinglePageByAst } from "./replica-ast-query.ts";
import { reconcileTrackedDailyPlaceholders } from "./daily-placeholder-tracker.ts";
import {
  syncCommentCachesFromReplica,
  syncEntityLinkCachesFromReplica,
  syncEntityTagQueriesFromReplica,
  syncNonDocCachesFromReplica,
  syncTaskCachesFromReplica,
} from "./replica-cache-sync.ts";
import {
  normalizeStoredDocument,
  readReplicaDocumentSnapshot,
  readReplicaOutlineSnapshot,
} from "./replica-document-readers.ts";
import { parseStoredEntity } from "./replica-reader-primitives.ts";
import {
  collectActiveDeltaTargets,
  isTemplateListQueryKey,
  reconcileActiveComments,
  reconcileActiveMetadataCollections,
  reconcileActiveSpacesAndProjects,
} from "./replica-hydrate-active-collections.ts";
import {
  shouldAcceptMonotonicEntity,
  shouldAcceptReplicaContent,
} from "./replica-hydrate-freshness.ts";
import { invalidateOnlineDerivedCaches } from "./replica-hydrate-invalidations.ts";
import { hydrateDocumentListsFromReplica } from "./replica-hydrate-lists.ts";
import { syncInboxFeedCachesFromReplica } from "./replica-inbox-feed-sync.ts";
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
import {
  matchesDirtySyncedQuery,
  resolveDirtyDelta,
  type SyncReplicaHydrationDelta,
} from "./synced-entity-registry.ts";

export { hydrateDocumentListsFromReplica } from "./replica-hydrate-lists.ts";

export interface HydrateQueryClientFromReplicaOptions {
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly delta?: SyncReplicaHydrationDelta | undefined;
  readonly online?: boolean | undefined;
  readonly updatedAt?: number | undefined;
  readonly hasPendingOutbox?: boolean | undefined;
}

function isReplicaSteady(meta: ReplicaSyncMeta | null): boolean {
  return meta?.bootstrapComplete === true || meta?.bootstrapPhase === "ready";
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

function hasDocumentRecordChanged(
  prev: DocumentRecord | undefined,
  next: DocumentRecord,
): boolean {
  if (!prev) return true;
  if (
    prev.version !== next.version ||
    prev.updatedAt !== next.updatedAt ||
    prev.title !== next.title ||
    prev.contentMarkdown !== next.contentMarkdown ||
    prev.spaceId !== next.spaceId ||
    prev.trashedAt !== next.trashedAt ||
    prev.pinned !== next.pinned ||
    prev.unreadAgentUpdate !== next.unreadAgentUpdate ||
    prev.docStatus !== next.docStatus ||
    prev.icon !== next.icon ||
    prev.lastEditedByType !== next.lastEditedByType ||
    prev.tags.length !== next.tags.length ||
    prev.tags.some((t, i) => t !== next.tags[i])
  ) {
    return true;
  }
  const prevTriage = prev.triage;
  const nextTriage = next.triage;
  return (
    Boolean(prevTriage?.archived) !== Boolean(nextTriage?.archived) ||
    (prevTriage?.snoozedUntil ?? null) !== (nextTriage?.snoozedUntil ?? null) ||
    Boolean(prevTriage?.markedUnread) !== Boolean(nextTriage?.markedUnread) ||
    (prevTriage?.noteMarkdown ?? null) !== (nextTriage?.noteMarkdown ?? null)
  );
}

function recordDocVersionIfHigher(maxById: Map<string, number>, item: unknown): void {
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
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    const data = q.state.data;
    if (Array.isArray(data)) {
      for (const item of data) recordDocVersionIfHigher(maxById, item);
    } else if (isPlainRecord(data) && Array.isArray(data.pages)) {
      for (const page of data.pages) {
        if (isPlainRecord(page) && Array.isArray(page.documents)) {
          for (const item of page.documents) recordDocVersionIfHigher(maxById, item);
        }
      }
    }
  }
  return maxById;
}

function collectTargetCachedDocumentIds(
  queryClient: QueryClient,
  changedDocumentIds?: readonly DocumentId[],
): Set<DocumentId> {
  const targetDocIds = new Set<DocumentId>(changedDocumentIds ?? []);
  for (const prefix of [inkadeQueryKeys.documentPrefix(), inkadeQueryKeys.outlineNodesPrefix()]) {
    for (const q of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
      if (typeof q.queryKey[2] === "string") {
        targetDocIds.add(q.queryKey[2] as DocumentId);
      }
    }
  }
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.entityCommentsPrefix() })) {
    const filter = isPlainRecord(q.queryKey[2]) ? q.queryKey[2] : null;
    if (!filter) continue;
    const targetType = filter.targetType;
    if (
      CORE_ENTITY_TYPES.is(targetType) &&
      targetType === CORE_ENTITY_TYPES.byKey.Document &&
      typeof filter.targetId === "string"
    ) {
      targetDocIds.add(filter.targetId as DocumentId);
    }
  }
  return targetDocIds;
}

async function syncOutlineAndDailyForDoc(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly doc: DocumentRecord;
  readonly syncSeq: number;
  readonly existingCached: DocumentRecord | undefined;
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly pulledNow: boolean;
  readonly syncOutline: boolean;
  readonly syncDaily: boolean;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
  readonly appliedDocumentIds: Set<DocumentId>;
}): Promise<void> {
  const {
    queryClient,
    replicaStore,
    doc,
    syncSeq,
    existingCached,
    hasBootstrap,
    isOffline,
    pulledNow,
    syncOutline,
    syncDaily,
    setDataOpts,
    appliedDocumentIds,
  } = params;
  const docId = doc.id;
  const outlineKey = inkadeQueryKeys.outlineNodes(docId);
  const outline = await readReplicaOutlineSnapshot(replicaStore, docId, syncSeq);
  if (syncOutline) {
    const cachedNodes = queryClient.getQueryData<readonly OutlineNode[]>(outlineKey);
    const shouldUpdateOutline =
      shouldAcceptReplicaContent({
        isOffline,
        pulledNow,
        cachedDocument: existingCached,
        replicaVersion: doc.version,
        replicaServerAuthoritative: outline.serverAuthoritative,
        replicaBootstrapped: hasBootstrap,
        cachedNodeCount: cachedNodes?.length ?? 0,
        replicaNodeCount: outline.nodes.length,
        cachedLatestNodeUpdate: latestNodeUpdate(cachedNodes),
        replicaLatestNodeUpdate: latestNodeUpdate(outline.nodes),
      }) &&
      (isOffline || queryClient.getQueryState(outlineKey)?.status !== "error");
    if (shouldUpdateOutline) {
      if (outlineNodeSignature(cachedNodes) !== outlineNodeSignature(outline.nodes)) {
        appliedDocumentIds.add(docId);
      }
      queryClient.setQueryData(outlineKey, outline.nodes, setDataOpts);
    }
  }
  if (!syncDaily || !doc.dailyDate) return;
  const dailyKey = inkadeQueryKeys.dailyOutline(doc.dailyDate);
  const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(dailyKey);
  const shouldUpdateDaily =
    shouldAcceptReplicaContent({
      isOffline,
      pulledNow,
      cachedDocument: existingDaily?.document,
      replicaVersion: doc.version,
      replicaServerAuthoritative: outline.serverAuthoritative,
      replicaBootstrapped: hasBootstrap,
      cachedNodeCount: existingDaily?.nodes.length ?? 0,
      replicaNodeCount: outline.nodes.length,
      cachedLatestNodeUpdate: latestNodeUpdate(existingDaily?.nodes),
      replicaLatestNodeUpdate: latestNodeUpdate(outline.nodes),
    }) &&
    (isOffline || queryClient.getQueryState(dailyKey)?.status !== "error");
  if (!shouldUpdateDaily) return;
  const dailyChanged =
    !existingDaily ||
    existingDaily.document.version !== doc.version ||
    outlineNodeSignature(existingDaily.nodes) !== outlineNodeSignature(outline.nodes);
  if (dailyChanged) appliedDocumentIds.add(docId);
  queryClient.setQueryData(
    dailyKey,
    { document: doc, nodes: outline.nodes, created: false },
    setDataOpts,
  );
}

async function reconcileSingleDocumentTarget(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly docId: DocumentId;
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly pulledNow: boolean;
  readonly maxListVersions: ReadonlyMap<string, number> | null;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
  readonly appliedDocumentIds: Set<DocumentId>;
  readonly syncDocumentDetail?: boolean | undefined;
  readonly syncOutline?: boolean | undefined;
  readonly syncDaily?: boolean | undefined;
  readonly syncComments?: boolean | undefined;
  readonly removeIfMissing?: boolean | undefined;
  readonly activeOnly?: boolean | undefined;
  readonly forceReplace?: boolean | undefined;
}): Promise<void> {
  const {
    queryClient,
    replicaStore,
    docId,
    hasBootstrap,
    isOffline,
    pulledNow,
    maxListVersions,
    setDataOpts,
    appliedDocumentIds,
  } = params;
  const syncDocDetail = params.syncDocumentDetail !== false;
  const syncOutline = params.syncOutline !== false;
  const syncDaily = params.syncDaily !== false;
  const syncComments = params.syncComments !== false;

  const snapshot = await readReplicaDocumentSnapshot(replicaStore, docId);
  const doc = snapshot?.document ?? null;
  const docKey = inkadeQueryKeys.document(docId);
  const outlineKey = inkadeQueryKeys.outlineNodes(docId);

  if (!doc && params.removeIfMissing) {
    if (syncDocDetail) {
      queryClient.removeQueries({ queryKey: docKey, exact: true });
      appliedDocumentIds.add(docId);
    }
    if (syncOutline) {
      queryClient.removeQueries({ queryKey: outlineKey, exact: true });
    }
  } else if (doc) {
    const existingCached = queryClient.getQueryData<DocumentRecord>(docKey);
    const maxListVersion = maxListVersions?.get(docId);
    const listHasNewerServerVersion =
      maxListVersion !== undefined && doc.version < maxListVersion;
    const canAcceptDoc =
      params.forceReplace === true ||
      (!listHasNewerServerVersion &&
        shouldAcceptMonotonicEntity({
          isOffline,
          pulledNow,
          cachedDocument: existingCached,
          replicaVersion: doc.version,
          replicaServerAuthoritative: (snapshot?.syncSeq ?? 0) > 0,
          replicaBootstrapped: hasBootstrap,
          cachedNodeCount: 0,
          replicaNodeCount: 0,
          cachedLatestNodeUpdate: "",
          replicaLatestNodeUpdate: "",
        }));
    if (
      syncDocDetail &&
      canAcceptDoc &&
      (params.forceReplace === true || hasDocumentRecordChanged(existingCached, doc)) &&
      (isOffline || queryClient.getQueryState(docKey)?.status !== "error")
    ) {
      queryClient.setQueryData(docKey, doc, setDataOpts);
      appliedDocumentIds.add(docId);
    }
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline && (syncOutline || (syncDaily && Boolean(doc.dailyDate)))) {
      await syncOutlineAndDailyForDoc({
        queryClient,
        replicaStore,
        doc,
        syncSeq: snapshot?.syncSeq ?? 0,
        existingCached,
        hasBootstrap,
        isOffline,
        pulledNow,
        syncOutline,
        syncDaily,
        setDataOpts,
        appliedDocumentIds,
      });
    }
  }

  if (!syncComments) return;
  const baseCommentsKey = inkadeQueryKeys.entityComments({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: docId });
  const comments = await readReplicaEntityComments(replicaStore, {
    targetType: CORE_ENTITY_TYPES.byKey.Document,
    targetId: docId,
  });
  if (hasBootstrap || comments.length > 0 || doc !== null || params.removeIfMissing) {
    if (!params.activeOnly && !queryClient.getQueryCache().find({ queryKey: baseCommentsKey })) {
      queryClient.setQueryData(baseCommentsKey, comments, setDataOpts);
    }
    await syncCommentCachesFromReplica(
      queryClient,
      replicaStore,
      { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: docId },
      {
        ...(isOffline ? (setDataOpts ?? {}) : { ...(setDataOpts ?? {}), skipUnsettled: true }),
        ...(params.activeOnly ? { activeOnly: true } : {}),
      },
    );
  }
}

async function hydrateDailyCacheEntries(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly entries: readonly { readonly queryKey: readonly unknown[]; readonly date: string }[];
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly pulledDocIds: ReadonlySet<DocumentId>;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
  readonly appliedDocumentIds: Set<DocumentId>;
  readonly removeDeletedDaily?: ReadonlySet<DocumentId> | undefined;
  readonly removeOnSpaceOrReset?: boolean | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, entries, hasBootstrap, isOffline, pulledDocIds, setDataOpts } =
    params;
  for (const { queryKey, date } of entries) {
    const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(queryKey);
    const daily = await readReplicaDailyOutline(replicaStore, date);
    if (!daily) {
      const existingDocId = existingDaily?.document?.id;
      if (
        (existingDocId && params.removeDeletedDaily?.has(existingDocId)) ||
        params.removeOnSpaceOrReset
      ) {
        queryClient.removeQueries({ queryKey, exact: true });
      }
      continue;
    }
    const outline = await readReplicaOutlineSnapshot(replicaStore, daily.document.id);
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
      }) &&
      (isOffline || queryClient.getQueryState(queryKey)?.status !== "error")
    ) {
      const dailyChanged =
        !existingDaily ||
        existingDaily.document.id !== daily.document.id ||
        existingDaily.document.version !== daily.document.version ||
        outlineNodeSignature(existingDaily.nodes) !== outlineNodeSignature(daily.nodes);
      if (dailyChanged) params.appliedDocumentIds.add(daily.document.id);
      queryClient.setQueryData(queryKey, daily, setDataOpts);
    }
  }
}

async function reconcileActiveDocumentsAndOutlines(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly targets: ReturnType<typeof collectActiveDeltaTargets>;
  readonly dirty: Awaited<ReturnType<typeof resolveDirtyDelta>>;
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly options: HydrateQueryClientFromReplicaOptions;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
  readonly appliedDocumentIds: Set<DocumentId>;
}): Promise<void> {
  const {
    queryClient,
    replicaStore,
    targets,
    dirty,
    hasBootstrap,
    isOffline,
    options,
    setDataOpts,
    appliedDocumentIds,
  } = params;
  const maxListVersions = isOffline ? null : collectCachedDocumentListMaxVersions(queryClient);
  const pulledDocIds = new Set<DocumentId>(dirty.documentIds);
  const activeDocAndOutlineIds = new Set<DocumentId>();

  for (const id of targets.docDetailIds) {
    if (dirty.reset || dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Document) || dirty.documentIds.has(id)) {
      activeDocAndOutlineIds.add(id);
    }
  }
  for (const id of targets.outlineDocIds) {
    if (dirty.outlineNodesTypeWide || dirty.outlineDocIds.has(id)) {
      activeDocAndOutlineIds.add(id);
    }
  }

  const replaceDocumentIds = new Set<string>();
  for (const key of dirty.replaceKeys) {
    if (key.startsWith("document:")) {
      replaceDocumentIds.add(key.slice("document:".length));
    }
  }
  if (dirty.authoritativeReplace) {
    for (const id of dirty.documentIds) replaceDocumentIds.add(id);
  }
  const cascadeRemoveDocs = dirty.reset || dirty.deletedSpaceIds.size > 0;
  for (const docId of activeDocAndOutlineIds) {
    await reconcileSingleDocumentTarget({
      queryClient,
      replicaStore,
      docId,
      hasBootstrap,
      isOffline,
      pulledNow: pulledDocIds.has(docId),
      maxListVersions,
      setDataOpts,
      appliedDocumentIds,
      syncDocumentDetail: targets.docDetailIds.has(docId),
      syncOutline: targets.outlineDocIds.has(docId),
      syncDaily: false,
      syncComments: false,
      removeIfMissing: cascadeRemoveDocs || dirty.deletedDocumentIds.has(docId),
      activeOnly: true,
      forceReplace: dirty.authoritativeReplace || dirty.replaceKeys.has(`document:${docId}`),
    });
  }

  if (targets.dailyEntries.length > 0) {
    await hydrateDailyCacheEntries({
      queryClient,
      replicaStore,
      entries: targets.dailyEntries,
      hasBootstrap,
      isOffline,
      pulledDocIds,
      setDataOpts,
      appliedDocumentIds,
      removeDeletedDaily: dirty.deletedDocumentIds,
      removeOnSpaceOrReset: cascadeRemoveDocs,
    });
  }

  if (targets.tokens.has("documents")) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore, {
      ...(options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
      online: !isOffline,
      activeOnly: true,
      deletedDocumentIds: dirty.deletedDocumentIds,
      deletedSpaceIds: dirty.deletedSpaceIds,
      replaceDocumentIds,
      pulledDocumentIds: pulledDocIds,
      hasBootstrap,
    });
  } else if (targets.tokens.has("inbox-feed")) {
    await syncInboxFeedCachesFromReplica(queryClient, replicaStore, {
      online: !isOffline,
      activeOnly: true,
      deletedDocumentIds: dirty.deletedDocumentIds,
      replaceDocumentIds,
      pulledDocumentIds: pulledDocIds,
      hasBootstrap,
    });
  }
}

async function reconcileActiveNonDocDomains(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore;
  readonly targets: ReturnType<typeof collectActiveDeltaTargets>;
  readonly dirty: Awaited<ReturnType<typeof resolveDirtyDelta>>;
  readonly hasBootstrap: boolean;
  readonly isOffline: boolean;
  readonly setDataOpts: { readonly updatedAt: number } | undefined;
}): Promise<void> {
  const { queryClient, replicaStore, targets, dirty, hasBootstrap, isOffline, setDataOpts } = params;
  const baseSetDataOpts = setDataOpts ?? {};
  await reconcileActiveSpacesAndProjects({
    queryClient,
    replicaStore,
    targets,
    dirty,
    hasBootstrap,
    isOffline,
    setDataOpts,
  });
  await reconcileActiveMetadataCollections({
    queryClient,
    replicaStore,
    targets,
    dirty,
    hasBootstrap,
    isOffline,
    setDataOpts,
  });

  if (
    targets.tokens.has("tasks") ||
    targets.tokens.has("task") ||
    targets.tokens.has("task-subtasks") ||
    targets.tokens.has("calendar-events")
  ) {
    const cascadeRemoveTasks =
      dirty.reset ||
      dirty.deletedSpaceIds.size > 0 ||
      dirty.deletedDocumentIds.size > 0 ||
      dirty.deletedProjectIds.size > 0;
    const targetTaskIds =
      dirty.typeWideDirty.has(CORE_ENTITY_TYPES.byKey.Task) || cascadeRemoveTasks
        ? undefined
        : dirty.idsByType.get("task");
    const replaceTaskIds = new Set<string>();
    for (const key of dirty.replaceKeys) {
      if (key.startsWith("task:")) replaceTaskIds.add(key.slice("task:".length));
    }
    if (dirty.authoritativeReplace) {
      const dirtyTaskIds = dirty.idsByType.get("task");
      if (dirtyTaskIds) {
        for (const id of dirtyTaskIds) replaceTaskIds.add(id);
      }
    }
    await syncTaskCachesFromReplica(queryClient, replicaStore, {
      ...baseSetDataOpts,
      ...(!isOffline && !cascadeRemoveTasks && !dirty.authoritativeReplace ? { skipUnsettled: true } : {}),
      activeOnly: true,
      hasBootstrap,
      ...(dirty.idsByType.get("task") ? { pulledTaskIds: dirty.idsByType.get("task") } : {}),
      ...(targetTaskIds ? { targetTaskIds } : {}),
      ...(dirty.deletedIdsByType.has("task")
        ? { deletedTaskIds: dirty.deletedIdsByType.get("task") }
        : {}),
      ...(replaceTaskIds.size > 0 ? { replaceTaskIds } : {}),
      removeMissingTasks: cascadeRemoveTasks,
    });
  }

  await reconcileActiveComments({
    queryClient,
    replicaStore,
    targets,
    dirty,
    isOffline,
    setDataOpts,
  });

  if (targets.tokens.has("entity-links")) {
    await syncEntityLinkCachesFromReplica(queryClient, replicaStore, {
      ...baseSetDataOpts,
      ...(!isOffline ? { skipUnsettled: true } : {}),
      activeOnly: true,
    });
  }

  if (targets.tokens.has("entity-tags")) {
    await syncEntityTagQueriesFromReplica(queryClient, replicaStore, {
      ...baseSetDataOpts,
      ...(!isOffline ? { skipUnsettled: true } : {}),
      activeOnly: true,
    });
  }

  if (
    targets.tokens.has("attachments") ||
    targets.tokens.has("attachment") ||
    targets.tokens.has("entity-attachments")
  ) {
    await syncNonDocCachesFromReplica(
      queryClient,
      replicaStore,
      new Set<OpenEntityType>([
        CORE_ENTITY_TYPES.byKey.ObjectBlob,
        CORE_ENTITY_TYPES.byKey.AttachmentMeta,
      ]),
      {
        ...baseSetDataOpts,
        ...(!isOffline ? { skipUnsettled: true } : {}),
        activeOnly: true,
      },
    );
  }
}

async function hydrateDeltaFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  delta: SyncReplicaHydrationDelta,
  options: HydrateQueryClientFromReplicaOptions,
): Promise<void> {
  const isOffline = options.online === false;
  const setDataOpts =
    options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  const cache = queryClient.getQueryCache();
  const hasOutlineOrDailyQueries =
    cache.findAll({ queryKey: inkadeQueryKeys.outlineNodesPrefix() }).length > 0 ||
    cache.findAll({ queryKey: inkadeQueryKeys.dailyPrefix() }).length > 0;

  const dirty = await resolveDirtyDelta({
    delta,
    changedDocumentIds: options.changedDocumentIds,
    replicaStore,
    hasOutlineOrDailyQueries,
  });

  if (dirty.isEmpty) {
    if (!isOffline) {
      const meta = await replicaStore.getMeta();
      invalidateOnlineDerivedCaches(queryClient, {
        hasBootstrap: hasBootstrappedReplica(meta),
        replicaSteady: isReplicaSteady(meta),
        appliedDocumentIds: new Set(),
        dirty,
        hasPendingOutbox: options.hasPendingOutbox,
      });
    }
    return;
  }

  // P0-1: Synchronously mark every matching inactive cache query stale (`refetchType: "none"`):
  // ZERO SQLite reads and ZERO HTTP network requests while routes are unmounted.
  for (const q of cache.findAll({ type: "inactive" })) {
    if (matchesDirtySyncedQuery(q, dirty)) {
      void queryClient.invalidateQueries(
        { queryKey: q.queryKey, exact: true, refetchType: "none" },
        { cancelRefetch: false },
      );
    }
  }

  const matchingActive = cache
    .findAll({ type: "active" })
    .filter((q) => matchesDirtySyncedQuery(q, dirty));
  const meta = await replicaStore.getMeta();
  const hasBootstrap = hasBootstrappedReplica(meta);
  const appliedDocumentIds = new Set<DocumentId>();

  if (matchingActive.length > 0) {
    const targets = collectActiveDeltaTargets(matchingActive);
    await reconcileActiveDocumentsAndOutlines({
      queryClient,
      replicaStore,
      targets,
      dirty,
      hasBootstrap,
      isOffline,
      options,
      setDataOpts,
      appliedDocumentIds,
    });
    await reconcileActiveNonDocDomains({
      queryClient,
      replicaStore,
      targets,
      dirty,
      hasBootstrap,
      isOffline,
      setDataOpts,
    });
  }

  if (!isOffline) {
    invalidateOnlineDerivedCaches(queryClient, {
      hasBootstrap,
      replicaSteady: isReplicaSteady(meta),
      ...(options.changedDocumentIds ? { changedDocumentIds: options.changedDocumentIds } : {}),
      appliedDocumentIds,
      dirty,
      hasPendingOutbox: options.hasPendingOutbox,
    });
  }
}

async function hydrateOfflineColdStartDocs(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  hasBootstrap: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
): Promise<void> {
  const page = await queryReplicaSinglePageByAst(replicaStore, {
    entityTypes: ["document"],
    includeSystem: false,
    includeTrashed: false,
    limit: 100,
  });
  const docEntities = page ? page.items : await replicaStore.listEntities("document");
  for (const entity of docEntities) {
    const rawDoc = parseStoredEntity("document", entity.data);
    if (!rawDoc) continue;
    const doc = normalizeStoredDocument(rawDoc);
    const docKey = inkadeQueryKeys.document(doc.id);
    const existing = queryClient.getQueryData<DocumentRecord>(docKey);
    if (
      shouldAcceptMonotonicEntity({
        isOffline: true,
        pulledNow: false,
        cachedDocument: existing,
        replicaVersion: doc.version,
        replicaServerAuthoritative: entity.syncSeq > 0,
        replicaBootstrapped: hasBootstrap,
        cachedNodeCount: 0,
        replicaNodeCount: 0,
        cachedLatestNodeUpdate: "",
        replicaLatestNodeUpdate: "",
      })
    ) {
      queryClient.setQueryData(docKey, doc, setDataOpts);
    }
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline && doc.dailyDate) {
      const dailyKey = inkadeQueryKeys.dailyOutline(doc.dailyDate);
      const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(dailyKey);
      const outline = await readReplicaOutlineSnapshot(replicaStore, doc.id, entity.syncSeq);
      if (
        shouldAcceptReplicaContent({
          isOffline: true,
          pulledNow: false,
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
        queryClient.setQueryData(
          dailyKey,
          { document: doc, nodes: outline.nodes, created: false },
          setDataOpts,
        );
      }
    }
  }
}

async function hydrateInitialMetadataCollections(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  hasBootstrap: boolean,
  isOffline: boolean,
  setDataOpts: { readonly updatedAt: number } | undefined,
): Promise<void> {
  const [spaces, activeSpaces, projects, workflowStates, propertySchemas, savedViews, templates] =
    await Promise.all([
      readReplicaSpaces(replicaStore, { includeArchived: true }),
      readReplicaSpaces(replicaStore, { includeArchived: false }),
      readReplicaProjectsWithTaskStats(replicaStore),
      readReplicaWorkflowStates(replicaStore),
      readReplicaPropertySchemas(replicaStore),
      readReplicaSavedViews(replicaStore),
      readReplicaTemplates(replicaStore),
    ]);

  const setListSafely = <T,>(queryKey: readonly unknown[], value: T): void => {
    if (isOffline) {
      queryClient.setQueryData(queryKey, value, setDataOpts);
      return;
    }
    if (queryClient.getQueryState(queryKey)?.status === "error") return;
    if (queryClient.getQueryData(queryKey) === undefined) {
      queryClient.setQueryData(queryKey, value, setDataOpts ?? { updatedAt: 0 });
    }
  };

  if (hasBootstrap || spaces.length > 0) {
    setListSafely(inkadeQueryKeys.spaces(false), activeSpaces);
    setListSafely(inkadeQueryKeys.spaces(true), spaces);
  }
  if (hasBootstrap || projects.length > 0) setListSafely(inkadeQueryKeys.projects({}), projects);
  if (hasBootstrap || workflowStates.length > 0) {
    setListSafely(inkadeQueryKeys.workflowStates({}), workflowStates);
  }
  if (hasBootstrap || propertySchemas.length > 0) {
    setListSafely(inkadeQueryKeys.propertySchemas({}), propertySchemas);
  }
  if (hasBootstrap || savedViews.length > 0) setListSafely(inkadeQueryKeys.savedViews(), savedViews);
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
}

async function hydrateInitialOrExplicitFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: HydrateQueryClientFromReplicaOptions,
): Promise<void> {
  const meta = await replicaStore.getMeta();
  const hasBootstrap = hasBootstrappedReplica(meta);
  let hasDocs = hasBootstrap;
  if (!hasDocs) {
    const docPage = await queryReplicaSinglePageByAst(replicaStore, {
      entityTypes: ["document"],
      includeSystem: true,
      includeTrashed: true,
      limit: 1,
    });
    hasDocs = docPage
      ? docPage.items.length > 0
      : (await replicaStore.listEntities("document")).length > 0;
  }

  const setDataOpts =
    options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  const isOffline = options.online === false;
  await reconcileTrackedDailyPlaceholders(queryClient, replicaStore, setDataOpts);
  await hydrateInitialMetadataCollections(
    queryClient,
    replicaStore,
    hasBootstrap,
    isOffline,
    setDataOpts,
  );
  if (hasBootstrap || hasDocs) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore, {
      ...(options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
      online: !isOffline,
      pulledDocumentIds: options.changedDocumentIds
        ? new Set<DocumentId>(options.changedDocumentIds)
        : new Set<DocumentId>(),
      hasBootstrap,
    });
  }

  const targetDocIds = collectTargetCachedDocumentIds(queryClient, options.changedDocumentIds);
  const pulledDocIds = new Set<DocumentId>(options.changedDocumentIds ?? []);
  const appliedDocumentIds = new Set<DocumentId>();
  const maxListVersions = isOffline ? null : collectCachedDocumentListMaxVersions(queryClient);

  for (const docId of targetDocIds) {
    await reconcileSingleDocumentTarget({
      queryClient,
      replicaStore,
      docId,
      hasBootstrap,
      isOffline,
      pulledNow: pulledDocIds.has(docId),
      maxListVersions,
      setDataOpts,
      appliedDocumentIds,
    });
  }

  const dailyEntries: { readonly queryKey: readonly unknown[]; readonly date: string }[] = [];
  for (const q of queryClient.getQueryCache().findAll({ queryKey: inkadeQueryKeys.dailyPrefix() })) {
    if (typeof q.queryKey[2] === "string") {
      dailyEntries.push({ queryKey: q.queryKey, date: q.queryKey[2] });
    }
  }
  if (dailyEntries.length > 0) {
    await hydrateDailyCacheEntries({
      queryClient,
      replicaStore,
      entries: dailyEntries,
      hasBootstrap,
      isOffline,
      pulledDocIds,
      setDataOpts,
      appliedDocumentIds,
    });
  }

  if (isOffline) {
    if (hasBootstrap || hasDocs) {
      await hydrateOfflineColdStartDocs(queryClient, replicaStore, hasBootstrap, setDataOpts);
      await syncNonDocCachesFromReplica(queryClient, replicaStore, undefined, setDataOpts);
      if (queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.workspaceSummary() })) {
        const summary = await readReplicaWorkspaceSummary(replicaStore);
        if (summary !== null) {
          queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), summary, setDataOpts);
        }
      }
    }
    return;
  }

  if (!options.hasPendingOutbox && hasBootstrap) {
    await syncNonDocCachesFromReplica(queryClient, replicaStore, undefined, {
      ...(setDataOpts ?? {}),
      skipUnsettled: true,
      hasBootstrap,
    });
  }

  invalidateOnlineDerivedCaches(queryClient, {
    hasBootstrap,
    replicaSteady: isReplicaSteady(meta),
    ...(options.changedDocumentIds ? { changedDocumentIds: options.changedDocumentIds } : {}),
    appliedDocumentIds,
    hasPendingOutbox: options.hasPendingOutbox,
  });
}

/**
 * Hydrates `QueryClient` from `LocalReplicaStore`.
 * When `options.delta` is supplied, updates strictly active observers while synchronously marking
 * matching inactive caches stale via `refetchType: "none"` (zero SQLite reads / zero HTTP requests).
 */
export async function hydrateQueryClientFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: HydrateQueryClientFromReplicaOptions = {},
): Promise<void> {
  if (options.delta !== undefined) {
    await hydrateDeltaFromReplica(queryClient, replicaStore, options.delta, options);
    return;
  }
  await hydrateInitialOrExplicitFromReplica(queryClient, replicaStore, options);
}
