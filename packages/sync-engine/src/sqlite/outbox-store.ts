import type { AttachmentId, SyncEntityType } from "@inkade/core";
import { uint8ArrayToBase64 } from "../core/base64.ts";
import type {
  AutoMergeReviewRecord,
  AutoMergeReviewSummary,
  ClientAliasMapping,
  DeadLetterRecord,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalPendingBlobSummary,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  SqliteExecutor,
  SyncDiagnosticEntry,
} from "../types/index.ts";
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
  mapPendingBlobRow,
  type AliasRow,
  type DeadLetterRow,
  type MergeReviewRow,
  type OutboxMutationRow,
  type PendingBlobRow,
} from "./outbox-mappers.ts";
import {
  nextClientSeqSql,
  SELECT_OUTBOX_MUTATION_COLUMNS,
  SELECT_PENDING_BLOB_COLUMNS,
  updatePendingBlobSql,
  upsertAliasSql,
  upsertDeadLetterSql,
  upsertMergeReviewSql,
  upsertOutboxMutationSql,
  upsertPendingBlobSql,
} from "./outbox-sql.ts";
import { ensureSqliteSyncSchema } from "./schema.ts";
import { runInSqliteTransaction } from "./tx.ts";

/**
 * Outbox Zone SQLite store implementing `LocalOutboxStore`.
 * Strictly isolated from Replica Zone tables so replica self-heal resets never drop
 * local mutations, dead letters, blobs, merge reviews, aliases, or diagnostics.
 */
export class SqliteOutboxStore implements LocalOutboxStore {
  readonly namespace: string;

  constructor(
    private readonly executor: SqliteExecutor,
    namespace = "default",
  ) {
    this.namespace = namespace;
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
    return runInSqliteTransaction(this.executor, async () => {
      const row = await this.executor.get<OutboxMutationRow>(
        `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS}
         FROM local_outbox_mutations
         WHERE mutation_id = ?`,
        [mutationId],
      );
      if (!row) return null;
      const next = updater(mapOutboxMutationRow(row));
      await upsertOutboxMutationSql(this.executor, next);
      return next;
    });
  }

  async runAtomicOutboxTx<T>(fn: (tx: OutboxTxContext) => Promise<T>): Promise<T> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, () => {
      const tx: OutboxTxContext = {
        getAllMutations: async () => {
          const rows = await this.executor.all<OutboxMutationRow>(
            `SELECT ${SELECT_OUTBOX_MUTATION_COLUMNS}
             FROM local_outbox_mutations
             ORDER BY client_seq ASC, created_at ASC, mutation_id ASC`,
          );
          return rows.map(mapOutboxMutationRow);
        },
        putMutation: (record) => upsertOutboxMutationSql(this.executor, record),
        deleteMutation: async (mutationId) => {
          await this.executor.run(
            "DELETE FROM local_outbox_mutations WHERE mutation_id = ?",
            [mutationId],
          );
        },
        putDeadLetter: (record) => upsertDeadLetterSql(this.executor, record),
        deleteDeadLetter: async (mutationId) => {
          await this.executor.run(
            "DELETE FROM local_dead_letters WHERE mutation_id = ?",
            [mutationId],
          );
        },
        putAlias: (entityType, clientEntityId, canonicalEntityId) =>
          upsertAliasSql(this.executor, entityType, clientEntityId, canonicalEntityId),
        putMergeReview: async (review) => {
          await upsertMergeReviewSql(this.executor, review);
          await pruneMergeReviewsInTx(this.executor, review.documentId);
        },
      };
      return fn(tx);
    });
  }

  async listDeadLetters(): Promise<DeadLetterRecord[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<DeadLetterRow>(
      `SELECT mutation_id, client_id, client_seq, partition_key, depends_on_json,
              op_json, error_code, error_message, failed_at, retryable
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
    await upsertPendingBlobSql(this.executor, blob);
  }

  async getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<PendingBlobRow>(
      `SELECT ${SELECT_PENDING_BLOB_COLUMNS}
       FROM local_pending_blobs
       WHERE attachment_id = ?`,
      [attachmentId],
    );
    return row ? mapPendingBlobRow(row) : null;
  }

  async listPendingBlobs(): Promise<LocalPendingBlobRecord[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<PendingBlobRow>(
      `SELECT ${SELECT_PENDING_BLOB_COLUMNS}
       FROM local_pending_blobs
       ORDER BY created_at ASC, attachment_id ASC`,
    );
    return rows.map(mapPendingBlobRow);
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
    await runInSqliteTransaction(this.executor, async () => {
      const row = await this.executor.get<PendingBlobRow>(
        `SELECT ${SELECT_PENDING_BLOB_COLUMNS}
         FROM local_pending_blobs
         WHERE attachment_id = ?`,
        [attachmentId],
      );
      if (!row) return;
      const existing = mapPendingBlobRow(row);
      const next: LocalPendingBlobRecord = {
        ...existing,
        ...patch,
        attachmentId: existing.attachmentId,
      };
      await updatePendingBlobSql(this.executor, attachmentId, next);
    });
  }

  async deletePendingBlob(attachmentId: AttachmentId): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await this.executor.run(
      "DELETE FROM local_pending_blobs WHERE attachment_id = ?",
      [attachmentId],
    );
  }

  async appendDiagnostic(entry: SyncDiagnosticEntry): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, () => appendDiagnosticSql(this.executor, entry));
  }

  async listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    await ensureSqliteSyncSchema(this.executor);
    return listDiagnosticsSql(this.executor);
  }

  async putMergeReview(review: AutoMergeReviewRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async () => {
      await upsertMergeReviewSql(this.executor, review);
      await pruneMergeReviewsInTx(this.executor, review.documentId);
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
              merged_content_markdown, orphaned_highlight_ids_json, merged_at, dismissed
       FROM local_merge_reviews
       ORDER BY merged_at ASC, id ASC`,
    );
    return rows.map(mapMergeReviewRow);
  }

  async dismissMergeReview(reviewId: string): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, () => dismissMergeReviewInTx(this.executor, reviewId));
  }

  async putAlias(
    entityType: SyncEntityType,
    clientEntityId: string,
    canonicalEntityId: string,
  ): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await upsertAliasSql(this.executor, entityType, clientEntityId, canonicalEntityId);
  }

  async listAliases(): Promise<readonly ClientAliasMapping[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<AliasRow>(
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

  async nextClientSeq(): Promise<number> {
    await ensureSqliteSyncSchema(this.executor);
    return runInSqliteTransaction(this.executor, () => nextClientSeqSql(this.executor));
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

  async clearAll(): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async () => {
      await this.executor.run("DELETE FROM local_outbox_mutations");
      await this.executor.run("DELETE FROM local_dead_letters");
      await this.executor.run("DELETE FROM local_pending_blobs");
      await this.executor.run("DELETE FROM local_sync_diagnostics");
      await this.executor.run("DELETE FROM local_merge_reviews");
      await this.executor.run("DELETE FROM local_client_aliases");
      await this.executor.run("DELETE FROM local_outbox_meta");
    });
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
