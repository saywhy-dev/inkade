import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type InboxFeedResponse,
  type Space,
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
      scopeRootType: "document",
      scopeRootId: DOC_ID,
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
    queryClient.invalidateQueries = (filters, options) => {
      invalidatedCalls.push({ queryKey: filters?.queryKey, refetchType: filters?.refetchType });
      return origInvalidate(filters, options);
    };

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

  test("syncs infinite and single inbox-feed caches from optimistic/replica updates and invalidates inboxFeed only when settled", async () => {
    const queryClient = new QueryClient();
    const inboxSpaceId = asSpaceId("spc_inbox");
    const clipId = asDocumentId("doc_inbox_sync_clip");
    const inboxSpace: Space = {
      id: inboxSpaceId,
      workspaceId: asWorkspaceId("ws_hydrate"),
      parentId: null,
      name: "Inbox",
      slug: "inbox",
      icon: "inbox",
      color: "slate",
      defaultKind: "clip",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T09:00:00.000Z",
    };
    const clipV1: DocumentRecord = {
      ...makeDoc("Clip One", 1),
      id: clipId,
      spaceId: inboxSpaceId,
      kind: "clip",
      triage: { archived: false, snoozedUntil: null, markedUnread: false },
    };
    const store = new MemoryReplicaStore("hydrate-inbox-feed");
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", inboxSpaceId, inboxSpace, {
        spaceId: inboxSpaceId,
        scopeRootType: "space",
        scopeRootId: inboxSpaceId,
        version: 1,
        updatedAt: inboxSpace.updatedAt,
      }),
      buildReplicaEntityRecord("document", clipId, clipV1, {
        spaceId: inboxSpaceId,
        scopeRootType: "document",
        scopeRootId: clipId,
        version: 1,
        updatedAt: clipV1.updatedAt,
      }),
    ]);

    const feedInfiniteKey = [...inkadeQueryKeys.inboxFeed({ includeRead: true, limit: 100 }), "infinite"] as const;
    const feedSingleKey = inkadeQueryKeys.inboxFeed({ includeRead: true });
    const commentReply = {
      kind: "comment_reply" as const,
      id: "comment_reply:cmt_1",
      commentId: asEntityCommentId("cmt_1"),
      parentId: null,
      targetType: "document" as const,
      targetId: DOC_ID,
      targetTitle: "Other Doc",
      spaceId: SPACE_ID,
      anchorKind: "entity" as const,
      quote: "",
      authorType: "agent" as const,
      authorName: "Agent",
      bodyMarkdown: "Reviewed",
      commentStatus: "open" as const,
      updatedAt: "2026-12-09T10:01:00.000Z",
      isRead: false,
    };
    const seedResponse = (doc: DocumentRecord): InboxFeedResponse => ({
      items: [
        {
          kind: "triage",
          id: `triage:${doc.id}`,
          documentId: doc.id,
          spaceId: doc.spaceId,
          documentKind: doc.kind,
          title: doc.title,
          updatedAt: doc.updatedAt,
          isRead: false,
          document: doc,
        },
        commentReply,
      ],
      nextCursor: null,
      counts: { total: 2, unread: 2, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 1 },
    });
    queryClient.setQueryData(feedInfiniteKey, { pages: [seedResponse(clipV1)], pageParams: [undefined] });
    queryClient.setQueryData(feedSingleKey, seedResponse(clipV1));

    // Optimistic archive updates cached infinite/single feed items synchronously while keeping comment_reply.
    const clipArchivedOpt: DocumentRecord = {
      ...clipV1,
      spaceId: SPACE_ID,
      triage: { archived: true, snoozedUntil: null, markedUnread: false },
      updatedAt: "2026-12-09T10:05:00.000Z",
    };
    const prevEntity = await store.getEntity<DocumentRecord>("document", clipId);
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", clipId, clipArchivedOpt, {
        existing: prevEntity,
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: clipId,
        version: 1,
        updatedAt: clipArchivedOpt.updatedAt,
      }),
    ]);
    await hydrateDocumentListsFromReplica(queryClient, store);

    const afterOpt = queryClient.getQueryData<{ pages: InboxFeedResponse[] }>(feedInfiniteKey);
    const optTriage = afterOpt?.pages[0]?.items.find((it) => it.kind === "triage");
    expect(optTriage?.kind === "triage" ? optTriage.document.triage?.archived : null).toBe(true);
    expect(optTriage?.isRead).toBe(true);
    expect(afterOpt?.pages[0]?.items.some((it) => it.kind === "comment_reply")).toBe(true);

    // Online pull of v2 with stale v1 in cache upgrades feed monotonically and emits inboxFeedPrefix invalidation only once settled.
    queryClient.setQueryData(feedInfiniteKey, { pages: [seedResponse(clipV1)], pageParams: [undefined] });
    const clipV2: DocumentRecord = { ...clipArchivedOpt, version: 2, updatedAt: "2026-12-09T10:06:00.000Z" };
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", clipId, clipV2, {
        existing: await store.getEntity<DocumentRecord>("document", clipId),
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: clipId,
        version: 2,
        updatedAt: clipV2.updatedAt,
      }),
    ]);
    const invalidatedKeys: string[] = [];
    const origInv = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters, opts) => {
      invalidatedKeys.push(JSON.stringify(filters?.queryKey));
      return origInv(filters, opts);
    };

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      hasPendingOutbox: true,
      changedDocumentIds: [clipId],
    });
    const afterPending = queryClient.getQueryData<{ pages: InboxFeedResponse[] }>(feedInfiniteKey);
    const upgradedTriage = afterPending?.pages[0]?.items.find((it) => it.kind === "triage");
    expect(upgradedTriage?.kind === "triage" ? upgradedTriage.document.version : 0).toBe(2);
    expect(invalidatedKeys).not.toContain(JSON.stringify(inkadeQueryKeys.inboxFeedPrefix()));

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      hasPendingOutbox: false,
      changedDocumentIds: [clipId],
    });
    expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.inboxFeedPrefix()));
  });
});
