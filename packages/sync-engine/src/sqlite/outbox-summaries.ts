import type { AttachmentId } from "@inkade/core";
import { selectMergeReviewsToPrune } from "../core/merge-review-retention.ts";
import type {
  AutoMergeReviewSummary,
  LocalPendingBlobSummary,
  SqliteExecutor,
} from "../types/index.ts";

interface BlobSummaryRow {
  readonly attachment_id: string;
  readonly document_id: string | null;
  readonly byte_size: number;
  readonly status: LocalPendingBlobSummary["status"];
  readonly created_at: string;
  readonly orphaned_at: string | null;
}

interface MergeReviewSummaryRow {
  readonly id: string;
  readonly document_id: string;
  readonly merged_at: string;
  readonly dismissed: number;
}

function mapMergeReviewSummaryRow(row: MergeReviewSummaryRow): AutoMergeReviewSummary {
  return {
    id: row.id,
    documentId: row.document_id as AutoMergeReviewSummary["documentId"],
    mergedAt: row.merged_at,
    dismissed: Boolean(row.dismissed),
  };
}

/**
 * Status/heartbeat projection of the staged blobs. `bytes_blob` is deliberately never selected:
 * `refreshEngineState` runs after every draft flush and pull page, and materialising a 20 MB video
 * blob per tick is pure overhead for a count.
 */
export async function listPendingBlobSummariesSql(
  executor: SqliteExecutor,
): Promise<LocalPendingBlobSummary[]> {
  const rows = await executor.all<BlobSummaryRow>(
    `SELECT attachment_id, document_id, byte_size, status, created_at, orphaned_at
     FROM local_pending_blobs
     ORDER BY created_at ASC, attachment_id ASC`,
  );
  return rows.map((row) => ({
    attachmentId: row.attachment_id as AttachmentId,
    documentId: row.document_id === null
      ? null
      : (row.document_id as LocalPendingBlobSummary["documentId"]),
    byteSize: Number(row.byte_size),
    status: row.status,
    createdAt: row.created_at,
    orphanedAt: row.orphaned_at,
  }));
}

/** Payload-free review projection: neither body copy is selected. */
export async function listMergeReviewSummariesSql(
  executor: SqliteExecutor,
): Promise<AutoMergeReviewSummary[]> {
  const rows = await executor.all<MergeReviewSummaryRow>(
    `SELECT id, document_id, merged_at, dismissed FROM local_merge_reviews
     ORDER BY merged_at ASC, id ASC`,
  );
  return rows.map(mapMergeReviewSummaryRow);
}

/**
 * Bounded retention: keeps the newest `MAX_MERGE_REVIEWS_PER_DOCUMENT` reviews per document and
 * drops dismissed reviews past the retention window (each review holds two full body copies).
 * Must run inside the caller's outbox transaction.
 */
export async function pruneMergeReviewsInTx(
  executor: SqliteExecutor,
  documentId: string,
): Promise<void> {
  const rows = await executor.all<MergeReviewSummaryRow>(
    `SELECT id, document_id, merged_at, dismissed FROM local_merge_reviews`,
  );
  const ids = selectMergeReviewsToPrune(rows.map(mapMergeReviewSummaryRow), {
    documentId,
    nowMs: Date.now(),
  });
  for (const id of ids) {
    await executor.run("DELETE FROM local_merge_reviews WHERE id = ?", [id]);
  }
}

/** Marks a review dismissed and prunes the document's bounded window in one transaction. */
export async function dismissMergeReviewInTx(
  executor: SqliteExecutor,
  reviewId: string,
): Promise<void> {
  await executor.run("UPDATE local_merge_reviews SET dismissed = 1 WHERE id = ?", [reviewId]);
  const row = await executor.get<{ readonly document_id: string }>(
    "SELECT document_id FROM local_merge_reviews WHERE id = ?",
    [reviewId],
  );
  if (row) {
    await pruneMergeReviewsInTx(executor, row.document_id);
  }
}
