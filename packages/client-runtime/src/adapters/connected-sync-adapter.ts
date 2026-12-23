import type {
  DocumentId, DocumentRecord, DocumentSummary, EntityLinkRecord, OpenEntityType,
  PaginatedDocumentListResponse, PaginatedTaskListResponse, ProjectId, ProjectWithTaskStats,
  Space, SpaceId, TaskId, TaskRecord, UnifiedSearchHitInput, UnifiedSearchResultItem, WorkspaceId,
} from "@inkade/core";
import { CORE_ENTITY_TYPES, mergeUnifiedSearchHits, tagMatchesHierarchyFilter } from "@inkade/core/pure";
import {
  isInkadeApiError, isLikelyNetworkError,
  type DailyOutlineResponse, type InkadeClient, type ListTasksParams,
} from "@inkade/sdk";
import type { LocalReplicaStore, SyncEngine, SyncSearchIndex } from "@inkade/sync-engine";
import {
  readReplicaDailyOutline, readReplicaDocument, readReplicaDocumentPage, readReplicaDocuments,
  readReplicaEntityLinks, readReplicaOutlineNodes, readReplicaProjects, readReplicaSavedViews,
  readReplicaSpaces, readReplicaWorkspaceTags,
  type ReadReplicaDocumentsParams, type ReadReplicaEntityLinksParams,
  type ReadReplicaProjectsParams, type ReadReplicaSpacesOptions,
} from "../replica/replica-readers.ts";
import { readReplicaProjectsWithTaskStats, readReplicaProjectWithTaskStats } from "../replica/replica-project-stats.ts";
import { readReplicaTask, readReplicaTaskPage, readReplicaTasks, readReplicaTaskSubtasks } from "../replica/replica-tasks.ts";
import {
  mapDocumentSummaryToUnified, mapEnrichedHitToUnified, mapProjectToUnified,
  mapRemoteSearchHitToUnified, mapTaskToUnified,
} from "./adapter-record-builders.ts";
import { createConnectedWrites } from "./connected-sync-writes.ts";
import type { WorkspaceDataAdapter, WorkspaceSearchParams } from "./workspace-data-adapter.ts";

export interface ConnectedSyncAdapterDeps {
  readonly client?: InkadeClient | null | undefined;
  readonly engine?: SyncEngine | null | undefined;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly searchIndex?: SyncSearchIndex | null | undefined;
  readonly isReplicaFresh?: (() => boolean) | undefined;
  readonly workspaceId?: WorkspaceId | undefined;
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly subscribeReplica?: ((listener: () => void) => () => void) | undefined;
}

interface ReadOpts {
  readonly client: InkadeClient | null;
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly isReplicaFresh: (() => boolean) | undefined;
}

const DEFAULT_SEARCH_LIMIT = 30;
const E = CORE_ENTITY_TYPES.byKey;

const isNetErr = (err: unknown, engine: SyncEngine | null): boolean =>
  !(isInkadeApiError(err) && err.status > 0 && err.status < 502) && (engine?.getState().online === false || isLikelyNetworkError(err));

async function execRead<T>(opts: ReadOpts, readReplica: (s: LocalReplicaStore) => Promise<T | null>, fetchRemote: (c: InkadeClient) => Promise<T>, fallback: T): Promise<T> {
  if (opts.replicaStore && (!opts.client || opts.engine?.getState().online === false)) {
    const local = await readReplica(opts.replicaStore);
    return local !== null ? local : fallback;
  }
  if (opts.replicaStore && opts.isReplicaFresh?.()) {
    const local = await readReplica(opts.replicaStore);
    if (local !== null) return local;
  }
  if (!opts.client) return fallback;
  try { return await fetchRemote(opts.client); }
  catch (err) {
    if (opts.replicaStore && isNetErr(err, opts.engine)) {
      const local = await readReplica(opts.replicaStore);
      if (local !== null) return local;
    }
    throw err;
  }
}

async function fetchOrNull<T>(fn: () => Promise<T>): Promise<T | null> {
  try { return await fn(); }
  catch (err) { if (isInkadeApiError(err) && err.status === 404) return null; throw err; }
}

const wantsEntity = (params: WorkspaceSearchParams, target: OpenEntityType): boolean =>
  !params.entityType || params.entityType === "all" || params.entityType === target;

async function collectDocHits(replica: LocalReplicaStore | null, searchIndex: SyncSearchIndex | null, params: WorkspaceSearchParams, limit: number): Promise<UnifiedSearchHitInput[]> {
  const kind = params.kind && params.kind !== "all" ? params.kind : undefined;
  if (typeof searchIndex?.searchEnriched === "function" && !params.pinnedOnly) {
    const hits = await searchIndex.searchEnriched(params.query.trim(), {
      limit, ...(params.spaceId ? { spaceIds: [params.spaceId] } : {}),
      ...(kind ? { kind } : {}), ...(params.tag ? { tag: params.tag } : {}), ...(params.signal ? { signal: params.signal } : {}),
    });
    const tag = params.tag;
    const filtered = tag ? hits.filter((h) => h.tags.some((t) => tagMatchesHierarchyFilter(t, tag))) : hits;
    return filtered.slice(0, limit).map(mapEnrichedHitToUnified);
  }
  if (!replica) return [];
  const docs = await readReplicaDocuments(replica, {
    q: params.query.trim(), ...(params.spaceId ? { spaceId: params.spaceId } : {}),
    ...(kind ? { kind } : {}), ...(params.tag ? { tag: params.tag } : {}), ...(params.pinnedOnly ? { pinnedOnly: true } : {}), limit,
  });
  return docs.map(mapDocumentSummaryToUnified);
}

async function collectTaskHits(replica: LocalReplicaStore, params: WorkspaceSearchParams, limit: number): Promise<UnifiedSearchHitInput[]> {
  const tasks = await readReplicaTasks(replica, {
    q: params.query.trim(), includeCompleted: true,
    ...(params.spaceId ? { spaceId: params.spaceId } : {}),
    ...(params.projectId ? { projectId: params.projectId } : {}),
    ...(params.tag ? { tag: params.tag } : {}), limit,
  });
  return tasks ? tasks.map(mapTaskToUnified) : [];
}

async function collectProjectHits(replica: LocalReplicaStore, params: WorkspaceSearchParams): Promise<UnifiedSearchHitInput[]> {
  const needle = params.query.trim().toLowerCase();
  const projects = await readReplicaProjects(replica, { ...(params.spaceId ? { spaceId: params.spaceId } : {}), includeArchived: false });
  return projects.filter((p) => (!params.projectId || p.id === params.projectId) && `${p.name} ${p.keyPrefix} ${p.slug} ${p.summary}`.toLowerCase().includes(needle)).map(mapProjectToUnified);
}

async function searchConnected(opts: ReadOpts, searchIndex: SyncSearchIndex | null, params: WorkspaceSearchParams): Promise<readonly UnifiedSearchResultItem[]> {
  const trimmed = params.query.trim();
  if (!trimmed) return [];
  const limit = params.limit ?? DEFAULT_SEARCH_LIMIT;
  const kind = params.kind && params.kind !== "all" ? params.kind : undefined;
  const localHits: UnifiedSearchHitInput[] = [];
  if (wantsEntity(params, E.Document) && !params.projectId) localHits.push(...await collectDocHits(opts.replicaStore, searchIndex, params, limit));
  if (opts.replicaStore && !params.pinnedOnly && !kind && wantsEntity(params, E.Task)) localHits.push(...await collectTaskHits(opts.replicaStore, params, limit));
  if (opts.replicaStore && !params.pinnedOnly && !kind && !params.tag && wantsEntity(params, E.Project)) localHits.push(...await collectProjectHits(opts.replicaStore, params));
  let remoteHits: UnifiedSearchHitInput[] = [];
  if (opts.client && !params.pinnedOnly && opts.engine?.getState().online !== false) {
    try {
      const entityType = params.entityType && params.entityType !== "all" ? params.entityType : undefined;
      const res = await opts.client.search.query({ q: trimmed, ...(params.spaceId ? { spaceId: params.spaceId } : {}), ...(params.projectId ? { projectId: params.projectId } : {}), ...(entityType ? { entityType } : {}), ...(kind ? { kind } : {}), ...(params.tag ? { tag: params.tag } : {}), limit }, params.signal ? { signal: params.signal } : undefined);
      remoteHits = res.hits.map(mapRemoteSearchHitToUnified);
    } catch (err) {
      if (!((opts.replicaStore || searchIndex) && isNetErr(err, opts.engine))) throw err;
    }
  }
  return mergeUnifiedSearchHits({ localHits, remoteHits, query: trimmed, entityTypeFilter: params.entityType ?? "all", kindFilter: params.kind ?? "all", projectIdFilter: params.projectId ?? null, spaceIdFilter: params.spaceId ?? null, limit });
}

/** Connected Sync V4 implementation of `WorkspaceDataAdapter` (replica-first reads, SyncEngine/HTTP writes). */
export function createConnectedSyncAdapter(deps: ConnectedSyncAdapterDeps): WorkspaceDataAdapter {
  const opts: ReadOpts = { client: deps.client ?? null, engine: deps.engine ?? null, replicaStore: deps.replicaStore ?? null, isReplicaFresh: deps.isReplicaFresh };
  const searchIndex = deps.searchIndex ?? null;
  const listeners = new Set<() => void>();
  const writes = createConnectedWrites({ client: opts.client, engine: opts.engine, replicaStore: opts.replicaStore, workspaceId: deps.workspaceId, defaultSpaceId: deps.defaultSpaceId, notifyChange: () => { for (const l of [...listeners]) l(); } });

  return {
    mode: "connected",
    subscribe(listener) {
      listeners.add(listener);
      const unsubExt = deps.subscribeReplica?.(listener);
      const unsubEng = !deps.subscribeReplica && opts.engine ? opts.engine.subscribeReplicaDelta(() => listener()) : undefined;
      return () => { listeners.delete(listener); unsubExt?.(); unsubEng?.(); };
    },
    documents: {
      list: (p: ReadReplicaDocumentsParams = {}) => execRead<readonly DocumentSummary[]>(opts, (s) => readReplicaDocuments(s, p), (c) => c.documents.list(p), []),
      listPage: (p, cursor, size) => execRead<PaginatedDocumentListResponse>(opts, (s) => readReplicaDocumentPage(s, p, cursor, size, Boolean(opts.engine?.getState().bootstrapComplete)), (c) => c.documents.listPage({ ...p, limit: size, ...(cursor ? { cursor } : {}) }), { documents: [], total: 0, hasMore: false, nextCursor: null }),
      get: (id: DocumentId) => execRead<DocumentRecord | null>(opts, (s) => readReplicaDocument(s, id), (c) => fetchOrNull(() => c.documents.get(id)), null),
      ...writes.documents,
    },
    tasks: {
      list: (p: ListTasksParams = {}) => execRead<readonly TaskRecord[]>(opts, (s) => readReplicaTasks(s, p), (c) => c.tasks.list(p), []),
      listPage: (p: ListTasksParams = {}) => execRead<PaginatedTaskListResponse>(opts, async (s) => { const pg = await readReplicaTaskPage(s, p); if (!pg) return null; const { complete: _c, ...rest } = pg; return rest; }, (c) => c.tasks.listPage(p), { tasks: [], total: 0, hasMore: false, nextCursor: null }),
      get: (id: TaskId) => execRead<TaskRecord | null>(opts, (s) => readReplicaTask(s, id), (c) => fetchOrNull(() => c.tasks.get(id)), null),
      listSubtasks: (id: TaskId) => execRead<readonly TaskRecord[]>(opts, (s) => readReplicaTaskSubtasks(s, id), (c) => c.tasks.listSubtasks(id), []),
      ...writes.tasks,
    },
    projects: {
      list: (p: ReadReplicaProjectsParams = {}) => execRead<readonly ProjectWithTaskStats[]>(opts, (s) => readReplicaProjectsWithTaskStats(s, p), (c) => c.projects.list(p), []),
      get: (id: ProjectId) => execRead<ProjectWithTaskStats | null>(opts, (s) => readReplicaProjectWithTaskStats(s, id), (c) => fetchOrNull(() => c.projects.get(id)), null),
      ...writes.projects,
    },
    spaces: {
      list: (o: ReadReplicaSpacesOptions = {}) => execRead<readonly Space[]>(opts, (s) => readReplicaSpaces(s, o), (c) => c.spaces.list(o), []),
      get: (id: SpaceId) => execRead<Space | null>(opts, async (s) => (await readReplicaSpaces(s, { includeArchived: true })).find((sp) => sp.id === id) ?? null, async (c) => (await fetchOrNull(() => c.spaces.get(id))) ?? null, null),
      ...writes.spaces,
    },
    outlineNodes: {
      list: (docId) => execRead(opts, (s) => readReplicaOutlineNodes(s, docId), (c) => c.outlineNodes.list(docId), []),
      batch: (docId, ops, o) => writes.batchOutlineNodes(docId, ops, o),
    },
    daily: {
      get: (date) => execRead<DailyOutlineResponse | null>(opts, (s) => readReplicaDailyOutline(s, date), (c) => fetchOrNull(() => c.documents.getDaily(date)), null),
      append: (date, input) => writes.appendDaily(date, input),
    },
    savedViews: { list: () => execRead(opts, (s) => readReplicaSavedViews(s), (c) => c.savedViews.list(), []), ...writes.savedViews },
    tags: { list: () => execRead(opts, (s) => readReplicaWorkspaceTags(s), (c) => c.tags.list(), []), setEntityTags: (t, id, tags) => writes.setEntityTags(t, id, tags) },
    links: { list: (p: ReadReplicaEntityLinksParams = {}) => execRead<readonly EntityLinkRecord[]>(opts, (s) => readReplicaEntityLinks(s, p), (c) => c.links.list(p), []) },
    searchEnriched: (params) => searchConnected(opts, searchIndex, params),
  };
}
