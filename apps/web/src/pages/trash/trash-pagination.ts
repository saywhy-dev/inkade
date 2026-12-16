import type {
  DocumentId,
  DocumentSummary,
  PaginatedDocumentListResponse,
} from "@inkade/core";
import { inkadeQueryKeys, type ListDocumentsParams } from "@inkade/sdk";
import type { InfiniteData } from "@tanstack/react-query";

const TRASH_PAGE_SIZE = 50;
const MAX_REWIND_ATTEMPTS = 8;
const MAX_PAGE_FILL_CHUNKS = 4;
/**
 * Load-more probes one row before the requested offset so a concurrent server-side deletion can
 * never skip the boundary row. That overlap row occupies a slot of the fetched page, so the probe
 * requests one extra row to still return a full page of unseen rows.
 */
const TRASH_LOAD_MORE_OVERSCAN = 1;
const TRASH_QUERY_FILTER: ListDocumentsParams = { trashedOnly: true };
export const TRASH_QUERY_KEY = [...inkadeQueryKeys.documents(TRASH_QUERY_FILTER), "infinite"] as const;

export interface TrashPageChunk {
  readonly documents: readonly DocumentSummary[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextOffset: number;
  readonly rewoundToZero: boolean;
}

type TrashFetchedChunk = { readonly offset: number; readonly page: PaginatedDocumentListResponse };

function mergeChunks(
  chunks: readonly TrashFetchedChunk[],
  seenIds: ReadonlySet<DocumentId>,
): { readonly documents: readonly DocumentSummary[]; readonly unseenCount: number } {
  const merged = new Map<DocumentId, DocumentSummary>();
  for (const chunk of [...chunks].sort((a, b) => a.offset - b.offset)) {
    for (const doc of chunk.page.documents) {
      if (!merged.has(doc.id)) merged.set(doc.id, doc);
    }
  }
  let unseenCount = 0;
  for (const id of merged.keys()) {
    if (!seenIds.has(id)) unseenCount += 1;
  }
  return { documents: [...merged.values()], unseenCount };
}

/**
 * Fetches a trash page using 1-item overlap verification and shrink-rewind recovery so
 * local mutations or concurrent server deletions never skip boundary rows.
 *
 * A rewound probe re-reads rows the caller already renders, so the page is filled by following
 * the server's own `hasMore`/page length until at least one page worth of unseen rows is in hand
 * (or the server is exhausted). Without that fill, a "load more" that started one row early could
 * report `hasMore` while appending only a single new row — a skip-free but lossy page.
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

  const requestLimit = TRASH_PAGE_SIZE + TRASH_LOAD_MORE_OVERSCAN;
  const initialProbeOffset = Math.max(0, pageParam - 1);
  let probeOffset = initialProbeOffset;
  const fetchedChunks: TrashFetchedChunk[] = [];

  for (let attempt = 0; attempt < MAX_REWIND_ATTEMPTS; attempt += 1) {
    const page = await listPage({ trashedOnly: true, limit: requestLimit, offset: probeOffset });
    fetchedChunks.push({ offset: probeOffset, page });
    const firstId = page.documents[0]?.id;
    if (probeOffset === 0 || (firstId !== undefined && seenIds.has(firstId))) break;

    const drift = expectedTotal > page.total ? expectedTotal - page.total : 0;
    const fallbackStep = Math.max(1, Math.min(requestLimit, page.documents.length || 1));
    const nextProbe = Math.max(0, probeOffset - Math.max(1, drift || fallbackStep));
    if (nextProbe === probeOffset) break;
    probeOffset = nextProbe;
  }

  const remainingUnseen = Math.max(0, expectedTotal - seenIds.size);
  const requiredUnseenCount = Math.max(
    1,
    Math.min(TRASH_PAGE_SIZE, remainingUnseen > 0 ? remainingUnseen : TRASH_PAGE_SIZE),
  );

  const furthestChunk = (): TrashFetchedChunk => {
    let furthest = fetchedChunks[0]!;
    for (const chunk of fetchedChunks) {
      if (chunk.offset > furthest.offset) furthest = chunk;
    }
    return furthest;
  };
  let merged = mergeChunks(fetchedChunks, seenIds);
  let cursor = furthestChunk();
  for (
    let attempt = 0;
    attempt < MAX_PAGE_FILL_CHUNKS &&
    merged.unseenCount < requiredUnseenCount &&
    cursor.page.hasMore &&
    cursor.page.documents.length > 0;
    attempt += 1
  ) {
    const nextOffset = cursor.offset + cursor.page.documents.length;
    const page = await listPage({ trashedOnly: true, limit: requestLimit, offset: nextOffset });
    if (page.documents.length === 0) break;
    cursor = { offset: nextOffset, page };
    fetchedChunks.push(cursor);
    merged = mergeChunks(fetchedChunks, seenIds);
  }

  // A rewound probe may cover fewer rows than an already-fetched later chunk, so `hasMore` and the
  // next cursor come from the furthest chunk actually read, never from the rewound one.
  const furthest = furthestChunk();
  return {
    documents: merged.documents,
    total: furthest.page.total,
    hasMore: furthest.page.hasMore,
    nextOffset: furthest.offset + furthest.page.documents.length,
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
