/**
 * Header count label for the Library toolbar.
 *
 * `filteredDocs.length` is only the *loaded* page (100 by default); rendering it as the view total
 * reads as data loss next to the pagination footer. Prefer the server/replica total, and fall back
 * to an explicit `N+` when the page is truncated but no total is known.
 */
export function formatLibraryCountLabel(params: {
  readonly loadedCount: number;
  readonly hasNextPage: boolean;
  readonly total: number | null | undefined;
}): string {
  const { loadedCount, hasNextPage, total } = params;
  if (typeof total === "number" && Number.isFinite(total) && total > loadedCount) {
    return `${loadedCount}/${total}`;
  }
  return hasNextPage ? `${loadedCount}+` : String(loadedCount);
}

/** Reads the query total from the last infinite page (`PaginatedDocumentListResponse.total`). */
export function resolveLibraryTotalCount(pages: readonly unknown[] | undefined): number | null {
  const lastPage = pages?.at(-1);
  if (!lastPage || typeof lastPage !== "object" || !("total" in lastPage)) return null;
  const total = (lastPage as { readonly total?: unknown }).total;
  return typeof total === "number" && Number.isFinite(total) ? total : null;
}
