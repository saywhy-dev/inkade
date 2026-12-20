import { isPlainRecord, type DocumentSummary } from "@inkade/core";

/**
 * Shaping helpers for the paginated (`infinite`) library query shape. Kept out of
 * `replica-hydrate.ts` so the hydration orchestrator stays focused on cache authority rules.
 */
function buildInfinitePage(
  documents: readonly DocumentSummary[],
  total: number,
  offset: number,
  trashedOnly: boolean | undefined,
): Record<string, unknown> {
  const nextOffset = offset + documents.length;
  const hasMore = nextOffset < total;
  return trashedOnly === true
    ? { documents, total, hasMore, nextOffset, rewoundToZero: false }
    : { documents, total, hasMore };
}

export function buildHydratedInfinitePages(
  filtered: readonly DocumentSummary[],
  trashedOnly: boolean | undefined,
  existingData: unknown,
): { readonly pages: readonly Record<string, unknown>[]; readonly pageParams: readonly number[] } {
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
    return {
      pages: [buildInfinitePage(filtered, filtered.length, 0, trashedOnly)],
      pageParams: [0],
    };
  }
  const pageSize = firstDocs.length;
  const pageCount = Math.max(1, existingPages.length);
  const pages: Record<string, unknown>[] = [];
  const pageParams: number[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    const offset = i * pageSize;
    if (i > 0 && offset >= filtered.length) break;
    pages.push(
      buildInfinitePage(filtered.slice(offset, offset + pageSize), filtered.length, offset, trashedOnly),
    );
    pageParams.push(offset);
  }
  return { pages, pageParams };
}

/**
 * Monotonically upgrades existing cached document list rows when the synced local replica carries
 * a strictly newer server version, while preserving server-only rows not yet pulled into replica.
 */
export function mergeMonotonicOnlineDocumentList(
  existing: readonly DocumentSummary[],
  replicaList: readonly DocumentSummary[],
  replaceDocumentIds?: ReadonlySet<string>,
): readonly DocumentSummary[] | null {
  const replicaById = new Map(replicaList.map((doc) => [doc.id, doc] as const));
  let changed = false;
  const next = existing.map((cached) => {
    const incoming = replicaById.get(cached.id);
    if (incoming && (incoming.version > cached.version || replaceDocumentIds?.has(cached.id))) {
      changed = true;
      return incoming;
    }
    return cached;
  });
  return changed ? next : null;
}
