import type {
  DocumentId,
  DocumentSummary,
  PaginatedDocumentListResponse,
} from "@inkade/core";
import { inkadeQueryKeys, type ListDocumentsParams } from "@inkade/sdk";
import type { InfiniteData } from "@tanstack/react-query";

export const TRASH_PAGE_SIZE = 50;
const MAX_REWIND_ATTEMPTS = 8;
export const TRASH_QUERY_FILTER: ListDocumentsParams = { trashedOnly: true };
export const TRASH_QUERY_KEY = [...inkadeQueryKeys.documents(TRASH_QUERY_FILTER), "infinite"] as const;

export interface TrashPageChunk {
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextOffset: number;
  readonly rewoundToZero: boolean;
}

/**
 * Fetches a trash page using 1-item overlap verification and shrink-rewind recovery so
 * local mutations or concurrent server deletions never skip boundary rows.
 */
export async function fetchOverlapVerifiedTrashPage(params: {
  readonly listPage: (input: ListDocumentsParams) => Promise<PaginatedDocumentListResponse>;
  readonly pageParam: number;
  readonly cached: InfiniteData<TrashPageChunk, number> | undefined;
}): Promise<TrashPageChunk> {
  const { listPage, pageParam, cached } = params;
  if (pageParam <= 0) {
    const res = await listPage({ trashedOnly: true, limit: TRASH_PAGE_SIZE, offset: 0 });
    return {
      documents: res.documents,
      total: res.total,
      hasMore: res.hasMore,
      nextOffset: res.documents.length,
      rewoundToZero: false,
    };
  }

  const existingIndex = cached?.pageParams.indexOf(pageParam) ?? -1;
  const priorPages =
    existingIndex >= 0 ? (cached?.pages.slice(0, existingIndex) ?? []) : (cached?.pages ?? []);
  const expectedTotal = priorPages[priorPages.length - 1]?.total ?? 0;
  const seenIds = new Set<DocumentId>();
  for (const priorPage of priorPages) {
    for (const doc of priorPage.documents) seenIds.add(doc.id);
  }

  const initialProbeOffset = Math.max(0, pageParam - 1);
  let probeOffset = initialProbeOffset;
  const fetchedChunks: Array<{ readonly offset: number; readonly page: PaginatedDocumentListResponse }> = [];

  for (let attempt = 0; attempt < MAX_REWIND_ATTEMPTS; attempt += 1) {
    const page = await listPage({ trashedOnly: true, limit: TRASH_PAGE_SIZE, offset: probeOffset });
    fetchedChunks.push({ offset: probeOffset, page });
    const firstId = page.documents[0]?.id;
    if (probeOffset === 0 || (firstId !== undefined && seenIds.has(firstId))) break;

    const drift = expectedTotal > page.total ? expectedTotal - page.total : 0;
    const fallbackStep = Math.max(1, Math.min(TRASH_PAGE_SIZE, page.documents.length || 1));
    const nextProbe = Math.max(0, probeOffset - Math.max(1, drift || fallbackStep));
    if (nextProbe === probeOffset) break;
    probeOffset = nextProbe;
  }

  const sorted = [...fetchedChunks].sort((a, b) => a.offset - b.offset);
  const merged = new Map<DocumentId, DocumentSummary>();
  for (const chunk of sorted) {
    for (const doc of chunk.page.documents) {
      if (!merged.has(doc.id)) merged.set(doc.id, doc);
    }
  }
  const lastChunk = sorted[sorted.length - 1]!;
  return {
    documents: [...merged.values()],
    total: lastChunk.page.total,
    hasMore: lastChunk.page.hasMore,
    nextOffset: lastChunk.offset + lastChunk.page.documents.length,
    rewoundToZero: probeOffset === 0 && probeOffset < initialProbeOffset,
  };
}

export function dedupeTrashPages(pages: readonly TrashPageChunk[]): readonly DocumentSummary[] {
  const deduped = new Map<DocumentId, DocumentSummary>();
  for (const page of pages) {
    if (page.rewoundToZero) deduped.clear();
    for (const doc of page.documents) {
      if (!deduped.has(doc.id)) deduped.set(doc.id, doc);
    }
  }
  return [...deduped.values()];
}

export function removeDocumentFromTrashPages(
  old: InfiniteData<TrashPageChunk, number> | undefined,
  documentId: DocumentId,
): InfiniteData<TrashPageChunk, number> | undefined {
  if (!old) return old;
  let removedCount = 0;
  const pagesWithRemoval = old.pages.map((page) => {
    const filtered = page.documents.filter((doc) => doc.id !== documentId);
    const removedInPage = page.documents.length - filtered.length;
    if (removedInPage > 0) removedCount += removedInPage;
    return { ...page, documents: filtered, removedInPage };
  });
  if (removedCount === 0) return old;

  let cumulativeRemoved = 0;
  const nextPages: TrashPageChunk[] = pagesWithRemoval.map((page, index) => {
    cumulativeRemoved += page.removedInPage;
    const nextTotal = Math.max(0, page.total - removedCount);
    const nextOffset = Math.max(0, page.nextOffset - cumulativeRemoved);
    const isLast = index === pagesWithRemoval.length - 1;
    const hasMore = isLast && nextTotal <= nextOffset ? false : page.hasMore;
    return {
      documents: page.documents,
      total: nextTotal,
      hasMore,
      nextOffset,
      rewoundToZero: page.rewoundToZero,
    };
  });
  return { ...old, pages: nextPages };
}
