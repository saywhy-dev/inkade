import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
} from "@inkade/core";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  hydrateDocumentListsFromReplica,
  hydrateQueryClientFromReplica,
} from "./replica-hydrate.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";

const DOC_ID = asDocumentId("doc_hydrate_strict");
const SPACE_ID = asSpaceId("spc_research");

function makeDoc(title: string, version: number): DocumentRecord {
  return {
    id: DOC_ID,
    workspaceId: asWorkspaceId("ws_hydrate"),
    spaceId: SPACE_ID,
    kind: "article",
    title,
    slug: "hydrate-strict",
    dailyDate: null,
    contentMarkdown: "# body",
    contentText: "body",
    excerpt: "body",
    version,
    trashedAt: null,
    properties: null,
    tags: [],
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    updatedAt: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-09T09:00:00.000Z",
  };
}

async function seedReplica(title: string, version: number): Promise<MemoryReplicaStore> {
  const store = new MemoryReplicaStore("hydrate-strict");
  const doc = makeDoc(title, version);
  await store.applyEntriesMonotonic([
    buildReplicaEntityRecord("document", DOC_ID, doc, {
      spaceId: SPACE_ID,
      documentId: DOC_ID,
      version,
      updatedAt: doc.updatedAt,
    }),
  ]);
  return store;
}

describe("hydrateQueryClientFromReplica document tie-break", () => {
  test("equal-version replica must not overwrite a fresher server QueryCache entry", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc("TAB B", 1));
    const store = await seedReplica("base title", 1);

    await hydrateQueryClientFromReplica(queryClient, store);

    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title).toBe(
      "TAB B",
    );
  });

  test("strictly newer replica version still hydrates the cache", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc("old", 1));
    const store = await seedReplica("pulled newer", 2);

    await hydrateQueryClientFromReplica(queryClient, store);

    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title).toBe(
      "pulled newer",
    );
  });
});

describe("hydrateQueryClientFromReplica online document list authority", () => {
  test("never overwrites server-queried q/paginated lists while online", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("replica copy", 2);
    const searchKey = inkadeQueryKeys.documents({ q: "foo" });
    const allKey = inkadeQueryKeys.documents({});
    const infiniteKey = [...inkadeQueryKeys.documents({}), "infinite"] as const;

    const serverSearchHit = [{ ...makeDoc("server FTS hit", 3), id: asDocumentId("doc_server_hit") }];
    const serverAllDocs = [makeDoc("server all", 3)];
    const serverPages = { pages: [{ documents: serverAllDocs, total: 1, hasMore: false }], pageParams: [0] };
    queryClient.setQueryData(searchKey, serverSearchHit);
    queryClient.setQueryData(allKey, serverAllDocs);
    queryClient.setQueryData(infiniteKey, serverPages);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(queryClient.getQueryData(searchKey)).toEqual(serverSearchHit);
    expect(queryClient.getQueryData(allKey)).toEqual(serverAllDocs);
    expect(queryClient.getQueryData(infiniteKey)).toEqual(serverPages);
  });

  test("still fills empty list entries online and fully overwrites them offline", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("replica copy", 2);
    const absentKey = inkadeQueryKeys.documents({ spaceId: SPACE_ID });
    // A mounted-but-unresolved query: the entry exists in the cache with no data yet.
    queryClient.getQueryCache().build(queryClient, { queryKey: absentKey });
    expect(queryClient.getQueryData(absentKey)).toBeUndefined();

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    const filled = queryClient.getQueryData<readonly DocumentRecord[]>(absentKey);
    expect(filled?.map((doc) => doc.id)).toEqual([DOC_ID]);
    expect(queryClient.getQueryData<readonly DocumentRecord[]>(inkadeQueryKeys.documents({}))).toHaveLength(1);

    const serverDocs = [makeDoc("server all", 3)];
    queryClient.setQueryData(inkadeQueryKeys.documents({}), serverDocs);
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    expect(queryClient.getQueryData(inkadeQueryKeys.documents({}))).toEqual(serverDocs);

    await hydrateQueryClientFromReplica(queryClient, store, { online: false });
    expect(
      queryClient.getQueryData<readonly DocumentRecord[]>(inkadeQueryKeys.documents({}))?.map(
        (doc) => doc.title,
      ),
    ).toEqual(["replica copy"]);
  });

  test("direct hydrateDocumentListsFromReplica without online:true applies optimistic local mutations", async () => {
    const queryClient = new QueryClient();
    const inboxKey = inkadeQueryKeys.documents({ limit: 300 });
    queryClient.setQueryData(inboxKey, [makeDoc("before optimistic edit", 1)]);
    const store = await seedReplica("after optimistic edit", 2);

    await hydrateDocumentListsFromReplica(queryClient, store);

    expect(
      queryClient.getQueryData<readonly DocumentRecord[]>(inboxKey)?.map((doc) => doc.title),
    ).toEqual(["after optimistic edit"]);
  });

  test("invalidates active document list queries (not refetchType:none) when changedDocumentIds arrive online", async () => {
    const queryClient = new QueryClient();
    const store = await seedReplica("synced v2", 2);
    const invalidatedCalls: Array<{
      readonly queryKey?: readonly unknown[] | undefined;
      readonly refetchType?: string | undefined;
    }> = [];
    const origInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = ((filters?: {
      readonly queryKey?: readonly unknown[];
      readonly refetchType?: string;
    }) => {
      invalidatedCalls.push({ queryKey: filters?.queryKey, refetchType: filters?.refetchType });
      return origInvalidate(filters as Parameters<typeof origInvalidate>[0]);
    }) as typeof queryClient.invalidateQueries;

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [DOC_ID],
    });

    const docsInvalidation = invalidatedCalls.find(
      (call) => JSON.stringify(call.queryKey) === JSON.stringify(inkadeQueryKeys.documentsPrefix()),
    );
    expect(docsInvalidation).toBeDefined();
    expect(docsInvalidation?.refetchType).toBeUndefined();
  });

  test("online sync tick monotonically upgrades stale v1 rows to synced v2 without dropping server-only docs", async () => {
    const queryClient = new QueryClient();
    const inboxKey = inkadeQueryKeys.documents({ spaceId: SPACE_ID, limit: 500 });
    const serverOnlyDoc = { ...makeDoc("fresh REST doc", 1), id: asDocumentId("doc_rest_only") };
    queryClient.setQueryData(inboxKey, [makeDoc("stale v1", 1), serverOnlyDoc]);
    const store = await seedReplica("synced v2", 2);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    const hydrated = queryClient.getQueryData<readonly DocumentRecord[]>(inboxKey);
    expect(hydrated?.map((d) => `${d.id}:${d.title}:v${d.version}`)).toEqual([
      `${DOC_ID}:synced v2:v2`,
      "doc_rest_only:fresh REST doc:v1",
    ]);
  });
});
