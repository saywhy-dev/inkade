import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  deduplicateTags,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  ignoreExpectedError,
  isPlainRecord,
  normalizeTagKey,
  PROJECT_STATUSES,
  stripMarkdownToExcerpt,
  stripMarkdownToPlainText,
  TASK_PRIORITIES,
  TASK_SCHEDULED_STATES,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTriageState,
  type OpenEntityType,
  type OutlineNode,
  type ProjectId,
  type ProjectStatus,
  type ProjectWithTaskStats,
  type SavedView,
  type Space,
  type SpaceId,
  type TaskPriority,
  type TaskRecord,
  type WorkspaceId,
} from "@inkade/core";
import { inkadeQueryKeys, type DailyOutlineResponse } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LocalVaultSession } from "../api/local-vault-session.ts";

const LOCAL_VAULT_DEFAULT_SPACE_ID = "spc_local_inbox";
const LOCAL_VAULT_WORKSPACE_PLACEHOLDER = "ws_local_vault";

function strOr(rec: Record<string, unknown>, key: string, fallback: string): string {
  const val = rec[key];
  return typeof val === "string" ? val : fallback;
}

function strOrNull(rec: Record<string, unknown>, key: string): string | null {
  const val = rec[key];
  return typeof val === "string" ? val : null;
}

function numOr(rec: Record<string, unknown>, key: string, fallback: number): number {
  const val = rec[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function strArray(rec: Record<string, unknown>, key: string): string[] {
  const val = rec[key];
  return Array.isArray(val) ? val.filter((item): item is string => typeof item === "string") : [];
}

function resolveWorkspaceId(rec: Record<string, unknown>): WorkspaceId {
  return asWorkspaceId(strOr(rec, "workspaceId", LOCAL_VAULT_WORKSPACE_PLACEHOLDER));
}

function toLocalVaultDefaultKind(raw: string | null): DocumentKind | null {
  if (
    raw === DOCUMENT_KINDS.byKey.Article ||
    raw === DOCUMENT_KINDS.byKey.Outline ||
    raw === DOCUMENT_KINDS.byKey.Clip
  ) {
    return raw;
  }
  return null;
}

function normalizeLocalVaultSpace(raw: unknown): Space | null {
  if (!isPlainRecord(raw)) return null;
  const id = strOrNull(raw, "id");
  const name = strOrNull(raw, "name");
  if (!id || !name) return null;
  const now = strOr(raw, "updatedAt", new Date(0).toISOString());
  const parentRaw = strOrNull(raw, "parentId");
  const guidanceRaw = strOrNull(raw, "guidanceDocId");
  return {
    id: asSpaceId(id),
    workspaceId: resolveWorkspaceId(raw),
    parentId: parentRaw ? asSpaceId(parentRaw) : null,
    slug: strOr(raw, "slug", id),
    name,
    sortOrder: numOr(raw, "sortOrder", 0),
    archivedAt: strOrNull(raw, "archivedAt"),
    createdAt: strOr(raw, "createdAt", now),
    updatedAt: now,
    icon: strOrNull(raw, "icon"),
    color: strOrNull(raw, "color"),
    defaultKind: toLocalVaultDefaultKind(strOrNull(raw, "defaultKind")),
    guidanceDocId: guidanceRaw ? asDocumentId(guidanceRaw) : null,
  };
}

function toTrustTier(raw: string): DocumentRecord["trustTier"] {
  if (
    raw === CONTENT_TRUST_TIERS.byKey.AgentAuthored ||
    raw === CONTENT_TRUST_TIERS.byKey.ExternalClip ||
    raw === CONTENT_TRUST_TIERS.byKey.ExternalIngest ||
    raw === CONTENT_TRUST_TIERS.byKey.CollaboratorInput
  ) {
    return raw;
  }
  return CONTENT_TRUST_TIERS.byKey.OwnerAuthored;
}

function parseTriageState(raw: unknown): DocumentTriageState | null {
  if (!isPlainRecord(raw)) return null;
  return {
    archived: raw["archived"] === true,
    snoozedUntil: strOrNull(raw, "snoozedUntil"),
    markedUnread: raw["markedUnread"] === true,
    noteMarkdown: strOrNull(raw, "noteMarkdown"),
  };
}

function parseEmbeddedEntity(raw: unknown): OutlineNode["embeddedEntity"] {
  if (!isPlainRecord(raw)) return null;
  const entityType = strOrNull(raw, "entityType");
  const entityId = strOrNull(raw, "entityId");
  if (!entityType || !entityId) return null;
  return { entityType: entityType as OpenEntityType, entityId };
}

export function normalizeLocalVaultDocument(raw: unknown, fallbackVersion = 1): DocumentRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = strOrNull(raw, "id");
  const spaceId = strOrNull(raw, "spaceId");
  if (!id || !spaceId) return null;
  const now = strOr(raw, "updatedAt", new Date(0).toISOString());
  const contentMarkdown = strOr(raw, "contentMarkdown", "");
  const contentText = strOr(raw, "contentText", stripMarkdownToPlainText(contentMarkdown));
  const rawExcerpt = strOrNull(raw, "excerpt");
  const visibility =
    strOr(raw, "visibility", DOCUMENT_VISIBILITIES.byKey.User) ===
    DOCUMENT_VISIBILITIES.byKey.SystemHidden
      ? DOCUMENT_VISIBILITIES.byKey.SystemHidden
      : DOCUMENT_VISIBILITIES.byKey.User;
  const properties = isPlainRecord(raw["properties"]) ? raw["properties"] : {};
  const triage = parseTriageState(raw["triage"]);
  const sourceMeta = isPlainRecord(raw["sourceMeta"])
    ? (raw["sourceMeta"] as DocumentRecord["sourceMeta"])
    : null;
  const lastEditedBy = strOrNull(raw, "lastEditedByType");
  const ownerAttestedByRaw = strOrNull(raw, "ownerAttestedBy");
  return {
    id: asDocumentId(id),
    workspaceId: resolveWorkspaceId(raw),
    spaceId: asSpaceId(spaceId),
    kind: toLocalVaultDefaultKind(strOrNull(raw, "kind")) ?? DOCUMENT_KINDS.byKey.Article,
    title: strOr(raw, "title", ""),
    slug: strOr(raw, "slug", id),
    contentMarkdown,
    contentText,
    excerpt: rawExcerpt && rawExcerpt.length > 0 ? rawExcerpt : stripMarkdownToExcerpt(contentMarkdown),
    tags: deduplicateTags(strArray(raw, "tags")),
    docStatus: strOrNull(raw, "docStatus") as DocumentRecord["docStatus"],
    dailyDate: strOrNull(raw, "dailyDate"),
    sourceUrl: strOrNull(raw, "sourceUrl"),
    sourceMeta,
    icon: strOrNull(raw, "icon"),
    pinned: raw["pinned"] === true,
    visibility,
    trustTier: toTrustTier(strOr(raw, "trustTier", CONTENT_TRUST_TIERS.byKey.OwnerAuthored)),
    ownerAttestedAt: strOrNull(raw, "ownerAttestedAt"),
    ownerAttestedBy: ownerAttestedByRaw ? asUserId(ownerAttestedByRaw) : null,
    ownerAttestedHash: strOrNull(raw, "ownerAttestedHash"),
    unreadAgentUpdate: raw["unreadAgentUpdate"] === true,
    triage,
    properties,
    version: Math.max(1, numOr(raw, "version", fallbackVersion)),
    trashedAt: strOrNull(raw, "trashedAt"),
    trashGeneration: strOrNull(raw, "trashGeneration"),
    lastEditedByType: (lastEditedBy ?? "user") as DocumentRecord["lastEditedByType"],
    createdAt: strOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

export function normalizeLocalVaultOutlineNode(raw: unknown): OutlineNode | null {
  if (!isPlainRecord(raw)) return null;
  const id = strOrNull(raw, "id");
  const documentId = strOrNull(raw, "documentId");
  const orderKey = strOrNull(raw, "orderKey");
  if (!id || !documentId || !orderKey) return null;
  const now = strOr(raw, "updatedAt", new Date(0).toISOString());
  const contentMarkdown = strOr(raw, "contentMarkdown", "");
  const noteMarkdown = strOr(raw, "noteMarkdown", "");
  const parentRaw = strOrNull(raw, "parentNodeId");
  const mirrorRaw = strOrNull(raw, "mirrorOfNodeId");
  const rolledRaw = strOrNull(raw, "rolledOverToDocId");
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId(documentId),
    parentNodeId: parentRaw ? asOutlineNodeId(parentRaw) : null,
    orderKey,
    contentMarkdown,
    contentText: strOr(raw, "contentText", stripMarkdownToPlainText(contentMarkdown)),
    noteMarkdown,
    noteText: strOr(raw, "noteText", stripMarkdownToPlainText(noteMarkdown)),
    checked: typeof raw["checked"] === "boolean" ? raw["checked"] : null,
    collapsed: raw["collapsed"] === true,
    mirrorOfNodeId: mirrorRaw ? asOutlineNodeId(mirrorRaw) : null,
    mirrorCount: typeof raw["mirrorCount"] === "number" ? raw["mirrorCount"] : null,
    rolledOverToDocId: rolledRaw ? asDocumentId(rolledRaw) : null,
    embeddedEntity: parseEmbeddedEntity(raw["embeddedEntity"]),
    authorType: (strOrNull(raw, "authorType") ?? "human") as OutlineNode["authorType"],
    authorId: strOrNull(raw, "authorId") as OutlineNode["authorId"],
    sourceBindingId: strOrNull(raw, "sourceBindingId") as OutlineNode["sourceBindingId"],
    deletedAt: strOrNull(raw, "deletedAt"),
    createdAt: strOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

function toTaskPriority(raw: string): TaskPriority {
  if (
    raw === TASK_PRIORITIES.byKey.P1 ||
    raw === TASK_PRIORITIES.byKey.P2 ||
    raw === TASK_PRIORITIES.byKey.P3 ||
    raw === TASK_PRIORITIES.byKey.P4
  ) {
    return raw;
  }
  return TASK_PRIORITIES.byKey.None;
}

export function normalizeLocalVaultTask(raw: unknown, fallbackVersion = 1): TaskRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = strOrNull(raw, "id");
  const spaceId = strOrNull(raw, "spaceId");
  const title = strOrNull(raw, "title");
  if (!id || !spaceId || !title) return null;
  const now = strOr(raw, "updatedAt", new Date(0).toISOString());
  const projectRaw = strOrNull(raw, "projectId");
  const descMd = strOr(raw, "descriptionMarkdown", "");
  const statusId = strOr(raw, "statusId", "todo");
  return {
    id: asTaskId(id),
    workspaceId: resolveWorkspaceId(raw),
    spaceId: asSpaceId(spaceId),
    projectId: projectRaw ? asProjectId(projectRaw) : null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    title,
    descriptionMarkdown: descMd,
    descriptionText: strOr(raw, "descriptionText", stripMarkdownToPlainText(descMd)),
    statusId: asWorkflowStateId(statusId),
    cancelRevertStatusId: null,
    priority: toTaskPriority(strOr(raw, "priority", TASK_PRIORITIES.byKey.None)),
    orderKey: strOr(raw, "orderKey", "a0"),
    dueDate: strOrNull(raw, "dueDate"),
    dueTimeMin: typeof raw["dueTimeMin"] === "number" ? raw["dueTimeMin"] : null,
    scheduledDate: strOrNull(raw, "scheduledDate"),
    scheduledSlot: null,
    scheduledStartMin: typeof raw["scheduledStartMin"] === "number" ? raw["scheduledStartMin"] : null,
    durationMin: typeof raw["durationMin"] === "number" ? raw["durationMin"] : null,
    timezone: strOr(raw, "timezone", "UTC"),
    recurrenceRule: null,
    recurrenceMode: "completion",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    completedAt: strOrNull(raw, "completedAt") ?? (statusId === "done" ? now : null),
    canceledAt: strOrNull(raw, "canceledAt"),
    trashedAt: strOrNull(raw, "trashedAt"),
    properties: isPlainRecord(raw["properties"]) ? raw["properties"] : null,
    tags: deduplicateTags(strArray(raw, "tags")),
    version: Math.max(1, numOr(raw, "version", fallbackVersion)),
    createdAt: strOr(raw, "createdAt", now),
    updatedAt: now,
  };
}

function toProjectStatus(raw: string): ProjectStatus {
  if (
    raw === PROJECT_STATUSES.byKey.Planned ||
    raw === PROJECT_STATUSES.byKey.InProgress ||
    raw === PROJECT_STATUSES.byKey.Paused ||
    raw === PROJECT_STATUSES.byKey.Completed ||
    raw === PROJECT_STATUSES.byKey.Canceled
  ) {
    return raw;
  }
  return PROJECT_STATUSES.byKey.InProgress;
}

export function normalizeLocalVaultProject(
  raw: unknown,
  taskStats?: { readonly total: number; readonly completed: number },
): ProjectWithTaskStats | null {
  if (!isPlainRecord(raw)) return null;
  const id = strOrNull(raw, "id");
  const spaceId = strOrNull(raw, "spaceId");
  const name = strOrNull(raw, "name") ?? strOrNull(raw, "title");
  if (!id || !spaceId || !name) return null;
  const now = strOr(raw, "updatedAt", new Date(0).toISOString());
  const rawPrefix =
    strOrNull(raw, "keyPrefix") ?? name.slice(0, 4).toUpperCase().replace(/[^A-Z0-9]/g, "");
  return {
    id: asProjectId(id),
    workspaceId: resolveWorkspaceId(raw),
    spaceId: asSpaceId(spaceId),
    name,
    slug: strOr(raw, "slug", id),
    keyPrefix: rawPrefix.length > 0 ? rawPrefix : "LOC",
    summary: strOr(raw, "summary", ""),
    status: toProjectStatus(strOr(raw, "status", strOr(raw, "statusId", "in_progress"))),
    leadId: null,
    descriptionDocId: null,
    guidanceDocId: null,
    startDate: strOrNull(raw, "startDate"),
    targetDate: strOrNull(raw, "targetDate"),
    properties: isPlainRecord(raw["properties"]) ? raw["properties"] : null,
    icon: strOrNull(raw, "icon"),
    color: strOr(raw, "color", "neutral"),
    sortOrder: numOr(raw, "sortOrder", 0),
    version: Math.max(1, numOr(raw, "version", 1)),
    archivedAt: strOrNull(raw, "archivedAt"),
    createdAt: strOr(raw, "createdAt", now),
    updatedAt: now,
    taskStats: {
      totalTaskCount: taskStats ? taskStats.total : 0,
      completedTaskCount: taskStats ? taskStats.completed : 0,
    },
  };
}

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

export async function readLocalVaultDocuments(
  replicaStore: LocalReplicaStore,
  filter: LocalVaultDocumentFilter = {},
): Promise<DocumentSummary[]> {
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Document);
  const normalizedTag = filter.tag ? normalizeTagKey(filter.tag) : null;
  const queryLower = filter.q ? filter.q.trim().toLowerCase() : "";
  const results: DocumentSummary[] = [];
  for (const entity of entities) {
    const doc = normalizeLocalVaultDocument(entity.data, entity.version ?? 1);
    if (!doc || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) continue;
    const isTrashed = Boolean(doc.trashedAt);
    if (filter.trashedOnly ? !isTrashed : isTrashed) continue;
    if (filter.spaceId && doc.spaceId !== filter.spaceId) continue;
    if (filter.kind && doc.kind !== filter.kind) continue;
    if (filter.pinnedOnly && !doc.pinned) continue;
    if (filter.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) continue;
    if (normalizedTag && !doc.tags.some((t) => normalizeTagKey(t) === normalizedTag)) continue;
    if (
      queryLower &&
      !doc.title.toLowerCase().includes(queryLower) &&
      !doc.contentText.toLowerCase().includes(queryLower) &&
      !doc.tags.some((t) => t.toLowerCase().includes(queryLower))
    ) {
      continue;
    }
    const { contentMarkdown: _md, contentText: _txt, ...summary } = doc;
    results.push(summary);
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
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Task);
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
    replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.Project),
    readLocalVaultTasks(replicaStore, { includeCompleted: true }),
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
    const rawId = isPlainRecord(entity.data) ? strOrNull(entity.data, "id") : null;
    const proj = normalizeLocalVaultProject(entity.data, rawId ? counts.get(rawId) : undefined);
    if (!proj || proj.archivedAt) continue;
    if (filter?.spaceId && proj.spaceId !== filter.spaceId) continue;
    projects.push(proj);
  }
  return projects.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
}

export async function readLocalVaultSavedViews(replicaStore: LocalReplicaStore): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.SavedView);
  const views: SavedView[] = [];
  for (const entity of entities) {
    if (!isPlainRecord(entity.data)) continue;
    const raw = entity.data;
    const id = strOrNull(raw, "id");
    const name = strOrNull(raw, "name");
    if (!id || !name) continue;
    const now = strOr(raw, "updatedAt", new Date(0).toISOString());
    const targetRaw = strOr(raw, "targetEntityType", CORE_ENTITY_TYPES.byKey.Document);
    const iconRaw = strOrNull(raw, "icon");
    const colorRaw = strOrNull(raw, "color");
    const modeRaw = strOr(raw, "displayMode", "table");
    const displayMode: SavedView["displayMode"] =
      modeRaw === "board" || modeRaw === "grid" ? modeRaw : "table";
    views.push({
      id: asSavedViewId(id),
      workspaceId: resolveWorkspaceId(raw),
      targetEntityType: targetRaw as OpenEntityType,
      name,
      ...(iconRaw ? { icon: iconRaw } : {}),
      ...(colorRaw ? { color: colorRaw } : {}),
      filter: {},
      displayMode,
      groupByField: strOrNull(raw, "groupByField"),
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: numOr(raw, "sortOrder", 0),
      createdAt: strOr(raw, "createdAt", now),
      updatedAt: now,
    });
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
  readonly kindFilter: "all" | "article" | "outline" | "clip" | "task" | "project";
  readonly spaceId?: SpaceId | null | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly limit?: number | undefined;
}

function toDocSearchHit(doc: DocumentSummary, score: number, excerpt?: string): LocalVaultSearchHit {
  const snippet = excerpt !== undefined && excerpt.length > 0 ? excerpt : doc.excerpt;
  return {
    entityType: "document",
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

function matchesDocKindFilter(doc: DocumentSummary, kindFilter: LocalVaultSearchOptions["kindFilter"]): boolean {
  if (kindFilter === "article" || kindFilter === "outline" || kindFilter === "clip") {
    return doc.kind === kindFilter;
  }
  return true;
}

async function searchLocalVaultDocs(
  session: LocalVaultSession,
  allDocs: readonly DocumentSummary[],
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
      entityType: "task",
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
      entityType: "project",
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
 * Performs 100% on-device search across the active `LocalVaultSession` using SQLite FTS5
 * when indexed, supplemented by normalized local replica document/task/project matching.
 */
export async function searchLocalVault(
  session: LocalVaultSession,
  options: LocalVaultSearchOptions,
): Promise<{ readonly items: readonly LocalVaultSearchHit[]; readonly hasSyncedDocs: boolean }> {
  const trimmed = options.query.trim();
  const limit = options.limit ?? 30;
  const replica = session.observedReplicaStore;
  const [allDocs, allTasks, allProjects] = await Promise.all([
    readLocalVaultDocuments(replica, { trashedOnly: false }),
    readLocalVaultTasks(replica, { includeCompleted: true }),
    readLocalVaultProjects(replica),
  ]);
  const hasSyncedDocs = allDocs.length > 0 || allTasks.length > 0 || allProjects.length > 0;
  if (!trimmed) return { items: [], hasSyncedDocs };

  const normalizedOptions = { ...options, query: trimmed };
  const normalizedTag = options.tag ? normalizeTagKey(options.tag) : null;
  const lower = trimmed.toLowerCase();
  const hits: LocalVaultSearchHit[] = [];
  const wantDoc =
    options.kindFilter === "all" ||
    options.kindFilter === "article" ||
    options.kindFilter === "outline" ||
    options.kindFilter === "clip";
  if (wantDoc) {
    hits.push(...(await searchLocalVaultDocs(session, allDocs, normalizedOptions, limit, normalizedTag)));
  }
  if (!options.pinnedOnly && (options.kindFilter === "all" || options.kindFilter === "task")) {
    hits.push(...searchLocalVaultTasks(allTasks, lower, normalizedOptions, normalizedTag));
  }
  if (!options.pinnedOnly && (options.kindFilter === "all" || options.kindFilter === "project")) {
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
          setState({ items: res.items, hasSyncedDocs: res.hasSyncedDocs, loading: false, error: null });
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
  const [activeSpaces, allSpaces, docs, trashedDocs, tasks, projects, savedViews] = await Promise.all([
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
 * Automatically re-runs whenever `session.replicaController` emits a local mutation event.
 */
export function useLocalVaultReplicaValue<T>(
  session: LocalVaultSession | null,
  enabled: boolean,
  reader: (replicaStore: LocalReplicaStore) => Promise<T>,
  initialValue: T,
  refreshKey: string,
): { readonly data: T; readonly isPending: boolean; readonly refetch: () => Promise<T> } {
  const [data, setData] = useState<T>(initialValue);
  const [isPending, setIsPending] = useState(enabled && session !== null);
  const [revision, setRevision] = useState(0);
  const readerRef = useRef(reader);
  readerRef.current = reader;

  useEffect(() => {
    if (!enabled || !session) return;
    return session.replicaController.subscribe(() => {
      setRevision((prev) => prev + 1);
    });
  }, [enabled, session]);

  useEffect(() => {
    if (!enabled || !session) {
      setIsPending(false);
      return;
    }
    let cancelled = false;
    setIsPending(true);
    void readerRef.current(session.observedReplicaStore)
      .then((next) => {
        if (!cancelled) {
          setData(next);
          setIsPending(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setIsPending(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, refreshKey, revision, session]);

  const refetch = async (): Promise<T> => {
    if (!session) return initialValue;
    const next = await readerRef.current(session.observedReplicaStore);
    setData(next);
    return next;
  };

  return { data, isPending, refetch };
}
