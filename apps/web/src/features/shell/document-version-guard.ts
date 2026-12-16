import type { DocumentId, DocumentRecord, DocumentSummary } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { inkadeNotifier } from "../shell/notifier.ts";

type TranslationFn = ReturnType<typeof useInkadeTranslation>["t"];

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

/**
 * Announces a rejected optimistic-lock write and refetches the authoritative rows so the next edit
 * is composed from server truth. One toast per user action, even for a bulk write touching many
 * documents.
 */
export async function refreshDocumentsAfterVersionConflict(options: {
  readonly queryClient: QueryClient;
  readonly documentIds: readonly DocumentId[];
  readonly t: TranslationFn;
}): Promise<void> {
  const { queryClient, documentIds, t } = options;
  inkadeNotifier.error(t("document.conflictToastTitle"), t("document.conflictToastDesc"));
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() }),
    ...documentIds.flatMap((documentId) => [
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.document(documentId) }),
      queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(documentId) }),
    ]),
  ]);
}

/**
 * Converges a single document to the server after a rejected optimistic-lock write: the
 * authoritative copy replaces the cached one and the stale payload is never retried.
 */
export async function recoverFromDocumentVersionConflict(options: {
  readonly queryClient: QueryClient;
  readonly documentId: DocumentId;
  readonly t: TranslationFn;
  readonly fetchLatest: () => Promise<DocumentRecord>;
}): Promise<DocumentRecord | null> {
  const { queryClient, documentId, t, fetchLatest } = options;
  const latest = await fetchLatest().catch(() => null);
  if (latest) {
    queryClient.setQueryData(inkadeQueryKeys.document(latest.id), latest);
  }
  await refreshDocumentsAfterVersionConflict({ queryClient, documentIds: [documentId], t });
  return latest;
}
