import {
  BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS,
  isPlainRecord,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type InboxFeedItem,
  type InboxFeedResponse,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeMutation,
  useLocalFirstPatchDocumentMeta,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { StoredSyncEntity } from "@inkade/sync-engine";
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

function isVersionConflictError(err: unknown): boolean {
  if (isInkadeApiError(err) && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
    return true;
  }
  return err instanceof PartialBatchTriageError && isVersionConflictError(err.cause);
}

function isLikelyNetworkInterruptionError(err: unknown): boolean {
  if (isInkadeApiError(err)) {
    return err.status === 0;
  }
  if (err instanceof TypeError) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError" || err.name === "NetworkError") return true;
  return /failed to fetch|load failed|networkerror|network request failed|offline|timeout|econnrefused/i.test(
    err.message,
  );
}

function isRecoverableOfflineInterruption(
  err: unknown,
  syncCtx: ReturnType<typeof useOptionalSyncEngine>,
): boolean {
  if (!syncCtx?.engine) return false;
  return (
    isBrowserOffline() ||
    syncCtx.engine.getState().online === false ||
    isLikelyNetworkInterruptionError(err)
  );
}

function buildArchivedDocsWithCommittedVersions(
  originalDocs: readonly DocumentSummary[],
  committedDocs: readonly DocumentSummary[],
): readonly DocumentSummary[] {
  if (committedDocs.length === 0) return originalDocs;
  const committedById = new Map(committedDocs.map((doc) => [doc.id, doc]));
  return originalDocs.map((doc) => {
    const committed = committedById.get(doc.id);
    return committed ? { ...doc, version: committed.version } : doc;
  });
}

function toOptimisticDocumentRecord(
  summary: DocumentSummary,
  archived: boolean,
  nowIso: string,
  baseRecord?: DocumentRecord | null,
): DocumentRecord {
  const source = baseRecord ?? summary;
  return {
    id: summary.id,
    workspaceId: summary.workspaceId,
    spaceId: source.spaceId,
    kind: source.kind,
    title: source.title,
    slug: source.slug,
    dailyDate: source.dailyDate,
    contentMarkdown: baseRecord?.contentMarkdown ?? "",
    contentText: baseRecord?.contentText ?? source.excerpt,
    excerpt: source.excerpt,
    tags: source.tags,
    version: source.version,
    pinned: source.pinned,
    unreadAgentUpdate: source.unreadAgentUpdate,
    sourceUrl: source.sourceUrl,
    sourceMeta: source.sourceMeta,
    properties: source.properties,
    trustTier: source.trustTier,
    ownerAttestedHash: source.ownerAttestedHash,
    ownerAttestedBy: source.ownerAttestedBy,
    ownerAttestedAt: source.ownerAttestedAt,
    triage: {
      archived,
      snoozedUntil: source.triage?.snoozedUntil ?? null,
      markedUnread: source.triage?.markedUnread ?? false,
      ...(source.triage?.noteMarkdown !== undefined ? { noteMarkdown: source.triage.noteMarkdown } : {}),
    },
    lastEditedByType: source.lastEditedByType,
    trashedAt: source.trashedAt,
    createdAt: source.createdAt,
    updatedAt: nowIso,
  };
}

async function enqueueBatchTriageToOutbox(params: {
  readonly docs: readonly DocumentSummary[];
  readonly resolveArchived: (doc: DocumentSummary) => boolean;
  readonly syncCtx: NonNullable<ReturnType<typeof useOptionalSyncEngine>>;
  readonly patchDocMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
  readonly queryClient: QueryClient;
}): Promise<void> {
  const { docs, resolveArchived, syncCtx, patchDocMeta, queryClient } = params;
  if (docs.length === 0) return;

  const engine = syncCtx.engine;
  if (!engine || typeof engine.enqueueMutation !== "function") {
    for (const doc of docs) {
      await patchDocMeta.mutateAsync({
        documentId: doc.id,
        triagePatch: { archived: resolveArchived(doc) },
        ...(typeof doc.version === "number" ? { expectedVersion: doc.version } : {}),
      });
    }
    return;
  }

  const nowIso = new Date().toISOString();
  const replicaStore = syncCtx.replicaStore ?? null;
  const cacheRecords: DocumentRecord[] = [];
  const replicaEntries: StoredSyncEntity<DocumentRecord>[] = [];

  for (const doc of docs) {
    const archived = resolveArchived(doc);
    const existingEntity = replicaStore
      ? await replicaStore.getEntity<DocumentRecord>("document", doc.id)
      : null;
    const cachedDoc = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc.id));
    const baseRecord =
      existingEntity && isPlainRecord(existingEntity.data)
        ? existingEntity.data
        : cachedDoc ?? null;
    await engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: doc.id,
      ...(typeof doc.version === "number" ? { expectedVersion: doc.version } : {}),
      patch: { triagePatch: { archived } },
    });
    const optimisticDoc = toOptimisticDocumentRecord(doc, archived, nowIso, baseRecord);
    cacheRecords.push(optimisticDoc);
    if (replicaStore && existingEntity && isPlainRecord(existingEntity.data)) {
      replicaEntries.push({
        ...existingEntity,
        updatedAt: nowIso,
        data: { ...existingEntity.data, triage: optimisticDoc.triage, updatedAt: nowIso },
      });
    }
  }

  if (replicaStore && replicaEntries.length > 0) {
    await replicaStore.applyEntriesMonotonic(replicaEntries);
  }
  applyBatchTriageDocsToCaches(queryClient, cacheRecords);
}

function groupDocsByOriginalArchived(
  docs: readonly DocumentSummary[],
): readonly (readonly [boolean, readonly DocumentSummary[]])[] {
  const grouped = new Map<boolean, DocumentSummary[]>();
  for (const doc of docs) {
    const archived = doc.triage?.archived ?? false;
    const list = grouped.get(archived);
    if (list) list.push(doc);
    else grouped.set(archived, [doc]);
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
  readonly docs: readonly DocumentSummary[];
  readonly archived: boolean;
  readonly queryClient: QueryClient;
}): Promise<readonly DocumentRecord[]> {
  const { client, docs, archived, queryClient } = params;
  const committedDocuments: DocumentRecord[] = [];
  try {
    for (
      let offset = 0;
      offset < docs.length;
      offset += BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS
    ) {
      const chunkDocs = docs.slice(offset, offset + BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS);
      const chunkIds = chunkDocs.map((doc) => doc.id);
      const expectedVersions: Record<DocumentId, number> = {};
      for (const doc of chunkDocs) {
        if (typeof doc.version === "number" && Number.isFinite(doc.version) && doc.version >= 1) {
          expectedVersions[doc.id] = doc.version;
        }
      }
      const res = await client.documents.batchTriage({
        documentIds: chunkIds,
        ...(Object.keys(expectedVersions).length > 0 ? { expectedVersions } : {}),
        triage: { archived },
      });
      if (res.documents && res.documents.length > 0) {
        committedDocuments.push(...res.documents);
        applyBatchTriageDocsToCaches(queryClient, res.documents);
      }
    }
    return committedDocuments;
  } catch (err) {
    if (isVersionConflictError(err)) {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.inboxFeedPrefix() });
    }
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
 * Space and unread state). When offline or interrupted mid-batch with an active SyncEngine, queues
 * only unconfirmed items into the SQLite Outbox (`expectedVersion: doc.version`) and reports
 * `queuedOffline: true`.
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
    await enqueueBatchTriageToOutbox({
      docs,
      resolveArchived: () => true,
      syncCtx,
      patchDocMeta,
      queryClient,
    });
    return { archivedDocs: docs, queuedOffline: true };
  }

  try {
    const committedDocs = await runChunkedBatchTriage({
      client,
      docs,
      archived: true,
      queryClient,
    });
    triggerSyncEngineAlignment(syncCtx);
    return {
      archivedDocs: buildArchivedDocsWithCommittedVersions(docs, committedDocs),
      queuedOffline: false,
    };
  } catch (err) {
    const partialCommitted = err instanceof PartialBatchTriageError ? err.committedDocs : [];
    const rootCause = err instanceof PartialBatchTriageError ? err.cause : err;
    if (syncCtx?.engine && isRecoverableOfflineInterruption(rootCause, syncCtx)) {
      const committedIds = new Set(partialCommitted.map((doc) => doc.id));
      const remainingDocs = docs.filter((doc) => !committedIds.has(doc.id));
      await enqueueBatchTriageToOutbox({
        docs: remainingDocs,
        resolveArchived: () => true,
        syncCtx,
        patchDocMeta,
        queryClient,
      });
      return {
        archivedDocs: buildArchivedDocsWithCommittedVersions(docs, partialCommitted),
        queuedOffline: true,
      };
    }
    triggerSyncEngineAlignment(syncCtx);
    if (err instanceof PartialBatchTriageError) {
      const committedIds = new Set(err.committedDocs.map((doc) => doc.id));
      throw new PartialBatchTriageError(
        err.cause,
        buildArchivedDocsWithCommittedVersions(docs, err.committedDocs).filter((doc) =>
          committedIds.has(doc.id),
        ),
      );
    }
    throw err;
  }
}

/**
 * Restores a group of previously archived documents to their original `archived` flags.
 * Online callers use one atomic `batchTriage` request per original flag group (chunked at the
 * server cap) instead of firing N single-document PATCH calls; offline SyncEngine callers keep
 * enqueueing triage patches through `patchDocMeta` / SQLite Outbox.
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
    await enqueueBatchTriageToOutbox({
      docs,
      resolveArchived: (doc) => doc.triage?.archived ?? false,
      syncCtx,
      patchDocMeta,
      queryClient,
    });
    return;
  }
  const committedIds = new Set<DocumentId>();
  try {
    for (const [archived, groupDocs] of groupDocsByOriginalArchived(docs)) {
      const committed = await runChunkedBatchTriage({
        client,
        docs: groupDocs,
        archived,
        queryClient,
      });
      for (const doc of committed) {
        committedIds.add(doc.id);
      }
    }
  } catch (err) {
    if (err instanceof PartialBatchTriageError) {
      for (const doc of err.committedDocs) {
        committedIds.add(doc.id);
      }
    }
    const rootCause = err instanceof PartialBatchTriageError ? err.cause : err;
    if (syncCtx?.engine && isRecoverableOfflineInterruption(rootCause, syncCtx)) {
      const remainingDocs = docs.filter((doc) => !committedIds.has(doc.id));
      await enqueueBatchTriageToOutbox({
        docs: remainingDocs,
        resolveArchived: (doc) => doc.triage?.archived ?? false,
        syncCtx,
        patchDocMeta,
        queryClient,
      });
      return;
    }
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
