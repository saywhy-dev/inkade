export * from "./provider.tsx";
export {
  createBoundedDocumentDetailCacheController,
  DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS,
  DEFAULT_QUERY_GC_TIME_MS,
  DOCUMENT_DETAIL_GC_TIME_MS,
  installBoundedDocumentDetailCache,
  type BoundedDocumentDetailCacheController,
  type BoundedDocumentDetailCacheOptions,
} from "./query-cache-bounds.ts";
