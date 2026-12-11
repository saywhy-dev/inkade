import {
  asWorkspaceId,
  deduplicateTags,
  extractExcerpt,
  isPlainRecord,
  normalizeTagKey,
  type DocumentHighlight,
  type DocumentId,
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
  compareLexicalAsc,
  compareLexicalDesc,
  isStoredDocumentRecord,
} from "./replica-reader-primitives.ts";
import {
  readReplicaDocument,
  readReplicaOutlineNodes,
} from "./replica-document-readers.ts";

export { readReplicaDocument, readReplicaOutlineNodes } from "./replica-document-readers.ts";
export {
  compareLexicalAsc,
  compareLexicalDesc,
  isStoredDocumentRecord,
  isStoredOutlineNode,
} from "./replica-reader-primitives.ts";

export interface ReadReplicaDocumentsParams extends ListDocumentsParams {
  readonly dailyDate?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface ReadReplicaSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

function isStoredSpace(data: unknown): data is Space {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

function isStoredHighlight(data: unknown): data is DocumentHighlight {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.quote === "string"
  );
}

function isStoredSavedView(data: unknown): data is SavedView {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

function isStoredTemplate(data: unknown): data is DocumentTemplate {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.name === "string" &&
    typeof data.kind === "string"
  );
}

function isStoredWorkspaceTagMeta(data: unknown): data is WorkspaceTagMeta {
  return (
    isPlainRecord(data) &&
    typeof data.tagKey === "string" &&
    typeof data.workspaceId === "string" &&
    typeof data.displayName === "string"
  );
}

export function hasBootstrappedReplica(
  meta: { readonly bootstrapComplete?: boolean; readonly bootstrapPhase?: string } | null,
): boolean {
  return (
    meta?.bootstrapComplete === true ||
    meta?.bootstrapPhase === "hot" ||
    meta?.bootstrapPhase === "full"
  );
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
  if (doc.title.toLowerCase().includes(q)) return true;
  if (doc.slug.toLowerCase().includes(q)) return true;
  if ((doc.excerpt ?? "").toLowerCase().includes(q)) return true;
  if ((doc.contentText ?? "").toLowerCase().includes(q)) return true;
  if (Array.isArray(doc.tags)) {
    for (const tag of doc.tags) {
      if (typeof tag === "string" && tag.toLowerCase().includes(q)) return true;
    }
  }
  return false;
}

function matchesDocumentListFilter(
  doc: DocumentRecord,
  params: ReadReplicaDocumentsParams,
  normalizedTag: string | null,
): boolean {
  if (doc.visibility === "system_hidden" || doc.visibility === "tasks_inbox") return false;
  const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
  const wantTrashed = params.trashed ?? params.trashedOnly;
  if (wantTrashed === true && !isTrashed) return false;
  if (wantTrashed === false && isTrashed) return false;
  if (wantTrashed === undefined && !params.includeTrashed && isTrashed) return false;
  if (params.spaceId !== undefined && doc.spaceId !== params.spaceId) return false;
  if (params.kind !== undefined && doc.kind !== params.kind) return false;
  if (normalizedTag !== null) {
    const tags = Array.isArray(doc.tags)
      ? doc.tags.filter((t): t is string => typeof t === "string")
      : [];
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

function sortDocumentRecords(
  docs: readonly DocumentRecord[],
  trashedOnly: boolean | undefined,
): DocumentRecord[] {
  return [...docs].sort((a, b) => {
    if (trashedOnly) {
      const trashCmp = compareLexicalDesc(a.trashedAt ?? "", b.trashedAt ?? "");
      return trashCmp !== 0 ? trashCmp : compareLexicalAsc(a.id, b.id);
    }
    const updatedCmp = compareLexicalDesc(a.updatedAt, b.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return compareLexicalAsc(a.id, b.id);
  });
}

/**
 * Reads and filters document summaries from `LocalReplicaStore` matching server list semantics.
 */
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
  const sorted = sortDocumentRecords(matched, params.trashedOnly);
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
    const isArchived =
      typeof entity.data.archivedAt === "string" && entity.data.archivedAt.length > 0;
    if (!options.includeArchived && isArchived) continue;
    spaces.push(entity.data);
  }
  return [...spaces].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
}

export async function readReplicaHighlights(
  replicaStore: LocalReplicaStore,
  documentId?: DocumentId,
): Promise<DocumentHighlight[]> {
  const entities = await replicaStore.listEntities(
    "document_highlight",
    documentId !== undefined ? { documentId } : undefined,
  );
  const highlights: DocumentHighlight[] = [];
  for (const entity of entities) {
    if (isStoredHighlight(entity.data)) highlights.push(entity.data);
  }
  return [...highlights].sort((a, b) => {
    const createdCmp = compareLexicalDesc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
}

/** Reads saved views from `LocalReplicaStore` sorted by `(sortOrder ASC, createdAt ASC)`. */
export async function readReplicaSavedViews(replicaStore: LocalReplicaStore): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities("saved_view");
  const views: SavedView[] = [];
  for (const entity of entities) {
    if (isStoredSavedView(entity.data)) views.push(entity.data);
  }
  return [...views].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    return createdCmp !== 0 ? createdCmp : compareLexicalAsc(a.id, b.id);
  });
}

/** Reads document templates from `LocalReplicaStore`, optionally filtered by `kind`. */
export async function readReplicaTemplates(
  replicaStore: LocalReplicaStore,
  kind?: DocumentKind,
): Promise<DocumentTemplate[]> {
  const entities = await replicaStore.listEntities("document_template");
  const templates: DocumentTemplate[] = [];
  for (const entity of entities) {
    if (!isStoredTemplate(entity.data)) continue;
    if (kind !== undefined && entity.data.kind !== kind) continue;
    templates.push(entity.data);
  }
  return [...templates].sort((a, b) => {
    if (a.isDefaultDaily !== b.isDefaultDaily) return a.isDefaultDaily ? -1 : 1;
    const nameCmp = compareLexicalAsc(a.name, b.name);
    return nameCmp !== 0 ? nameCmp : compareLexicalAsc(a.id, b.id);
  });
}

/** Resolves a Daily outline document and its nodes for `YYYY-MM-DD` from `LocalReplicaStore`. */
export async function readReplicaDailyOutline(
  replicaStore: LocalReplicaStore,
  date: string,
): Promise<DailyOutlineResponse | null> {
  const entities = await replicaStore.listEntities("document");
  let matchedDoc: DocumentRecord | null = null;
  for (const entity of entities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (doc.dailyDate === date && doc.trashedAt === null && doc.kind === "outline") {
      matchedDoc = await readReplicaDocument(replicaStore, doc.id);
      break;
    }
  }
  if (!matchedDoc) return null;
  const nodes = await readReplicaOutlineNodes(replicaStore, matchedDoc.id);
  return { document: matchedDoc, nodes, created: false };
}

/** Reads workspace tag metadata merged with live per-tag counts from active user documents. */
export async function readReplicaWorkspaceTags(
  replicaStore: LocalReplicaStore,
): Promise<WorkspaceTagEntry[]> {
  const [tagEntities, docEntities] = await Promise.all([
    replicaStore.listEntities("workspace_tag"),
    replicaStore.listEntities("document"),
  ]);

  const metaByTag = new Map<string, WorkspaceTagMeta>();
  let fallbackWorkspaceId: WorkspaceId | null = null;
  for (const entity of tagEntities) {
    if (!isStoredWorkspaceTagMeta(entity.data)) continue;
    fallbackWorkspaceId ??= entity.data.workspaceId;
    metaByTag.set(entity.data.tagKey, entity.data);
  }

  const countsByTag = new Map<string, number>();
  const tagWorkspaceIds = new Map<string, WorkspaceId>();
  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) continue;
    if (doc.visibility === "system_hidden" || doc.visibility === "tasks_inbox") continue;
    fallbackWorkspaceId ??= doc.workspaceId;
    const rawTags = Array.isArray(doc.tags)
      ? doc.tags.filter((t): t is string => typeof t === "string")
      : [];
    for (const tagKey of deduplicateTags(rawTags)) {
      countsByTag.set(tagKey, (countsByTag.get(tagKey) ?? 0) + 1);
      if (!tagWorkspaceIds.has(tagKey)) tagWorkspaceIds.set(tagKey, doc.workspaceId);
    }
  }

  const resolvedWorkspaceId = fallbackWorkspaceId ?? asWorkspaceId("ws_default");
  const fallbackTs = new Date().toISOString();
  const entries: WorkspaceTagEntry[] = [];
  for (const tagKey of new Set([...countsByTag.keys(), ...metaByTag.keys()])) {
    const meta = metaByTag.get(tagKey);
    entries.push({
      workspaceId: meta?.workspaceId ?? tagWorkspaceIds.get(tagKey) ?? resolvedWorkspaceId,
      tagKey,
      displayName: meta?.displayName ?? tagKey,
      color: meta?.color ?? null,
      icon: meta?.icon ?? null,
      description: meta?.description ?? "",
      createdAt: meta?.createdAt ?? fallbackTs,
      updatedAt: meta?.updatedAt ?? fallbackTs,
      count: countsByTag.get(tagKey) ?? 0,
    });
  }

  return entries.sort((a, b) =>
    b.count !== a.count ? b.count - a.count : compareLexicalAsc(a.tagKey, b.tagKey),
  );
}

interface ReplicaEntityWriteMeta {
  readonly existing?: StoredSyncEntity | null | undefined;
  readonly spaceId?: StoredSyncEntity["spaceId"] | undefined;
  readonly documentId?: StoredSyncEntity["documentId"] | undefined;
  readonly version?: number | null | undefined;
  readonly updatedAt: string;
  /**
   * Local optimistic writes keep the last server-known `version` and use `syncSeq: 0` so the
   * monotonic replica guard lets the authoritative server entry replace them at the same
   * version. The domain version must never be fabricated here: a speculative `+1` could outrank
   * the real server version and make a later pull look stale.
   */
  readonly optimistic?: boolean | undefined;
}

function resolveReplicaVersion(meta: ReplicaEntityWriteMeta): number | null {
  const explicit = meta.version;
  if (explicit !== undefined) return explicit;
  return meta.existing?.version ?? null;
}

function resolveReplicaSyncSeq(meta: ReplicaEntityWriteMeta): number {
  if (meta.optimistic ?? true) return 0;
  return meta.existing?.syncSeq ?? 0;
}

/** ISO-8601 timestamps compare lexically; never let a local clock rollback rewind `updatedAt`. */
function resolveReplicaUpdatedAt(meta: ReplicaEntityWriteMeta): string {
  const previous = meta.existing?.updatedAt;
  if (previous !== undefined && previous > meta.updatedAt) return previous;
  return meta.updatedAt;
}

/** Builds a `StoredSyncEntity` with monotonic `syncSeq` / `version` and non-regressing `updatedAt`. */
export function buildReplicaEntityRecord<T>(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: T,
  meta: ReplicaEntityWriteMeta,
): StoredSyncEntity<T> {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: meta.spaceId !== undefined ? meta.spaceId : (meta.existing?.spaceId ?? null),
    documentId:
      meta.documentId !== undefined ? meta.documentId : (meta.existing?.documentId ?? null),
    syncSeq: resolveReplicaSyncSeq(meta),
    version: resolveReplicaVersion(meta),
    updatedAt: resolveReplicaUpdatedAt(meta),
    data,
  };
}
