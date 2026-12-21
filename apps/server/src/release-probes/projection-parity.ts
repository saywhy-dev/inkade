import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_OP_NAMES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OpenEntityType,
  type OutlineNode,
  type SyncMutationOp,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import type { InkadeClient } from "@inkade/sdk";
import {
  createSdkSyncTransport,
  SyncEngine,
  type StoredSyncEntity,
  type SyncTransport,
} from "@inkade/sync-engine";
import {
  createSqliteSyncAdapters,
  type SqliteBatchResult,
  type SqliteBatchStatement,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";

const OPT_ISO = "2026-12-15T10:05:00.000Z";
const SRV_ISO = "2026-12-15T10:06:00.000Z";

function toSqliteBindings(params: readonly unknown[] | undefined): SQLQueryBindings[] {
  const out: SQLQueryBindings[] = [];
  if (!params) return out;
  for (const item of params) {
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "number" ||
      typeof item === "bigint" ||
      typeof item === "boolean" ||
      item instanceof Uint8Array
    ) {
      out.push(item);
    } else {
      out.push(item === undefined ? null : JSON.stringify(item));
    }
  }
  return out;
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  return {
    exec: (sql) => {
      db.exec(sql);
      return Promise.resolve();
    },
    run: (sql, params) => {
      const info = db.query(sql).run(...toSqliteBindings(params));
      return Promise.resolve({ changes: info.changes, lastInsertRowid: info.lastInsertRowid });
    },
    get: <T,>(sql: string, params?: readonly unknown[]) => {
      const row = db.query<T, SQLQueryBindings[]>(sql).get(...toSqliteBindings(params));
      return Promise.resolve(row === null ? null : row);
    },
    all: <T,>(sql: string, params?: readonly unknown[]) =>
      Promise.resolve(db.query<T, SQLQueryBindings[]>(sql).all(...toSqliteBindings(params))),
    batch: (statements: readonly SqliteBatchStatement[]): Promise<SqliteBatchResult[]> => {
      const out: SqliteBatchResult[] = [];
      for (const stmt of statements) {
        const bindings = toSqliteBindings(stmt.params);
        if (stmt.kind === "run") {
          const info = db.query(stmt.sql).run(...bindings);
          out.push({ changes: info.changes, lastInsertRowid: info.lastInsertRowid });
        } else if (stmt.kind === "get") {
          const row = db.query<Record<string, unknown>, SQLQueryBindings[]>(stmt.sql).get(...bindings);
          out.push({ row: row === null ? null : row });
        } else {
          out.push({ rows: db.query<Record<string, unknown>, SQLQueryBindings[]>(stmt.sql).all(...bindings) });
        }
      }
      return Promise.resolve(out);
    },
  };
}

function openPersistedEngine(
  dbPath: string,
  namespace: string,
  transport: SyncTransport,
) {
  const db = new Database(dbPath);
  const executor = createBunSqliteExecutor(db);
  const adapters = createSqliteSyncAdapters(executor, namespace);
  const engine = new SyncEngine({
    namespace,
    replicaStore: adapters.replica,
    outboxStore: adapters.outbox,
    searchIndex: adapters.search,
    transport,
    initialOnline: true,
    fallbackPullIntervalMs: 0,
    checksumCooldownMs: 60 * 60 * 1000,
  });
  return { engine, adapters, closeDb: () => db.close() };
}

interface ProbeEntityCase {
  readonly className: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly settleType: OpenEntityType;
  readonly settleId: string;
  readonly confirmed: StoredSyncEntity<Record<string, unknown>>;
  readonly newCreateId: string;
  readonly newCreateOp: SyncMutationOp;
  readonly newCreateOptimistic: StoredSyncEntity<Record<string, unknown>>;
  readonly m1Op: SyncMutationOp;
  readonly m1Optimistic: StoredSyncEntity<Record<string, unknown>>;
  readonly m2Op: SyncMutationOp;
  readonly m2Optimistic: StoredSyncEntity<Record<string, unknown>>;
  readonly conflictData: Record<string, unknown>;
  readonly outlineDocId?: string;
  readonly outlineServerNode?: OutlineNode;
  readonly fieldToCheck: string;
  readonly confirmedValue: unknown;
  readonly conflictValue: unknown;
  readonly m2FieldToCheck: string;
  readonly m2Value: unknown;
  readonly lateAckEntity: Record<string, unknown>;
}

function cloneWith(
  base: StoredSyncEntity<Record<string, unknown>>,
  dataPatch: Record<string, unknown>,
  overrideId?: string,
  overrideSpaceId?: string,
): StoredSyncEntity<Record<string, unknown>> {
  const id = overrideId === undefined ? base.entityId : overrideId;
  const spaceId = overrideSpaceId === undefined ? base.spaceId : asSpaceId(overrideSpaceId);
  return {
    ...base,
    key: `${base.entityType}:${id}`,
    entityId: id,
    spaceId,
    scopeRootId: overrideId !== undefined && base.scopeRootId === base.entityId ? id : base.scopeRootId,
    syncSeq: 0,
    updatedAt: OPT_ISO,
    data: { ...base.data, ...dataPatch, id, updatedAt: OPT_ISO },
  };
}

function opTargetEntityId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function seedTwelveServerEntities(owner: InkadeClient) {
  const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const space = await owner.spaces.create({ name: `R3 Space ${suffix}`, slug: `r3-space-${suffix}` });
  const docMain = await owner.documents.create({ spaceId: space.id, kind: "article", title: "R3 Confirmed Doc", contentMarkdown: "Base doc" });
  const docTrash = await owner.documents.create({ spaceId: space.id, kind: "article", title: "R3 Trash Subject", contentMarkdown: "Trash doc" });
  const docInbox = await owner.documents.create({ spaceId: DEFAULT_SPACE_IDS.inbox, kind: "clip", title: "R3 Inbox Subject", contentMarkdown: "Clip doc" });
  const docUnrelated = await owner.documents.create({ spaceId: space.id, kind: "article", title: "R3 Unrelated", contentMarkdown: "Safe doc" });
  const docOutline = await owner.documents.create({ spaceId: space.id, kind: "outline", title: "R3 Outline", contentMarkdown: "" });
  const node = await owner.outlineNodes.create({ documentId: docOutline.id, contentMarkdown: "R3 Confirmed Node" });
  const project = await owner.projects.create({ spaceId: space.id, name: "R3 Confirmed Project" });
  const task = await owner.tasks.create({ spaceId: space.id, projectId: project.id, title: "R3 Confirmed Task" });
  const comment = await owner.comments.create({ targetType: "document", targetId: docMain.id, anchorKind: "entity", bodyMarkdown: "R3 Confirmed Comment" });
  const link = await owner.links.create({ srcType: "document", srcId: docMain.id, dstType: "document", dstId: docUnrelated.id, relationKind: "relates_to" });
  const schema = await owner.propertySchemas.upsert({
    entityType: "document",
    scopeType: "space",
    scopeId: space.id,
    fields: [{ key: "stage", label: "Stage", type: "text", options: [], showInTable: true, showInCard: true, requiredByAgent: false }],
  });
  const wf = await owner.workflows.createState({ scopeType: "workspace", name: `R3 State ${suffix}`, category: "unstarted" });
  const view = await owner.savedViews.create({ targetEntityType: "document", name: `R3 View ${suffix}`, displayMode: "table" });
  return { space, docMain, docTrash, docInbox, docUnrelated, docOutline, node, project, task, comment, link, schema, wf, view };
}

async function readConfirmedCases(
  adapters: ReturnType<typeof createSqliteSyncAdapters>,
  seeded: Awaited<ReturnType<typeof seedTwelveServerEntities>>,
): Promise<{ readonly cases: readonly ProbeEntityCase[]; readonly unrelatedConfirmed: StoredSyncEntity<Record<string, unknown>> }> {
  const mustGet = async (entityType: OpenEntityType, entityId: string): Promise<StoredSyncEntity<Record<string, unknown>>> => {
    const row = await adapters.replica.getEntity<Record<string, unknown>>(entityType, entityId);
    if (!row) throw new Error(`Missing bootstrapped entity ${entityType}:${entityId}`);
    return row;
  };
  const docMain = await mustGet("document", seeded.docMain.id);
  const docTrash = await mustGet("document", seeded.docTrash.id);
  const docInbox = await mustGet("document", seeded.docInbox.id);
  const unrelatedConfirmed = await mustGet("document", seeded.docUnrelated.id);
  const node = await mustGet("outline_node", seeded.node.id);
  const task = await mustGet("task", seeded.task.id);
  const comment = await mustGet("entity_comment", seeded.comment.id);
  const link = await mustGet("entity_link", seeded.link.id);
  const schema = await mustGet("entity_property_schema", seeded.schema.id);
  const space = await mustGet("space", seeded.space.id);
  const project = await mustGet("project", seeded.project.id);
  const wf = await mustGet("workflow_state", seeded.wf.id);
  const view = await mustGet("saved_view", seeded.view.id);

  const newIds = {
    doc: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69R3N01"),
    trash: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69R3N02"),
    task: asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69R3N03"),
    inbox: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69R3N04"),
    node: asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69R3N05"),
    comment: asEntityCommentId("cmt_01ARZ3NDEKTSV4RRFFQ69R3N06"),
    link: asLinkId("lnk_01ARZ3NDEKTSV4RRFFQ69R3N07"),
    schema: asEntityPropertySchemaId("eps_01ARZ3NDEKTSV4RRFFQ69R3N08"),
    space: asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69R3N09"),
    project: asProjectId("prj_01ARZ3NDEKTSV4RRFFQ69R3N10"),
    wf: asWorkflowStateId("wst_01ARZ3NDEKTSV4RRFFQ69R3N11"),
    view: asSavedViewId("view_01ARZ3NDEKTSV4RRFFQ69R3N12"),
  };
  const badField = [{ key: "bad", label: "Bad", type: "text" as const, options: [], showInTable: true, showInCard: true, requiredByAgent: false }];
  const validField = [{ key: "valid", label: "Valid", type: "text" as const, options: [], showInTable: true, showInCard: true, requiredByAgent: false }];
  const srvField = [{ key: "server", label: "Server", type: "text" as const, options: [], showInTable: true, showInCard: true, requiredByAgent: false }];
  const serverOutlineNode: OutlineNode = {
    ...seeded.node,
    contentMarkdown: "Server node conflict",
    contentText: "Server node conflict",
    updatedAt: SRV_ISO,
  };

  const cases: ProbeEntityCase[] = [
    {
      className: "document",
      entityType: "document",
      entityId: seeded.docMain.id,
      settleType: "document",
      settleId: seeded.docMain.id,
      confirmed: docMain,
      newCreateId: newIds.doc,
      newCreateOp: { op: "object.upsert", entityType: "document", entityId: newIds.doc, payload: { spaceId: seeded.space.id, kind: "article", title: "Ghost Doc", contentMarkdown: "g" } },
      newCreateOptimistic: cloneWith(docMain, { title: "Ghost Doc" }, newIds.doc),
      m1Op: { op: "object.patch", entityType: "document", entityId: seeded.docMain.id, expectedVersion: seeded.docMain.version, patch: { title: "Bad Doc Edit" } },
      m1Optimistic: cloneWith(docMain, { title: "Bad Doc Edit" }),
      m2Op: { op: "object.patch", entityType: "document", entityId: seeded.docMain.id, expectedVersion: seeded.docMain.version, patch: { pinned: true } },
      m2Optimistic: cloneWith(docMain, { title: "Bad Doc Edit", pinned: true }),
      conflictData: { ...docMain.data, title: "Server Conflict Doc", version: seeded.docMain.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "title",
      confirmedValue: docMain.data.title,
      conflictValue: "Server Conflict Doc",
      m2FieldToCheck: "pinned",
      m2Value: true,
      lateAckEntity: { ...docMain.data, title: "M1 Ack Doc", version: seeded.docMain.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "trash",
      entityType: "document",
      entityId: seeded.docTrash.id,
      settleType: "document",
      settleId: seeded.docTrash.id,
      confirmed: docTrash,
      newCreateId: newIds.trash,
      newCreateOp: { op: "object.upsert", entityType: "document", entityId: newIds.trash, payload: { spaceId: seeded.space.id, kind: "article", title: "Ghost Trash", contentMarkdown: "" } },
      newCreateOptimistic: cloneWith(docTrash, { title: "Ghost Trash" }, newIds.trash),
      m1Op: { op: "object.lifecycle", entityType: "document", entityId: seeded.docTrash.id, transition: "trash", expectedVersion: seeded.docTrash.version },
      m1Optimistic: cloneWith(docTrash, { trashedAt: OPT_ISO }),
      m2Op: { op: "object.patch", entityType: "document", entityId: seeded.docTrash.id, expectedVersion: seeded.docTrash.version, patch: { pinned: true } },
      m2Optimistic: cloneWith(docTrash, { trashedAt: OPT_ISO, pinned: true }),
      conflictData: { ...docTrash.data, trashedAt: null, title: "Server Live Again", version: seeded.docTrash.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "trashedAt",
      confirmedValue: null,
      conflictValue: null,
      m2FieldToCheck: "pinned",
      m2Value: true,
      lateAckEntity: { ...docTrash.data, trashedAt: null, version: seeded.docTrash.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "task",
      entityType: "task",
      entityId: seeded.task.id,
      settleType: "task",
      settleId: seeded.task.id,
      confirmed: task,
      newCreateId: newIds.task,
      newCreateOp: { op: "object.upsert", entityType: "task", entityId: newIds.task, payload: { spaceId: seeded.space.id, title: "Ghost Task" } },
      newCreateOptimistic: cloneWith(task, { title: "Ghost Task" }, newIds.task),
      m1Op: { op: "object.patch", entityType: "task", entityId: seeded.task.id, expectedVersion: seeded.task.version, patch: { title: "Bad Task Edit" } },
      m1Optimistic: cloneWith(task, { title: "Bad Task Edit" }),
      m2Op: { op: "object.patch", entityType: "task", entityId: seeded.task.id, expectedVersion: seeded.task.version, patch: { priority: "p1" } },
      m2Optimistic: cloneWith(task, { title: "Bad Task Edit", priority: "p1" }),
      conflictData: { ...task.data, title: "Server Conflict Task", version: seeded.task.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "title",
      confirmedValue: task.data.title,
      conflictValue: "Server Conflict Task",
      m2FieldToCheck: "priority",
      m2Value: "p1",
      lateAckEntity: { ...task.data, title: "M1 Ack Task", version: seeded.task.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "inbox",
      entityType: "document",
      entityId: seeded.docInbox.id,
      settleType: "document",
      settleId: seeded.docInbox.id,
      confirmed: docInbox,
      newCreateId: newIds.inbox,
      newCreateOp: { op: "object.upsert", entityType: "document", entityId: newIds.inbox, payload: { spaceId: DEFAULT_SPACE_IDS.inbox, kind: "clip", title: "Ghost Clip", contentMarkdown: "c" } },
      newCreateOptimistic: cloneWith(docInbox, { title: "Ghost Clip" }, newIds.inbox),
      m1Op: { op: "object.patch", entityType: "document", entityId: seeded.docInbox.id, expectedVersion: seeded.docInbox.version, patch: { triagePatch: { archived: true } } },
      m1Optimistic: cloneWith(docInbox, { triage: { archived: true, snoozedUntil: null, markedUnread: true } }),
      m2Op: { op: "object.patch", entityType: "document", entityId: seeded.docInbox.id, expectedVersion: seeded.docInbox.version, patch: { pinned: true } },
      m2Optimistic: cloneWith(docInbox, { triage: { archived: true, snoozedUntil: null, markedUnread: true }, pinned: true }),
      conflictData: { ...docInbox.data, triage: { archived: false, snoozedUntil: null, markedUnread: false }, version: seeded.docInbox.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "triage",
      confirmedValue: docInbox.data.triage,
      conflictValue: { archived: false, snoozedUntil: null, markedUnread: false },
      m2FieldToCheck: "pinned",
      m2Value: true,
      lateAckEntity: { ...docInbox.data, title: "M1 Ack Inbox", version: seeded.docInbox.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "outline_node",
      entityType: "outline_node",
      entityId: seeded.node.id,
      settleType: "document",
      settleId: seeded.docOutline.id,
      confirmed: node,
      newCreateId: newIds.node,
      newCreateOp: { op: "outline.batch", entityId: seeded.docOutline.id, operations: [{ op: "create", id: newIds.node, parentNodeId: null, orderKey: "a1", contentMarkdown: "Ghost Node" }] },
      newCreateOptimistic: cloneWith(node, { contentMarkdown: "Ghost Node", contentText: "Ghost Node", orderKey: "a1" }, newIds.node),
      m1Op: { op: "outline.batch", entityId: seeded.docOutline.id, operations: [{ op: "update", nodeId: seeded.node.id, contentMarkdown: "Bad Node Edit" }] },
      m1Optimistic: cloneWith(node, { contentMarkdown: "Bad Node Edit", contentText: "Bad Node Edit" }),
      m2Op: { op: "outline.batch", entityId: seeded.docOutline.id, operations: [{ op: "update", nodeId: seeded.node.id, checked: true }] },
      m2Optimistic: cloneWith(node, { contentMarkdown: "Bad Node Edit", contentText: "Bad Node Edit", checked: true }),
      conflictData: { ...serverOutlineNode },
      outlineDocId: seeded.docOutline.id,
      outlineServerNode: serverOutlineNode,
      fieldToCheck: "contentMarkdown",
      confirmedValue: node.data.contentMarkdown,
      conflictValue: "Server node conflict",
      m2FieldToCheck: "checked",
      m2Value: true,
      lateAckEntity: { ...serverOutlineNode, contentMarkdown: "M1 Ack Node", contentText: "M1 Ack Node" },
    },
    {
      className: "entity_comment",
      entityType: "entity_comment",
      entityId: seeded.comment.id,
      settleType: "entity_comment",
      settleId: seeded.comment.id,
      confirmed: comment,
      newCreateId: newIds.comment,
      newCreateOp: { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: newIds.comment, targetType: "document", targetId: seeded.docMain.id, spaceId: seeded.space.id, input: { targetType: "document", targetId: seeded.docMain.id, anchorKind: "entity", bodyMarkdown: "Ghost Comment" } },
      newCreateOptimistic: cloneWith(comment, { bodyMarkdown: "Ghost Comment" }, newIds.comment),
      m1Op: { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: seeded.comment.id, expectedVersion: seeded.comment.version, patch: { bodyMarkdown: "Bad Comment Edit" } },
      m1Optimistic: cloneWith(comment, { bodyMarkdown: "Bad Comment Edit" }),
      m2Op: { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: seeded.comment.id, expectedVersion: seeded.comment.version, patch: { status: "resolved" } },
      m2Optimistic: cloneWith(comment, { bodyMarkdown: "Bad Comment Edit", status: "resolved", resolvedAt: OPT_ISO }),
      conflictData: { ...comment.data, bodyMarkdown: "Server Conflict Comment", version: seeded.comment.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "bodyMarkdown",
      confirmedValue: comment.data.bodyMarkdown,
      conflictValue: "Server Conflict Comment",
      m2FieldToCheck: "status",
      m2Value: "resolved",
      lateAckEntity: { ...comment.data, bodyMarkdown: "M1 Ack Comment", version: seeded.comment.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "entity_link",
      entityType: "entity_link",
      entityId: seeded.link.id,
      settleType: "entity_link",
      settleId: seeded.link.id,
      confirmed: link,
      newCreateId: newIds.link,
      newCreateOp: { op: "relation.mutate", relation: "entity_link", action: "create", entityId: newIds.link, input: { srcType: "document", srcId: seeded.docMain.id, dstType: "document", dstId: seeded.docUnrelated.id, relationKind: "relates_to" } },
      newCreateOptimistic: cloneWith(link, {}, newIds.link),
      m1Op: { op: "relation.mutate", relation: "entity_link", action: "update", entityId: seeded.link.id, expectedVersion: seeded.link.version, patch: { relationKind: "blocks" } },
      m1Optimistic: cloneWith(link, { relationKind: "blocks" }),
      m2Op: { op: "relation.mutate", relation: "entity_link", action: "update", entityId: seeded.link.id, expectedVersion: seeded.link.version, patch: { reanchorStatus: "orphaned" } },
      m2Optimistic: cloneWith(link, { relationKind: "blocks", reanchorStatus: "orphaned" }),
      conflictData: { ...link.data, relationKind: "references", version: seeded.link.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "relationKind",
      confirmedValue: link.data.relationKind,
      conflictValue: "references",
      m2FieldToCheck: "reanchorStatus",
      m2Value: "orphaned",
      lateAckEntity: { ...link.data, relationKind: "references", version: seeded.link.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "entity_property_schema",
      entityType: "entity_property_schema",
      entityId: seeded.schema.id,
      settleType: "entity_property_schema",
      settleId: seeded.schema.id,
      confirmed: schema,
      newCreateId: newIds.schema,
      newCreateOp: { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: newIds.schema, entityType: "task", scopeType: "space", scopeId: seeded.space.id, fields: badField },
      newCreateOptimistic: cloneWith(schema, { entityType: "task", fields: badField }, newIds.schema),
      m1Op: { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: seeded.schema.id, entityType: "document", scopeType: "space", scopeId: seeded.space.id, fields: badField },
      m1Optimistic: cloneWith(schema, { fields: badField }),
      m2Op: { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: seeded.schema.id, entityType: "document", scopeType: "space", scopeId: seeded.space.id, fields: validField },
      m2Optimistic: cloneWith(schema, { fields: validField }),
      conflictData: { ...schema.data, fields: srvField, schemaVersion: seeded.schema.schemaVersion + 1, updatedAt: SRV_ISO },
      fieldToCheck: "fields",
      confirmedValue: schema.data.fields,
      conflictValue: srvField,
      m2FieldToCheck: "fields",
      m2Value: validField,
      lateAckEntity: { ...schema.data, schemaVersion: seeded.schema.schemaVersion + 1, updatedAt: SRV_ISO },
    },
    {
      className: "space",
      entityType: "space",
      entityId: seeded.space.id,
      settleType: "space",
      settleId: seeded.space.id,
      confirmed: space,
      newCreateId: newIds.space,
      newCreateOp: { op: "object.upsert", entityType: "space", entityId: newIds.space, payload: { name: "Ghost Space", slug: "ghost-r3-space" } },
      newCreateOptimistic: cloneWith(space, { name: "Ghost Space", slug: "ghost-r3-space" }, newIds.space, newIds.space),
      m1Op: { op: "object.upsert", entityType: "space", entityId: seeded.space.id, payload: { name: "Bad Space Edit" } },
      m1Optimistic: cloneWith(space, { name: "Bad Space Edit" }),
      m2Op: { op: "object.upsert", entityType: "space", entityId: seeded.space.id, payload: { color: "rose" } },
      m2Optimistic: cloneWith(space, { name: "Bad Space Edit", color: "rose" }),
      conflictData: { ...space.data, name: "Server Conflict Space", updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: space.data.name,
      conflictValue: "Server Conflict Space",
      m2FieldToCheck: "color",
      m2Value: "rose",
      lateAckEntity: { ...space.data, name: "M1 Ack Space", updatedAt: SRV_ISO },
    },
    {
      className: "project",
      entityType: "project",
      entityId: seeded.project.id,
      settleType: "project",
      settleId: seeded.project.id,
      confirmed: project,
      newCreateId: newIds.project,
      newCreateOp: { op: "object.upsert", entityType: "project", entityId: newIds.project, payload: { spaceId: seeded.space.id, name: "Ghost Project" } },
      newCreateOptimistic: cloneWith(project, { name: "Ghost Project" }, newIds.project),
      m1Op: { op: "object.patch", entityType: "project", entityId: seeded.project.id, expectedVersion: seeded.project.version, patch: { name: "Bad Project Edit" } },
      m1Optimistic: cloneWith(project, { name: "Bad Project Edit" }),
      m2Op: { op: "object.patch", entityType: "project", entityId: seeded.project.id, expectedVersion: seeded.project.version, patch: { status: "in_progress" } },
      m2Optimistic: cloneWith(project, { name: "Bad Project Edit", status: "in_progress" }),
      conflictData: { ...project.data, name: "Server Conflict Project", version: seeded.project.version + 1, updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: project.data.name,
      conflictValue: "Server Conflict Project",
      m2FieldToCheck: "status",
      m2Value: "in_progress",
      lateAckEntity: { ...project.data, name: "M1 Ack Project", version: seeded.project.version + 1, updatedAt: SRV_ISO },
    },
    {
      className: "workflow_state",
      entityType: "workflow_state",
      entityId: seeded.wf.id,
      settleType: "workflow_state",
      settleId: seeded.wf.id,
      confirmed: wf,
      newCreateId: newIds.wf,
      newCreateOp: { op: "object.upsert", entityType: "workflow_state", entityId: newIds.wf, payload: { scopeType: "workspace", name: "Ghost State", category: "started" } },
      newCreateOptimistic: cloneWith(wf, { name: "Ghost State", category: "started" }, newIds.wf),
      m1Op: { op: "object.upsert", entityType: "workflow_state", entityId: seeded.wf.id, payload: { name: "Bad State Edit" } },
      m1Optimistic: cloneWith(wf, { name: "Bad State Edit" }),
      m2Op: { op: "object.upsert", entityType: "workflow_state", entityId: seeded.wf.id, payload: { color: "emerald" } },
      m2Optimistic: cloneWith(wf, { name: "Bad State Edit", color: "emerald" }),
      conflictData: { ...wf.data, name: "Server Conflict State", updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: wf.data.name,
      conflictValue: "Server Conflict State",
      m2FieldToCheck: "color",
      m2Value: "emerald",
      lateAckEntity: { ...wf.data, name: "M1 Ack State", updatedAt: SRV_ISO },
    },
    {
      className: "saved_view",
      entityType: "saved_view",
      entityId: seeded.view.id,
      settleType: "saved_view",
      settleId: seeded.view.id,
      confirmed: view,
      newCreateId: newIds.view,
      newCreateOp: { op: "object.upsert", entityType: "saved_view", entityId: newIds.view, payload: { name: "Ghost View", targetEntityType: "document", filter: {}, displayMode: "grid" } },
      newCreateOptimistic: cloneWith(view, { name: "Ghost View", displayMode: "grid" }, newIds.view),
      m1Op: { op: "object.upsert", entityType: "saved_view", entityId: seeded.view.id, payload: { name: "Bad View Edit" } },
      m1Optimistic: cloneWith(view, { name: "Bad View Edit" }),
      m2Op: { op: "object.upsert", entityType: "saved_view", entityId: seeded.view.id, payload: { displayMode: "board" } },
      m2Optimistic: cloneWith(view, { name: "Bad View Edit", displayMode: "board" }),
      conflictData: { ...view.data, name: "Server Conflict View", updatedAt: SRV_ISO },
      fieldToCheck: "name",
      confirmedValue: view.data.name,
      conflictValue: "Server Conflict View",
      m2FieldToCheck: "displayMode",
      m2Value: "board",
      lateAckEntity: { ...view.data, name: "M1 Ack View", updatedAt: SRV_ISO },
    },
  ];
  return { cases, unrelatedConfirmed };
}

function makeControlledTransport(
  base: SyncTransport,
  onPush: (req: SyncPushRequest) => Promise<SyncPushResponse>,
): SyncTransport {
  return {
    ...base,
    push: onPush,
    checksums: () => Promise.resolve({ syncEpoch: "ep_probe_r3", serverCurrentSeq: 0, stale: false, buckets: [] }),
  };
}

async function runRejectCheck(
  dbPath: string,
  baseTransport: SyncTransport,
  seedCases: readonly ProbeEntityCase[],
  bootstrapMeta: NonNullable<Awaited<ReturnType<ReturnType<typeof createSqliteSyncAdapters>["replica"]["getMeta"]>>>,
): Promise<boolean> {
  let rejectAll = true;
  let rejectedId = "";
  const { engine, adapters, closeDb } = openPersistedEngine(
    dbPath,
    "ns_r3_reject",
    makeControlledTransport(baseTransport, (req) =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: bootstrapMeta.workspaceSchemaVersion ?? 1,
        syncEpoch: bootstrapMeta.syncEpoch === null ? "ep_r3" : bootstrapMeta.syncEpoch,
        serverCurrentSeq: bootstrapMeta.lastSeq + 10,
        results: req.mutations.map((m) =>
          rejectAll || m.mutationId === rejectedId
            ? { mutationId: m.mutationId, status: "rejected" as const, errorCode: "FORBIDDEN", errorMessage: "denied" }
            : { mutationId: m.mutationId, status: "applied" as const, newVersion: 2, syncSeq: bootstrapMeta.lastSeq + 10 },
        ),
      }),
    ),
  );
  await engine.start();
  try {
    await adapters.replica.putMeta({ ...bootstrapMeta, lastChecksumAt: Date.now() });
    await adapters.replica.applyEntriesMonotonic(seedCases.map((c) => c.confirmed));
    for (const c of seedCases) {
      await engine.enqueueMutationWithProjection({ op: c.newCreateOp, projection: { puts: [c.newCreateOptimistic] } });
    }
    await engine.syncNow();
    for (const c of seedCases) {
      if ((await adapters.replica.getEntity(c.entityType, c.newCreateId)) !== null) return false;
    }

    rejectAll = false;
    for (const c of seedCases) {
      const { record: m1 } = await engine.enqueueMutationWithProjection({ op: c.m1Op, projection: { puts: [c.m1Optimistic] } });
      await adapters.outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: m2 } = await engine.enqueueMutationWithProjection({ op: c.m2Op, projection: { puts: [c.m2Optimistic] } });
      rejectedId = m1.mutationId;
      await adapters.outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await adapters.outbox.updateMutation(m2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await engine.syncNow();
      const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
      if (!after) return false;
      if (c.className !== "entity_property_schema" && !valuesEqual(after.data[c.fieldToCheck], c.confirmedValue)) return false;
      if (!valuesEqual(after.data[c.m2FieldToCheck], c.m2Value)) return false;
      await adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(m2.mutationId));
      await adapters.replica.applyEntriesMonotonic([{ ...c.confirmed, syncSeq: 0 }]);
    }
    return true;
  } finally {
    await engine.stop();
    closeDb();
  }
}

async function runConflictCheck(
  dbPath: string,
  baseTransport: SyncTransport,
  cases: readonly ProbeEntityCase[],
  unrelated: StoredSyncEntity<Record<string, unknown>>,
  bootstrapMeta: NonNullable<Awaited<ReturnType<ReturnType<typeof createSqliteSyncAdapters>["replica"]["getMeta"]>>>,
): Promise<boolean> {
  const byId = new Map(cases.map((c) => [c.entityId, c]));
  const seq = bootstrapMeta.lastSeq + 20;
  const { engine, adapters, closeDb } = openPersistedEngine(
    dbPath,
    "ns_r3_conflict",
    makeControlledTransport(baseTransport, (req) =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: bootstrapMeta.workspaceSchemaVersion ?? 1,
        syncEpoch: bootstrapMeta.syncEpoch === null ? "ep_r3" : bootstrapMeta.syncEpoch,
        serverCurrentSeq: seq,
        results: req.mutations.map((m) => {
          if (m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
            const nodeCase = cases.find((c) => c.className === "outline_node");
            if (!nodeCase?.outlineServerNode || !nodeCase.outlineDocId) {
              return { mutationId: m.mutationId, status: "applied" as const, newVersion: 2, syncSeq: seq };
            }
            return {
              mutationId: m.mutationId,
              status: "conflict" as const,
              entityType: "document" as const,
              entityId: asDocumentId(nodeCase.outlineDocId),
              syncSeq: seq,
              conflict: {
                reason: "outline_node_conflict",
                baseVersion: 1,
                serverVersion: 1,
                ancestorMarkdown: null,
                serverMarkdown: nodeCase.outlineServerNode.contentMarkdown,
                localMarkdown: "Bad Node Edit",
                serverUpdatedAt: SRV_ISO,
                outline: {
                  documentId: asDocumentId(nodeCase.outlineDocId),
                  nodeId: nodeCase.outlineServerNode.id,
                  kind: "field_diverged" as const,
                  fields: [
                    {
                      field: "contentMarkdown" as const,
                      baseValue: nodeCase.confirmedValue,
                      serverValue: nodeCase.outlineServerNode.contentMarkdown,
                      localValue: "Bad Node Edit",
                    },
                  ],
                  baseVersion: 1,
                  serverVersion: 1,
                  serverUpdatedAt: SRV_ISO,
                  serverNode: nodeCase.outlineServerNode,
                  baseContentMarkdown: typeof nodeCase.confirmedValue === "string" ? nodeCase.confirmedValue : "",
                  localContentMarkdown: "Bad Node Edit",
                  serverContentMarkdown: nodeCase.outlineServerNode.contentMarkdown,
                },
              },
            };
          }
          const matched = byId.get(opTargetEntityId(m.op));
          if (!matched) return { mutationId: m.mutationId, status: "applied" as const, newVersion: 2, syncSeq: seq };
          return {
            mutationId: m.mutationId,
            status: "conflict" as const,
            entityType: matched.entityType,
            entityId: matched.entityId,
            syncSeq: seq,
            entity: matched.conflictData,
            conflict: { reason: "VERSION_CONFLICT", baseVersion: 1, serverVersion: 2, ancestorMarkdown: null, serverMarkdown: "s", localMarkdown: "l", serverUpdatedAt: SRV_ISO },
          };
        }),
      }),
    ),
  );
  await engine.start();
  try {
    await adapters.replica.putMeta({ ...bootstrapMeta, lastChecksumAt: Date.now() });
    await adapters.replica.applyEntriesMonotonic([...cases.map((c) => c.confirmed), unrelated]);
    const unrelatedEdit = cloneWith(unrelated, { title: "Unrelated Safe Edit" });
    const { record: uRec } = await engine.enqueueMutationWithProjection({
      op: { op: "object.patch", entityType: "document", entityId: asDocumentId(unrelated.entityId), expectedVersion: typeof unrelated.version === "number" ? unrelated.version : 1, patch: { title: "Unrelated Safe Edit" } },
      projection: { puts: [unrelatedEdit] },
    });
    await adapters.outbox.updateMutation(uRec.mutationId, (r) => ({ ...r, nextRetryAt: Date.now() + 60_000 }));
    const mutIds = new Map<string, string>();
    for (const c of cases) {
      const { record } = await engine.enqueueMutationWithProjection({ op: c.m1Op, projection: { puts: [c.m1Optimistic] } });
      mutIds.set(c.className, record.mutationId);
    }
    await engine.syncNow();
    for (const c of cases) {
      const after = await adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
      if (!after || !valuesEqual(after.data[c.fieldToCheck], c.conflictValue)) return false;
      const settlement = await engine.getMutationSettlement({ entityType: c.settleType, entityId: c.settleId, mutationId: mutIds.get(c.className) === undefined ? "" : String(mutIds.get(c.className)) });
      if (settlement.status !== "conflict") return false;
    }
    const unrelatedAfter = await adapters.replica.getEntity<Record<string, unknown>>("document", unrelated.entityId);
    return unrelatedAfter?.data.title === "Unrelated Safe Edit";
  } finally {
    await engine.stop();
    closeDb();
  }
}

async function runDiscardRestartAndLateAckChecks(
  probeDir: string,
  baseTransport: SyncTransport,
  cases: readonly ProbeEntityCase[],
  bootstrapMeta: NonNullable<Awaited<ReturnType<ReturnType<typeof createSqliteSyncAdapters>["replica"]["getMeta"]>>>,
): Promise<{
  readonly discardClearsGhostProjections: boolean;
  readonly restartPreservesExactProjection: boolean;
  readonly lateAckNeverClobbersNewerEdit: boolean;
}> {
  let discardOk = true;
  const offlineTransport = makeControlledTransport(baseTransport, () => Promise.reject(new Error("offline")));
  const discardDb = join(probeDir, "discard.sqlite");
  const d = openPersistedEngine(discardDb, "ns_r3_discard", offlineTransport);
  await d.engine.start();
  try {
    await d.adapters.replica.putMeta({ ...bootstrapMeta, lastChecksumAt: Date.now() });
    await d.adapters.replica.applyEntriesMonotonic(cases.map((c) => c.confirmed));
    for (const c of cases) {
      const { record: m1 } = await d.engine.enqueueMutationWithProjection({ op: c.m1Op, projection: { puts: [c.m1Optimistic] } });
      await d.adapters.outbox.runAtomicOutboxTx(async (tx) => {
        await tx.deleteMutation(m1.mutationId);
        await tx.putDeadLetter({ mutationId: m1.mutationId, clientId: m1.clientId, clientSeq: m1.clientSeq, partitionKey: m1.partitionKey, dependsOn: [], op: m1.op, errorCode: "VALIDATION_ERROR", errorMessage: "invalid", failedAt: OPT_ISO, retryable: false });
      });
      await d.engine.discardDeadLetter(m1.mutationId);
      const after = await d.adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
      if (!after || !valuesEqual(after.data[c.fieldToCheck], c.confirmedValue)) discardOk = false;
    }
    const docCase = cases[0];
    if (!docCase) discardOk = false;
    else {
      const { record: bm1 } = await d.engine.enqueueMutationWithProjection({ op: docCase.m1Op, projection: { puts: [docCase.m1Optimistic] } });
      await d.adapters.outbox.updateMutation(bm1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: bm2 } = await d.engine.enqueueMutationWithProjection({ op: docCase.m2Op, projection: { puts: [docCase.m2Optimistic] } });
      await d.adapters.outbox.updateMutation(bm1.mutationId, (r) => ({ ...r, status: "blocked_by_dependency", lastErrorCode: "DEPENDENCY_DEAD_LETTERED" }));
      await d.adapters.outbox.updateMutation(bm2.mutationId, (r) => ({ ...r, dependsOn: [bm1.mutationId], status: "blocked_by_dependency", lastErrorCode: "DEPENDENCY_DEAD_LETTERED" }));
      const preview = await d.engine.previewDiscardBlockedMutation(bm1.mutationId);
      await d.engine.discardBlockedMutation(bm1.mutationId, { dependentAction: "keep_detached", expectedAffectedIds: preview.affectedMutationIds });
      const afterDetach = await d.adapters.replica.getEntity<Record<string, unknown>>(docCase.entityType, docCase.entityId);
      if (!afterDetach || !valuesEqual(afterDetach.data[docCase.fieldToCheck], docCase.confirmedValue) || afterDetach.data.pinned !== true) discardOk = false;
      await d.adapters.outbox.updateMutation(bm2.mutationId, (r) => ({ ...r, status: "blocked_by_dependency", lastErrorCode: "DEPENDENCY_DEAD_LETTERED" }));
      await d.engine.discardBlockedMutation(bm2.mutationId);
      const afterDrop = await d.adapters.replica.getEntity<Record<string, unknown>>(docCase.entityType, docCase.entityId);
      if (!afterDrop || afterDrop.data.pinned !== false) discardOk = false;
    }
  } finally {
    await d.engine.stop();
    d.closeDb();
  }

  let restartOk = false;
  const restartDb = join(probeDir, "restart.sqlite");
  const docC = cases[0];
  const trashC = cases[1];
  const taskC = cases[2];
  const viewC = cases[11];
  if (docC && trashC && taskC && viewC) {
    const first = openPersistedEngine(restartDb, "ns_r3_restart", offlineTransport);
    await first.engine.start();
    await first.adapters.replica.putMeta({ ...bootstrapMeta, lastChecksumAt: Date.now() });
    await first.adapters.replica.applyEntriesMonotonic([docC.confirmed, trashC.confirmed, taskC.confirmed, viewC.confirmed]);
    const { record: pDoc } = await first.engine.enqueueMutationWithProjection({ op: docC.m1Op, projection: { puts: [docC.m1Optimistic] } });
    const { record: dTrash } = await first.engine.enqueueMutationWithProjection({ op: trashC.m1Op, projection: { puts: [trashC.m1Optimistic] } });
    await first.adapters.outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation(dTrash.mutationId);
      await tx.putDeadLetter({ mutationId: dTrash.mutationId, clientId: dTrash.clientId, clientSeq: dTrash.clientSeq, partitionKey: dTrash.partitionKey, dependsOn: [], op: dTrash.op, errorCode: "FORBIDDEN", errorMessage: "denied", failedAt: OPT_ISO, retryable: false });
    });
    const { record: xTask } = await first.engine.enqueueMutationWithProjection({ op: taskC.m1Op, projection: { puts: [taskC.m1Optimistic] } });
    await first.adapters.outbox.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation(xTask.mutationId);
      await tx.putDeadLetter({ mutationId: xTask.mutationId, clientId: xTask.clientId, clientSeq: xTask.clientSeq, partitionKey: xTask.partitionKey, dependsOn: [], op: xTask.op, errorCode: "VALIDATION_ERROR", errorMessage: "bad", failedAt: OPT_ISO, retryable: false });
    });
    await first.engine.discardDeadLetter(xTask.mutationId);
    const { record: cView } = await first.engine.enqueueMutationWithProjection({ op: viewC.m1Op, projection: { puts: [viewC.m1Optimistic] } });
    await first.adapters.outbox.updateMutation(cView.mutationId, (r) => ({
      ...r,
      status: "conflict",
      conflictDetail: { entityId: asDocumentId(viewC.entityId), serverVersion: 2, serverContentMarkdown: "", localContentMarkdown: "", baseVersion: 1, reason: "VERSION_CONFLICT", detectedAt: SRV_ISO, serverEntity: viewC.conflictData },
    }));
    await first.engine.stop();
    first.closeDb();

    const second = openPersistedEngine(restartDb, "ns_r3_restart", offlineTransport);
    await second.engine.start();
    try {
      const taskAfter = await second.adapters.replica.getEntity<Record<string, unknown>>("task", taskC.entityId);
      const taskSettle = await second.engine.getMutationSettlement({ entityType: "task", entityId: taskC.entityId, mutationId: xTask.mutationId });
      await second.adapters.outbox.runAtomicOutboxTx(async (tx) => {
        await tx.deleteMutation(pDoc.mutationId);
        await tx.putDeadLetter({ mutationId: pDoc.mutationId, clientId: pDoc.clientId, clientSeq: pDoc.clientSeq, partitionKey: pDoc.partitionKey, dependsOn: [], op: pDoc.op, errorCode: "FORBIDDEN", errorMessage: "denied", failedAt: SRV_ISO, retryable: false });
      });
      await second.engine.discardDeadLetter(pDoc.mutationId);
      await second.engine.discardDeadLetter(dTrash.mutationId);
      const docAfter = await second.adapters.replica.getEntity<Record<string, unknown>>("document", docC.entityId);
      const trashAfter = await second.adapters.replica.getEntity<Record<string, unknown>>("document", trashC.entityId);
      const viewSettle = await second.engine.getMutationSettlement({ entityType: "saved_view", entityId: viewC.entityId, mutationId: cView.mutationId });
      restartOk =
        valuesEqual(taskAfter?.data.title, taskC.confirmedValue) &&
        taskSettle.status === "discarded" &&
        valuesEqual(docAfter?.data.title, docC.confirmedValue) &&
        trashAfter?.data.trashedAt === null &&
        viewSettle.status === "conflict";
    } finally {
      await second.engine.stop();
      second.closeDb();
    }
  }

  let lateAckOk = true;
  let activeCase: ProbeEntityCase | null = null;
  const lateSeq = bootstrapMeta.lastSeq + 40;
  const lateDb = join(probeDir, "late-ack.sqlite");
  const late = openPersistedEngine(
    lateDb,
    "ns_r3_late_ack",
    makeControlledTransport(baseTransport, (req) =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: bootstrapMeta.workspaceSchemaVersion ?? 1,
        syncEpoch: bootstrapMeta.syncEpoch === null ? "ep_r3" : bootstrapMeta.syncEpoch,
        serverCurrentSeq: lateSeq,
        results: req.mutations.map((m) => {
          if (!activeCase) throw new Error("missing activeCase");
          if (activeCase.className === "outline_node" && activeCase.outlineDocId) {
            return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: asDocumentId(activeCase.outlineDocId), newVersion: 2, syncSeq: lateSeq };
          }
          return { mutationId: m.mutationId, status: "applied" as const, entityType: activeCase.entityType, entityId: activeCase.entityId, newVersion: 2, syncSeq: lateSeq, entity: activeCase.lateAckEntity };
        }),
      }),
    ),
  );
  await late.engine.start();
  try {
    await late.adapters.replica.putMeta({ ...bootstrapMeta, lastChecksumAt: Date.now() });
    for (const c of cases) {
      activeCase = c;
      await late.adapters.replica.applyEntriesMonotonic([{ ...c.confirmed, syncSeq: 0 }]);
      const { record: m1 } = await late.engine.enqueueMutationWithProjection({ op: c.m1Op, projection: { puts: [c.m1Optimistic] } });
      await late.adapters.outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: m2 } = await late.engine.enqueueMutationWithProjection({ op: c.m2Op, projection: { puts: [c.m2Optimistic] } });
      await late.adapters.outbox.updateMutation(m1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await late.adapters.outbox.updateMutation(m2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await late.engine.syncNow();
      const after = await late.adapters.replica.getEntity<Record<string, unknown>>(c.entityType, c.entityId);
      const m1Settle = await late.engine.getMutationSettlement({ entityType: c.settleType, entityId: c.settleId, mutationId: m1.mutationId });
      const m2Settle = await late.engine.getMutationSettlement({ entityType: c.settleType, entityId: c.settleId, mutationId: m2.mutationId });
      if (!after || !valuesEqual(after.data[c.m2FieldToCheck], c.m2Value) || m1Settle.status !== "applied" || m2Settle.status !== "saved_locally") {
        lateAckOk = false;
      }
      if (c.className === "outline_node" && after?.data.contentMarkdown !== "Bad Node Edit") {
        lateAckOk = false;
      }
      await late.adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(m2.mutationId));
    }
    const outlineCase = cases.find((c) => c.className === "outline_node");
    if (outlineCase?.outlineDocId) {
      const dailyDate = "2026-12-20";
      const dailyNodeId = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69R3D01");
      const dailyDocId = asDocumentId(outlineCase.outlineDocId);
      const dailyBase = {
        ...outlineCase.confirmed,
        key: `outline_node:${dailyNodeId}`,
        entityId: dailyNodeId,
        syncSeq: 0,
        data: {
          ...outlineCase.confirmed.data,
          id: dailyNodeId,
          documentId: dailyDocId,
          contentMarkdown: "Daily M1 Node",
          contentText: "Daily M1 Node",
          checked: false,
        },
      };
      activeCase = outlineCase;
      const { record: dm1 } = await late.engine.enqueueMutationWithProjection({
        op: {
          op: "daily.append",
          entityId: dailyDocId,
          date: dailyDate,
          nodeId: dailyNodeId,
          input: { contentMarkdown: "Daily M1 Node", orderKey: "a9" },
        },
        projection: { puts: [dailyBase] },
      });
      await late.adapters.outbox.updateMutation(dm1.mutationId, (r) => ({ ...r, status: "in_flight" }));
      const { record: dm2 } = await late.engine.enqueueMutationWithProjection({
        op: {
          op: "outline.batch",
          entityId: dailyDocId,
          operations: [{ op: "update", nodeId: dailyNodeId, checked: true }],
        },
        projection: { puts: [{ ...dailyBase, data: { ...dailyBase.data, checked: true } }] },
      });
      await late.adapters.outbox.updateMutation(dm1.mutationId, (r) => ({ ...r, status: "pending", nextRetryAt: 0 }));
      await late.adapters.outbox.updateMutation(dm2.mutationId, (r) => ({ ...r, dependsOn: [], derivedFromMutationId: null, nextRetryAt: Date.now() + 60_000 }));
      await late.engine.syncNow();
      const afterDaily = await late.adapters.replica.getEntity<Record<string, unknown>>("outline_node", dailyNodeId);
      if (!afterDaily || afterDaily.data.contentMarkdown !== "Daily M1 Node" || afterDaily.data.checked !== true) {
        lateAckOk = false;
      }
      await late.adapters.outbox.runAtomicOutboxTx((tx) => tx.deleteMutation(dm2.mutationId));
    }
  } finally {
    await late.engine.stop();
    late.closeDb();
  }

  return {
    discardClearsGhostProjections: discardOk,
    restartPreservesExactProjection: restartOk,
    lateAckNeverClobbersNewerEdit: lateAckOk,
  };
}

export async function verifyProjectionParityR3(owner: InkadeClient, dir: string) {
  const probeDir = join(dir, "r3-sqlite-probe");
  mkdirSync(probeDir, { recursive: true, mode: 0o700 });
  try {
    const seeded = await seedTwelveServerEntities(owner);
    const baseTransport = createSdkSyncTransport(owner);
    let deltaNotifications = 0;
    const bootDb = join(probeDir, "bootstrap.sqlite");
    const boot = openPersistedEngine(bootDb, "ns_r3_boot", baseTransport);
    const unsubscribe = boot.engine.subscribeReplicaDelta(() => {
      deltaNotifications += 1;
    });
    await boot.engine.start();
    await boot.engine.syncNow();
    let cases: readonly ProbeEntityCase[] = [];
    let unrelatedConfirmed: StoredSyncEntity<Record<string, unknown>> | null = null;
    let bootstrapMeta: Awaited<ReturnType<typeof boot.adapters.replica.getMeta>> = null;
    try {
      const loaded = await readConfirmedCases(boot.adapters, seeded);
      cases = loaded.cases;
      unrelatedConfirmed = loaded.unrelatedConfirmed;
      bootstrapMeta = await boot.adapters.replica.getMeta();
    } finally {
      unsubscribe();
      await boot.engine.stop();
      boot.closeDb();
    }
    if (!bootstrapMeta || !unrelatedConfirmed || cases.length !== 12) {
      throw new Error("R3 bootstrap failed to capture all 12 entity classes");
    }
    const allTwelveEntityClassesCovered = new Set(cases.map((c) => c.className)).size === 12 && deltaNotifications > 0;
    const rejectRollbackAndReplayM2 = await runRejectCheck(join(probeDir, "reject.sqlite"), baseTransport, cases, bootstrapMeta);
    const conflictProjectionMatchesAuthoritative = await runConflictCheck(join(probeDir, "conflict.sqlite"), baseTransport, cases, unrelatedConfirmed, bootstrapMeta);
    const tail = await runDiscardRestartAndLateAckChecks(probeDir, baseTransport, cases, bootstrapMeta);
    return {
      control: true,
      surface: "http + sqlite-sync-engine + sdk-replica",
      checks: {
        allTwelveEntityClassesCovered,
        rejectRollbackAndReplayM2,
        conflictProjectionMatchesAuthoritative,
        ...tail,
      },
    };
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
  }
}
