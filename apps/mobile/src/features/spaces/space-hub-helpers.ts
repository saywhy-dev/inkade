import {
  ADE_THREAD_STATUSES,
  asDocumentId,
  COMMENT_STATUSES,
  CORE_ENTITY_TYPES,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type EntityCommentListItem,
  type OpenEntityType,
  type ProjectWithTaskStats,
  type SpaceId,
  type SpaceSummaryResponse,
  type TaskRecord,
} from "@inkade/core";

export type SpaceHubTab = "docs" | "tasks" | "projects" | "collab";

const ACTIVE_THREAD_STATUSES: ReadonlySet<AdeThreadStatus> = new Set([
  ADE_THREAD_STATUSES.byKey.Queued,
  ADE_THREAD_STATUSES.byKey.Running,
  ADE_THREAD_STATUSES.byKey.WaitingInput,
]);

export function parseSpaceHubTabParam(
  raw: string | readonly string[] | undefined,
): SpaceHubTab {
  const first = typeof raw === "string" ? raw : raw?.[0];
  const normalized = typeof first === "string" ? first.trim().toLowerCase() : "";
  if (normalized === "tasks" || normalized === "projects" || normalized === "collab") {
    return normalized;
  }
  return "docs";
}

export function resolveSpaceCollaborationCount(
  summary:
    | (Pick<SpaceSummaryResponse, "activeThreadCount" | "openCommentCount"> & {
        readonly waitingThreadCount?: number | undefined;
      })
    | undefined,
  fallbackCount?: number,
): number | undefined {
  if (summary) {
    return summary.activeThreadCount + (summary.waitingThreadCount ?? 0) + summary.openCommentCount;
  }
  return fallbackCount;
}

export interface SpaceCollabGroup {
  readonly entityKey: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly documentId?: DocumentId | undefined;
  readonly title: string;
  readonly documentKind?: DocumentKind | undefined;
  readonly threads: readonly AdeThreadBinding[];
  readonly comments: readonly EntityCommentListItem[];
  readonly latestActivityAt: string;
}

interface MutableCollabGroup {
  entityKey: string;
  entityType: OpenEntityType;
  entityId: string;
  documentId?: DocumentId | undefined;
  title: string;
  documentKind?: DocumentKind | undefined;
  threads: AdeThreadBinding[];
  comments: EntityCommentListItem[];
  latestActivityAt: string;
}

/**
 * Aggregates space-scoped active ADE threads and open entity comments grouped by target entity.
 */
export function buildSpaceCollaborationGroups(params: {
  readonly spaceId: SpaceId;
  readonly spaceDocs: readonly DocumentSummary[];
  readonly pinnedDocuments: readonly DocumentSummary[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly comments: readonly EntityCommentListItem[];
  readonly untitledFallback: string;
}): readonly SpaceCollabGroup[] {
  const { spaceId, spaceDocs, pinnedDocuments, bindings, comments, untitledFallback } = params;
  const docMeta = new Map<string, { readonly title: string; readonly kind: DocumentKind }>();
  for (const doc of spaceDocs) {
    docMeta.set(doc.id, { title: doc.title || untitledFallback, kind: doc.kind });
  }
  for (const doc of pinnedDocuments) {
    if (!docMeta.has(doc.id)) {
      docMeta.set(doc.id, { title: doc.title || untitledFallback, kind: doc.kind });
    }
  }

  const grouped = new Map<string, MutableCollabGroup>();
  const ensureGroup = (
    entityType: OpenEntityType,
    entityId: string,
    fallbackTitle?: string | null,
    fallbackKind?: DocumentKind,
  ): MutableCollabGroup => {
    const entityKey = `${entityType}:${entityId}`;
    const existing = grouped.get(entityKey);
    if (existing) return existing;
    const meta = entityType === CORE_ENTITY_TYPES.byKey.Document ? docMeta.get(entityId) : undefined;
    const created: MutableCollabGroup = {
      entityKey,
      entityType,
      entityId,
      ...(entityType === CORE_ENTITY_TYPES.byKey.Document ? { documentId: asDocumentId(entityId) } : {}),
      title: meta?.title ?? (fallbackTitle || untitledFallback),
      ...(meta?.kind ?? fallbackKind ? { documentKind: meta?.kind ?? fallbackKind } : {}),
      threads: [],
      comments: [],
      latestActivityAt: "",
    };
    grouped.set(entityKey, created);
    return created;
  };

  for (const binding of bindings) {
    if (!ACTIVE_THREAD_STATUSES.has(binding.status)) continue;
    const inSpace =
      binding.spaceId === spaceId ||
      (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document && docMeta.has(binding.target.entityId));
    if (!inSpace) continue;
    const entry = ensureGroup(
      binding.target.entityType,
      binding.target.entityId,
      binding.targetTitle ?? binding.title,
      binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? "article" : undefined,
    );
    entry.threads.push(binding);
    const activityAt = binding.lastSyncedAt || binding.createdAt;
    if (activityAt > entry.latestActivityAt) entry.latestActivityAt = activityAt;
  }

  for (const comment of comments) {
    if (comment.spaceId !== spaceId || comment.deletedAt !== null || comment.status !== COMMENT_STATUSES.byKey.Open) {
      continue;
    }
    const entry = ensureGroup(
      comment.targetType,
      comment.targetId,
      comment.targetTitle,
      comment.targetType === CORE_ENTITY_TYPES.byKey.Document ? "article" : undefined,
    );
    entry.comments.push(comment);
    if (comment.updatedAt > entry.latestActivityAt) entry.latestActivityAt = comment.updatedAt;
  }

  return [...grouped.values()].sort((a, b) => b.latestActivityAt.localeCompare(a.latestActivityAt));
}

export function partitionSpaceTasks(tasks: readonly TaskRecord[]): {
  readonly open: readonly TaskRecord[];
  readonly completed: readonly TaskRecord[];
} {
  const open: TaskRecord[] = [];
  const completed: TaskRecord[] = [];
  for (const task of tasks) {
    if (task.trashedAt !== null || task.canceledAt !== null) continue;
    if (task.completedAt !== null) completed.push(task);
    else open.push(task);
  }
  return { open, completed };
}

export function computeSpaceProjectStatsRatio(project: ProjectWithTaskStats): number {
  const { totalTaskCount, completedTaskCount } = project.taskStats;
  return totalTaskCount > 0 ? completedTaskCount / totalTaskCount : 0;
}

/**
 * Deduplicates pinned documents by ID and excludes pinned/trashed documents from the main
 * Space Hub document list so pinned docs never render twice in the same tab.
 */
export function partitionSpaceHubDocuments(
  documents: readonly DocumentSummary[],
  pinnedDocuments: readonly DocumentSummary[],
): {
  readonly pinnedDocs: readonly DocumentSummary[];
  readonly regularDocs: readonly DocumentSummary[];
} {
  const pinnedDocs: DocumentSummary[] = [];
  const pinnedIds = new Set<DocumentId>();
  for (const doc of pinnedDocuments) {
    if (doc.trashedAt !== null || pinnedIds.has(doc.id)) continue;
    pinnedIds.add(doc.id);
    pinnedDocs.push(doc);
  }

  const regularDocs: DocumentSummary[] = [];
  const regularIds = new Set<DocumentId>();
  for (const doc of documents) {
    if (doc.trashedAt !== null || pinnedIds.has(doc.id) || regularIds.has(doc.id)) continue;
    regularIds.add(doc.id);
    regularDocs.push(doc);
  }
  return { pinnedDocs, regularDocs };
}
