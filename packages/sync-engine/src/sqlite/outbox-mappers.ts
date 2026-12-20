import {
  encodeUtf8,
  type AttachmentId,
  type DocumentId,
  type EntityCommentId,
  type OpenEntityType,
} from "@inkade/core";
import {
  parseOutboxOpEnvelope,
  parseSyncConflictDetailShape,
} from "../core/local-codecs.ts";
import type {
  AutoMergeReviewRecord,
  DeadLetterRecord,
  LocalPendingBlobRecord,
  LocalPendingBlobStatus,
  OutboxMutationRecord,
  OutboxMutationStatus,
  SyncDiagnosticEntry,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
} from "../types/index.ts";
import { isSqlitePlainRecord, parseJsonUnknown } from "./tx.ts";

export interface OutboxMutationRow {
  readonly mutation_id: string;
  readonly client_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly group_id: string | null;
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

export interface DeadLetterRow {
  readonly mutation_id: string;
  readonly client_id: string;
  readonly client_seq: number;
  readonly partition_key: string;
  readonly group_id: string | null;
  readonly depends_on_json: string;
  readonly derived_from_mutation_id: string | null;
  readonly op_json: string;
  readonly error_code: string;
  readonly error_message: string;
  readonly failed_at: string;
  readonly retryable: number;
}

export interface PendingBlobRow {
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
  readonly blob_storage_ref?: string | null | undefined;
}

export interface PendingBlobMetadataRow {
  readonly attachment_id: string;
  readonly document_id: string | null;
  readonly filename: string;
  readonly mime_type: string;
  readonly byte_size: number;
  readonly sha256: string;
  readonly status: LocalPendingBlobStatus;
  readonly created_at: string;
  readonly orphaned_at: string | null;
  readonly last_error: string | null;
  readonly blob_storage_ref: string | null;
}

export interface DiagnosticRow {
  readonly id: string;
  readonly timestamp: string;
  readonly level: SyncDiagnosticLevel;
  readonly phase: SyncDiagnosticPhase;
  readonly message: string;
  readonly detail_json: string | null;
}

export interface MergeReviewRow {
  readonly id: string;
  readonly document_id: string;
  readonly base_version: number;
  readonly merged_version: number;
  readonly base_content_markdown: string;
  readonly merged_content_markdown: string;
  readonly orphaned_comment_ids_json: string;
  readonly merged_at: string;
  readonly dismissed: number;
}

export interface AliasRow {
  readonly entity_type: OpenEntityType;
  readonly client_entity_id: string;
  readonly canonical_entity_id: string;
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
    return encodeUtf8(raw);
  }
  return new Uint8Array(0);
}

function parseRequiredJsonColumn(
  rawJson: string,
  rowKind: "outbox mutation" | "dead letter",
  mutationId: string,
  columnName: "op_json" | "conflict_detail_json",
): unknown {
  try {
    return parseJsonUnknown(rawJson);
  } catch (err) {
    throw new Error(
      `Corrupt ${rowKind} "${mutationId}" ${columnName}: invalid JSON (${err instanceof Error ? err.message : String(err)})`,
      { cause: err },
    );
  }
}

export function mapOutboxMutationRow(row: OutboxMutationRow): OutboxMutationRecord {
  const dependsOnParsed = parseJsonUnknown(row.depends_on_json);
  const dependsOn = Array.isArray(dependsOnParsed)
    ? dependsOnParsed.filter((v): v is string => typeof v === "string")
    : [];
  const op = parseOutboxOpEnvelope(
    parseRequiredJsonColumn(row.op_json, "outbox mutation", row.mutation_id, "op_json"),
  );
  if (!op) {
    throw new Error(
      `Corrupt outbox mutation "${row.mutation_id}" op_json: expected object with non-empty "op" or legacy "kind"`,
    );
  }
  const conflictDetail =
    row.conflict_detail_json !== null
      ? parseSyncConflictDetailShape(
          parseRequiredJsonColumn(
            row.conflict_detail_json,
            "outbox mutation",
            row.mutation_id,
            "conflict_detail_json",
          ),
        )
      : null;
  if (row.conflict_detail_json !== null && !conflictDetail) {
    throw new Error(
      `Corrupt outbox mutation "${row.mutation_id}" conflict_detail_json: invalid conflict detail shape`,
    );
  }

  return {
    mutationId: row.mutation_id,
    clientId: row.client_id,
    clientSeq: Number(row.client_seq),
    partitionKey: row.partition_key,
    ...(row.group_id !== null ? { groupId: row.group_id } : {}),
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

export function mapDeadLetterRow(row: DeadLetterRow): DeadLetterRecord {
  const dependsOnParsed = parseJsonUnknown(row.depends_on_json);
  const dependsOn = Array.isArray(dependsOnParsed)
    ? dependsOnParsed.filter((v): v is string => typeof v === "string")
    : [];
  const op = parseOutboxOpEnvelope(
    parseRequiredJsonColumn(row.op_json, "dead letter", row.mutation_id, "op_json"),
  );
  if (!op) {
    throw new Error(
      `Corrupt dead letter "${row.mutation_id}" op_json: expected object with non-empty "op" or legacy "kind"`,
    );
  }

  return {
    mutationId: row.mutation_id,
    clientId: row.client_id,
    clientSeq: Number(row.client_seq),
    partitionKey: row.partition_key,
    ...(row.group_id !== null ? { groupId: row.group_id } : {}),
    dependsOn,
    ...(row.derived_from_mutation_id !== null
      ? { derivedFromMutationId: row.derived_from_mutation_id }
      : {}),
    op,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    failedAt: row.failed_at,
    retryable: Boolean(row.retryable),
  };
}

export function mapPendingBlobMetadataRow(
  row: PendingBlobMetadataRow,
): Omit<LocalPendingBlobRecord, "bytes"> {
  return {
    attachmentId: row.attachment_id as AttachmentId,
    documentId: row.document_id !== null ? (row.document_id as DocumentId) : null,
    filename: row.filename,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    sha256: row.sha256,
    status: row.status,
    createdAt: row.created_at,
    orphanedAt: row.orphaned_at,
    ...(row.last_error !== null ? { lastError: row.last_error } : {}),
  };
}

export function mapPendingBlobRow(row: PendingBlobRow): LocalPendingBlobRecord {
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

export function mapDiagnosticRow(row: DiagnosticRow): SyncDiagnosticEntry {
  const parsedDetail = row.detail_json !== null ? parseJsonUnknown(row.detail_json) : null;
  return {
    id: row.id,
    timestamp: row.timestamp,
    level: row.level,
    phase: row.phase,
    message: row.message,
    ...(isSqlitePlainRecord(parsedDetail) ? { detail: parsedDetail } : {}),
  };
}

export function mapMergeReviewRow(row: MergeReviewRow): AutoMergeReviewRecord {
  const parsedIds = parseJsonUnknown(row.orphaned_comment_ids_json);
  const orphanedCommentIds = Array.isArray(parsedIds)
    ? parsedIds.filter((v): v is EntityCommentId => typeof v === "string")
    : [];
  return {
    id: row.id,
    documentId: row.document_id as DocumentId,
    baseVersion: Number(row.base_version),
    mergedVersion: Number(row.merged_version),
    baseContentMarkdown: row.base_content_markdown,
    mergedContentMarkdown: row.merged_content_markdown,
    orphanedCommentIds,
    mergedAt: row.merged_at,
    dismissed: Boolean(row.dismissed),
  };
}
