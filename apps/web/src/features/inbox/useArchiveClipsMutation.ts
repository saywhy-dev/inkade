import {
  BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type InboxFeedItem,
  type InboxFeedResponse,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { resolveUserFacingError } from "@inkade/ui";
import { inkadeNotifier } from "../shell/notifier.ts";
import { notifyWithUndo } from "./inbox-mutation-helpers.ts";

export interface BatchArchiveDocsResult {
  readonly archivedDocs: readonly DocumentSummary[];
  readonly queuedOffline: boolean;
}

function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function groupDocumentIdsByOriginalArchived(
  docs: readonly DocumentSummary[],
): readonly (readonly [boolean, readonly DocumentId[]])[] {
  const grouped = new Map<boolean, DocumentId[]>();
  for (const doc of docs) {
    const archived = doc.triage?.archived ?? false;
    const ids = grouped.get(archived);
    if (ids) ids.push(doc.id);
    else grouped.set(archived, [doc.id]);
  }
  return [...grouped.entries()];
}

function isArrayLike(value: unknown): boolean {
  return Array.isArray(value);
}

export class PartialBatchTriageError extends Error {
  readonly committedDocs: readonly DocumentSummary[];
  override readonly cause: unknown;

  constructor(cause: unknown, committedDocs: readonly DocumentSummary[]) {
    super(cause instanceof Error ? cause.message : "Batch triage failed");
    this.name = "PartialBatchTriageError";
    this.cause = cause;
    this.committedDocs = committedDocs;
  }
}

function applyBatchTriageDocsToCaches(
  queryClient: QueryClient,
  updatedDocs: readonly DocumentRecord[],
): void {
  if (updatedDocs.length === 0) return;
  const byId = new Map(updatedDocs.map((doc) => [doc.id, doc]));
  for (const doc of updatedDocs) {
    queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
  }
  queryClient.setQueriesData<readonly DocumentSummary[]>(
    { queryKey: inkadeQueryKeys.documentsPrefix() },
    (existing) => {
      if (!Array.isArray(existing)) return existing;
      return (existing as readonly DocumentSummary[]).map((doc) => byId.get(doc.id) ?? doc);
    },
  );
  queryClient.setQueriesData<InfiniteData<InboxFeedResponse>>(
    { queryKey: inkadeQueryKeys.inboxFeedPrefix() },
    (existing) => {
      if (!existing?.pages || !Array.isArray(existing.pages)) return existing;
      return {
        ...existing,
        pages: existing.pages.map((page) => {
          const pageItems = (page as { readonly items?: readonly InboxFeedItem[] }).items;
          if (!pageItems || !isArrayLike(pageItems)) return page;
          return {
            ...page,
            items: pageItems.map((item) => {
              if ((item.kind === "triage" || item.kind === "agent_update") && item.document) {
                const updated = byId.get(item.document.id);
                if (updated) return { ...item, document: updated };
              }
              return item;
            }),
          };
        }),
      };
    },
  );
  // Summary / inbox derived counts must refresh after an online batchTriage even when SyncEngine
  // is mounted (the REST batch path bypasses the outbox/replica pipeline).
  void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
}

function triggerSyncEngineAlignment(syncCtx: ReturnType<typeof useOptionalSyncEngine>): void {
  const engine = syncCtx?.engine;
  if (engine) void engine.syncNow().catch(() => undefined);
}

async function runChunkedBatchTriage(params: {
  readonly client: InkadeClient;
  readonly documentIds: readonly DocumentId[];
  readonly archived: boolean;
  readonly queryClient: QueryClient;
}): Promise<void> {
  const { client, documentIds, archived, queryClient } = params;
  const committedDocuments: DocumentRecord[] = [];
  try {
    for (
      let offset = 0;
      offset < documentIds.length;
      offset += BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS
    ) {
      const chunk = documentIds.slice(offset, offset + BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS);
      const res = await client.documents.batchTriage({
        documentIds: chunk,
        triage: { archived },
      });
      if (res.documents && res.documents.length > 0) {
        committedDocuments.push(...res.documents);
        applyBatchTriageDocsToCaches(queryClient, res.documents);
      }
    }
  } catch (err) {
    if (committedDocuments.length > 0) {
      // Keep the successfully committed chunks visible in caches before surfacing a partial error.
      applyBatchTriageDocsToCaches(queryClient, committedDocuments);
      throw new PartialBatchTriageError(err, committedDocuments);
    }
    throw err;
  }
}

/**
 * Executes chunked server batch-triage archive transactions (preserving each document's original
 * Space and unread state). When offline with an active SyncEngine, queues triage-only patches and
 * reports `queuedOffline: true`.
 */
export async function executeBatchArchiveDocs(params: {
  readonly client: InkadeClient;
  readonly docs: readonly DocumentSummary[];
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly patchDocMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
  readonly queryClient: QueryClient;
}): Promise<BatchArchiveDocsResult> {
  const { client, docs, syncCtx, patchDocMeta, queryClient } = params;
  if (docs.length === 0) return { archivedDocs: [], queuedOffline: false };

  const offline = isBrowserOffline() || syncCtx?.engine?.getState().online === false;
  if (offline && syncCtx?.engine) {
    for (const doc of docs) {
      await patchDocMeta.mutateAsync({
        documentId: doc.id,
        triagePatch: { archived: true },
      });
    }
    return { archivedDocs: docs, queuedOffline: true };
  }

  try {
    await runChunkedBatchTriage({
      client,
      documentIds: docs.map((doc) => doc.id),
      archived: true,
      queryClient,
    });
  } catch (err) {
    triggerSyncEngineAlignment(syncCtx);
    if (err instanceof PartialBatchTriageError) {
      const committedIds = new Set(err.committedDocs.map((doc) => doc.id));
      throw new PartialBatchTriageError(
        err.cause,
        docs.filter((doc) => committedIds.has(doc.id)),
      );
    }
    throw err;
  }
  triggerSyncEngineAlignment(syncCtx);
  return { archivedDocs: docs, queuedOffline: false };
}

/**
 * Restores a group of previously archived documents to their original `archived` flags.
 * Online callers use one atomic `batchTriage` request per original flag group (chunked at the
 * server cap) instead of firing N single-document PATCH calls; offline SyncEngine callers keep
 * enqueueing triage patches through `patchDocMeta`.
 */
export async function executeBatchRestoreDocs(params: {
  readonly client: InkadeClient;
  readonly docs: readonly DocumentSummary[];
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly patchDocMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
  readonly queryClient: QueryClient;
}): Promise<void> {
  const { client, docs, syncCtx, patchDocMeta, queryClient } = params;
  if (docs.length === 0) return;
  const engine = syncCtx?.engine;
  if (engine && (isBrowserOffline() || engine.getState().online === false)) {
    for (const doc of docs) {
      await patchDocMeta.mutateAsync({
        documentId: doc.id,
        triagePatch: { archived: doc.triage?.archived ?? false },
      });
    }
    return;
  }
  try {
    for (const [archived, documentIds] of groupDocumentIdsByOriginalArchived(docs)) {
      await runChunkedBatchTriage({ client, documentIds, archived, queryClient });
    }
  } catch (err) {
    triggerSyncEngineAlignment(syncCtx);
    throw err;
  }
  triggerSyncEngineAlignment(syncCtx);
}

export function notifyPartialBatchTriageUndo(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly error: PartialBatchTriageError;
  readonly client: InkadeClient;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly patchDocMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
  readonly queryClient: QueryClient;
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
}): void {
  const { t, error, client, syncCtx, patchDocMeta, queryClient, invalidateAllTriageQueries } = params;
  if (error.committedDocs.length === 0) return;
  notifyWithUndo(
    t("inbox.batchTriagePartialFailed", { count: error.committedDocs.length }),
    async () => {
      await executeBatchRestoreDocs({
        client,
        docs: error.committedDocs,
        syncCtx,
        patchDocMeta,
        queryClient,
      });
      if (!syncCtx?.engine) invalidateAllTriageQueries();
      inkadeNotifier.success(t("inbox.restoredClip"));
    },
    resolveUserFacingError(error.cause ?? error).description,
  );
}

/**
 * Chunked batch archive mutation for Inbox filtered items.
 * Never mutates `spaceId` or `markedUnread`; supports single-step batch undo back to prior `archived` flag.
 */
export function useArchiveClipsMutation(
  invalidateAllTriageQueries: (docId?: DocumentId) => void,
) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const queryClient = useQueryClient();

  return useInkadeMutation<BatchArchiveDocsResult, { readonly docs: readonly DocumentSummary[] }>(
    {
      mutationFn: (sdkClient, vars) =>
        executeBatchArchiveDocs({
          client: sdkClient,
          docs: vars.docs,
          syncCtx,
          patchDocMeta,
          queryClient,
        }),
    },
    {
      networkMode: "always",
      onSuccess: ({ archivedDocs, queuedOffline }, _vars) => {
        if (!syncCtx?.engine) invalidateAllTriageQueries();
        if (archivedDocs.length === 0) {
          inkadeNotifier.success(t("inbox.archiveClipsNone"));
          return;
        }
        if (queuedOffline) {
          inkadeNotifier.warning(
            t("inbox.batchTriageQueuedOffline", { count: archivedDocs.length }),
          );
          return;
        }
        notifyWithUndo(
          t("inbox.archiveClipsSuccess", { count: archivedDocs.length }),
          async () => {
            await executeBatchRestoreDocs({
              client,
              docs: archivedDocs,
              syncCtx,
              patchDocMeta,
              queryClient,
            });
            if (!syncCtx?.engine) invalidateAllTriageQueries();
            inkadeNotifier.success(t("inbox.restoredClip"));
          },
        );
      },
      onError: (err) => {
        if (err instanceof PartialBatchTriageError) {
          notifyPartialBatchTriageUndo({
            t,
            error: err,
            client,
            syncCtx,
            patchDocMeta,
            queryClient,
            invalidateAllTriageQueries,
          });
          return;
        }
        inkadeNotifier.error(t("inbox.archiveClipsFailed"), err);
      },
    },
  );
}
