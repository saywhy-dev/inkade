import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type DocumentRecord,
  type EntityLinkRecord,
  type OutlineNode,
  type ProjectRecord,
  type SavedView,
  type Space,
  type SyncMutationOp,
  type TaskRecord,
} from "@inkade/core";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import { MemoryReplicaStore, type AtomicReplicaProjection, type SyncEngine, type SyncSearchIndex } from "@inkade/sync-engine";
import { createConnectedSyncAdapter } from "./connected-sync-adapter.ts";

const WS_ID = asWorkspaceId("ws_test");
const SPACE_1 = asSpaceId("spc_1");
const SPACE_2 = asSpaceId("spc_2");
const DOC_1 = asDocumentId("doc_1");
const DOC_2 = asDocumentId("doc_2");
const DOC_DAILY = asDocumentId("doc_daily_1");
const TASK_1 = asTaskId("tsk_1");
const TASK_2 = asTaskId("tsk_2");
const TASK_SUB = asTaskId("tsk_sub_1");
const PROJ_1 = asProjectId("prj_1");
const VIEW_1 = asSavedViewId("vw_1");
const NOW = "2026-12-23T12:00:00.000Z";

function makeSpace(id: ReturnType<typeof asSpaceId>, name: string, sortOrder: number): Space {
  return {
    id,
    workspaceId: WS_ID,
    parentId: null,
    slug: name.toLowerCase(),
    name,
    icon: null,
    color: null,
    defaultKind: "article",
    guidanceDocId: null,
    sortOrder,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeDoc(overrides: Partial<DocumentRecord> & { readonly id: ReturnType<typeof asDocumentId> }): DocumentRecord {
  return {
    workspaceId: WS_ID,
    spaceId: SPACE_1,
    kind: "article",
    title: "Untitled",
    icon: null,
    docStatus: null,
    slug: overrides.id,
    dailyDate: null,
    excerpt: "Excerpt",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: NOW,
    updatedAt: NOW,
    contentMarkdown: "Body text",
    contentText: "Body text",
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskRecord> & { readonly id: ReturnType<typeof asTaskId> }): TaskRecord {
  return {
    workspaceId: WS_ID,
    spaceId: SPACE_1,
    projectId: PROJ_1,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    title: "Task",
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: "todo" as TaskRecord["statusId"],
    cancelRevertStatusId: null,
    priority: "none",
    orderKey: "a0",
    dueDate: null,
    dueTimeMin: null,
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    properties: null,
    tags: [],
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeProject(): ProjectRecord {
  return {
    id: PROJ_1,
    workspaceId: WS_ID,
    spaceId: SPACE_1,
    slug: "alpha",
    keyPrefix: "ALP",
    name: "Alpha Project",
    summary: "Core launch plan",
    icon: null,
    color: "indigo",
    status: "in_progress",
    leadId: null,
    descriptionDocId: null,
    guidanceDocId: null,
    startDate: null,
    targetDate: null,
    properties: null,
    sortOrder: 0,
    version: 1,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeOutlineNode(id: string, documentId: ReturnType<typeof asDocumentId>, orderKey: string, contentMarkdown: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId,
    parentNodeId: null,
    orderKey,
    contentMarkdown,
    contentText: contentMarkdown,
    noteMarkdown: "",
    noteText: "",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
  };
}

async function seedReplica(): Promise<MemoryReplicaStore> {
  const store = new MemoryReplicaStore("test");
  await store.applyEntriesMonotonic(
    [
      { key: `space:${SPACE_1}`, entityType: "space", entityId: SPACE_1, spaceId: SPACE_1, scopeRootType: "space", scopeRootId: SPACE_1, syncSeq: 1, version: 1, updatedAt: NOW, data: makeSpace(SPACE_1, "Inbox", 0) },
      { key: `space:${SPACE_2}`, entityType: "space", entityId: SPACE_2, spaceId: SPACE_2, scopeRootType: "space", scopeRootId: SPACE_2, syncSeq: 2, version: 1, updatedAt: NOW, data: makeSpace(SPACE_2, "Work", 1) },
      { key: `project:${PROJ_1}`, entityType: "project", entityId: PROJ_1, spaceId: SPACE_1, scopeRootType: "space", scopeRootId: SPACE_1, syncSeq: 3, version: 1, updatedAt: NOW, data: makeProject() },
      {
        key: `document:${DOC_1}`, entityType: "document", entityId: DOC_1, spaceId: SPACE_1, scopeRootType: "document", scopeRootId: DOC_1, syncSeq: 4, version: 1, updatedAt: NOW,
        data: makeDoc({ id: DOC_1, title: "Alpha Guide", tags: ["research"], pinned: true, contentMarkdown: "Offline sync guide", contentText: "Offline sync guide", excerpt: "Offline sync guide" }),
      },
      {
        key: `document:${DOC_2}`, entityType: "document", entityId: DOC_2, spaceId: SPACE_2, scopeRootType: "document", scopeRootId: DOC_2, syncSeq: 5, version: 1, updatedAt: "2026-12-23T11:00:00.000Z",
        data: makeDoc({ id: DOC_2, spaceId: SPACE_2, title: "Draft Notes", tags: ["work"], contentMarkdown: "Draft content", contentText: "Draft content", excerpt: "Draft content" }),
      },
      {
        key: `document:${DOC_DAILY}`, entityType: "document", entityId: DOC_DAILY, spaceId: SPACE_1, scopeRootType: "document", scopeRootId: DOC_DAILY, syncSeq: 6, version: 1, updatedAt: NOW,
        data: makeDoc({ id: DOC_DAILY, kind: "outline", title: "2026-12-23", slug: "2026-12-23", dailyDate: "2026-12-23", contentMarkdown: "", contentText: "", excerpt: "" }),
      },
      {
        key: "outline_node:nod_1", entityType: "outline_node", entityId: "nod_1", spaceId: SPACE_1, scopeRootType: "document", scopeRootId: DOC_DAILY, syncSeq: 7, version: 1, updatedAt: NOW,
        data: makeOutlineNode("nod_1", DOC_DAILY, "a0", "First bullet"),
      },
      {
        key: `task:${TASK_1}`, entityType: "task", entityId: TASK_1, spaceId: SPACE_1, scopeRootType: "task", scopeRootId: TASK_1, syncSeq: 8, version: 1, updatedAt: NOW,
        data: makeTask({ id: TASK_1, title: "Ship Alpha", orderKey: "a0", scheduledDate: "2026-12-23", tags: ["launch"] }),
      },
      {
        key: `task:${TASK_2}`, entityType: "task", entityId: TASK_2, spaceId: SPACE_1, scopeRootType: "task", scopeRootId: TASK_2, syncSeq: 9, version: 1, updatedAt: NOW,
        data: makeTask({ id: TASK_2, title: "Done Item", orderKey: "a1", completedAt: NOW, statusId: "done" as TaskRecord["statusId"] }),
      },
      {
        key: `task:${TASK_SUB}`, entityType: "task", entityId: TASK_SUB, spaceId: SPACE_1, scopeRootType: "task", scopeRootId: TASK_SUB, syncSeq: 10, version: 1, updatedAt: NOW,
        data: makeTask({ id: TASK_SUB, title: "Subtask", parentTaskId: TASK_1, orderKey: "a2" }),
      },
      {
        key: `saved_view:${VIEW_1}`, entityType: "saved_view", entityId: VIEW_1, spaceId: null, scopeRootType: "saved_view", scopeRootId: VIEW_1, syncSeq: 11, version: 1, updatedAt: NOW,
        data: {
          id: VIEW_1,
          workspaceId: WS_ID,
          targetEntityType: "document",
          name: "Pinned Research",
          filter: { pinnedOnly: true, tag: "research" },
          displayMode: "table",
          groupByField: null,
          visibleColumns: null,
          columnWidths: null,
          sortRules: null,
          sortOrder: 0,
          createdAt: NOW,
          updatedAt: NOW,
        } satisfies SavedView,
      },
      {
        key: "entity_link:lnk_1", entityType: "entity_link", entityId: "lnk_1", spaceId: SPACE_1, scopeRootType: "task", scopeRootId: TASK_1, syncSeq: 12, version: 1, updatedAt: NOW,
        data: {
          id: "lnk_1" as EntityLinkRecord["id"],
          workspaceId: WS_ID,
          srcType: "task",
          srcId: TASK_1,
          srcSpaceId: SPACE_1,
          dstType: "document",
          dstId: DOC_1,
          dstSpaceId: SPACE_1,
          dstUnresolvedKey: null,
          relationKind: "derived_from",
          anchor: null,
          reanchorStatus: "anchored",
          version: 1,
          createdAt: NOW,
          updatedAt: NOW,
        } satisfies EntityLinkRecord,
      },
    ],
    [],
    { bootstrapComplete: true, bootstrapPhase: "full" },
  );
  return store;
}

function createFakeEngine(replicaStore: MemoryReplicaStore, online = true) {
  const enqueuedOps: SyncMutationOp[] = [];
  const deltaListeners = new Set<() => void>();
  const applyProjection = async (projection?: AtomicReplicaProjection) => {
    if (!projection) return;
    await replicaStore.applyEntriesMonotonic(projection.puts ?? [], projection.deletes ?? []);
    for (const listener of deltaListeners) listener();
  };
  let seq = 0;
  const engine = {
    getState: () => ({ online, bootstrapComplete: true }),
    subscribeReplicaDelta: (listener: () => void) => {
      deltaListeners.add(listener);
      return () => {
        deltaListeners.delete(listener);
      };
    },
    async enqueueMutationWithProjection(input: {
      readonly op: SyncMutationOp;
      readonly projection?: AtomicReplicaProjection | undefined;
    }) {
      seq += 1;
      enqueuedOps.push(input.op);
      await applyProjection(input.projection);
      return {
        record: { mutationId: `mut_${seq}`, op: input.op },
        appliedEntities: [],
        deletedEntities: [],
      };
    },
    async enqueueMutationGroupWithProjection(input: {
      readonly ops: readonly SyncMutationOp[];
      readonly projection?: AtomicReplicaProjection | undefined;
    }) {
      seq += 1;
      enqueuedOps.push(...input.ops);
      await applyProjection(input.projection);
      return {
        records: input.ops.map((op, i) => ({ mutationId: `mut_${seq}_${i}`, op })),
        appliedEntities: [],
        deletedEntities: [],
      };
    },
  } as unknown as SyncEngine;
  return { engine, enqueuedOps };
}

describe("ConnectedSyncAdapter", () => {
  test("reads all domain entities from fresh replica with pagination, stats, links, tags, and search", async () => {
    const replicaStore = await seedReplica();
    const adapter = createConnectedSyncAdapter({
      replicaStore,
      workspaceId: WS_ID,
      defaultSpaceId: SPACE_1,
      isReplicaFresh: () => true,
    });
    expect(adapter.mode).toBe("connected");

    const spaces = await adapter.spaces.list();
    expect(spaces.map((s) => s.id)).toEqual([SPACE_1, SPACE_2]);

    const docs = await adapter.documents.list({ pinnedOnly: true });
    expect(docs.map((d) => d.id)).toEqual([DOC_1]);

    const docPage1 = await adapter.documents.listPage({}, null, 2);
    expect(docPage1.documents.length).toBe(2);
    expect(docPage1.hasMore).toBe(true);
    const docPage2 = await adapter.documents.listPage({}, docPage1.nextCursor, 2);
    expect(docPage2.documents.length).toBe(1);
    expect(docPage2.hasMore).toBe(false);

    const openTasks = await adapter.tasks.list({ includeCompleted: false });
    expect(openTasks.map((t) => t.id)).toEqual([TASK_1, TASK_SUB]);

    const taskPage1 = await adapter.tasks.listPage({ includeCompleted: true, limit: 2 });
    expect(taskPage1.tasks.map((t) => t.id)).toEqual([TASK_1, TASK_2]);
    expect(taskPage1.hasMore).toBe(true);
    const taskPage2 = await adapter.tasks.listPage({
      includeCompleted: true,
      limit: 2,
      ...(taskPage1.nextCursor ? { cursor: taskPage1.nextCursor } : {}),
    });
    expect(taskPage2.tasks.map((t) => t.id)).toEqual([TASK_SUB]);

    const subtasks = await adapter.tasks.listSubtasks(TASK_1);
    expect(subtasks.map((t) => t.id)).toEqual([TASK_SUB]);

    const projects = await adapter.projects.list();
    expect(projects).toHaveLength(1);
    expect(projects[0]?.taskStats).toEqual({ totalTaskCount: 3, completedTaskCount: 1 });

    const daily = await adapter.daily.get("2026-12-23");
    expect(daily?.document.id).toBe(DOC_DAILY);
    expect(daily?.nodes.map((n) => n.id)).toEqual([asOutlineNodeId("nod_1")]);

    const views = await adapter.savedViews.list();
    expect(views.map((v) => v.id)).toEqual([VIEW_1]);

    const tags = await adapter.tags.list();
    expect(tags.map((t) => t.tagKey)).toEqual(["research", "work"]);

    const links = await adapter.links.list({ srcType: "task", srcId: TASK_1 });
    expect(links.map((l) => l.id)).toEqual([asLinkId("lnk_1")]);

    const searchHits = await adapter.searchEnriched({ query: "Alpha" });
    expect(searchHits.map((h) => `${h.entityType}:${h.entityId}`)).toEqual([
      `document:${DOC_1}`,
      `project:${PROJ_1}`,
      `task:${TASK_1}`,
      `task:${TASK_2}`,
      `task:${TASK_SUB}`,
    ]);
    const pinnedHits = await adapter.searchEnriched({ query: "Alpha", pinnedOnly: true });
    expect(pinnedHits.map((h) => h.entityId)).toEqual([DOC_1]);
  });

  test("enqueues Sync V4 mutations with optimistic replica projections and notifies subscribers", async () => {
    const replicaStore = await seedReplica();
    const { engine, enqueuedOps } = createFakeEngine(replicaStore);
    const adapter = createConnectedSyncAdapter({
      engine,
      replicaStore,
      workspaceId: WS_ID,
      defaultSpaceId: SPACE_1,
      isReplicaFresh: () => true,
    });
    let notifications = 0;
    const unsub = adapter.subscribe(() => {
      notifications += 1;
    });

    const createdDoc = await adapter.documents.create({
      spaceId: SPACE_1,
      kind: "article",
      title: "Created Offline",
      contentMarkdown: "Initial body",
      tags: ["sync"],
    });
    expect((await adapter.documents.get(createdDoc.id))?.title).toBe("Created Offline");

    const updatedDoc = await adapter.documents.update(createdDoc.id, {
      title: "Updated Title",
      contentMarkdown: "Updated body",
      tags: ["sync", "v4"],
    });
    expect(updatedDoc.contentText).toBe("Updated body");
    expect(enqueuedOps.some((op) => op.op === "object.patch")).toBe(true);
    expect(enqueuedOps.some((op) => op.op === "prose.patch")).toBe(true);

    await adapter.documents.trash(createdDoc.id);
    expect((await adapter.documents.get(createdDoc.id))?.trashedAt).not.toBeNull();
    await adapter.documents.restore(createdDoc.id);
    expect((await adapter.documents.get(createdDoc.id))?.trashedAt).toBeNull();

    const appended = await adapter.daily.append("2026-12-24", { contentMarkdown: "New day item" });
    expect(appended.created).toBe(true);
    expect((await adapter.outlineNodes.list(appended.document.id)).length).toBe(1);

    const batchRes = await adapter.outlineNodes.batch(appended.document.id, [
      { op: "create", tempId: "tmp_child", parentNodeId: appended.node.id, contentMarkdown: "Child" },
      { op: "update", nodeId: appended.node.id, checked: true },
    ]);
    expect(batchRes.created).toHaveLength(1);
    expect(batchRes.updated[0]?.checked).toBe(true);

    await adapter.tags.setEntityTags("document", createdDoc.id, ["v4", "final"]);
    expect((await adapter.documents.get(createdDoc.id))?.tags).toEqual(["v4", "final"]);

    const view = await adapter.savedViews.create({ name: "My Tasks", targetEntityType: "task", filter: {} });
    expect((await adapter.savedViews.update(view.id, { name: "Renamed Tasks" }))?.name).toBe("Renamed Tasks");
    await adapter.savedViews.delete(view.id);
    expect((await adapter.savedViews.list()).some((v) => v.id === view.id)).toBe(false);

    const task = await adapter.tasks.create({ spaceId: SPACE_1, title: "Write tests", projectId: PROJ_1 });
    await adapter.tasks.complete(task.id, true);
    expect((await adapter.tasks.get(task.id))?.completedAt).not.toBeNull();
    expect((await adapter.projects.get(PROJ_1))?.taskStats).toEqual({ totalTaskCount: 4, completedTaskCount: 2 });

    await adapter.documents.delete(createdDoc.id);
    expect(await adapter.documents.get(createdDoc.id)).toBeNull();
    expect(notifications).toBeGreaterThan(0);
    unsub();
  });

  test("falls back to HTTP when replica is stale and propagates authoritative 403 while mapping 404 to null", async () => {
    const replicaStore = await seedReplica();
    const { engine } = createFakeEngine(replicaStore, true);
    let failWith: Error | null = null;
    const remoteDoc = makeDoc({ id: DOC_1, title: "Remote Authoritative" });
    const fakeClient = {
      documents: {
        get: (id: ReturnType<typeof asDocumentId>) => {
          if (failWith) return Promise.reject(failWith);
          return id === DOC_1
            ? Promise.resolve(remoteDoc)
            : Promise.reject(new InkadeApiError(404, "NOT_FOUND", "missing"));
        },
        list: () => Promise.resolve([]),
      },
      search: {
        query: () =>
          Promise.resolve({
            hits: [
              {
                entityType: "document",
                entityId: DOC_1,
                documentId: DOC_1,
                nodeId: null,
                spaceId: SPACE_1,
                kind: "article",
                title: "Alpha Guide",
                snippet: "Remote hit",
                tags: ["research"],
                score: 5,
                updatedAt: NOW,
              },
            ],
            nextCursor: null,
            hasMore: false,
            trustTier: "owner_authored",
          }),
      },
    } as unknown as InkadeClient;
    const searchIndex: SyncSearchIndex = {
      upsertDocuments: () => Promise.resolve(),
      removeDocuments: () => Promise.resolve(),
      replaceAll: () => Promise.resolve(),
      clear: () => Promise.resolve(),
      getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
      searchEnriched: () =>
        Promise.resolve([
          {
            id: DOC_1,
            spaceId: SPACE_1,
            updatedAt: NOW,
            score: 2,
            terms: ["alpha"],
            title: "Alpha Guide",
            slug: DOC_1,
            kind: "article",
            excerpt: "Local FTS hit",
            tags: ["research"],
          },
        ]),
    };

    const adapter = createConnectedSyncAdapter({
      client: fakeClient,
      engine,
      replicaStore,
      searchIndex,
      isReplicaFresh: () => false,
    });

    expect((await adapter.documents.get(DOC_1))?.title).toBe("Remote Authoritative");
    expect(await adapter.documents.get(asDocumentId("doc_missing"))).toBeNull();

    failWith = new InkadeApiError(403, "FORBIDDEN", "denied");
    let caught: unknown;
    try {
      await adapter.documents.get(DOC_1);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(InkadeApiError);
    expect((caught as InkadeApiError).status).toBe(403);

    failWith = new TypeError("Failed to fetch");
    expect((await adapter.documents.get(DOC_1))?.title).toBe("Alpha Guide");

    const fused = await adapter.searchEnriched({ query: "Alpha" });
    const docHit = fused.find((h) => h.entityId === DOC_1);
    expect(docHit?.source).toBe("both");
  });

  test("enqueues pre-bootstrap project patch when caller provides expectedVersion", async () => {
    const emptyReplica = new MemoryReplicaStore("empty");
    const { engine, enqueuedOps } = createFakeEngine(emptyReplica, true);
    const adapter = createConnectedSyncAdapter({
      engine,
      replicaStore: emptyReplica,
      workspaceId: WS_ID,
      defaultSpaceId: SPACE_1,
      isReplicaFresh: () => false,
    });
    expect(await adapter.projects.update(PROJ_1, { name: "No Version" })).toBeNull();
    expect(enqueuedOps).toHaveLength(0);
    expect(
      await adapter.projects.update(PROJ_1, { name: "Pre-bootstrap Rename", expectedVersion: 3 }),
    ).toBeNull();
    expect(enqueuedOps).toEqual([
      {
        op: "object.patch",
        entityType: "project",
        entityId: PROJ_1,
        expectedVersion: 3,
        patch: { name: "Pre-bootstrap Rename" },
      },
    ]);
  });
});
