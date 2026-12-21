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
    trashGeneration: null,
  };
}

describe("writeLibraryPropertiesInline", () => {
  it("sends the cached document version and delta propertiesPatch through localPatchMeta", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(11, { rank: 1 }));
    const received: Array<{ readonly propertiesPatch: Record<string, unknown>; readonly expectedVersion?: number | undefined }> = [];
    const fallback: Pick<DocumentSummary, "properties" | "tags"> & { readonly version?: number } = {
      properties: {},
      tags: [],
      version: 2,
    };

    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { priority: "p1" },
      queryClient,
      localPatchMeta: (input) => {
        received.push(input);
        return Promise.resolve({ document: makeDoc(12, { rank: 1, ...input.propertiesPatch }) });
      },
      fallback,
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.expectedVersion).toBe(11);
    expect(received[0]?.propertiesPatch).toEqual({ rank: 1, priority: "p1" });
  });

  it("falls back to the rendered row version when the cache has no detail record", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const received: Array<{ readonly expectedVersion?: number | undefined }> = [];

    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { rank: 2 },
      queryClient,
      localPatchMeta: (input) => {
        received.push(input);
        return Promise.resolve({ document: makeDoc(6, input.propertiesPatch) });
      },
      fallback: { properties: {}, tags: [], version: 5 },
    });

    expect(received[0]?.expectedVersion).toBe(5);
  });

  it("picks the highest-version document across detail and list caches instead of sending stale replica version", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(3, { stage: "done", budget: 4200 }));
    const listDocV4 = makeDoc(4, { stage: "done", budget: 4200, approved: true });
    queryClient.setQueryData([...inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_inline") }), "infinite"], {
      pages: [{ documents: [listDocV4], total: 1, hasMore: false }],
      pageParams: [0],
    });

    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(4);

    const received: Array<{ readonly propertiesPatch: Record<string, unknown>; readonly expectedVersion?: number | undefined }> = [];
    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { stage: "draft" },
      queryClient,
      localPatchMeta: (input) => {
        received.push(input);
        return Promise.resolve({ document: makeDoc(5, input.propertiesPatch) });
      },
      fallback: { properties: { stage: "done", budget: 4200 }, tags: [], version: 3 },
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.expectedVersion).toBe(4);
    expect(received[0]?.propertiesPatch).toEqual({ stage: "draft", budget: 4200, approved: true });
  });

  it("synchronously converges version and merged properties onto cache, and chains queued writes", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const listKey = [...inkadeQueryKeys.documents({ spaceId: asSpaceId("spc_inline") }), "infinite"];
    const docV1 = makeDoc(1, {});
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), docV1);
    queryClient.setQueryData(listKey, {
      pages: [{ documents: [docV1], total: 1, hasMore: false }],
      pageParams: [0],
    });

    const received: Array<{ readonly propertiesPatch: Record<string, unknown>; readonly expectedVersion?: number | undefined }> = [];
    const secondGate: { release?: () => void } = {};
    let callIndex = 0;

    const localPatchMeta = (input: {
      readonly documentId: typeof DOC_ID;
      readonly propertiesPatch: Record<string, unknown>;
      readonly expectedVersion?: number | undefined;
    }) => {
      received.push(input);
      callIndex += 1;
      if (callIndex === 2) {
        return new Promise<{ readonly document: DocumentRecord | null }>((resolve) => {
          secondGate.release = () => resolve({ document: makeDoc(3, { stage: "done", budget: 4200 }) });
        });
      }
      const nextVersion = (input.expectedVersion ?? 1) + 1;
      return Promise.resolve({ document: makeDoc(nextVersion, input.propertiesPatch) });
    };

    const p1 = writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { stage: "done" },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });
    await p1;

    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(2);

    const p2 = writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { budget: 4200 },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });
    const p3 = writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { approved: true },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });

    await Promise.resolve();
    expect(received).toHaveLength(2);
    expect(received[1]?.expectedVersion).toBe(2);
    secondGate.release?.();
    await p2;

    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(3);

    await p3;
    expect(received).toHaveLength(3);
    expect(received[2]?.expectedVersion).toBe(3);
    expect(received[2]?.propertiesPatch).toEqual({ stage: "done", budget: 4200, approved: true });
    expect(readCachedDocumentVersion(queryClient, DOC_ID)).toBe(4);
  });

  it("propagates VERSION_CONFLICT directly without a dead sync retry loop", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(4, { stage: "done" }));
    let calls = 0;

    let failure: unknown = null;
    try {
      await writeLibraryPropertiesInline({
        docId: DOC_ID,
        changes: { stage: "draft" },
        queryClient,
        localPatchMeta: () => {
          calls += 1;
          return Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "version conflict"));
        },
        fallback: { properties: { stage: "done" }, tags: [], version: 4 },
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(InkadeApiError);
    expect(calls).toBe(1);
  });

  it("threads followUpMutationId across rapid SyncEngine writes when returned version has not bumped yet, and drops it once cache advances", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(1, {}));
    const received: Array<{
      readonly expectedVersion?: number | undefined;
      readonly followUpMutationId?: string | null | undefined;
    }> = [];
    const mutIds = ["mut_1", "mut_2", "mut_3"];
    let idx = 0;
    const localPatchMeta = (input: {
      readonly documentId: typeof DOC_ID;
      readonly propertiesPatch: Record<string, unknown>;
      readonly expectedVersion?: number | undefined;
      readonly followUpMutationId?: string | null | undefined;
    }) => {
      received.push({
        expectedVersion: input.expectedVersion,
        followUpMutationId: input.followUpMutationId,
      });
      const mutationId = mutIds[idx] ?? null;
      idx += 1;
      // SyncEngine returns optimistic doc still at base version 1 alongside the mutationId.
      return Promise.resolve({ document: makeDoc(1, input.propertiesPatch), mutationId });
    };

    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { stage: "done" },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });
    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { budget: 4200 },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });
    // Simulate a subsequent pull advancing the cache version past baseVersion 1.
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(4, { stage: "done", budget: 4200 }));
    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { approved: true },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });

    expect(received).toEqual([
      { expectedVersion: 1, followUpMutationId: undefined },
      { expectedVersion: 1, followUpMutationId: "mut_1" },
      { expectedVersion: 4, followUpMutationId: undefined },
    ]);
  });

  it("keeps followUpMutationId chained when write 2 rebases cache version to v2 before write 3 enqueues", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc(1, {}));
    const received: Array<{
      readonly expectedVersion?: number | undefined;
      readonly followUpMutationId?: string | null | undefined;
    }> = [];
    let call = 0;
    const localPatchMeta = (input: {
      readonly documentId: typeof DOC_ID;
      readonly propertiesPatch: Record<string, unknown>;
      readonly expectedVersion?: number | undefined;
      readonly followUpMutationId?: string | null | undefined;
    }) => {
      received.push({
        expectedVersion: input.expectedVersion,
        followUpMutationId: input.followUpMutationId,
      });
      call += 1;
      if (call === 1) {
        return Promise.resolve({ document: makeDoc(1, input.propertiesPatch), mutationId: "mut_1" });
      }
      if (call === 2) {
        // mut_1 settled to v2 while mut_2 enqueued, so localPatchMeta returns rebased doc v2.
        return Promise.resolve({ document: makeDoc(2, input.propertiesPatch), mutationId: "mut_2" });
      }
      return Promise.resolve({ document: makeDoc(3, input.propertiesPatch), mutationId: "mut_3" });
    };

    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { stage: "done" },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });
    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { budget: 4200 },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });
    await writeLibraryPropertiesInline({
      docId: DOC_ID,
      changes: { approved: true },
      queryClient,
      localPatchMeta,
      fallback: { properties: {}, tags: [], version: 1 },
    });

    expect(received).toEqual([
      { expectedVersion: 1, followUpMutationId: undefined },
      { expectedVersion: 1, followUpMutationId: "mut_1" },
      { expectedVersion: 2, followUpMutationId: "mut_2" },
    ]);
  });
});
