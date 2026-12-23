import {
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  ignoreExpectedError,
  isPlainRecord,
  normalizeTagKey,
  TASK_SCHEDULED_STATES,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type OpenEntityType,
  type OutlineNode,
  type ProjectId,
  type ProjectWithTaskStats,
  type SavedView,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import { inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import { readStr } from "../storage/local-vault-record-readers.ts";
import {
  LOCAL_VAULT_WORKSPACE_PLACEHOLDER,
  normalizeLocalVaultDocument,
  normalizeLocalVaultLink,
  normalizeLocalVaultOutlineNode,
  normalizeLocalVaultProject,
  normalizeLocalVaultSavedView,
  normalizeLocalVaultSpace,
  normalizeLocalVaultTask,
} from "./local-vault-normalizers.ts";

export {
  normalizeLocalVaultDocument,
  normalizeLocalVaultLink,
  normalizeLocalVaultOutlineNode,
  normalizeLocalVaultProject,
  normalizeLocalVaultTask,
};

const LOCAL_VAULT_DEFAULT_SPACE_ID = "spc_local_inbox";

export async function readLocalVaultSpaces(
  replicaStore: LocalReplicaStore,
  options?: { readonly includeArchived?: boolean | undefined },
): Promise<Space[]> {
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Space);
  const spaces: Space[] = [];
  for (const entity of entities) {
    const sp = normalizeLocalVaultSpace(entity.data);
    if (!sp) continue;
    if (!options?.includeArchived && sp.archivedAt) continue;
    spaces.push(sp);
  }
  return spaces.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export interface LocalVaultDocumentFilter {
  readonly spaceId?: SpaceId | null | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | null | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly q?: string | undefined;
  readonly trashedOnly?: boolean | undefined;
}

function matchesDocumentFilter(
  doc: DocumentRecord,
  filter: LocalVaultDocumentFilter,
  normalizedTag: string | null,
  queryLower: string,
): boolean {
  if (doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return false;
  const isTrashed = Boolean(doc.trashedAt);
  if (filter.trashedOnly ? !isTrashed : isTrashed) return false;
  if (filter.spaceId && doc.spaceId !== filter.spaceId) return false;
  if (filter.kind && doc.kind !== filter.kind) return false;
  if (filter.pinnedOnly && !doc.pinned) return false;
  if (filter.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) return false;
  if (normalizedTag && !doc.tags.some((t) => normalizeTagKey(t) === normalizedTag)) return false;
  if (
    queryLower &&
    !doc.title.toLowerCase().includes(queryLower) &&
    !doc.contentText.toLowerCase().includes(queryLower) &&
    !doc.tags.some((t) => t.toLowerCase().includes(queryLower))
  ) {
    return false;
  }
  return true;
}

async function readLocalVaultDocumentRecords(
  replicaStore: LocalReplicaStore,
  filter: LocalVaultDocumentFilter = {},
): Promise<DocumentRecord[]> {
  const entities = await replicaStore.listEntities(
    CORE_ENTITY_TYPES.byKey.Document,
    filter.spaceId ? { spaceId: filter.spaceId } : undefined,
  );
  const normalizedTag = filter.tag ? normalizeTagKey(filter.tag) : null;
  const queryLower = filter.q ? filter.q.trim().toLowerCase() : "";
  const results: DocumentRecord[] = [];
  for (const entity of entities) {
    const doc = normalizeLocalVaultDocument(entity.data, entity.version ?? 1);
    if (!doc || !matchesDocumentFilter(doc, filter, normalizedTag, queryLower)) continue;
    results.push(doc);
  }
  return results.sort((a, b) => {
    if (filter.trashedOnly) {
      const bTrash = b.trashedAt ? b.trashedAt : "";
      const aTrash = a.trashedAt ? a.trashedAt : "";
      return bTrash.localeCompare(aTrash) || a.id.localeCompare(b.id);
    }
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
  });
}

export async function readLocalVaultDocuments(
  replicaStore: LocalReplicaStore,
  filter: LocalVaultDocumentFilter = {},
): Promise<DocumentSummary[]> {
  const docs = await readLocalVaultDocumentRecords(replicaStore, filter);
  return docs.map(({ contentMarkdown: _md, contentText: _txt, ...summary }) => summary);
}

export async function readLocalVaultDailyOutline(
  replicaStore: LocalReplicaStore,
  date: string,
): Promise<DailyOutlineResponse | null> {
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Document);
  let matchedDoc: DocumentRecord | null = null;
  for (const entity of entities) {
    const doc = normalizeLocalVaultDocument(entity.data, entity.version ?? 1);
    if (doc && doc.dailyDate === date && !doc.trashedAt) {
      if (!matchedDoc || doc.kind === DOCUMENT_KINDS.byKey.Outline) {
        matchedDoc = doc;
      }
      if (doc.kind === DOCUMENT_KINDS.byKey.Outline) break;
    }
  }
  if (!matchedDoc) return null;
  const nodeEntities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.OutlineNode, {
    scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
    scopeRootId: matchedDoc.id,
  });
  const nodes: OutlineNode[] = [];
  for (const entity of nodeEntities) {
    const node = normalizeLocalVaultOutlineNode(entity.data);
    if (node && !node.deletedAt) nodes.push(node);
  }
  nodes.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id));
  return { document: matchedDoc, nodes, created: false };
}

export async function readLocalVaultTasks(
  replicaStore: LocalReplicaStore,
  filter?: {
    readonly spaceId?: SpaceId | null | undefined;
    readonly projectId?: string | null | undefined;
    readonly includeCompleted?: boolean | undefined;
    readonly scheduledState?:
      | typeof TASK_SCHEDULED_STATES.byKey.Scheduled
      | typeof TASK_SCHEDULED_STATES.byKey.Unscheduled
      | undefined;
  },
): Promise<TaskRecord[]> {
  const entities = await replicaStore.listEntities(
    CORE_ENTITY_TYPES.byKey.Task,
    filter?.spaceId ? { spaceId: filter.spaceId } : undefined,
  );
  const tasks: TaskRecord[] = [];
  for (const entity of entities) {
    const task = normalizeLocalVaultTask(entity.data, entity.version ?? 1);
    if (!task) continue;
    if (filter?.spaceId && task.spaceId !== filter.spaceId) continue;
    if (filter?.projectId && task.projectId !== filter.projectId) continue;
    if (
      filter?.includeCompleted === false &&
      (task.completedAt !== null || task.canceledAt !== null)
    ) {
      continue;
    }
    if (
      filter?.scheduledState === TASK_SCHEDULED_STATES.byKey.Unscheduled &&
      task.scheduledDate !== null
    ) {
      continue;
    }
    if (
      filter?.scheduledState === TASK_SCHEDULED_STATES.byKey.Scheduled &&
      task.scheduledDate === null
    ) {
      continue;
    }
    tasks.push(task);
  }
  return tasks.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id));
}

export async function readLocalVaultProjects(
  replicaStore: LocalReplicaStore,
  filter?: { readonly spaceId?: SpaceId | null | undefined },
): Promise<ProjectWithTaskStats[]> {
  const [projectEntities, tasks] = await Promise.all([
    replicaStore.listEntities(
      CORE_ENTITY_TYPES.byKey.Project,
      filter?.spaceId ? { spaceId: filter.spaceId } : undefined,
    ),
    readLocalVaultTasks(replicaStore, {
      ...(filter?.spaceId ? { spaceId: filter.spaceId } : {}),
      includeCompleted: true,
    }),
  ]);
  const counts = new Map<string, { total: number; completed: number }>();
  for (const task of tasks) {
    if (!task.projectId) continue;
    const prev = counts.get(task.projectId) ?? { total: 0, completed: 0 };
    prev.total += 1;
    if (task.completedAt !== null) prev.completed += 1;
    counts.set(task.projectId, prev);
  }
  const projects: ProjectWithTaskStats[] = [];
  for (const entity of projectEntities) {
    const rawId = isPlainRecord(entity.data) ? readStr(entity.data, "id") : null;
    const proj = normalizeLocalVaultProject(entity.data, rawId ? counts.get(rawId) : undefined);
    if (!proj || proj.archivedAt) continue;
    if (filter?.spaceId && proj.spaceId !== filter.spaceId) continue;
    projects.push(proj);
  }
  return projects.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export interface LocalVaultSpaceHubData {
  readonly space: Space | null;
  readonly childSpaces: readonly Space[];
  readonly documents: readonly DocumentSummary[];
  readonly tasks: readonly TaskRecord[];
  readonly projects: readonly ProjectWithTaskStats[];
}

/**
 * Lightweight single-space aggregation helper shared with Wave 3B Space Hub views
 * so screens avoid redundant full-vault scans and duplicated filter logic.
 */
export async function readLocalVaultSpaceHubData(
  replicaStore: LocalReplicaStore,
  spaceId: SpaceId,
): Promise<LocalVaultSpaceHubData> {
  const [allSpaces, documents, tasks, projects] = await Promise.all([
    readLocalVaultSpaces(replicaStore, { includeArchived: true }),
    readLocalVaultDocuments(replicaStore, { spaceId, trashedOnly: false }),
    readLocalVaultTasks(replicaStore, { spaceId, includeCompleted: true }),
    readLocalVaultProjects(replicaStore, { spaceId }),
  ]);
  const space = allSpaces.find((entry) => entry.id === spaceId) ?? null;
  const childSpaces = allSpaces.filter((entry) => entry.parentId === spaceId && !entry.archivedAt);
  return { space, childSpaces, documents, tasks, projects };
}

export async function readLocalVaultSavedViews(replicaStore: LocalReplicaStore): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.SavedView);
  const views: SavedView[] = [];
  for (const entity of entities) {
    const view = normalizeLocalVaultSavedView(entity.data);
    if (view) views.push(view);
  }
  return views;
}

export interface LocalVaultSearchHit {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly id: string;
  readonly documentId: DocumentId | null;
  readonly projectId: ProjectId | null;
  readonly title: string;
  readonly kind: DocumentKind | null;
  readonly excerpt: string;
  readonly snippetMarkdown: string;
  readonly spaceId: SpaceId | null;
  readonly tags: readonly string[];
  readonly updatedAt: string | null;
  readonly source: "local";
  readonly score: number;
}

interface LocalVaultSearchOptions {
  readonly query: string;
  readonly kindFilter:
    | "all"
    | DocumentKind
    | Extract<OpenEntityType, "task">
    | Extract<OpenEntityType, "project">;
  readonly spaceId?: SpaceId | null | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly limit?: number | undefined;
}

function toDocSearchHit(doc: DocumentRecord, score: number, excerpt?: string): LocalVaultSearchHit {
  const snippet = excerpt !== undefined && excerpt.length > 0 ? excerpt : doc.excerpt;
  return {
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entityId: doc.id,
    id: doc.id,
    documentId: doc.id,
    projectId: null,
    title: doc.title,
    kind: doc.kind,
    excerpt: snippet,
    snippetMarkdown: snippet,
    spaceId: doc.spaceId,
    tags: doc.tags,
    updatedAt: doc.updatedAt,
    source: "local",
    score,
  };
}

function matchesDocKindFilter(
  doc: DocumentRecord,
  kindFilter: LocalVaultSearchOptions["kindFilter"],
): boolean {
  if (kindFilter === "article" || kindFilter === "outline" || kindFilter === "clip") {
    return doc.kind === kindFilter;
  }
  return true;
}

function isExpectedFtsSyntaxError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /fts5|syntax error|no such column|unterminated|malformed match/i.test(message);
}

async function searchLocalVaultDocs(
  session: LocalVaultSession,
  allDocs: readonly DocumentRecord[],
  options: LocalVaultSearchOptions,
  limit: number,
  normalizedTag: string | null,
): Promise<LocalVaultSearchHit[]> {
  const hits: LocalVaultSearchHit[] = [];
  const seen = new Set<string>();
  const searchIndex = session.stores.searchIndex;
  if (typeof searchIndex.searchEnriched === "function") {
    try {
      const ftsKind =
        options.kindFilter === "article" ||
        options.kindFilter === "outline" ||
        options.kindFilter === "clip"
          ? options.kindFilter
          : undefined;
      const ftsHits = await searchIndex.searchEnriched(options.query, {
        limit,
        ...(options.spaceId ? { spaceIds: [options.spaceId] } : {}),
        ...(ftsKind ? { kind: ftsKind } : {}),
        ...(options.tag ? { tag: options.tag } : {}),
      });
      const docById = new Map(allDocs.map((d) => [d.id, d]));
      for (const hit of ftsHits) {
        const doc = docById.get(hit.id);
        if (!doc || !matchesDocKindFilter(doc, options.kindFilter)) continue;
        if (options.pinnedOnly && !doc.pinned) continue;
        seen.add(doc.id);
        hits.push(toDocSearchHit(doc, hit.score, hit.excerpt));
      }
    } catch (err) {
      if (!isExpectedFtsSyntaxError(err)) {
        throw err;
      }
      ignoreExpectedError(err, "parse_invalid");
    }
  }
  const lower = options.query.toLowerCase();
  for (const doc of allDocs) {
    if (seen.has(doc.id) || !matchesDocKindFilter(doc, options.kindFilter)) continue;
    if (options.spaceId && doc.spaceId !== options.spaceId) continue;
    if (options.pinnedOnly && !doc.pinned) continue;
    if (normalizedTag && !doc.tags.some((t) => normalizeTagKey(t) === normalizedTag)) continue;
    const hitText =
      doc.title.toLowerCase().includes(lower) ||
      doc.contentText.toLowerCase().includes(lower) ||
      doc.excerpt.toLowerCase().includes(lower) ||
      doc.tags.some((t) => t.toLowerCase().includes(lower));
    if (hitText) hits.push(toDocSearchHit(doc, 1));
  }
  return hits;
}

function searchLocalVaultTasks(
  allTasks: readonly TaskRecord[],
  lower: string,
  options: LocalVaultSearchOptions,
  normalizedTag: string | null,
): LocalVaultSearchHit[] {
  const hits: LocalVaultSearchHit[] = [];
  for (const task of allTasks) {
    if (options.spaceId && task.spaceId !== options.spaceId) continue;
    if (normalizedTag && !task.tags.some((t) => normalizeTagKey(t) === normalizedTag)) continue;
    const matched =
      task.title.toLowerCase().includes(lower) ||
      task.descriptionText.toLowerCase().includes(lower) ||
      task.tags.some((t) => t.toLowerCase().includes(lower));
    if (!matched) continue;
    hits.push({
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      entityId: task.id,
      id: task.id,
      documentId: null,
      projectId: task.projectId,
      title: task.title,
      kind: null,
      excerpt: task.descriptionText,
      snippetMarkdown: task.descriptionMarkdown,
      spaceId: task.spaceId,
      tags: task.tags,
      updatedAt: task.updatedAt,
      source: "local",
      score: 1,
    });
  }
  return hits;
}

function searchLocalVaultProjects(
  allProjects: readonly ProjectWithTaskStats[],
  lower: string,
  spaceId?: SpaceId | null,
): LocalVaultSearchHit[] {
  const hits: LocalVaultSearchHit[] = [];
  for (const proj of allProjects) {
    if (spaceId && proj.spaceId !== spaceId) continue;
    const matched =
      proj.name.toLowerCase().includes(lower) ||
      proj.summary.toLowerCase().includes(lower) ||
      proj.keyPrefix.toLowerCase().includes(lower);
    if (!matched) continue;
    hits.push({
      entityType: CORE_ENTITY_TYPES.byKey.Project,
      entityId: proj.id,
      id: proj.id,
      documentId: null,
      projectId: proj.id,
      title: proj.name,
      kind: null,
      excerpt: proj.summary,
      snippetMarkdown: proj.summary,
      spaceId: proj.spaceId,
      tags: [],
      updatedAt: proj.updatedAt,
      source: "local",
      score: 1,
    });
  }
  return hits;
}

/**
 * Performs 100% on-device search across the active `LocalVaultSession`, loading only the entity
 * collections requested by `kindFilter`, using SQLite FTS5 when indexed, and falling back to
 * full `contentText` matching only on expected FTS syntax errors (`L6-P2-16`, `L6-P3-31`).
 */
export async function searchLocalVault(
  session: LocalVaultSession,
  options: LocalVaultSearchOptions,
): Promise<{ readonly items: readonly LocalVaultSearchHit[]; readonly hasSyncedDocs: boolean }> {
  const trimmed = options.query.trim();
  const limit = options.limit ?? 30;
  const replica = session.observedReplicaStore;
  const wantDoc =
    options.kindFilter === "all" ||
    options.kindFilter === "article" ||
    options.kindFilter === "outline" ||
    options.kindFilter === "clip";
  const wantTask =
    !options.pinnedOnly && (options.kindFilter === "all" || options.kindFilter === "task");
  const wantProject =
    !options.pinnedOnly && (options.kindFilter === "all" || options.kindFilter === "project");

  if (!trimmed) {
    const hasSyncedDocs =
      typeof replica.hasAnyEntities === "function"
        ? await replica.hasAnyEntities([
            CORE_ENTITY_TYPES.byKey.Document,
            CORE_ENTITY_TYPES.byKey.Task,
            CORE_ENTITY_TYPES.byKey.Project,
          ])
        : (await readLocalVaultDocuments(replica, { trashedOnly: false })).length > 0;
    return { items: [], hasSyncedDocs };
  }

  const [allDocs, allTasks, allProjects] = await Promise.all([
    wantDoc
      ? readLocalVaultDocumentRecords(replica, {
          trashedOnly: false,
          ...(options.spaceId ? { spaceId: options.spaceId } : {}),
        })
      : Promise.resolve<DocumentRecord[]>([]),
    wantTask
      ? readLocalVaultTasks(replica, {
          includeCompleted: true,
          ...(options.spaceId ? { spaceId: options.spaceId } : {}),
        })
      : Promise.resolve<TaskRecord[]>([]),
    wantProject
      ? readLocalVaultProjects(replica, options.spaceId ? { spaceId: options.spaceId } : undefined)
      : Promise.resolve<ProjectWithTaskStats[]>([]),
  ]);
  const hasSyncedDocs =
    allDocs.length > 0 ||
    allTasks.length > 0 ||
    allProjects.length > 0 ||
    (typeof replica.hasAnyEntities === "function"
      ? await replica.hasAnyEntities([
          CORE_ENTITY_TYPES.byKey.Document,
          CORE_ENTITY_TYPES.byKey.Task,
          CORE_ENTITY_TYPES.byKey.Project,
        ])
      : false);

  const normalizedOptions = { ...options, query: trimmed };
  const normalizedTag = options.tag ? normalizeTagKey(options.tag) : null;
  const lower = trimmed.toLowerCase();
  const hits: LocalVaultSearchHit[] = [];
  if (wantDoc) {
    hits.push(
      ...(await searchLocalVaultDocs(session, allDocs, normalizedOptions, limit, normalizedTag)),
    );
  }
  if (wantTask) {
    hits.push(...searchLocalVaultTasks(allTasks, lower, normalizedOptions, normalizedTag));
  }
  if (wantProject) {
    hits.push(...searchLocalVaultProjects(allProjects, lower, options.spaceId));
  }
  return { items: hits.slice(0, limit), hasSyncedDocs };
}

function useLocalVaultSearch(
  session: LocalVaultSession | null,
  options: LocalVaultSearchOptions & { readonly enabled: boolean },
) {
  const { enabled, query, kindFilter, spaceId, tag, pinnedOnly, limit } = options;
  const [state, setState] = useState<{
    readonly items: readonly LocalVaultSearchHit[];
    readonly hasSyncedDocs: boolean;
    readonly loading: boolean;
    readonly error: string | null;
  }>({ items: [], hasSyncedDocs: false, loading: false, error: null });
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled || !session) return;
    return session.replicaController.subscribe(() => setRevision((prev) => prev + 1));
  }, [enabled, session]);

  useEffect(() => {
    if (!enabled || !session) {
      setState({ items: [], hasSyncedDocs: false, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    void searchLocalVault(session, { query, kindFilter, spaceId, tag, pinnedOnly, limit })
      .then((res) => {
        if (!cancelled) {
          setState({
            items: res.items,
            hasSyncedDocs: res.hasSyncedDocs,
            loading: false,
            error: null,
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setState({
            items: [],
            hasSyncedDocs: false,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, kindFilter, limit, pinnedOnly, query, revision, session, spaceId, tag]);

  return {
    results: state.items,
    isSearching: state.loading,
    hasSyncedDocs: state.hasSyncedDocs,
    errorMessage: state.error,
  };
}

export function useLocalVaultSearchData(
  session: LocalVaultSession | null,
  options: LocalVaultSearchOptions & { readonly enabled: boolean },
) {
  const readSearchDocs = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultDocuments(replica, { trashedOnly: false }),
    [],
  );
  const readSearchSpaces = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const docs = useLocalVaultReplicaValue(
    session,
    options.enabled,
    readSearchDocs,
    [] as readonly DocumentSummary[],
    "search-docs",
  );
  const spaces = useLocalVaultReplicaValue(
    session,
    options.enabled,
    readSearchSpaces,
    [] as readonly Space[],
    "search-spaces",
  );
  const search = useLocalVaultSearch(session, options);
  return {
    recentDocuments: docs.data,
    spaces: spaces.data,
    ...search,
  };
}

/**
 * Ensures at least one active space exists inside the standalone local vault so offline capture,
 * daily notes, and task creation never fail with "missing default space".
 */
export async function ensureLocalVaultDefaultSpace(
  session: LocalVaultSession,
  defaultName: string,
): Promise<Space> {
  const existing = await readLocalVaultSpaces(session.observedReplicaStore);
  const preferred =
    existing.find((sp) => sp.slug === "inbox") ??
    existing.find((sp) => sp.id === LOCAL_VAULT_DEFAULT_SPACE_ID) ??
    existing[0];
  if (preferred) return preferred;

  const nowIso = new Date().toISOString();
  await session.writer.upsertSpace({
    id: LOCAL_VAULT_DEFAULT_SPACE_ID,
    slug: "inbox",
    name: defaultName,
    defaultKind: DOCUMENT_KINDS.byKey.Article,
    sortOrder: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  return {
    id: asSpaceId(LOCAL_VAULT_DEFAULT_SPACE_ID),
    workspaceId: asWorkspaceId(LOCAL_VAULT_WORKSPACE_PLACEHOLDER),
    parentId: null,
    slug: "inbox",
    name: defaultName,
    sortOrder: 0,
    archivedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    icon: null,
    color: null,
    defaultKind: DOCUMENT_KINDS.byKey.Article,
    guidanceDocId: null,
  };
}

/**
 * Hydrates the mobile TanStack `QueryClient` directly from the standalone `LocalVaultSession`
 * SQLite replica with zero HTTP calls.
 */
export async function hydrateQueryClientFromLocalVault(
  queryClient: QueryClient,
  session: LocalVaultSession,
): Promise<void> {
  const replica = session.observedReplicaStore;
  const [activeSpaces, allSpaces, docs, trashedDocs, tasks, projects, savedViews] =
    await Promise.all([
      readLocalVaultSpaces(replica, { includeArchived: false }),
      readLocalVaultSpaces(replica, { includeArchived: true }),
      readLocalVaultDocuments(replica, { trashedOnly: false }),
      readLocalVaultDocuments(replica, { trashedOnly: true }),
      readLocalVaultTasks(replica, { includeCompleted: true }),
      readLocalVaultProjects(replica),
      readLocalVaultSavedViews(replica),
    ]);
  queryClient.setQueryData(inkadeQueryKeys.spaces(false), activeSpaces);
  queryClient.setQueryData(inkadeQueryKeys.spaces(true), allSpaces);
  queryClient.setQueryData(inkadeQueryKeys.documents({}), docs);
  queryClient.setQueryData(inkadeQueryKeys.documents({ trashedOnly: true }), trashedDocs);
  queryClient.setQueryData(inkadeQueryKeys.tasks({ includeCompleted: true }), tasks);
  queryClient.setQueryData(inkadeQueryKeys.projects({ includeArchived: false }), projects);
  queryClient.setQueryData(inkadeQueryKeys.projects({}), projects);
  queryClient.setQueryData(inkadeQueryKeys.savedViews(), savedViews);
}

/**
 * Reactive hook reading normalized data from `LocalVaultSession` when active.
 * Automatically re-runs whenever `session.replicaController` emits a local mutation event,
 * clears stale data on `refreshKey` / `session` changes, and surfaces read errors (`M5`).
 */
export function useLocalVaultReplicaValue<T>(
  session: LocalVaultSession | null,
  enabled: boolean,
  reader: (replicaStore: LocalReplicaStore) => Promise<T>,
  initialValue: T,
  refreshKey: string,
): {
  readonly data: T;
  readonly isPending: boolean;
  readonly error: Error | null;
  readonly refetch: () => Promise<T>;
} {
  const [data, setData] = useState<T>(initialValue);
  const [isPending, setIsPending] = useState(enabled && session !== null);
  const [error, setError] = useState<Error | null>(null);
  const [revision, setRevision] = useState(0);
  const readerRef = useRef(reader);
  readerRef.current = reader;
  const initialValueRef = useRef(initialValue);
  initialValueRef.current = initialValue;
  const activeVaultId = session !== null ? session.vaultId : "";
  const activeContextKey = `${refreshKey}\0${activeVaultId}`;
  const lastContextKeyRef = useRef(activeContextKey);

  useEffect(() => {
    if (!enabled || !session) return;
    return session.replicaController.subscribe(() => {
      setRevision((prev) => prev + 1);
    });
  }, [enabled, session]);

  useEffect(() => {
    const contextChanged = lastContextKeyRef.current !== activeContextKey;
    if (contextChanged) {
      lastContextKeyRef.current = activeContextKey;
      setData(initialValueRef.current);
      setError(null);
    }
    if (!enabled || !session) {
      setIsPending(false);
      return;
    }
    let cancelled = false;
    setIsPending(true);
    setError(null);
    void readerRef.current(session.observedReplicaStore)
      .then((next) => {
        if (!cancelled) {
          setData(next);
          setError(null);
          setIsPending(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setIsPending(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeContextKey, enabled, revision, session]);

  const refetch = async (): Promise<T> => {
    if (!session) return initialValueRef.current;
    try {
      const next = await readerRef.current(session.observedReplicaStore);
      setData(next);
      setError(null);
      return next;
    } catch (err: unknown) {
      const normalized = err instanceof Error ? err : new Error(String(err));
      setError(normalized);
      throw normalized;
    }
  };

  const isStaleContext = lastContextKeyRef.current !== activeContextKey;
  return {
    data: isStaleContext ? initialValue : data,
    isPending: isStaleContext ? enabled && session !== null : isPending,
    error: isStaleContext ? null : error,
    refetch,
  };
}
