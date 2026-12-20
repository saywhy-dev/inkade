import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import {
  asOutlineNodeId,
  asWorkflowStateId,
  asWorkspaceId,
  createOrderKeyBetween,
  deduplicateTags,
  extractExcerpt,
  isPlainRecord,
  normalizeTagKey,
  WORKFLOW_STATE_CATEGORIES,
  type DocumentId,
  type DocumentRecord,
  type DocumentStatus,
  type DocumentSummary,
  type DocumentTriagePatch,
  type DocumentTriageState,
  type OutlineNode,
  type OutlineNodeId,
  type PaginatedDocumentListResponse,
  type Space,
  type SpaceId,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceId,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { isInfiniteDocumentListQueryKey } from "../queries/document-cache-helpers.ts";
import { hydrateDocumentListsFromReplica } from "../replica/replica-hydrate.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDocument,
  readReplicaSpaces,
} from "../replica/replica-readers.ts";

const DEFAULT_WORKSPACE_ID = asWorkspaceId("ws_default");

export function resolveWorkspaceIdSync(queryClient: QueryClient): WorkspaceId {
  const whoami = queryClient.getQueryData<{ readonly workspaceId?: WorkspaceId }>(
    inkadeQueryKeys.whoami(),
  );
  if (whoami?.workspaceId) return whoami.workspaceId;
  const cachedSpaces = queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
  if (cachedSpaces?.[0]?.workspaceId) return cachedSpaces[0].workspaceId;
  return DEFAULT_WORKSPACE_ID;
}

export async function resolveWorkspaceId(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
): Promise<WorkspaceId> {
  const cached = resolveWorkspaceIdSync(queryClient);
  if (cached !== DEFAULT_WORKSPACE_ID) return cached;

  if (replicaStore) {
    const workspaces = await replicaStore.listEntities<{ readonly id: WorkspaceId }>("workspace");
    const firstWs = workspaces[0];
    if (firstWs && isPlainRecord(firstWs.data) && typeof firstWs.data.id === "string") {
      return asWorkspaceId(firstWs.data.id);
    }
    const spaces = await readReplicaSpaces(replicaStore, { includeArchived: true });
    if (spaces[0]?.workspaceId) return spaces[0].workspaceId;
  }

  return DEFAULT_WORKSPACE_ID;
}

export function compareOrderKeyAndId(a: OutlineNode, b: OutlineNode): number {
  if (a.orderKey < b.orderKey) return -1;
  if (a.orderKey > b.orderKey) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

export function computeSiblingOrderKey(
  allNodes: ReadonlyMap<OutlineNodeId, OutlineNode>,
  parentNodeId: OutlineNodeId | null,
  afterNodeId: OutlineNodeId | null | undefined,
  beforeNodeId: OutlineNodeId | null | undefined,
  explicitKey: string | undefined,
  excludeId?: OutlineNodeId,
): string {
  if (explicitKey !== undefined) return explicitKey;

  const siblings = [...allNodes.values()]
    .filter(
      (n) =>
        n.deletedAt === null &&
        n.parentNodeId === parentNodeId &&
        (excludeId === undefined || n.id !== excludeId),
    )
    .sort(compareOrderKeyAndId);

  const afterIdx =
    afterNodeId !== undefined && afterNodeId !== null
      ? siblings.findIndex((s) => s.id === afterNodeId)
      : -1;
  const beforeIdx =
    beforeNodeId !== undefined && beforeNodeId !== null
      ? siblings.findIndex((s) => s.id === beforeNodeId)
      : -1;

  if (afterIdx >= 0 && beforeIdx >= 0 && afterIdx < beforeIdx) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  if (afterIdx >= 0) {
    return createOrderKeyBetween(
      siblings[afterIdx]?.orderKey ?? null,
      siblings[afterIdx + 1]?.orderKey ?? null,
    );
  }
  if (beforeIdx >= 0) {
    return createOrderKeyBetween(
      beforeIdx > 0 ? (siblings[beforeIdx - 1]?.orderKey ?? null) : null,
      siblings[beforeIdx]?.orderKey ?? null,
    );
  }
  const lastSibling = siblings[siblings.length - 1];
  return createOrderKeyBetween(lastSibling?.orderKey ?? null, null);
}

export function resolveMappedNodeId(
  rawId: string | null | undefined,
  tempIdMap: Readonly<Record<string, OutlineNodeId>>,
): OutlineNodeId | null {
  if (rawId === undefined || rawId === null) return null;
  return tempIdMap[rawId] ?? asOutlineNodeId(rawId);
}

export function collectSubtreeNodeIds(
  rootId: OutlineNodeId,
  nodesById: ReadonlyMap<OutlineNodeId, OutlineNode>,
): OutlineNodeId[] {
  const collected: OutlineNodeId[] = [];
  const queue: OutlineNodeId[] = [rootId];
  const seen = new Set<OutlineNodeId>();

  while (queue.length > 0) {
    const currentId = queue.shift();
    if (!currentId || seen.has(currentId)) continue;
    seen.add(currentId);
    collected.push(currentId);
    for (const candidate of nodesById.values()) {
      if (candidate.parentNodeId === currentId && !seen.has(candidate.id)) {
        queue.push(candidate.id);
      }
    }
  }
  return collected;
}

/**
 * Returns `true` when `latest` in `LocalReplicaStore` has moved past the `previous` snapshot
 * (by higher `version` or higher `syncSeq`), so a pre-enqueue optimistic payload must not overwrite it.
 */
export function hasReplicaEntityAdvanced(
  latest: StoredSyncEntity | null | undefined,
  previous: StoredSyncEntity | null | undefined,
): boolean {
  if (!latest) return false;
  if (!previous) return true;
  const latestVersion =
    isPlainRecord(latest.data) && typeof latest.data.version === "number"
      ? latest.data.version
      : latest.version;
  const previousVersion =
    isPlainRecord(previous.data) && typeof previous.data.version === "number"
      ? previous.data.version
      : previous.version;
  if (latestVersion !== null && previousVersion !== null) {
    if (latestVersion > previousVersion) return true;
    if (latestVersion < previousVersion) return false;
  } else if (latestVersion !== null && previousVersion === null) {
    return true;
  }
  return latest.syncSeq > previous.syncSeq;
}

export async function applyOptimisticDocToCaches(
  queryClient: QueryClient,
  doc: DocumentRecord,
  replicaStore: LocalReplicaStore | null,
): Promise<void> {
  queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
  if (replicaStore) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore);
  }
  // TanStack Query's default notifyManager batches observer notifications on `setTimeout(cb, 0)`.
  // Yield one macrotask tick so mounted subscribers observe the updated cache before `mutateAsync` resolves.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Writes an optimistic `DocumentRecord` to `replicaStore` (unless the replica already advanced
 * past `existingEntity` during `enqueueMutation`) and flushes document/list/feed caches.
 */
export async function persistOptimisticDocumentToReplicaAndCaches(params: {
  readonly queryClient: QueryClient;
  readonly replicaStore: LocalReplicaStore | null;
  readonly documentId: DocumentId;
  readonly existingEntity: StoredSyncEntity<DocumentRecord> | null;
  readonly updatedDoc: DocumentRecord;
  readonly nowIso: string;
}): Promise<DocumentRecord> {
  const { queryClient, replicaStore, documentId, existingEntity, updatedDoc, nowIso } = params;
  let resultDoc = updatedDoc;
  if (replicaStore) {
    const latestEntity = await replicaStore.getEntity<DocumentRecord>("document", documentId);
    if (hasReplicaEntityAdvanced(latestEntity, existingEntity)) {
      const latestDoc = await readReplicaDocument(replicaStore, documentId);
      if (latestDoc) {
        resultDoc = latestDoc;
      }
    } else {
      await replicaStore.applyEntriesMonotonic([
        buildReplicaEntityRecord("document", documentId, updatedDoc, {
          existing: latestEntity ?? existingEntity,
          spaceId: updatedDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: updatedDoc.id,
          version: updatedDoc.version,
          updatedAt: nowIso,
        }),
      ]);
    }
  }
  await applyOptimisticDocToCaches(queryClient, resultDoc, replicaStore);
  return resultDoc;
}

const FALLBACK_TASK_STATUS_ID = asWorkflowStateId("wst_unstarted");

export async function resolveTaskStatusIdForCategory(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
  categories: readonly WorkflowStateCategory[],
): Promise<WorkflowStateId | null> {
  const candidates: WorkflowStateRecord[] = [];
  if (replicaStore) {
    for (const entry of await replicaStore.listEntities<WorkflowStateRecord>("workflow_state")) {
      if (isPlainRecord(entry.data) && typeof entry.data.id === "string") {
        candidates.push(entry.data);
      }
    }
  }
  if (candidates.length === 0) {
    const cached = queryClient.getQueryData<readonly WorkflowStateRecord[]>(
      inkadeQueryKeys.workflowStates({}),
    );
    if (cached) candidates.push(...cached);
  }
  for (const cat of categories) {
    const defaultMatch = candidates.find((s) => s.category === cat && s.isDefault);
    if (defaultMatch) return defaultMatch.id;
    const anyMatch = candidates.find((s) => s.category === cat);
    if (anyMatch) return anyMatch.id;
  }
  // Never substitute a closed state (completed/canceled) for a state the caller asked for: an
  // explicit `statusId` wins over the `completed`/`canceled` flag on the server, so completing a task
  // with an open state or reopening one with the completed state would silently do nothing.
  // Returning null lets the caller/server resolve its own default state for the transition.
  const acceptsOpenFallback = categories.some(
    (cat) => cat !== WORKFLOW_STATE_CATEGORIES.byKey.Completed && cat !== WORKFLOW_STATE_CATEGORIES.byKey.Canceled,
  );
  if (!acceptsOpenFallback) {
    return null;
  }
  const openFallback = candidates.find((s) => s.category !== WORKFLOW_STATE_CATEGORIES.byKey.Completed && s.category !== WORKFLOW_STATE_CATEGORIES.byKey.Canceled);
  return openFallback?.id ?? null;
}

export async function resolveDefaultTaskStatusId(
  replicaStore: LocalReplicaStore | null,
  queryClient: QueryClient,
): Promise<WorkflowStateId> {
  return (
    (await resolveTaskStatusIdForCategory(replicaStore, queryClient, [
      "unstarted",
      "backlog",
      "triage",
    ])) ?? FALLBACK_TASK_STATUS_ID
  );
}

export function mergeDocumentTags(
  existingTags: readonly string[],
  addTags: readonly string[] | undefined,
  removeTags: readonly string[] | undefined,
): string[] {
  const removeSet = new Set((removeTags ?? []).map(normalizeTagKey));
  const kept = existingTags.filter((tag) => !removeSet.has(normalizeTagKey(tag)));
  return deduplicateTags([...kept, ...(addTags ?? [])]);
}

export function mergeDocumentProperties(
  existing: Record<string, unknown> | null | undefined,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(existing ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

export function mergeDocumentTriage(
  existing: DocumentTriageState | undefined,
  patch: DocumentTriagePatch,
): DocumentTriageState {
  return {
    archived: patch.archived ?? existing?.archived ?? false,
    snoozedUntil:
      patch.snoozedUntil !== undefined ? patch.snoozedUntil : (existing?.snoozedUntil ?? null),
    markedUnread: patch.markedUnread ?? existing?.markedUnread ?? false,
    noteMarkdown:
      patch.noteMarkdown !== undefined ? patch.noteMarkdown : (existing?.noteMarkdown ?? null),
  };
}

export type QuerySnapshotEntry = readonly [
  queryKey: readonly unknown[],
  previousData: unknown,
];

export interface QueuedKeyMap<K, V> {
  get(key: K): V[] | undefined;
  set(key: K, value: V[]): unknown;
  delete(key: K): boolean;
}

export function pushQueuedState<K, V>(map: QueuedKeyMap<K, V>, key: K, value: V): void {
  const queue = map.get(key);
  if (queue) {
    queue.push(value);
  } else {
    map.set(key, [value]);
  }
}

export function shiftQueuedState<K, V>(map: QueuedKeyMap<K, V>, key: K): V | undefined {
  const queue = map.get(key);
  if (!queue || queue.length === 0) return undefined;
  const item = queue.shift();
  if (queue.length === 0) map.delete(key);
  return item;
}

export function removeQueuedState<K, V>(
  map: QueuedKeyMap<K, V>,
  key: K,
  value: V | undefined,
): void {
  if (value === undefined) return;
  const queue = map.get(key);
  if (!queue) return;
  const idx = queue.indexOf(value);
  if (idx >= 0) {
    queue.splice(idx, 1);
  }
  if (queue.length === 0) {
    map.delete(key);
  }
}

export function rollbackQuerySnapshots(
  queryClient: QueryClient,
  snapshots: readonly QuerySnapshotEntry[],
): void {
  for (const [queryKey, previousData] of snapshots) {
    if (previousData === undefined) {
      queryClient.removeQueries({ queryKey, exact: true });
    } else {
      queryClient.setQueryData(queryKey, previousData);
    }
  }
}

export function projectDocumentSummary(doc: DocumentRecord): DocumentSummary {
  const { contentMarkdown: _md, contentText: _txt, ...rest } = doc;
  const fallbackExcerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : extractExcerpt(doc.contentMarkdown ?? "");
  return {
    ...rest,
    excerpt: fallbackExcerpt,
    tags: Array.isArray(doc.tags) ? deduplicateTags(doc.tags) : [],
  };
}

export interface OptimisticDocumentFieldsPatch {
  readonly title?: string | undefined;
  readonly icon?: string | null | undefined;
  readonly docStatus?: DocumentStatus | null | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly pinned?: boolean | undefined;
  readonly addTags?: readonly string[] | undefined;
  readonly removeTags?: readonly string[] | undefined;
  readonly propertiesPatch?: Readonly<Record<string, unknown>> | undefined;
  readonly triagePatch?: DocumentTriagePatch | undefined;
  readonly trashedAt?: string | null | undefined;
  readonly excerpt?: string | undefined;
}

function applyDocumentFieldsPatch(
  existing: DocumentRecord,
  patch: OptimisticDocumentFieldsPatch,
  nowIso: string,
): DocumentRecord;
function applyDocumentFieldsPatch(
  existing: DocumentSummary,
  patch: OptimisticDocumentFieldsPatch,
  nowIso: string,
): DocumentSummary;
function applyDocumentFieldsPatch(
  existing: DocumentSummary | DocumentRecord,
  patch: OptimisticDocumentFieldsPatch,
  nowIso: string,
): DocumentSummary | DocumentRecord {
  const hasTagDelta = patch.addTags !== undefined || patch.removeTags !== undefined;
  const fields = {
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
    ...(patch.docStatus !== undefined ? { docStatus: patch.docStatus } : {}),
    ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.trashedAt !== undefined ? { trashedAt: patch.trashedAt } : {}),
    ...(patch.excerpt !== undefined ? { excerpt: patch.excerpt } : {}),
    ...(hasTagDelta
      ? { tags: mergeDocumentTags(existing.tags ?? [], patch.addTags, patch.removeTags) }
      : {}),
    ...(patch.propertiesPatch !== undefined
      ? { properties: mergeDocumentProperties(existing.properties, patch.propertiesPatch) }
      : {}),
    ...(patch.triagePatch !== undefined
      ? { triage: mergeDocumentTriage(existing.triage, patch.triagePatch) }
      : {}),
    updatedAt: nowIso,
  };
  const next = { ...existing, ...fields };
  if (patch.trashedAt !== undefined) {
    const { trashGeneration: _trashGeneration, ...withoutTrashGeneration } = next;
    return withoutTrashGeneration;
  }
  return next;
}

function isSimpleDocumentListKey(queryKey: readonly unknown[]): boolean {
  return queryKey.length === 3 && (isPlainRecord(queryKey[2]) || queryKey[2] === undefined);
}

/**
 * Synchronously captures snapshots and patches `inkadeQueryKeys.document(id)` (ONLY if a full
 * `DocumentRecord` is already cached!) plus all `documents` / `infiniteDocuments` caches in place.
 * Never writes a partial `DocumentSummary` into `inkadeQueryKeys.document(id)`.
 */
export function applyOptimisticDocumentPatchSynchronously(params: {
  readonly queryClient: QueryClient;
  readonly documentId: DocumentId;
  readonly patch: OptimisticDocumentFieldsPatch;
  readonly nowIso: string;
}): {
  readonly snapshots: readonly QuerySnapshotEntry[];
  readonly prePatchDetail: DocumentRecord | undefined;
  readonly prePatchSummary: DocumentSummary | null;
} {
  const { queryClient, documentId, patch, nowIso } = params;
  const snapshots: QuerySnapshotEntry[] = [];
  const detailKey = inkadeQueryKeys.document(documentId);
  const prePatchDetail = queryClient.getQueryData<DocumentRecord>(detailKey);
  snapshots.push([detailKey, prePatchDetail]);
  if (prePatchDetail !== undefined) {
    queryClient.setQueryData(detailKey, applyDocumentFieldsPatch(prePatchDetail, patch, nowIso));
  }

  let prePatchSummary: DocumentSummary | null = null;
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    const data = query.state.data;
    if (isSimpleDocumentListKey(query.queryKey) && Array.isArray(data)) {
      const list = data as readonly DocumentSummary[];
      const match = list.find((item) => item?.id === documentId);
      if (match) {
        if (!prePatchSummary) prePatchSummary = match;
        snapshots.push([query.queryKey, data]);
        queryClient.setQueryData(
          query.queryKey,
          list.map((item) => (item.id === documentId ? applyDocumentFieldsPatch(item, patch, nowIso) : item)),
        );
      }
      continue;
    }
    if (isInfiniteDocumentListQueryKey(query.queryKey) && isInfiniteDocumentListData(data)) {
      const inf = data;
      let matchedAny = false;
      for (const page of inf.pages) {
        const hit = page.documents.find((item) => item.id === documentId);
        if (hit) {
          matchedAny = true;
          if (!prePatchSummary) prePatchSummary = hit;
        }
      }
      if (matchedAny) {
        snapshots.push([query.queryKey, data]);
        queryClient.setQueryData<InfiniteData<PaginatedDocumentListResponse>>(query.queryKey, {
          ...inf,
          pages: inf.pages.map((page) => ({
            ...page,
            documents: page.documents.map((item) =>
              item.id === documentId ? applyDocumentFieldsPatch(item, patch, nowIso) : item,
            ),
          })),
        });
      }
    }
  }

  return { snapshots, prePatchDetail, prePatchSummary };
}

function isInfiniteDocumentListData(
  value: unknown,
): value is InfiniteData<PaginatedDocumentListResponse> {
  return isPlainRecord(value) && Array.isArray(value.pages);
}

/** Updates matching cached document list items with an authoritative `DocumentSummary` without touching `document(id)`. */
export function replaceDocumentInListCaches(
  queryClient: QueryClient,
  summary: DocumentSummary,
): void {
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    const data = query.state.data;
    if (isSimpleDocumentListKey(query.queryKey) && Array.isArray(data)) {
      const list = data as readonly DocumentSummary[];
      if (list.some((item) => item.id === summary.id)) {
        queryClient.setQueryData(
          query.queryKey,
          list.map((item) => (item.id === summary.id ? summary : item)),
        );
      }
      continue;
    }
    if (isInfiniteDocumentListQueryKey(query.queryKey) && isInfiniteDocumentListData(data)) {
      const inf = data;
      if (inf.pages.some((p) => p.documents.some((item) => item.id === summary.id))) {
        queryClient.setQueryData<InfiniteData<PaginatedDocumentListResponse>>(query.queryKey, {
          ...inf,
          pages: inf.pages.map((page) => ({
            ...page,
            documents: page.documents.map((item) => (item.id === summary.id ? summary : item)),
          })),
        });
      }
    }
  }
}

/** Synchronously captures list snapshots and prepends a newly created `DocumentSummary` to matching cached lists. */
export function prependDocumentToListCachesSynchronously(
  queryClient: QueryClient,
  doc: DocumentRecord,
): QuerySnapshotEntry[] {
  const snapshots: QuerySnapshotEntry[] = [];
  const summary = projectDocumentSummary(doc);
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    const data = query.state.data;
    const rawFilter = query.queryKey[2];
    const filter = isPlainRecord(rawFilter)
      ? (rawFilter as {
          readonly spaceId?: string;
          readonly kind?: string;
          readonly pinnedOnly?: boolean;
          readonly trashedOnly?: boolean;
          readonly unreadOnly?: boolean;
        })
      : {};
    if (filter.trashedOnly || filter.unreadOnly) continue;
    if (filter.spaceId && filter.spaceId !== doc.spaceId) continue;
    if (filter.kind && filter.kind !== doc.kind) continue;
    if (filter.pinnedOnly && !doc.pinned) continue;

    if (isSimpleDocumentListKey(query.queryKey) && Array.isArray(data)) {
      const list = data as readonly DocumentSummary[];
      if (!list.some((item) => item.id === doc.id)) {
        snapshots.push([query.queryKey, data]);
        queryClient.setQueryData(query.queryKey, [summary, ...list]);
      }
      continue;
    }
    if (isInfiniteDocumentListQueryKey(query.queryKey) && isInfiniteDocumentListData(data)) {
      const inf = data;
      const firstPage = inf.pages[0];
      if (firstPage && !inf.pages.some((p) => p.documents.some((item) => item.id === doc.id))) {
        snapshots.push([query.queryKey, data]);
        const restPages = inf.pages.slice(1);
        queryClient.setQueryData<InfiniteData<PaginatedDocumentListResponse>>(query.queryKey, {
          ...inf,
          pages: [
            { ...firstPage, documents: [summary, ...firstPage.documents], total: firstPage.total + 1 },
            ...restPages,
          ],
        });
      }
    }
  }
  return snapshots;
}
