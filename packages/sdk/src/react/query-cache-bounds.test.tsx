import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../query-keys.ts";
import {
  createBoundedDocumentDetailCacheController,
  DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS,
  DEFAULT_QUERY_GC_TIME_MS,
  DOCUMENT_DETAIL_GC_TIME_MS,
  installBoundedDocumentDetailCache,
} from "./index.ts";

const activeClients: QueryClient[] = [];

function countInactiveDocumentDetails(queryClient: QueryClient): number {
  return queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentPrefix() })
    .filter(
      (q) =>
        q.queryKey.length === 3 &&
        typeof q.queryKey[2] === "string" &&
        q.queryKey[2].length > 0 &&
        q.getObserversCount() === 0 &&
        q.state.fetchStatus !== "fetching",
    ).length;
}

afterEach(() => {
  while (activeClients.length > 0) activeClients.pop()?.clear();
});

describe("@inkade/sdk/react bounded document detail cache", () => {
  test("exports expected GC and LRU constants", () => {
    expect(DEFAULT_QUERY_GC_TIME_MS).toBe(5 * 60_000);
    expect(DOCUMENT_DETAIL_GC_TIME_MS).toBe(2 * 60_000);
    expect(DEFAULT_MAX_INACTIVE_DOCUMENT_DETAILS).toBe(20);
  });

  test("caps inactive document details at 20 while switching 60 x 256 KiB docs, spares active/fetching & non-detail keys, and leaks 0 LRU entries on clear", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: DEFAULT_QUERY_GC_TIME_MS } },
    });
    activeClients.push(queryClient);

    const controller = createBoundedDocumentDetailCacheController(queryClient, {
      maxInactiveDocuments: 20,
    });
    const unsubWrapper = installBoundedDocumentDetailCache(queryClient, {
      maxInactiveDocuments: 20,
    });

    const listKey = inkadeQueryKeys.documents({ limit: 50 });
    const spacesKey = inkadeQueryKeys.spaces(false);
    const revisionsKey = inkadeQueryKeys.revisions(asDocumentId("doc_0001"));
    queryClient.setQueryData(listKey, []);
    queryClient.setQueryData(spacesKey, []);
    queryClient.setQueryData(revisionsKey, []);

    const activeDocId = asDocumentId("doc_active");
    const activeKey = inkadeQueryKeys.document(activeDocId);
    queryClient.setQueryData(activeKey, { id: activeDocId, body: "active" });
    const activeObserver = new QueryObserver(queryClient, {
      queryKey: activeKey,
      queryFn: () => new Promise(() => undefined),
      staleTime: Infinity,
    });
    const unsubActive = activeObserver.subscribe(() => undefined);

    const fetchingDocId = asDocumentId("doc_fetching");
    const fetchingKey = inkadeQueryKeys.document(fetchingDocId);
    const fetchingObserver = new QueryObserver(queryClient, {
      queryKey: fetchingKey,
      queryFn: () => new Promise(() => undefined),
    });
    const unsubFetching = fetchingObserver.subscribe(() => undefined);
    unsubFetching();

    expect(queryClient.getQueryCache().find({ queryKey: fetchingKey })?.state.fetchStatus).toBe(
      "fetching",
    );

    const payload256k = "x".repeat(256 * 1024);
    for (let i = 1; i <= 60; i += 1) {
      const id = asDocumentId(`doc_lru_${String(i).padStart(4, "0")}`);
      const key = inkadeQueryKeys.document(id);
      queryClient.setQueryData(key, { id, contentMarkdown: payload256k });
    }

    expect(countInactiveDocumentDetails(queryClient)).toBeLessThanOrEqual(20);
    expect(queryClient.getQueryData(activeKey)).toBeDefined();
    expect(queryClient.getQueryCache().find({ queryKey: fetchingKey })).toBeDefined();
    expect(queryClient.getQueryData(listKey)).toEqual([]);
    expect(queryClient.getQueryData(spacesKey)).toEqual([]);
    expect(queryClient.getQueryData(revisionsKey)).toEqual([]);

    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0001")))).toBeUndefined();
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0040")))).toBeUndefined();
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0041")))).toBeDefined();
    expect(queryClient.getQueryData(inkadeQueryKeys.document(asDocumentId("doc_lru_0060")))).toBeDefined();

    unsubActive();
    queryClient.clear();
    expect(controller.getTrackedCount()).toBe(0);
    unsubWrapper();
    controller.unsubscribe();
  });
});
