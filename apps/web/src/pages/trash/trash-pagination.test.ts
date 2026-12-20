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
  applyConfirmedTrashDeletesToPages,
  collectEmptyTrashSnapshot,
  dedupeTrashPages,
  fetchTrashPage,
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

/** Serves keyset cursor pages from `docs`, clamping `limit` like the server. */
function makeCursorListPage(docs: readonly DocumentSummary[], maxLimit = 50) {
  const calls: Array<{ readonly limit: number; readonly cursor?: string | undefined }> = [];
  const listPage = (input: ListDocumentsParams): Promise<PaginatedDocumentListResponse> => {
    const start = input.cursor ? Number.parseInt(input.cursor.replace("cur_", ""), 10) : 0;
    const limit = Math.min(input.limit ?? maxLimit, maxLimit);
    calls.push({ limit, ...(input.cursor ? { cursor: input.cursor } : {}) });
    const slice = docs.slice(start, start + limit);
    const next = start + slice.length;
    const hasMore = next < docs.length;
    return Promise.resolve({
      documents: slice,
      total: docs.length,
      hasMore,
      nextCursor: hasMore ? `cur_${next}` : null,
    });
  };
  return { calls, listPage };
}

function makeCached(pages: readonly TrashPageChunk[]): InfiniteData<TrashPageChunk, string | null> {
  return {
    pages: [...pages],
    pageParams: pages.map((_, idx) => (idx === 0 ? null : (pages[idx - 1]?.nextCursor ?? null))),
  };
}

describe("fetchTrashPage keyset pagination", () => {
  it("fetches the first page without a cursor and returns nextCursor", async () => {
    const server = [1, 2, 3].map((index) => makeTrashedDoc(index));
    const { calls, listPage } = makeCursorListPage(server, 2);

    const page1 = await fetchTrashPage({ listPage, cursor: null });
    expect(page1.documents.map((doc) => doc.id)).toEqual(trashIds(1, 2));
    expect(page1.total).toBe(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBe("cur_2");

    const page2 = await fetchTrashPage({ listPage, cursor: page1.nextCursor });
    expect(page2.documents.map((doc) => doc.id)).toEqual(trashIds(3));
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
    expect(calls).toEqual([{ limit: 2 }, { limit: 2, cursor: "cur_2" }]);
  });

  it("dedupes overlapping rows across pages cleanly", () => {
    const docs = [1, 2, 3].map((index) => makeTrashedDoc(index));
    const deduped = dedupeTrashPages([
      { documents: [docs[0]!, docs[1]!], total: 3, hasMore: true, nextCursor: "cur_2" },
      { documents: [docs[1]!, docs[2]!], total: 3, hasMore: false, nextCursor: null },
    ]);
    expect(deduped.map((d) => d.id)).toEqual(trashIds(1, 2, 3));
  });
});

describe("removeDocumentFromTrashPages", () => {
  it("removes a restored row and decrements total while keeping nextCursor intact", () => {
    const server = [1, 2, 3].map((index) => makeTrashedDoc(index));
    const cached = makeCached([
      {
        documents: [server[0]!, server[1]!],
        total: 3,
        hasMore: true,
        nextCursor: "cur_2",
      },
    ]);

    const next = removeDocumentFromTrashPages(cached, server[0]!.id);

    expect(next?.pages[0]?.documents.map((doc) => doc.id)).toEqual(trashIds(2));
    expect(next?.pages[0]?.total).toBe(2);
    expect(next?.pages[0]?.nextCursor).toBe("cur_2");
    expect(next?.pages[0]?.hasMore).toBe(true);
  });

  it("returns the same cache object when the document is not cached", () => {
    const server = [1, 2].map((index) => makeTrashedDoc(index));
    const cached = makeCached([
      {
        documents: [server[0]!],
        total: 2,
        hasMore: true,
        nextCursor: "cur_1",
      },
    ]);

    expect(removeDocumentFromTrashPages(cached, asDocumentId("doc_absent"))).toBe(cached);
    expect(removeDocumentFromTrashPages(undefined, server[0]!.id)).toBeUndefined();
  });
});

describe("collectEmptyTrashSnapshot over 50 keyset pages and applyConfirmedTrashDeletesToPages", () => {
  it("collects 52 full pages (5,200 rows) via cursor without truncation or duplicates and rejects drift past page 50", async () => {
    const totalDocs = 52 * 100;
    const docs = Array.from({ length: totalDocs }, (_, i) => ({
      ...makeTrashedDoc(i + 1),
      trashGeneration: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    }));
    const { listPage, calls } = makeCursorListPage(docs, 100);
    const snapshot = await collectEmptyTrashSnapshot({
      listPage,
      pendingRestoreIds: new Set([asDocumentId("doc_trash_5150")]),
    });
    expect(calls.length).toBe(52);
    expect(calls[0]?.cursor).toBeUndefined();
    expect(calls[1]?.cursor).toBe("cur_100");
    expect(snapshot.length).toBe(totalDocs - 1);
    expect(snapshot.some((item) => item.id === asDocumentId("doc_trash_5150"))).toBe(false);
    expect(snapshot.at(-1)?.id).toBe(asDocumentId(`doc_trash_${totalDocs}`));

    let pageCalls = 0;
    const driftErr = await collectEmptyTrashSnapshot({
      listPage: async (input) => {
        pageCalls += 1;
        const page = await listPage(input);
        return pageCalls === 51 ? { ...page, total: totalDocs + 1 } : page;
      },
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(driftErr).toBeInstanceOf(Error);

    const missingCursorErr = await collectEmptyTrashSnapshot({
      listPage: () =>
        Promise.resolve({
          documents: docs.slice(0, 1),
          total: 2,
          hasMore: true,
          nextCursor: null,
        }),
      pendingRestoreIds: new Set(),
    }).then(() => null, (err: unknown) => err);
    expect(missingCursorErr).toBeInstanceOf(Error);
  });

  it("applyConfirmedTrashDeletesToPages decrements total for off-page deletions without clearing page 0 nextCursor", () => {
    const first = makeTrashedDoc(1);
    const second = makeTrashedDoc(2);
    const cached = makeCached([
      {
        documents: [first, second],
        total: 5200,
        hasMore: true,
        nextCursor: "cur_2",
      },
    ]);
    const next = applyConfirmedTrashDeletesToPages(cached, [asDocumentId("doc_trash_5100")], 1);
    expect(next?.pages[0]?.documents.map((d) => d.id)).toEqual(trashIds(1, 2));
    expect(next?.pages[0]?.total).toBe(5199);
    expect(next?.pages[0]?.nextCursor).toBe("cur_2");
    expect(next?.pages[0]?.hasMore).toBe(true);
  });

  it("fetchTrashPage bridges offline replica cursors onto server pages without sending scopeHash=replica", async () => {
    const { computeDocumentListFingerprint, encodeBoundCursor } = await import("@inkade/core");
    const docs = Array.from({ length: 55 }, (_, i) => ({
      ...makeTrashedDoc(i + 1),
      trashedAt: new Date(Date.UTC(2026, 11, 20, 12, 0, 55 - i)).toISOString(),
    }));
    const lastPage1 = docs[49]!;
    const replicaCursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: computeDocumentListFingerprint({ scopeHash: "replica", trashedOnly: true }),
      sort: [{ field: "trashed_at", dir: "desc" }, { field: "id", dir: "asc" }],
      key: [lastPage1.trashedAt ?? "", lastPage1.id],
    });
    const { listPage, calls } = makeCursorListPage(docs, 50);
    const page2 = await fetchTrashPage({ listPage, cursor: replicaCursor });
    expect(calls.every((c) => c.cursor !== replicaCursor)).toBe(true);
    expect(page2.documents.map((d) => d.id)).toEqual(docs.slice(50).map((d) => d.id));
    expect(page2.hasMore).toBe(false);
  });
});
