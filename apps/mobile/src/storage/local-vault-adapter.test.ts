import { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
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
import {
  createConnectedSyncAdapter,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import {
  MemoryReplicaStore,
  type AtomicReplicaProjection,
  type SyncEngine,
} from "@inkade/sync-engine";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { removeKvKey } from "./kv.ts";
import { createLocalVaultAdapter } from "./local-vault-adapter.ts";
import { createLocalVaultId } from "./local-vault-id.ts";
import {
  LocalVaultReadOnlyError,
  LocalVaultWriter,
  openLocalVaultStore,
  type LocalVaultStoreHandle,
} from "./local-vault-store.ts";

const WS_LOCAL = asWorkspaceId("ws_local_vault");
const SPC_INBOX = asSpaceId("spc_inbox");
const SPC_WORK = asSpaceId("spc_work");
const SPC_ARCH = asSpaceId("spc_arch");
const DOC_ALPHA = asDocumentId("doc_alpha");
const DOC_BETA = asDocumentId("doc_beta");
const DOC_CLIP = asDocumentId("doc_clip");
const DOC_TRASH = asDocumentId("doc_trash");
const DOC_HIDDEN = asDocumentId("doc_hidden");
const DOC_DAILY = asDocumentId("doc_daily_23");
const NOD_ROOT = asOutlineNodeId("nod_root_1");
const PRJ_CORE = asProjectId("prj_core");
const PRJ_ARCH = asProjectId("prj_arch");
const TSK_A = asTaskId("tsk_a");
const TSK_B = asTaskId("tsk_b");
const TSK_SUB = asTaskId("tsk_sub");
const TSK_TRASH = asTaskId("tsk_trash");
const VIEW_1 = asSavedViewId("vw_pinned");
const T1 = "2026-12-23T12:00:00.000Z";
const T2 = "2026-12-23T11:00:00.000Z";
const T3 = "2026-12-23T10:00:00.000Z";

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const exec: SqliteExecutor = {
    exec: (sql) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql, params) => {
      const stmt = db.prepare(sql);
      const info = stmt.run(...((params ?? []) as Parameters<typeof stmt.run>));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) });
    },
    get: <T>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.prepare(sql);
      const row = stmt.get(...((params ?? []) as Parameters<typeof stmt.get>)) as T | null | undefined;
      return Promise.resolve(row ?? null);
    },
    all: <T>(sql: string, params?: readonly unknown[]) => {
      const stmt = db.prepare(sql);
      return Promise.resolve(stmt.all(...((params ?? []) as Parameters<typeof stmt.all>)) as T[]);
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T>) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const res = await fn(exec);
        db.exec("COMMIT");
        return res;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return exec;
}

const openDbs: Database[] = [];

function makeSeedSpaces(): readonly Space[] {
  return [
    {
      id: SPC_INBOX, workspaceId: WS_LOCAL, parentId: null, slug: "inbox", name: "Inbox",
      icon: null, color: null, defaultKind: "article", guidanceDocId: null,
      sortOrder: 0, archivedAt: null, createdAt: T3, updatedAt: T1,
    },
    {
      id: SPC_WORK, workspaceId: WS_LOCAL, parentId: null, slug: "work", name: "Work",
      icon: null, color: null, defaultKind: "article", guidanceDocId: null,
      sortOrder: 1, archivedAt: null, createdAt: T2, updatedAt: T1,
    },
    {
      id: SPC_ARCH, workspaceId: WS_LOCAL, parentId: null, slug: "archive", name: "Archive",
      icon: null, color: null, defaultKind: "article", guidanceDocId: null,
      sortOrder: 2, archivedAt: T1, createdAt: T1, updatedAt: T1,
    },
  ];
}

function makeSeedDocs(): readonly DocumentRecord[] {
  const base = {
    workspaceId: WS_LOCAL, icon: null, docStatus: null, dailyDate: null, sourceUrl: null,
    sourceMeta: null, properties: { score: 12.3456 }, version: 1, pinned: false,
    unreadAgentUpdate: false, visibility: "user" as const, trustTier: "owner_authored" as const,
    ownerAttestedAt: null, ownerAttestedBy: null, ownerAttestedHash: null, triage: null,
    lastEditedByType: "human" as const, trashedAt: null, trashGeneration: null,
    createdAt: T3, updatedAt: T2,
  };
  return [
    {
      ...base, id: DOC_ALPHA, spaceId: SPC_INBOX, kind: "article", title: "Alpha Guide",
      slug: "alpha-guide", contentMarkdown: "Offline sync architecture", contentText: "Offline sync architecture",
      excerpt: "Offline sync architecture", tags: ["research", "sync"], pinned: true, updatedAt: T1,
      readingMinutes: 4,
    },
    {
      ...base, id: DOC_BETA, spaceId: SPC_WORK, kind: "article", title: "Beta Plan",
      slug: "beta-plan", contentMarkdown: "Alpha roadmap details", contentText: "Alpha roadmap details",
      excerpt: "Alpha roadmap details", tags: ["work"], updatedAt: T2,
      triage: { archived: false, snoozedUntil: null, markedUnread: true, noteMarkdown: null },
    },
    {
      ...base, id: DOC_CLIP, spaceId: SPC_WORK, kind: "clip", title: "Web Clip",
      slug: "web-clip", contentMarkdown: "Clipped reading item", contentText: "Clipped reading item",
      excerpt: "Clipped reading item", tags: ["reading"], unreadAgentUpdate: true, updatedAt: T3,
    },
    {
      ...base, id: DOC_TRASH, spaceId: SPC_INBOX, kind: "article", title: "Trashed Note",
      slug: "trashed-note", contentMarkdown: "Deleted content", contentText: "Deleted content",
      excerpt: "Deleted content", tags: [], trashedAt: T1, updatedAt: T1,
    },
    {
      ...base, id: DOC_HIDDEN, spaceId: SPC_INBOX, kind: "article", title: "System Hidden",
      slug: "system-hidden", contentMarkdown: "Internal", contentText: "Internal",
      excerpt: "Internal", tags: [], visibility: "system_hidden", updatedAt: T1,
    },
    {
      ...base, id: DOC_DAILY, spaceId: SPC_INBOX, kind: "outline", title: "2026-12-23",
      slug: "2026-12-23", dailyDate: "2026-12-23", contentMarkdown: "", contentText: "", excerpt: "",
      tags: [], updatedAt: T3,
    },
  ];
}

function makeSeedProjects(): readonly ProjectRecord[] {
  return [
    {
      id: PRJ_CORE, workspaceId: WS_LOCAL, spaceId: SPC_INBOX, slug: "core-alpha",
      keyPrefix: "CORE", name: "Alpha Core", summary: "Unified adapter milestone",
      icon: null, color: "indigo", status: "in_progress", leadId: null,
      descriptionDocId: null, guidanceDocId: null, startDate: null, targetDate: null,
      properties: null, sortOrder: 0, version: 1, archivedAt: null, createdAt: T3, updatedAt: T1,
    },
    {
      id: PRJ_ARCH, workspaceId: WS_LOCAL, spaceId: SPC_WORK, slug: "old-project",
      keyPrefix: "OLD", name: "Archived Project", summary: "Done",
      icon: null, color: "neutral", status: "completed", leadId: null,
      descriptionDocId: null, guidanceDocId: null, startDate: null, targetDate: null,
      properties: null, sortOrder: 1, version: 1, archivedAt: T1, createdAt: T2, updatedAt: T1,
    },
  ];
}

function makeSeedTasks(): readonly TaskRecord[] {
  const base = {
    workspaceId: WS_LOCAL, milestoneId: null, parentTaskId: null, treeDepth: 0,
    sequenceNumber: null, taskKey: null, descriptionMarkdown: "", descriptionText: "",
    cancelRevertStatusId: null, assigneeId: null, delegatedBindingId: null, reporterId: null,
    estimate: null, dueDate: null, dueTimeMin: null, scheduledDate: null, scheduledSlot: null,
    scheduledStartMin: null, durationMin: null, timezone: "UTC", recurrenceRule: null,
    recurrenceMode: "schedule" as const, spawnedNextTaskId: null, sourceKind: "native" as const,
    trustTier: "owner_authored" as const, completedAt: null, canceledAt: null, trashedAt: null,
    properties: null, tags: [] as string[], version: 1, createdAt: T3, updatedAt: T1,
  };
  return [
    {
      ...base, id: TSK_A, spaceId: SPC_INBOX, projectId: PRJ_CORE, title: "Alpha Ship",
      descriptionMarkdown: "Release checklist", descriptionText: "Release checklist",
      statusId: "todo" as TaskRecord["statusId"], priority: "p1", orderKey: "a0",
      scheduledDate: "2026-12-23", tags: ["launch"],
    },
    {
      ...base, id: TSK_B, spaceId: SPC_WORK, projectId: PRJ_CORE, title: "Verify Parity",
      statusId: "done" as TaskRecord["statusId"], priority: "p2", orderKey: "a1",
      completedAt: T1, tags: ["qa"],
    },
    {
      ...base, id: TSK_SUB, spaceId: SPC_INBOX, projectId: PRJ_CORE, parentTaskId: TSK_A,
      title: "Write Subtask", statusId: "todo" as TaskRecord["statusId"], priority: "p3",
      orderKey: "a2", tags: [],
    },
    {
      ...base, id: TSK_TRASH, spaceId: SPC_INBOX, projectId: PRJ_CORE,
      title: "Trashed Task", statusId: "todo" as TaskRecord["statusId"], priority: "none",
      orderKey: "a3", trashedAt: T1,
    },
  ];
}

function makeSeedOutlineNode(): OutlineNode {
  return {
    id: NOD_ROOT, documentId: DOC_DAILY, parentNodeId: null, orderKey: "a0",
    contentMarkdown: "Daily focus bullet", contentText: "Daily focus bullet",
    noteMarkdown: "Preserve me", noteText: "Preserve me", checked: false, collapsed: false,
    authorType: "human", authorId: null, sourceBindingId: null,
    mirrorOfNodeId: null, mirrorCount: null, rolledOverToDocId: null,
    embeddedEntity: null, createdAt: T3, updatedAt: T1, deletedAt: null,
  };
}

function makeSeedSavedView(): SavedView {
  return {
    id: VIEW_1, workspaceId: WS_LOCAL, targetEntityType: "document", name: "Pinned Sync",
    filter: { pinnedOnly: true, tag: "sync" }, displayMode: "table", groupByField: null,
    visibleColumns: ["title", "tags"], columnWidths: { title: 220 }, sortRules: null,
    sortOrder: 0, createdAt: T3, updatedAt: T1,
  };
}

function makeSeedLink(): EntityLinkRecord {
  return {
    id: "lnk_seed" as EntityLinkRecord["id"], workspaceId: WS_LOCAL,
    srcType: "task", srcId: TSK_A, srcSpaceId: SPC_INBOX,
    dstType: "document", dstId: DOC_ALPHA, dstSpaceId: SPC_INBOX,
    dstUnresolvedKey: null, relationKind: "derived_from",
    anchor: null, reanchorStatus: "anchored", version: 1, createdAt: T3, updatedAt: T1,
  };
}

async function createSymmetryPair(): Promise<{
  readonly local: WorkspaceDataAdapter;
  readonly connected: WorkspaceDataAdapter;
  readonly handle: LocalVaultStoreHandle;
  readonly executor: SqliteExecutor;
}> {
  const db = new Database(":memory:");
  openDbs.push(db);
  const executor = createBunSqliteExecutor(db);
  const handle = await openLocalVaultStore(createLocalVaultId(), { executor });
  const writer = new LocalVaultWriter({ handle });

  const replicaStore = new MemoryReplicaStore("connected-test");
  const spaces = makeSeedSpaces();
  const docs = makeSeedDocs();
  const projects = makeSeedProjects();
  const tasks = makeSeedTasks();
  const rootNode = makeSeedOutlineNode();
  const savedView = makeSeedSavedView();
  const link = makeSeedLink();

  for (const sp of spaces) {
    await writer.upsertSpace({
      id: sp.id, slug: sp.slug, name: sp.name, defaultKind: sp.defaultKind,
      sortOrder: sp.sortOrder, archivedAt: sp.archivedAt, workspaceId: sp.workspaceId,
      createdAt: sp.createdAt, updatedAt: sp.updatedAt,
    });
  }
  for (const doc of docs) {
    await writer.upsertDocument({
      id: doc.id, spaceId: doc.spaceId, kind: doc.kind, title: doc.title, slug: doc.slug,
      contentMarkdown: doc.contentMarkdown, contentText: doc.contentText, tags: doc.tags,
      dailyDate: doc.dailyDate, pinned: doc.pinned, visibility: doc.visibility,
      properties: doc.properties ?? undefined, triage: doc.triage, readingMinutes: doc.readingMinutes,
      trashedAt: doc.trashedAt, createdAt: doc.createdAt, updatedAt: doc.updatedAt,
    });
    if (doc.unreadAgentUpdate) {
      await executor.run(
        "UPDATE local_replica_entities SET unread_agent_update = 1, data_json = ? WHERE entity_key = ?",
        [JSON.stringify({ ...doc, unreadAgentUpdate: true }), `document:${doc.id}`],
      );
    }
  }
  for (const proj of projects) {
    await writer.upsertProject({
      id: proj.id, spaceId: proj.spaceId, name: proj.name, slug: proj.slug,
      keyPrefix: proj.keyPrefix, summary: proj.summary, color: proj.color,
      status: proj.status, sortOrder: proj.sortOrder, archivedAt: proj.archivedAt,
      createdAt: proj.createdAt, updatedAt: proj.updatedAt,
    });
  }
  for (const task of tasks) {
    await writer.upsertTask({
      id: task.id, spaceId: task.spaceId, projectId: task.projectId,
      parentTaskId: task.parentTaskId, title: task.title, statusId: task.statusId,
      priority: task.priority, orderKey: task.orderKey, scheduledDate: task.scheduledDate,
      descriptionMarkdown: task.descriptionMarkdown, tags: task.tags,
      completedAt: task.completedAt, canceledAt: task.canceledAt, trashedAt: task.trashedAt,
      createdAt: task.createdAt, updatedAt: task.updatedAt,
    });
  }
  await writer.patchOutlineNodes(DOC_DAILY, [
    {
      op: "upsert",
      node: {
        id: rootNode.id, parentNodeId: null, orderKey: rootNode.orderKey,
        contentMarkdown: rootNode.contentMarkdown, noteMarkdown: rootNode.noteMarkdown,
        checked: rootNode.checked, collapsed: rootNode.collapsed,
        createdAt: rootNode.createdAt, updatedAt: rootNode.updatedAt,
      },
    },
  ]);
  await executor.run(
    `INSERT INTO local_replica_entities (
      entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
      sync_seq, version, updated_at, visibility, data_json, oversize
    ) VALUES (?, 'saved_view', ?, NULL, 'saved_view', ?, 100, 1, ?, 'user', ?, 0)`,
    [`saved_view:${VIEW_1}`, VIEW_1, VIEW_1, T1, JSON.stringify(savedView)],
  );
  await writer.upsertEntityLink({
    id: link.id, srcType: link.srcType, srcId: link.srcId, srcSpaceId: link.srcSpaceId,
    dstType: link.dstType, dstId: link.dstId, dstSpaceId: link.dstSpaceId,
    relationKind: link.relationKind, createdAt: link.createdAt, updatedAt: link.updatedAt,
  });

  await replicaStore.applyEntriesMonotonic(
    [
      ...spaces.map((sp, i) => ({
        key: `space:${sp.id}`, entityType: "space" as const, entityId: sp.id,
        spaceId: sp.id, scopeRootType: "space" as const, scopeRootId: sp.id,
        syncSeq: i + 1, version: 1, updatedAt: sp.updatedAt, data: sp,
      })),
      ...docs.map((doc, i) => ({
        key: `document:${doc.id}`, entityType: "document" as const, entityId: doc.id,
        spaceId: doc.spaceId, scopeRootType: "document" as const, scopeRootId: doc.id,
        syncSeq: 20 + i, version: 1, updatedAt: doc.updatedAt, data: doc,
      })),
      ...projects.map((proj, i) => ({
        key: `project:${proj.id}`, entityType: "project" as const, entityId: proj.id,
        spaceId: proj.spaceId, scopeRootType: "space" as const, scopeRootId: proj.spaceId,
        syncSeq: 40 + i, version: 1, updatedAt: proj.updatedAt, data: proj,
      })),
      ...tasks.map((task, i) => ({
        key: `task:${task.id}`, entityType: "task" as const, entityId: task.id,
        spaceId: task.spaceId, scopeRootType: "task" as const, scopeRootId: task.id,
        syncSeq: 60 + i, version: 1, updatedAt: task.updatedAt, data: task,
      })),
      {
        key: `outline_node:${rootNode.id}`, entityType: "outline_node", entityId: rootNode.id,
        spaceId: SPC_INBOX, scopeRootType: "document", scopeRootId: DOC_DAILY,
        syncSeq: 80, version: 1, updatedAt: T1, data: rootNode,
      },
      {
        key: `saved_view:${VIEW_1}`, entityType: "saved_view", entityId: VIEW_1,
        spaceId: null, scopeRootType: "saved_view", scopeRootId: VIEW_1,
        syncSeq: 81, version: 1, updatedAt: T1, data: savedView,
      },
      {
        key: `entity_link:${link.id}`, entityType: "entity_link", entityId: link.id,
        spaceId: SPC_INBOX, scopeRootType: "task", scopeRootId: TSK_A,
        syncSeq: 82, version: 1, updatedAt: T1, data: link,
      },
    ],
    [],
    { bootstrapComplete: true, bootstrapPhase: "full" },
  );

  const listeners = new Set<() => void>();
  let seq = 0;
  const applyProjection = async (projection?: AtomicReplicaProjection) => {
    if (!projection) return;
    await replicaStore.applyEntriesMonotonic(projection.puts ?? [], projection.deletes ?? []);
    for (const l of listeners) l();
  };
  const engine = {
    getState: () => ({ online: true, bootstrapComplete: true }),
    subscribeReplicaDelta: (l: () => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    async enqueueMutationWithProjection(input: {
      readonly op: SyncMutationOp;
      readonly projection?: AtomicReplicaProjection | undefined;
    }) {
      seq += 1;
      await applyProjection(input.projection);
      return { record: { mutationId: `m_${seq}`, op: input.op }, appliedEntities: [], deletedEntities: [] };
    },
    async enqueueMutationGroupWithProjection(input: {
      readonly ops: readonly SyncMutationOp[];
      readonly projection?: AtomicReplicaProjection | undefined;
    }) {
      seq += 1;
      await applyProjection(input.projection);
      return {
        records: input.ops.map((op, i) => ({ mutationId: `m_${seq}_${i}`, op })),
        appliedEntities: [],
        deletedEntities: [],
      };
    },
  } as unknown as SyncEngine;

  return {
    local: createLocalVaultAdapter({ handle, writer, defaultSpaceId: SPC_INBOX }),
    connected: createConnectedSyncAdapter({
      engine,
      replicaStore,
      searchIndex: handle.stores.searchIndex,
      workspaceId: WS_LOCAL,
      defaultSpaceId: SPC_INBOX,
      isReplicaFresh: () => true,
    }),
    handle,
    executor,
  };
}

beforeAll(async () => {
  await ensureRnModuleMocks();
});

beforeEach(() => {
  removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
});

afterEach(() => {
  removeKvKey(MOBILE_KV_KEYS.localVaultRegistry);
  for (const db of openDbs.splice(0)) db.close();
});

describe("LocalVaultAdapter ↔ ConnectedSyncAdapter three-way symmetry", () => {
  test("matches on documents, tasks (filter/sort/page), projects (taskStats), spaces, outlineNodes, daily, savedViews, tags, links, and searchEnriched", async () => {
    const { local, connected, executor } = await createSymmetryPair();
    expect(local.mode).toBe("local_only");
    expect(connected.mode).toBe("connected");

    // Verify Slice 0.3 10,000x numeric property index contract stayed intact.
    const propRow = await executor.get<{ readonly value_num_int: number }>(
      "SELECT value_num_int FROM local_replica_property_index WHERE entity_key = ? AND field_key = ?",
      [`document:${DOC_ALPHA}`, "score"],
    );
    expect(propRow?.value_num_int).toBe(123456);

    // Spaces
    expect((await local.spaces.list()).map((s) => s.id)).toEqual(
      (await connected.spaces.list()).map((s) => s.id),
    );
    expect((await local.spaces.list({ includeArchived: true })).map((s) => s.id)).toEqual(
      (await connected.spaces.list({ includeArchived: true })).map((s) => s.id),
    );

    // Road 1: Documents (filters, sort order, unread, trash, pagination, cross-adapter cursor)
    for (const filter of [
      {},
      { spaceId: SPC_WORK },
      { kind: "clip" as const },
      { tag: "sync" },
      { pinnedOnly: true },
      { unreadOnly: true },
      { trashedOnly: true },
      { dailyDate: "2026-12-23" },
      { q: "Offline" },
      { limit: 2 },
    ]) {
      const localIds = (await local.documents.list(filter)).map((d) => d.id);
      const connectedIds = (await connected.documents.list(filter)).map((d) => d.id);
      expect(localIds).toEqual(connectedIds);
    }

    const localDocP1 = await local.documents.listPage({}, null, 2);
    const connDocP1 = await connected.documents.listPage({}, null, 2);
    expect(localDocP1.documents.map((d) => d.id)).toEqual(connDocP1.documents.map((d) => d.id));
    expect(localDocP1.total).toBe(connDocP1.total);
    expect(localDocP1.hasMore).toBe(true);
    // Cross-adapter cursor compatibility: feed Connected cursor into LocalVaultAdapter!
    const localDocP2 = await local.documents.listPage({}, connDocP1.nextCursor, 2);
    const connDocP2 = await connected.documents.listPage({}, connDocP1.nextCursor, 2);
    expect(localDocP2.documents.map((d) => d.id)).toEqual(connDocP2.documents.map((d) => d.id));

    // Road 1: Tasks (filter, sort order, pagination, subtasks, cross-adapter cursor)
    for (const filter of [
      { includeCompleted: false },
      { includeCompleted: true },
      { spaceId: SPC_WORK, includeCompleted: true },
      { projectId: PRJ_CORE, includeCompleted: true },
      { scheduledState: "scheduled" as const, includeCompleted: true },
      { scheduledState: "unscheduled" as const, includeCompleted: true },
      { priority: "p1" as const, includeCompleted: true },
      { q: "Alpha", includeCompleted: true },
    ]) {
      expect((await local.tasks.list(filter)).map((t) => t.id)).toEqual(
        (await connected.tasks.list(filter)).map((t) => t.id),
      );
    }
    const localTaskP1 = await local.tasks.listPage({ includeCompleted: true, limit: 2 });
    const connTaskP1 = await connected.tasks.listPage({ includeCompleted: true, limit: 2 });
    expect(localTaskP1.tasks.map((t) => t.id)).toEqual(connTaskP1.tasks.map((t) => t.id));
    const localTaskP2 = await local.tasks.listPage({
      includeCompleted: true,
      limit: 2,
      ...(connTaskP1.nextCursor ? { cursor: connTaskP1.nextCursor } : {}),
    });
    const connTaskP2 = await connected.tasks.listPage({
      includeCompleted: true,
      limit: 2,
      ...(connTaskP1.nextCursor ? { cursor: connTaskP1.nextCursor } : {}),
    });
    expect(localTaskP2.tasks.map((t) => t.id)).toEqual(connTaskP2.tasks.map((t) => t.id));
    expect((await local.tasks.listSubtasks(TSK_A)).map((t) => t.id)).toEqual(
      (await connected.tasks.listSubtasks(TSK_A)).map((t) => t.id),
    );

    // Road 2: Projects + taskStats (excludes trashed task)
    const localProjects = await local.projects.list();
    const connProjects = await connected.projects.list();
    expect(localProjects.map((p) => ({ id: p.id, taskStats: p.taskStats }))).toEqual(
      connProjects.map((p) => ({ id: p.id, taskStats: p.taskStats })),
    );
    expect(localProjects[0]?.taskStats).toEqual({ totalTaskCount: 3, completedTaskCount: 1 });
    expect((await local.projects.get(PRJ_ARCH))?.taskStats).toEqual(
      (await connected.projects.get(PRJ_ARCH))?.taskStats,
    );

    // Road 3: Daily, outline nodes, saved views, tags, links, searchEnriched
    expect((await local.daily.get("2026-12-23"))?.document.id).toBe(
      (await connected.daily.get("2026-12-23"))?.document.id,
    );
    expect((await local.outlineNodes.list(DOC_DAILY)).map((n) => n.id)).toEqual(
      (await connected.outlineNodes.list(DOC_DAILY)).map((n) => n.id),
    );
    expect((await local.savedViews.list()).map((v) => v.id)).toEqual(
      (await connected.savedViews.list()).map((v) => v.id),
    );
    expect((await local.tags.list()).map((t) => [t.tagKey, t.count])).toEqual(
      (await connected.tags.list()).map((t) => [t.tagKey, t.count]),
    );
    expect((await local.links.list({ srcType: "task", srcId: TSK_A })).map((l) => l.id)).toEqual(
      (await connected.links.list({ srcType: "task", srcId: TSK_A })).map((l) => l.id),
    );

    for (const searchParams of [
      { query: "Alpha" },
      { query: "Alpha", pinnedOnly: true },
      { query: "Alpha", entityType: "task" as const },
      { query: "Alpha", entityType: "project" as const },
      { query: "Offline", kind: "article" as const },
      { query: "Alpha", spaceId: SPC_WORK },
      { query: "Offline", tag: "sync" },
    ]) {
      const localHits = (await local.searchEnriched(searchParams)).map((h) => `${h.entityType}:${h.entityId}`);
      const connHits = (await connected.searchEnriched(searchParams)).map((h) => `${h.entityType}:${h.entityId}`);
      expect(localHits).toEqual(connHits);
    }
  });

  test("executes symmetric core writes across both adapters and keeps legacy project rows without keyPrefix readable", async () => {
    const { local, connected, handle, executor } = await createSymmetryPair();
    let localEvents = 0;
    const unsub = local.subscribe(() => {
      localEvents += 1;
    });

    // Legacy project row without keyPrefix still loads through shared readReplicaProjectsWithTaskStats.
    await executor.run(
      `INSERT INTO local_replica_entities (
        entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
        sync_seq, version, updated_at, visibility, data_json, oversize
      ) VALUES ('project:prj_legacy', 'project', 'prj_legacy', ?, 'project', 'prj_legacy', 200, 1, ?, 'user', ?, 0)`,
      [SPC_INBOX, T1, JSON.stringify({ id: "prj_legacy", spaceId: SPC_INBOX, title: "Legacy Proj", status: "active" })],
    );
    expect((await local.projects.get(asProjectId("prj_legacy")))?.keyPrefix).toBe("LEGA");

    const docId = asDocumentId("doc_sym_write");
    for (const adapter of [local, connected]) {
      await adapter.documents.create({
        id: docId,
        spaceId: SPC_INBOX,
        kind: "article",
        title: "Symmetry Doc",
        contentMarkdown: "Hello **world**",
        tags: ["pair"],
      });
      const updated = await adapter.documents.update(docId, {
        title: "Symmetry Doc v2",
        properties: { priority: 2 },
      });
      expect(updated.title).toBe("Symmetry Doc v2");
      expect(updated.contentMarkdown).toBe("Hello **world**");
      await adapter.tags.setEntityTags("document", docId, ["pair", "verified"]);
      expect((await adapter.documents.get(docId))?.tags).toEqual(["pair", "verified"]);
      await adapter.documents.trash(docId);
      expect((await adapter.documents.get(docId))?.trashedAt).not.toBeNull();
      await adapter.documents.restore(docId);
      expect((await adapter.documents.get(docId))?.trashedAt).toBeNull();

      const taskId = asTaskId("tsk_sym_write");
      await adapter.tasks.create({ id: taskId, spaceId: SPC_INBOX, projectId: PRJ_CORE, title: "New Task" });
      await adapter.tasks.complete(taskId, true);
      expect((await adapter.tasks.get(taskId))?.completedAt).not.toBeNull();
      expect((await adapter.projects.get(PRJ_CORE))?.taskStats).toEqual({
        totalTaskCount: 4,
        completedTaskCount: 2,
      });
      await adapter.tasks.delete(taskId);
      expect(await adapter.tasks.get(taskId)).toBeNull();

      const appended = await adapter.daily.append("2026-12-25", { contentMarkdown: "Holiday log" });
      expect(appended.created).toBe(true);
      const batch = await adapter.outlineNodes.batch(DOC_DAILY, [
        { op: "create", tempId: "t1", contentMarkdown: "Added node" },
        { op: "update", nodeId: NOD_ROOT, checked: true },
      ]);
      expect(batch.created).toHaveLength(1);
      expect(batch.nodes.find((n) => n.id === NOD_ROOT)?.noteMarkdown).toBe("Preserve me");
      expect(batch.nodes.find((n) => n.id === NOD_ROOT)?.checked).toBe(true);

      const view = await adapter.savedViews.create({ name: "Saved Q", targetEntityType: "task", filter: {} });
      expect((await adapter.savedViews.update(view.id, { name: "Saved Q2" }))?.name).toBe("Saved Q2");
      await adapter.savedViews.delete(view.id);
      expect((await adapter.savedViews.list()).some((v) => v.id === view.id)).toBe(false);

      await adapter.documents.delete(docId);
      expect(await adapter.documents.get(docId)).toBeNull();
    }

    expect(localEvents).toBeGreaterThan(0);

    // Frozen vault blocks savedView writes fail-closed.
    handle.setFrozen(true);
    let frozenErr: unknown;
    try {
      await local.savedViews.create({ name: "Blocked", targetEntityType: "document", filter: {} });
    } catch (err) {
      frozenErr = err;
    }
    expect(frozenErr).toBeInstanceOf(LocalVaultReadOnlyError);
    unsub();
  });

  test("Review #9 P1-F3/F4: preserves exact document tag symmetry with Connected/Server and paginates >500 docs/tasks without truncation", async () => {
    const { local, connected, executor } = await createSymmetryPair();

    // Exact document tag parity (matching Server scope-pushdown and Connected readReplicaDocuments):
    // tag="ops" matches "ops" only, not child tag "ops/urgent"; tag="ops/urgent" matches the child.
    const opsParentDocId = asDocumentId("doc_ops_parent_1");
    const opsChildDocId = asDocumentId("doc_ops_nested_1");
    for (const adapter of [local, connected]) {
      await adapter.documents.create({
        id: opsParentDocId,
        spaceId: SPC_INBOX,
        kind: "article",
        title: "Ops Root",
        contentMarkdown: "Exact parent tag",
        tags: ["ops"],
      });
      await adapter.documents.create({
        id: opsChildDocId,
        spaceId: SPC_INBOX,
        kind: "article",
        title: "Ops Escalation",
        contentMarkdown: "Nested tag check",
        tags: ["ops/urgent"],
      });
    }
    const localOpsDocs = await local.documents.list({ tag: "ops" });
    const connOpsDocs = await connected.documents.list({ tag: "ops" });
    expect(localOpsDocs.map((d) => d.id)).toEqual([opsParentDocId]);
    expect(localOpsDocs.map((d) => d.id)).toEqual(connOpsDocs.map((d) => d.id));
    const localChildDocs = await local.documents.list({ tag: "ops/urgent" });
    const connChildDocs = await connected.documents.list({ tag: "ops/urgent" });
    expect(localChildDocs.map((d) => d.id)).toEqual([opsChildDocId]);
    expect(localChildDocs.map((d) => d.id)).toEqual(connChildDocs.map((d) => d.id));
    expect(await local.documents.list({ tag: "#" })).toEqual([]);
    expect(await connected.documents.list({ tag: "#" })).toEqual([]);

    // P1-F4: Seed 520 extra documents and 520 extra tasks directly into SQLite to exceed OBJECT_QUERY_MAX_LIMIT (500).
    await executor.run("BEGIN");
    try {
      for (let i = 0; i < 520; i += 1) {
        const padded = String(i).padStart(4, "0");
        const docId = `doc_bulk_${padded}`;
        const ts = `2026-11-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
        const docData = {
          id: docId,
          workspaceId: "ws_local_vault",
          spaceId: SPC_INBOX,
          kind: "article",
          visibility: "user",
          title: `Bulk Doc ${padded}`,
          slug: `bulk-doc-${padded}`,
          dailyDate: null,
          excerpt: `Bulk ${padded}`,
          tags: [],
          contentMarkdown: `Body ${padded}`,
          contentText: `Body ${padded}`,
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: ts,
          updatedAt: ts,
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
        await executor.run(
          `INSERT INTO local_replica_entities (
            entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
            sync_seq, version, updated_at, visibility, kind, pinned, data_json, oversize
          ) VALUES (?, 'document', ?, ?, 'document', ?, ?, 1, ?, 'user', 'article', 0, ?, 0)`,
          [`document:${docId}`, docId, SPC_INBOX, docId, 1000 + i, ts, JSON.stringify(docData)],
        );

        const taskId = `tsk_bulk_${padded}`;
        const orderKey = `zz_${padded}`;
        const taskData = {
          id: taskId,
          workspaceId: "ws_local_vault",
          spaceId: SPC_INBOX,
          projectId: PRJ_CORE,
          milestoneId: null,
          parentTaskId: null,
          delegatedBindingId: null,
          title: `Bulk Task ${padded}`,
          descriptionMarkdown: "",
          statusId: "wst_todo",
          priority: "none",
          assigneeId: null,
          scheduledDate: null,
          dueDate: null,
          completedAt: null,
          canceledAt: null,
          orderKey,
          taskKey: `COR-${100 + i}`,
          sequenceNumber: 100 + i,
          tags: [],
          properties: null,
          version: 1,
          trashedAt: null,
          trashGeneration: null,
          createdAt: ts,
          updatedAt: ts,
        };
        await executor.run(
          `INSERT INTO local_replica_entities (
            entity_key, entity_type, entity_id, space_id, scope_root_type, scope_root_id,
            sync_seq, version, updated_at, visibility, order_key, status_id, data_json, oversize
          ) VALUES (?, 'task', ?, ?, 'task', ?, ?, 1, ?, 'user', ?, 'wst_todo', ?, 0)`,
          [`task:${taskId}`, taskId, SPC_INBOX, taskId, 2000 + i, ts, orderKey, JSON.stringify(taskData)],
        );
      }
      await executor.run("COMMIT");
    } catch (error) {
      await executor.run("ROLLBACK");
      throw error;
    }

    // Walk all document pages with pageSize=200 and verify >500 total & full traversal.
    const seenDocIds = new Set<string>();
    let docCursor: string | null = null;
    let docTotal = 0;
    for (;;) {
      const page = await local.documents.listPage({}, docCursor, 200);
      docTotal = page.total;
      for (const d of page.documents) seenDocIds.add(d.id);
      if (!page.hasMore || !page.nextCursor) break;
      docCursor = page.nextCursor;
    }
    expect(docTotal).toBeGreaterThanOrEqual(520);
    expect(seenDocIds.size).toBe(docTotal);

    // Walk all task pages with limit=200 and verify >500 total & full traversal.
    const seenTaskIds = new Set<string>();
    let taskCursor: string | null = null;
    let taskTotal = 0;
    for (;;) {
      const page = await local.tasks.listPage({
        limit: 200,
        ...(taskCursor !== null ? { cursor: taskCursor } : {}),
      });
      taskTotal = page.total;
      for (const t of page.tasks) seenTaskIds.add(t.id);
      if (!page.hasMore || !page.nextCursor) break;
      taskCursor = page.nextCursor;
    }
    expect(taskTotal).toBeGreaterThanOrEqual(520);
    expect(seenTaskIds.size).toBe(taskTotal);
  });
});
