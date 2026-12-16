import { describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord, type DocumentSummary } from "@inkade/core";
import { inkadeQueryKeys, InkadeApiError } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { writeLibraryPropertiesInline } from "./library-inline-writes.ts";
import { readCachedDocumentVersion } from "../../shell/document-version-guard.ts";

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

  it("picks the highest-version document across detail and list caches instead of sending stale replica version", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    // Simulate a poisoned v3 detail entry (missing `approved: true`) while the list holds server v4
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(3, { stage: "done", budget: 4200 }));
    const listDocV4 = makeDoc(4, { stage: "done", budget: 4200, approved: true });
    queryClient.setQueryData([...inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_inline") }), "infinite"], {
      pages: [{ documents: [listDocV4], total: 1, hasMore: false }],
      pageParams: [0],
    });

    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(4);

    const received: Array<{ readonly properties: Record<string, unknown> | null; readonly expectedVersion?: number }> = [];
    await writeLibraryPropertiesInline({
      client: {
        documents: {
          update: (_id, input) => {
            received.push(input);
            return Promise.resolve(makeDoc(5, input.properties ?? {}));
          },
        },
      },
      docId: DOC_ID,
      changes: { stage: "draft" },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback: { properties: { stage: "done", budget: 4200 }, tags: [], version: 3 },
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.expectedVersion).toBe(4);
    expect(received[0]?.properties).toEqual({ stage: "draft", budget: 4200, approved: true });
  });

  it("synchronously converges version and merged properties onto cache before async refetch, and chains queued writes", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const listKey = [...inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_inline") }), "infinite"];
    const docV1 = makeDoc(1, {});
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), docV1);
    queryClient.setQueryData(listKey, {
      pages: [{ documents: [docV1], total: 1, hasMore: false }],
      pageParams: [0],
    });

    const received: Array<{ readonly properties: Record<string, unknown> | null; readonly expectedVersion?: number }> = [];
    const secondGate: { release?: () => void } = {};
    let callIndex = 0;

    const client = {
      documents: {
        update: (_id: typeof DOC_ID, input: { properties: Record<string, unknown> | null; expectedVersion?: number }) => {
          received.push(input);
          callIndex += 1;
          if (callIndex === 2) {
            return new Promise<DocumentRecord>((resolve) => {
              secondGate.release = () => resolve(makeDoc(3, { stage: "done", budget: 4200 }));
            });
          }
          const nextVersion = (input.expectedVersion ?? 1) + 1;
          return Promise.resolve(makeDoc(nextVersion, input.properties ?? {}));
        },
      },
    };

    const p1 = writeLibraryPropertiesInline({
      client,
      docId: DOC_ID,
      changes: { stage: "done" },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback: { properties: {}, tags: [], version: 1 },
    });
    await p1;

    // Immediately after first PATCH settles (before any GET refetch), cache already holds v2
    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(2);

    // Queue write #2 and #3 back-to-back with stale row props `{}` / `version: 1`
    const p2 = writeLibraryPropertiesInline({
      client,
      docId: DOC_ID,
      changes: { budget: 4200 },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback: { properties: {}, tags: [], version: 1 },
    });
    const p3 = writeLibraryPropertiesInline({
      client,
      docId: DOC_ID,
      changes: { approved: true },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback: { properties: {}, tags: [], version: 1 },
    });

    // While write #2 is still in flight, simulate a stale pre-edit GET clobbering optimistic properties in list cache
    await Promise.resolve();
    expect(received).toHaveLength(2);
    expect(received[1]?.expectedVersion).toBe(2);
    secondGate.release?.();
    await p2;

    // Write #2 saw write #3 queued behind it, so it advanced version to 3 without wiping approved: true
    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(3);

    await p3;
    expect(received).toHaveLength(3);
    expect(received[2]?.expectedVersion).toBe(3);
    expect(received[2]?.properties).toEqual({ stage: "done", budget: 4200, approved: true });
    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(4);
  });

  it("refetches and rebases once when the server rejects the write with VERSION_CONFLICT", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(4, { stage: "done" }));
    const received: Array<{ readonly properties: Record<string, unknown> | null; readonly expectedVersion?: number }> = [];
    let fetchCount = 0;

    const updated = await writeLibraryPropertiesInline({
      client: {
        documents: {
          get: () => {
            fetchCount += 1;
            // A peer tab already moved the row to `draft` at version 5.
            return Promise.resolve(makeDoc(5, { stage: "draft", budget: 4200 }));
          },
          update: (_id, input) => {
            received.push(input);
            if (input.expectedVersion === 4) {
              return Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "version conflict"));
            }
            return Promise.resolve(makeDoc(6, input.properties ?? {}));
          },
        },
      },
      docId: DOC_ID,
      changes: { stage: "draft" },
      queryClient,
      engine: null,
      localPatchMeta: () => Promise.resolve({ document: null }),
      fallback: { properties: { stage: "done" }, tags: [], version: 4 },
    });

    expect(fetchCount).toBe(1);
    expect(received).toHaveLength(2);
    expect(received[0]?.expectedVersion).toBe(4);
    expect(received[1]?.expectedVersion).toBe(5);
    expect(received[1]?.properties).toEqual({ stage: "draft", budget: 4200 });
    expect(updated?.version).toBe(6);
    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(6);
  });

  it("surfaces the conflict when the refetched row cannot be read", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(4, { stage: "done" }));
    const received: Array<{ readonly expectedVersion?: number }> = [];

    let failure: unknown = null;
    try {
      await writeLibraryPropertiesInline({
        client: {
          documents: {
            get: () => Promise.reject(new Error("network down")),
            update: (_id, input) => {
              received.push(input);
              return Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "version conflict"));
            },
          },
        },
        docId: DOC_ID,
        changes: { stage: "draft" },
        queryClient,
        engine: null,
        localPatchMeta: () => Promise.resolve({ document: null }),
        fallback: { properties: { stage: "done" }, tags: [], version: 4 },
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(InkadeApiError);
    expect(received).toHaveLength(1);
  });
});
