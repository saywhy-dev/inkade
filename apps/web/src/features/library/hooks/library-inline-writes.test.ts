import { describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord, type DocumentSummary } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { writeLibraryPropertiesInline } from "./library-inline-writes.ts";

const DOC_ID = asDocumentId("doc_library_inline");

function makeDoc(version: number, properties: Record<string, unknown>): DocumentRecord {
  return {
    id: DOC_ID,
    workspaceId: asWorkspaceId("ws_inline"),
    spaceId: asSpaceId("spc_inline"),
    kind: "article",
    title: "Inline row",
    slug: "inline-row",
    dailyDate: null,
    contentMarkdown: "# body",
    contentText: "body",
    excerpt: "body",
    version,
    trashedAt: null,
    properties,
    tags: [],
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    updatedAt: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-09T09:00:00.000Z",
  };
}

describe("writeLibraryPropertiesInline", () => {
  it("sends the cached document version so a whole-map write cannot silently overwrite a peer tab", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(11, { rank: 1 }));
    const received: Array<{ readonly properties: Record<string, unknown> | null; readonly expectedVersion?: number }> = [];
    const fallback: Pick<DocumentSummary, "properties" | "tags"> & { readonly version?: number } = {
      properties: {},
      tags: [],
      version: 2,
    };

    await writeLibraryPropertiesInline({
      client: {
        documents: {
          update: (_id, input) => {
            received.push(input);
            return Promise.resolve(makeDoc(12, input.properties ?? {}));
          },
        },
      },
      docId: DOC_ID,
      changes: { priority: "p1" },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback,
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.expectedVersion).toBe(11);
    expect(received[0]?.properties).toEqual({ rank: 1, priority: "p1" });
  });

  it("falls back to the rendered row version when the cache has no detail record", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const received: Array<{ readonly expectedVersion?: number }> = [];

    await writeLibraryPropertiesInline({
      client: {
        documents: {
          update: (_id, input) => {
            received.push(input);
            return Promise.resolve(makeDoc(6, input.properties ?? {}));
          },
        },
      },
      docId: DOC_ID,
      changes: { rank: 2 },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback: { properties: {}, tags: [], version: 5 },
    });

    expect(received[0]?.expectedVersion).toBe(5);
  });
});
