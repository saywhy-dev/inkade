import type {
  DocumentKind,
  OpenEntityType,
  ProjectId,
  SearchHit,
  SemanticSearchMode,
  SpaceId,
  UnifiedSearchHitInput,
  UnifiedSearchResultItem,
} from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  SEMANTIC_SEARCH_MODES,
  sortSearchHitsExactTitleFirst,
  tagMatchesHierarchyFilter,
} from "@inkade/core/pure";
import type {
  LocalReplicaStore,
  SyncSearchEnrichedHit,
  SyncSearchIndex,
} from "@inkade/sync-engine";
import type { InkadeClient } from "../../client.ts";
import type { UnifiedSearchQueryFilter } from "../../query-keys.ts";
import { isOfflineOrNetworkFailure } from "../replica/replica-fallback.ts";
import { readReplicaDocuments, readReplicaProjects } from "../replica/replica-readers.ts";
import { readReplicaTasks } from "../replica/replica-tasks.ts";
import type { SyncEngineContextValue } from "../sync-provider.tsx";

export type InstantHybridRemoteMode = SemanticSearchMode;

export interface InstantSearchLocalStores {
  readonly searchIndex?: SyncSearchIndex | null | undefined;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly extraReplicaStores?: readonly LocalReplicaStore[] | undefined;
}

export interface InstantHybridRemoteHit extends SearchHit {
  readonly matchSource?: SemanticSearchMode | undefined;
}

export interface InstantHybridSearchResultItem extends UnifiedSearchResultItem {
  readonly matchSource?: SemanticSearchMode | undefined;
}

export type LocalUnifiedSearchFn = (
  query: string,
  context: {
    readonly entityType?: OpenEntityType | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly spaceId?: SpaceId | undefined;
    readonly tag?: string | undefined;
    readonly limit?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  },
) => Promise<readonly UnifiedSearchHitInput[]> | readonly UnifiedSearchHitInput[];

export interface LocalSearchOutcome {
  readonly identity: string;
  readonly hits: readonly UnifiedSearchHitInput[];
  readonly hasSyncedEntities: boolean;
}

export interface RemoteSearchOutcome {
  readonly identity: string;
  readonly hits: readonly InstantHybridRemoteHit[];
  readonly semanticFallbackError: unknown;
}

const DEFAULT_LOCAL_LIMIT = 20;
const DEFAULT_CHECK_ENTITY_TYPES: readonly OpenEntityType[] = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
];
export const EMPTY_LOCAL_HITS: readonly UnifiedSearchHitInput[] = [];
export const EMPTY_REMOTE_HITS: readonly InstantHybridRemoteHit[] = [];
export const fallbackErrorByRemoteError = new WeakMap<object, unknown>();

export function createAbortError(message = "The operation was aborted."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted) return true;
  return typeof error === "object" && error !== null && Reflect.get(error, "name") === "AbortError";
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw createAbortError();
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export function buildLocalSearchIdentity(filter: UnifiedSearchQueryFilter): string {
  return [
    filter.query,
    filter.spaceId ?? "",
    filter.projectId ?? "",
    filter.entityType ?? "",
    filter.kind ?? "",
    filter.tag ?? "",
    filter.limit !== undefined ? String(filter.limit) : "",
  ].join("\u0000");
}

export function buildActiveSearchIdentity(
  remoteMode: InstantHybridRemoteMode,
  filter: UnifiedSearchQueryFilter,
): string {
  return `${remoteMode}\u0000${buildLocalSearchIdentity(filter)}`;
}

function resolveCheckEntityTypes(entityType: OpenEntityType | undefined): readonly OpenEntityType[] {
  return entityType ? [entityType] : DEFAULT_CHECK_ENTITY_TYPES;
}

function collectUniqueReplicaStores(
  primary: LocalReplicaStore | null | undefined,
  fallback: LocalReplicaStore | null | undefined,
  extras: readonly LocalReplicaStore[] | undefined,
): readonly LocalReplicaStore[] {
  const seen = new Set<LocalReplicaStore>();
  for (const candidate of [primary, fallback, ...(extras ?? [])]) {
    if (candidate) seen.add(candidate);
  }
  return [...seen];
}

function mapEnrichedDocHit(hit: SyncSearchEnrichedHit): UnifiedSearchHitInput {
  return {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: hit.id,
    id: hit.id,
    documentId: hit.id,
    title: hit.title,
    kind: hit.kind,
    excerpt: hit.excerpt,
    spaceId: hit.spaceId,
    tags: hit.tags,
    updatedAt: hit.updatedAt,
    score: hit.score,
  };
}

async function searchLocalDocuments(args: {
  readonly searchIndex: SyncSearchIndex | null;
  readonly primaryReplica: LocalReplicaStore | null;
  readonly filter: UnifiedSearchQueryFilter;
  readonly limit: number;
  readonly signal: AbortSignal | undefined;
}): Promise<readonly UnifiedSearchHitInput[]> {
  const { searchIndex, primaryReplica, filter, limit, signal } = args;
  if (typeof searchIndex?.searchEnriched === "function") {
    const hits = await searchIndex.searchEnriched(filter.query, {
      limit,
      ...(filter.spaceId ? { spaceIds: [filter.spaceId] } : {}),
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.tag ? { tag: filter.tag } : {}),
      ...(signal ? { signal } : {}),
    });
    assertNotAborted(signal);
    const tagFilter = filter.tag;
    const filtered = tagFilter
      ? hits.filter((hit) => hit.tags.some((item) => tagMatchesHierarchyFilter(item, tagFilter)))
      : hits;
    return filtered.slice(0, limit).map(mapEnrichedDocHit);
  }
  if (!primaryReplica) return EMPTY_LOCAL_HITS;
  const docs = await readReplicaDocuments(primaryReplica, {
    q: filter.query,
    ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.tag ? { tag: filter.tag } : {}),
    limit,
  });
  assertNotAborted(signal);
  return docs.map((doc) => ({
    entityType: "document",
    entityId: doc.id,
    id: doc.id,
    documentId: doc.id,
    title: doc.title,
    kind: doc.kind,
    excerpt: doc.excerpt,
    spaceId: doc.spaceId,
    tags: doc.tags,
    updatedAt: doc.updatedAt,
    score: 1,
  }));
}

async function searchLocalTasks(
  replicaStores: readonly LocalReplicaStore[],
  filter: UnifiedSearchQueryFilter,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<readonly UnifiedSearchHitInput[]> {
  const byId = new Map<string, UnifiedSearchHitInput>();
  for (const store of replicaStores) {
    assertNotAborted(signal);
    const tasks = await readReplicaTasks(store, {
      q: filter.query,
      includeCompleted: true,
      ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
      ...(filter.projectId ? { projectId: filter.projectId } : {}),
      ...(filter.tag ? { tag: filter.tag } : {}),
      limit,
    });
    for (const task of tasks ?? []) {
      if (byId.has(task.id)) continue;
      byId.set(task.id, {
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        entityId: task.id,
        projectId: task.projectId,
        title: task.title,
        excerpt: task.descriptionText,
        spaceId: task.spaceId,
        tags: task.tags,
        updatedAt: task.updatedAt,
        score: 1,
      });
      if (byId.size >= limit) return [...byId.values()];
    }
  }
  return [...byId.values()];
}

async function searchLocalProjects(
  replicaStores: readonly LocalReplicaStore[],
  filter: UnifiedSearchQueryFilter,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<readonly UnifiedSearchHitInput[]> {
  const needle = filter.query.trim().toLowerCase();
  if (!needle) return EMPTY_LOCAL_HITS;
  const byId = new Map<string, UnifiedSearchHitInput>();
  for (const store of replicaStores) {
    assertNotAborted(signal);
    const projects = await readReplicaProjects(store, {
      ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
      includeArchived: false,
    });
    for (const project of projects) {
      if (byId.has(project.id)) continue;
      if (filter.projectId && project.id !== filter.projectId) continue;
      const hay = `${project.name} ${project.keyPrefix} ${project.slug} ${project.summary}`.toLowerCase();
      if (!hay.includes(needle)) continue;
      byId.set(project.id, {
        entityType: CORE_ENTITY_TYPES.byKey.Project,
        entityId: project.id,
        projectId: project.id,
        title: project.name,
        excerpt: project.summary,
        spaceId: project.spaceId,
        tags: [],
        updatedAt: project.updatedAt,
        score: 1,
      });
      if (byId.size >= limit) return [...byId.values()];
    }
  }
  return [...byId.values()];
}

async function checkStoresHaveAnyEntities(
  replicaStores: readonly LocalReplicaStore[],
  entityType: OpenEntityType | undefined,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (replicaStores.length === 0) return false;
  const typesToCheck = resolveCheckEntityTypes(entityType);
  const checks = await Promise.all(
    replicaStores.map((store) =>
      typeof store.hasAnyEntities === "function"
        ? store.hasAnyEntities(typesToCheck)
        : Promise.resolve(false),
    ),
  );
  assertNotAborted(signal);
  return checks.some(Boolean);
}

async function runCustomLocalSearch(args: {
  readonly identity: string;
  readonly searchLocal: LocalUnifiedSearchFn;
  readonly replicaStore: LocalReplicaStore | null;
  readonly filter: UnifiedSearchQueryFilter;
  readonly checkHasSyncedEntities: boolean;
  readonly signal: AbortSignal | undefined;
}): Promise<LocalSearchOutcome> {
  const customHits = await args.searchLocal(args.filter.query, {
    entityType: args.filter.entityType,
    projectId: args.filter.projectId,
    kind: args.filter.kind,
    spaceId: args.filter.spaceId,
    tag: args.filter.tag,
    limit: args.filter.limit,
    signal: args.signal,
  });
  assertNotAborted(args.signal);
  if (customHits.length > 0) {
    return { identity: args.identity, hits: customHits, hasSyncedEntities: true };
  }
  const hasSynced = args.checkHasSyncedEntities
    ? await checkStoresHaveAnyEntities(
        args.replicaStore ? [args.replicaStore] : [],
        args.filter.entityType,
        args.signal,
      )
    : false;
  return { identity: args.identity, hits: EMPTY_LOCAL_HITS, hasSyncedEntities: hasSynced };
}

function replicaStoresLackAstQuery(replicaStores: readonly LocalReplicaStore[]): boolean {
  return (
    replicaStores.length > 0 &&
    replicaStores.every((store) => typeof store.queryEntitiesByAst !== "function") &&
    replicaStores.every((store) => typeof store.hasAnyEntities === "function")
  );
}

function computeLocalSearchTargets(
  filter: UnifiedSearchQueryFilter,
  storesLackAst: boolean,
  primaryReplica: LocalReplicaStore | null,
  hasReplicaStores: boolean,
): { readonly wantDocs: boolean; readonly wantTasks: boolean; readonly wantProjects: boolean } {
  const isAllOrType = (target: OpenEntityType): boolean =>
    filter.entityType === undefined || filter.entityType === target;
  const canQueryTasksDirectly =
    !storesLackAst ||
    (primaryReplica !== null && typeof primaryReplica.queryEntitiesByAst === "function");
  return {
    wantDocs: isAllOrType(CORE_ENTITY_TYPES.byKey.Document) && !filter.projectId,
    wantTasks: hasReplicaStores && canQueryTasksDirectly && isAllOrType(CORE_ENTITY_TYPES.byKey.Task) && !filter.kind,
    wantProjects:
      hasReplicaStores &&
      canQueryTasksDirectly &&
      isAllOrType(CORE_ENTITY_TYPES.byKey.Project) &&
      !filter.kind &&
      !filter.tag,
  };
}

export async function runLocalSearchQuery(args: {
  readonly identity: string;
  readonly searchLocal: LocalUnifiedSearchFn | undefined;
  readonly resolveLocalStores: (() => Promise<InstantSearchLocalStores | null>) | undefined;
  readonly searchIndex: SyncSearchIndex | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly filter: UnifiedSearchQueryFilter;
  readonly checkHasSyncedEntities: boolean;
  readonly signal: AbortSignal | undefined;
}): Promise<LocalSearchOutcome> {
  const {
    identity,
    searchLocal,
    resolveLocalStores,
    searchIndex,
    replicaStore,
    filter,
    checkHasSyncedEntities,
    signal,
  } = args;
  assertNotAborted(signal);

  if (searchLocal) {
    return runCustomLocalSearch({
      identity,
      searchLocal,
      replicaStore,
      filter,
      checkHasSyncedEntities,
      signal,
    });
  }

  const resolved = resolveLocalStores ? await resolveLocalStores() : null;
  assertNotAborted(signal);

  const activeSearchIndex = resolved?.searchIndex ?? searchIndex ?? null;
  const replicaStores = collectUniqueReplicaStores(
    resolved?.replicaStore,
    replicaStore,
    resolved?.extraReplicaStores,
  );
  const primaryReplica = replicaStores[0] ?? null;

  if (!activeSearchIndex && !primaryReplica) {
    return { identity, hits: EMPTY_LOCAL_HITS, hasSyncedEntities: false };
  }

  const storesLackAst = replicaStoresLackAstQuery(replicaStores);
  if (storesLackAst && !activeSearchIndex?.searchEnriched) {
    const hasAny = await checkStoresHaveAnyEntities(replicaStores, filter.entityType, signal);
    if (!hasAny) {
      return { identity, hits: EMPTY_LOCAL_HITS, hasSyncedEntities: false };
    }
  }

  const limit = filter.limit ?? DEFAULT_LOCAL_LIMIT;
  const targets = computeLocalSearchTargets(filter, storesLackAst, primaryReplica, replicaStores.length > 0);

  const [docHits, taskHits, projectHits] = await Promise.all([
    targets.wantDocs
      ? searchLocalDocuments({ searchIndex: activeSearchIndex, primaryReplica, filter, limit, signal })
      : Promise.resolve(EMPTY_LOCAL_HITS),
    targets.wantTasks
      ? searchLocalTasks(replicaStores, filter, limit, signal)
      : Promise.resolve(EMPTY_LOCAL_HITS),
    targets.wantProjects
      ? searchLocalProjects(replicaStores, filter, limit, signal)
      : Promise.resolve(EMPTY_LOCAL_HITS),
  ]);
  assertNotAborted(signal);

  const combined = [...docHits, ...taskHits, ...projectHits];
  if (combined.length > 0) {
    return { identity, hits: combined, hasSyncedEntities: true };
  }
  const hasSyncedEntities = checkHasSyncedEntities
    ? await checkStoresHaveAnyEntities(replicaStores, filter.entityType, signal)
    : false;
  return { identity, hits: EMPTY_LOCAL_HITS, hasSyncedEntities };
}

export function createLinkedController(outerSignal: AbortSignal | undefined): {
  readonly controller: AbortController;
  readonly cleanup: () => void;
} {
  const controller = new AbortController();
  if (!outerSignal) {
    return { controller, cleanup: () => undefined };
  }
  if (outerSignal.aborted) {
    controller.abort(outerSignal.reason);
    return { controller, cleanup: () => undefined };
  }
  const onAbort = (): void => {
    controller.abort(outerSignal.reason);
  };
  outerSignal.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    cleanup: () => outerSignal.removeEventListener("abort", onAbort),
  };
}

function mapSemanticHit(
  hit: Awaited<ReturnType<InkadeClient["search"]["semantic"]>>["hits"][number],
): InstantHybridRemoteHit {
  return {
    entityType: hit.entityType,
    entityId: hit.entityId,
    documentId: hit.documentId ?? null,
    nodeId: hit.nodeId ?? null,
    ...(hit.projectId !== undefined ? { projectId: hit.projectId } : {}),
    spaceId: hit.spaceId,
    ...(hit.kind !== undefined ? { kind: hit.kind } : {}),
    ...(hit.trustTier !== undefined ? { trustTier: hit.trustTier } : {}),
    title: hit.title,
    snippet: hit.snippet,
    tags: hit.tags,
    score: hit.score,
    updatedAt: hit.updatedAt,
    matchSource: hit.matchSource,
  };
}

function mapKeywordHit(hit: SearchHit): InstantHybridRemoteHit {
  return { ...hit, matchSource: SEMANTIC_SEARCH_MODES.byKey.Keyword };
}

export async function runRemoteSearchQuery(args: {
  readonly identity: string;
  readonly client: InkadeClient | null;
  readonly syncCtx: SyncEngineContextValue | null;
  readonly hasLocalSource: boolean;
  readonly remoteMode: InstantHybridRemoteMode;
  readonly filter: UnifiedSearchQueryFilter;
  readonly signal: AbortSignal;
  readonly isIdentityCurrent: (requestIdentity: string) => boolean;
}): Promise<RemoteSearchOutcome> {
  const {
    identity,
    client,
    syncCtx,
    hasLocalSource,
    remoteMode,
    filter,
    signal,
    isIdentityCurrent,
  } = args;
  assertNotAborted(signal);
  if (!client) {
    return { identity, hits: EMPTY_REMOTE_HITS, semanticFallbackError: null };
  }

  const assertStillCurrent = (): void => {
    if (signal.aborted || !isIdentityCurrent(identity)) {
      throw createAbortError();
    }
  };

  const commonInput = {
    q: filter.query,
    ...(filter.spaceId ? { spaceId: filter.spaceId } : {}),
    ...(filter.projectId ? { projectId: filter.projectId } : {}),
    ...(filter.entityType ? { entityType: filter.entityType } : {}),
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.tag ? { tag: filter.tag } : {}),
    ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
  };

  let semanticFallbackError: unknown = null;

  if (remoteMode === SEMANTIC_SEARCH_MODES.byKey.Hybrid || remoteMode === SEMANTIC_SEARCH_MODES.byKey.Semantic) {
    try {
      const res = await client.search.semantic(
        { ...commonInput, mode: remoteMode },
        { signal },
      );
      assertStillCurrent();
      return {
        identity,
        hits: res.hits.map(mapSemanticHit),
        semanticFallbackError: null,
      };
    } catch (err) {
      if (isAbortError(err, signal) || !isIdentityCurrent(identity)) {
        throw createAbortError();
      }
      if (hasLocalSource && isOfflineOrNetworkFailure(err, syncCtx?.engine ?? null)) {
        return { identity, hits: EMPTY_REMOTE_HITS, semanticFallbackError: null };
      }
      semanticFallbackError = err;
      if (remoteMode === SEMANTIC_SEARCH_MODES.byKey.Semantic) {
        const errorObj = toError(err);
        fallbackErrorByRemoteError.set(errorObj, err);
        throw errorObj;
      }
    }
  }

  try {
    const res = await client.search.query(commonInput, { signal });
    assertStillCurrent();
    return {
      identity,
      hits: res.hits.map(mapKeywordHit),
      semanticFallbackError,
    };
  } catch (err) {
    if (isAbortError(err, signal) || !isIdentityCurrent(identity)) {
      throw createAbortError();
    }
    if (hasLocalSource && isOfflineOrNetworkFailure(err, syncCtx?.engine ?? null)) {
      return {
        identity,
        hits: EMPTY_REMOTE_HITS,
        semanticFallbackError,
      };
    }
    const errorObj = toError(err);
    if (semanticFallbackError !== null) {
      fallbackErrorByRemoteError.set(errorObj, semanticFallbackError);
    }
    throw errorObj;
  }
}

export function attachMatchSourceToMergedItems(
  items: readonly UnifiedSearchResultItem[],
  remoteHits: readonly InstantHybridRemoteHit[],
  remoteMode: InstantHybridRemoteMode,
  query?: string,
): readonly InstantHybridSearchResultItem[] {
  if (items.length === 0) return items;
  const remoteMatchByKey = new Map<string, SemanticSearchMode>();
  for (const hit of remoteHits) {
    if (!hit.matchSource) continue;
    const key = `${hit.entityType}:${hit.entityId}`;
    if (!remoteMatchByKey.has(key)) {
      remoteMatchByKey.set(key, hit.matchSource);
    }
  }
  const annotated = items.map((item): InstantHybridSearchResultItem => {
    const remoteSource = remoteMatchByKey.get(`${item.entityType}:${item.entityId}`);
    if (remoteSource) {
      return { ...item, matchSource: remoteSource };
    }
    if (item.source === "local" || remoteMode === SEMANTIC_SEARCH_MODES.byKey.Keyword) {
      return { ...item, matchSource: SEMANTIC_SEARCH_MODES.byKey.Keyword };
    }
    return { ...item, matchSource: remoteMode };
  });
  return query !== undefined ? sortSearchHitsExactTitleFirst(annotated, query) : annotated;
}
