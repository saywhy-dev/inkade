import {
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  isPlainRecord,
  normalizeTagKey,
  TASK_SCHEDULED_STATES,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
  type ProjectWithTaskStats,
  type SavedView,
  type Space,
  type SpaceId,
  type TaskRecord,
} from "@inkade/core";
import { inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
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

interface LocalVaultDocumentFilter {
  readonly spaceId?: SpaceId | null | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | null | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly q?: string | undefined;
  readonly trashedOnly?: boolean | undefined;
}

async function readLocalVaultSpaces(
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

async function readLocalVaultDocuments(
  replicaStore: LocalReplicaStore,
  filter: LocalVaultDocumentFilter = {},
): Promise<DocumentSummary[]> {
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
  results.sort((a, b) => {
    if (filter.trashedOnly) {
      const bTrash = b.trashedAt ? b.trashedAt : "";
      const aTrash = a.trashedAt ? a.trashedAt : "";
      return bTrash.localeCompare(aTrash) || a.id.localeCompare(b.id);
    }
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
  });
  return results.map(({ contentMarkdown: _md, contentText: _txt, ...summary }) => summary);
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

async function readLocalVaultProjects(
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

async function readLocalVaultSavedViews(replicaStore: LocalReplicaStore): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.SavedView);
  const views: SavedView[] = [];
  for (const entity of entities) {
    const view = normalizeLocalVaultSavedView(entity.data);
    if (view) views.push(view);
  }
  return views;
}

/**
 * Ensures at least one active space exists inside the standalone local vault so offline capture
 * and daily notes never fail with "missing default space".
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
