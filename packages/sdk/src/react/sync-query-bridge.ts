import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  deduplicateTags,
  extractExcerpt,
  isPlainRecord,
  markdownToPlainText,
  normalizeTagKey,
  type DocumentHighlight,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type HighlightComment,
  type HighlightId,
  type OutlineNode,
  type SavedView,
  type DocumentTemplate,
  type Space,
} from "@inkade/core";
import type {
  LocalOutboxStore,
  LocalReplicaStore,
  StoredSyncEntity,
  SyncEngine,
  SyncEngineState,
} from "@inkade/sync-engine";
import {
  type DailyOutlineResponse,
  type InkadeClient,
  type ListDocumentsParams,
} from "../client.ts";
import { isInkadeApiError, isLikelyNetworkError } from "../errors.ts";
import { inkadeInvalidations, inkadeQueryKeys } from "../query-keys.ts";

/**
 * Ensures an `InkadeClient` is present when remote network operations are required.
 */
export function requireInkadeClient(client: InkadeClient | null): InkadeClient {
  if (!client) {
    throw new Error("useInkadeClient must be used inside <InkadeSdkProvider>");
  }
  return client;
}

export interface ReadReplicaDocumentsParams extends ListDocumentsParams {
  readonly dailyDate?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface ReadReplicaSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

export interface HydrateQueryClientFromReplicaOptions {
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly online?: boolean | undefined;
  readonly updatedAt?: number | undefined;
}

export interface SyncReplicaQueryContext {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly syncState: SyncEngineState | null;
}

function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

function isStoredDocumentRecord(data: unknown): data is DocumentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.spaceId === "string" &&
    typeof data.kind === "string" &&
    typeof data.title === "string"
  );
}

function isStoredSpace(data: unknown): data is Space {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

function isStoredOutlineNode(data: unknown): data is OutlineNode {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.orderKey === "string"
  );
}

function isStoredHighlight(data: unknown): data is DocumentHighlight {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.quote === "string"
  );
}

function isStoredHighlightComment(data: unknown): data is HighlightComment {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.highlightId === "string" &&
    typeof data.documentId === "string"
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

/**
 * Strips heavy full-body fields (`contentMarkdown`, `contentText`) so document lists
 * match server `DocumentSummary` payloads.
 */
export function toDocumentSummary(doc: DocumentRecord): DocumentSummary {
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
      if (typeof tag === "string" && tag.toLowerCase().includes(q)) {
        return true;
      }
    }
  }
  return false;
}

function sortDocumentRecords(
  docs: readonly DocumentRecord[],
  trashedOnly: boolean | undefined,
): DocumentRecord[] {
  return [...docs].sort((a, b) => {
    if (trashedOnly) {
      const trashCmp = compareLexicalDesc(a.trashedAt ?? "", b.trashedAt ?? "");
      if (trashCmp !== 0) return trashCmp;
      return compareLexicalAsc(a.id, b.id);
    }
    const updatedCmp = compareLexicalDesc(a.updatedAt, b.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  return [...nodes].sort((a, b) => {
    const orderCmp = compareLexicalAsc(a.orderKey, b.orderKey);
    if (orderCmp !== 0) return orderCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortSpaces(spaces: readonly Space[]): Space[] {
  return [...spaces].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortHighlights(highlights: readonly DocumentHighlight[]): DocumentHighlight[] {
  return [...highlights].sort((a, b) => {
    const createdCmp = compareLexicalDesc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortSavedViews(views: readonly SavedView[]): SavedView[] {
  return [...views].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortTemplates(templates: readonly DocumentTemplate[]): DocumentTemplate[] {
  return [...templates].sort((a, b) => {
    if (a.isDefaultDaily !== b.isDefaultDaily) return a.isDefaultDaily ? -1 : 1;
    const nameCmp = compareLexicalAsc(a.name, b.name);
    if (nameCmp !== 0) return nameCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

/**
 * Reads and filters document summaries from `LocalReplicaStore` matching server list semantics
 * (`spaceId`, `kind`, `tag`, `pinnedOnly`, `trashedOnly`/`includeTrashed`, `dailyDate`, `q`, `updatedAt DESC`).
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
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (doc.visibility === "system_hidden" || doc.visibility === "tasks_inbox") {
      continue;
    }
    const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
    const wantTrashed = params.trashed ?? params.trashedOnly;
    if (wantTrashed === true) {
      if (!isTrashed) continue;
    } else if (wantTrashed === false) {
      if (isTrashed) continue;
    } else if (!params.includeTrashed && isTrashed) {
      continue;
    }
    if (params.spaceId !== undefined && doc.spaceId !== params.spaceId) {
      continue;
    }
    if (params.kind !== undefined && doc.kind !== params.kind) {
      continue;
    }
    if (normalizedTag !== null) {
      const tags = Array.isArray(doc.tags)
        ? doc.tags.filter((t): t is string => typeof t === "string")
        : [];
      if (!tags.some((t) => normalizeTagKey(t) === normalizedTag)) {
        continue;
      }
    }
    const wantPinned = params.pinnedOnly ?? params.pinned;
    if (wantPinned === true && !doc.pinned) {
      continue;
    }
    if (wantPinned === false && doc.pinned) {
      continue;
    }
    if (params.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) {
      continue;
    }
    if (params.dailyDate !== undefined && doc.dailyDate !== params.dailyDate) {
      continue;
    }
    if (params.q && !matchesDocumentSearchQuery(doc, params.q)) {
      continue;
    }
    matched.push(doc);
  }

  const sorted = sortDocumentRecords(matched, params.trashedOnly);
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const end =
    params.limit !== undefined && params.limit >= 0 ? offset + params.limit : undefined;
  return sorted.slice(offset, end).map(toDocumentSummary);
}

/**
 * Reads a full `DocumentRecord` from `LocalReplicaStore` by `documentId`.
 */
export async function readReplicaDocument(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<DocumentRecord | null> {
  const entity = await replicaStore.getEntity("document", documentId);
  if (!entity || !isStoredDocumentRecord(entity.data)) {
    return null;
  }
  const doc = entity.data;
  const contentMarkdown = typeof doc.contentMarkdown === "string" ? doc.contentMarkdown : "";
  const contentText =
    typeof doc.contentText === "string"
      ? doc.contentText
      : markdownToPlainText(contentMarkdown);
  const excerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : extractExcerpt(contentMarkdown);
  return {
    ...doc,
    contentMarkdown,
    contentText,
    excerpt,
  };
}

/**
 * Reads spaces from `LocalReplicaStore`, optionally including archived spaces.
 */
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
    if (!options.includeArchived && isArchived) {
      continue;
    }
    spaces.push(entity.data);
  }
  return sortSpaces(spaces);
}

/**
 * Reads active outline nodes for a document from `LocalReplicaStore` sorted by `(orderKey ASC, id ASC)`.
 */
export async function readReplicaOutlineNodes(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<OutlineNode[]> {
  const entities = await replicaStore.listEntities("outline_node", { documentId });
  const nodes: OutlineNode[] = [];
  for (const entity of entities) {
    if (!isStoredOutlineNode(entity.data)) continue;
    if (entity.data.deletedAt !== null) continue;
    nodes.push(entity.data);
  }
  return sortOutlineNodes(nodes);
}

/**
 * Reads document highlights from `LocalReplicaStore` (optionally scoped to `documentId`).
 */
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
    if (!isStoredHighlight(entity.data)) continue;
    highlights.push(entity.data);
  }
  return sortHighlights(highlights);
}

/**
 * Reads comments for a specific highlight from `LocalReplicaStore` sorted chronologically.
 */
export async function readReplicaHighlightComments(
  replicaStore: LocalReplicaStore,
  highlightId: HighlightId,
): Promise<HighlightComment[]> {
  const entities = await replicaStore.listEntities("highlight_comment");
  const comments: HighlightComment[] = [];
  for (const entity of entities) {
    if (!isStoredHighlightComment(entity.data)) continue;
    if (entity.data.highlightId !== highlightId) continue;
    comments.push(entity.data);
  }
  return [...comments].sort((a, b) => compareLexicalAsc(a.createdAt, b.createdAt));
}

/**
 * Reads saved views from `LocalReplicaStore` sorted by `(sortOrder ASC, createdAt ASC)`.
 */
export async function readReplicaSavedViews(
  replicaStore: LocalReplicaStore,
): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities("saved_view");
  const views: SavedView[] = [];
  for (const entity of entities) {
    if (!isStoredSavedView(entity.data)) continue;
    views.push(entity.data);
  }
  return sortSavedViews(views);
}

/**
 * Reads document templates from `LocalReplicaStore`, optionally filtered by `kind`.
 */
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
  return sortTemplates(templates);
}

/**
 * Resolves a Daily outline document and its nodes for `YYYY-MM-DD` from `LocalReplicaStore`.
 */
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
  if (!matchedDoc) {
    return null;
  }
  const nodes = await readReplicaOutlineNodes(replicaStore, matchedDoc.id);
  return {
    document: matchedDoc,
    nodes,
    created: false,
  };
}

/**
 * Distinguishes offline/transport failures (safe to fall back to `LocalReplicaStore`) from
 * authoritative HTTP responses (`401`, `403`, `404`, `400`, `409`, `422`, `500`), which must
 * surface to the caller rather than masking auth or permission denials.
 */
export function isOfflineOrNetworkFailure(
  error: unknown,
  engine: SyncEngine | null,
): boolean {
  if (isInkadeApiError(error) && error.status > 0 && error.status < 502) {
    return false;
  }
  if (engine?.getState().online === false) {
    return true;
  }
  return isLikelyNetworkError(error);
}

/**
 * Runs a remote fetch with seamless `LocalReplicaStore` fallback when offline or when a network
 * error occurs. Single-entity readers throw if missing from replica; list readers serve `[]`.
 */
export async function executeQueryWithReplicaFallback<T>(options: {
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly fetchRemote: () => Promise<T>;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly emptyErrorMessage?: string | undefined;
}): Promise<T> {
  const { syncCtx, fetchRemote, readReplica, emptyErrorMessage } = options;
  const replicaStore = syncCtx?.replicaStore ?? null;

  if (replicaStore && syncCtx?.engine?.getState().online === false) {
    const local = await readReplica(replicaStore);
    if (local !== null) {
      return local;
    }
    throw new Error(emptyErrorMessage ?? "Entity not available in offline replica");
  }

  try {
    return await fetchRemote();
  } catch (error) {
    if (replicaStore && isOfflineOrNetworkFailure(error, syncCtx?.engine ?? null)) {
      const fallback = await readReplica(replicaStore);
      if (fallback !== null) {
        return fallback;
      }
    }
    throw error;
  }
}

function isDocumentListFilterQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "documents" &&
    isPlainRecord(queryKey[2])
  );
}

function isTemplateListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "templates", { readonly kind?: DocumentKind | undefined }] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "templates" &&
    isPlainRecord(queryKey[2])
  );
}

/**
 * Refreshes every active/cached `documents` query key in `QueryClient` from `LocalReplicaStore`
 * without wiping cached data.
 */
export async function hydrateDocumentListsFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options?: { readonly updatedAt?: number | undefined },
): Promise<void> {
  const setDataOpts =
    options?.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  const cachedQueries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() });

  const defaultList = await readReplicaDocuments(replicaStore, {});
  queryClient.setQueryData(inkadeQueryKeys.documents({}), defaultList, setDataOpts);

  for (const query of cachedQueries) {
    if (!isDocumentListFilterQueryKey(query.queryKey)) continue;
    const filter = query.queryKey[2];
    if (Object.keys(filter).length === 0) continue;
    if (filter.trashedOnly === true) continue;
    const filtered = await readReplicaDocuments(replicaStore, filter);
    queryClient.setQueryData(query.queryKey, filtered, setDataOpts);
  }
}

/**
 * Pushes fresh data from `LocalReplicaStore` into TanStack `QueryClient` and marks affected
 * queries stale without wiping cached views when offline.
 */
export async function hydrateQueryClientFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: HydrateQueryClientFromReplicaOptions = {},
): Promise<void> {
  const [meta, spaces, activeSpaces, savedViews, templates, docEntities] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaSpaces(replicaStore, { includeArchived: true }),
    readReplicaSpaces(replicaStore, { includeArchived: false }),
    readReplicaSavedViews(replicaStore),
    readReplicaTemplates(replicaStore),
    replicaStore.listEntities("document"),
  ]);

  const hasBootstrap =
    meta?.bootstrapComplete === true ||
    meta?.bootstrapPhase === "hot" ||
    meta?.bootstrapPhase === "full";
  const setDataOpts =
    options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;

  if (hasBootstrap || spaces.length > 0) {
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), activeSpaces, setDataOpts);
    queryClient.setQueryData(inkadeQueryKeys.spaces(true), spaces, setDataOpts);
  }

  if (hasBootstrap || savedViews.length > 0) {
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), savedViews, setDataOpts);
  }

  if (hasBootstrap || templates.length > 0) {
    queryClient.setQueryData(inkadeQueryKeys.templates(undefined), templates, setDataOpts);
    const templateQueries = queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.templatesPrefix() });
    for (const q of templateQueries) {
      if (!isTemplateListQueryKey(q.queryKey)) continue;
      const kind = q.queryKey[2].kind;
      if (kind !== undefined) {
        const filtered = templates.filter((t) => t.kind === kind);
        queryClient.setQueryData(q.queryKey, filtered, setDataOpts);
      }
    }
  }

  if (hasBootstrap || docEntities.length > 0) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore, {
      ...(options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
    });
  }

  const targetDocIds = new Set<DocumentId>();
  if (options.changedDocumentIds && options.changedDocumentIds.length > 0) {
    for (const id of options.changedDocumentIds) {
      targetDocIds.add(id);
    }
  } else {
    for (const entity of docEntities) {
      targetDocIds.add(entity.entityId as DocumentId);
    }
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.documentPrefix() })) {
      const maybeId = q.queryKey[1];
      if (typeof maybeId === "string") {
        targetDocIds.add(maybeId as DocumentId);
      }
    }
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.outlineNodesPrefix() })) {
      const maybeId = q.queryKey[1];
      if (typeof maybeId === "string") {
        targetDocIds.add(maybeId as DocumentId);
      }
    }
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.highlightsPrefix() })) {
      const maybeId = q.queryKey[1];
      if (typeof maybeId === "string") {
        targetDocIds.add(maybeId as DocumentId);
      }
    }
  }

  for (const docId of targetDocIds) {
    const doc = await readReplicaDocument(replicaStore, docId);
    if (doc) {
      const existingCached = queryClient.getQueryData<DocumentRecord>(
        inkadeQueryKeys.document(docId),
      );
      if (!existingCached || doc.version >= existingCached.version) {
        queryClient.setQueryData(inkadeQueryKeys.document(docId), doc, setDataOpts);
      }
      if (doc.kind === "outline") {
        const nodes = await readReplicaOutlineNodes(replicaStore, docId);
        queryClient.setQueryData(inkadeQueryKeys.outlineNodes(docId), nodes, setDataOpts);
        if (doc.dailyDate) {
          queryClient.setQueryData(
            inkadeQueryKeys.dailyOutline(doc.dailyDate),
            { document: doc, nodes, created: false },
            setDataOpts,
          );
        }
      }
    }
    const highlights = await readReplicaHighlights(replicaStore, docId);
    if (hasBootstrap || highlights.length > 0 || doc !== null) {
      queryClient.setQueryData(inkadeQueryKeys.highlights(docId), highlights, setDataOpts);
    }
  }

  // Hydrate any cached daily outline queries whose date exists in replica
  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.dailyPrefix() })) {
    const date = q.queryKey[1];
    if (typeof date === "string") {
      const daily = await readReplicaDailyOutline(replicaStore, date);
      if (daily) {
        queryClient.setQueryData(q.queryKey, daily, setDataOpts);
      }
    }
  }

  // Mark replica-hydrated queries stale and refresh non-replicated derived views only when online.
  // Offline hydration leaves freshly hydrated views intact without triggering server refetches.
  if (options.online !== false) {
    const replicaHydratedPrefixes: readonly (readonly unknown[])[] = [
      inkadeQueryKeys.documentsPrefix(),
      inkadeQueryKeys.spacesPrefix(),
      inkadeQueryKeys.savedViews(),
      inkadeQueryKeys.templatesPrefix(),
      inkadeQueryKeys.dailyPrefix(),
      ...(options.changedDocumentIds ?? []).flatMap((docId) => [
        inkadeQueryKeys.document(docId),
        inkadeQueryKeys.outlineNodes(docId),
        inkadeQueryKeys.highlights(docId),
      ]),
    ];
    for (const queryKey of replicaHydratedPrefixes) {
      void queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    }

    if (options.changedDocumentIds && options.changedDocumentIds.length > 0) {
      for (const documentId of options.changedDocumentIds) {
        inkadeInvalidations.graph(queryClient, documentId);
        inkadeInvalidations.taskChanged(queryClient);
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(documentId) });
      }
    } else if (hasBootstrap) {
      inkadeInvalidations.workspaceCounters(queryClient);
      inkadeInvalidations.searchIndex(queryClient);
      inkadeInvalidations.graph(queryClient);
      inkadeInvalidations.taskChanged(queryClient);
    }
  }
}

/**
 * Seeds a TanStack Query cache entry from `LocalReplicaStore` as stale (`updatedAt: 0`) when the
 * cache has no data yet, enabling 0ms initial render while allowing online revalidation.
 */
export function usePrimeQueryFromReplica<T>(options: {
  readonly queryKey: readonly unknown[];
  readonly enabled: boolean;
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly shouldSeed?: ((data: T, hasBootstrap: boolean) => boolean) | undefined;
}): void {
  const queryClient = useQueryClient();
  const replicaStore = options.syncCtx?.replicaStore ?? null;
  const serializedKey = JSON.stringify(options.queryKey);
  const queryKeyRef = useRef(options.queryKey);
  const readReplicaRef = useRef(options.readReplica);
  const shouldSeedRef = useRef(options.shouldSeed);

  useEffect(() => {
    queryKeyRef.current = options.queryKey;
    readReplicaRef.current = options.readReplica;
    shouldSeedRef.current = options.shouldSeed;
  }, [options.queryKey, options.readReplica, options.shouldSeed]);

  useEffect(() => {
    if (!options.enabled || !replicaStore) {
      return;
    }
    if (queryClient.getQueryData(queryKeyRef.current) !== undefined) {
      return;
    }

    let active = true;
    void (async () => {
      try {
        const [meta, value] = await Promise.all([
          replicaStore.getMeta(),
          readReplicaRef.current(replicaStore),
        ]);
        if (!active || value === null || value === undefined) {
          return;
        }
        const hasBootstrap =
          meta?.bootstrapComplete === true ||
          meta?.bootstrapPhase === "hot" ||
          meta?.bootstrapPhase === "full";
        if (shouldSeedRef.current && !shouldSeedRef.current(value, hasBootstrap)) {
          return;
        }
        if (queryClient.getQueryData(queryKeyRef.current) === undefined) {
          queryClient.setQueryData(queryKeyRef.current, value, { updatedAt: 0 });
        }
      } catch {
        /* Best-effort local replica priming; remote queryFn remains authoritative. */
      }
    })();

    return () => {
      active = false;
    };
  }, [options.enabled, queryClient, replicaStore, serializedKey]);
}

/**
 * Helper to build a `StoredSyncEntity` preserving monotonic `syncSeq` and `version`.
 */
export function buildReplicaEntityRecord<T>(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: T,
  meta: {
    readonly existing?: StoredSyncEntity | null | undefined;
    readonly spaceId?: StoredSyncEntity["spaceId"] | undefined;
    readonly documentId?: StoredSyncEntity["documentId"] | undefined;
    readonly version?: number | null | undefined;
    readonly updatedAt: string;
  },
): StoredSyncEntity<T> {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: meta.spaceId !== undefined ? meta.spaceId : (meta.existing?.spaceId ?? null),
    documentId:
      meta.documentId !== undefined ? meta.documentId : (meta.existing?.documentId ?? null),
    syncSeq: meta.existing?.syncSeq ?? 0,
    version: meta.version !== undefined ? meta.version : (meta.existing?.version ?? null),
    updatedAt: meta.updatedAt,
    data,
  };
}
