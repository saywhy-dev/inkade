import type { AttachmentId, OpenEntityType } from "@inkade/core";
import type {
  AutoMergeReviewRecord,
  DeadLetterRecord,
  LocalPendingBlobRecord,
  OutboxMutationRecord,
  SqliteExecutor,
} from "../types/index.ts";

export const SELECT_OUTBOX_MUTATION_COLUMNS = `mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json,
              status, retry_count, next_retry_at, created_at, updated_at,
              derived_from_mutation_id, sent_content_snapshot, last_error_code,
              last_error_message, conflict_detail_json`;

export const SELECT_PENDING_BLOB_COLUMNS = `attachment_id, document_id, filename, mime_type, byte_size,
              sha256, bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref`;

export const SELECT_PENDING_BLOB_METADATA_COLUMNS = `attachment_id, document_id, filename, mime_type, byte_size,
              sha256, status, created_at, orphaned_at, last_error, blob_storage_ref`;

export const SELECT_DEAD_LETTER_COLUMNS = `mutation_id, client_id, client_seq, partition_key, group_id,
              depends_on_json, derived_from_mutation_id, op_json, error_code, error_message,
              failed_at, retryable`;

export async function upsertOutboxMutationSql(
  executor: SqliteExecutor,
  record: OutboxMutationRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_outbox_mutations (
       mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json, op_json,
       status, retry_count, next_retry_at, created_at, updated_at,
       derived_from_mutation_id, sent_content_snapshot, last_error_code,
       last_error_message, conflict_detail_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mutation_id) DO UPDATE SET
       client_id = excluded.client_id,
       client_seq = excluded.client_seq,
       partition_key = excluded.partition_key,
       group_id = excluded.group_id,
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
      record.groupId ?? null,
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

export async function upsertDeadLetterSql(
  executor: SqliteExecutor,
  record: DeadLetterRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_dead_letters (
       mutation_id, client_id, client_seq, partition_key, group_id, depends_on_json,
       derived_from_mutation_id, op_json, error_code, error_message, failed_at, retryable
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mutation_id) DO UPDATE SET
       client_id = excluded.client_id,
       client_seq = excluded.client_seq,
       partition_key = excluded.partition_key,
       group_id = excluded.group_id,
       depends_on_json = excluded.depends_on_json,
       derived_from_mutation_id = excluded.derived_from_mutation_id,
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
      record.groupId ?? null,
      JSON.stringify(record.dependsOn),
      record.derivedFromMutationId ?? null,
      JSON.stringify(record.op),
      record.errorCode,
      record.errorMessage,
      record.failedAt,
      record.retryable ? 1 : 0,
    ],
  );
}

export async function upsertAliasSql(
  executor: SqliteExecutor,
  entityType: OpenEntityType,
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

export async function upsertMergeReviewSql(
  executor: SqliteExecutor,
  review: AutoMergeReviewRecord,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_merge_reviews (
       id, document_id, base_version, merged_version, base_content_markdown,
       merged_content_markdown, orphaned_comment_ids_json, merged_at, dismissed
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       document_id = excluded.document_id,
       base_version = excluded.base_version,
       merged_version = excluded.merged_version,
       base_content_markdown = excluded.base_content_markdown,
       merged_content_markdown = excluded.merged_content_markdown,
       orphaned_comment_ids_json = excluded.orphaned_comment_ids_json,
       merged_at = excluded.merged_at,
       dismissed = excluded.dismissed`,
    [
      review.id,
      review.documentId,
      review.baseVersion,
      review.mergedVersion,
      review.baseContentMarkdown,
      review.mergedContentMarkdown,
      JSON.stringify(review.orphanedCommentIds),
      review.mergedAt,
      review.dismissed ? 1 : 0,
    ],
  );
}

export async function upsertPendingBlobSql(
  executor: SqliteExecutor,
  blob: LocalPendingBlobRecord,
  blobStorageRef: string | null = null,
): Promise<void> {
  await executor.run(
    `INSERT INTO local_pending_blobs (
       attachment_id, document_id, filename, mime_type, byte_size,
       sha256, bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
       last_error = excluded.last_error,
       blob_storage_ref = excluded.blob_storage_ref`,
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
      blobStorageRef,
    ],
  );
}

export async function updatePendingBlobMetadataSql(
  executor: SqliteExecutor,
  attachmentId: AttachmentId,
  next: Omit<LocalPendingBlobRecord, "bytes">,
): Promise<void> {
  await executor.run(
    `UPDATE local_pending_blobs
     SET document_id = ?, filename = ?, mime_type = ?, byte_size = ?,
         sha256 = ?, status = ?, created_at = ?, orphaned_at = ?, last_error = ?
     WHERE attachment_id = ?`,
    [
      next.documentId,
      next.filename,
      next.mimeType,
      next.byteSize,
      next.sha256,
      next.status,
      next.createdAt,
      next.orphanedAt,
      next.lastError ?? null,
      attachmentId,
    ],
  );
}

export async function updatePendingBlobSql(
  executor: SqliteExecutor,
  attachmentId: AttachmentId,
  next: LocalPendingBlobRecord,
  blobStorageRef: string | null = null,
): Promise<void> {
  await executor.run(
    `UPDATE local_pending_blobs
     SET document_id = ?, filename = ?, mime_type = ?, byte_size = ?,
         sha256 = ?, bytes_blob = ?, status = ?, created_at = ?,
         orphaned_at = ?, last_error = ?, blob_storage_ref = ?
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
      blobStorageRef,
      attachmentId,
    ],
  );
}

export async function nextClientSeqSql(executor: SqliteExecutor): Promise<number> {
  const metaRow = await executor.get<{ readonly value_text: string }>(
    "SELECT value_text FROM local_outbox_meta WHERE key = 'client_seq'",
  );
  const maxSeqRow = await executor.get<{ readonly max_seq: number }>(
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

  await executor.run(
    `INSERT INTO local_outbox_meta (key, value_text)
     VALUES ('client_seq', ?)
     ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
    [String(next)],
  );
  return next;
}

