import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { readFreshestCachedDocumentSummary } from "../../shell/document-version-guard.ts";

/**
 * The two document fields the Library power table edits inline. Both are written to the server as
 * whole values, so every edit must be rebased on the freshest snapshot before it is issued.
 */
export interface LibraryInlineSnapshot {
  readonly properties: Readonly<Record<string, unknown>>;
  readonly tags: readonly string[];
}

type LibraryPagePayload =
  | { readonly documents: readonly DocumentSummary[] }
  | readonly DocumentSummary[];

type InfiniteDocuments = InfiniteData<LibraryPagePayload, number>;

function toLibraryInlineSnapshot(
  doc: Pick<DocumentSummary, "properties" | "tags"> | null,
): LibraryInlineSnapshot {
  return {
    properties: doc?.properties ?? {},
    tags: doc?.tags ?? [],
  };
}

/**
 * Freshest known `properties`/`tags` for a document: React Query cache first (picking the
 * highest-version entry across detail and list caches), or the rendered row if newer or cache is
 * empty. Reading from state (not a stale render snapshot) is what makes rapid inline edits compose.
 */
export function readFreshestLibrarySnapshot(
  queryClient: QueryClient,
  docId: DocumentId,
  fallback: Pick<DocumentSummary, "properties" | "tags"> & { readonly version?: number | undefined },
): LibraryInlineSnapshot {
  const cached = readFreshestCachedDocumentSummary(queryClient, docId);
  if (fallback.version !== undefined && cached !== null && fallback.version > cached.version) {
    return toLibraryInlineSnapshot(fallback);
  }
  return toLibraryInlineSnapshot(cached ?? fallback);
}

/**
 * Freshest known document version (the optimistic-lock token for whole-array/whole-map writes),
 * taking the max across cached detail/list entries and the rendered row.
 */
export function readFreshestLibraryVersion(
  queryClient: QueryClient,
  docId: DocumentId,
  fallbackVersion?: number,
): number | undefined {
  const cachedVersion = readFreshestCachedDocumentSummary(queryClient, docId)?.version;
  if (cachedVersion === undefined) return fallbackVersion;
  if (fallbackVersion === undefined) return cachedVersion;
  return Math.max(cachedVersion, fallbackVersion);
}

/** Applies a key-scoped property change; `null`/`undefined` values remove the key. */
export function applyPropertyChanges(
  base: Readonly<Record<string, unknown>>,
  changes: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(changes)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const tag of tags) {
    const trimmed = tag.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    next.push(trimmed);
  }
  return next;
}

/** Applies an add/remove tag intent on top of the freshest tag list. */
export function applyTagChanges(
  base: readonly string[],
  change: { readonly addTags?: readonly string[] | undefined; readonly removeTags?: readonly string[] | undefined },
): string[] {
  const removed = new Set((change.removeTags ?? []).map((tag) => tag.trim()));
  const next = base.filter((tag) => !removed.has(tag.trim()));
  return normalizeTags([...next, ...(change.addTags ?? [])]);
}

function updatePayloadRows(
  payload: LibraryPagePayload,
  updater: (doc: DocumentSummary) => DocumentSummary,
): LibraryPagePayload {
  if (Array.isArray(payload)) {
    return (payload as readonly DocumentSummary[]).map(updater);
  }
  const page = payload as { readonly documents: readonly DocumentSummary[] };
  return { ...page, documents: page.documents.map(updater) };
}

function updateCachedDocumentRows(
  queryClient: QueryClient,
  docId: DocumentId,
  updateSummary: (doc: DocumentSummary) => DocumentSummary,
): void {
  const rowUpdater = (doc: DocumentSummary): DocumentSummary =>
    doc.id === docId ? updateSummary(doc) : doc;
  queryClient.setQueriesData(
    { queryKey: inkadeQueryKeys.documentsPrefix() },
    (data: unknown) => {
      if (!data || typeof data !== "object") return data;
      if (Array.isArray(data)) {
        return updatePayloadRows(data as LibraryPagePayload, rowUpdater);
      }
      if ("pages" in data) {
        const infinite = data as InfiniteDocuments;
        return {
          ...infinite,
          pages: infinite.pages.map((page) => updatePayloadRows(page, rowUpdater)),
        };
      }
      if ("documents" in data) {
        return updatePayloadRows(data as LibraryPagePayload, rowUpdater);
      }
      return data;
    },
  );
}

/**
 * Writes the inline snapshot into every cache entry that renders the row, so the cell reflects the
 * edit immediately and the next edit in the same tick reads the merged value.
 */
export function writeCachedLibrarySnapshot(
  queryClient: QueryClient,
  docId: DocumentId,
  snapshot: LibraryInlineSnapshot,
): void {
  const detail = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId));
  if (detail) {
    queryClient.setQueryData<DocumentRecord>(inkadeQueryKeys.document(docId), {
      ...detail,
      properties: snapshot.properties,
      tags: snapshot.tags,
    });
  }
  updateCachedDocumentRows(queryClient, docId, (doc) => ({
    ...doc,
    properties: snapshot.properties,
    tags: snapshot.tags,
  }));
}

/**
 * Reconciles the server-returned `DocumentRecord` into every cached row monotonically once a
 * serialised write settles. When another write for the same document is already queued behind it,
 * only `version` advances so the queued edit's optimistic properties/tags stay intact.
 */
export function writeCachedLibraryDocumentUpdate(
  queryClient: QueryClient,
  updated: DocumentRecord,
  options?: { readonly versionOnly?: boolean | undefined },
): void {
  const versionOnly = options?.versionOnly === true;
  const detailKey = inkadeQueryKeys.document(updated.id);
  const existingDetail = queryClient.getQueryData<DocumentRecord>(detailKey);
  if (!existingDetail || updated.version >= existingDetail.version) {
    if (versionOnly) {
      if (existingDetail) {
        queryClient.setQueryData<DocumentRecord>(detailKey, {
          ...existingDetail,
          version: updated.version,
        });
      }
    } else {
      queryClient.setQueryData<DocumentRecord>(detailKey, updated);
    }
  }
  updateCachedDocumentRows(queryClient, updated.id, (doc) => {
    if (doc.version > updated.version) return doc;
    if (versionOnly) {
      return { ...doc, version: updated.version };
    }
    return {
      ...doc,
      title: updated.title,
      spaceId: updated.spaceId,
      properties: updated.properties,
      tags: updated.tags,
      pinned: updated.pinned,
      version: updated.version,
      updatedAt: updated.updatedAt,
    };
  });
}
