import type { AutoMergeReviewSummary } from "../types/index.ts";

/**
 * Auto-merge reviews embed two full copies of the document body, so an unbounded review table grows
 * quadratically with edits (and lands in the Outbox Zone that quota degradation must never evict).
 * Every store therefore prunes atomically whenever a review is written or dismissed.
 */
export const MAX_MERGE_REVIEWS_PER_DOCUMENT = 5;

/** Dismissed reviews are only useful as an undo affordance; drop them after this window. */
export const DISMISSED_MERGE_REVIEW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function compareNewestFirst(a: AutoMergeReviewSummary, b: AutoMergeReviewSummary): number {
  if (a.mergedAt !== b.mergedAt) {
    return a.mergedAt < b.mergedAt ? 1 : -1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * Returns the review ids a store must hard-delete after writing/dismissing a review:
 *
 * - every review of `documentId` beyond the newest {@link MAX_MERGE_REVIEWS_PER_DOCUMENT}
 *   (dismissed or not — a merge that old is no longer actionable);
 * - every dismissed review (of any document) older than
 *   {@link DISMISSED_MERGE_REVIEW_RETENTION_MS}.
 *
 * Pure and shared by the SQLite / IndexedDB / in-memory stores so all three prune identically.
 */
export function selectMergeReviewsToPrune(
  summaries: readonly AutoMergeReviewSummary[],
  options: { readonly documentId: string; readonly nowMs: number },
): readonly string[] {
  const ids: string[] = [];
  const documentReviews = summaries
    .filter((review) => review.documentId === options.documentId)
    .sort(compareNewestFirst);
  const evictedByCap = documentReviews.slice(MAX_MERGE_REVIEWS_PER_DOCUMENT);
  for (const review of evictedByCap) {
    ids.push(review.id);
  }

  const cutoff = options.nowMs - DISMISSED_MERGE_REVIEW_RETENTION_MS;
  for (const review of summaries) {
    if (!review.dismissed) continue;
    const mergedAtMs = Date.parse(review.mergedAt);
    if (!Number.isFinite(mergedAtMs) || mergedAtMs >= cutoff) continue;
    ids.push(review.id);
  }

  return [...new Set(ids)];
}
