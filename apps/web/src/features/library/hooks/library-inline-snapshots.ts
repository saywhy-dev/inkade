import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";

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

function readDocFromPayload(payload: unknown, docId: DocumentId): DocumentSummary | null {
  if (Array.isArray(payload)) {
    return (payload as readonly DocumentSummary[]).find((doc) => doc.id === docId) ?? null;
  }
  if (payload && typeof payload === "object" && "documents" in payload) {
    const docs = (payload as { readonly documents?: unknown }).documents;
    if (Array.isArray(docs)) {
      return (docs as readonly DocumentSummary[]).find((doc) => doc.id === docId) ?? null;
    }
  }
  return null;
}

function readDocFromInfinite(data: unknown, docId: DocumentId): DocumentSummary | null {
  if (!data || typeof data !== "object" || !("pages" in data)) return null;
  for (const page of (data as InfiniteDocuments).pages) {
    const found = readDocFromPayload(page, docId);
    if (found) return found;
  }
  return null;
}

/** Cache snapshot of a document, preferring the detail record and falling back to list pages. */
function readCachedLibraryDoc(
  queryClient: QueryClient,
  docId: DocumentId,
): DocumentSummary | DocumentRecord | null {
  const detail = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId));
  if (detail) return detail;
  for (const [, data] of queryClient.getQueriesData({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    const found = readDocFromPayload(data, docId) ?? readDocFromInfinite(data, docId);
    if (found) return found;
  }
  return null;
}

function toLibraryInlineSnapshot(
  doc: Pick<DocumentSummary, "properties" | "tags"> | null,
): LibraryInlineSnapshot {
  return {
    properties: doc?.properties ?? {},
    tags: doc?.tags ?? [],
  };
}

/**
 * Freshest known `properties`/`tags` for a document: React Query cache first, then the row the
 * caller rendered. Reading from state (not the render snapshot) is what makes two rapid inline
 * edits compose instead of the second one reverting the first.
 */
export function readFreshestLibrarySnapshot(
  queryClient: QueryClient,
  docId: DocumentId,
  fallback: Pick<DocumentSummary, "properties" | "tags">,
): LibraryInlineSnapshot {
  return toLibraryInlineSnapshot(readCachedLibraryDoc(queryClient, docId) ?? fallback);
}

/**
 * Freshest known document version (the optimistic-lock token for whole-array/whole-map writes),
 * preferring the detail record and falling back to the rendered row.
 */
export function readFreshestLibraryVersion(
  queryClient: QueryClient,
  docId: DocumentId,
  fallbackVersion?: number,
): number | undefined {
  return readCachedLibraryDoc(queryClient, docId)?.version ?? fallbackVersion;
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

function patchDoc(
  doc: DocumentSummary,
  docId: DocumentId,
  snapshot: LibraryInlineSnapshot,
): DocumentSummary {
  if (doc.id !== docId) return doc;
  return { ...doc, properties: snapshot.properties, tags: snapshot.tags };
}

function patchPayload(
  payload: LibraryPagePayload,
  docId: DocumentId,
  snapshot: LibraryInlineSnapshot,
): LibraryPagePayload {
  if (Array.isArray(payload)) {
    return (payload as readonly DocumentSummary[]).map((doc) => patchDoc(doc, docId, snapshot));
  }
  const page = payload as { readonly documents: readonly DocumentSummary[] };
  return { ...page, documents: page.documents.map((doc) => patchDoc(doc, docId, snapshot)) };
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
  queryClient.setQueriesData(
    { queryKey: inkadeQueryKeys.documentsPrefix() },
    (data: unknown) => {
      if (!data || typeof data !== "object") return data;
      if (Array.isArray(data)) {
        return patchPayload(data as LibraryPagePayload, docId, snapshot);
      }
      if ("pages" in data) {
        const infinite = data as InfiniteDocuments;
        return {
          ...infinite,
          pages: infinite.pages.map((page) => patchPayload(page, docId, snapshot)),
        };
      }
      if ("documents" in data) {
        return patchPayload(data as LibraryPagePayload, docId, snapshot);
      }
      return data;
    },
  );
}
