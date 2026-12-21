import { describe, expect, it } from "bun:test";
import { asSpaceId, asWorkspaceId, asDocumentId, type DocumentRecord, type DocumentSummary, type PaginatedDocumentListResponse } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { collectMirrorDocuments } from "./mirror-documents.ts";

function makeDocSummary(index: number): DocumentSummary {
  const id = asDocumentId(`doc_mirror_${String(index).padStart(4, "0")}`);
  const ts = new Date(Date.UTC(2026, 11, 1, 0, 0, index)).toISOString();
  return {
    id,
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    title: `Mirror Doc ${index}`,
    slug: `mirror-doc-${index}`,
    dailyDate: null,
    excerpt: `excerpt ${index}`,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: ts,
    updatedAt: ts,
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
  };
}

function makeFullDoc(summary: DocumentSummary): DocumentRecord {
  return {
    ...summary,
    contentMarkdown: `# ${summary.title}`,
    contentText: summary.title,
  };
}

describe("collectMirrorDocuments keyset pagination", () => {
  it("pages through >500 documents via client.documents.listPage cursor until hasMore is false", async () => {
    const all = Array.from({ length: 520 }, (_, i) => makeDocSummary(i));
    const listPageCalls: Array<{ readonly limit?: number | undefined; readonly cursor?: string | undefined }> = [];

    const client = {
      documents: {
        list: () => {
          throw new Error("collectMirrorDocuments must paginate with listPage instead of list({ limit: 500 })");
        },
        listPage: (params?: { readonly limit?: number | undefined; readonly cursor?: string | undefined }): Promise<PaginatedDocumentListResponse> => {
          listPageCalls.push({ limit: params?.limit, cursor: params?.cursor });
          const limit = params?.limit ?? 200;
          const start = params?.cursor ? Number.parseInt(params.cursor.replace("cur_", ""), 10) : 0;
          const slice = all.slice(start, start + limit);
          const next = start + slice.length;
          const hasMore = next < all.length;
          return Promise.resolve({
            documents: slice,
            total: all.length,
            hasMore,
            nextCursor: hasMore ? `cur_${next}` : null,
          });
        },
        get: (id: DocumentSummary["id"]) => {
          const found = all.find((doc) => doc.id === id);
          if (!found) throw new Error(`missing doc ${id}`);
          return Promise.resolve(makeFullDoc(found));
        },
        outlineNodes: { list: () => Promise.resolve([]) },
      },
      outlineNodes: { list: () => Promise.resolve([]) },
    } as unknown as InkadeClient;

    const result = await collectMirrorDocuments(client, null);
    expect(result).toHaveLength(520);
    expect(new Set(result.map((d) => d.id)).size).toBe(520);
    expect(listPageCalls).toEqual([
      { limit: 200, cursor: undefined },
      { limit: 200, cursor: "cur_200" },
      { limit: 200, cursor: "cur_400" },
    ]);
  });
});
