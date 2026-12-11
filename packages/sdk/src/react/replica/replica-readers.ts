import {
  asWorkspaceId,
  deduplicateTags,
  extractExcerpt,
  normalizeTagKey,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTemplate,
  type SavedView,
  type Space,
  type WorkspaceId,
  type WorkspaceTagEntry,
  type WorkspaceTagMeta,
} from "@inkade/core";
import type { LocalReplicaStore, StoredSyncEntity } from "@inkade/sync-engine";
import type { DailyOutlineResponse, ListDocumentsParams } from "../../client.ts";
import {
  readReplicaDocument,
  readReplicaOutlineNodes,
} from "./replica-document-readers.ts";
import {
  compareLexicalAsc,
  compareLexicalDesc,
  isStoredDocumentRecord,
  isStoredEntityTagRecord,
  isStoredSavedView,
  isStoredSpace,
  isStoredTemplate,
  isStoredWorkspaceTagMeta,
} from "./replica-reader-primitives.ts";

export { readReplicaDocument, readReplicaOutlineNodes } from "./replica-document-readers.ts";
export {
  compareLexicalAsc,
  compareLexicalDesc,
  hasBootstrappedReplica,
  isStoredDocumentRecord,
  isStoredOutlineNode,
  isStoredTaskRecord,
  toReplicaSyncEntityType,
} from "./replica-reader-primitives.ts";
export {
  readReplicaEntityComments,
  readReplicaEntityLinks,
  readReplicaProjects,
  readReplicaPropertySchemas,
  readReplicaWorkflowStates,
  type ReadReplicaEntityCommentsFilter,
  type ReadReplicaEntityLinksParams,
  type ReadReplicaProjectsParams,
  type ReadReplicaPropertySchemasParams,
  type ReadReplicaWorkflowStatesParams,
} from "./replica-entity-readers.ts";

export interface ReadReplicaDocumentsParams extends ListDocumentsParams {
  readonly dailyDate?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface ReadReplicaSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

function buildDocumentSummary(doc: DocumentRecord): DocumentSummary {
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

function matchesDocumentSearchQuery(doc: DocumentRecord, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (doc.title.toLowerCase().includes(q) || doc.slug.toLowerCase().includes(q)) return true;
  if ((doc.excerpt ?? "").toLowerCase().includes(q) || (doc.contentText ?? "").toLowerCase().includes(q)) {
    return true;
  }
  return Array.isArray(doc.tags) && doc.tags.some((t) => typeof t === "string" && t.toLowerCase().includes(q));
}

function matchesDocumentListFilter(
  doc: DocumentRecord,
  params: ReadReplicaDocumentsParams,
  normalizedTag: string | null,
): boolean {
  if (doc.visibility === "system_hidden") return false;
  const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
  const wantTrashed = params.trashed ?? params.trashedOnly;
  if (wantTrashed === true && !isTrashed) return false;
  if (wantTrashed === false && isTrashed) return false;
  if (wantTrashed === undefined && !params.includeTrashed && isTrashed) return false;
  if (params.spaceId !== undefined && doc.spaceId !== params.spaceId) return false;
  if (params.kind !== undefined && doc.kind !== params.kind) return false;
  if (normalizedTag !== null) {
    const tags = Array.isArray(doc.tags) ? doc.tags.filter((t): t is string => typeof t === "string") : [];
    if (!tags.some((t) => normalizeTagKey(t) === normalizedTag)) return false;
  }
  const wantPinned = params.pinnedOnly ?? params.pinned;
  if (wantPinned === true && !doc.pinned) return false;
  if (wantPinned === false && doc.pinned) return false;
  if (params.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) return false;
  if (params.dailyDate !== undefined && doc.dailyDate !== params.dailyDate) return false;
  if (params.q && !matchesDocumentSearchQuery(doc, params.q)) return false;
  return true;
}

export async function readReplicaDocuments(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaDocumentsParams = {},
): Promise<DocumentSummary[]> {
  const entities = await replicaStore.listEntities("document", {
    ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
  });
  const normalizedTag = params.tag !== undefined ? normalizeTagKey(params.tag) : null;
  const matched: DocumentRecord[] = [];
  for (const entity of entities) {
    if (isStoredDocumentRecord(entity.data) && matchesDocumentListFilter(entity.data, params, normalizedTag)) {
      matched.push(entity.data);
    }
  }
  const sorted = [...matched].sort((a, b) => {
    if (params.trashedOnly) {
      const trashCmp = compareLexicalDesc(a.trashedAt ?? "", b.trashedAt ?? "");
      return trashCmp !== 0 ? trashCmp : compareLexicalAsc(a.id, b.id);
    }
    const updatedCmp = compareLexicalDesc(a.updatedAt, b.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return compareLexicalAsc(a.id, b.id);
  });
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const end = params.limit !== undefined && params.limit >= 0 ? offset + params.limit : undefined;
  return sorted.slice(offset, end).map(buildDocumentSummary);
}

export async function readReplicaSpaces(
  replicaStore: LocalReplicaStore,
  options: ReadReplicaSpacesOptions = {},
): Promise<Space[]> {
  const entities = await replicaStore.listEntities("space");
  const spaces: Space[] = [];
  for (const entity of entities) {
    if (!isStoredSpace(entity.data)) continue;
    const isArchived = typeof entity.data.archivedAt === "string" && entity.data.archivedAt.length > 0;
    if (!options.includeArchived && isArchived) continue;
    spaces.push(entity.data);
  }
  return [...spaces].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaSavedViews(replicaStore: LocalReplicaStore): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities("saved_view");
  const views = entities.map((e) => e.data).filter(isStoredSavedView);
  return [...views].sort((a, b) =>
    a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : compareLexicalAsc(a.createdAt, b.createdAt) || compareLexicalAsc(a.id, b.id),
  );
}

export async function readReplicaTemplates(
  replicaStore: LocalReplicaStore,
  kind?: DocumentKind,
): Promise<DocumentTemplate[]> {
  const entities = await replicaStore.listEntities("document_template");
  const templates = entities
    .map((e) => e.data)
    .filter((d): d is DocumentTemplate => isStoredTemplate(d) && (kind === undefined || d.kind === kind));
  return [...templates].sort((a, b) => {
    if (a.isDefaultDaily !== b.isDefaultDaily) return a.isDefaultDaily ? -1 : 1;
    return compareLexicalAsc(a.name, b.name) || compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaDailyOutline(
  replicaStore: LocalReplicaStore,
  date: string,
): Promise<DailyOutlineResponse | null> {
  const entities = await replicaStore.listEntities("document");
  let matchedDoc: DocumentRecord | null = null;
  for (const entity of entities) {
    if (
      isStoredDocumentRecord(entity.data) &&
      entity.data.dailyDate === date &&
      entity.data.trashedAt === null &&
      entity.data.kind === "outline"
    ) {
      matchedDoc = await readReplicaDocument(replicaStore, entity.data.id);
      break;
    }
  }
  if (!matchedDoc) return null;
  const nodes = await readReplicaOutlineNodes(replicaStore, matchedDoc.id);
  return { document: matchedDoc, nodes, created: false };
}

export async function readReplicaWorkspaceTags(
  replicaStore: LocalReplicaStore,
): Promise<WorkspaceTagEntry[]> {
  const [tagMetaEntities, entityTagEntities, docEntities] = await Promise.all([
    replicaStore.listEntities("workspace_tag"),
    replicaStore.listEntities("entity_tag"),
    replicaStore.listEntities("document"),
  ]);

  const metaByTag = new Map<string, WorkspaceTagMeta>();
  let fallbackWorkspaceId: WorkspaceId | null = null;
  for (const entity of tagMetaEntities) {
    if (!isStoredWorkspaceTagMeta(entity.data)) continue;
    fallbackWorkspaceId ??= entity.data.workspaceId;
    metaByTag.set(entity.data.tagKey, entity.data);
  }

  const countsByTag = new Map<string, number>();
  const tagWorkspaceIds = new Map<string, WorkspaceId>();
  const countedEntityTags = new Set<string>();
  for (const entity of entityTagEntities) {
    if (!isStoredEntityTagRecord(entity.data) || entity.data.deletedAt !== null) continue;
    const dedupeKey = `${entity.data.entityType}:${entity.data.entityId}:${entity.data.tagKey}`;
    if (countedEntityTags.has(dedupeKey)) continue;
    countedEntityTags.add(dedupeKey);
    fallbackWorkspaceId ??= entity.data.workspaceId;
    countsByTag.set(entity.data.tagKey, (countsByTag.get(entity.data.tagKey) ?? 0) + 1);
    if (!tagWorkspaceIds.has(entity.data.tagKey)) tagWorkspaceIds.set(entity.data.tagKey, entity.data.workspaceId);
  }
  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data) || entity.data.trashedAt || entity.data.visibility === "system_hidden") continue;
    fallbackWorkspaceId ??= entity.data.workspaceId;
    const rawTags = Array.isArray(entity.data.tags) ? entity.data.tags.filter((t): t is string => typeof t === "string") : [];
    for (const tagKey of deduplicateTags(rawTags)) {
      const dedupeKey = `document:${entity.data.id}:${tagKey}`;
      if (countedEntityTags.has(dedupeKey)) continue;
      countedEntityTags.add(dedupeKey);
      countsByTag.set(tagKey, (countsByTag.get(tagKey) ?? 0) + 1);
      if (!tagWorkspaceIds.has(tagKey)) tagWorkspaceIds.set(tagKey, entity.data.workspaceId);
    }
  }

  const resolvedWorkspaceId = fallbackWorkspaceId ?? asWorkspaceId("ws_default");
  const fallbackTs = new Date().toISOString();
  return [...new Set([...countsByTag.keys(), ...metaByTag.keys()])]
    .map((tagKey) => {
      const meta = metaByTag.get(tagKey);
      return {
        workspaceId: meta?.workspaceId ?? tagWorkspaceIds.get(tagKey) ?? resolvedWorkspaceId,
        tagKey,
        displayName: meta?.displayName ?? tagKey,
        color: meta?.color ?? null,
        icon: meta?.icon ?? null,
        description: meta?.description ?? "",
        createdAt: meta?.createdAt ?? fallbackTs,
        updatedAt: meta?.updatedAt ?? fallbackTs,
        count: countsByTag.get(tagKey) ?? 0,
      };
    })
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : compareLexicalAsc(a.tagKey, b.tagKey)));
}

export interface ReplicaEntityWriteMeta {
  readonly existing?: StoredSyncEntity | null | undefined;
  readonly spaceId?: StoredSyncEntity["spaceId"] | undefined;
  readonly scopeRootType?: StoredSyncEntity["scopeRootType"] | undefined;
  readonly scopeRootId?: StoredSyncEntity["scopeRootId"] | undefined;
  readonly version?: number | null | undefined;
  readonly updatedAt: string;
  readonly optimistic?: boolean | undefined;
}

/** Builds a V2 `StoredSyncEntity` with `spaceId`, `scopeRootType`, `scopeRootId`, and monotonic metadata. */
export function buildReplicaEntityRecord<T>(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: T,
  meta: ReplicaEntityWriteMeta,
): StoredSyncEntity<T> {
  const previousUpdated = meta.existing?.updatedAt;
  const updatedAt =
    previousUpdated !== undefined && previousUpdated > meta.updatedAt ? previousUpdated : meta.updatedAt;
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: meta.spaceId !== undefined ? meta.spaceId : (meta.existing?.spaceId ?? null),
    scopeRootType:
      meta.scopeRootType !== undefined ? meta.scopeRootType : (meta.existing?.scopeRootType ?? null),
    scopeRootId:
      meta.scopeRootId !== undefined ? meta.scopeRootId : (meta.existing?.scopeRootId ?? null),
    syncSeq: (meta.optimistic ?? true) ? 0 : (meta.existing?.syncSeq ?? 0),
    version: meta.version !== undefined ? meta.version : (meta.existing?.version ?? null),
    updatedAt,
    data,
  };
}
