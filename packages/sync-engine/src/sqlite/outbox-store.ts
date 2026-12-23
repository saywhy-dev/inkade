import { asAttachmentId, type AttachmentId, type OpenEntityType } from "@inkade/core";
import { uint8ArrayToBase64 } from "../core/base64.ts";
import type {
  AutoMergeReviewRecord,
  AutoMergeReviewSummary,
  ClientAliasMapping,
  DeadLetterRecord,
  ExternalBlobStorage,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalPendingBlobSummary,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  RpcDedupRecord,
  SqliteExecutor,
  SyncDiagnosticEntry,
} from "../types/index.ts";
import {
  getRpcDedupPrunedBeforeMsSql,
  getRpcDedupRecordSql,
  pruneRpcDedupSql,
  putRpcDedupRecordSql,
} from "./outbox-dedup.ts";
import { appendDiagnosticSql, listDiagnosticsSql } from "./outbox-diagnostics.ts";
import {
  dismissMergeReviewInTx,
  listMergeReviewSummariesSql,
  listPendingBlobSummariesSql,
  pruneMergeReviewsInTx,
} from "./outbox-summaries.ts";
import {
  mapDeadLetterRow,
  mapMergeReviewRow,
  mapOutboxMutationRow,
  mapPendingBlobMetadataRow,
  mapPendingBlobRow,
  type AliasRow,
  type DeadLetterRow,
  type MergeReviewRow,
  type OutboxMutationRow,
  type PendingBlobMetadataRow,
  type PendingBlobRow,
} from "./outbox-mappers.ts";
import {
  nextClientSeqSql,
  SELECT_DEAD_LETTER_COLUMNS,
  SELECT_OUTBOX_MUTATION_COLUMNS,
  SELECT_PENDING_BLOB_COLUMNS,
  SELECT_PENDING_BLOB_METADATA_COLUMNS,
  updatePendingBlobMetadataSql,
  updatePendingBlobSql,
  upsertAliasSql,
  upsertDeadLetterSql,
  upsertMergeReviewSql,
  upsertOutboxMutationSql,
  upsertPendingBlobSql,
} from "./outbox-sql.ts";
import { ensureSqliteSyncSchema, runIncrementalVacuum } from "./schema.ts";
import { runInSqliteTransaction } from "./tx.ts";

export const DEFAULT_EXTERNAL_BLOB_SPILLOVER_BYTES = 1024 * 1024;
export const DEFAULT_INCREMENTAL_VACUUM_PAGES = 200;
const EMPTY_BLOB_BYTES = new Uint8Array(0);
let sidecarVersionSeq = 0;

export interface SqliteOutboxStoreOptions {
  readonly externalBlobStorage?: ExternalBlobStorage | undefined;
  readonly externalBlobSpilloverBytes?: number | undefined;
  readonly incrementalVacuumPagesAfterBlobCleanup?: number | undefined;
}

function createSqliteOutboxTxContext(executorTx: SqliteExecutor): OutboxTxContext {
  return {
    nextClientSeq: () => nextClientSeqSql(executorTx),
    getAllMutations: async () => {
      const rows = await executorTx.all<OutboxMutationRow>(
        `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS}
         FROM local_outbox_mutations
         ORDER BY client_seq ASC, created_at ASC, mutation_id ASC`,
      );
      return rows.map(mapOutboxMutationRow);
    },
    putMutation: (record) => upsertOutboxMutationSql(executorTx, record),
    deleteMutation: async (mutationId) => {
      await executorTx.run(
        "DELETE FROM local_outbox_mutations WHERE mutation_id = ?",
        [mutationId],
      );
    },
    deleteMutations: async (mutationIds) => {
      if (mutationIds.length === 0) return;
      const chunkSize = 500;
      for (let i = 0; i < mutationIds.length; i += chunkSize) {
        const chunk = mutationIds.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => "?").join(", ");
        await executorTx.run(
          `DELETE FROM local_outbox_mutations WHERE mutation_id IN (${placeholders})`,
          [...chunk],
        );
      }
    },
    putDeadLetter: (record) => upsertDeadLetterSql(executorTx, record),
    deleteDeadLetter: async (mutationId) => {
      await executorTx.run(
        "DELETE FROM local_dead_letters WHERE mutation_id = ?",
        [mutationId],
      );
    },
    putAlias: (entityType, clientEntityId, canonicalEntityId) =>
      upsertAliasSql(executorTx, entityType, clientEntityId, canonicalEntityId),
    putMergeReview: async (review) => {
      await upsertMergeReviewSql(executorTx, review);
      await pruneMergeReviewsInTx(executorTx, review.documentId);
    },
    getRpcDedup: (requestId) => getRpcDedupRecordSql(executorTx, requestId),
    putRpcDedup: (record) => putRpcDedupRecordSql(executorTx, record),
    getRpcDedupPrunedBeforeMs: () => getRpcDedupPrunedBeforeMsSql(executorTx),
  };
}

async function listClientAliasesSql(executor: SqliteExecutor): Promise<readonly ClientAliasMapping[]> {
  const rows = await executor.all<AliasRow>(
    `SELECT entity_type, client_entity_id, canonical_entity_id
     FROM local_client_aliases
     ORDER BY entity_type ASC, client_entity_id ASC`,
  );
  return rows.map((row) => ({
    entityType: row.entity_type,
    clientEntityId: row.client_entity_id,
    canonicalEntityId: row.canonical_entity_id,
  }));
}

/**
 * Transaction-scoped outbox adapter used when compaction runs inside an already-open
 * SQLite transaction (for example inside `runWithRpcDedup` on the Leader tab).
 */
export function createTxScopedOutboxStore(
  tx: SqliteExecutor,
): Pick<
  LocalOutboxStore,
  | "listAliases"
  | "nextClientSeq"
  | "runAtomicOutboxTx"
  | "getRpcDedup"
  | "putRpcDedup"
  | "getRpcDedupPrunedBeforeMs"
> {
  return {
    listAliases: () => listClientAliasesSql(tx),
    nextClientSeq: () => nextClientSeqSql(tx),
    runAtomicOutboxTx: <T>(fn: (outboxTx: OutboxTxContext) => Promise<T>): Promise<T> =>
      fn(createSqliteOutboxTxContext(tx)),
    getRpcDedup: (requestId) => getRpcDedupRecordSql(tx, requestId),
    putRpcDedup: (record) => putRpcDedupRecordSql(tx, record),
    getRpcDedupPrunedBeforeMs: () => getRpcDedupPrunedBeforeMsSql(tx),
  };
}

/**
 * Outbox Zone SQLite store implementing `LocalOutboxStore`.
 * Strictly isolated from Replica Zone tables so replica self-heal resets never drop
 * local mutations, dead letters, blobs, merge reviews, aliases, RPC dedup records, or diagnostics.
 */
export class SqliteOutboxStore implements LocalOutboxStore {
  readonly namespace: string;
  private readonly externalBlobStorage?: ExternalBlobStorage | undefined;
  private readonly externalBlobSpilloverBytes: number;
  private readonly incrementalVacuumPagesAfterBlobCleanup: number;
  private inFlightBlobStageCount = 0;

  constructor(
    private readonly executor: SqliteExecutor,
    namespace = "default",
    options?: SqliteOutboxStoreOptions,
  ) {
    this.namespace = namespace;
    this.externalBlobStorage = options?.externalBlobStorage;
    this.externalBlobSpilloverBytes =
      options?.externalBlobSpilloverBytes ?? DEFAULT_EXTERNAL_BLOB_SPILLOVER_BYTES;
    this.incrementalVacuumPagesAfterBlobCleanup =
      options?.incrementalVacuumPagesAfterBlobCleanup ?? DEFAULT_INCREMENTAL_VACUUM_PAGES;
  }

  private async stageBlobBytes(
    attachmentId: AttachmentId,
    bytes: Uint8Array,
    previousRef: string | null = null,
  ): Promise<{ readonly storedBytes: Uint8Array; readonly blobStorageRef: string | null }> {
    if (this.externalBlobStorage && bytes.byteLength > this.externalBlobSpilloverBytes) {
      const storageKey = previousRef
        ? asAttachmentId(`${attachmentId}__v${++sidecarVersionSeq}_${Date.now().toString(36)}`)
        : attachmentId;
      const blobStorageRef = await this.externalBlobStorage.put(
        this.namespace,
        storageKey,
        bytes,
      );
      return { storedBytes: EMPTY_BLOB_BYTES, blobStorageRef };
    }
    return { storedBytes: bytes, blobStorageRef: null };
  }

  private async hydratePendingBlobRow(row: PendingBlobRow): Promise<LocalPendingBlobRecord> {
    const ref = row.blob_storage_ref;
    if (ref !== null && ref !== undefined && ref.length > 0) {
      if (!this.externalBlobStorage) {
        throw new Error(
          `Cannot hydrate spilled pending blob "${row.attachment_id}" (ref="${ref}"): ExternalBlobStorage is not configured`,
        );
      }
      const bytes = await this.externalBlobStorage.get(ref);
      if (bytes.byteLength === 0 && Number(row.byte_size) > 0) {
        throw new Error(
          `External blob storage returned empty payload for non-empty pending blob "${row.attachment_id}" (ref="${ref}", expected ${row.byte_size} bytes)`,
        );
      }
      return {
        ...mapPendingBlobMetadataRow({
          attachment_id: row.attachment_id,
          document_id: row.document_id,
          filename: row.filename,
          mime_type: row.mime_type,
          byte_size: row.byte_size,
          sha256: row.sha256,
          status: row.status,
          created_at: row.created_at,
          orphaned_at: row.orphaned_at,
          last_error: row.last_error,
          blob_storage_ref: ref,
        }),
        bytes,
      };
    }
    return mapPendingBlobRow(row);
  }

  async enqueue(record: OutboxMutationRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await upsertOutboxMutationSql(this.executor, record);
  }

  async listMutations(filter?: {
    readonly status?: OutboxMutationStatus | readonly OutboxMutationStatus[] | undefined;
    readonly partitionKey?: string | undefined;
  }): Promise<OutboxMutationRecord[]> {
    await ensureSqliteSyncSchema(this.executor);

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter?.status !== undefined) {
      const statusList = typeof filter.status === "string" ? [filter.status] : filter.status;
      if (statusList.length === 0) {
        return [];
      }
      const placeholders = statusList.map(() => "?").join(", ");
      clauses.push(`status IN (${placeholders})`);
      params.push(...statusList);
    }

    if (filter?.partitionKey !== undefined) {
      clauses.push("partition_key = ?");
      params.push(filter.partitionKey);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await this.executor.all<OutboxMutationRow>(
      `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS}
       FROM local_outbox_mutations
       ${whereSql}
       ORDER BY client_seq ASC, created_at ASC, mutation_id ASC`,
      params,
    );
    return rows.map(mapOutboxMutationRow);
  }

  async getMutation(mutationId: string): Promise<OutboxMutationRecord | null> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<OutboxMutationRow>(
      `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS}
       FROM local_outbox_mutations
       WHERE mutation_id = ?`,
      [mutationId],
    );
    return row ? mapOutboxMutationRow(row) : null;
  }

  async updateMutation(
    mutationId: string,
    updater: (prev: OutboxMutationRecord) => OutboxMutationRecord,
  ): Promise<OutboxMutationRecord | null> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, async (tx) => {
      const row = await tx.get<OutboxMutationRow>(
        `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS}
         FROM local_outbox_mutations
         WHERE mutation_id = ?`,
        [mutationId],
      );
      if (!row) return null;
      const next = updater(mapOutboxMutationRow(row));
      await upsertOutboxMutationSql(tx, next);
      return next;
    });
  }

  async runAtomicOutboxTx<T>(fn: (tx: OutboxTxContext) => Promise<T>): Promise<T> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, (executorTx) =>
      fn(createSqliteOutboxTxContext(executorTx)),
    );
  }

  async listDeadLetters(): Promise<DeadLetterRecord[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<DeadLetterRow>(
      `SELECT ${SELECT_DEAD_LETTER_COLUMNS}
       FROM local_dead_letters
       ORDER BY client_seq ASC, failed_at ASC`,
    );
    return rows.map(mapDeadLetterRow);
  }

  async putDeadLetter(record: DeadLetterRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await upsertDeadLetterSql(this.executor, record);
  }

  async deleteDeadLetter(mutationId: string): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await this.executor.run("DELETE FROM local_dead_letters WHERE mutation_id = ?", [mutationId]);
  }

  async putPendingBlob(blob: LocalPendingBlobRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    this.inFlightBlobStageCount += 1;
    let previousRef: string | null = null;
    let blobStorageRef: string | null = null;
    try {
      const preRow = await this.executor.get<{ readonly blob_storage_ref: string | null }>(
        "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ?",
        [blob.attachmentId],
      );
      const staged = await this.stageBlobBytes(
        blob.attachmentId,
        blob.bytes,
        preRow?.blob_storage_ref ?? null,
      );
      blobStorageRef = staged.blobStorageRef;
      await runInSqliteTransaction(this.executor, async (tx) => {
        const prev = await tx.get<{ readonly blob_storage_ref: string | null }>(
          "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ?",
          [blob.attachmentId],
        );
        previousRef = prev?.blob_storage_ref ?? null;
        await upsertPendingBlobSql(
          tx,
          {
            ...blob,
            bytes: staged.storedBytes,
          },
          blobStorageRef,
        );
      });
    } catch (err) {
      if (blobStorageRef && blobStorageRef !== previousRef && this.externalBlobStorage) {
        await this.externalBlobStorage.delete(blobStorageRef).catch((cleanupErr) => {
          console.warn("[sync-engine] Failed to clean up external blob after put error:", cleanupErr);
        });
      }
      throw err;
    } finally {
      this.inFlightBlobStageCount -= 1;
    }
    if (previousRef && previousRef !== blobStorageRef && this.externalBlobStorage) {
      await this.externalBlobStorage.delete(previousRef);
    }
  }

  async getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<PendingBlobRow>(
      `SELECT ${SELECT_PENDING_BLOB_COLUMNS}
       FROM local_pending_blobs
       WHERE attachment_id = ?`,
      [attachmentId],
    );
    return row ? this.hydratePendingBlobRow(row) : null;
  }

  async listPendingBlobs(): Promise<LocalPendingBlobRecord[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<PendingBlobRow>(
      `SELECT ${SELECT_PENDING_BLOB_COLUMNS}
       FROM local_pending_blobs
       ORDER BY created_at ASC, attachment_id ASC`,
    );
    const result: LocalPendingBlobRecord[] = [];
    for (const row of rows) {
      result.push(await this.hydratePendingBlobRow(row));
    }
    return result;
  }

  async listPendingBlobSummaries(): Promise<LocalPendingBlobSummary[]> {
    await ensureSqliteSyncSchema(this.executor);
    return listPendingBlobSummariesSql(this.executor);
  }

  async updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    if (patch.bytes === undefined) {
      await runInSqliteTransaction(this.executor, async (tx) => {
        const row = await tx.get<PendingBlobMetadataRow>(
          `SELECT ${SELECT_PENDING_BLOB_METADATA_COLUMNS}
           FROM local_pending_blobs
           WHERE attachment_id = ?`,
          [attachmentId],
        );
        if (!row) return;
        const existingMeta = mapPendingBlobMetadataRow(row);
        const nextMeta: Omit<LocalPendingBlobRecord, "bytes"> = {
          ...existingMeta,
          ...patch,
          attachmentId: existingMeta.attachmentId,
        };
        await updatePendingBlobMetadataSql(tx, attachmentId, nextMeta);
      });
      return;
    }

    const nextBytes = patch.bytes;
    this.inFlightBlobStageCount += 1;
    let previousRef: string | null = null;
    let blobStorageRef: string | null = null;
    let updated = false;
    try {
      const preRow = await this.executor.get<{ readonly blob_storage_ref: string | null }>(
        "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ?",
        [attachmentId],
      );
      if (!preRow) return;
      const staged = await this.stageBlobBytes(
        attachmentId,
        nextBytes,
        preRow.blob_storage_ref,
      );
      blobStorageRef = staged.blobStorageRef;
      await runInSqliteTransaction(this.executor, async (tx) => {
        const row = await tx.get<PendingBlobMetadataRow>(
          `SELECT ${SELECT_PENDING_BLOB_METADATA_COLUMNS}
           FROM local_pending_blobs
           WHERE attachment_id = ?`,
          [attachmentId],
        );
        if (!row) return;
        previousRef = row.blob_storage_ref;
        const existingMeta = mapPendingBlobMetadataRow(row);
        const nextRecord: LocalPendingBlobRecord = {
          ...existingMeta,
          ...patch,
          byteSize: patch.byteSize ?? nextBytes.byteLength,
          attachmentId: existingMeta.attachmentId,
          bytes: staged.storedBytes,
        };
        await updatePendingBlobSql(tx, attachmentId, nextRecord, blobStorageRef);
        updated = true;
      });
    } catch (err) {
      if (blobStorageRef && blobStorageRef !== previousRef && this.externalBlobStorage) {
        await this.externalBlobStorage.delete(blobStorageRef).catch((cleanupErr) => {
          console.warn(
            "[sync-engine] Failed to clean up external blob after update error:",
            cleanupErr,
          );
        });
      }
      throw err;
    } finally {
      this.inFlightBlobStageCount -= 1;
    }
    if (!updated && blobStorageRef && this.externalBlobStorage) {
      await this.externalBlobStorage.delete(blobStorageRef);
      return;
    }
    if (previousRef && previousRef !== blobStorageRef && this.externalBlobStorage) {
      await this.externalBlobStorage.delete(previousRef);
    }
  }

  async deletePendingBlob(attachmentId: AttachmentId): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    const deleted = await runInSqliteTransaction(this.executor, async (tx) => {
      const existing = await tx.get<{ readonly blob_storage_ref: string | null }>(
        "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = ?",
        [attachmentId],
      );
      if (!existing) return { existed: false, blobStorageRef: null };
      await tx.run("DELETE FROM local_pending_blobs WHERE attachment_id = ?", [attachmentId]);
      return { existed: true, blobStorageRef: existing.blob_storage_ref };
    });
    if (!deleted.existed) return;
    if (deleted.blobStorageRef && this.externalBlobStorage) {
      await this.externalBlobStorage.delete(deleted.blobStorageRef);
    }
    if (this.incrementalVacuumPagesAfterBlobCleanup > 0) {
      await runIncrementalVacuum(this.executor, this.incrementalVacuumPagesAfterBlobCleanup);
    }
  }

  async listActiveBlobStorageRefs(): Promise<ReadonlySet<string>> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<{ readonly blob_storage_ref: string }>(
      "SELECT blob_storage_ref FROM local_pending_blobs WHERE blob_storage_ref IS NOT NULL",
    );
    return new Set(rows.map((row) => row.blob_storage_ref));
  }

  hasInFlightBlobStaging(): boolean {
    return this.inFlightBlobStageCount > 0;
  }

  async appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, (tx) => appendDiagnosticSql(tx, entry));
  }

  async listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    await ensureSqliteSyncSchema(this.executor);
    return listDiagnosticsSql(this.executor);
  }

  async putMergeReview(review: AutoMergeReviewRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      await upsertMergeReviewSql(tx, review);
      await pruneMergeReviewsInTx(tx, review.documentId);
    });
  }

  async listMergeReviewSummaries(): Promise<AutoMergeReviewSummary[]> {
    await ensureSqliteSyncSchema(this.executor);
    return listMergeReviewSummariesSql(this.executor);
  }

  async listMergeReviews(): Promise<AutoMergeReviewRecord[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<MergeReviewRow>(
      `SELECT id, document_id, base_version, merged_version, base_content_markdown,
              merged_content_markdown, orphaned_comment_ids_json, merged_at, dismissed
       FROM local_merge_reviews
       ORDER BY merged_at ASC, id ASC`,
    );
    return rows.map(mapMergeReviewRow);
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, (tx) => dismissMergeReviewInTx(tx, reviewId));
  }

  async putAlias(
    entityType: OpenEntityType,
    clientEntityId: string,
    canonicalEntityId: string,
  ): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await upsertAliasSql(this.executor, entityType, clientEntityId, canonicalEntityId);
  }

  async listAliases(): Promise<readonly ClientAliasMapping[]> {
    await ensureSqliteSyncSchema(this.executor);
    return listClientAliasesSql(this.executor);
  }

  async nextClientSeq(): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, (tx) => nextClientSeqSql(tx));
  }

  async getPendingCount(): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<{ readonly cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM local_outbox_mutations",
    );
    return Number(row?.cnt ?? 0);
  }

  async exportEscapeBundle(): Promise<OutboxEscapeBundle> {
    await ensureSqliteSyncSchema(this.executor);
    const [mutations, deadLetters, blobs] = await Promise.all([
      this.listMutations(),
      this.listDeadLetters(),
      this.listPendingBlobs(),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      namespace: this.namespace,
      mutations,
      deadLetters,
      pendingBlobs: blobs.map((blob) => ({
        attachmentId: blob.attachmentId,
        documentId: blob.documentId,
        filename: blob.filename,
        mimeType: blob.mimeType,
        byteSize: blob.byteSize,
        sha256: blob.sha256,
        status: blob.status,
        createdAt: blob.createdAt,
        orphanedAt: blob.orphanedAt,
        ...(blob.lastError !== undefined ? { lastError: blob.lastError } : {}),
        base64: uint8ArrayToBase64(blob.bytes),
      })),
    };
  }

  async getRpcDedup(requestId: string): Promise<RpcDedupRecord | null> {
    await ensureSqliteSyncSchema(this.executor);
    return getRpcDedupRecordSql(this.executor, requestId);
  }

  async putRpcDedup(record: RpcDedupRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await putRpcDedupRecordSql(this.executor, record);
  }

  async getRpcDedupPrunedBeforeMs(): Promise<number | null> {
    await ensureSqliteSyncSchema(this.executor);
    return getRpcDedupPrunedBeforeMsSql(this.executor);
  }

  async pruneRpcDedup(cutoffMs: number): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return pruneRpcDedupSql(this.executor, cutoffMs);
  }

  async clearAll(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async (tx) => {
      await tx.run("DELETE FROM local_outbox_mutations");
      await tx.run("DELETE FROM local_dead_letters");
      await tx.run("DELETE FROM local_pending_blobs");
      await tx.run("DELETE FROM local_sync_diagnostics");
      await tx.run("DELETE FROM local_merge_reviews");
      await tx.run("DELETE FROM local_client_aliases");
      await tx.run("DELETE FROM local_outbox_meta");
      await tx.run("DELETE FROM local_rpc_dedup");
    });
    if (this.externalBlobStorage) {
      await this.externalBlobStorage.clearNamespace(this.namespace);
    }
    if (this.incrementalVacuumPagesAfterBlobCleanup > 0) {
      await runIncrementalVacuum(this.executor, this.incrementalVacuumPagesAfterBlobCleanup);
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
