import {
  trashGenerationSchema,
  type DocumentId,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
} from "@inkade/core";
import { inkadeQueryKeys, isInkadeApiError, type ListDocumentsParams } from "@inkade/sdk";
import { fetchServerDocumentPageBridgingReplicaCursor } from "@inkade/client-runtime";
import type { InfiniteData } from "@tanstack/react-query";

const TRASH_PAGE_SIZE = 50;
const TRASH_QUERY_FILTER: ListDocumentsParams = { trashedOnly: true };
export const TRASH_QUERY_KEY = [...inkadeQueryKeys.documents(TRASH_QUERY_FILTER), "infinite"] as const;

export interface TrashDeleteTarget {
  readonly id: DocumentId;
  readonly trashGeneration: string;
  readonly title: string;
}

export function toTrashDeleteTargetKey(
  id: DocumentId,
  trashGeneration: string | null | undefined,
): string {
  return `${id}\u0000${trashGeneration ?? ""}`;
}

export function toTrashDeleteTarget(doc: DocumentSummary): TrashDeleteTarget | null {
  if (!doc.trashedAt) return null;
  const parsedGeneration = trashGenerationSchema.safeParse(doc.trashGeneration);
  if (!parsedGeneration.success) return null;
  return { id: doc.id, trashGeneration: parsedGeneration.data, title: doc.title };
}

/**
 * Collects every eligible trashed document across all keyset pages before confirmation opens.
 * Fails closed on inconsistent totals, missing/invalid generations, duplicate IDs, missing cursors,
 * or incomplete pages.
 */
export async function collectEmptyTrashSnapshot(params: {
  readonly listPage: (input: ListDocumentsParams) => Promise<PaginatedDocumentListResponse>;
  readonly pendingRestoreIds: ReadonlySet<DocumentId>;
}): Promise<readonly TrashDeleteTarget[]> {
  const { listPage, pendingRestoreIds } = params;
  const seenIds = new Set<DocumentId>();
  const targets: TrashDeleteTarget[] = [];
  let expectedTotal: number | null = null;
  let cursor: string | undefined;

  while (true) {
    const page = await listPage({
      trashedOnly: true,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    if (!Number.isSafeInteger(page.total) || page.total < 0) {
      throw new Error("Invalid trash total while preparing empty-trash snapshot");
    }
    if (expectedTotal === null) {
      expectedTotal = page.total;
    } else if (page.total !== expectedTotal) {
      throw new Error("Trash contents changed while preparing empty-trash snapshot");
    }

    if (page.documents.length === 0) {
      if (page.hasMore) {
        throw new Error("Incomplete trash pagination response while preparing empty-trash snapshot");
      }
      break;
    }

    for (const doc of page.documents) {
      const target = toTrashDeleteTarget(doc);
      if (!target) {
        throw new Error(`Document "${doc.id}" is missing a valid trash generation`);
      }
      if (seenIds.has(doc.id)) {
        throw new Error(`Duplicate document "${doc.id}" returned while preparing empty-trash snapshot`);
      }
      seenIds.add(doc.id);
      if (!pendingRestoreIds.has(doc.id)) {
        targets.push(target);
      }
    }

    if (seenIds.size > expectedTotal || (seenIds.size === expectedTotal && page.hasMore)) {
      throw new Error("Inconsistent trash pagination response while preparing empty-trash snapshot");
    }

    if (!page.hasMore) break;
    if (!page.nextCursor) {
      throw new Error("Missing nextCursor while preparing empty-trash snapshot");
    }
    cursor = page.nextCursor;
  }

  if (expectedTotal !== null && seenIds.size !== expectedTotal) {
    throw new Error("Incomplete trash snapshot: collected count does not match total");
  }
  return targets;
}

export interface TrashPageChunk {
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

/** Fetches one keyset-paginated trash page, bridging offline replica cursors onto server cursors. */
export async function fetchTrashPage(params: {
  readonly listPage: (input: ListDocumentsParams) => Promise<PaginatedDocumentListResponse>;
  readonly cursor: string | null | undefined;
}): Promise<TrashPageChunk> {
  const { listPage, cursor } = params;
  const pageParam = typeof cursor === "string" && cursor.length > 0 ? cursor : undefined;
  const res = await fetchServerDocumentPageBridgingReplicaCursor(
    { documents: { listPage } },
    TRASH_QUERY_FILTER,
    pageParam,
    TRASH_PAGE_SIZE,
  );
  return {
    documents: res.documents,
    total: res.total,
    hasMore: res.hasMore,
    nextCursor: res.nextCursor ?? null,
  };
}

export function dedupeTrashPages(pages: readonly TrashPageChunk[]): readonly DocumentSummary[] {
  const deduped = new Map<DocumentId, DocumentSummary>();
  for (const page of pages) {
    for (const doc of page.documents) {
      if (!deduped.has(doc.id)) deduped.set(doc.id, doc);
    }
  }
  return [...deduped.values()];
}

export interface TrashBatchDeleteErrorDetails {
  readonly deletedCount: number;
  readonly failedTargets: readonly TrashDeleteTarget[];
  readonly unattemptedCount: number;
  readonly remainingCount: number;
  readonly firstError: unknown;
}

export class TrashBatchDeleteError extends Error {
  readonly deletedCount: number;
  readonly failedTargets: readonly TrashDeleteTarget[];
  readonly unattemptedCount: number;
  readonly remainingCount: number;
  readonly firstError: unknown;

  constructor(details: TrashBatchDeleteErrorDetails) {
    super(
      details.firstError instanceof Error
        ? details.firstError.message
        : `Trash batch delete incomplete (${details.remainingCount} remaining)`,
    );
    this.name = "TrashBatchDeleteError";
    this.deletedCount = details.deletedCount;
    this.failedTargets = details.failedTargets;
    this.unattemptedCount = details.unattemptedCount;
    this.remainingCount = details.remainingCount;
    this.firstError = details.firstError;
  }
}

export function shouldAbortTrashDeleteBatch(error: unknown): boolean {
  if (!isInkadeApiError(error)) return false;
  return error.status === 401 || error.status === 403 || error.code === "HARD_DELETE_BLOCKED";
}

/**
 * Removes server-confirmed deleted IDs from loaded trash pages and decrements `total`
 * by `deletedCount` even when deleted items sat beyond the currently loaded pages.
 */
export function applyConfirmedTrashDeletesToPages(
  old: InfiniteData<TrashPageChunk, string | null> | undefined,
  deletedIds: readonly DocumentId[],
  deletedCount = deletedIds.length,
): InfiniteData<TrashPageChunk, string | null> | undefined {
  if (!old || (deletedIds.length === 0 && deletedCount <= 0)) return old;
  const removedSet = new Set(deletedIds);
  let removedVisibleTotal = 0;
  let remainingLoaded = 0;
  const pagesWithRemoval = old.pages.map((page) => {
    const filtered = page.documents.filter((doc) => !removedSet.has(doc.id));
    removedVisibleTotal += page.documents.length - filtered.length;
    remainingLoaded += filtered.length;
    return { ...page, documents: filtered };
  });
  const totalDelta = Math.max(removedVisibleTotal, deletedCount);
  if (totalDelta === 0) return old;

  const nextPages: TrashPageChunk[] = pagesWithRemoval.map((page, index) => {
    const nextTotal = Math.max(0, page.total - totalDelta);
    const isLast = index === pagesWithRemoval.length - 1;
    const exhausted = isLast && nextTotal <= remainingLoaded;
    return {
      documents: page.documents,
      total: nextTotal,
      hasMore: exhausted ? false : page.hasMore,
      nextCursor: exhausted ? null : page.nextCursor,
    };
  });
  return { ...old, pages: nextPages };
}

export function removeDocumentFromTrashPages(
  old: InfiniteData<TrashPageChunk, string | null> | undefined,
  documentId: DocumentId,
): InfiniteData<TrashPageChunk, string | null> | undefined {
  if (!old) return old;
  let removedCount = 0;
  let remainingLoaded = 0;
  const pagesWithRemoval = old.pages.map((page) => {
    const filtered = page.documents.filter((doc) => doc.id !== documentId);
    removedCount += page.documents.length - filtered.length;
    remainingLoaded += filtered.length;
    return { ...page, documents: filtered };
  });
  if (removedCount === 0) return old;

  const nextPages: TrashPageChunk[] = pagesWithRemoval.map((page, index) => {
    const nextTotal = Math.max(0, page.total - removedCount);
    const isLast = index === pagesWithRemoval.length - 1;
    const exhausted = isLast && nextTotal <= remainingLoaded;
    return {
      documents: page.documents,
      total: nextTotal,
      hasMore: exhausted ? false : page.hasMore,
      nextCursor: exhausted ? null : page.nextCursor,
    };
  });
  return { ...old, pages: nextPages };
}
