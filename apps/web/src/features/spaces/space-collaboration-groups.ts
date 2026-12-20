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
  type SpaceId,
  type SpaceSummaryResponse,
} from "@inkade/core";
import type { SpaceCollabGroup } from "./types.ts";

/** Single source of truth for Space Collaboration count across SpaceHubHeader and SpaceOverviewDrawer. */
export function resolveSpaceCollaborationTotal(
  summary:
    | (Pick<SpaceSummaryResponse, "activeThreadCount" | "openCommentCount"> & {
        readonly waitingThreadCount?: number | undefined;
      })
    | undefined,
): number | undefined {
  if (!summary) return undefined;
  return summary.activeThreadCount + (summary.waitingThreadCount ?? 0) + summary.openCommentCount;
}

const ACTIVE_THREAD_STATUSES = new Set<AdeThreadStatus>([
  ADE_THREAD_STATUSES.byKey.Queued,
  ADE_THREAD_STATUSES.byKey.Running,
  ADE_THREAD_STATUSES.byKey.WaitingInput,
]);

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

function buildDocMetaMap(
  spaceDocs: readonly DocumentSummary[],
  pinnedDocuments: readonly DocumentSummary[],
  untitledFallback: string,
): Map<string, { readonly title: string; readonly kind: DocumentKind }> {
  const docMeta = new Map<string, { readonly title: string; readonly kind: DocumentKind }>();
  for (const doc of spaceDocs) {
    docMeta.set(doc.id, { title: doc.title || untitledFallback, kind: doc.kind });
  }
  for (const doc of pinnedDocuments) {
    if (!docMeta.has(doc.id)) {
      docMeta.set(doc.id, { title: doc.title || untitledFallback, kind: doc.kind });
    }
  }
  return docMeta;
}

/** Group active ADE threads and open entity comments inside one Space by target entity, sorted by recency. */
export function buildCollaborationGroups(params: {
  readonly spaceId: SpaceId;
  readonly spaceDocs: readonly DocumentSummary[];
  readonly pinnedDocuments: readonly DocumentSummary[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly comments: readonly EntityCommentListItem[];
  readonly untitledFallback: string;
}): readonly SpaceCollabGroup[] {
  const { spaceId, spaceDocs, pinnedDocuments, bindings, comments, untitledFallback } = params;
  const docMeta = buildDocMetaMap(spaceDocs, pinnedDocuments, untitledFallback);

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
      title: meta?.title ?? fallbackTitle ?? untitledFallback,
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
