import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OpenEntityType,
  type OutlineNode,
  type SyncMutationOp,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import {
  createSqliteSyncAdapters,
  type SqliteBatchResult,
  type SqliteBatchStatement,
  type SqliteExecutor,
} from "../sqlite-adapter.ts";
import type { ReplicaSyncMeta, StoredSyncEntity, SyncTransport } from "../types/index.ts";
import { SyncEngine } from "./engine.ts";
import { applyHydratedPullBatch } from "./engine-pull-apply.ts";
import {
  buildConfirmedEntityFromPushResult,
  readConfirmedBaselines,
  readPersistedDiscardedMutations,
} from "./engine-baselines.ts";
import { getSyncOpContainerEntityId } from "./engine-helpers.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { EngineTimerController } from "./engine-timers.ts";

const WS_ID = asWorkspaceId("ws_r3_matrix");
const SPC_MAIN = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5R30");
const DOC_PARENT = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5R31");
const DOC_TRASH = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5R32");
const DOC_INBOX = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5R33");
const DOC_UNRELATED = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5R34");
const DOC_OUTLINE = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5R45");
const TASK_BASE = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5R35");
const NODE_BASE = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5R36");
const COMMENT_BASE = asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5R37");
const LINK_BASE = asLinkId("lnk_01ARZ3NDEKTSV4RRFFQ69G5R38");
const SCHEMA_BASE = asEntityPropertySchemaId("eps_01ARZ3NDEKTSV4RRFFQ69G5R39");
const SPACE_BASE = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5R40");
const PROJECT_BASE = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5R41");
const MILESTONE_BASE = asProjectMilestoneId("mls_01ARZ3NDEKTSV4RRFFQ69G5R42");
const WF_BASE = asWorkflowStateId("wst_01ARZ3NDEKTSV4RRFFQ69G5R43");
const VIEW_BASE = asSavedViewId("view_01ARZ3NDEKTSV4RRFFQ69G5R44");

const BASE_ISO = "2026-12-15T10:00:00.000Z";
const OPT_ISO = "2026-12-15T10:05:00.000Z";
const SRV_ISO = "2026-12-15T10:06:00.000Z";

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql, params = []) => {
      const info = db.query(sql).run(...(params as never[]));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: info.lastInsertRowid });
    },
    get: <T,>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve((db.query(sql).get(...(params as never[])) as T | null) ?? null),
    all: <T,>(sql: string, params: readonly unknown[] = []) =>
      Promise.resolve(db.query(sql).all(...(params as never[])) as T[]),
    batch: (statements: readonly SqliteBatchStatement[]): Promise<SqliteBatchResult[]> => {
      const out: SqliteBatchResult[] = [];
      for (const stmt of statements) {
        const params = (stmt.params ?? []) as never[];
        if (stmt.kind === "run") {
          const info = db.query(stmt.sql).run(...params);
          out.push({ changes: info.changes, lastInsertRowid: info.lastInsertRowid });
        } else if (stmt.kind === "get") {
          const row = db.query(stmt.sql).get(...params) as Record<string, unknown> | null;
          out.push({ row: row ?? null });
        } else {
          out.push({ rows: db.query(stmt.sql).all(...params) as Record<string, unknown>[] });
        }
      }
      return Promise.resolve(out);
    },
  };
}

function makeReadyMeta(lastSeq = 20): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_r3_matrix",
    lastSeq,
    scopeHash: "sc_r3_matrix",
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: Date.now(),
    lastPullAt: Date.now(),
    lastPushAt: Date.now(),
    serverInstanceId: "srv_r3_matrix",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 1,
  };
}

function makeTransport(push: (req: SyncPushRequest) => Promise<SyncPushResponse>): SyncTransport {
  return {
    push,
    pull: () =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_r3_matrix",
        syncEpoch: "ep_r3_matrix",
        serverCurrentSeq: 20,
        scopeHash: "sc_r3_matrix",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 20,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      }),
    checksums: () =>
      Promise.resolve({
        syncEpoch: "ep_r3_matrix",
        serverCurrentSeq: 20,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex,
        totalChunks,
        receivedChunks: chunkIndex + 1,
        complete: chunkIndex + 1 === totalChunks,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
  };
}

function stored(
  entityType: OpenEntityType,
  entityId: string,
  data: Record<string, unknown>,
  opts: {
    readonly syncSeq?: number;
    readonly version?: number | null;
    readonly spaceId?: ReturnType<typeof asSpaceId> | null;
    readonly scopeRootType?: OpenEntityType | null;
    readonly scopeRootId?: string | null;
    readonly updatedAt?: string;
  } = {},
): StoredSyncEntity<Record<string, unknown>> {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: opts.spaceId === undefined ? SPC_MAIN : opts.spaceId,
    scopeRootType: opts.scopeRootType === undefined ? entityType : opts.scopeRootType,
    scopeRootId: opts.scopeRootId === undefined ? entityId : opts.scopeRootId,
    syncSeq: opts.syncSeq ?? 10,
    version: opts.version === undefined ? 1 : opts.version,
    updatedAt: opts.updatedAt ?? BASE_ISO,
    data,
  };
}

interface EntityMatrixCase {
  readonly className:
    | "document"
    | "trash"
    | "task"
    | "inbox"
    | "outline_node"
    | "entity_comment"
    | "entity_link"
    | "entity_property_schema"
    | "space"
    | "project"
    | "workflow_state"
    | "saved_view";
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly confirmed: StoredSyncEntity<Record<string, unknown>>;
  readonly newCreateId: string;
  readonly newCreateOp: SyncMutationOp;
  readonly newCreateOptimistic: StoredSyncEntity<Record<string, unknown>>;
  readonly m1Op: SyncMutationOp;
  readonly m1Optimistic: StoredSyncEntity<Record<string, unknown>>;
  readonly m2Op: SyncMutationOp;
  readonly m2Optimistic: StoredSyncEntity<Record<string, unknown>>;
  readonly authoritativeConflictData: Record<string, unknown>;
  readonly fieldToCheck: string;
  readonly confirmedValue: unknown;
  readonly m1Value: unknown;
  readonly conflictValue: unknown;
  readonly m2FieldToCheck: string;
  readonly m2Value: unknown;
  readonly confirmedM2Value: unknown;
  readonly lateAckEntity: Record<string, unknown>;
}

function buildTwelveEntityCases(): readonly EntityMatrixCase[] {
  const baseDoc = {
    id: DOC_PARENT,
    workspaceId: WS_ID,
    spaceId: SPC_MAIN,
    kind: "article",
    visibility: "user",
    title: "Confirmed Doc",
    slug: "confirmed-doc",
    dailyDate: null,
    excerpt: "Confirmed",
    tags: ["base"],
    properties: { priority: "low" },
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
    contentMarkdown: "Confirmed body",
    contentText: "Confirmed body",
  };
  const trashDoc = {
    ...baseDoc,
    id: DOC_TRASH,
    title: "Trash Subject",
    slug: "trash-subject",
    trashedAt: null,
  };
  const inboxDoc = {
    ...baseDoc,
    id: DOC_INBOX,
    title: "Inbox Subject",
    slug: "inbox-subject",
    triage: { archived: false, snoozedUntil: null, markedUnread: true },
  };
  const baseTask = {
    id: TASK_BASE,
    workspaceId: WS_ID,
    spaceId: SPC_MAIN,
    projectId: PROJECT_BASE,
    title: "Confirmed Task",
    descriptionMarkdown: "Base",
    priority: "p3",
    tags: [],
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    orderKey: "a0",
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
  const baseNode: OutlineNode = {
    id: NODE_BASE,
    documentId: DOC_OUTLINE,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Confirmed node",
    contentText: "Confirmed node",
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
  const baseComment = {
    id: COMMENT_BASE,
    workspaceId: WS_ID,
    spaceId: SPC_MAIN,
    targetType: "document",
    targetId: DOC_PARENT,
    parentId: null,
    anchorKind: "entity",
    anchor: null,
    bodyMarkdown: "Confirmed comment",
    color: "amber",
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
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
  const baseLink = {
    id: LINK_BASE,
    workspaceId: WS_ID,
    srcType: "document",
    srcId: DOC_PARENT,
    srcSpaceId: SPC_MAIN,
    dstType: "document",
    dstId: DOC_UNRELATED,
    dstSpaceId: SPC_MAIN,
    dstUnresolvedKey: null,
    relationKind: "relates_to",
    anchor: null,
    reanchorStatus: "anchored",
    version: 1,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
  const baseSchema = {
    id: SCHEMA_BASE,
    workspaceId: WS_ID,
    spaceId: SPC_MAIN,
    entityType: "document",
    scopeType: "space",
    scopeId: SPC_MAIN,
    fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
    schemaVersion: 1,
    updatedAt: BASE_ISO,
  };
  const baseSpace = {
    id: SPACE_BASE,
    workspaceId: WS_ID,
    parentId: null,
    slug: "confirmed-space",
    name: "Confirmed Space",
    icon: "book",
    color: "indigo",
    sortOrder: 1,
    archivedAt: null,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
  const baseProject = {
    id: PROJECT_BASE,
    workspaceId: WS_ID,
    spaceId: SPC_MAIN,
    slug: "confirmed-project",
    keyPrefix: "CFM",
    name: "Confirmed Project",
    summary: "Base summary",
    icon: null,
    color: "indigo",
    status: "planned",
    leadId: null,
    descriptionDocId: null,
    guidanceDocId: null,
    startDate: null,
    targetDate: null,
    properties: null,
    sortOrder: 0,
    version: 1,
    archivedAt: null,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
  const baseWorkflow = {
    id: WF_BASE,
    workspaceId: WS_ID,
    scopeType: "workspace",
    scopeId: null,
    name: "Confirmed State",
    category: "unstarted",
    color: "slate",
    position: 0,
    isDefault: false,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
  const baseView = {
    id: VIEW_BASE,
    workspaceId: WS_ID,
    targetEntityType: "document",
    name: "Confirmed View",
    filter: {},
    displayMode: "table",
    groupByField: null,
    visibleColumns: null,
    columnWidths: null,
    sortRules: null,
    sortOrder: 0,
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };

  const newDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5N01");
  const newTrashDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5N02");
  const newTaskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5N03");
  const newInboxDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5N04");
  const newNodeId = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5N05");
  const newCommentId = asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69G5N06");
  const newLinkId = asLinkId("lnk_01ARZ3NDEKTSV4RRFFQ69G5N07");
  const newSchemaId = asEntityPropertySchemaId("eps_01ARZ3NDEKTSV4RRFFQ69G5N08");
  const newSpaceId = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5N09");
  const newProjectId = asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69G5N10");
  const newWfId = asWorkflowStateId("wst_01ARZ3NDEKTSV4RRFFQ69G5N11");
  const newViewId = asSavedViewId("view_01ARZ3NDEKTSV4RRFFQ69G5N12");

  return [
    {
      className: "document",
      entityType: "document",
      entityId: DOC_PARENT,
      confirmed: stored("document", DOC_PARENT, baseDoc, { syncSeq: 10, version: 1 }),
      newCreateId: newDocId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "document",
        entityId: newDocId,
        payload: { spaceId: SPC_MAIN, kind: "article", title: "Ghost Doc", contentMarkdown: "ghost" },
      },
      newCreateOptimistic: stored("document", newDocId, { ...baseDoc, id: newDocId, title: "Ghost Doc" }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_PARENT,
        expectedVersion: 1,
        patch: { title: "Bad Doc Edit" },
      },
      m1Optimistic: stored("document", DOC_PARENT, { ...baseDoc, title: "Bad Doc Edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_PARENT,
        expectedVersion: 1,
        patch: { pinned: true },
      },
      m2Optimistic: stored("document", DOC_PARENT, { ...baseDoc, title: "Bad Doc Edit", pinned: true, updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseDoc, title: "Server Conflict Doc", version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "title",
      confirmedValue: "Confirmed Doc",
      m1Value: "Bad Doc Edit",
      conflictValue: "Server Conflict Doc",
      m2FieldToCheck: "pinned",
      m2Value: true,
      confirmedM2Value: false,
      lateAckEntity: { ...baseDoc, title: "M1 Confirmed Doc", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "trash",
      entityType: "document",
      entityId: DOC_TRASH,
      confirmed: stored("document", DOC_TRASH, trashDoc, { syncSeq: 11, version: 1 }),
      newCreateId: newTrashDocId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "document",
        entityId: newTrashDocId,
        payload: { spaceId: SPC_MAIN, kind: "article", title: "Ghost Trash Doc", contentMarkdown: "" },
      },
      newCreateOptimistic: stored("document", newTrashDocId, { ...trashDoc, id: newTrashDocId, title: "Ghost Trash Doc" }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.lifecycle",
        entityType: "document",
        entityId: DOC_TRASH,
        transition: "trash",
        expectedVersion: 1,
      },
      m1Optimistic: stored("document", DOC_TRASH, { ...trashDoc, trashedAt: OPT_ISO, updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_TRASH,
        expectedVersion: 1,
        patch: { pinned: true },
      },
      m2Optimistic: stored("document", DOC_TRASH, { ...trashDoc, trashedAt: OPT_ISO, pinned: true, updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...trashDoc, trashedAt: null, title: "Server Live Again", version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "trashedAt",
      confirmedValue: null,
      m1Value: OPT_ISO,
      conflictValue: null,
      m2FieldToCheck: "pinned",
      m2Value: true,
      confirmedM2Value: false,
      lateAckEntity: { ...trashDoc, trashedAt: null, title: "Server V2", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "task",
      entityType: "task",
      entityId: TASK_BASE,
      confirmed: stored("task", TASK_BASE, baseTask, { syncSeq: 12, version: 1 }),
      newCreateId: newTaskId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "task",
        entityId: newTaskId,
        payload: { spaceId: SPC_MAIN, title: "Ghost Task" },
      },
      newCreateOptimistic: stored("task", newTaskId, { ...baseTask, id: newTaskId, title: "Ghost Task" }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.patch",
        entityType: "task",
        entityId: TASK_BASE,
        expectedVersion: 1,
        patch: { title: "Bad Task Edit" },
      },
      m1Optimistic: stored("task", TASK_BASE, { ...baseTask, title: "Bad Task Edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.patch",
        entityType: "task",
        entityId: TASK_BASE,
        expectedVersion: 1,
        patch: { priority: "p1" },
      },
      m2Optimistic: stored("task", TASK_BASE, { ...baseTask, title: "Bad Task Edit", priority: "p1", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseTask, title: "Server Conflict Task", version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "title",
      confirmedValue: "Confirmed Task",
      m1Value: "Bad Task Edit",
      conflictValue: "Server Conflict Task",
      m2FieldToCheck: "priority",
      m2Value: "p1",
      confirmedM2Value: "p3",
      lateAckEntity: { ...baseTask, title: "M1 Confirmed Task", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "inbox",
      entityType: "document",
      entityId: DOC_INBOX,
      confirmed: stored("document", DOC_INBOX, inboxDoc, { syncSeq: 13, version: 1 }),
      newCreateId: newInboxDocId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "document",
        entityId: newInboxDocId,
        payload: { spaceId: SPC_MAIN, kind: "clip", title: "Ghost Clip", contentMarkdown: "clip" },
      },
      newCreateOptimistic: stored("document", newInboxDocId, { ...inboxDoc, id: newInboxDocId, kind: "clip", title: "Ghost Clip" }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_INBOX,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      },
      m1Optimistic: stored("document", DOC_INBOX, { ...inboxDoc, triage: { archived: true, snoozedUntil: null, markedUnread: true }, updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC_INBOX,
        expectedVersion: 1,
        patch: { pinned: true },
      },
      m2Optimistic: stored("document", DOC_INBOX, { ...inboxDoc, triage: { archived: true, snoozedUntil: null, markedUnread: true }, pinned: true, updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...inboxDoc, triage: { archived: false, snoozedUntil: null, markedUnread: false }, version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "triage",
      confirmedValue: { archived: false, snoozedUntil: null, markedUnread: true },
      m1Value: { archived: true, snoozedUntil: null, markedUnread: true },
      conflictValue: { archived: false, snoozedUntil: null, markedUnread: false },
      m2FieldToCheck: "pinned",
      m2Value: true,
      confirmedM2Value: false,
      lateAckEntity: { ...inboxDoc, title: "M1 Confirmed Inbox", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "outline_node",
      entityType: "outline_node",
      entityId: NODE_BASE,
      confirmed: stored("outline_node", NODE_BASE, { ...baseNode }, { syncSeq: 14, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE }),
      newCreateId: newNodeId,
      newCreateOp: {
        op: "outline.batch",
        entityId: DOC_OUTLINE,
        operations: [{ op: "create", id: newNodeId, parentNodeId: null, orderKey: "a1", contentMarkdown: "Ghost node" }],
      },
      newCreateOptimistic: stored("outline_node", newNodeId, { ...baseNode, id: newNodeId, orderKey: "a1", contentMarkdown: "Ghost node", contentText: "Ghost node" }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE, updatedAt: OPT_ISO }),
      m1Op: {
        op: "outline.batch",
        entityId: DOC_OUTLINE,
        operations: [{ op: "update", nodeId: NODE_BASE, contentMarkdown: "Bad node edit" }],
      },
      m1Optimistic: stored("outline_node", NODE_BASE, { ...baseNode, contentMarkdown: "Bad node edit", contentText: "Bad node edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE, updatedAt: OPT_ISO }),
      m2Op: {
        op: "outline.batch",
        entityId: DOC_OUTLINE,
        operations: [{ op: "update", nodeId: NODE_BASE, checked: true }],
      },
      m2Optimistic: stored("outline_node", NODE_BASE, { ...baseNode, contentMarkdown: "Bad node edit", contentText: "Bad node edit", checked: true, updatedAt: OPT_ISO }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseNode, contentMarkdown: "Server node conflict", contentText: "Server node conflict", updatedAt: SRV_ISO },
      fieldToCheck: "contentMarkdown",
      confirmedValue: "Confirmed node",
      m1Value: "Bad node edit",
      conflictValue: "Server node conflict",
      m2FieldToCheck: "checked",
      m2Value: true,
      confirmedM2Value: false,
      lateAckEntity: { ...baseNode, contentMarkdown: "M1 Confirmed node", contentText: "M1 Confirmed node", updatedAt: SRV_ISO },
    },
    {
      className: "entity_comment",
      entityType: "entity_comment",
      entityId: COMMENT_BASE,
      confirmed: stored("entity_comment", COMMENT_BASE, baseComment, { syncSeq: 15, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT }),
      newCreateId: newCommentId,
      newCreateOp: {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: newCommentId,
        targetType: "document",
        targetId: DOC_PARENT,
        spaceId: SPC_MAIN,
        input: { targetType: "document", targetId: DOC_PARENT, anchorKind: "entity", bodyMarkdown: "Ghost comment" },
      },
      newCreateOptimistic: stored("entity_comment", newCommentId, { ...baseComment, id: newCommentId, bodyMarkdown: "Ghost comment" }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT, updatedAt: OPT_ISO }),
      m1Op: {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "update",
        entityId: COMMENT_BASE,
        expectedVersion: 1,
        patch: { bodyMarkdown: "Bad comment edit" },
      },
      m1Optimistic: stored("entity_comment", COMMENT_BASE, { ...baseComment, bodyMarkdown: "Bad comment edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT, updatedAt: OPT_ISO }),
      m2Op: {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "update",
        entityId: COMMENT_BASE,
        expectedVersion: 1,
        patch: { status: "resolved" },
      },
      m2Optimistic: stored("entity_comment", COMMENT_BASE, { ...baseComment, bodyMarkdown: "Bad comment edit", status: "resolved", resolvedAt: OPT_ISO, updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseComment, bodyMarkdown: "Server conflict comment", version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "bodyMarkdown",
      confirmedValue: "Confirmed comment",
      m1Value: "Bad comment edit",
      conflictValue: "Server conflict comment",
      m2FieldToCheck: "status",
      m2Value: "resolved",
      confirmedM2Value: "open",
      lateAckEntity: { ...baseComment, bodyMarkdown: "M1 Confirmed comment", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "entity_link",
      entityType: "entity_link",
      entityId: LINK_BASE,
      confirmed: stored("entity_link", LINK_BASE, baseLink, { syncSeq: 16, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT }),
      newCreateId: newLinkId,
      newCreateOp: {
        op: "relation.mutate",
        relation: "entity_link",
        action: "create",
        entityId: newLinkId,
        input: { srcType: "document", srcId: DOC_PARENT, dstType: "document", dstId: DOC_UNRELATED, relationKind: "relates_to" },
      },
      newCreateOptimistic: stored("entity_link", newLinkId, { ...baseLink, id: newLinkId }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT, updatedAt: OPT_ISO }),
      m1Op: {
        op: "relation.mutate",
        relation: "entity_link",
        action: "update",
        entityId: LINK_BASE,
        expectedVersion: 1,
        patch: { relationKind: "blocks" },
      },
      m1Optimistic: stored("entity_link", LINK_BASE, { ...baseLink, relationKind: "blocks", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT, updatedAt: OPT_ISO }),
      m2Op: {
        op: "relation.mutate",
        relation: "entity_link",
        action: "update",
        entityId: LINK_BASE,
        expectedVersion: 1,
        patch: { reanchorStatus: "orphaned" },
      },
      m2Optimistic: stored("entity_link", LINK_BASE, { ...baseLink, relationKind: "blocks", reanchorStatus: "orphaned", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: DOC_PARENT, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseLink, relationKind: "references", version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "relationKind",
      confirmedValue: "relates_to",
      m1Value: "blocks",
      conflictValue: "references",
      m2FieldToCheck: "reanchorStatus",
      m2Value: "orphaned",
      confirmedM2Value: "anchored",
      lateAckEntity: { ...baseLink, relationKind: "references", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "entity_property_schema",
      entityType: "entity_property_schema",
      entityId: SCHEMA_BASE,
      confirmed: stored("entity_property_schema", SCHEMA_BASE, baseSchema, { syncSeq: 17, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN }),
      newCreateId: newSchemaId,
      newCreateOp: {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "upsert",
        entityId: newSchemaId,
        entityType: "task",
        scopeType: "space",
        scopeId: SPC_MAIN,
        fields: [{ key: "ghost", label: "Ghost", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      },
      newCreateOptimistic: stored("entity_property_schema", newSchemaId, { ...baseSchema, id: newSchemaId, entityType: "task" }, { syncSeq: 0, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: OPT_ISO }),
      m1Op: {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "upsert",
        entityId: SCHEMA_BASE,
        entityType: "document",
        scopeType: "space",
        scopeId: SPC_MAIN,
        fields: [{ key: "bad", label: "Bad", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      },
      m1Optimistic: stored("entity_property_schema", SCHEMA_BASE, { ...baseSchema, fields: [{ key: "bad", label: "Bad", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }], updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: OPT_ISO }),
      m2Op: {
        op: "relation.mutate",
        relation: "entity_property_schema",
        action: "upsert",
        entityId: SCHEMA_BASE,
        entityType: "document",
        scopeType: "space",
        scopeId: SPC_MAIN,
        fields: [{ key: "valid", label: "Valid", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      },
      m2Optimistic: stored("entity_property_schema", SCHEMA_BASE, { ...baseSchema, fields: [{ key: "valid", label: "Valid", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }], updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseSchema, fields: [{ key: "server", label: "Server", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }], schemaVersion: 2, updatedAt: SRV_ISO },
      fieldToCheck: "fields",
      confirmedValue: baseSchema.fields,
      m1Value: [{ key: "bad", label: "Bad", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      conflictValue: [{ key: "server", label: "Server", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      m2FieldToCheck: "fields",
      m2Value: [{ key: "valid", label: "Valid", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
      confirmedM2Value: baseSchema.fields,
      lateAckEntity: { ...baseSchema, entityType: "document", schemaVersion: 2, updatedAt: SRV_ISO },
    },
    {
      className: "space",
      entityType: "space",
      entityId: SPACE_BASE,
      confirmed: stored("space", SPACE_BASE, baseSpace, { syncSeq: 18, version: null, spaceId: SPACE_BASE, scopeRootType: "space", scopeRootId: SPACE_BASE }),
      newCreateId: newSpaceId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "space",
        entityId: newSpaceId,
        payload: { name: "Ghost Space", slug: "ghost-space" },
      },
      newCreateOptimistic: stored("space", newSpaceId, { ...baseSpace, id: newSpaceId, name: "Ghost Space" }, { syncSeq: 0, version: null, spaceId: newSpaceId, scopeRootType: "space", scopeRootId: newSpaceId, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.upsert",
        entityType: "space",
        entityId: SPACE_BASE,
        payload: { name: "Bad Space Edit" },
      },
      m1Optimistic: stored("space", SPACE_BASE, { ...baseSpace, name: "Bad Space Edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, spaceId: SPACE_BASE, scopeRootType: "space", scopeRootId: SPACE_BASE, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.upsert",
        entityType: "space",
        entityId: SPACE_BASE,
        payload: { color: "rose" },
      },
      m2Optimistic: stored("space", SPACE_BASE, { ...baseSpace, name: "Bad Space Edit", color: "rose", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, spaceId: SPACE_BASE, scopeRootType: "space", scopeRootId: SPACE_BASE, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseSpace, name: "Server Conflict Space", updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: "Confirmed Space",
      m1Value: "Bad Space Edit",
      conflictValue: "Server Conflict Space",
      m2FieldToCheck: "color",
      m2Value: "rose",
      confirmedM2Value: "indigo",
      lateAckEntity: { ...baseSpace, name: "M1 Confirmed Space", updatedAt: SRV_ISO },
    },
    {
      className: "project",
      entityType: "project",
      entityId: PROJECT_BASE,
      confirmed: stored("project", PROJECT_BASE, baseProject, { syncSeq: 19, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN }),
      newCreateId: newProjectId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "project",
        entityId: newProjectId,
        payload: { spaceId: SPC_MAIN, name: "Ghost Project" },
      },
      newCreateOptimistic: stored("project", newProjectId, { ...baseProject, id: newProjectId, name: "Ghost Project" }, { syncSeq: 0, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.patch",
        entityType: "project",
        entityId: PROJECT_BASE,
        expectedVersion: 1,
        patch: { name: "Bad Project Edit" },
      },
      m1Optimistic: stored("project", PROJECT_BASE, { ...baseProject, name: "Bad Project Edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.patch",
        entityType: "project",
        entityId: PROJECT_BASE,
        expectedVersion: 1,
        patch: { status: "in_progress" },
      },
      m2Optimistic: stored("project", PROJECT_BASE, { ...baseProject, name: "Bad Project Edit", status: "in_progress", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, scopeRootType: "space", scopeRootId: SPC_MAIN, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseProject, name: "Server Conflict Project", version: 2, updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: "Confirmed Project",
      m1Value: "Bad Project Edit",
      conflictValue: "Server Conflict Project",
      m2FieldToCheck: "status",
      m2Value: "in_progress",
      confirmedM2Value: "planned",
      lateAckEntity: { ...baseProject, name: "M1 Confirmed Project", version: 2, updatedAt: SRV_ISO },
    },
    {
      className: "workflow_state",
      entityType: "workflow_state",
      entityId: WF_BASE,
      confirmed: stored("workflow_state", WF_BASE, baseWorkflow, { syncSeq: 20, version: null, spaceId: null, scopeRootType: "workspace", scopeRootId: WS_ID }),
      newCreateId: newWfId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: newWfId,
        payload: { scopeType: "workspace", name: "Ghost State", category: "started" },
      },
      newCreateOptimistic: stored("workflow_state", newWfId, { ...baseWorkflow, id: newWfId, name: "Ghost State", category: "started" }, { syncSeq: 0, version: null, spaceId: null, scopeRootType: "workspace", scopeRootId: WS_ID, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: WF_BASE,
        payload: { name: "Bad State Edit" },
      },
      m1Optimistic: stored("workflow_state", WF_BASE, { ...baseWorkflow, name: "Bad State Edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, spaceId: null, scopeRootType: "workspace", scopeRootId: WS_ID, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.upsert",
        entityType: "workflow_state",
        entityId: WF_BASE,
        payload: { color: "emerald" },
      },
      m2Optimistic: stored("workflow_state", WF_BASE, { ...baseWorkflow, name: "Bad State Edit", color: "emerald", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, spaceId: null, scopeRootType: "workspace", scopeRootId: WS_ID, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseWorkflow, name: "Server Conflict State", updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: "Confirmed State",
      m1Value: "Bad State Edit",
      conflictValue: "Server Conflict State",
      m2FieldToCheck: "color",
      m2Value: "emerald",
      confirmedM2Value: "slate",
      lateAckEntity: { ...baseWorkflow, name: "M1 Confirmed State", updatedAt: SRV_ISO },
    },
    {
      className: "saved_view",
      entityType: "saved_view",
      entityId: VIEW_BASE,
      confirmed: stored("saved_view", VIEW_BASE, baseView, { syncSeq: 21, version: null, scopeRootType: "saved_view", scopeRootId: VIEW_BASE }),
      newCreateId: newViewId,
      newCreateOp: {
        op: "object.upsert",
        entityType: "saved_view",
        entityId: newViewId,
        payload: { name: "Ghost View", targetEntityType: "document", filter: {}, displayMode: "grid" },
      },
      newCreateOptimistic: stored("saved_view", newViewId, { ...baseView, id: newViewId, name: "Ghost View" }, { syncSeq: 0, version: null, scopeRootType: "saved_view", scopeRootId: newViewId, updatedAt: OPT_ISO }),
      m1Op: {
        op: "object.upsert",
        entityType: "saved_view",
        entityId: VIEW_BASE,
        payload: { name: "Bad View Edit" },
      },
      m1Optimistic: stored("saved_view", VIEW_BASE, { ...baseView, name: "Bad View Edit", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, scopeRootType: "saved_view", scopeRootId: VIEW_BASE, updatedAt: OPT_ISO }),
      m2Op: {
        op: "object.upsert",
        entityType: "saved_view",
        entityId: VIEW_BASE,
        payload: { displayMode: "board" },
      },
      m2Optimistic: stored("saved_view", VIEW_BASE, { ...baseView, name: "Bad View Edit", displayMode: "board", updatedAt: OPT_ISO }, { syncSeq: 0, version: null, scopeRootType: "saved_view", scopeRootId: VIEW_BASE, updatedAt: OPT_ISO }),
      authoritativeConflictData: { ...baseView, name: "Server Conflict View", updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: "Confirmed View",
      m1Value: "Bad View Edit",
      conflictValue: "Server Conflict View",
      m2FieldToCheck: "displayMode",
      m2Value: "board",
      confirmedM2Value: "table",
      lateAckEntity: { ...baseView, name: "M1 Confirmed View", updatedAt: SRV_ISO },
    },
  ];
}

const tempDirs: string[] = [];

function openSqliteEngine(dbPath: string, transport: SyncTransport, initialOnline = false) {
  const db = new Database(dbPath);
  const executor = createBunSqliteExecutor(db);
  const adapters = createSqliteSyncAdapters(executor, "ns_r3_matrix");
  const engine = new SyncEngine({
    namespace: "ns_r3_matrix",
    replicaStore: adapters.replica,
    outboxStore: adapters.outbox,
    searchIndex: adapters.search,
    transport,
    initialOnline,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });
  return { engine, adapters, closeDb: () => db.close() };
}

function makeDbPath(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `inkade-r3-${label}-`));
  tempDirs.push(dir);
  return join(dir, "sync.sqlite");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("R3 12-entity x 5-path terminal projection parity matrix (SQLite)", () => {
  test("1. rejected: brand-new creates vanish and M1 rejection rolls back M1 while preserving valid M2 and parent children", async () => {
    const cases = buildTwelveEntityCases();
    let mode: "reject_create" | "reject_m1_only" | "reject_m1_keep_m2" = "reject_create";
    let rejectedId = "";
    const dbPath = makeDbPath("reject");
    const { engine, adapters, closeDb } = openSqliteEngine(
      dbPath,
      makeTransport((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_r3_matrix",
          serverCurrentSeq: 30,
          results: req.mutations.map((m) => {
            if (mode === "reject_create" || m.mutationId === rejectedId) {
              return {
                mutationId: m.mutationId,
                status: "rejected" as const,
                errorCode: "FORBIDDEN",
                errorMessage: "Rejected by server",
                retryable: false,
              };
            }
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              newVersion: 2,
              syncSeq: 30,
            };
          }),
          workspaceSchemaVersion: 1,
        }),
      ),
      true,
    );
    await engine.start();
    try {
      await adapters.replica.putMeta(makeReadyMeta(25));
      await adapters.replica.applyEntriesMonotonic([
        ...cases.map((c) => c.confirmed),
        stored("project_milestone", MILESTONE_BASE, {
          id: MILESTONE_BASE,
          workspaceId: WS_ID,
          projectId: PROJECT_BASE,
          name: "Child Milestone",
          description: "",
          targetDate: null,
          sortOrder: 0,
          completedAt: null,
          version: 1,
          createdAt: BASE_ISO,
          updatedAt: BASE_ISO,
        }, { syncSeq: 22, version: 1, scopeRootType: "project", scopeRootId: PROJECT_BASE }),
      ]);

      // (a) Brand-new creates across all 12 classes vanish completely when rejected without server payload
      mode = "reject_create";
      for (const c of cases) {
        await engine.enqueueMutationWithProjection({
          op: c.newCreateOp,
          projection: { puts: [c.newCreateOptimistic] },
        });
      }
      engine.setOnline(true);
      await engine.syncNow();
      engine.setOnline(false);

      for (const c of cases) {
        const leftover = await adapters.replica.getEntity(c.entityType, c.newCreateId);
        expect({ cls: c.className, leftover }).toEqual({ cls: c.className, leftover: null });
      }

      // (b) Existing entity M1 rejected without server payload rolls back to confirmed baseline without deleting children
      mode = "reject_m1_only";
      for (const c of cases) {
        const { record } = await engine.enqueueMutationWithProjection({
          op: c.m1Op,
          projection: { puts: [c.m1Optimistic] },
        });
        rejectedId = record.mutationId;
        engine.setOnline(true);
        await engine.syncNow();
        engine.setOnline(false);

        const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
        expect({ cls: c.className, value: after?.data[c.fieldToCheck] }).toEqual({
          cls: c.className,
          value: c.confirmedValue,
        });
      }
      // Children of document & project survived rejection intact
      expect(await adapters.replica.getEntity("outline_node", NODE_BASE)).not.toBeNull();
      expect(await adapters.replica.getEntity("entity_comment", COMMENT_BASE)).not.toBeNull();
      expect(await adapters.replica.getEntity("project_milestone", MILESTONE_BASE)).not.toBeNull();

      // (c) M1 rejected while independent valid M2 stays pending: M1 undone, M2 preserved and replayed!
      mode = "reject_m1_keep_m2";
      engine.setOnline(true);
      for (const c of cases) {
        const { record: m1Rec } = await engine.enqueueMutationWithProjection({
          op: c.m1Op,
          projection: { puts: [c.m1Optimistic] },
        });
        // Put M1 in_flight before enqueueing M2 so compactor chains M2 as a separate mutation (real concurrency race)
        await adapters.outbox.updateMutation(m1Rec.mutationId, (r) => ({ ...r, status: "in_flight" }));
        const { record: m2Rec } = await engine.enqueueMutationWithProjection({
          op: c.m2Op,
          projection: { puts: [c.m2Optimistic] },
        });
        rejectedId = m1Rec.mutationId;
        await adapters.outbox.updateMutation(m1Rec.mutationId, (r) => ({
          ...r,
          status: "pending",
          nextRetryAt: 0,
        }));
        await adapters.outbox.updateMutation(m2Rec.mutationId, (r) => ({
          ...r,
          dependsOn: [],
          derivedFromMutationId: null,
          nextRetryAt: Date.now() + 60_000,
        }));
        await engine.syncNow();

        const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
        if (c.className !== "entity_property_schema") {
          expect({ cls: c.className, m1Field: after?.data[c.fieldToCheck] }).toEqual({
            cls: c.className,
            m1Field: c.confirmedValue,
          });
        }
        expect({ cls: c.className, m2Field: after?.data[c.m2FieldToCheck] }).toEqual({
          cls: c.className,
          m2Field: c.m2Value,
        });
        // Clear pending M2 before next entity case
        await adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(m2Rec.mutationId));
        await adapters.replica.applyEntriesMonotonic([{ ...c.confirmed, syncSeq: 0 }]);
      }
      engine.setOnline(false);
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("2. conflict: authoritative server entity updates replica, settlement stays conflict, and unrelated entity is preserved", async () => {
    const cases = buildTwelveEntityCases();
    const byId = new Map(cases.map((c) => [c.entityId, c]));
    const dbPath = makeDbPath("conflict");
    const { engine, adapters, closeDb } = openSqliteEngine(
      dbPath,
      makeTransport((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_r3_matrix",
          serverCurrentSeq: 40,
          results: req.mutations.map((m) => {
            const targetId = getSyncOpContainerEntityId(m.op);
            if (m.op.op === "outline.batch") {
              const serverNode: OutlineNode = {
                id: NODE_BASE,
                documentId: DOC_OUTLINE,
                parentNodeId: null,
                orderKey: "a0",
                contentMarkdown: "Server node conflict",
                contentText: "Server node conflict",
                noteMarkdown: "",
                noteText: "",
                checked: false,
                collapsed: false,
                authorType: "human",
                authorId: null,
                sourceBindingId: null,
                mirrorOfNodeId: null,
                mirrorCount: null,
                rolledOverToDocId: null,
                embeddedEntity: null,
                createdAt: BASE_ISO,
                updatedAt: SRV_ISO,
                deletedAt: null,
              };
              return {
                mutationId: m.mutationId,
                status: "conflict" as const,
                entityType: "document" as const,
                entityId: DOC_OUTLINE,
                syncSeq: 40,
                conflict: {
                  reason: "outline_node_conflict",
                  baseVersion: 1,
                  serverVersion: 1,
                  ancestorMarkdown: null,
                  serverMarkdown: "Server node conflict",
                  localMarkdown: "Bad node edit",
                  serverUpdatedAt: SRV_ISO,
                  outline: {
                    documentId: DOC_OUTLINE,
                    nodeId: NODE_BASE,
                    kind: "field_diverged" as const,
                    fields: [
                      {
                        field: "contentMarkdown" as const,
                        baseValue: "Confirmed node",
                        serverValue: "Server node conflict",
                        localValue: "Bad node edit",
                      },
                    ],
                    baseVersion: 1,
                    serverVersion: 1,
                    serverUpdatedAt: SRV_ISO,
                    serverNode,
                    baseContentMarkdown: "Confirmed node",
                    localContentMarkdown: "Bad node edit",
                    serverContentMarkdown: "Server node conflict",
                  },
                },
              };
            }
            const matched = byId.get(targetId);
            if (!matched) {
              return { mutationId: m.mutationId, status: "applied" as const, newVersion: 2, syncSeq: 40 };
            }
            return {
              mutationId: m.mutationId,
              status: "conflict" as const,
              entityType: matched.entityType,
              entityId: matched.entityId,
              syncSeq: 40,
              entity: matched.authoritativeConflictData,
              conflict: {
                reason: "VERSION_CONFLICT",
                baseVersion: 1,
                serverVersion: 2,
                ancestorMarkdown: null,
                serverMarkdown: "server",
                localMarkdown: "local",
                serverUpdatedAt: SRV_ISO,
              },
            };
          }),
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
          workspaceSchemaVersion: 1,
        }),
      ),
      true,
    );
    await engine.start();
    try {
      await adapters.replica.putMeta(makeReadyMeta(25));
      await adapters.replica.applyEntriesMonotonic([
        ...cases.map((c) => c.confirmed),
        stored("document", DOC_UNRELATED, {
          id: DOC_UNRELATED,
          workspaceId: WS_ID,
          spaceId: SPC_MAIN,
          kind: "article",
          visibility: "user",
          title: "Unrelated Confirmed",
          slug: "unrelated",
          tags: [],
          version: 1,
          pinned: false,
          unreadAgentUpdate: false,
          lastEditedByType: "human",
          trashedAt: null,
          createdAt: BASE_ISO,
          updatedAt: BASE_ISO,
          contentMarkdown: "body",
          contentText: "body",
        }, { syncSeq: 24, version: 1 }),
      ]);

      await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: DOC_UNRELATED, expectedVersion: 1, patch: { title: "Unrelated Pending Edit" } },
        projection: {
          puts: [stored("document", DOC_UNRELATED, {
            id: DOC_UNRELATED,
            workspaceId: WS_ID,
            spaceId: SPC_MAIN,
            kind: "article",
            visibility: "user",
            title: "Unrelated Pending Edit",
            slug: "unrelated",
            tags: [],
            version: 1,
            pinned: false,
            unreadAgentUpdate: false,
            lastEditedByType: "human",
            trashedAt: null,
            createdAt: BASE_ISO,
            updatedAt: OPT_ISO,
            contentMarkdown: "body",
            contentText: "body",
          }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO })],
        },
      });
      const unrelatedRow = (await adapters.outbox.listMutations())[0];
      if (unrelatedRow) {
        await adapters.outbox.updateMutation(unrelatedRow.mutationId, (r) => ({ ...r, nextRetryAt: Date.now() + 60_000 }));
      }

      const mutationIds = new Map<string, string>();
      for (const c of cases) {
        const { record } = await engine.enqueueMutationWithProjection({
          op: c.m1Op,
          projection: { puts: [c.m1Optimistic] },
        });
        mutationIds.set(c.className, record.mutationId);
      }

      engine.setOnline(true);
      await engine.syncNow();
      engine.setOnline(false);

      for (const c of cases) {
        const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
        expect({ cls: c.className, value: after?.data[c.fieldToCheck] }).toEqual({
          cls: c.className,
          value: c.conflictValue,
        });
        const settlement = await engine.getMutationSettlement({
          entityType: c.className === "outline_node" ? "document" : c.entityType,
          entityId: c.className === "outline_node" ? DOC_OUTLINE : c.entityId,
          mutationId: mutationIds.get(c.className) ?? "",
        });
        expect({ cls: c.className, status: settlement.status }).toEqual({
          cls: c.className,
          status: "conflict",
        });
      }
      // Unrelated entity keeps its valid optimistic edit untouched
      const unrelatedAfter = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_UNRELATED);
      expect(unrelatedAfter?.data.title).toBe("Unrelated Pending Edit");
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("3. discarded: discardDeadLetter and discardBlockedMutation (drop & keep_detached) restore confirmed baseline + remaining valid M2", async () => {
    const cases = buildTwelveEntityCases();
    const dbPath = makeDbPath("discard");
    const { engine, adapters, closeDb } = openSqliteEngine(dbPath, makeTransport(() => Promise.reject(new Error("offline"))));
    await engine.start();
    try {
      await adapters.replica.putMeta(makeReadyMeta(25));
      await adapters.replica.applyEntriesMonotonic(cases.map((c) => c.confirmed));

      // (a) discardDeadLetter with drop removes ghost optimistic edit and restores confirmed baseline
      for (const c of cases) {
        const { record: m1 } = await engine.enqueueMutationWithProjection({
          op: c.m1Op,
          projection: { puts: [c.m1Optimistic] },
        });
        await adapters.outbox.runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(m1.mutationId);
          await tx.putDeadLetter({
            mutationId: m1.mutationId,
            clientId: m1.clientId,
            clientSeq: m1.clientSeq,
            partitionKey: m1.partitionKey,
            dependsOn: [],
            op: m1.op,
            errorCode: "VALIDATION_ERROR",
            errorMessage: "invalid",
            failedAt: OPT_ISO,
            retryable: false,
          });
        });
        await engine.discardDeadLetter(m1.mutationId);

        const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
        expect({ cls: c.className, value: after?.data[c.fieldToCheck] }).toEqual({
          cls: c.className,
          value: c.confirmedValue,
        });
      }

      // (b) discardDeadLetter with keep_detached rolls back M1 while keeping & replaying M2
      for (const c of cases) {
        const { record: m1 } = await engine.enqueueMutationWithProjection({
          op: c.m1Op,
          projection: { puts: [c.m1Optimistic] },
        });
        await adapters.outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "in_flight" }));
        const { record: m2 } = await engine.enqueueMutationWithProjection({
          op: c.m2Op,
          projection: { puts: [c.m2Optimistic] },
        });
        await adapters.outbox.runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(m1.mutationId);
          await tx.putDeadLetter({
            mutationId: m1.mutationId,
            clientId: m1.clientId,
            clientSeq: m1.clientSeq,
            partitionKey: m1.partitionKey,
            dependsOn: [],
            op: m1.op,
            errorCode: "VALIDATION_ERROR",
            errorMessage: "invalid",
            failedAt: OPT_ISO,
            retryable: false,
          });
          await tx.putMutation({
            ...m2,
            dependsOn: [m1.mutationId],
            status: "blocked_by_dependency",
            lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
          });
        });
        const preview = await engine.previewDiscardDeadLetter(m1.mutationId);
        await engine.discardDeadLetter(m1.mutationId, {
          dependentAction: "keep_detached",
          expectedAffectedIds: preview.affectedMutationIds,
        });
        const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
        if (c.className !== "entity_property_schema") {
          expect({ cls: c.className, m1Field: after?.data[c.fieldToCheck] }).toEqual({
            cls: c.className,
            m1Field: c.confirmedValue,
          });
        }
        expect({ cls: c.className, m2Field: after?.data[c.m2FieldToCheck] }).toEqual({
          cls: c.className,
          m2Field: c.m2Value,
        });
        await adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(m2.mutationId));
        await adapters.replica.applyEntriesMonotonic([{ ...c.confirmed, syncSeq: 0 }]);
      }
      // (c) discardBlockedMutation with drop and keep_detached restores baseline / replays M2
      const docCase = cases[0];
      if (!docCase) throw new Error("missing doc case");
      const { record: blkM1 } = await engine.enqueueMutationWithProjection({
        op: docCase.m1Op,
        projection: { puts: [docCase.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(blkM1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: blkM2 } = await engine.enqueueMutationWithProjection({
        op: docCase.m2Op,
        projection: { puts: [docCase.m2Optimistic] },
      });
      await adapters.outbox.updateMutation(blkM1.mutationId, (r) => ({
        ...r,
        status: "blocked_by_dependency",
        lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      }));
      await adapters.outbox.updateMutation(blkM2.mutationId, (r) => ({
        ...r,
        dependsOn: [blkM1.mutationId],
        status: "blocked_by_dependency",
        lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      }));
      const blkPreview = await engine.previewDiscardBlockedMutation(blkM1.mutationId);
      await engine.discardBlockedMutation(blkM1.mutationId, {
        dependentAction: "keep_detached",
        expectedAffectedIds: blkPreview.affectedMutationIds,
      });
      const afterBlkDetach = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT);
      expect(afterBlkDetach?.data.title).toBe("Confirmed Doc");
      expect(afterBlkDetach?.data.pinned).toBe(true);
      await adapters.outbox.updateMutation(blkM2.mutationId, (r) => ({
        ...r,
        status: "blocked_by_dependency",
        lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      }));
      await engine.discardBlockedMutation(blkM2.mutationId);
      const afterBlkDrop = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT);
      expect(afterBlkDrop?.data.title).toBe("Confirmed Doc");
      expect(afterBlkDrop?.data.pinned).toBe(false);
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("4. restart: fresh SyncEngine on same SQLite DB preserves exact pending/dead_letter/conflict/discarded projections and baselines", async () => {
    const cases = buildTwelveEntityCases();
    const docCase = cases[0];
    const trashCase = cases[1];
    const taskCase = cases[2];
    const viewCase = cases[11];
    if (!docCase || !trashCase || !taskCase || !viewCase) throw new Error("missing cases");

    const dbPath = makeDbPath("restart");
    const first = openSqliteEngine(dbPath, makeTransport(() => Promise.reject(new Error("offline"))));
    await first.engine.start();
    await first.adapters.replica.putMeta(makeReadyMeta(25));
    await first.adapters.replica.applyEntriesMonotonic([
      docCase.confirmed,
      trashCase.confirmed,
      taskCase.confirmed,
      viewCase.confirmed,
    ]);

    const { record: pendingDoc } = await first.engine.enqueueMutationWithProjection({
      op: docCase.m1Op,
      projection: { puts: [docCase.m1Optimistic] },
    });
    const { record: dlTrash } = await first.engine.enqueueMutationWithProjection({
      op: trashCase.m1Op,
      projection: { puts: [trashCase.m1Optimistic] },
    });
    await first.adapters.outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation(dlTrash.mutationId);
      await tx.putDeadLetter({
        mutationId: dlTrash.mutationId,
        clientId: dlTrash.clientId,
        clientSeq: dlTrash.clientSeq,
        partitionKey: dlTrash.partitionKey,
        dependsOn: [],
        op: dlTrash.op,
        errorCode: "FORBIDDEN",
        errorMessage: "denied",
        failedAt: OPT_ISO,
        retryable: false,
      });
    });
    const { record: discardedTask } = await first.engine.enqueueMutationWithProjection({
      op: taskCase.m1Op,
      projection: { puts: [taskCase.m1Optimistic] },
    });
    await first.adapters.outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation(discardedTask.mutationId);
      await tx.putDeadLetter({
        mutationId: discardedTask.mutationId,
        clientId: discardedTask.clientId,
        clientSeq: discardedTask.clientSeq,
        partitionKey: discardedTask.partitionKey,
        dependsOn: [],
        op: discardedTask.op,
        errorCode: "VALIDATION_ERROR",
        errorMessage: "bad",
        failedAt: OPT_ISO,
        retryable: false,
      });
    });
    await first.engine.discardDeadLetter(discardedTask.mutationId);
    const { record: conflictView } = await first.engine.enqueueMutationWithProjection({
      op: viewCase.m1Op,
      projection: { puts: [viewCase.m1Optimistic] },
    });
    await first.adapters.outbox.updateMutation(conflictView.mutationId, (r) => ({
      ...r,
      status: "conflict",
      conflictDetail: {
        entityId: asDocumentId(viewCase.entityId),
        serverVersion: 2,
        serverContentMarkdown: "",
        localContentMarkdown: "",
        baseVersion: 1,
        reason: "VERSION_CONFLICT",
        detectedAt: SRV_ISO,
        serverEntity: viewCase.authoritativeConflictData,
      },
    }));

    await first.engine.stop();
    first.closeDb();

    // Cold restart on the exact same persisted SQLite file
    const second = openSqliteEngine(dbPath, makeTransport(() => Promise.reject(new Error("offline"))));
    await second.engine.start();
    try {
      // Discarded task stays reverted, settlement survives cold restart
      expect((await second.adapters.replica.getEntity<Record<string, unknown>>("task", TASK_BASE))?.data.title).toBe("Confirmed Task");
      expect(
        await second.engine.getMutationSettlement({
          entityType: "task",
          entityId: TASK_BASE,
          mutationId: discardedTask.mutationId,
        }),
      ).toMatchObject({ status: "discarded", reason: "explicit_discard" });

      // Pending doc keeps optimistic edit before discard, and STILL rolls back to confirmed baseline after cold restart!
      expect((await second.adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT))?.data.title).toBe("Bad Doc Edit");
      await second.adapters.outbox.runAtomicOutboxTx(async (tx) => {
        await tx.deleteMutation(pendingDoc.mutationId);
        await tx.putDeadLetter({
          mutationId: pendingDoc.mutationId,
          clientId: pendingDoc.clientId,
          clientSeq: pendingDoc.clientSeq,
          partitionKey: pendingDoc.partitionKey,
          dependsOn: [],
          op: pendingDoc.op,
          errorCode: "FORBIDDEN",
          errorMessage: "denied",
          failedAt: SRV_ISO,
          retryable: false,
        });
      });
      await second.engine.discardDeadLetter(pendingDoc.mutationId);
      expect((await second.adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT))?.data.title).toBe("Confirmed Doc");

      // Dead-letter trash item can STILL roll back cleanly after cold restart
      await second.engine.discardDeadLetter(dlTrash.mutationId);
      expect((await second.adapters.replica.getEntity<Record<string, unknown>>("document", DOC_TRASH))?.data.trashedAt).toBeNull();

      // Conflict view settlement survives restart
      expect(
        await second.engine.getMutationSettlement({
          entityType: "saved_view",
          entityId: VIEW_BASE,
          mutationId: conflictView.mutationId,
        }),
      ).toMatchObject({ status: "conflict" });
    } finally {
      await second.engine.stop();
      second.closeDb();
    }
  });

  test("5. late_ack: late M1 ACK preserves concurrent pending M2 on top of confirmed M1 and duplicate old ACK never clobbers newer M2", async () => {
    const cases = buildTwelveEntityCases();
    const dbPath = makeDbPath("late-ack");
    let m1Id = "";
    let m2Id = "";
    let activeCase: EntityMatrixCase | null = null;
    const { engine, adapters, closeDb } = openSqliteEngine(
      dbPath,
      makeTransport((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_r3_matrix",
          serverCurrentSeq: 50,
          results: req.mutations.map((m) => {
            if (!activeCase) throw new Error("missing activeCase");
            if (m.mutationId === m1Id) {
              if (activeCase.className === "outline_node") {
                return {
                  mutationId: m.mutationId,
                  status: "applied" as const,
                  entityType: "document" as const,
                  entityId: DOC_OUTLINE,
                  newVersion: 2,
                  syncSeq: 50,
                };
              }
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                entityType: activeCase.entityType,
                entityId: activeCase.entityId,
                newVersion: 2,
                syncSeq: 50,
                entity: activeCase.lateAckEntity,
              };
            }
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              entityType: activeCase.entityType,
              entityId: activeCase.entityId,
              newVersion: 3,
              syncSeq: 51,
              entity: activeCase.m2Optimistic.data,
            };
          }),
          workspaceSchemaVersion: 1,
        }),
      ),
      true,
    );
    await engine.start();
    engine.setOnline(true);
    try {
      await adapters.replica.putMeta(makeReadyMeta(25));
      for (const c of cases) {
        activeCase = c;
        await adapters.replica.applyEntriesMonotonic([{ ...c.confirmed, syncSeq: 0 }]);
        const { record: m1 } = await engine.enqueueMutationWithProjection({
          op: c.m1Op,
          projection: { puts: [c.m1Optimistic] },
        });
        await adapters.outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "in_flight" }));
        const { record: m2 } = await engine.enqueueMutationWithProjection({
          op: c.m2Op,
          projection: { puts: [c.m2Optimistic] },
        });
        m1Id = m1.mutationId;
        m2Id = m2.mutationId;
        await adapters.outbox.updateMutation(m1.mutationId, (r) => ({
          ...r,
          status: "pending",
          nextRetryAt: 0,
        }));
        // Hold M2 in backoff so M1 ACK settles alone while M2 stays pending concurrently
        await adapters.outbox.updateMutation(m2.mutationId, (r) => ({
          ...r,
          dependsOn: [],
          derivedFromMutationId: null,
          nextRetryAt: Date.now() + 60_000,
        }));
        await engine.syncNow();

        const afterLateM1 = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
        // M2's optimistic edit MUST survive on top of M1's confirmed server entity!
        expect({ cls: c.className, m2Field: afterLateM1?.data[c.m2FieldToCheck] }).toEqual({
          cls: c.className,
          m2Field: c.m2Value,
        });
        if (c.className === "outline_node") {
          expect(afterLateM1?.data.contentMarkdown).toBe("Bad node edit");
        }
        // Settlement of M2 must NOT be misclassified as applied by M1's ACK
        const settleType = c.className === "outline_node" ? "document" : c.entityType;
        const settleId = c.className === "outline_node" ? DOC_OUTLINE : c.entityId;
        expect(
          await engine.getMutationSettlement({
            entityType: settleType,
            entityId: settleId,
            mutationId: m2Id,
          }),
        ).toMatchObject({ status: "saved_locally" });
        expect(
          await engine.getMutationSettlement({
            entityType: settleType,
            entityId: settleId,
            mutationId: m1Id,
          }),
        ).toMatchObject({ status: "applied" });

        // Clean M2 for next entity case
        await adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(m2.mutationId));
      }

      // Duplicate / stale ACK inside a push response never overwrites newer confirmed M2 or falsely marks M2 applied
      const docC = cases[0];
      if (docC) {
        activeCase = docC;
        const confirmedV3 = { ...docC.confirmed.data, title: "Confirmed V3", version: 3, updatedAt: SRV_ISO };
        await adapters.replica.applyEntriesMonotonic([
          stored("document", docC.entityId, confirmedV3, { syncSeq: 60, version: 3, updatedAt: SRV_ISO }),
        ]);
        const { record: pendingDoc } = await engine.enqueueMutationWithProjection({
          op: { op: "object.patch", entityType: "document", entityId: DOC_PARENT, expectedVersion: 3, patch: { pinned: true } },
          projection: {
            puts: [stored("document", DOC_PARENT, { ...confirmedV3, pinned: true, updatedAt: OPT_ISO }, { syncSeq: 0, version: 3, updatedAt: OPT_ISO })],
          },
        });
        await engine.syncNow();
        expect((await adapters.replica.getEntity<Record<string, unknown>>("document", docC.entityId))?.data.version).toBe(3);
        expect(
          await engine.getMutationSettlement({
            entityType: "document",
            entityId: docC.entityId,
            mutationId: pendingDoc.mutationId,
          }),
        ).toMatchObject({ status: "applied" });
      }
      // Late propertiesPatch rollback check
      const propDoc = cases[0];
      if (propDoc) {
        const baseProp = { ...propDoc.confirmed.data, version: 3, properties: { priority: "low" } };
        await adapters.replica.applyEntriesMonotonic([
          stored("document", DOC_PARENT, baseProp, { syncSeq: 65, version: 3 }),
        ]);
        const { record: propMut } = await engine.enqueueMutationWithProjection({
          op: { op: "object.patch", entityType: "document", entityId: DOC_PARENT, expectedVersion: 3, patch: { propertiesPatch: { priority: "urgent" } } },
          projection: {
            puts: [stored("document", DOC_PARENT, { ...baseProp, properties: { priority: "urgent" }, updatedAt: OPT_ISO }, { syncSeq: 0, version: 3, updatedAt: OPT_ISO })],
          },
        });
        await adapters.outbox.runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(propMut.mutationId);
          await tx.putDeadLetter({
            mutationId: propMut.mutationId,
            clientId: propMut.clientId,
            clientSeq: propMut.clientSeq,
            partitionKey: propMut.partitionKey,
            dependsOn: [],
            op: propMut.op,
            errorCode: "VALIDATION_ERROR",
            errorMessage: "bad property",
            failedAt: OPT_ISO,
            retryable: false,
          });
        });
        await engine.discardDeadLetter(propMut.mutationId);
        expect((await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT))?.data.properties).toEqual({ priority: "low" });
      }
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("6. replay branches: tags, properties, triage, task/project flags, outline move/delete, prose patch, and relation ops replay accurately", async () => {
    const cases = buildTwelveEntityCases();
    const docC = cases[0];
    const taskC = cases[2];
    const projC = cases[9];
    const nodeC = cases[4];
    const cmtC = cases[5];
    if (!docC || !taskC || !projC || !nodeC || !cmtC) throw new Error("missing cases");

    const dbPath = makeDbPath("replay-branches");
    const { engine, adapters, closeDb } = openSqliteEngine(dbPath, makeTransport(() => Promise.reject(new Error("offline"))));
    await engine.start();
    try {
      await adapters.replica.putMeta(makeReadyMeta(30));
      const trashC = cases[1];
      if (!trashC) throw new Error("missing trash case");
      await adapters.replica.applyEntriesMonotonic([docC.confirmed, trashC.confirmed, taskC.confirmed, projC.confirmed, nodeC.confirmed, cmtC.confirmed]);

      const discardM1KeepingM2 = async (rec: { readonly mutationId: string; readonly clientId: string; readonly clientSeq: number; readonly partitionKey: string; readonly op: SyncMutationOp }) => {
        await adapters.outbox.runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(rec.mutationId);
          await tx.putDeadLetter({ mutationId: rec.mutationId, clientId: rec.clientId, clientSeq: rec.clientSeq, partitionKey: rec.partitionKey, dependsOn: [], op: rec.op, errorCode: "FORBIDDEN", errorMessage: "denied", failedAt: OPT_ISO, retryable: false });
        });
        const preview = await engine.previewDiscardDeadLetter(rec.mutationId);
        await engine.discardDeadLetter(rec.mutationId, { dependentAction: "keep_detached", expectedAffectedIds: preview.affectedMutationIds });
      };

      const { record: d1 } = await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: DOC_PARENT, expectedVersion: 1, patch: { title: "Bad" } },
        projection: { puts: [docC.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(d1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_PARENT,
          expectedVersion: 1,
          patch: { addTags: ["keep"], removeTags: ["base"], propertiesPatch: { priority: null, extra: "ok" }, triagePatch: { markedUnread: true } },
        },
        projection: { puts: [stored("document", DOC_PARENT, { ...docC.confirmed.data, tags: ["keep"] }, { syncSeq: 0, version: 1 })] },
      });
      await discardM1KeepingM2(d1);
      const docAfter = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT);
      expect(docAfter?.data.title).toBe("Confirmed Doc");
      expect(docAfter?.data.tags).toEqual(["keep"]);
      expect(docAfter?.data.properties).toEqual({ extra: "ok" });
      expect(docAfter?.data.triage).toEqual({
        archived: false,
        snoozedUntil: null,
        markedUnread: true,
        noteMarkdown: null,
      });

      const { record: t1 } = await engine.enqueueMutationWithProjection({
        op: taskC.m1Op,
        projection: { puts: [taskC.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(t1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "task", entityId: TASK_BASE, expectedVersion: 1, patch: { completed: true, canceled: false, trashed: false } },
        projection: { puts: [taskC.m2Optimistic] },
      });
      await discardM1KeepingM2(t1);
      const taskAfter = await adapters.replica.getEntity<Record<string, unknown>>("task", TASK_BASE);
      expect(taskAfter?.data.title).toBe("Confirmed Task");
      expect(typeof taskAfter?.data.completedAt).toBe("string");
      expect(taskAfter?.data.canceledAt).toBeNull();

      const { record: p1 } = await engine.enqueueMutationWithProjection({
        op: projC.m1Op,
        projection: { puts: [projC.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(p1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "project", entityId: PROJECT_BASE, expectedVersion: 1, patch: { archived: true } },
        projection: { puts: [projC.m2Optimistic] },
      });
      await discardM1KeepingM2(p1);
      const projAfter = await adapters.replica.getEntity<Record<string, unknown>>("project", PROJECT_BASE);
      expect(typeof projAfter?.data.archivedAt).toBe("string");

      const { record: n1 } = await engine.enqueueMutationWithProjection({
        op: nodeC.m1Op,
        projection: { puts: [nodeC.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(n1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_OUTLINE, operations: [{ op: "move", nodeId: NODE_BASE, parentNodeId: null, orderKey: "a2" }] },
        projection: { puts: [stored("outline_node", NODE_BASE, { ...nodeC.confirmed.data, orderKey: "a2" }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE })] },
      });
      await discardM1KeepingM2(n1);
      const nodeAfter = await adapters.replica.getEntity<Record<string, unknown>>("outline_node", NODE_BASE);
      expect(nodeAfter?.data.orderKey).toBe("a2");
      expect(nodeAfter?.data.contentMarkdown).toBe("Confirmed node");

      // Reopen comment & delete replay check
      const { record: c1 } = await engine.enqueueMutationWithProjection({
        op: cmtC.m1Op,
        projection: { puts: [cmtC.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(c1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: COMMENT_BASE, expectedVersion: 1, patch: { status: "open" } },
        projection: { puts: [cmtC.m2Optimistic] },
      });
      await discardM1KeepingM2(c1);
      const cmtAfter = await adapters.replica.getEntity<Record<string, unknown>>("entity_comment", COMMENT_BASE);
      expect(cmtAfter?.data.status).toBe("open");
      expect(cmtAfter?.data.resolvedAt).toBeNull();

      // Cover discarded entry validation, fallback updatedAt, lifecycle delete/restore, outline note, and comment delete replay
      expect(readPersistedDiscardedMutations({
        ...makeReadyMeta(30),
        ...({ discardedMutations: [
          { namespace: "ns", entityType: "document", entityId: DOC_PARENT, mutationId: "mut_ok", reason: "explicit_discard" },
          { namespace: "ns", entityType: "custom:BAD", entityId: DOC_PARENT, mutationId: "mut_bad", reason: "explicit_discard" },
          { namespace: "ns", entityType: "document", entityId: DOC_PARENT, mutationId: "mut_bad_reason", reason: "other" },
        ] } as Record<string, unknown>),
      })).toHaveLength(1);
      const builtWithoutUpdatedAt = buildConfirmedEntityFromPushResult({
        entityType: "document",
        entityId: DOC_PARENT,
        result: { mutationId: "mut_no_ts", status: "applied", entityType: "document", entityId: DOC_PARENT, newVersion: 4, syncSeq: 99, assignedFields: { title: "Assigned" } },
        existing: docC.confirmed,
        fallbackSeq: 50,
        nowIso: SRV_ISO,
      });
      expect(builtWithoutUpdatedAt?.updatedAt).toBe(BASE_ISO);

      const { record: delDoc1 } = await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: DOC_TRASH, expectedVersion: 1, patch: { title: "Bad" } },
        projection: { puts: [stored("document", DOC_TRASH, { ...docC.confirmed.data, id: DOC_TRASH, title: "Bad" }, { syncSeq: 0, version: 1 })] },
      });
      await adapters.outbox.updateMutation(delDoc1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "object.lifecycle", entityType: "document", entityId: DOC_TRASH, transition: "hard_delete", expectedVersion: 1, transitionParams: { expectedTrashGeneration: "00000000-0000-4000-8000-000000000001" } },
        projection: { deletes: [{ entityType: "document", entityId: DOC_TRASH }] },
      });
      await discardM1KeepingM2(delDoc1);
      expect(await adapters.replica.getEntity("document", DOC_TRASH)).toBeNull();

      const newNodeWithNote = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5N99");
      const { record: noteN1 } = await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_OUTLINE, operations: [{ op: "create", id: newNodeWithNote, parentNodeId: null, orderKey: "a9", contentMarkdown: "Bad" }] },
        projection: { puts: [stored("outline_node", newNodeWithNote, { ...nodeC.confirmed.data, id: newNodeWithNote, orderKey: "a9" }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE })] },
      });
      await adapters.outbox.updateMutation(noteN1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "outline.batch", entityId: DOC_OUTLINE, operations: [{ op: "create", id: newNodeWithNote, parentNodeId: null, orderKey: "a9", contentMarkdown: "With Note", noteMarkdown: "Body note" }] },
        projection: { puts: [stored("outline_node", newNodeWithNote, { ...nodeC.confirmed.data, id: newNodeWithNote, orderKey: "a9", contentMarkdown: "With Note", noteMarkdown: "Body note" }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE })] },
      });
      await discardM1KeepingM2(noteN1);
      expect((await adapters.replica.getEntity<Record<string, unknown>>("outline_node", newNodeWithNote))?.data.noteText).toBe("Body note");

      const { record: cmtDel1 } = await engine.enqueueMutationWithProjection({
        op: { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: COMMENT_BASE, expectedVersion: 1, patch: { bodyMarkdown: "x" } },
        projection: { puts: [cmtC.m1Optimistic] },
      });
      await adapters.outbox.updateMutation(cmtDel1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: { op: "relation.mutate", relation: "entity_comment", action: "delete", entityId: COMMENT_BASE },
        projection: { deletes: [{ entityType: "entity_comment", entityId: COMMENT_BASE }] },
      });
      await discardM1KeepingM2(cmtDel1);
      expect(await adapters.replica.getEntity("entity_comment", COMMENT_BASE)).toBeNull();
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("7. outline.batch create + daily.append concurrent M1 settle preserves M1 confirmed node/fields alongside pending M2", async () => {
    const dbPath = makeDbPath("outline-daily-m1-m2");
    let settledId = "";
    const { engine, adapters, closeDb } = openSqliteEngine(
      dbPath,
      makeTransport((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_r3_matrix",
          serverCurrentSeq: 80,
          results: req.mutations
            .filter((m) => m.mutationId === settledId)
            .map((m) => ({
              mutationId: m.mutationId,
              status: "applied" as const,
              entityType: "document" as const,
              entityId: DOC_OUTLINE,
              newVersion: 2,
              syncSeq: 80,
            })),
          workspaceSchemaVersion: 1,
        }),
      ),
      true,
    );
    await engine.start();
    try {
      await adapters.replica.putMeta(makeReadyMeta(30));
      const createdNodeId = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5C01");
      const createdNodeData: OutlineNode = {
        id: createdNodeId,
        documentId: DOC_OUTLINE,
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "M1 created node",
        contentText: "M1 created node",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: OPT_ISO,
        updatedAt: OPT_ISO,
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      };
      const { record: o1 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "outline.batch",
          entityId: DOC_OUTLINE,
          operations: [{ op: "create", id: createdNodeId, parentNodeId: null, orderKey: "a1", contentMarkdown: "M1 created node" }],
        },
        projection: {
          puts: [stored("outline_node", createdNodeId, { ...createdNodeData }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE, updatedAt: OPT_ISO })],
        },
      });
      await adapters.outbox.updateMutation(o1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: o2 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "outline.batch",
          entityId: DOC_OUTLINE,
          operations: [{ op: "update", nodeId: createdNodeId, checked: true }],
        },
        projection: {
          puts: [stored("outline_node", createdNodeId, { ...createdNodeData, checked: true }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: DOC_OUTLINE, updatedAt: OPT_ISO })],
        },
      });
      settledId = o1.mutationId;
      await adapters.outbox.updateMutation(o1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await adapters.outbox.updateMutation(o2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await engine.syncNow();

      const afterOutline = await adapters.replica.getEntity<Record<string, unknown>>("outline_node", createdNodeId);
      expect(afterOutline).not.toBeNull();
      expect(afterOutline?.data.contentMarkdown).toBe("M1 created node");
      expect(afterOutline?.data.checked).toBe(true);
      await adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(o2.mutationId));

      // daily.append M1 settles applied while concurrent M2 updates checked:true
      const dailyDate = "2026-12-20";
      const dailyPlaceholderId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5D01");
      const dailyNodeId = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5D02");
      const dailyDocData = {
        id: dailyPlaceholderId,
        workspaceId: WS_ID,
        spaceId: SPC_MAIN,
        kind: "outline",
        visibility: "user",
        title: dailyDate,
        slug: dailyDate,
        dailyDate,
        tags: [],
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        contentMarkdown: "",
        contentText: "",
        createdAt: OPT_ISO,
        updatedAt: OPT_ISO,
      };
      const dailyNodeData: OutlineNode = {
        ...createdNodeData,
        id: dailyNodeId,
        documentId: dailyPlaceholderId,
        contentMarkdown: "Daily M1 note",
        contentText: "Daily M1 note",
      };
      const { record: d1 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "daily.append",
          entityId: dailyPlaceholderId,
          date: dailyDate,
          nodeId: dailyNodeId,
          input: { contentMarkdown: "Daily M1 note", orderKey: "a1" },
        },
        projection: {
          puts: [
            stored("document", dailyPlaceholderId, dailyDocData, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: dailyPlaceholderId, updatedAt: OPT_ISO }),
            stored("outline_node", dailyNodeId, { ...dailyNodeData }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: dailyPlaceholderId, updatedAt: OPT_ISO }),
          ],
        },
      });
      await adapters.outbox.updateMutation(d1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: d2 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "outline.batch",
          entityId: dailyPlaceholderId,
          operations: [{ op: "update", nodeId: dailyNodeId, checked: true }],
        },
        projection: {
          puts: [stored("outline_node", dailyNodeId, { ...dailyNodeData, checked: true }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: dailyPlaceholderId, updatedAt: OPT_ISO })],
        },
      });
      settledId = d1.mutationId;
      await adapters.outbox.updateMutation(d1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await adapters.outbox.updateMutation(d2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await engine.syncNow();

      const afterDaily = await adapters.replica.getEntity<Record<string, unknown>>("outline_node", dailyNodeId);
      expect(afterDaily).not.toBeNull();
      expect(afterDaily?.data.contentMarkdown).toBe("Daily M1 note");
      expect(afterDaily?.data.checked).toBe(true);
      await adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(d2.mutationId));

      // daily.append replay on discard of an unrelated preceding mutation preserves pending daily node & placeholder doc
      const dailyDate2 = "2026-12-21";
      const dailyDoc2 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5D03");
      const dailyNode2 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5D04");
      const { record: badDocMut } = await engine.enqueueMutationWithProjection({
        op: { op: "object.patch", entityType: "document", entityId: dailyDoc2, expectedVersion: 1, patch: { title: "Bad Title" } },
        projection: {
          puts: [stored("document", dailyDoc2, { ...dailyDocData, id: dailyDoc2, dailyDate: dailyDate2, title: "Bad Title", slug: dailyDate2 }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: dailyDoc2, updatedAt: OPT_ISO })],
        },
      });
      await adapters.outbox.updateMutation(badDocMut.mutationId, (r) => ({ ...r, status: "in_flight" }));
      await engine.enqueueMutationWithProjection({
        op: {
          op: "daily.append",
          entityId: dailyDoc2,
          date: dailyDate2,
          nodeId: dailyNode2,
          input: { contentMarkdown: "Pending daily node", orderKey: "a2" },
        },
        projection: {
          puts: [
            stored("document", dailyDoc2, { ...dailyDocData, id: dailyDoc2, dailyDate: dailyDate2, title: dailyDate2, slug: dailyDate2 }, { syncSeq: 0, version: 1, scopeRootType: "document", scopeRootId: dailyDoc2, updatedAt: OPT_ISO }),
            stored("outline_node", dailyNode2, { ...dailyNodeData, id: dailyNode2, documentId: dailyDoc2, contentMarkdown: "Pending daily node", contentText: "Pending daily node", orderKey: "a2" }, { syncSeq: 0, version: null, scopeRootType: "document", scopeRootId: dailyDoc2, updatedAt: OPT_ISO }),
          ],
        },
      });
      await adapters.outbox.runAtomicOutboxTx(async (tx) => {
        await tx.deleteMutation(badDocMut.mutationId);
        await tx.putDeadLetter({
          mutationId: badDocMut.mutationId,
          clientId: badDocMut.clientId,
          clientSeq: badDocMut.clientSeq,
          partitionKey: badDocMut.partitionKey,
          dependsOn: [],
          op: badDocMut.op,
          errorCode: "FORBIDDEN",
          errorMessage: "denied",
          failedAt: OPT_ISO,
          retryable: false,
        });
      });
      await engine.discardDeadLetter(badDocMut.mutationId);
      const replayedDoc = await adapters.replica.getEntity<Record<string, unknown>>("document", dailyDoc2);
      const replayedNode = await adapters.replica.getEntity<Record<string, unknown>>("outline_node", dailyNode2);
      expect(replayedDoc).not.toBeNull();
      expect(replayedDoc?.data.dailyDate).toBe(dailyDate2);
      expect(replayedNode).not.toBeNull();
      expect(replayedNode?.data.contentMarkdown).toBe("Pending daily node");
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("8. prose.patch conflict accept_server updates confirmed baseline and preserves concurrent pending M2", async () => {
    const cases = buildTwelveEntityCases();
    const docC = cases[0];
    if (!docC) throw new Error("missing doc case");
    const dbPath = makeDbPath("prose-accept-server");
    let pushMode: "conflict" | "reject" = "conflict";
    const { engine, adapters, closeDb } = openSqliteEngine(
      dbPath,
      {
        ...makeTransport((req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_r3_matrix",
            serverCurrentSeq: 90,
            results: req.mutations.map((m) =>
              pushMode === "conflict"
                ? {
                    mutationId: m.mutationId,
                    status: "conflict" as const,
                    entityType: "document" as const,
                    entityId: DOC_PARENT,
                    syncSeq: 90,
                    conflict: {
                      reason: "VERSION_CONFLICT",
                      baseVersion: 1,
                      serverVersion: 2,
                      ancestorMarkdown: null,
                      serverMarkdown: "Accepted server body v2",
                      localMarkdown: "Conflicted local body",
                      serverUpdatedAt: SRV_ISO,
                    },
                  }
                : {
                    mutationId: m.mutationId,
                    status: "rejected" as const,
                    errorCode: "FORBIDDEN",
                    errorMessage: "denied",
                    retryable: false,
                  },
            ),
            workspaceSchemaVersion: 1,
          }),
        ),
        checksums: () => {
          const b = computeSyncEntityChecksum(DOC_PARENT, 90);
          return Promise.resolve({
            syncEpoch: "ep_r3_matrix",
            serverCurrentSeq: 90,
            stale: false,
            buckets: [{ entityType: "document" as const, bucket: b.bucket, count: 1, hashHiSum: b.hashHi, hashLoSum: b.hashLo }],
          });
        },
      },
      true,
    );
    await engine.start();
    try {
      await adapters.replica.putMeta(makeReadyMeta(30));
      await adapters.replica.applyEntriesMonotonic([docC.confirmed]);

      // (a) prose.patch conflict -> accept_server -> subsequent edit rejected rolls back to ACCEPTED v2 (not pre-conflict v1)
      const { record: c1 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "prose.patch",
          documentId: DOC_PARENT,
          baseVersion: 1,
          baseContentSha256: sha256Hex("Confirmed body"),
          contentMarkdown: "Conflicted local body",
          contentSha256: sha256Hex("Conflicted local body"),
          referencedAttachmentIds: [],
        },
        projection: {
          puts: [stored("document", DOC_PARENT, { ...docC.confirmed.data, contentMarkdown: "Conflicted local body", updatedAt: OPT_ISO }, { syncSeq: 0, version: 1, updatedAt: OPT_ISO })],
        },
      });
      await engine.syncNow();
      await engine.resolveConflictAcceptServer(c1.mutationId);
      const afterAccept = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT);
      expect(afterAccept?.data.contentMarkdown).toBe("Accepted server body v2");
      expect(afterAccept?.version).toBe(2);

      pushMode = "reject";
      await engine.enqueueMutationWithProjection({
        op: {
          op: "prose.patch",
          documentId: DOC_PARENT,
          baseVersion: 2,
          baseContentSha256: sha256Hex("Accepted server body v2"),
          contentMarkdown: "Later rejected edit",
          contentSha256: sha256Hex("Later rejected edit"),
          referencedAttachmentIds: [],
        },
        projection: {
          puts: [stored("document", DOC_PARENT, { ...afterAccept?.data, contentMarkdown: "Later rejected edit", updatedAt: SRV_ISO }, { syncSeq: 0, version: 2, updatedAt: SRV_ISO })],
        },
      });
      await engine.syncNow();
      const afterLaterReject = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT);
      expect(afterLaterReject?.data.contentMarkdown).toBe("Accepted server body v2");
      expect(afterLaterReject?.version).toBe(2);

      // (b) prose.patch conflict with concurrent independent pending object.patch M2 -> accept_server preserves M2
      pushMode = "conflict";
      const baseV2 = afterLaterReject!;
      const { record: c2 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "prose.patch",
          documentId: DOC_PARENT,
          baseVersion: 2,
          baseContentSha256: sha256Hex("Accepted server body v2"),
          contentMarkdown: "Second conflicted body",
          contentSha256: sha256Hex("Second conflicted body"),
          referencedAttachmentIds: [],
        },
        projection: {
          puts: [stored("document", DOC_PARENT, { ...baseV2.data, contentMarkdown: "Second conflicted body", updatedAt: SRV_ISO }, { syncSeq: 0, version: 2, updatedAt: SRV_ISO })],
        },
      });
      await adapters.outbox.updateMutation(c2.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: m2Pin } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_PARENT,
          expectedVersion: 2,
          patch: { pinned: true },
        },
        projection: {
          puts: [stored("document", DOC_PARENT, { ...baseV2.data, contentMarkdown: "Second conflicted body", pinned: true, updatedAt: SRV_ISO }, { syncSeq: 0, version: 2, updatedAt: SRV_ISO })],
        },
      });
      await adapters.outbox.updateMutation(c2.mutationId, (r) => ({
        ...r,
        status: "conflict",
        conflictDetail: {
          entityId: DOC_PARENT,
          baseVersion: 2,
          serverVersion: 3,
          ancestorMarkdown: "Accepted server body v2",
          serverContentMarkdown: "Accepted server body v3",
          localContentMarkdown: "Second conflicted body",
          reason: "VERSION_CONFLICT",
          detectedAt: SRV_ISO,
        },
      }));
      await adapters.outbox.updateMutation(m2Pin.mutationId, (r) => ({
        ...r,
        dependsOn: [],
        derivedFromMutationId: null,
      }));
      await engine.resolveConflictAcceptServer(c2.mutationId);
      const afterConcurrentAccept = await adapters.replica.getEntity<Record<string, unknown>>("document", DOC_PARENT);
      expect(afterConcurrentAccept?.data.contentMarkdown).toBe("Accepted server body v3");
      expect(afterConcurrentAccept?.data.pinned).toBe(true);
      expect(afterConcurrentAccept?.version).toBe(3);
    } finally {
      await engine.stop();
      closeDb();
    }
  });

  test("9. outbox lane serialization prevents lost confirmedBaselines and discardedMutations under concurrent writes", async () => {
    const cases = buildTwelveEntityCases();
    const docC = cases[0];
    const taskC = cases[2];
    if (!docC || !taskC) throw new Error("missing cases");

    const dbPath = makeDbPath("lane-race");
    const db = new Database(dbPath);
    const adapters = createSqliteSyncAdapters(createBunSqliteExecutor(db), "ns_lane_race");
    await adapters.replica.putMeta(makeReadyMeta(30));
    await adapters.replica.applyEntriesMonotonic([docC.confirmed, taskC.confirmed]);

    // Pause first putMeta write inside applyHydratedPullBatch so a concurrent enqueueMutationWithProjection
    // would interleave if applyHydratedPullBatch read preMeta / reconciled baselines outside serializeOutboxOp.
    let laneTail = Promise.resolve();
    const serializeOutboxOp = <T,>(fn: () => Promise<T>): Promise<T> => {
      const next = laneTail.then(fn, fn);
      laneTail = next.then(() => undefined, () => undefined);
      return next;
    };
    let inLane = false;
    let sawOutOfLaneGetMeta = false;
    const origGetMeta = adapters.replica.getMeta.bind(adapters.replica);
    const instrumentedReplica = {
      ...adapters.replica,
      getMeta: () => {
        if (!inLane) sawOutOfLaneGetMeta = true;
        return origGetMeta();
      },
      putMeta: (meta: ReplicaSyncMeta) => adapters.replica.putMeta(meta),
      applyEntriesMonotonic: adapters.replica.applyEntriesMonotonic.bind(adapters.replica),
      getEntity: adapters.replica.getEntity.bind(adapters.replica),
      listEntities: adapters.replica.listEntities.bind(adapters.replica),
      listAllEntities: adapters.replica.listAllEntities.bind(adapters.replica),
      deleteByRoot: adapters.replica.deleteByRoot.bind(adapters.replica),
      deleteEntity: adapters.replica.deleteEntity.bind(adapters.replica),
      computeLocalBucketChecksums: adapters.replica.computeLocalBucketChecksums.bind(adapters.replica),
      clearAll: adapters.replica.clearAll.bind(adapters.replica),
      selfHealReset: adapters.replica.selfHealReset.bind(adapters.replica),
      close: adapters.replica.close.bind(adapters.replica),
    };
    const trackedSerialize = <T,>(fn: () => Promise<T>): Promise<T> =>
      serializeOutboxOp(async () => {
        inLane = true;
        try {
          return await fn();
        } finally {
          inLane = false;
        }
      });

    const ctx = createEngineContext(
      {
        namespace: "ns_lane_race",
        replicaStore: instrumentedReplica,
        outboxStore: adapters.outbox,
        transport: makeTransport((req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_r3_matrix",
            serverCurrentSeq: 40,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "applied" as const,
              entityType: "document" as const,
              entityId: DOC_PARENT,
              newVersion: 2,
              syncSeq: 40,
              entity: { ...docC.confirmed.data, title: "Server V2", version: 2, updatedAt: SRV_ISO },
            })),
            workspaceSchemaVersion: 1,
          }),
        ),
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: trackedSerialize,
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );

    try {
      await applyHydratedPullBatch(ctx, {
        puts: [stored("document", DOC_PARENT, { ...docC.confirmed.data, title: "Pulled V2", version: 2 }, { syncSeq: 31, version: 2 })],
        deletes: [],
        searchUpserts: [],
        searchDeletes: [],
      });
      expect(sawOutOfLaneGetMeta).toBe(false);

      // End-to-end concurrent enqueue + discard + pull must keep BOTH confirmedBaselines and discardedMutations
      const engine = new SyncEngine({
        namespace: "ns_lane_race_e2e",
        replicaStore: adapters.replica,
        outboxStore: adapters.outbox,
        transport: makeTransport(() =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_r3_matrix",
            serverCurrentSeq: 40,
            results: [],
            workspaceSchemaVersion: 1,
          }),
        ),
      });
      await engine.start();
      try {
        const { record: dlRec } = await engine.enqueueMutationWithProjection({
          op: docC.m1Op,
          projection: { puts: [docC.m1Optimistic] },
        });
        await adapters.outbox.runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(dlRec.mutationId);
          await tx.putDeadLetter({
            mutationId: dlRec.mutationId,
            clientId: dlRec.clientId,
            clientSeq: dlRec.clientSeq,
            partitionKey: dlRec.partitionKey,
            dependsOn: [],
            op: dlRec.op,
            errorCode: "FORBIDDEN",
            errorMessage: "denied",
            failedAt: OPT_ISO,
            retryable: false,
          });
        });
        await Promise.all([
          engine.discardDeadLetter(dlRec.mutationId),
          engine.enqueueMutationWithProjection({
            op: taskC.m1Op,
            projection: { puts: [taskC.m1Optimistic] },
          }),
        ]);
        const metaAfter = await adapters.replica.getMeta();
        expect(readConfirmedBaselines(metaAfter)[`task:${TASK_BASE}`]).toBeDefined();
        expect(readPersistedDiscardedMutations(metaAfter).map((d) => d.mutationId)).toContain(dlRec.mutationId);
      } finally {
        await engine.stop();
      }
    } finally {
      db.close();
    }
  });
});
