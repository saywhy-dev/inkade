import { describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentId,
  type DocumentSummary,
  type PaginatedDocumentListResponse,
} from "@inkade/core";
import type { InfiniteData } from "@tanstack/react-query";
import type { ListDocumentsParams } from "@inkade/sdk";
import { makeTestDoc } from "../../test-utils/factories.ts";
import {
  dedupeTrashPages,
  fetchOverlapVerifiedTrashPage,
  removeDocumentFromTrashPages,
  type TrashPageChunk,
} from "./trash-pagination.ts";

function makeTrashedDoc(index: number): DocumentSummary {
  return {
    ...makeTestDoc({
      id: asDocumentId(`doc_trash_${index}`),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: `Trashed ${index}`,
      slug: `trashed-${index}`,
      excerpt: `Trashed ${index}`,
      trashedAt: "2026-12-04T00:00:00.000Z",
      createdAt: "2026-12-03T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    }),
    properties: null,
  };
}

function trashIds(...indexes: readonly number[]): DocumentId[] {
  return indexes.map((index) => asDocumentId(`doc_trash_${index}`));
}

/** Serves positional pages from `docs`, clamping `limit` the way a server with a smaller max page does. */
function makeListPage(docs: readonly DocumentSummary[], maxLimit = 50) {
  const calls: Array<{ readonly limit: number; readonly offset: number }> = [];
  const listPage = (input: ListDocumentsParams): Promise<PaginatedDocumentListResponse> => {
    const offset = input.offset ?? 0;
    const limit = Math.min(input.limit ?? maxLimit, maxLimit);
    calls.push({ limit, offset });
    const slice = docs.slice(offset, offset + limit);
    return Promise.resolve({
      documents: slice,
      total: docs.length,
      hasMore: offset + slice.length < docs.length,
    });
  };
  return { calls, listPage };
}

function makeCached(pages: readonly TrashPageChunk[]): InfiniteData<TrashPageChunk, number> {
  return {
    pages: [...pages],
    pageParams: pages.map((page) => page.nextOffset - page.documents.length),
  };
}

describe("fetchOverlapVerifiedTrashPage", () => {
  it("fills a full page of unseen rows when a local restore shrank the cached page", async () => {
    // Row 1 was restored: the cache still holds the shrunk page [2] while the server list starts at 2.
    const server = [2, 3, 4].map((index) => makeTrashedDoc(index));
    const { calls, listPage } = makeListPage(server, 2);
    // Page 0 loaded [1, 2]; row 1 was restored, so the cached page is [2] with nextOffset 1 and a
    // decremented total of 3. A single rewound probe would only ever surface row 3 as "new".
    const cached = makeCached([
      { documents: [server[0]!], total: 3, hasMore: true, nextOffset: 1, rewoundToZero: false },
    ]);

    const page = await fetchOverlapVerifiedTrashPage({ listPage, pageParam: 1, cached });

    expect(page.documents.map((doc) => doc.id)).toEqual(trashIds(2, 3, 4));
    expect(page.total).toBe(3);
    expect(page.hasMore).toBe(false);
    expect(page.nextOffset).toBe(3);
    expect(page.rewoundToZero).toBe(false);
    expect(calls.map((call) => call.offset)).toEqual([0, 2]);
  });

  it("returns one page of unseen rows from the requested offset when nothing was removed", async () => {
    const server = Array.from({ length: 5 }, (_, index) => makeTrashedDoc(index + 1));
    const { calls, listPage } = makeListPage(server, 2);
    const cached = makeCached([
      {
        documents: [server[0]!, server[1]!],
        total: 5,
        hasMore: true,
        nextOffset: 2,
        rewoundToZero: false,
      },
    ]);

    const page = await fetchOverlapVerifiedTrashPage({ listPage, pageParam: 2, cached });

    expect(page.documents.map((doc) => doc.id)).toEqual(trashIds(2, 3, 4, 5));
    expect(page.hasMore).toBe(false);
    expect(page.nextOffset).toBe(5);
    // A clamped probe returns two rows, so the page is filled from the next server offset.
    expect(calls.map((call) => call.offset)).toEqual([1, 3]);
  });

  it("rewinds to offset 0 and refills when a concurrent deletion shrank the server total", async () => {
    const server = [1, 2, 3, 4].map((index) => makeTrashedDoc(index));
    const { calls, listPage } = makeListPage(server, 2);
    const cached = makeCached([
      {
        documents: [server[0]!, server[1]!],
        total: 4,
        hasMore: true,
        nextOffset: 2,
        rewoundToZero: false,
      },
    ]);
    // Another client removed row 1 between the two page loads.
    server.shift();

    const page = await fetchOverlapVerifiedTrashPage({ listPage, pageParam: 2, cached });

    expect(page.documents.map((doc) => doc.id)).toEqual(trashIds(2, 3, 4));
    expect(page.total).toBe(3);
    expect(page.hasMore).toBe(false);
    expect(page.nextOffset).toBe(3);
    expect(page.rewoundToZero).toBe(true);
    // The rewound page alone already carried a full page of unseen rows, so no extra fill is issued.
    expect(calls.map((call) => call.offset)).toEqual([1, 0]);
    // The rewound page replaces the stale page list instead of appending behind it.
    expect(
      dedupeTrashPages([
        {
          documents: [server[0]!, server[1]!],
          total: 4,
          hasMore: true,
          nextOffset: 2,
          rewoundToZero: false,
        },
        page,
      ]).map((doc) => doc.id),
    ).toEqual(trashIds(2, 3, 4));
  });

  it("stops filling once the server reports no further rows", async () => {
    const server = [1, 2, 3].map((index) => makeTrashedDoc(index));
    const { calls, listPage } = makeListPage(server, 2);
    const cached = makeCached([
      {
        documents: [server[0]!],
        total: 3,
        hasMore: true,
        nextOffset: 1,
        rewoundToZero: false,
      },
    ]);

    const page = await fetchOverlapVerifiedTrashPage({ listPage, pageParam: 1, cached });

    expect(page.documents.map((doc) => doc.id)).toEqual(trashIds(1, 2, 3));
    expect(page.hasMore).toBe(false);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("returns the first page without probing when the caller is at offset 0", async () => {
    const server = [1, 2, 3].map((index) => makeTrashedDoc(index));
    const { calls, listPage } = makeListPage(server);

    const page = await fetchOverlapVerifiedTrashPage({ listPage, pageParam: 0, cached: undefined });

    expect(page.documents.map((doc) => doc.id)).toEqual(trashIds(1, 2, 3));
    expect(page.nextOffset).toBe(3);
    expect(page.hasMore).toBe(false);
    expect(page.rewoundToZero).toBe(false);
    expect(calls).toEqual([{ limit: 50, offset: 0 }]);
  });
});

describe("removeDocumentFromTrashPages", () => {
  it("keeps page params aligned with the rows left after a local restore", () => {
    const server = [1, 2, 3].map((index) => makeTrashedDoc(index));
    const cached = makeCached([
      {
        documents: [server[0]!, server[1]!],
        total: 3,
        hasMore: true,
        nextOffset: 2,
        rewoundToZero: false,
      },
    ]);

    const next = removeDocumentFromTrashPages(cached, server[0]!.id);

    expect(next?.pages[0]?.documents.map((doc) => doc.id)).toEqual(trashIds(2));
    expect(next?.pages[0]?.total).toBe(2);
    expect(next?.pages[0]?.nextOffset).toBe(1);
    expect(next?.pages[0]?.hasMore).toBe(true);
  });

  it("returns the same cache object when the document is not cached", () => {
    const server = [1, 2].map((index) => makeTrashedDoc(index));
    const cached = makeCached([
      {
        documents: [server[0]!],
        total: 2,
        hasMore: true,
        nextOffset: 1,
        rewoundToZero: false,
      },
    ]);

    expect(removeDocumentFromTrashPages(cached, asDocumentId("doc_absent"))).toBe(cached);
    expect(removeDocumentFromTrashPages(undefined, server[0]!.id)).toBeUndefined();
  });
});
