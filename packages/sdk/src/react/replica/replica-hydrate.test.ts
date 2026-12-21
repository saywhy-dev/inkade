import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type DocumentRecord,
  type InboxFeedResponse,
  type Space,
  type TaskRecord,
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

  test("equal-version serverAuthoritative (syncSeq > 0) replica refreshes cached document, list, inbox feed, and task while lower version does not", async () => {
    const store = new MemoryReplicaStore("hydrate-server-auth-equal-ver");
    const authDoc = makeDoc("Server Authoritative Equal v2", 2);
    const taskId = asTaskId("tsk_eq_auth_1");
    const task: TaskRecord = {
      id: taskId,
      workspaceId: asWorkspaceId("ws_hydrate"),
      spaceId: SPACE_ID,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "EQ-1",
      orderKey: "a0",
      title: "Server Authoritative Task v2",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wfs_todo"),
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 2,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
    };
    await store.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", DOC_ID, authDoc, {
          spaceId: SPACE_ID,
          scopeRootType: "document",
          scopeRootId: DOC_ID,
          version: 2,
          updatedAt: authDoc.updatedAt,
        }),
        syncSeq: 10,
      },
      {
        ...buildReplicaEntityRecord("task", taskId, task, {
          spaceId: SPACE_ID,
          scopeRootType: "task",
          scopeRootId: taskId,
          version: 2,
          updatedAt: task.updatedAt,
        }),
        syncSeq: 11,
      },
    ]);
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_eq_auth",
      lastSeq: 11,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cachedStaleDoc = makeDoc("Stale Equal v2", 2);
    const cachedStaleTask: TaskRecord = { ...task, title: "Stale Equal Task v2" };
    const listKey = inkadeQueryKeys.documents({ spaceId: SPACE_ID });
    const feedKey = inkadeQueryKeys.inboxFeed({ includeRead: true });
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), cachedStaleDoc);
    queryClient.setQueryData(listKey, [cachedStaleDoc]);
    queryClient.setQueryData(feedKey, {
      items: [
        {
          kind: "triage",
          id: `triage:${DOC_ID}`,
          documentId: DOC_ID,
          spaceId: SPACE_ID,
          documentKind: "article",
          title: cachedStaleDoc.title,
          updatedAt: cachedStaleDoc.updatedAt,
          isRead: false,
          document: cachedStaleDoc,
        },
      ],
      nextCursor: null,
      counts: { total: 1, unread: 1, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
    } satisfies InboxFeedResponse);
    queryClient.setQueryData(inkadeQueryKeys.task(taskId), cachedStaleTask);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title).toBe(
      "Server Authoritative Equal v2",
    );
    expect(queryClient.getQueryData<readonly DocumentRecord[]>(listKey)?.[0]?.title).toBe(
      "Server Authoritative Equal v2",
    );
    const firstItem = queryClient.getQueryData<InboxFeedResponse>(feedKey)?.items[0];
    expect(firstItem?.kind === "triage" ? firstItem.title : null).toBe(
      "Server Authoritative Equal v2",
    );
    expect(queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskId))?.title).toBe(
      "Server Authoritative Task v2",
    );

    // Strictly newer online cache version (v3) must NOT be rolled back by v2 serverAuthoritative replica.
    const newerDoc = makeDoc("Newer Online v3", 3);
    const newerTask: TaskRecord = { ...task, title: "Newer Online Task v3", version: 3 };
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), newerDoc);
    queryClient.setQueryData(listKey, [newerDoc]);
    queryClient.setQueryData(feedKey, {
      items: [
        {
          kind: "triage",
          id: `triage:${DOC_ID}`,
          documentId: DOC_ID,
          spaceId: SPACE_ID,
          documentKind: "article",
          title: newerDoc.title,
          updatedAt: newerDoc.updatedAt,
          isRead: false,
          document: newerDoc,
        },
      ],
      nextCursor: null,
      counts: { total: 1, unread: 1, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
    } satisfies InboxFeedResponse);
    queryClient.setQueryData(inkadeQueryKeys.task(taskId), newerTask);

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title).toBe(
      "Newer Online v3",
    );
    expect(queryClient.getQueryData<readonly DocumentRecord[]>(listKey)?.[0]?.title).toBe(
      "Newer Online v3",
    );
    const newerItem = queryClient.getQueryData<InboxFeedResponse>(feedKey)?.items[0];
    expect(newerItem?.kind === "triage" ? newerItem.title : null).toBe(
      "Newer Online v3",
    );
    expect(queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(taskId))?.title).toBe(
      "Newer Online Task v3",
    );
  });

  test("pulledNow: true with strictly lower version (v2) never rolls back cached v3 across documents list, inbox-feed, tasks list, or task(id)", async () => {
    const store = new MemoryReplicaStore("hydrate-pulled-now-no-rollback");
    const taskId = asTaskId("tsk_pn_guard_1");
    const docV2 = makeDoc("Stale Pulled Doc v2", 2);
    const taskV2: TaskRecord = {
      id: taskId,
      workspaceId: asWorkspaceId("ws_hydrate"),
      spaceId: SPACE_ID,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "PN-1",
      orderKey: "a0",
      title: "Stale Pulled Task v2",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wfs_todo"),
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 2,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
    };
    await store.applyEntriesMonotonic(
      [
        {
          ...buildReplicaEntityRecord("document", DOC_ID, docV2, {
            spaceId: SPACE_ID,
            scopeRootType: "document",
            scopeRootId: DOC_ID,
            version: 2,
            updatedAt: docV2.updatedAt,
          }),
          syncSeq: 20,
        },
        {
          ...buildReplicaEntityRecord("task", taskId, taskV2, {
            spaceId: SPACE_ID,
            scopeRootType: "task",
            scopeRootId: taskId,
            version: 2,
            updatedAt: taskV2.updatedAt,
          }),
          syncSeq: 21,
        },
      ],
      [],
      {
        key: "primary",
        syncEpoch: "ep_pn",
        lastSeq: 21,
        scopeHash: null,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: null,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: null,
      },
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const docV3 = makeDoc("Live REST Doc v3", 3);
    const taskV3: TaskRecord = { ...taskV2, title: "Live REST Task v3", version: 3 };
    const docListKey = inkadeQueryKeys.documents({ spaceId: SPACE_ID });
    const feedKey = inkadeQueryKeys.inboxFeed({ includeRead: true });
    const tasksListKey = inkadeQueryKeys.tasks({ spaceId: SPACE_ID });
    const taskDetailKey = inkadeQueryKeys.task(taskId);
    const docDetailKey = inkadeQueryKeys.document(DOC_ID);
    const seedFeed = (doc: DocumentRecord): InboxFeedResponse => ({
      items: [
        {
          kind: "triage",
          id: `triage:${DOC_ID}`,
          documentId: DOC_ID,
          spaceId: SPACE_ID,
          documentKind: "article",
          title: doc.title,
          updatedAt: doc.updatedAt,
          isRead: false,
          document: doc,
        },
      ],
      nextCursor: null,
      counts: { total: 1, unread: 1, triage: 1, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
    });

    const { QueryObserver } = await import("@tanstack/react-query");
    const mount = (key: readonly unknown[], data: unknown) => {
      queryClient.setQueryData(key, data);
      const obs = new QueryObserver(queryClient, {
        queryKey: key,
        queryFn: () => new Promise(() => undefined),
        staleTime: Infinity,
      });
      return obs.subscribe(() => undefined);
    };
    const unsubs = [
      mount(docDetailKey, docV3),
      mount(docListKey, [docV3]),
      mount(feedKey, seedFeed(docV3)),
      mount(tasksListKey, [taskV3]),
      mount(taskDetailKey, taskV3),
    ];

    try {
      // pulledNow: true with older v2 delta must NOT roll back any v3 cache.
      await hydrateQueryClientFromReplica(queryClient, store, {
        online: true,
        changedDocumentIds: [DOC_ID],
        delta: {
          upserts: [
            { entityType: "document", entityId: DOC_ID },
            { entityType: "task", entityId: taskId },
          ],
        },
      });
      expect(queryClient.getQueryData<DocumentRecord>(docDetailKey)?.version).toBe(3);
      expect(queryClient.getQueryData<readonly DocumentRecord[]>(docListKey)?.[0]?.version).toBe(3);
      const feedAfterV2 = queryClient.getQueryData<InboxFeedResponse>(feedKey)?.items[0];
      expect(feedAfterV2?.kind === "triage" ? feedAfterV2.document.version : 0).toBe(3);
      expect(queryClient.getQueryData<readonly TaskRecord[]>(tasksListKey)?.[0]?.version).toBe(3);
      expect(queryClient.getQueryData<TaskRecord>(taskDetailKey)?.version).toBe(3);

      // Same-version v3 server-authoritative delta MUST refresh all caches cleanly.
      const docV3Auth = makeDoc("Server Authoritative Doc v3", 3);
      const taskV3Auth: TaskRecord = { ...taskV3, title: "Server Authoritative Task v3" };
      await store.applyEntriesMonotonic([
        {
          ...buildReplicaEntityRecord("document", DOC_ID, docV3Auth, {
            spaceId: SPACE_ID,
            scopeRootType: "document",
            scopeRootId: DOC_ID,
            version: 3,
            updatedAt: docV3Auth.updatedAt,
          }),
          syncSeq: 22,
        },
        {
          ...buildReplicaEntityRecord("task", taskId, taskV3Auth, {
            spaceId: SPACE_ID,
            scopeRootType: "task",
            scopeRootId: taskId,
            version: 3,
            updatedAt: taskV3Auth.updatedAt,
          }),
          syncSeq: 23,
        },
      ]);
      await hydrateQueryClientFromReplica(queryClient, store, {
        online: true,
        changedDocumentIds: [DOC_ID],
        delta: {
          upserts: [
            { entityType: "document", entityId: DOC_ID },
            { entityType: "task", entityId: taskId },
          ],
        },
      });
      expect(queryClient.getQueryData<DocumentRecord>(docDetailKey)?.title).toBe(
        "Server Authoritative Doc v3",
      );
      expect(queryClient.getQueryData<readonly DocumentRecord[]>(docListKey)?.[0]?.title).toBe(
        "Server Authoritative Doc v3",
      );
      const feedAfterV3 = queryClient.getQueryData<InboxFeedResponse>(feedKey)?.items[0];
      expect(feedAfterV3?.kind === "triage" ? feedAfterV3.title : null).toBe(
        "Server Authoritative Doc v3",
      );
      expect(queryClient.getQueryData<readonly TaskRecord[]>(tasksListKey)?.[0]?.title).toBe(
        "Server Authoritative Task v3",
      );
      expect(queryClient.getQueryData<TaskRecord>(taskDetailKey)?.title).toBe(
        "Server Authoritative Task v3",
      );
    } finally {
      for (const unsub of unsubs) unsub();
    }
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
      guidanceDocId: null,
    };
    const clipV1: DocumentRecord = {
      ...makeDoc("Clip One", 1),
      id: clipId,
      spaceId: inboxSpaceId,
      kind: "clip",
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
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
      triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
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

  test("online non-doc hydration preserves error and unsettled infinite task caches while hydrating settled and offline caches", async () => {
    const store = new MemoryReplicaStore("hydrate-task-error");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 5,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });
    const taskId = asTaskId("tsk_hydrate_err_1");
    const task: TaskRecord = {
      id: taskId,
      workspaceId: asWorkspaceId("ws_hydrate"),
      spaceId: SPACE_ID,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "TSK-1",
      orderKey: "a0",
      title: "Replica Task",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wfs_todo"),
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
    };
    await store.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("task", taskId, task, {
          spaceId: SPACE_ID,
          scopeRootType: "task",
          scopeRootId: taskId,
          version: 1,
          updatedAt: task.updatedAt,
        }),
        syncSeq: 5,
      },
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const errorKey = [...inkadeQueryKeys.tasks({ includeCompleted: true }), "infinite"] as const;
    const settledKey = [...inkadeQueryKeys.tasks({ spaceId: SPACE_ID }), "infinite"] as const;

    // Simulate an authoritative HTTP 500 error on the infinite tasks query.
    await queryClient
      .fetchInfiniteQuery({
        queryKey: errorKey,
        initialPageParam: 0,
        queryFn: () => Promise.reject(new Error("Simulated tasks 500")),
        getNextPageParam: () => undefined,
      })
      .catch(() => undefined);
    expect(queryClient.getQueryState(errorKey)?.status).toBe("error");
    expect(queryClient.getQueryData(errorKey)).toBeUndefined();

    // Seed a settled query that previously succeeded online.
    queryClient.setQueryData(settledKey, {
      pages: [{ tasks: [], total: 0, hasMore: false }],
      pageParams: [0],
    });

    await hydrateQueryClientFromReplica(queryClient, store, { online: true });

    // Authoritative HTTP 500 error must NOT be masked into success by background replica hydration.
    expect(queryClient.getQueryState(errorKey)?.status).toBe("error");
    expect(queryClient.getQueryData(errorKey)).toBeUndefined();
    // Settled online query receives the synced task update.
    const settledData = queryClient.getQueryData<{ pages: Array<{ tasks: TaskRecord[] }> }>(settledKey);
    expect(settledData?.pages[0]?.tasks.map((t) => t.id)).toEqual([taskId]);

    // Offline hydration still serves replica tasks for previously errored/empty queries.
    await hydrateQueryClientFromReplica(queryClient, store, { online: false });
    const offlineData = queryClient.getQueryData<{ pages: Array<{ tasks: TaskRecord[] }> }>(errorKey);
    expect(offlineData?.pages[0]?.tasks.map((t) => t.id)).toEqual([taskId]);
  });

  test("online hydration never overwrites error-state commentList, spaces, docList, or docDetail queries", async () => {
    const store = await seedReplica("Server Doc", 2);
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_err_guard",
      lastSeq: 9,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });
    const space: Space = {
      id: SPACE_ID,
      workspaceId: asWorkspaceId("ws_hydrate"),
      parentId: null,
      name: "Research",
      slug: "research",
      icon: "book",
      color: "indigo",
      defaultKind: "article",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T09:00:00.000Z",
      guidanceDocId: null,
    };
    const commentId = asEntityCommentId("cmt_err_guard_1");
    await store.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("space", SPACE_ID, space, {
          spaceId: SPACE_ID,
          scopeRootType: "space",
          scopeRootId: SPACE_ID,
          version: 1,
          updatedAt: space.updatedAt,
        }),
        syncSeq: 8,
      },
      {
        ...buildReplicaEntityRecord(
          "entity_comment",
          commentId,
          {
            id: commentId,
            workspaceId: asWorkspaceId("ws_hydrate"),
            spaceId: SPACE_ID,
            targetType: "document",
            targetId: DOC_ID,
            parentId: null,
            anchorKind: "entity",
            anchor: null,
            bodyMarkdown: "Cached comment",
            bodyText: "Cached comment",
            color: null,
            status: "open",
            authorType: "human",
            authorId: null,
            authorName: "Owner",
            bindingId: null,
            trustTier: "owner_authored",
            version: 1,
            deletedAt: null,
            createdAt: "2026-12-09T10:00:00.000Z",
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
          {
            spaceId: SPACE_ID,
            scopeRootType: "document",
            scopeRootId: DOC_ID,
            version: 1,
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
        ),
        syncSeq: 9,
      },
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spacesKey = inkadeQueryKeys.spaces(false);
    const docListKey = inkadeQueryKeys.documents({});
    const docDetailKey = inkadeQueryKeys.document(DOC_ID);
    const commentsKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: DOC_ID });
    for (const key of [spacesKey, docListKey, docDetailKey, commentsKey]) {
      await queryClient
        .fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error("Simulated 500")) })
        .catch(() => undefined);
    }

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [DOC_ID],
    });

    for (const key of [spacesKey, docListKey, docDetailKey, commentsKey]) {
      expect(queryClient.getQueryState(key)?.status).toBe("error");
      expect(queryClient.getQueryData(key)).toBeUndefined();
    }

    // Offline hydration continues to serve replica fallback cleanly.
    await hydrateQueryClientFromReplica(queryClient, store, { online: false });
    expect(queryClient.getQueryState(spacesKey)?.status).toBe("success");
    expect(queryClient.getQueryState(docListKey)?.status).toBe("success");
    expect(queryClient.getQueryState(docDetailKey)?.status).toBe("success");
    expect(queryClient.getQueryState(commentsKey)?.status).toBe("success");
  });

  test("computes accurate hasMore pagination flags for infinite task lists, skips sentinel subtask keys, and paginates comment feeds", async () => {
    const store = await seedReplica("Paginated Host", 1);
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_page_sync",
      lastSeq: 12,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });

    const mkTask = (id: string, title: string, orderKey: string): TaskRecord => ({
      id: asTaskId(id),
      workspaceId: asWorkspaceId("ws_hydrate"),
      spaceId: SPACE_ID,
      projectId: null,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: id.toUpperCase(),
      orderKey,
      title,
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wfs_todo"),
      cancelRevertStatusId: null,
      priority: "none",
      assigneeId: null,
      delegatedBindingId: null,
      reporterId: null,
      estimate: null,
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
      dueDate: null,
      dueTimeMin: null,
      timezone: "UTC",
      recurrenceRule: null,
      recurrenceMode: "schedule",
      spawnedNextTaskId: null,
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: null,
      tags: [],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
    });

    const t1 = mkTask("tsk_page_1", "Page Task 1", "a0");
    const t2 = mkTask("tsk_page_2", "Page Task 2", "a1");
    const mkComment = (id: string, body: string, createdAt: string) => ({
      id: asEntityCommentId(id),
      workspaceId: asWorkspaceId("ws_hydrate"),
      spaceId: SPACE_ID,
      targetType: "document" as const,
      targetId: DOC_ID,
      parentId: null,
      anchorKind: "entity" as const,
      anchor: null,
      bodyMarkdown: body,
      bodyText: body,
      color: null,
      status: "open" as const,
      authorType: "human" as const,
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      trustTier: "owner_authored" as const,
      version: 1,
      deletedAt: null,
      createdAt,
      updatedAt: createdAt,
    });

    await store.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("task", t1.id, t1, {
          spaceId: SPACE_ID,
          scopeRootType: "task",
          scopeRootId: t1.id,
          version: 1,
          updatedAt: t1.updatedAt,
        }),
        syncSeq: 10,
      },
      {
        ...buildReplicaEntityRecord("task", t2.id, t2, {
          spaceId: SPACE_ID,
          scopeRootType: "task",
          scopeRootId: t2.id,
          version: 1,
          updatedAt: t2.updatedAt,
        }),
        syncSeq: 11,
      },
      {
        ...buildReplicaEntityRecord(
          "entity_comment",
          asEntityCommentId("cmt_pg_1"),
          mkComment("cmt_pg_1", "C1", "2026-12-09T10:00:00.000Z"),
          {
            spaceId: SPACE_ID,
            scopeRootType: "document",
            scopeRootId: DOC_ID,
            version: 1,
            updatedAt: "2026-12-09T10:00:00.000Z",
          },
        ),
        syncSeq: 12,
      },
      {
        ...buildReplicaEntityRecord(
          "entity_comment",
          asEntityCommentId("cmt_pg_2"),
          mkComment("cmt_pg_2", "C2", "2026-12-09T10:01:00.000Z"),
          {
            spaceId: SPACE_ID,
            scopeRootType: "document",
            scopeRootId: DOC_ID,
            version: 1,
            updatedAt: "2026-12-09T10:01:00.000Z",
          },
        ),
        syncSeq: 13,
      },
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const infiniteKey = [...inkadeQueryKeys.tasks({ spaceId: SPACE_ID, limit: 1 }), "infinite"] as const;
    const exactFitInfKey = [...inkadeQueryKeys.tasks({ spaceId: SPACE_ID, limit: 2 }), "infinite"] as const;
    const sentinelSubtaskKey = inkadeQueryKeys.taskSubtasks("__draft__" as never);
    const realSubtaskKey = inkadeQueryKeys.taskSubtasks(t1.id);
    const commentPageKey = [
      ...inkadeQueryKeys.entityComments({ targetType: "document", targetId: DOC_ID, offset: 0, limit: 1 }),
      "page",
    ] as const;
    const commentTailPageKey = [
      ...inkadeQueryKeys.entityComments({ targetType: "document", targetId: DOC_ID, offset: 1, limit: 1 }),
      "page",
    ] as const;

    queryClient.setQueryData(infiniteKey, { pages: [], pageParams: [] });
    queryClient.setQueryData(exactFitInfKey, { pages: [], pageParams: [] });
    queryClient.setQueryData(sentinelSubtaskKey, [t2]);
    queryClient.setQueryData(realSubtaskKey, [t2]);
    queryClient.setQueryData(commentPageKey, { comments: [], total: 0, hasMore: false });
    queryClient.setQueryData(commentTailPageKey, { comments: [], total: 0, hasMore: true });

    await hydrateQueryClientFromReplica(queryClient, store, { online: false });

    const infData = queryClient.getQueryData<{
      pages: Array<{ tasks: TaskRecord[]; total: number; hasMore: boolean }>;
    }>(infiniteKey);
    expect(infData?.pages[0]?.tasks).toHaveLength(1);
    expect(infData?.pages[0]?.total).toBe(2);
    expect(infData?.pages[0]?.hasMore).toBe(true);
    const exactInfData = queryClient.getQueryData<{
      pages: Array<{ tasks: TaskRecord[]; total: number; hasMore: boolean }>;
    }>(exactFitInfKey);
    expect(exactInfData?.pages[0]?.tasks).toHaveLength(2);
    expect(exactInfData?.pages[0]?.hasMore).toBe(false);
    expect(queryClient.getQueryData(sentinelSubtaskKey)).toEqual([t2]);
    expect(queryClient.getQueryData(realSubtaskKey)).toEqual([]);

    const cmtData = queryClient.getQueryData<{ comments: unknown[]; total: number; hasMore: boolean }>(
      commentPageKey,
    );
    expect(cmtData?.comments).toHaveLength(1);
    expect(cmtData?.total).toBe(2);
    expect(cmtData?.hasMore).toBe(true);
    const cmtTailData = queryClient.getQueryData<{ comments: unknown[]; total: number; hasMore: boolean }>(
      commentTailPageKey,
    );
    expect(cmtTailData?.comments).toHaveLength(1);
    expect(cmtTailData?.hasMore).toBe(false);
  });

  test("Wave 2B: template kind filtering, daily outline hydration, workspace summary, and empty-doc bootstrap", async () => {
    // 0. Unbootstrapped empty store leaves space/project/workflow/schema/view/template/doc caches untouched; invalid template & non-string outline-nodes keys ignored
    const emptyStore = new MemoryReplicaStore("hydrate-empty-unboot");
    const emptyClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const bogusTplKey = ["inkade", "templates"] as const;
    const bogusTplPayloadKey = ["inkade", "templates", "bad"] as const;
    const bogusOutlineKey = ["inkade", "outline-nodes", 123] as const;
    emptyClient.setQueryData(bogusTplKey, ["keep"]);
    emptyClient.setQueryData(bogusTplPayloadKey, ["keep-payload"]);
    emptyClient.setQueryData(bogusOutlineKey, []);
    await hydrateQueryClientFromReplica(emptyClient, emptyStore, { online: false });
    expect(emptyClient.getQueryData(inkadeQueryKeys.spaces(false))).toBeUndefined();
    expect(emptyClient.getQueryData(inkadeQueryKeys.projects({}))).toBeUndefined();
    expect(emptyClient.getQueryData(inkadeQueryKeys.workflowStates({}))).toBeUndefined();
    expect(emptyClient.getQueryData(inkadeQueryKeys.propertySchemas({}))).toBeUndefined();
    expect(emptyClient.getQueryData(inkadeQueryKeys.savedViews())).toBeUndefined();
    expect(emptyClient.getQueryData(inkadeQueryKeys.templates(undefined))).toBeUndefined();
    expect(emptyClient.getQueryData(bogusTplKey)).toEqual(["keep"]);
    expect(emptyClient.getQueryData(bogusTplPayloadKey)).toEqual(["keep-payload"]);

    // Same empty store once bootstrapped fills empty lists (online error status still guarded, offline overwrites, omitted updatedAt -> 0)
    await emptyStore.putMeta({
      key: "primary",
      syncEpoch: "ep_empty",
      lastSeq: 1,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });
    const bootClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    bootClient.setQueryData(inkadeQueryKeys.outlineNodes(DOC_ID), []);
    await hydrateQueryClientFromReplica(bootClient, emptyStore, { online: true });
    expect(bootClient.getQueryData(inkadeQueryKeys.spaces(false))).toEqual([]);
    expect(bootClient.getQueryData(inkadeQueryKeys.spaces(true))).toEqual([]);
    expect(bootClient.getQueryData(inkadeQueryKeys.projects({}))).toEqual([]);
    expect(bootClient.getQueryData(inkadeQueryKeys.workflowStates({}))).toEqual([]);
    expect(bootClient.getQueryData(inkadeQueryKeys.propertySchemas({}))).toEqual([]);
    expect(bootClient.getQueryData(inkadeQueryKeys.savedViews())).toEqual([]);
    expect(bootClient.getQueryData(inkadeQueryKeys.templates(undefined))).toEqual([]);
    expect(bootClient.getQueryState(inkadeQueryKeys.spaces(false))?.dataUpdatedAt).toBe(0);

    // Non-empty entities on an unbootstrapped store still populate list caches via || guards
    const seededUnboot = new MemoryReplicaStore("hydrate-seeded-unboot");
    const spcItem: Space = {
      id: SPACE_ID,
      workspaceId: asWorkspaceId("ws_hydrate"),
      parentId: null,
      slug: "research",
      name: "Research",
      sortOrder: 0,
      archivedAt: null,
      guidanceDocId: null,
      createdAt: "2026-12-09T09:00:00.000Z",
      updatedAt: "2026-12-09T09:00:00.000Z",
      icon: null,
      color: null,
      defaultKind: null,
    };
    await seededUnboot.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", SPACE_ID, spcItem, {
        spaceId: SPACE_ID,
        scopeRootType: "space",
        scopeRootId: SPACE_ID,
        updatedAt: spcItem.updatedAt,
      }),
    ]);
    const partialClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await hydrateQueryClientFromReplica(partialClient, seededUnboot, { online: true, updatedAt: 4242 });
    expect(partialClient.getQueryData(inkadeQueryKeys.spaces(false))).toHaveLength(1);
    expect(partialClient.getQueryState(inkadeQueryKeys.spaces(false))?.dataUpdatedAt).toBe(4242);

    const store = new MemoryReplicaStore("hydrate-daily-template");
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_dt",
      lastSeq: 3,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });

    const dailyDate = "2026-12-10";
    const dailyDoc: DocumentRecord = {
      ...makeDoc("Daily 2026-12-10", 2),
      id: asDocumentId("doc_daily_h"),
      kind: "outline",
      dailyDate,
      contentMarkdown: "",
      contentText: "",
    };
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", dailyDoc.id, dailyDoc, {
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: dailyDoc.id,
        version: 2,
        updatedAt: dailyDoc.updatedAt,
      }),
      buildReplicaEntityRecord(
        "document_template",
        "tpl_1",
        {
          id: "tpl_1",
          workspaceId: asWorkspaceId("ws_hydrate"),
          name: "Article Tpl",
          kind: "article",
          contentMarkdown: "# Tpl",
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        },
        { scopeRootType: "workspace", scopeRootId: asWorkspaceId("ws_hydrate"), updatedAt: "2026-12-09T09:00:00.000Z" },
      ),
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const articleTplKey = inkadeQueryKeys.templates("article");
    const bogusLen4TplKey = ["inkade", "templates", { kind: "article" }, "extra"] as const;
    const orphanOutlineDocId = asDocumentId("doc_orphan_outline_only");
    const commentOnlyDocId = asDocumentId("doc_comment_only");
    const dailyKey = inkadeQueryKeys.dailyOutline(dailyDate);
    const summaryKey = inkadeQueryKeys.workspaceSummary();
    await store.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "entity_comment",
        "cmt_orphan_1",
        {
          id: asEntityCommentId("cmt_orphan_1"),
          workspaceId: asWorkspaceId("ws_hydrate"),
          spaceId: SPACE_ID,
          targetType: "document" as const,
          targetId: orphanOutlineDocId,
          parentId: null,
          anchorKind: "entity" as const,
          anchor: null,
          bodyMarkdown: "orphan comment",
          bodyText: "orphan comment",
          color: null,
          status: "open" as const,
          authorType: "human" as const,
          authorId: null,
          authorName: "Owner",
          bindingId: null,
          trustTier: "owner_authored" as const,
          version: 1,
          deletedAt: null,
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        },
        { scopeRootType: "document", scopeRootId: orphanOutlineDocId, updatedAt: "2026-12-09T09:00:00.000Z" },
      ),
    ]);
    queryClient.getQueryCache().build(queryClient, { queryKey: articleTplKey });
    queryClient.setQueryData(bogusLen4TplKey, ["keep-len4"]);
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(orphanOutlineDocId), []);
    queryClient.setQueryData(dailyKey, { document: { ...dailyDoc, version: 1 }, nodes: [], created: false });
    queryClient.setQueryData(summaryKey, null);

    await hydrateQueryClientFromReplica(queryClient, store, { online: false, updatedAt: 1234 });

    expect(queryClient.getQueryData(bogusLen4TplKey)).toEqual(["keep-len4"]);
    expect(queryClient.getQueryData<Array<{ kind: string }>>(articleTplKey)).toHaveLength(1);
    const dailyData = queryClient.getQueryData<{ document: DocumentRecord }>(dailyKey);
    expect(dailyData?.document.version).toBe(2);
    expect(queryClient.getQueryState(dailyKey)?.dataUpdatedAt).toBe(1234);
    expect(queryClient.getQueryData(summaryKey)).not.toBeNull();

    // Unbootstrapped store with comments only (doc=null) hydrates comment cache while doc=null & 0 comments does not; online error daily keeps error
    const commentUnboot = new MemoryReplicaStore("hydrate-comment-unboot");
    await commentUnboot.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "entity_comment",
        "cmt_only_1",
        {
          id: asEntityCommentId("cmt_only_1"),
          workspaceId: asWorkspaceId("ws_hydrate"),
          spaceId: SPACE_ID,
          targetType: "document" as const,
          targetId: commentOnlyDocId,
          parentId: null,
          anchorKind: "entity" as const,
          anchor: null,
          bodyMarkdown: "hi",
          bodyText: "hi",
          color: null,
          status: "open" as const,
          authorType: "human" as const,
          authorId: null,
          authorName: "Owner",
          bindingId: null,
          trustTier: "owner_authored" as const,
          version: 1,
          deletedAt: null,
          createdAt: "2026-12-09T09:00:00.000Z",
          updatedAt: "2026-12-09T09:00:00.000Z",
        },
        { scopeRootType: "document", scopeRootId: commentOnlyDocId, updatedAt: "2026-12-09T09:00:00.000Z" },
      ),
    ]);
    const cmtClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const missingDocId = asDocumentId("doc_no_comments_either");
    await hydrateQueryClientFromReplica(cmtClient, commentUnboot, {
      online: true,
      changedDocumentIds: [commentOnlyDocId, missingDocId],
    });
    expect(cmtClient.getQueryData<unknown[]>(inkadeQueryKeys.entityComments({ targetType: "document", targetId: commentOnlyDocId }))).toHaveLength(1);
    expect(cmtClient.getQueryData(inkadeQueryKeys.entityComments({ targetType: "document", targetId: missingDocId }))).toBeUndefined();

    // Online error-state dailyOutline stays untouched
    const errDailyClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      await errDailyClient.fetchQuery({ queryKey: dailyKey, queryFn: () => Promise.reject(new Error("daily err")) });
    } catch {
      // intentional-fallback: establish error status
    }
    await hydrateQueryClientFromReplica(errDailyClient, store, { online: true });
    expect(errDailyClient.getQueryState(dailyKey)?.status).toBe("error");

    // Unbootstrapped store with 1 doc still hydrates documents list
    const unbootDocOnly = new MemoryReplicaStore("hydrate-doc-only-unboot");
    await unbootDocOnly.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", dailyDoc.id, dailyDoc, {
        spaceId: SPACE_ID,
        scopeRootType: "document",
        scopeRootId: dailyDoc.id,
        version: 2,
        updatedAt: dailyDoc.updatedAt,
      }),
    ]);
    const docListClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    docListClient.setQueryData(inkadeQueryKeys.documents({ spaceId: SPACE_ID }), []);
    await hydrateQueryClientFromReplica(docListClient, unbootDocOnly, { online: false });
    expect(docListClient.getQueryData<DocumentRecord[]>(inkadeQueryKeys.documents({ spaceId: SPACE_ID }))).toHaveLength(1);

    // First populate empty list caches with current meta so unchanged re-hydration triggers 0 daily invalidations
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    const invalidatedFilters: string[] = [];
    const origInv = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters, opts) => {
      invalidatedFilters.push(JSON.stringify(filters ?? {}));
      return origInv(filters, opts);
    };
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    expect(invalidatedFilters.some((f) => f.includes(dailyDoc.id))).toBe(false);
    queryClient.setQueryData(dailyKey, { document: { ...dailyDoc, version: 1 }, nodes: [], created: false });
    await hydrateQueryClientFromReplica(queryClient, store, { online: true });
    expect(invalidatedFilters.some((f) => f.includes(dailyDoc.id))).toBe(true);
  });

  test("online hydration never seeds document(docId) with a lower version than a cached server list row", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const staleReplicaStore = await seedReplica("stale replica v3", 3);
    const serverV4 = { ...makeDoc("fresh server v4", 4), properties: { stage: "done", approved: true } };
    const infiniteKey = [...inkadeQueryKeys.documents({ spaceId: SPACE_ID }), "infinite"] as const;
    queryClient.setQueryData(infiniteKey, {
      pages: [{ documents: [serverV4], total: 1, hasMore: false }],
      pageParams: [0],
    });

    await hydrateQueryClientFromReplica(queryClient, staleReplicaStore, { online: true });

    expect(queryClient.getQueryData(inkadeQueryKeys.document(DOC_ID))).toBeUndefined();
  });
});

describe("hydrateQueryClientFromReplica target selection and empty replica", () => {
  test("an explicitly empty changedDocumentIds list still targets mounted document detail keys", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(inkadeQueryKeys.document(DOC_ID), makeDoc("cached stale", 1));
    const store = await seedReplica("replica newer", 2);

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      changedDocumentIds: [],
    });

    expect(
      queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title,
    ).toBe("replica newer");
  });

  test("an empty unbootstrapped replica never wipes a cached server document list", async () => {
    const queryClient = new QueryClient();
    const listKey = inkadeQueryKeys.documents({ spaceId: SPACE_ID });
    const serverOnlyDoc = makeDoc("server only", 3);
    queryClient.setQueryData(listKey, [serverOnlyDoc]);
    const store = new MemoryReplicaStore("hydrate-empty-replica");

    await hydrateQueryClientFromReplica(queryClient, store, { online: false });

    expect(queryClient.getQueryData<readonly DocumentRecord[]>(listKey)).toEqual([serverOnlyDoc]);
  });

  test("covers steady metadata phase, pinned/tags doc diffs, non-finite list versions, and offline infinite/unbootstrapped list hydration", async () => {
    const store = new MemoryReplicaStore("hydrate-extra-boundaries");
    const docV2 = {
      ...makeDoc("Server Auth v2", 2),
      pinned: true,
      tags: ["new-tag"],
    };
    await store.applyEntriesMonotonic([
      {
        ...buildReplicaEntityRecord("document", DOC_ID, docV2, {
          spaceId: SPACE_ID,
          scopeRootType: "document",
          scopeRootId: DOC_ID,
          version: 2,
          updatedAt: docV2.updatedAt,
        }),
        syncSeq: 5,
      },
    ]);

    // 1. Unbootstrapped online list hydration still upgrades equal-version row when replica entity has syncSeq > 0 (replica-hydrate-lists L22)
    const listKey = inkadeQueryKeys.documents({ spaceId: SPACE_ID });
    const unbootListQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    unbootListQc.setQueryData(listKey, [makeDoc("Stale Unboot v2", 2)]);
    await hydrateDocumentListsFromReplica(unbootListQc, store, { online: true });
    expect(unbootListQc.getQueryData<readonly DocumentRecord[]>(listKey)?.[0]?.title).toBe(
      "Server Auth v2",
    );

    // 2. Offline infinite document list with data === undefined and fetchStatus === "idle" still hydrates (replica-hydrate-lists L160)
    const infIdleKey = inkadeQueryKeys.infiniteDocuments({ spaceId: SPACE_ID });
    unbootListQc.getQueryCache().build(unbootListQc, { queryKey: infIdleKey });
    await hydrateDocumentListsFromReplica(unbootListQc, store, { online: false });
    expect(
      unbootListQc.getQueryData<{ pages: Array<{ documents: DocumentRecord[] }> }>(infIdleKey)
        ?.pages[0]?.documents.map((d) => d.id),
    ).toEqual([DOC_ID]);

    // 3. Steady bootstrapComplete=true with phase="idle" still fires online derived invalidations (replica-hydrate L70)
    await store.putMeta({
      key: "primary",
      syncEpoch: "ep_b",
      lastSeq: 5,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "idle",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: null,
    });
    const steadyQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    steadyQc.setQueryData(inkadeQueryKeys.document(DOC_ID), { ...docV2, title: "Old" });
    const invKeys: string[] = [];
    const origInv = steadyQc.invalidateQueries.bind(steadyQc);
    steadyQc.invalidateQueries = (filters, opts) => {
      if (filters?.refetchType !== "none") invKeys.push(JSON.stringify(filters?.queryKey));
      return origInv(filters, opts);
    };
    await hydrateQueryClientFromReplica(steadyQc, store, { online: true });
    expect(invKeys).toContain(JSON.stringify(inkadeQueryKeys.workspaceSummary()));

    // 4. Same-version document diff on pinned and tags triggers update; non-finite list version does not block doc hydration (L110, L115, L134, L136)
    const diffQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    diffQc.setQueryData(inkadeQueryKeys.document(DOC_ID), { ...docV2, pinned: false });
    await hydrateQueryClientFromReplica(diffQc, store, { online: true });
    expect(diffQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.pinned).toBe(true);

    diffQc.setQueryData(inkadeQueryKeys.document(DOC_ID), { ...docV2, tags: [] });
    await hydrateQueryClientFromReplica(diffQc, store, { online: true });
    expect(diffQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.tags).toEqual(["new-tag"]);

    const infVersionQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    infVersionQc.setQueryData(inkadeQueryKeys.document(DOC_ID), { ...docV2, title: "Old" });
    infVersionQc.setQueryData(listKey, [
      { ...docV2, version: 1 },
      { ...docV2, version: Number.POSITIVE_INFINITY },
    ]);
    await hydrateQueryClientFromReplica(infVersionQc, store, { online: true });
    expect(infVersionQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title).toBe(
      "Server Auth v2",
    );

    const highFirstQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    highFirstQc.setQueryData(inkadeQueryKeys.document(DOC_ID), { ...docV2, title: "Keep Old" });
    highFirstQc.setQueryData(listKey, [
      { ...docV2, version: 5 },
      { ...docV2, version: 1 },
    ]);
    await hydrateQueryClientFromReplica(highFirstQc, store, { online: true });
    expect(highFirstQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOC_ID))?.title).toBe(
      "Keep Old",
    );

    // 5. Offline delta hydration does NOT invoke online derived invalidations (replica-hydrate L678)
    const offlineDeltaQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const offlineInvKeys: string[] = [];
    const origOffInv = offlineDeltaQc.invalidateQueries.bind(offlineDeltaQc);
    offlineDeltaQc.invalidateQueries = (filters, opts) => {
      offlineInvKeys.push(JSON.stringify(filters?.queryKey));
      return origOffInv(filters, opts);
    };
    await hydrateQueryClientFromReplica(offlineDeltaQc, store, {
      online: false,
      delta: { upserts: [{ entityType: "document", entityId: DOC_ID }] },
    });
    expect(offlineInvKeys).toEqual([]);
  });
});
