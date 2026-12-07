import type { AttachmentId, DocumentId, HighlightId, SyncEntityType, SyncMutationOp } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  ClientAliasMapping,
  DeadLetterRecord,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalPendingBlobStatus,
  OutboxEscapeBundle,
  OutboxMutationRecord,
  OutboxMutationStatus,
  OutboxTxContext,
  SqliteExecutor,
  SyncConflictDetail,
  SyncDiagnosticEntry,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
} from "../types.ts";
import { utf8Encode } from "../core/utf8.ts";
import { ensureSqliteSyncSchema } from "./schema.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runInSqliteTransaction } from "./tx.ts";

const DIAGNOSTICS_RING_CAPACITY = 50;
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

interface OutboxMutationRow {
  readonly mutation_id: string;
  readonly client_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly depends_on_json: string;
  readonly op_json: string;
  readonly status: OutboxMutationStatus;
  readonly retry_count: number;
  readonly next_retry_at: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly derived_from_mutation_id: string | null;
  readonly sent_content_snapshot: string | null;
  readonly last_error_code: string | null;
  readonly last_error_message: string | null;
  readonly conflict_detail_json: string | null;
}

interface DeadLetterRow {
  readonly mutation_id: string;
  readonly client_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly depends_on_json: string;
  readonly op_json: string;
  readonly error_code: string;
  readonly error_message: string;
  readonly failed_at: string;
  readonly retryable: number;
}

interface PendingBlobRow {
  readonly attachment_id: string;
  readonly document_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly bytes_blob: unknown;
  readonly status: LocalPendingBlobStatus;
  readonly created_at: string;
  readonly orphaned_at: string | null;
  readonly last_error: string | null;
}

interface DiagnosticRow {
  readonly id: string;
  readonly timestamp: string;
  readonly level: SyncDiagnosticLevel;
  readonly phase: SyncDiagnosticPhase;
  readonly message: string;
  readonly detail_json: string | null;
}

interface MergeReviewRow {
  readonly id: string;
  readonly document_id: string;
  readonly base_version: number;
  readonly merged_version: number;
  readonly base_content_markdown: string;
  readonly merged_content_markdown: string;
  readonly orphaned_highlight_ids_json: string;
  readonly merged_at: string;
  readonly dismissed: number;
}

interface AliasRow {
  readonly entity_type: SyncEntityType;
  readonly client_entity_id: string;
  readonly canonical_entity_id: string;
}

/**
 * Pure-JS RFC 4648 base64 encoder with zero `Buffer` or `btoa` dependency
 * (safe in Hermes / React Native and sandboxed runtimes).
 */
export function encodeUint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;
    const c0 = BASE64_ALPHABET[(triple >>> 18) & 0x3f] ?? "";
    const c1 = BASE64_ALPHABET[(triple >>> 12) & 0x3f] ?? "";
    const c2 = hasB1 ? (BASE64_ALPHABET[(triple >>> 6) & 0x3f] ?? "") : "=";
    const c3 = hasB2 ? (BASE64_ALPHABET[triple & 0x3f] ?? "") : "=";
    chunks.push(`${c0}${c1}${c2}${c3}`);
  }
  return chunks.join("");
}

function normalizeBlobBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) {
    return new Uint8Array(raw);
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (Array.isArray(raw)) {
    return new Uint8Array(raw.map((v) => Number(v) & 0xff));
  }
  if (typeof raw === "string") {
    return utf8Encode(raw);
  }
  return new Uint8Array(0);
}

function mapOutboxMutationRow(row: OutboxMutationRow): OutboxMutationRecord {
  const dependsOnParsed = parseJsonUnknown(row.depends_on_json);
  const dependsOn = Array.isArray(dependsOnParsed)
    ? dependsOnParsed.filter((v): v is string => typeof v === "string")
    : [];
  const op = parseJsonUnknown(row.op_json) as SyncMutationOp;
  const conflictDetail =
    row.conflict_detail_json !== null
      ? (parseJsonUnknown(row.conflict_detail_json) as SyncConflictDetail)
      : null;

  return {
    mutationId: row.mutation_id,
    clientId: row.client_id,
    clientSeq: Number(row.client_seq),
    partitionKey: row.partition_key,
    dependsOn,
    op,
    status: row.status,
    retryCount: Number(row.retry_count),
    nextRetryAt: Number(row.next_retry_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.derived_from_mutation_id !== null
      ? { derivedFromMutationId: row.derived_from_mutation_id }
      : {}),
    ...(row.sent_content_snapshot !== null
      ? { sentContentSnapshot: row.sent_content_snapshot }
      : {}),
    ...(row.last_error_code !== null ? { lastErrorCode: row.last_error_code } : {}),
    ...(row.last_error_message !== null ? { lastErrorMessage: row.last_error_message } : {}),
    ...(conflictDetail !== null ? { conflictDetail } : {}),
  };
}

function mapDeadLetterRow(row: DeadLetterRow): DeadLetterRecord {
  const dependsOnParsed = parseJsonUnknown(row.depends_on_json);
  const dependsOn = Array.isArray(dependsOnParsed)
    ? dependsOnParsed.filter((v): v is string => typeof v === "string")
    : [];
  const op = parseJsonUnknown(row.op_json) as SyncMutationOp;

  return {
    mutationId: row.mutation_id,
    clientId: row.client_id,
    clientSeq: Number(row.client_seq),
    partitionKey: row.partition_key,
    dependsOn,
    op,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    failedAt: row.failed_at,
    retryable: Boolean(row.retryable),
  };
}

function mapPendingBlobRow(row: PendingBlobRow): LocalPendingBlobRecord {
  return {
    attachmentId: row.attachment_id as AttachmentId,
    documentId: row.document_id !== null ? (row.document_id as DocumentId) : null,
    filename: row.filename,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    bytes: normalizeBlobBytes(row.bytes_blob),
    status: row.status,
    createdAt: row.created_at,
    orphanedAt: row.orphaned_at,
    ...(row.last_error !== null ? { lastError: row.last_error } : {}),
  };
}

function mapDiagnosticRow(row: DiagnosticRow): SyncDiagnosticEntry {
  const parsedDetail =
    row.detail_json !== null ? parseJsonUnknown(row.detail_json) : null;
  return {
    id: row.id,
    timestamp: row.timestamp,
    level: row.level,
    phase: row.phase,
    message: row.message,
    ...(isSqlitePlainRecord(parsedDetail) ? { detail: parsedDetail } : {}),
  };
}

function mapMergeReviewRow(row: MergeReviewRow): AutoMergeReviewRecord {
  const parsedIds = parseJsonUnknown(row.orphaned_highlight_ids_json);
  const orphanedHighlightIds = Array.isArray(parsedIds)
    ? parsedIds.filter((v): v is HighlightId => typeof v === "string")
    : [];
  return {
    id: row.id,
    documentId: row.document_id as DocumentId,
    baseVersion: Number(row.base_version),
    mergedVersion: Number(row.merged_version),
    baseContentMarkdown: row.base_content_markdown,
    mergedContentMarkdown: row.merged_content_markdown,
    orphanedHighlightIds,
    mergedAt: row.merged_at,
    dismissed: Boolean(row.dismissed),
  };
}

async function upsertOutboxMutationSql(
  executor: SqliteExecutor,
  record: OutboxMutationRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_outbox_mutations (
       mutation_id, client_id, client_seq, partition_key, depends_on_json, op_json,
       status, retry_count, next_retry_at, created_at, updated_at,
       derived_from_mutation_id, sent_content_snapshot, last_error_code,
       last_error_message, conflict_detail_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mutation_id) DO UPDATE SET
       client_id = excluded.client_id,
       client_seq = excluded.client_seq,
       partition_key = excluded.partition_key,
       depends_on_json = excluded.depends_on_json,
       op_json = excluded.op_json,
       status = excluded.status,
       retry_count = excluded.retry_count,
       next_retry_at = excluded.next_retry_at,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       derived_from_mutation_id = excluded.derived_from_mutation_id,
       sent_content_snapshot = excluded.sent_content_snapshot,
       last_error_code = excluded.last_error_code,
       last_error_message = excluded.last_error_message,
       conflict_detail_json = excluded.conflict_detail_json`,
    [
      record.mutationId,
      record.clientId,
      record.clientSeq,
      record.partitionKey,
      JSON.stringify(record.dependsOn),
      JSON.stringify(record.op),
      record.status,
      record.retryCount,
      record.nextRetryAt,
      record.createdAt,
      record.updatedAt,
      record.derivedFromMutationId ?? null,
      record.sentContentSnapshot ?? null,
      record.lastErrorCode ?? null,
      record.lastErrorMessage ?? null,
      record.conflictDetail ? JSON.stringify(record.conflictDetail) : null,
    ],
  );
}

async function upsertDeadLetterSql(
  executor: SqliteExecutor,
  record: DeadLetterRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_dead_letters (
       mutation_id, client_id, client_seq, partition_key, depends_on_json,
       op_json, error_code, error_message, failed_at, retryable
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mutation_id) DO UPDATE SET
       client_id = excluded.client_id,
       client_seq = excluded.client_seq,
       partition_key = excluded.partition_key,
       depends_on_json = excluded.depends_on_json,
       op_json = excluded.op_json,
       error_code = excluded.error_code,
       error_message = excluded.error_message,
       failed_at = excluded.failed_at,
       retryable = excluded.retryable`,
    [
      record.mutationId,
      record.clientId,
      record.clientSeq,
      record.partitionKey,
      JSON.stringify(record.dependsOn),
      JSON.stringify(record.op),
      record.errorCode,
      record.errorMessage,
      record.failedAt,
      record.retryable ? 1 : 0,
    ],
  );
}

async function upsertAliasSql(
  executor: SqliteExecutor,
  entityType: SyncEntityType,
  clientEntityId: string,
  canonicalEntityId: string,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_client_aliases (entity_type, client_entity_id, canonical_entity_id)
     VALUES (?, ?, ?)
     ON CONFLICT(entity_type, client_entity_id) DO UPDATE SET
       canonical_entity_id = excluded.canonical_entity_id`,
    [entityType, clientEntityId, canonicalEntityId],
  );
}

async function upsertMergeReviewSql(
  executor: SqliteExecutor,
  review: AutoMergeReviewRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_merge_reviews (
       id, document_id, base_version, merged_version, base_content_markdown,
       merged_content_markdown, orphaned_highlight_ids_json, merged_at, dismissed
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       document_id = excluded.document_id,
       base_version = excluded.base_version,
       merged_version = excluded.merged_version,
       base_content_markdown = excluded.base_content_markdown,
       merged_content_markdown = excluded.merged_content_markdown,
       orphaned_highlight_ids_json = excluded.orphaned_highlight_ids_json,
       merged_at = excluded.merged_at,
       dismissed = excluded.dismissed`,
    [
      review.id,
      review.documentId,
      review.baseVersion,
      review.mergedVersion,
      review.baseContentMarkdown,
      review.mergedContentMarkdown,
      JSON.stringify(review.orphanedHighlightIds),
      review.mergedAt,
      review.dismissed ? 1 : 0,
    ],
  );
}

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
      const statusList =
        typeof filter.status === "string" ? [filter.status] : filter.status;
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
      `SELECT mutation_id, client_id, client_seq, partition_key, depends_on_json, op_json,
              status, retry_count, next_retry_at, created_at, updated_at,
              derived_from_mutation_id, sent_content_snapshot, last_error_code,
              last_error_message, conflict_detail_json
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
      `SELECT mutation_id, client_id, client_seq, partition_key, depends_on_json, op_json,
              status, retry_count, next_retry_at, created_at, updated_at,
              derived_from_mutation_id, sent_content_snapshot, last_error_code,
              last_error_message, conflict_detail_json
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
        `SELECT mutation_id, client_id, client_seq, partition_key, depends_on_json, op_json,
                status, retry_count, next_retry_at, created_at, updated_at,
                derived_from_mutation_id, sent_content_snapshot, last_error_code,
                last_error_message, conflict_detail_json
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
            `SELECT mutation_id, client_id, client_seq, partition_key, depends_on_json, op_json,
                    status, retry_count, next_retry_at, created_at, updated_at,
                    derived_from_mutation_id, sent_content_snapshot, last_error_code,
                    last_error_message, conflict_detail_json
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
        putMergeReview: (review) => upsertMergeReviewSql(this.executor, review),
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
    await this.executor.run(
      `INSERT INTO local_pending_blobs (
         attachment_id, document_id, filename, mime_type, byte_size,
         sha256, bytes_blob, status, created_at, orphaned_at, last_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(attachment_id) DO UPDATE SET
         document_id = excluded.document_id,
         filename = excluded.filename,
         mime_type = excluded.mime_type,
         byte_size = excluded.byte_size,
         sha256 = excluded.sha256,
         bytes_blob = excluded.bytes_blob,
         status = excluded.status,
         created_at = excluded.created_at,
         orphaned_at = excluded.orphaned_at,
         last_error = excluded.last_error`,
      [
        blob.attachmentId,
        blob.documentId,
        blob.filename,
        blob.mimeType,
        blob.byteSize,
        blob.sha256,
        blob.bytes,
        blob.status,
        blob.createdAt,
        blob.orphanedAt,
        blob.lastError ?? null,
      ],
    );
  }

  async getPendingBlob(attachmentId: AttachmentId): Promise<LocalPendingBlobRecord | null> {
    await ensureSqliteSyncSchema(this.executor);
    const row = await this.executor.get<PendingBlobRow>(
      `SELECT attachment_id, document_id, filename, mime_type, byte_size,
              sha256, bytes_blob, status, created_at, orphaned_at, last_error
       FROM local_pending_blobs
       WHERE attachment_id = ?`,
      [attachmentId],
    );
    return row ? mapPendingBlobRow(row) : null;
  }

  async listPendingBlobs(): Promise<LocalPendingBlobRecord[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<PendingBlobRow>(
      `SELECT attachment_id, document_id, filename, mime_type, byte_size,
              sha256, bytes_blob, status, created_at, orphaned_at, last_error
       FROM local_pending_blobs
       ORDER BY created_at ASC, attachment_id ASC`,
    );
    return rows.map(mapPendingBlobRow);
  }

  async updatePendingBlob(
    attachmentId: AttachmentId,
    patch: Partial<LocalPendingBlobRecord>,
  ): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await runInSqliteTransaction(this.executor, async () => {
      const row = await this.executor.get<PendingBlobRow>(
        `SELECT attachment_id, document_id, filename, mime_type, byte_size,
                sha256, bytes_blob, status, created_at, orphaned_at, last_error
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
      await this.executor.run(
        `UPDATE local_pending_blobs
         SET document_id = ?, filename = ?, mime_type = ?, byte_size = ?,
             sha256 = ?, bytes_blob = ?, status = ?, created_at = ?,
             orphaned_at = ?, last_error = ?
         WHERE attachment_id = ?`,
        [
          next.documentId,
          next.filename,
          next.mimeType,
          next.byteSize,
          next.sha256,
          next.bytes,
          next.status,
          next.createdAt,
          next.orphanedAt,
          next.lastError ?? null,
          attachmentId,
        ],
      );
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
    await runInSqliteTransaction(this.executor, async () => {
      await this.executor.run(
        `INSERT INTO local_sync_diagnostics (id, timestamp, level, phase, message, detail_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          entry.id,
          entry.timestamp,
          entry.level,
          entry.phase,
          entry.message,
          entry.detail !== undefined ? JSON.stringify(entry.detail) : null,
        ],
      );
      await this.executor.run(
        `DELETE FROM local_sync_diagnostics
         WHERE seq NOT IN (
           SELECT seq FROM local_sync_diagnostics ORDER BY seq DESC LIMIT ?
         )`,
        [DIAGNOSTICS_RING_CAPACITY],
      );
    });
  }

  async listDiagnostics(): Promise<SyncDiagnosticEntry[]> {
    await ensureSqliteSyncSchema(this.executor);
    const rows = await this.executor.all<DiagnosticRow>(
      `SELECT id, timestamp, level, phase, message, detail_json
       FROM local_sync_diagnostics
       ORDER BY seq ASC`,
    );
    return rows.map(mapDiagnosticRow);
  }

  async putMergeReview(review: AutoMergeReviewRecord): Promise<void> {
    await ensureSqliteSyncSchema(this.executor);
    await upsertMergeReviewSql(this.executor, review);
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
    await this.executor.run(
      "UPDATE local_merge_reviews SET dismissed = 1 WHERE id = ?",
      [reviewId],
    );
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
    return runInSqliteTransaction(this.executor, async () => {
      const metaRow = await this.executor.get<{ readonly value_text: string }>(
        "SELECT value_text FROM local_outbox_meta WHERE key = 'client_seq'",
      );
      const maxSeqRow = await this.executor.get<{ readonly max_seq: number }>(
        `SELECT MAX(seq) AS max_seq FROM (
           SELECT COALESCE(MAX(client_seq), 0) AS seq FROM local_outbox_mutations
           UNION ALL
           SELECT COALESCE(MAX(client_seq), 0) AS seq FROM local_dead_letters
         )`,
      );
      const metaSeq = metaRow ? Number(metaRow.value_text) : 0;
      const safeMetaSeq = Number.isFinite(metaSeq) ? metaSeq : 0;
      const tableMaxSeq = Number(maxSeqRow?.max_seq ?? 0);
      const next = Math.max(safeMetaSeq, tableMaxSeq) + 1;

      await this.executor.run(
        `INSERT INTO local_outbox_meta (key, value_text)
         VALUES ('client_seq', ?)
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
        [String(next)],
      );
      return next;
    });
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
        base64: encodeUint8ArrayToBase64(blob.bytes),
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
