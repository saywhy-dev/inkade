import type {
  DocumentSummary,
  PaginatedDocumentListResponse,
  SpaceId,
} from "@inkade/core";
import { isPlainRecord } from "@inkade/core/pure";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { ListDocumentsParams } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";

/** Type guard identifying paginated infinite document list query keys in `QueryClient`. */
export function isInfiniteDocumentListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams, "infinite"] {
  return (
    queryKey.length === 4 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "documents" &&
    isPlainRecord(queryKey[2]) &&
    queryKey[3] === "infinite"
  );
}

/**
 * Optimistically removes or prepends a document in every matching `trashedOnly` infinite
 * document list cache in `QueryClient` without leaking query-key tuple internals to callers.
 */
export function updateInfiniteTrashedDocumentsCache(
  queryClient: QueryClient,
  doc: DocumentSummary,
  action: "remove" | "prepend",
): void {
  const queries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() });
  for (const query of queries) {
    if (!isInfiniteDocumentListQueryKey(query.queryKey)) continue;
    const filter = query.queryKey[2] as {
      readonly trashedOnly?: boolean;
      readonly spaceId?: SpaceId;
    };
    if (!filter.trashedOnly) continue;
    if (filter.spaceId && filter.spaceId !== doc.spaceId) continue;

    queryClient.setQueryData<InfiniteData<PaginatedDocumentListResponse>>(
      query.queryKey,
      (prev) => {
        if (!prev || prev.pages.length === 0) return prev;
        if (action === "remove") {
          let removed = false;
          const pages = prev.pages.map((page) => {
            const nextDocs = page.documents.filter((item) => item.id !== doc.id);
            if (nextDocs.length !== page.documents.length) removed = true;
            return {
              ...page,
              documents: nextDocs,
              total: Math.max(0, page.total - (page.documents.length - nextDocs.length)),
            };
          });
          return removed ? { ...prev, pages } : prev;
        }
        const alreadyPresent = prev.pages.some((p) =>
          p.documents.some((item) => item.id === doc.id),
        );
        if (alreadyPresent) return prev;
        const restoredEntry: DocumentSummary = {
          ...doc,
          trashedAt: doc.trashedAt ?? new Date().toISOString(),
        };
        const [firstPage, ...restPages] = prev.pages;
        if (!firstPage) return prev;
        return {
          ...prev,
          pages: [
            {
              ...firstPage,
              documents: [restoredEntry, ...firstPage.documents],
              total: firstPage.total + 1,
            },
            ...restPages,
          ],
        };
      },
    );
  }
}
