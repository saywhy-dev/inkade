import { invalidateQueryKey, invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import {
  BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS,
  CORE_ENTITY_TYPES,
  ignoreExpectedError,
  INBOX_FEED_KINDS,
  isPlainRecord,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_OP_NAMES,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type DocumentTriageState,
  type InboxFeedItem,
  type InboxFeedResponse,
  type SyncMutationOp,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeMutation, useOptionalSyncEngine } from "@inkade/client-runtime";
import type { LocalOutboxStore, StoredSyncEntity, SyncEngine } from "@inkade/sync-engine";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { resolveUserFacingError } from "@inkade/ui";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { notifyWithUndo } from "./inbox-mutation-helpers.ts";

export interface BatchArchiveDocsResult {
  readonly archivedDocs: readonly DocumentSummary[];
  readonly queuedOffline: boolean;
  readonly followUpMutationIds?: Readonly<Record<string, string>> | undefined;
}

interface BatchTriageSummaryPatch {
  readonly id: DocumentId;
  readonly triage: DocumentTriageState;
  readonly updatedAt: string;
}

function isVersionConflictError(err: unknown): boolean {
  if (isInkadeApiError(err) && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
    return true;
  }
  return err instanceof PartialBatchTriageError && isVersionConflictError(err.cause);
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

function resolveTriageState(
  source: Pick<DocumentSummary, "triage"> | Pick<DocumentRecord, "triage">,
  archived: boolean,
): DocumentTriageState {
  return {
    archived,
    snoozedUntil: source.triage?.snoozedUntil ?? null,
    markedUnread: source.triage?.markedUnread ?? false,
    noteMarkdown: source.triage?.noteMarkdown ?? null,
  };
}

async function resolveRestoreExpectedVersion(params: {
  readonly doc: DocumentSummary;
  readonly followUpId: string | undefined;
  readonly engine: SyncEngine;
  readonly outboxStore: LocalOutboxStore | null;
  readonly replicaDoc: DocumentRecord | null;
}): Promise<number | undefined> {
  const { doc, followUpId, engine, outboxStore, replicaDoc } = params;
  const baseVersion =
    typeof doc.version === "number" && Number.isFinite(doc.version) && doc.version >= 1
      ? doc.version
      : undefined;

  if (followUpId) {
    if (typeof engine.getSettledMutationVersion === "function") {
      const settledVersion = engine.getSettledMutationVersion(followUpId);
      if (settledVersion !== undefined) return settledVersion;
    }
    if (
      typeof engine.wasMutationDiscarded === "function" &&
      engine.wasMutationDiscarded(followUpId)
    ) {
      return baseVersion;
    }
    if (outboxStore) {
      const unsettled = await outboxStore.getMutation(followUpId);
      if (unsettled) {
        // Document archive ops are never compacted by compactor.ts. While the archive op is still
        // pending/in_flight it will advance the server document version by +1 before this restore
        // runs, so locking on the old baseVersion causes a self-inflicted metadata_version_conflict.
        // Keeping baseVersion + 1 preserves optimistic locking against unrelated external edits.
        if (unsettled.status === "pending" || unsettled.status === "in_flight") {
          const archiveExpectedVersion =
            unsettled.op.op === SYNC_OP_NAMES.byKey.ObjectPatch &&
            unsettled.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
            typeof unsettled.op.expectedVersion === "number" &&
            Number.isFinite(unsettled.op.expectedVersion) &&
            unsettled.op.expectedVersion >= 1
              ? unsettled.op.expectedVersion
              : baseVersion;
          return archiveExpectedVersion !== undefined ? archiveExpectedVersion + 1 : undefined;
        }
        return baseVersion;
      }
      const deadLetters = await outboxStore.listDeadLetters();
      if (deadLetters.some((entry) => entry.mutationId === followUpId)) return baseVersion;
      if (replicaDoc && (baseVersion === undefined || replicaDoc.version === baseVersion + 1)) {
        return replicaDoc.version;
      }
    }
    return baseVersion;
  }

  // Fallback for direct restore callers without followUpMutationIds: only advance by +1 when the
  // replica reflects the completed archive mutation, avoiding clobbering unrelated external edits.
  if (
    replicaDoc &&
    baseVersion !== undefined &&
    replicaDoc.version === baseVersion + 1 &&
    replicaDoc.triage?.archived === true
  ) {
    return replicaDoc.version;
  }
  return baseVersion;
}

type BatchTriageMode =
  | typeof SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive
  | typeof SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore;

async function enqueueBatchTriageToOutbox(params: {
  readonly docs: readonly DocumentSummary[];
  readonly resolveArchived: (doc: DocumentSummary) => boolean;
  readonly mode: BatchTriageMode;
  readonly followUpMutationIds?: Readonly<Record<string, string>> | undefined;
  readonly syncCtx: NonNullable<ReturnType<typeof useOptionalSyncEngine>>;
  readonly queryClient: QueryClient;
}): Promise<Record<string, string>> {
  const { docs, resolveArchived, mode, followUpMutationIds, syncCtx, queryClient } = params;
  const resultMutationIds: Record<string, string> = {};
  if (docs.length === 0) return resultMutationIds;

  const engine = syncCtx.engine;
  if (!engine) return resultMutationIds;

  const nowIso = new Date().toISOString();
  const replicaStore = syncCtx.replicaStore ?? null;
  const outboxStore = syncCtx.outboxStore ?? null;
  const committedDocs: DocumentSummary[] = [];

  try {
    for (let offset = 0; offset < docs.length; offset += SYNC_MAX_PUSH_BATCH_SIZE) {
      const chunkDocs = docs.slice(offset, offset + SYNC_MAX_PUSH_BATCH_SIZE);
      const ops: SyncMutationOp[] = [];
      const summaryPatches: BatchTriageSummaryPatch[] = [];
      const replicaEntries: StoredSyncEntity<DocumentRecord>[] = [];
      const existingById = new Map<string, StoredSyncEntity<DocumentRecord>>();
      if (replicaStore) {
        const loaded =
          typeof replicaStore.getEntitiesByKeys === "function"
            ? await replicaStore.getEntitiesByKeys(chunkDocs.map((d) => `document:${d.id}`))
            : await Promise.all(chunkDocs.map((d) => replicaStore.getEntity<DocumentRecord>("document", d.id)));
        for (const entity of loaded) {
          if (entity) {
            existingById.set(entity.entityId, entity as StoredSyncEntity<DocumentRecord>);
          }
        }
      }

      for (const doc of chunkDocs) {
        const archived = resolveArchived(doc);
        const existingEntity = existingById.get(doc.id) ?? null;
        const replicaDoc =
          existingEntity && isPlainRecord(existingEntity.data)
            ? existingEntity.data
            : null;
        const cachedDoc = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc.id));
        const source = replicaDoc ?? cachedDoc ?? doc;
        const expectedVersion =
          mode === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore
            ? await resolveRestoreExpectedVersion({
                doc,
                followUpId: followUpMutationIds?.[doc.id],
                engine,
                outboxStore,
                replicaDoc,
              })
            : typeof doc.version === "number" && Number.isFinite(doc.version) && doc.version >= 1
              ? doc.version
              : undefined;
        ops.push({
          op: "object.patch",
          entityType: "document",
          entityId: doc.id,
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
          patch: { triagePatch: { archived } },
        });
        const nextTriage = resolveTriageState(source, archived);
        summaryPatches.push({ id: doc.id, triage: nextTriage, updatedAt: nowIso });
        if (replicaStore && existingEntity && replicaDoc) {
          replicaEntries.push({
            ...existingEntity,
            updatedAt: nowIso,
            data: { ...replicaDoc, triage: nextTriage, updatedAt: nowIso },
          });
        }
      }

      const enqueueRes = await engine.enqueueMutationGroupWithProjection({
        ops,
        // Batch-archived clips are independent documents: enqueue atomically into local SQLite
        // in one tx, but never link them into a shared server groupId where one conflict aborts siblings.
        atomicity: "independent",
        ...(replicaStore && replicaEntries.length > 0
          ? { projection: { puts: replicaEntries } }
          : {}),
      });
      chunkDocs.forEach((doc, idx) => {
        const mutId = enqueueRes.records[idx]?.mutationId;
        if (mutId) resultMutationIds[doc.id] = mutId;
      });
      committedDocs.push(...chunkDocs);
      applyBatchTriageSummaryPatchesToCaches(queryClient, summaryPatches);
    }
    return resultMutationIds;
  } catch (err) {
    if (committedDocs.length > 0) {
      throw new PartialBatchTriageError(err, committedDocs, resultMutationIds);
    }
    throw err;
  }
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
  readonly followUpMutationIds: Readonly<Record<string, string>>;
  override readonly cause: unknown;

  constructor(
    cause: unknown,
    committedDocs: readonly DocumentSummary[],
    followUpMutationIds: Readonly<Record<string, string>> = {},
  ) {
    super(cause instanceof Error ? cause.message : "Batch triage failed");
    this.name = "PartialBatchTriageError";
    this.cause = cause;
    this.committedDocs = committedDocs;
    this.followUpMutationIds = followUpMutationIds;
  }
}

function applyBatchTriageSummaryPatchesToCaches(
  queryClient: QueryClient,
  patches: readonly BatchTriageSummaryPatch[],
): void {
  if (patches.length === 0) return;
  const byId = new Map(patches.map((patch) => [patch.id, patch]));
  for (const patch of patches) {
    // Never write a fabricated document record with empty contentMarkdown into the detail cache.
    const existingDetail = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(patch.id));
    if (existingDetail) {
      queryClient.setQueryData<DocumentRecord>(inkadeQueryKeys.document(patch.id), {
        ...existingDetail,
        triage: patch.triage,
        updatedAt: patch.updatedAt,
      });
    }
  }
  queryClient.setQueriesData<readonly DocumentSummary[]>(
    { queryKey: inkadeQueryKeys.documentsPrefix() },
    (existing) => {
      if (!Array.isArray(existing)) return existing;
      return (existing as readonly DocumentSummary[]).map((doc) => {
        const patch = byId.get(doc.id);
        return patch ? { ...doc, triage: patch.triage, updatedAt: patch.updatedAt } : doc;
      });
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
              if ((item.kind === INBOX_FEED_KINDS.byKey.Triage || item.kind === INBOX_FEED_KINDS.byKey.AgentUpdate) && item.document) {
                const patch = byId.get(item.document.id);
                if (patch) {
                  return {
                    ...item,
                    document: { ...item.document, triage: patch.triage, updatedAt: patch.updatedAt },
                  };
                }
              }
              return item;
            }),
          };
        }),
      };
    },
  );
}

function applyBatchTriageDocsToCaches(
  queryClient: QueryClient,
  updatedDocs: readonly DocumentRecord[],
  options?: { readonly skipSummaryInvalidate?: boolean | undefined },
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
              if ((item.kind === INBOX_FEED_KINDS.byKey.Triage || item.kind === INBOX_FEED_KINDS.byKey.AgentUpdate) && item.document) {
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
  if (!options?.skipSummaryInvalidate) {
    // Summary / inbox derived counts must refresh after an online batchTriage when SyncEngine
    // is absent (the REST batch path bypasses the outbox/replica pipeline).
    void invalidateQueryKey(queryClient, inkadeQueryKeys.workspaceSummary());
  }
}

function triggerSyncEngineAlignment(syncCtx: ReturnType<typeof useOptionalSyncEngine>): void {
  const engine = syncCtx?.engine;
  if (engine) {
    void engine.syncNow().catch((err: unknown) => {
      // syncNow records cycle failures into engine lastError and diagnostics.
      ignoreExpectedError(err, "optimistic_secondary");
    });
  }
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
      void invalidateQueryKeys(queryClient, [
        inkadeQueryKeys.documentsPrefix(),
        inkadeQueryKeys.inboxFeedPrefix(),
      ]);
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
 * Space and unread state). When SyncEngine is present, routes through the SQLite Outbox as
 * independent per-document patches (`expectedVersion: doc.version`) in one local atomic tx and
 * reports `queuedOffline` from connectivity state.
 */
export async function executeBatchArchiveDocs(params: {
  readonly client: InkadeClient;
  readonly docs: readonly DocumentSummary[];
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly queryClient: QueryClient;
}): Promise<BatchArchiveDocsResult> {
  const { client, docs, syncCtx, queryClient } = params;
  if (docs.length === 0) return { archivedDocs: [], queuedOffline: false };

  const offline = isSyncOfflineNow(syncCtx?.engine);
  if (syncCtx?.engine) {
    const followUpMutationIds = await enqueueBatchTriageToOutbox({
      docs,
      resolveArchived: () => true,
      mode: SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive,
      syncCtx,
      queryClient,
    });
    if (!offline) triggerSyncEngineAlignment(syncCtx);
    return { archivedDocs: docs, queuedOffline: offline, followUpMutationIds };
  }

  try {
    const committedDocs = await runChunkedBatchTriage({
      client,
      docs,
      archived: true,
      queryClient,
    });
    return {
      archivedDocs: buildArchivedDocsWithCommittedVersions(docs, committedDocs),
      queuedOffline: false,
    };
  } catch (err) {
    if (err instanceof PartialBatchTriageError) {
      const committedIds = new Set(err.committedDocs.map((doc) => doc.id));
      throw new PartialBatchTriageError(
        err.cause,
        buildArchivedDocsWithCommittedVersions(docs, err.committedDocs).filter((doc) =>
          committedIds.has(doc.id),
        ),
        err.followUpMutationIds,
      );
    }
    throw err;
  }
}

/**
 * Restores a group of previously archived documents to their original `archived` flags.
 * SyncEngine callers enqueue independent `SYNC_MAX_PUSH_BATCH_SIZE`-chunked outbox batches in one local tx, resolving
 * settled `followUpMutationIds` / replica archive versions to avoid self-inflicted 409 conflicts;
 * degraded callers without SyncEngine fall back to chunked REST `batchTriage`.
 */
export async function executeBatchRestoreDocs(params: {
  readonly client: InkadeClient;
  readonly docs: readonly DocumentSummary[];
  readonly followUpMutationIds?: Readonly<Record<string, string>> | undefined;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly queryClient: QueryClient;
}): Promise<void> {
  const { client, docs, followUpMutationIds, syncCtx, queryClient } = params;
  if (docs.length === 0) return;
  const engine = syncCtx?.engine;
  if (engine) {
    const offline = isSyncOfflineNow(engine);
    await enqueueBatchTriageToOutbox({
      docs,
      resolveArchived: (doc) => doc.triage?.archived ?? false,
      mode: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore,
      followUpMutationIds,
      syncCtx,
      queryClient,
    });
    if (!offline) triggerSyncEngineAlignment(syncCtx);
    return;
  }
  for (const [archived, groupDocs] of groupDocsByOriginalArchived(docs)) {
    await runChunkedBatchTriage({
      client,
      docs: groupDocs,
      archived,
      queryClient,
    });
  }
}

export function notifyPartialBatchTriageUndo(params: {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly error: PartialBatchTriageError;
  readonly client: InkadeClient;
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly queryClient: QueryClient;
  readonly invalidateAllTriageQueries: (docId?: DocumentId) => void;
}): void {
  const { t, error, client, syncCtx, queryClient, invalidateAllTriageQueries } = params;
  if (error.committedDocs.length === 0) return;
  notifyWithUndo(
    t("inbox.batchTriagePartialFailed", { count: error.committedDocs.length }),
    async () => {
      await executeBatchRestoreDocs({
        client,
        docs: error.committedDocs,
        followUpMutationIds: error.followUpMutationIds,
        syncCtx,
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
  const queryClient = useQueryClient();

  return useInkadeMutation<BatchArchiveDocsResult, { readonly docs: readonly DocumentSummary[] }>(
    {
      mutationFn: (sdkClient, vars) =>
        executeBatchArchiveDocs({
          client: sdkClient,
          docs: vars.docs,
          syncCtx,
          queryClient,
        }),
    },
    {
      networkMode: "always",
      onSuccess: ({ archivedDocs, queuedOffline, followUpMutationIds }, _vars) => {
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
              followUpMutationIds,
              syncCtx,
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
