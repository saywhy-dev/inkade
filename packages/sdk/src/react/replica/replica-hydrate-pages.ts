import type { DocumentSummary, PaginatedDocumentListResponse } from "@inkade/core";
import { encodeBoundCursor, isPlainRecord, BOUND_CURSOR_DOMAINS } from "@inkade/core/pure";
import type { ListDocumentsParams } from "../../client.ts";
import { shouldAcceptMonotonicEntity } from "./replica-hydrate-freshness.ts";
import { buildReplicaDocumentCursorContext } from "./replica-readers.ts";

/**
 * Shaping helpers for the keyset-paginated (`infinite`) library query shape. Kept out of
 * `replica-hydrate.ts` so the hydration orchestrator stays focused on cache authority rules.
 */
function buildInfinitePage(
  documents: readonly DocumentSummary[],
  total: number,
  hasMore: boolean,
  cursorCtx: ReturnType<typeof buildReplicaDocumentCursorContext>,
): PaginatedDocumentListResponse {
  const lastDoc = documents[documents.length - 1];
  const nextCursor =
    hasMore && lastDoc
      ? encodeBoundCursor({
          domain: BOUND_CURSOR_DOMAINS.byKey.Documents,
          fingerprint: cursorCtx.fingerprint,
          sort: cursorCtx.sort,
          key: cursorCtx.isTrash
            ? [lastDoc.trashedAt ?? "", lastDoc.id]
            : [lastDoc.pinned ? 1 : 0, lastDoc.updatedAt, lastDoc.id],
        })
      : null;
  return { documents, total, hasMore, nextCursor };
}

export function buildHydratedInfinitePages(
  filtered: readonly DocumentSummary[],
  filter: ListDocumentsParams,
  existingData: unknown,
): {
  readonly pages: readonly PaginatedDocumentListResponse[];
  readonly pageParams: readonly (string | null)[];
} {
  const cursorCtx = buildReplicaDocumentCursorContext(filter);
  const existingPages =
    isPlainRecord(existingData) && Array.isArray(existingData.pages) ? existingData.pages : null;
  const firstPage = existingPages && isPlainRecord(existingPages[0]) ? existingPages[0] : null;
  const firstDocs = firstPage && Array.isArray(firstPage.documents) ? firstPage.documents : null;
  const isPaginated =
    existingPages !== null &&
    (existingPages.length > 1 || firstPage?.hasMore === true) &&
    firstDocs !== null &&
    firstDocs.length > 0;
  if (!isPaginated) {
    const slice = filtered;
    return {
      pages: [buildInfinitePage(slice, filtered.length, false, cursorCtx)],
      pageParams: [null],
    };
  }
  const pageSize = firstDocs.length;
  const pageCount = Math.max(1, existingPages.length);
  const pages: PaginatedDocumentListResponse[] = [];
  const pageParams: (string | null)[] = [];
  let nextPageParam: string | null = null;
  for (let i = 0; i < pageCount; i += 1) {
    const start = i * pageSize;
    if (i > 0 && start >= filtered.length) break;
    const slice = filtered.slice(start, start + pageSize);
    const hasMore = start + slice.length < filtered.length;
    const page = buildInfinitePage(slice, filtered.length, hasMore, cursorCtx);
    pages.push(page);
    pageParams.push(nextPageParam);
    nextPageParam = page.nextCursor ?? null;
    if (!hasMore || !nextPageParam) break;
  }
  return { pages, pageParams };
}

function hasDocumentSummaryChanged(prev: DocumentSummary, next: DocumentSummary): boolean {
  if (
    prev.version !== next.version ||
    prev.updatedAt !== next.updatedAt ||
    prev.title !== next.title ||
    prev.spaceId !== next.spaceId ||
    prev.trashedAt !== next.trashedAt ||
    prev.pinned !== next.pinned ||
    prev.unreadAgentUpdate !== next.unreadAgentUpdate ||
    prev.excerpt !== next.excerpt ||
    prev.docStatus !== next.docStatus ||
    prev.icon !== next.icon ||
    prev.lastEditedByType !== next.lastEditedByType ||
    prev.tags.length !== next.tags.length ||
    prev.tags.some((t, i) => t !== next.tags[i])
  ) {
    return true;
  }
  const prevTriage = prev.triage;
  const nextTriage = next.triage;
  return (
    Boolean(prevTriage?.archived) !== Boolean(nextTriage?.archived) ||
    (prevTriage?.snoozedUntil ?? null) !== (nextTriage?.snoozedUntil ?? null) ||
    Boolean(prevTriage?.markedUnread) !== Boolean(nextTriage?.markedUnread) ||
    (prevTriage?.noteMarkdown ?? null) !== (nextTriage?.noteMarkdown ?? null)
  );
}

export interface MergeMonotonicDocumentListOptions {
  readonly replaceDocumentIds?: ReadonlySet<string> | undefined;
  readonly pulledDocumentIds?: ReadonlySet<string> | undefined;
  readonly serverAuthoritativeIds?: ReadonlySet<string> | undefined;
  readonly hasBootstrap?: boolean | undefined;
}

/**
 * Upgrades existing cached document list rows when `shouldAcceptReplicaContent` allows the
 * incoming local replica copy (newer version, authoritative equal-version pull, or explicit
 * replacement), while preserving server-only rows not yet pulled into replica.
 */
export function mergeMonotonicOnlineDocumentList(
  existing: readonly DocumentSummary[],
  replicaList: readonly DocumentSummary[],
  options?: MergeMonotonicDocumentListOptions,
): readonly DocumentSummary[] | null {
  const replicaById = new Map(replicaList.map((doc) => [doc.id, doc] as const));
  let changed = false;
  const next = existing.map((cached) => {
    const incoming = replicaById.get(cached.id);
    if (!incoming) return cached;
    const forceReplace = options?.replaceDocumentIds?.has(cached.id) === true;
    const accepted = shouldAcceptMonotonicEntity({
      forceReplace,
      isOffline: false,
      pulledNow: options?.pulledDocumentIds?.has(cached.id) === true,
      cachedDocument: cached,
      replicaVersion: incoming.version,
      replicaServerAuthoritative: options?.serverAuthoritativeIds?.has(cached.id) === true,
      replicaBootstrapped: options?.hasBootstrap === true,
      cachedNodeCount: 0,
      replicaNodeCount: 0,
      cachedLatestNodeUpdate: cached.updatedAt,
      replicaLatestNodeUpdate: incoming.updatedAt,
    });
    if (accepted && hasDocumentSummaryChanged(cached, incoming)) {
      changed = true;
      return incoming;
    }
    return cached;
  });
  return changed ? next : null;
}

/**
 * Prunes explicitly deleted documents/spaces from an online-populated infinite document cache
 * while strictly preserving server-issued `nextCursor` and `pageParams`.
 */
export function pruneDeletedFromInfiniteDocumentPages(
  existingData: unknown,
  deletedDocIds?: ReadonlySet<string>,
  deletedSpaceIds?: ReadonlySet<string>,
): {
  readonly pages: readonly unknown[];
  readonly pageParams: readonly unknown[];
} | null {
  if (
    !isPlainRecord(existingData) ||
    !Array.isArray(existingData.pages) ||
    !Array.isArray(existingData.pageParams)
  ) {
    return null;
  }
  let totalRemoved = 0;
  let totalRemaining = 0;
  const rawPages: readonly unknown[] = existingData.pages;
  const prunedPages = rawPages.map((page) => {
    if (!isPlainRecord(page) || !Array.isArray(page.documents)) {
      return { page, nextDocs: null as readonly unknown[] | null };
    }
    const rawDocs: readonly unknown[] = page.documents;
    const nextDocs = rawDocs.filter((doc) => {
      if (!isPlainRecord(doc)) return true;
      const docId = typeof doc.id === "string" ? doc.id : "";
      const spaceId = typeof doc.spaceId === "string" ? doc.spaceId : "";
      return !(deletedDocIds?.has(docId) || deletedSpaceIds?.has(spaceId));
    });
    totalRemoved += rawDocs.length - nextDocs.length;
    totalRemaining += nextDocs.length;
    return { page, nextDocs };
  });
  if (totalRemoved === 0) return null;
  const lastIdx = prunedPages.length - 1;
  const pages = prunedPages.map((entry, idx) => {
    if (entry.nextDocs === null || !isPlainRecord(entry.page)) return entry.page;
    const rawTotal =
      typeof entry.page.total === "number"
        ? entry.page.total
        : entry.nextDocs.length + totalRemoved;
    const nextTotal = Math.max(totalRemaining, rawTotal - totalRemoved);
    const nextHasMore: unknown =
      idx === lastIdx ? Boolean(entry.page.hasMore) && nextTotal > totalRemaining : entry.page.hasMore;
    return {
      ...entry.page,
      documents: entry.nextDocs,
      total: nextTotal,
      hasMore: nextHasMore,
    };
  });
  const pageParams: readonly unknown[] = existingData.pageParams;
  return {
    pages,
    pageParams,
  };
}
