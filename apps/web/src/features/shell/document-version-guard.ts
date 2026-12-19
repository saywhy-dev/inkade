import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";

/**
 * Optimistic-lock helpers for inline document writes (title, tags, properties, full-collection
 * metadata) that used to be issued without `expectedVersion`.
 *
 * Without a version token two tabs silently overwrite each other: the later write wins even though
 * it was composed from a stale copy of the whole array/map. Every inline write now sends the
 * version the client last saw, and a `409 VERSION_CONFLICT` converges to the server copy instead
 * of retrying the stale payload.
 */

/** True when the server rejected a write because another writer advanced the version. */
export function isDocumentVersionConflict(error: unknown): boolean {
  return (
    error instanceof InkadeApiError && (error.status === 409 || error.code === "VERSION_CONFLICT")
  );
}

function isVersionedDocumentSummary(
  value: unknown,
  documentId: DocumentId,
): value is DocumentSummary | DocumentRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    value.id === documentId &&
    "version" in value &&
    typeof value.version === "number" &&
    Number.isFinite(value.version)
  );
}

function pickHigherVersionDocument(
  current: DocumentSummary | DocumentRecord | null,
  candidate: unknown,
  documentId: DocumentId,
): DocumentSummary | DocumentRecord | null {
  if (!isVersionedDocumentSummary(candidate, documentId)) return current;
  if (!current) return candidate;
  return candidate.version > current.version ? candidate : current;
}

function scanDocumentListPayload(
  current: DocumentSummary | DocumentRecord | null,
  payload: unknown,
  documentId: DocumentId,
): DocumentSummary | DocumentRecord | null {
  if (Array.isArray(payload)) {
    let best = current;
    for (const item of payload) {
      best = pickHigherVersionDocument(best, item, documentId);
    }
    return best;
  }
  if (typeof payload === "object" && payload !== null && "documents" in payload && Array.isArray(payload.documents)) {
    let best = current;
    for (const item of payload.documents) {
      best = pickHigherVersionDocument(best, item, documentId);
    }
    return best;
  }
  return current;
}

/**
 * Resolves the highest-version cached snapshot of a document across `document(id)` and all
 * `documentsPrefix()` list/paginated caches so stale pre-pull replica entries cannot mask
 * newer authoritative list rows.
 */
export function readFreshestCachedDocumentSummary(
  queryClient: QueryClient,
  documentId: DocumentId,
): DocumentSummary | DocumentRecord | null {
  let best: DocumentSummary | DocumentRecord | null =
    queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId)) ?? null;
  for (const [, data] of queryClient.getQueriesData({ queryKey: inkadeQueryKeys.documentsPrefix() })) {
    if (typeof data === "object" && data !== null && "pages" in data && Array.isArray(data.pages)) {
      for (const page of data.pages) {
        best = scanDocumentListPayload(best, page, documentId);
      }
    } else {
      best = scanDocumentListPayload(best, data, documentId);
    }
  }
  return best;
}

/** Freshest document version the client knows, used as the optimistic-lock token. */
export function readCachedDocumentVersion(
  queryClient: QueryClient,
  documentId: DocumentId,
): number | undefined {
  return readFreshestCachedDocumentSummary(queryClient, documentId)?.version;
}
