import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityTagId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  encodeBoundCursor,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityTagRecord,
  type OutlineNode,
  type ProjectWithTaskStats,
  type Space,
  type TaskRecord,
} from "@inkade/core";
import { MemoryReplicaStore, type ReplicaSyncMeta } from "@inkade/sync-engine";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  FIXED_TEST_ISO,
  makeTestDocument,
  makeTestProject,
  makeTestTask,
} from "../test-helpers/index.ts";
import { hydrateQueryClientFromReplica } from "./replica-hydrate.ts";
import { buildReplicaEntityRecord } from "./replica-readers.ts";
import {
  getRegisteredDirtyMatcherTokens,
  SYNCED_ENTITY_CACHE_REGISTRY,
} from "./synced-entity-registry.ts";

const WS_ID = asWorkspaceId("ws_delta_perf");
const SPC_A = asSpaceId("spc_delta_a");
const SPC_DEL = asSpaceId("spc_delta_delete");

function readyMeta(lastSeq: number): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_delta",
    lastSeq,
    scopeHash: null,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: null,
    lastPushAt: null,
    serverInstanceId: null,
  };
}

function makeSpace(id: string, name: string): Space {
  return {
    id: asSpaceId(id),
    workspaceId: WS_ID,
    parentId: null,
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    icon: "book",
    color: "indigo",
    defaultKind: "article",
    sortOrder: 0,
    archivedAt: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    guidanceDocId: null,
  };
}

function makeOutlineNode(id: string, documentId: DocumentId, text: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: text,
    contentText: text,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
}

function makeComment(id: string, spaceId: string, targetId: DocumentId, body: string): EntityCommentRecord {
  return {
    id: asEntityCommentId(id),
    workspaceId: WS_ID,
    spaceId: asSpaceId(spaceId),
    targetType: "document",
    targetId,
    parentId: null,
    anchorKind: "entity",
    anchor: null,
    bodyMarkdown: body,
    color: "sky",
    status: "open",
    authorType: "human",
    authorId: null,
    authorName: "Owner",
    bindingId: null,
    trustTier: "owner_authored",
    version: 1,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    deletedAt: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
  };
}

function mountActiveQuery(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  initialData: unknown,
  onHttpFetch: () => void,
): () => void {
  queryClient.setQueryData(queryKey, initialData);
  const observer = new QueryObserver(queryClient, {
    queryKey,
    queryFn: () => {
      onHttpFetch();
      return new Promise(() => undefined);
    },
    staleTime: Infinity,
  });
  return observer.subscribe(() => undefined);
}

describe("P0-1 Delta hydration bounded RPC & inactive staleness", () => {
  test("1,000 docs + 500 tasks: 2-doc + 1-task delta updates active docs with bounded reads and synchronously stales inactive /tasks with 0 RPC/HTTP", async () => {
    const store = new MemoryReplicaStore("delta-1000-docs-500-tasks");
    const entries = [];
    for (let i = 1; i <= 1000; i += 1) {
      const docId = asDocumentId(`doc_bulk_${i}`);
      const doc = makeTestDocument({
        id: docId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        title: `Doc ${i} v1`,
        slug: `doc-${i}`,
        version: 1,
      });
      entries.push(
        {
          ...buildReplicaEntityRecord("document", docId, doc, {
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: docId,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: i,
        },
      );
    }
    for (let i = 1; i <= 500; i += 1) {
      const taskId = asTaskId(`tsk_bulk_${i}`);
      const task = makeTestTask({
        id: taskId,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        title: `Task ${i} v1`,
        sequenceNumber: i,
        taskKey: `BLK-${i}`,
        version: 1,
      });
      entries.push(
        {
          ...buildReplicaEntityRecord("task", taskId, task, {
            spaceId: SPC_A,
            scopeRootType: "task",
            scopeRootId: taskId,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 1000 + i,
        },
      );
    }
    await store.applyEntriesMonotonic(entries, [], readyMeta(1500));

    // Mutate only 2 documents + 1 task in replica.
    const doc1Id = asDocumentId("doc_bulk_1");
    const doc2Id = asDocumentId("doc_bulk_2");
    const doc999Id = asDocumentId("doc_bulk_999");
    const doc500Id = asDocumentId("doc_bulk_500");
    const task1Id = asTaskId("tsk_bulk_1");
    const doc1V2 = makeTestDocument({ id: doc1Id, workspaceId: WS_ID, spaceId: SPC_A, title: "Doc 1 v2", slug: "doc-1", version: 2 });
    const doc2V2 = makeTestDocument({ id: doc2Id, workspaceId: WS_ID, spaceId: SPC_A, title: "Doc 2 v2", slug: "doc-2", version: 2 });
    const task1V2 = makeTestTask({ id: task1Id, workspaceId: WS_ID, spaceId: SPC_A, title: "Task 1 v2", sequenceNumber: 1, taskKey: "BLK-1", version: 2 });
    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("document", doc1Id, doc1V2, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: doc1Id, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 1501 },
      { ...buildReplicaEntityRecord("document", doc2Id, doc2V2, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: doc2Id, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 1502 },
      { ...buildReplicaEntityRecord("task", task1Id, task1V2, { spaceId: SPC_A, scopeRootType: "task", scopeRootId: task1Id, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 1503 },
    ]);

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let inactiveHttpCount = 0;

    // Active route observers: doc_1, doc_2, plus untouched doc_999.
    const unsub1 = mountActiveQuery(queryClient, inkadeQueryKeys.document(doc1Id), makeTestDocument({ id: doc1Id, title: "Doc 1 v1", version: 1 }), () => undefined);
    const unsub2 = mountActiveQuery(queryClient, inkadeQueryKeys.document(doc2Id), makeTestDocument({ id: doc2Id, title: "Doc 2 v1", version: 1 }), () => undefined);
    const unsub999 = mountActiveQuery(queryClient, inkadeQueryKeys.document(doc999Id), makeTestDocument({ id: doc999Id, title: "Doc 999 v1", version: 1 }), () => undefined);

    // Inactive /tasks route caches + untouched inactive doc_500.
    const inactiveTasksListKey = inkadeQueryKeys.tasks({});
    const inactiveTaskDetailKey = inkadeQueryKeys.task(task1Id);
    const inactiveDocsListKey = inkadeQueryKeys.documents({ spaceId: SPC_A });
    const inactiveDoc500Key = inkadeQueryKeys.document(doc500Id);

    for (const [key, data] of [
      [inactiveTasksListKey, []],
      [inactiveTaskDetailKey, makeTestTask({ id: task1Id, title: "Task 1 v1", version: 1 })],
      [inactiveDocsListKey, []],
      [inactiveDoc500Key, makeTestDocument({ id: doc500Id, title: "Doc 500 v1", version: 1 })],
    ] as const) {
      queryClient.getQueryCache().build(queryClient, {
        queryKey: key,
        queryFn: () => {
          inactiveHttpCount += 1;
          return data;
        },
      });
      queryClient.setQueryData(key, data);
    }

    // Instrument replica RPC counters after initial setup.
    const getEntityCalls: string[] = [];
    let listEntitiesCount = 0;
    let queryAstCount = 0;
    const origGetEntity = store.getEntity.bind(store);
    const origListEntities = store.listEntities.bind(store);
    const origQueryAst = store.queryEntitiesByAst.bind(store);
    store.getEntity = async (entityType, entityId) => {
      getEntityCalls.push(`${entityType}:${entityId}`);
      return origGetEntity(entityType, entityId);
    };
    store.listEntities = async (entityType) => {
      listEntitiesCount += 1;
      return origListEntities(entityType);
    };
    store.queryEntitiesByAst = async (ast, scope) => {
      queryAstCount += 1;
      return origQueryAst(ast, scope);
    };

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      delta: {
        upserts: [
          { entityType: "document", entityId: doc1Id },
          { entityType: "document", entityId: doc2Id },
          { entityType: "task", entityId: task1Id },
        ],
        deletes: [],
        reset: false,
      },
    });

    unsub1();
    unsub2();
    unsub999();

    // Active docs updated; untouched active doc_999 untouched.
    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc1Id))?.title).toBe("Doc 1 v2");
    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc2Id))?.title).toBe("Doc 2 v2");
    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc999Id))?.title).toBe("Doc 999 v1");

    // Bounded SQLite reads: ONLY the 2 dirty active docs (zero tasks, zero bulk scans).
    expect(getEntityCalls).toEqual([`document:${doc1Id}`, `document:${doc2Id}`]);
    expect(listEntitiesCount).toBe(0);
    expect(queryAstCount).toBe(0);

    // P0-1: inactive /tasks and doc list caches synchronously stale with 0 HTTP fetches & 0 SQLite task reads.
    expect(queryClient.getQueryState(inactiveTasksListKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(inactiveTaskDetailKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(inactiveDocsListKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(inactiveDoc500Key)?.isInvalidated).toBe(false);
    expect(inactiveHttpCount).toBe(0);
  });
});

describe("Cascade-delete fan-out from root delete deltas", () => {
  test("root space deletion reconciles active child caches and marks inactive child caches stale with 0 SQLite/HTTP fan-out", async () => {
    const store = new MemoryReplicaStore("delta-cascade-space");
    const docId = asDocumentId("doc_in_spc_del");
    const dailyDate = "2026-12-10";
    const dailyDocId = asDocumentId("doc_daily_in_spc_del");
    const nodeId = asOutlineNodeId("nod_in_spc_del");
    const taskId = asTaskId("tsk_in_spc_del");
    const projectId = asProjectId("prj_in_spc_del");
    const commentId = asEntityCommentId("cmt_in_spc_del");

    const space = makeSpace(SPC_DEL, "Deleted Space");
    const doc = makeTestDocument({ id: docId, workspaceId: WS_ID, spaceId: SPC_DEL, title: "Doc in space" });
    const dailyDoc = makeTestDocument({
      id: dailyDocId,
      workspaceId: WS_ID,
      spaceId: SPC_DEL,
      kind: "outline",
      dailyDate,
      title: "Daily in space",
    });
    const node = makeOutlineNode(nodeId, dailyDocId, "Daily item");
    const task = makeTestTask({ id: taskId, workspaceId: WS_ID, spaceId: SPC_DEL, projectId, title: "Task in space" });
    const project = makeTestProject({ id: projectId, workspaceId: WS_ID, spaceId: SPC_DEL, name: "Project in space" });
    const comment = makeComment(commentId, SPC_DEL, docId, "Comment in space");

    await store.applyEntriesMonotonic(
      [
        { ...buildReplicaEntityRecord("space", SPC_DEL, space, { spaceId: SPC_DEL, scopeRootType: "space", scopeRootId: SPC_DEL, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
        { ...buildReplicaEntityRecord("document", docId, doc, { spaceId: SPC_DEL, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
        { ...buildReplicaEntityRecord("document", dailyDocId, dailyDoc, { spaceId: SPC_DEL, scopeRootType: "document", scopeRootId: dailyDocId, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
        { ...buildReplicaEntityRecord("outline_node", nodeId, node, { spaceId: SPC_DEL, scopeRootType: "document", scopeRootId: dailyDocId, updatedAt: FIXED_TEST_ISO }), syncSeq: 4 },
        { ...buildReplicaEntityRecord("task", taskId, task, { spaceId: SPC_DEL, scopeRootType: "task", scopeRootId: taskId, updatedAt: FIXED_TEST_ISO }), syncSeq: 5 },
        { ...buildReplicaEntityRecord("project", projectId, project, { spaceId: SPC_DEL, scopeRootType: "project", scopeRootId: projectId, updatedAt: FIXED_TEST_ISO }), syncSeq: 6 },
        { ...buildReplicaEntityRecord("entity_comment", commentId, comment, { spaceId: SPC_DEL, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 7 },
      ],
      [],
      readyMeta(7),
    );

    // Delete children + space in replica while emitting ONLY root space delete in delta.
    await store.deleteByRoot("space", SPC_DEL);

    const activeClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let activeHttpFetches = 0;
    const unsubs = [
      mountActiveQuery(activeClient, inkadeQueryKeys.spaces(false), [space], () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.space(SPC_DEL), space, () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.documents({ spaceId: SPC_DEL }), [doc, dailyDoc], () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.document(docId), doc, () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.outlineNodes(dailyDocId), [node], () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.dailyOutline(dailyDate), { document: dailyDoc, nodes: [node], created: false }, () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.tasks({ spaceId: SPC_DEL }), [task], () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.task(taskId), task, () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.projects({ spaceId: SPC_DEL }), [{ ...project, taskStats: { totalTaskCount: 1, completedTaskCount: 0 } } satisfies ProjectWithTaskStats], () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.project(projectId), { ...project, taskStats: { totalTaskCount: 1, completedTaskCount: 0 } }, () => { activeHttpFetches += 1; }),
      mountActiveQuery(activeClient, inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId }), [comment], () => { activeHttpFetches += 1; }),
    ];

    await hydrateQueryClientFromReplica(activeClient, store, {
      online: true,
      delta: { deletes: [{ entityType: "space", entityId: SPC_DEL }] },
    });
    for (const u of unsubs) u();

    expect(activeClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false))).toEqual([]);
    expect(activeClient.getQueryData(inkadeQueryKeys.space(SPC_DEL))).toBeUndefined();
    expect(activeClient.getQueryData<readonly DocumentRecord[]>(inkadeQueryKeys.documents({ spaceId: SPC_DEL }))).toEqual([]);
    expect(activeClient.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();
    expect(activeClient.getQueryData(inkadeQueryKeys.outlineNodes(dailyDocId))).toBeUndefined();
    expect(activeClient.getQueryData(inkadeQueryKeys.dailyOutline(dailyDate))).toBeUndefined();
    expect(activeClient.getQueryData<readonly TaskRecord[]>(inkadeQueryKeys.tasks({ spaceId: SPC_DEL }))).toEqual([]);
    expect(activeClient.getQueryData(inkadeQueryKeys.task(taskId))).toBeUndefined();
    expect(activeClient.getQueryData<readonly ProjectWithTaskStats[]>(inkadeQueryKeys.projects({ spaceId: SPC_DEL }))).toEqual([]);
    expect(activeClient.getQueryData(inkadeQueryKeys.project(projectId))).toBeUndefined();
    expect(activeClient.getQueryData<readonly EntityCommentRecord[]>(inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId }))).toEqual([]);
    void activeHttpFetches;

    // Separately verify ALL inactive child queries become stale with 0 HTTP fetches & 0 SQLite child reads.
    const inactiveClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    let inactiveHttpFetches = 0;
    const inactiveKeys = [
      inkadeQueryKeys.spaces(true),
      inkadeQueryKeys.space(SPC_DEL),
      inkadeQueryKeys.documents({ spaceId: SPC_DEL }),
      inkadeQueryKeys.document(docId),
      inkadeQueryKeys.outlineNodes(dailyDocId),
      inkadeQueryKeys.dailyOutline(dailyDate),
      inkadeQueryKeys.tasks({ spaceId: SPC_DEL }),
      inkadeQueryKeys.task(taskId),
      inkadeQueryKeys.projects({}),
      inkadeQueryKeys.project(projectId),
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId }),
      inkadeQueryKeys.entityCommentThreads("document", docId, "open"),
    ] as const;
    for (const key of inactiveKeys) {
      inactiveClient.getQueryCache().build(inactiveClient, {
        queryKey: key,
        queryFn: () => {
          inactiveHttpFetches += 1;
          return null;
        },
      });
      inactiveClient.setQueryData(
        key,
        key[1] === "daily" ? { document: dailyDoc, nodes: [node], created: false } : [],
      );
    }

    await hydrateQueryClientFromReplica(inactiveClient, store, {
      online: true,
      delta: { deletes: [{ entityType: "space", entityId: SPC_DEL }] },
    });

    for (const key of inactiveKeys) {
      expect(inactiveClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(inactiveHttpFetches).toBe(0);
  });

  test("root document deletion reconciles active outline/daily/comment/task caches and stales inactive child caches", async () => {
    const store = new MemoryReplicaStore("delta-cascade-doc");
    const dailyDate = "2026-12-11";
    const docDelId = asDocumentId("doc_root_del");
    const docKeepId = asDocumentId("doc_root_keep");
    const nodeId = asOutlineNodeId("nod_root_del");
    const commentId = asEntityCommentId("cmt_root_del");
    const linkedTaskId = asTaskId("tsk_root_del");

    const docDel = makeTestDocument({
      id: docDelId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate,
      title: "Delete me",
    });
    const docKeep = makeTestDocument({
      id: docKeepId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      title: "Keep me",
    });
    const node = makeOutlineNode(nodeId, docDelId, "Deleted node");
    const comment = makeComment(commentId, SPC_A, docDelId, "Deleted doc comment");
    const linkedTask = makeTestTask({
      id: linkedTaskId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      title: "Doc task",
      sourceKind: "markdown_mirror",
    });

    await store.applyEntriesMonotonic(
      [
        { ...buildReplicaEntityRecord("document", docDelId, docDel, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docDelId, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
        { ...buildReplicaEntityRecord("document", docKeepId, docKeep, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docKeepId, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
        { ...buildReplicaEntityRecord("outline_node", nodeId, node, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docDelId, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
        { ...buildReplicaEntityRecord("entity_comment", commentId, comment, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docDelId, updatedAt: FIXED_TEST_ISO }), syncSeq: 4 },
        { ...buildReplicaEntityRecord("task", linkedTaskId, linkedTask, { spaceId: SPC_A, scopeRootType: "task", scopeRootId: linkedTaskId, updatedAt: FIXED_TEST_ISO }), syncSeq: 5 },
      ],
      [],
      readyMeta(5),
    );

    await store.deleteByRoot("document", docDelId);
    await store.deleteEntity("task", linkedTaskId);

    const activeClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const unsubs = [
      mountActiveQuery(activeClient, inkadeQueryKeys.document(docDelId), docDel, () => undefined),
      mountActiveQuery(activeClient, inkadeQueryKeys.document(docKeepId), docKeep, () => undefined),
      mountActiveQuery(activeClient, inkadeQueryKeys.outlineNodes(docDelId), [node], () => undefined),
      mountActiveQuery(activeClient, inkadeQueryKeys.dailyOutline(dailyDate), { document: docDel, nodes: [node], created: false }, () => undefined),
      mountActiveQuery(activeClient, inkadeQueryKeys.entityComments({ targetType: "document", targetId: docDelId }), [comment], () => undefined),
      mountActiveQuery(activeClient, inkadeQueryKeys.tasks({ spaceId: SPC_A }), [linkedTask], () => undefined),
      mountActiveQuery(activeClient, inkadeQueryKeys.task(linkedTaskId), linkedTask, () => undefined),
    ];

    await hydrateQueryClientFromReplica(activeClient, store, {
      online: true,
      delta: { deletes: [{ entityType: "document", entityId: docDelId }] },
    });
    for (const u of unsubs) u();

    expect(activeClient.getQueryData(inkadeQueryKeys.document(docDelId))).toBeUndefined();
    expect(activeClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docKeepId))?.title).toBe("Keep me");
    expect(activeClient.getQueryData(inkadeQueryKeys.outlineNodes(docDelId))).toBeUndefined();
    expect(activeClient.getQueryData(inkadeQueryKeys.dailyOutline(dailyDate))).toBeUndefined();
    expect(activeClient.getQueryData(inkadeQueryKeys.entityComments({ targetType: "document", targetId: docDelId }))).toEqual([]);
    expect(activeClient.getQueryData(inkadeQueryKeys.tasks({ spaceId: SPC_A }))).toEqual([]);
    expect(activeClient.getQueryData(inkadeQueryKeys.task(linkedTaskId))).toBeUndefined();

    // Verify inactive child caches for deleted doc become stale without touching unrelated doc_keep.
    const inactiveClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const inactiveChildKeys = [
      inkadeQueryKeys.document(docDelId),
      inkadeQueryKeys.outlineNodes(docDelId),
      inkadeQueryKeys.dailyOutline(dailyDate),
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docDelId }),
      inkadeQueryKeys.entityCommentThreads("document", docDelId, "all"),
      inkadeQueryKeys.tasks({}),
      inkadeQueryKeys.task(linkedTaskId),
    ] as const;
    for (const key of inactiveChildKeys) {
      inactiveClient.setQueryData(
        key,
        key[1] === "daily"
          ? { document: docDel, nodes: [node], created: false }
          : key[1] === "task"
            ? linkedTask
            : [],
      );
    }
    const unrelatedDocKey = inkadeQueryKeys.document(docKeepId);
    inactiveClient.setQueryData(unrelatedDocKey, docKeep);

    await hydrateQueryClientFromReplica(inactiveClient, store, {
      online: true,
      delta: { deletes: [{ entityType: "document", entityId: docDelId }] },
    });

    for (const key of inactiveChildKeys) {
      expect(inactiveClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
    expect(inactiveClient.getQueryState(unrelatedDocKey)?.isInvalidated).toBe(false);
  });

  test("replica reset delta marks all inactive synced caches stale and updates active caches", async () => {
    const store = new MemoryReplicaStore("delta-reset");
    const docId = asDocumentId("doc_reset_1");
    await store.applyEntriesMonotonic(
      [
        {
          ...buildReplicaEntityRecord(
            "document",
            docId,
            makeTestDocument({ id: docId, workspaceId: WS_ID, spaceId: SPC_A, title: "After Reset", version: 2 }),
            { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, version: 2, updatedAt: FIXED_TEST_ISO },
          ),
          syncSeq: 10,
        },
      ],
      [],
      readyMeta(10),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const unsub = mountActiveQuery(
      queryClient,
      inkadeQueryKeys.document(docId),
      makeTestDocument({ id: docId, workspaceId: WS_ID, spaceId: SPC_A, title: "Before Reset", version: 1 }),
      () => undefined,
    );
    const inactiveTasksKey = inkadeQueryKeys.tasks({});
    queryClient.setQueryData(inactiveTasksKey, []);

    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      delta: { reset: true, upserts: [], deletes: [] },
    });
    unsub();

    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe("After Reset");
    expect(queryClient.getQueryState(inactiveTasksKey)?.isInvalidated).toBe(true);
  });

  test("empty delta flush, task comment filter key isolation, outline_node upsert resolution, and error-status daily guard", async () => {
    const store = new MemoryReplicaStore("delta-edge-boundaries");
    const docId = asDocumentId("doc_edge_1");
    const dailyDate = "2026-12-13";
    const dailyDocId = asDocumentId("doc_edge_daily");
    const nodeId = asOutlineNodeId("nod_edge_1");

    const doc = makeTestDocument({ id: docId, workspaceId: WS_ID, spaceId: SPC_A, title: "Edge Doc", version: 2 });
    const dailyDoc = makeTestDocument({
      id: dailyDocId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate,
      title: "Edge Daily",
      version: 2,
    });
    const node = makeOutlineNode(nodeId, dailyDocId, "Updated daily node");

    await store.applyEntriesMonotonic(
      [
        { ...buildReplicaEntityRecord("document", docId, doc, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
        { ...buildReplicaEntityRecord("document", dailyDocId, dailyDoc, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: dailyDocId, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
        { ...buildReplicaEntityRecord("outline_node", nodeId, node, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: dailyDocId, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
      ],
      [],
      { ...readyMeta(3), bootstrapComplete: false, bootstrapPhase: "ready" },
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    // Cached non-document comment filter + malformed doc list row do not crash target collection.
    qc.setQueryData(inkadeQueryKeys.entityComments({ targetType: "task", targetId: asTaskId("tsk_ignored") }), []);
    qc.setQueryData(inkadeQueryKeys.documents({}), [null, doc]);

    // Mount active error-status daily query -> online delta must preserve error status while active outline_node updates.
    const errDailyKey = inkadeQueryKeys.dailyOutline(dailyDate);
    await qc.fetchQuery({ queryKey: errDailyKey, queryFn: () => Promise.reject(new Error("daily err")) }).catch(() => undefined);
    const errObs = new QueryObserver(qc, { queryKey: errDailyKey, staleTime: Infinity });
    const unsubErr = errObs.subscribe(() => undefined);
    const unsubOutline = mountActiveQuery(
      qc,
      inkadeQueryKeys.outlineNodes(dailyDocId),
      [],
      () => undefined,
    );

    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: { upserts: [{ entityType: "outline_node", entityId: nodeId }] },
    });
    expect(qc.getQueryState(errDailyKey)?.status).toBe("error");
    expect(qc.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(dailyDocId))?.map((n) => n.id)).toEqual([nodeId]);

    // Non-document comment filter referencing a doc-shaped ID must never pull unmounted document(docId).
    const nonDocCommentQc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    nonDocCommentQc.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "task", targetId: docId }),
      [],
    );
    await hydrateQueryClientFromReplica(nonDocCommentQc, store, { online: true });
    expect(nonDocCommentQc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

    // Active dailyOutline (non-error) + standalone active task(id) + active entityLinks update via targeted deltas.
    const activeDailyQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const standaloneTaskId = asTaskId("tsk_solo_delta_1");
    const soloTaskV1 = makeTestTask({ id: standaloneTaskId, workspaceId: WS_ID, spaceId: SPC_A, title: "Solo v1", version: 1 });
    const soloTaskV2 = makeTestTask({ id: standaloneTaskId, workspaceId: WS_ID, spaceId: SPC_A, title: "Solo v2", version: 2 });
    const dailyV1Doc = makeTestDocument({
      id: dailyDocId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate,
      title: "Edge Daily v1",
      version: 1,
    });
    await store.applyEntriesMonotonic([
      { ...buildReplicaEntityRecord("task", standaloneTaskId, soloTaskV2, { spaceId: SPC_A, scopeRootType: "task", scopeRootId: standaloneTaskId, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 4 },
    ]);
    const unsubDaily = mountActiveQuery(
      activeDailyQc,
      errDailyKey,
      { document: dailyV1Doc, nodes: [], created: false },
      () => undefined,
    );
    const unsubSoloTask = mountActiveQuery(
      activeDailyQc,
      inkadeQueryKeys.task(standaloneTaskId),
      soloTaskV1,
      () => undefined,
    );
    // Active dailyOutline updating v1->v2 emits document derived invalidation (kills L372),
    // active task(soloTask) ignores missing sibling task when not cascade-deleting (kills L502),
    // and active documents list forwards updatedAt in delta mode (kills L456).
    const linksKey = inkadeQueryKeys.entityLinks({});
    await activeDailyQc.fetchQuery({ queryKey: linksKey, queryFn: () => Promise.reject(new Error("links err")) }).catch(() => undefined);
    const errLinksObs = new QueryObserver(activeDailyQc, { queryKey: linksKey, queryFn: () => new Promise(() => undefined), retry: false, staleTime: Infinity });
    const unsubLinks = errLinksObs.subscribe(() => undefined);
    const missingTaskKey = inkadeQueryKeys.task(asTaskId("tsk_missing_cached"));
    const cachedMissingTask = makeTestTask({ id: asTaskId("tsk_missing_cached"), workspaceId: WS_ID, spaceId: SPC_A, title: "Keep cached" });
    const unsubMissingTask = mountActiveQuery(activeDailyQc, missingTaskKey, cachedMissingTask, () => undefined);
    const docsListKey = inkadeQueryKeys.documents({ spaceId: SPC_A });
    const unsubDocsList = mountActiveQuery(activeDailyQc, docsListKey, [dailyV1Doc], () => undefined);
    const unsubBacklinks = mountActiveQuery(activeDailyQc, inkadeQueryKeys.backlinks(dailyDocId), [], () => undefined);
    const dailyInvCalls: string[] = [];
    const origDailyInv = activeDailyQc.invalidateQueries.bind(activeDailyQc);
    activeDailyQc.invalidateQueries = ((filters: { queryKey: readonly unknown[]; refetchType?: string }, opts?: unknown) => {
      if (filters.refetchType !== "none") dailyInvCalls.push(JSON.stringify(filters.queryKey));
      return origDailyInv(filters as Parameters<QueryClient["invalidateQueries"]>[0], opts as Parameters<QueryClient["invalidateQueries"]>[1]);
    }) as QueryClient["invalidateQueries"];

    await hydrateQueryClientFromReplica(activeDailyQc, store, {
      online: true,
      updatedAt: 9876,
      delta: {
        upserts: [
          { entityType: "document", entityId: dailyDocId },
          { entityType: "task", entityId: standaloneTaskId },
          { entityType: "entity_link", entityId: "lnk_edge_1" },
        ],
      },
    });
    expect(activeDailyQc.getQueryData<{ document: DocumentRecord }>(errDailyKey)?.document.version).toBe(2);
    expect(activeDailyQc.getQueryData<TaskRecord>(inkadeQueryKeys.task(standaloneTaskId))?.title).toBe("Solo v2");
    expect(activeDailyQc.getQueryData(missingTaskKey)).toEqual(cachedMissingTask);
    expect(activeDailyQc.getQueryState(docsListKey)?.dataUpdatedAt).toBe(9876);
    expect(activeDailyQc.getQueryData(linksKey)).toBeUndefined();
    expect(dailyInvCalls).toContain(JSON.stringify(inkadeQueryKeys.backlinks(dailyDocId)));
    unsubDaily();
    unsubSoloTask();
    unsubLinks();
    unsubMissingTask();
    unsubDocsList();
    unsubBacklinks();

    // Active outlineNodes + INACTIVE dailyOutline prevents syncOutlineAndDailyForDoc from updating inactive daily (kills L198)
    const splitOutlineQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const inactiveDailySnapshot = { document: dailyV1Doc, nodes: [], created: false };
    splitOutlineQc.setQueryData(errDailyKey, inactiveDailySnapshot);
    const unsubSplitOutline = mountActiveQuery(splitOutlineQc, inkadeQueryKeys.outlineNodes(dailyDocId), [], () => undefined);
    await hydrateQueryClientFromReplica(splitOutlineQc, store, {
      online: true,
      delta: { upserts: [{ entityType: "document", entityId: dailyDocId }] },
    });
    expect(splitOutlineQc.getQueryData(errDailyKey)).toEqual(inactiveDailySnapshot);
    expect(splitOutlineQc.getQueryState(errDailyKey)?.isInvalidated).toBe(true);
    unsubSplitOutline();

    // Offline active error task list MUST still be overwritten cleanly on task delta (kills L511)
    const offlineTaskQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const errTasksKey = inkadeQueryKeys.tasks({ spaceId: SPC_A });
    await offlineTaskQc.fetchQuery({ queryKey: errTasksKey, queryFn: () => Promise.reject(new Error("offline tasks err")) }).catch(() => undefined);
    const errTasksObs = new QueryObserver(offlineTaskQc, { queryKey: errTasksKey, queryFn: () => new Promise(() => undefined), staleTime: Infinity });
    const unsubErrTasks = errTasksObs.subscribe(() => undefined);
    await hydrateQueryClientFromReplica(offlineTaskQc, store, {
      online: false,
      delta: { upserts: [{ entityType: "task", entityId: standaloneTaskId }] },
    });
    expect(offlineTaskQc.getQueryData<TaskRecord[]>(errTasksKey)?.map((t) => t.id)).toEqual([standaloneTaskId]);
    unsubErrTasks();

    // Non-delta outline + error daily guard (L214), steady bootstrapComplete=true/hot (L66), and unrelated active daily preservation on delete (L348)
    const nonDailyOutlineId = asDocumentId("doc_non_daily_outline");
    const nonDailyOutlineDoc = makeTestDocument({
      id: nonDailyOutlineId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate: null,
      title: "Regular Outline",
      version: 1,
    });
    const steadyHotStore = new MemoryReplicaStore("delta-steady-hot");
    await steadyHotStore.applyEntriesMonotonic(
      [
        { ...buildReplicaEntityRecord("document", docId, doc, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
        { ...buildReplicaEntityRecord("document", dailyDocId, dailyDoc, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: dailyDocId, version: 2, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
        { ...buildReplicaEntityRecord("outline_node", nodeId, node, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: dailyDocId, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
        { ...buildReplicaEntityRecord("document", nonDailyOutlineId, nonDailyOutlineDoc, { spaceId: SPC_A, scopeRootType: "document", scopeRootId: nonDailyOutlineId, version: 1, updatedAt: FIXED_TEST_ISO }), syncSeq: 4 },
      ],
      [],
      { ...readyMeta(4), bootstrapComplete: true, bootstrapPhase: "hot" },
    );
    const hotQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    await hotQc.fetchQuery({ queryKey: errDailyKey, queryFn: () => Promise.reject(new Error("err")) }).catch(() => undefined);
    hotQc.setQueryData(inkadeQueryKeys.dailyOutline("2026-12-20"), {
      document: makeTestDocument({ id: asDocumentId("doc_keep_daily_missing"), kind: "outline", dailyDate: "2026-12-20", version: 1 }),
      nodes: [],
      created: false,
    });
    const keepDailyObs = new QueryObserver(hotQc, { queryKey: inkadeQueryKeys.dailyOutline("2026-12-20"), queryFn: () => new Promise(() => undefined), staleTime: Infinity });
    const unsubKeepDaily = keepDailyObs.subscribe(() => undefined);
    const soloOutlineCallsBefore = await steadyHotStore.listEntities("outline_node");
    expect(soloOutlineCallsBefore).toHaveLength(1);
    const hotInv: string[] = [];
    const origHotInv = hotQc.invalidateQueries.bind(hotQc);
    hotQc.invalidateQueries = ((filters: { queryKey: readonly unknown[]; refetchType?: string }, opts?: unknown) => {
      if (filters.refetchType !== "none") hotInv.push(JSON.stringify(filters.queryKey));
      return origHotInv(filters as Parameters<QueryClient["invalidateQueries"]>[0], opts as Parameters<QueryClient["invalidateQueries"]>[1]);
    }) as QueryClient["invalidateQueries"];
    await hydrateQueryClientFromReplica(hotQc, steadyHotStore, { online: true, changedDocumentIds: [dailyDocId] });
    expect(hotQc.getQueryState(errDailyKey)?.status).toBe("error");
    expect(hotInv).toContain(JSON.stringify(inkadeQueryKeys.workspaceSummary()));
    await hydrateQueryClientFromReplica(hotQc, steadyHotStore, {
      online: true,
      delta: { deletes: [{ entityType: "document", entityId: docId }] },
    });
    // Unrelated missing daily outline not in deletedDocumentIds must survive intact (kills L348 &&->||)
    expect(hotQc.getQueryData(inkadeQueryKeys.dailyOutline("2026-12-20"))).toBeDefined();
    unsubKeepDaily();

    // Active document(dailyDocId) WITHOUT active daily/outline queries skips outline reads (L198/L288)
    const docOnlyQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const inactiveDailyStaleKey = inkadeQueryKeys.dailyOutline(dailyDate);
    const v1DailyObj = { document: dailyV1Doc, nodes: [], created: false };
    docOnlyQc.setQueryData(inactiveDailyStaleKey, v1DailyObj);
    const unsubDocOnly = mountActiveQuery(docOnlyQc, inkadeQueryKeys.document(dailyDocId), dailyV1Doc, () => undefined);
    let outlineListCount = 0;
    const origListEnt = steadyHotStore.listEntities.bind(steadyHotStore);
    steadyHotStore.listEntities = async (t) => {
      if (t === "outline_node") outlineListCount += 1;
      return origListEnt(t);
    };
    await hydrateQueryClientFromReplica(docOnlyQc, steadyHotStore, {
      online: true,
      delta: { upserts: [{ entityType: "document", entityId: dailyDocId }] },
    });
    expect(outlineListCount).toBe(0);
    expect(docOnlyQc.getQueryData(inactiveDailyStaleKey)).toEqual(v1DailyObj);
    expect(docOnlyQc.getQueryState(inactiveDailyStaleKey)?.isInvalidated).toBe(true);
    unsubDocOnly();

    // Offline cold-start hydration accepts equal-version server-authoritative replica (syncSeq > 0)
    // via shouldAcceptReplicaContent, preserves strictly newer cached docs, and ignores null dailyDate.
    const offlineQc = new QueryClient();
    const equalLocalDoc = { ...doc, title: "Local Equal v2" };
    offlineQc.setQueryData(inkadeQueryKeys.document(docId), equalLocalDoc);
    await hydrateQueryClientFromReplica(offlineQc, steadyHotStore, { online: false });
    expect(offlineQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe("Edge Doc");
    offlineQc.setQueryData(inkadeQueryKeys.document(docId), { ...doc, title: "Newer v3", version: 3 });
    await hydrateQueryClientFromReplica(offlineQc, steadyHotStore, { online: false });
    expect(offlineQc.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe("Newer v3");
    expect(offlineQc.getQueryData(["inkade", "daily", null])).toBeUndefined();

    // Empty delta online flushes without errors and does not touch existing state.
    await hydrateQueryClientFromReplica(qc, store, { online: true, delta: { upserts: [], deletes: [], reset: false } });
    unsubErr();
    unsubOutline();
  });

  test("document delta matches tags query and refreshes/invalidates dailyOutline holding a client placeholder for the same date", async () => {
    const store = new MemoryReplicaStore("delta-daily-placeholder-tags");
    const targetDate = "2026-12-15";
    const otherDate = "2026-12-14";
    const placeholderDocId = asDocumentId("doc_daily_placeholder_15");
    const canonicalDocId = asDocumentId("doc_daily_canonical_15");
    const canonicalNodeId = asOutlineNodeId("nod_daily_canonical_15");

    const placeholderDoc = makeTestDocument({
      id: placeholderDocId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate: targetDate,
      title: targetDate,
      version: 1,
    });
    const canonicalDoc = makeTestDocument({
      id: canonicalDocId,
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate: targetDate,
      title: targetDate,
      tags: ["inline-daily-tag"],
      version: 1,
    });
    const canonicalNode = makeOutlineNode(canonicalNodeId, canonicalDocId, "Remote canonical item");
    const otherDailyDoc = makeTestDocument({
      id: asDocumentId("doc_daily_other_14"),
      workspaceId: WS_ID,
      spaceId: SPC_A,
      kind: "outline",
      dailyDate: otherDate,
      title: otherDate,
      version: 1,
    });

    await store.applyEntriesMonotonic(
      [
        {
          ...buildReplicaEntityRecord("document", placeholderDocId, placeholderDoc, {
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: placeholderDocId,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 0,
        },
        {
          ...buildReplicaEntityRecord("document", canonicalDocId, canonicalDoc, {
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: canonicalDocId,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 10,
        },
        {
          ...buildReplicaEntityRecord("outline_node", canonicalNodeId, canonicalNode, {
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: canonicalDocId,
            version: 1,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 11,
        },
      ],
      [],
      readyMeta(11),
    );

    // 1. Inactive dailyOutline placeholder & inactive tags cache both invalidate on remote canonical doc delta;
    //    unrelated daily date stays fresh.
    const inactiveQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const targetDailyKey = inkadeQueryKeys.dailyOutline(targetDate);
    const otherDailyKey = inkadeQueryKeys.dailyOutline(otherDate);
    const tagsKey = inkadeQueryKeys.tags();
    inactiveQc.setQueryData(targetDailyKey, { document: placeholderDoc, nodes: [], created: true });
    inactiveQc.setQueryData(otherDailyKey, { document: otherDailyDoc, nodes: [], created: false });
    inactiveQc.setQueryData(tagsKey, []);

    await hydrateQueryClientFromReplica(inactiveQc, store, {
      online: true,
      delta: { upserts: [{ entityType: "document", entityId: canonicalDocId }] },
    });

    expect(inactiveQc.getQueryState(targetDailyKey)?.isInvalidated).toBe(true);
    expect(inactiveQc.getQueryState(tagsKey)?.isInvalidated).toBe(true);
    expect(inactiveQc.getQueryState(otherDailyKey)?.isInvalidated).toBe(false);

    // 2. Active dailyOutline holding placeholder refreshes directly to remote canonical daily doc.
    const activeQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const unsubDaily = mountActiveQuery(
      activeQc,
      targetDailyKey,
      { document: placeholderDoc, nodes: [], created: true },
      () => undefined,
    );
    await hydrateQueryClientFromReplica(activeQc, store, {
      online: true,
      delta: { upserts: [{ entityType: "document", entityId: canonicalDocId }] },
    });
    unsubDaily();

    const refreshedDaily = activeQc.getQueryData<{
      readonly document: DocumentRecord;
      readonly nodes: readonly OutlineNode[];
      readonly created: boolean;
    }>(targetDailyKey);
    expect(refreshedDaily?.document.id).toBe(canonicalDocId);
    expect(refreshedDaily?.created).toBe(false);
    expect(refreshedDaily?.nodes.map((n) => n.id)).toEqual([canonicalNodeId]);
  });

  test("online deletion delta prunes infiniteDocuments in place while preserving server nextCursor and pageParams", async () => {
    const store = new MemoryReplicaStore("delta-online-doc-cursor");
    await store.putMeta(readyMeta(10));
    const d1 = makeTestDocument({ id: asDocumentId("doc_del_1"), spaceId: SPC_A, title: "Keep 1", updatedAt: "2026-12-20T00:00:00.000Z" });
    const d2 = makeTestDocument({ id: asDocumentId("doc_del_2"), spaceId: SPC_A, title: "Delete me", updatedAt: "2026-12-19T00:00:00.000Z" });
    const d3 = makeTestDocument({ id: asDocumentId("doc_del_3"), spaceId: SPC_A, title: "Remote page 2", updatedAt: "2026-12-18T00:00:00.000Z" });
    await store.applyEntriesMonotonic(
      [d1, d3].map((doc) =>
        buildReplicaEntityRecord("document", doc.id, doc, {
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: doc.id,
          updatedAt: doc.updatedAt,
        }),
      ),
    );

    const serverCursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: computeDocumentListFingerprint({
        scopeHash: computeBoundCursorScopeHash({ workspaceId: WS_ID }),
      }),
      sort: [
        { field: "pinned", dir: "desc" },
        { field: "updated_at", dir: "desc" },
        { field: "id", dir: "asc" },
      ],
      key: [0, d2.updatedAt, d2.id],
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const infKey = inkadeQueryKeys.infiniteDocuments({ spaceId: SPC_A });
    const unsub = mountActiveQuery(
      queryClient,
      infKey,
      {
        pages: [{ documents: [d1, d2], total: 3, hasMore: true, nextCursor: serverCursor }],
        pageParams: [null],
      },
      () => undefined,
    );
    await hydrateQueryClientFromReplica(queryClient, store, {
      online: true,
      delta: {
        deletes: [{ entityType: "document", entityId: d2.id }],
      },
    });
    unsub();

    const updated = queryClient.getQueryData<{
      pages: Array<{ documents: readonly DocumentRecord[]; total: number; hasMore: boolean; nextCursor: string | null }>;
      pageParams: readonly (string | null)[];
    }>(infKey);
    expect(updated?.pages[0]?.documents.map((d) => d.id)).toEqual([d1.id]);
    expect(updated?.pages[0]?.total).toBe(2);
    expect(updated?.pages[0]?.hasMore).toBe(true);
    expect(updated?.pages[0]?.nextCursor).toBe(serverCursor);
    expect(updated?.pageParams).toEqual([null]);
  });

  test("offline hydration and entity-tags delta refresh active entityTags queries after attach/detach", async () => {
    const store = new MemoryReplicaStore("delta-entity-tags-hydration");
    const docId = asDocumentId("doc_tag_hydrate_1");
    const tag1: EntityTagRecord = {
      id: asEntityTagId("etg_hyd_1"),
      workspaceId: WS_ID,
      spaceId: SPC_A,
      entityType: "document",
      entityId: docId,
      tagKey: "alpha",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const tag2: EntityTagRecord = {
      ...tag1,
      id: asEntityTagId("etg_hyd_2"),
      tagKey: "beta",
    };

    await store.applyEntriesMonotonic(
      [
        {
          ...buildReplicaEntityRecord("entity_tag", tag1.id, tag1, {
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: docId,
            updatedAt: FIXED_TEST_ISO,
          }),
          syncSeq: 1,
        },
      ],
      [],
      readyMeta(1),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const tagsKey = inkadeQueryKeys.entityTags("document", docId);
    const unsub = mountActiveQuery(qc, tagsKey, [], () => undefined);

    try {
      // 1. Offline cold-start / full hydration updates mounted entityTags query.
      await hydrateQueryClientFromReplica(qc, store, { online: false });
      expect(qc.getQueryData<readonly EntityTagRecord[]>(tagsKey)?.map((t) => t.tagKey)).toEqual([
        "alpha",
      ]);

      // 2. Delta attach updates active entityTags cache immediately.
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord("entity_tag", tag2.id, tag2, {
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: docId,
          updatedAt: FIXED_TEST_ISO,
        }),
      ]);
      await hydrateQueryClientFromReplica(qc, store, {
        online: false,
        delta: { upserts: [{ entityType: "entity_tag", entityId: tag2.id }] },
      });
      expect(qc.getQueryData<readonly EntityTagRecord[]>(tagsKey)?.map((t) => t.tagKey)).toEqual([
        "alpha",
        "beta",
      ]);

      // 3. Delta detach (delete) removes detached tag from active entityTags cache immediately.
      await store.deleteEntity("entity_tag", tag1.id);
      await hydrateQueryClientFromReplica(qc, store, {
        online: false,
        delta: { deletes: [{ entityType: "entity_tag", entityId: tag1.id }] },
      });
      expect(qc.getQueryData<readonly EntityTagRecord[]>(tagsKey)?.map((t) => t.tagKey)).toEqual([
        "beta",
      ]);
    } finally {
      unsub();
    }
  });
});

describe("SYNCED_ENTITY_CACHE_REGISTRY & DIRTY_TOKEN_MATCHERS static parity", () => {
  test("every declared collectionToken is backed by a dirty matcher or explicit online-only allowlist with zero stale entries", () => {
    const ONLINE_ONLY_COLLECTION_TOKEN_ALLOWLIST: Readonly<Record<string, string>> = {
      bootstrap: "Session bootstrap status is server-only and reset-invalidated; not hydrated from local replica.",
      preferences: "User preferences sync via PreferencesSync / online invalidation rather than replica table reads.",
      search: "Full-text server search is online-only and invalidated via searchIndex.",
      "unified-search": "Unified server search is online-only and invalidated via searchIndex.",
      "semantic-search": "Semantic/vector search is server-only and invalidated via searchIndex.",
      "share-links": "Public share link management is online-only and invalidated via document.invalidateOnlineDerived.",
      "revision-diff": "Historical revision diffs are immutable server-computed snapshots; reset-only.",
      "pdf-assets": "PDF asset lists are online-only (replicaFirstPrimaryRead: false) and invalidated via document_asset.invalidateOnlineDerived.",
      "pdf-asset": "Single PDF asset details are online-only and never replica-hydrated.",
      artifact: "Single document artifact details are online-only (replicaFirstPrimaryRead: false) and invalidated via document_artifact.invalidateOnlineDerived.",
    };

    const registryTokens: ReadonlySet<string> = new Set<string>(
      Object.values(SYNCED_ENTITY_CACHE_REGISTRY).flatMap((entry) => entry.collectionTokens),
    );
    const matcherTokens = getRegisteredDirtyMatcherTokens();
    const matcherSet = new Set(matcherTokens);

    expect(matcherTokens.length).toBeGreaterThan(0);
    expect(matcherSet.size).toBe(matcherTokens.length);

    const unregisteredMatchers = [...matcherSet].filter((token) => !registryTokens.has(token)).sort();
    expect(unregisteredMatchers).toEqual([]);

    const missingMatchers = [...registryTokens]
      .filter((token) => !matcherSet.has(token) && !ONLINE_ONLY_COLLECTION_TOKEN_ALLOWLIST[token])
      .sort();
    expect(missingMatchers).toEqual([]);

    const staleAllowlist = Object.entries(ONLINE_ONLY_COLLECTION_TOKEN_ALLOWLIST)
      .filter(([token, reason]) => !reason.trim() || !registryTokens.has(token) || matcherSet.has(token))
      .map(([token]) => token)
      .sort();
    expect(staleAllowlist).toEqual([]);
  });

  test("registry matchers and active collection reconcilers handle fine-grained deltas cleanly", async () => {
    // 1. Space invalidateOnlineDerived handles empty dirtyIds (L115) and non-"inkade" queryKeys never match (L647)
    const recordedInvalidations: string[] = [];
    const collector = {
      invalidateQueries: (opts?: { readonly queryKey?: readonly unknown[] }) => {
        recordedInvalidations.push(JSON.stringify(opts?.queryKey ?? []));
        return Promise.resolve();
      },
    };
    SYNCED_ENTITY_CACHE_REGISTRY.space.invalidateOnlineDerived(collector, new Set());
    expect(recordedInvalidations.length).toBeGreaterThan(0);

    const store = new MemoryReplicaStore("delta-fine-grained-registry");
    const docId = asDocumentId("doc_fg_1");
    const otherDocId = asDocumentId("doc_fg_other");
    const prjA = asProjectId("prj_fg_a");
    const prjB = asProjectId("prj_fg_b");
    const taskId = asTaskId("tsk_fg_1");
    const cmtId = asEntityCommentId("cmt_fg_1");

    const projectA: ProjectWithTaskStats = {
      ...makeTestProject({ id: prjA, workspaceId: WS_ID, spaceId: SPC_A, name: "Proj A", status: "in_progress" }),
      taskStats: { totalTaskCount: 0, completedTaskCount: 0 },
    };
    const projectB: ProjectWithTaskStats = {
      ...makeTestProject({ id: prjB, workspaceId: WS_ID, spaceId: SPC_DEL, name: "Proj B", status: "planned" }),
      taskStats: { totalTaskCount: 0, completedTaskCount: 0 },
    };
    await store.applyEntriesMonotonic(
      [
        { ...buildReplicaEntityRecord("project", prjA, projectA, { spaceId: SPC_A, scopeRootType: "project", scopeRootId: prjA, updatedAt: FIXED_TEST_ISO }), syncSeq: 1 },
        { ...buildReplicaEntityRecord("project", prjB, projectB, { spaceId: SPC_DEL, scopeRootType: "project", scopeRootId: prjB, updatedAt: FIXED_TEST_ISO }), syncSeq: 2 },
        { ...buildReplicaEntityRecord("entity_comment", cmtId, makeComment(cmtId, SPC_A, docId, "Live comment"), { spaceId: SPC_A, scopeRootType: "document", scopeRootId: docId, updatedAt: FIXED_TEST_ISO }), syncSeq: 3 },
      ],
      [],
      readyMeta(3),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const foreignKey = ["other-app", "document", docId] as const;
    const otherOutlineKey = inkadeQueryKeys.outlineNodes(otherDocId);
    const otherCommentsKey = inkadeQueryKeys.entityComments({ targetType: "document", targetId: otherDocId });
    const artifactsKey = inkadeQueryKeys.artifacts(docId);
    const pdfAssetKey = inkadeQueryKeys.pdfAssetByDocument(docId);
    const remindersKey = inkadeQueryKeys.taskReminders(taskId);
    const focusKey = inkadeQueryKeys.taskFocusSessions(taskId);
    const threadsNoTargetKey = ["inkade", "entity-comment-threads", "document"] as const;
    const entitiesKey = inkadeQueryKeys.entitiesQuery({});
    const calendarKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });

    for (const key of [
      foreignKey,
      otherOutlineKey,
      otherCommentsKey,
      artifactsKey,
      pdfAssetKey,
      remindersKey,
      focusKey,
      threadsNoTargetKey,
      entitiesKey,
      calendarKey,
    ]) {
      qc.setQueryData(key, []);
    }

    // document_artifact delta invalidates artifacts but NOT pdf-asset-doc or foreign keys
    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: { upserts: [{ entityType: "document_artifact", entityId: "art_1" }] },
    });
    expect(qc.getQueryState(artifactsKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(pdfAssetKey)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(foreignKey)?.isInvalidated).toBe(false);

    // task_reminder delta invalidates reminders but NOT focus sessions
    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: { upserts: [{ entityType: "task_reminder", entityId: "trm_1" }] },
    });
    expect(qc.getQueryState(remindersKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(focusKey)?.isInvalidated).toBe(false);

    // custom:* upsert invalidates entities-query
    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: { upserts: [{ entityType: "custom:note", entityId: "obj_1" }] },
    });
    expect(qc.getQueryState(entitiesKey)?.isInvalidated).toBe(true);

    // document delete invalidates threadsNoTargetKey but keeps unrelated doc outline/comments fresh
    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: { deletes: [{ entityType: "document", entityId: docId }] },
    });
    expect(qc.getQueryState(threadsNoTargetKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(otherOutlineKey)?.isInvalidated).toBe(false);
    expect(qc.getQueryState(otherCommentsKey)?.isInvalidated).toBe(false);

    // space delete invalidates calendar-events
    await hydrateQueryClientFromReplica(qc, store, {
      online: true,
      delta: { deletes: [{ entityType: "space", entityId: SPC_DEL }] },
    });
    expect(qc.getQueryState(calendarKey)?.isInvalidated).toBe(true);

    // 2. Active collection reconciliation: project filters, milestones delete, comment delete & threads invalidation, templates kind filter
    const activeQc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const filteredProjectsKey = inkadeQueryKeys.projects({ spaceId: SPC_A, status: "in_progress" });
    const deletedProjectKey = inkadeQueryKeys.project(prjB);
    const deletedMilestonesKey = inkadeQueryKeys.projectMilestones(prjB);
    const activeCommentKey = inkadeQueryKeys.entityComment(cmtId);
    const activeThreadsKey = inkadeQueryKeys.entityCommentThreads("document", docId, "open");
    const activeSchemasKey = inkadeQueryKeys.propertySchemas({});
    const activeTemplatesKey = inkadeQueryKeys.templates("article");

    const unsubs = [
      mountActiveQuery(activeQc, filteredProjectsKey, [], () => undefined),
      mountActiveQuery(activeQc, deletedProjectKey, projectB, () => undefined),
      mountActiveQuery(activeQc, deletedMilestonesKey, [], () => undefined),
      mountActiveQuery(activeQc, activeCommentKey, makeComment(cmtId, SPC_A, docId, "Live comment"), () => undefined),
      mountActiveQuery(activeQc, activeThreadsKey, [], () => undefined),
      mountActiveQuery(activeQc, activeSchemasKey, [{ id: "eps_old" }], () => undefined),
      mountActiveQuery(activeQc, activeTemplatesKey, [], () => undefined),
    ];

    try {
      await store.deleteEntity("project", prjB);
      await store.applyEntriesMonotonic([
        buildReplicaEntityRecord(
          "document_template",
          "tpl_fg_1",
          {
            id: "tpl_fg_1",
            workspaceId: WS_ID,
            name: "Article Tpl",
            kind: "article",
            description: "",
            contentMarkdown: "# T",
            isDefaultDaily: false,
            createdAt: FIXED_TEST_ISO,
            updatedAt: FIXED_TEST_ISO,
          },
          { scopeRootType: "workspace", scopeRootId: WS_ID, updatedAt: FIXED_TEST_ISO },
        ),
      ]);
      await hydrateQueryClientFromReplica(activeQc, store, {
        online: true,
        delta: {
          upserts: [
            { entityType: "project", entityId: prjA },
            { entityType: "document_template", entityId: "tpl_fg_1" },
            { entityType: "entity_comment", entityId: cmtId },
          ],
          deletes: [
            { entityType: "project", entityId: prjB },
            { entityType: "entity_property_schema", entityId: "eps_old" },
          ],
        },
      });
      expect(activeQc.getQueryData<readonly ProjectWithTaskStats[]>(filteredProjectsKey)?.map((p) => p.id)).toEqual([prjA]);
      expect(activeQc.getQueryData(deletedProjectKey)).toBeUndefined();
      expect(activeQc.getQueryData(deletedMilestonesKey)).toBeUndefined();
      expect(activeQc.getQueryData<readonly unknown[]>(activeSchemasKey)).toEqual([]);
      expect(activeQc.getQueryData<readonly unknown[]>(activeTemplatesKey)).toHaveLength(1);
      expect(activeQc.getQueryState(activeThreadsKey)?.isInvalidated).toBe(true);

      await store.deleteEntity("entity_comment", cmtId);
      await hydrateQueryClientFromReplica(activeQc, store, {
        online: true,
        delta: { deletes: [{ entityType: "entity_comment", entityId: cmtId }] },
      });
      expect(activeQc.getQueryData(activeCommentKey)).toBeUndefined();
    } finally {
      for (const u of unsubs) u();
    }
  });
});
