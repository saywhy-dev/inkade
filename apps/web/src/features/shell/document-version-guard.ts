import type { DocumentId, DocumentRecord } from "@inkade/core";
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

/** Freshest document version the client knows, used as the optimistic-lock token. */
export function readCachedDocumentVersion(
  queryClient: QueryClient,
  documentId: DocumentId,
): number | undefined {
  return queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(documentId))?.version;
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
