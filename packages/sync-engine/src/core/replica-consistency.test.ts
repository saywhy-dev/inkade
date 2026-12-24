import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asFocusSessionId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asTaskReminderId,
  asWorkflowStateId,
  SYNC_ENTITY_TYPES,
  type SyncEntityType,
} from "@inkade/core";
import type { LocalReplicaStore, SqliteExecutor, StoredSyncEntity } from "../types/index.ts";
import { initializeSqliteSyncSchema, SqliteReplicaStore } from "../sqlite-adapter.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { resolveScopeRootForRecord } from "./rebase-replica.ts";
import {
  buildCascadeCandidateFilters,
  collectCascadeDeleteKeys,
  isReplicaEntrySupersededByPullWatermark,
  resolveAppliedReplicaSyncSeq,
  resolveCascadeDeleteKeysWithLoader,
  shouldApplyIncomingReplicaEntity,
  type CascadeCandidateFilter,
} from "./replica-consistency.ts";

interface StoreBundle {
  readonly name: string;
  readonly store: LocalReplicaStore;
  close(): Promise<void>;
}

const openBundles: StoreBundle[] = [];

function makeEntity(
  entityType: SyncEntityType,
  entityId: string,
  syncSeq: number,
  version: number | null,
  data: Record<string, unknown> = {},
  scopeRootType: SyncEntityType | null = null,
  scopeRootId: string | null = null,
  spaceId: string | null = null,
): StoredSyncEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: spaceId as never,
    scopeRootType,
    scopeRootId,
    syncSeq,
    version,
    updatedAt: "2026-01-01T00:00:00.000Z",
    data,
  };
}

function createBunSqliteExecutor(db: Database): SqliteExecutor {
  const executor: SqliteExecutor = {
    exec(sql) {
      db.exec(sql);
    },
    run(sql, params) {
      const stmt = db.query(sql);
      const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
      return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
    },
    get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
    },
    all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
      const stmt = db.query<T, never[]>(sql);
      return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
    },
    async transaction<T>(fn: (tx: SqliteExecutor) => Promise<T> | T): Promise<T> {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(executor);
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return executor;
}

async function createBundles(namespace: string): Promise<StoreBundle[]> {
  const db = new Database(":memory:");
  const executor = createBunSqliteExecutor(db);
  await initializeSqliteSyncSchema(executor);

  const bundles: StoreBundle[] = [
    { name: "Memory", store: new MemoryReplicaStore(namespace), close: () => Promise.resolve() },
    {
      name: "Sqlite",
      store: new SqliteReplicaStore(executor, namespace),
      close: () => {
        db.close();
        return Promise.resolve();
      },
    },
  ];
  openBundles.push(...bundles);
  return bundles;
}

function buildFullGraphEntities(): StoredSyncEntity[] {
  const spcA = asSpaceId("spc_graph_a");
  const spcKeep = asSpaceId("spc_graph_keep");
  const prjA = asProjectId("prj_graph_a");
  const msA = asProjectMilestoneId("ms_graph_a");
  const wsSpc = asWorkflowStateId("wst_graph_spc");
  const wsPrj = asWorkflowStateId("wst_graph_prj");
  const docA = asDocumentId("doc_graph_a");
  const docKeep = asDocumentId("doc_graph_keep");
  const nod1 = asOutlineNodeId("nod_graph_1");
  const nod2 = asOutlineNodeId("nod_graph_2");
  const tskRoot = asTaskId("tsk_graph_root");
  const tskChild = asTaskId("tsk_graph_child");
  const tskGrand = asTaskId("tsk_graph_grand");
  const remA = asTaskReminderId("trem_graph_a");
  const focA = asFocusSessionId("fcs_graph_a");
  const cmtDoc = asEntityCommentId("cmt_graph_doc");
  const cmtReply = asEntityCommentId("cmt_graph_reply");
  const cmtNode = asEntityCommentId("cmt_graph_node");
  const cmtTask = asEntityCommentId("cmt_graph_task");
  const attA = asAttachmentId("att_graph_a");

  return [
    makeEntity("space", spcA, 1, 1, { id: spcA, spaceId: spcA }, "space", spcA, spcA),
    makeEntity("space", spcKeep, 2, 1, { id: spcKeep, spaceId: spcKeep }, "space", spcKeep, spcKeep),
    makeEntity("project", prjA, 3, 1, { id: prjA, spaceId: spcA }, "project", prjA, spcA),
    makeEntity("project_milestone", msA, 4, 1, { id: msA, projectId: prjA }, "project", prjA, null),
    makeEntity(
      "workflow_state",
      wsSpc,
      5,
      1,
      { id: wsSpc, scopeType: "space", scopeId: spcA },
      "space",
      spcA,
      spcA,
    ),
    makeEntity(
      "workflow_state",
      wsPrj,
      6,
      1,
      { id: wsPrj, scopeType: "project", scopeId: prjA },
      "project",
      prjA,
      null,
    ),
    makeEntity("document", docA, 7, 1, { id: docA, spaceId: spcA }, "document", docA, spcA),
    makeEntity("document", docKeep, 8, 1, { id: docKeep, spaceId: spcKeep }, "document", docKeep, spcKeep),
    makeEntity(
      "outline_node",
      nod1,
      9,
      1,
      { id: nod1, documentId: docA, parentNodeId: null },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "outline_node",
      nod2,
      10,
      1,
      { id: nod2, documentId: docA, parentNodeId: nod1 },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "task",
      tskRoot,
      11,
      1,
      { id: tskRoot, spaceId: spcA, projectId: prjA, parentTaskId: null },
      "task",
      tskRoot,
      spcA,
    ),
    makeEntity(
      "task",
      tskChild,
      12,
      1,
      { id: tskChild, spaceId: spcA, parentTaskId: tskRoot },
      "task",
      tskChild,
      spcA,
    ),
    makeEntity(
      "task",
      tskGrand,
      13,
      1,
      { id: tskGrand, spaceId: spcA, parentTaskId: tskChild },
      "task",
      tskGrand,
      spcA,
    ),
    makeEntity("task_reminder", remA, 14, 1, { id: remA, taskId: tskGrand }, "task", tskGrand, null),
    makeEntity("focus_session", focA, 15, 1, { id: focA, taskId: tskChild }, "task", tskChild, null),
    makeEntity(
      "entity_tag",
      asEntityTagId("etg_doc"),
      16,
      1,
      { id: "etg_doc", entityType: "document", entityId: docA, tagKey: "alpha" },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "entity_comment",
      cmtDoc,
      17,
      1,
      { id: cmtDoc, targetType: "document", targetId: docA, parentId: null },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "entity_comment",
      cmtReply,
      18,
      1,
      { id: cmtReply, targetType: "document", targetId: docA, parentId: cmtDoc },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "entity_comment",
      cmtNode,
      19,
      1,
      { id: cmtNode, targetType: "outline_node", targetId: nod2, parentId: null },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "entity_comment",
      cmtTask,
      20,
      1,
      { id: cmtTask, targetType: "task", targetId: tskGrand, parentId: null },
      "task",
      tskGrand,
      null,
    ),
    makeEntity(
      "entity_link",
      asLinkId("lnk_graph_a"),
      21,
      1,
      { id: "lnk_graph_a", srcType: "outline_node", srcId: nod2, dstType: "task", dstId: tskRoot },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "attachment_meta",
      attA,
      22,
      1,
      { id: attA },
      "attachment_meta",
      attA,
      null,
    ),
    makeEntity(
      "object_blob",
      "eatt_graph_a",
      23,
      1,
      { id: "eatt_graph_a", blobId: attA, objectType: "document", objectId: docA },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "document_asset",
      "ast_graph_a",
      24,
      1,
      { id: "ast_graph_a", companionDocumentId: docA, attachmentId: attA },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "document_artifact",
      "art_graph_a",
      25,
      1,
      { id: "art_graph_a", documentId: docA },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "thread_binding",
      "bnd_graph_a",
      26,
      1,
      { id: "bnd_graph_a", targetType: "outline_node", targetId: nod1 },
      "document",
      docA,
      null,
    ),
    makeEntity(
      "entity_property_schema",
      asEntityPropertySchemaId("eps_graph_prj"),
      27,
      1,
      { id: "eps_graph_prj", scopeType: "project", scopeId: prjA },
      "project",
      prjA,
      null,
    ),
    makeEntity(
      "entity_property_schema",
      asEntityPropertySchemaId("eps_graph_spc"),
      28,
      1,
      { id: "eps_graph_spc", scopeType: "space", scopeId: spcA },
      "space",
      spcA,
      spcA,
    ),
  ];
}

async function snapshotCanonicalState(store: LocalReplicaStore): Promise<string> {
  const entities = (await store.listAllEntities())
    .map((e) => ({
      key: e.key,
      entityType: e.entityType,
      entityId: e.entityId,
      spaceId: e.spaceId,
      scopeRootType: e.scopeRootType,
      scopeRootId: e.scopeRootId,
      syncSeq: e.syncSeq,
      version: e.version,
      data: e.data,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const buckets = await store.computeLocalBucketChecksums();
  return JSON.stringify({ entities, buckets });
}

function uniqueNamespace(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

afterEach(async () => {
  while (openBundles.length > 0) {
    const bundle = openBundles.pop();
    await bundle?.close();
  }
});

describe("shared replica consistency core (M3-01a registry-driven)", () => {
  test("Memory and SQLite produce byte-for-byte identical entity sets and checksums for every root cascade", async () => {
    const rootCases: Array<{
      readonly label: string;
      readonly entityType: SyncEntityType;
      readonly entityId: string;
      readonly expectedRemovedKeys: readonly string[];
      readonly expectedKeptKeys: readonly string[];
    }> = [
      {
        label: "space cascade",
        entityType: "space",
        entityId: "spc_graph_a",
        expectedRemovedKeys: [
          "space:spc_graph_a",
          "project:prj_graph_a",
          "project_milestone:ms_graph_a",
          "workflow_state:wst_graph_spc",
          "workflow_state:wst_graph_prj",
          "document:doc_graph_a",
          "outline_node:nod_graph_1",
          "outline_node:nod_graph_2",
          "task:tsk_graph_root",
          "task:tsk_graph_child",
          "task:tsk_graph_grand",
          "task_reminder:trem_graph_a",
          "focus_session:fcs_graph_a",
          "entity_comment:cmt_graph_doc",
          "entity_comment:cmt_graph_reply",
          "document_artifact:art_graph_a",
          "entity_property_schema:eps_graph_prj",
          "entity_property_schema:eps_graph_spc",
        ],
        expectedKeptKeys: ["space:spc_graph_keep", "document:doc_graph_keep", "attachment_meta:att_graph_a"],
      },
      {
        label: "project cascade (keeps tasks)",
        entityType: "project",
        entityId: "prj_graph_a",
        expectedRemovedKeys: [
          "project:prj_graph_a",
          "project_milestone:ms_graph_a",
          "workflow_state:wst_graph_prj",
          "entity_property_schema:eps_graph_prj",
        ],
        expectedKeptKeys: ["space:spc_graph_a", "task:tsk_graph_root", "workflow_state:wst_graph_spc"],
      },
      {
        label: "document cascade",
        entityType: "document",
        entityId: "doc_graph_a",
        expectedRemovedKeys: [
          "document:doc_graph_a",
          "outline_node:nod_graph_1",
          "outline_node:nod_graph_2",
          "entity_tag:etg_doc",
          "entity_comment:cmt_graph_doc",
          "entity_comment:cmt_graph_reply",
          "entity_comment:cmt_graph_node",
          "entity_link:lnk_graph_a",
          "entity_attachment:eatt_graph_a",
          "document_asset:ast_graph_a",
          "document_artifact:art_graph_a",
          "thread_binding:bnd_graph_a",
        ],
        expectedKeptKeys: ["space:spc_graph_a", "task:tsk_graph_root", "attachment_meta:att_graph_a"],
      },
      {
        label: "multi-hop task cascade",
        entityType: "task",
        entityId: "tsk_graph_root",
        expectedRemovedKeys: [
          "task:tsk_graph_root",
          "task:tsk_graph_child",
          "task:tsk_graph_grand",
          "task_reminder:trem_graph_a",
          "focus_session:fcs_graph_a",
          "entity_comment:cmt_graph_task",
        ],
        expectedKeptKeys: ["project:prj_graph_a", "document:doc_graph_a"],
      },
      {
        label: "outline_node subtree + comment/link/binding cascade",
        entityType: "outline_node",
        entityId: "nod_graph_1",
        expectedRemovedKeys: [
          "outline_node:nod_graph_1",
          "outline_node:nod_graph_2",
          "entity_comment:cmt_graph_node",
          "entity_link:lnk_graph_a",
          "thread_binding:bnd_graph_a",
        ],
        expectedKeptKeys: ["document:doc_graph_a", "entity_comment:cmt_graph_doc"],
      },
      {
        label: "entity_comment reply chain cascade",
        entityType: "entity_comment",
        entityId: "cmt_graph_doc",
        expectedRemovedKeys: ["entity_comment:cmt_graph_doc", "entity_comment:cmt_graph_reply"],
        expectedKeptKeys: ["document:doc_graph_a", "entity_comment:cmt_graph_node"],
      },
      {
        label: "attachment_meta multi-hop asset/binding cascade",
        entityType: "attachment_meta",
        entityId: "att_graph_a",
        expectedRemovedKeys: [
          "attachment_meta:att_graph_a",
          "entity_attachment:eatt_graph_a",
          "document_asset:ast_graph_a",
        ],
        expectedKeptKeys: ["document:doc_graph_a", "document_artifact:art_graph_a"],
      },
    ];

    for (const [idx, rootCase] of rootCases.entries()) {
      for (const method of ["tombstone", "deleteByRoot"] as const) {
        const bundles = await createBundles(uniqueNamespace(`parity_${idx}_${method}`));
        const snapshots: string[] = [];
        for (const bundle of bundles) {
          await bundle.store.applyEntriesMonotonic(buildFullGraphEntities());
          if (method === "tombstone") {
            await bundle.store.applyEntriesMonotonic([], [
              { entityType: rootCase.entityType, entityId: rootCase.entityId },
            ]);
          } else {
            await bundle.store.deleteByRoot(rootCase.entityType, rootCase.entityId);
          }
          const keys = new Set((await bundle.store.listAllEntities()).map((e) => e.key));
          for (const removed of rootCase.expectedRemovedKeys) {
            expect(keys.has(removed), `${bundle.name} ${rootCase.label} removed ${removed}`).toBe(false);
          }
          for (const kept of rootCase.expectedKeptKeys) {
            expect(keys.has(kept), `${bundle.name} ${rootCase.label} kept ${kept}`).toBe(true);
          }
          snapshots.push(await snapshotCanonicalState(bundle.store));
        }
        expect(new Set(snapshots).size, `${rootCase.label} (${method}) 2-store parity`).toBe(1);
      }
    }
  });

  test("cascade resolver terminates cleanly on cyclic parentTaskId / parentId graphs and covers candidate filters", () => {
    const cycEntities: StoredSyncEntity[] = [
      makeEntity("task", "tsk_cyc_1", 1, 1, { id: "tsk_cyc_1", parentTaskId: "tsk_cyc_2" }, "task", "tsk_cyc_1", "spc_1"),
      makeEntity("task", "tsk_cyc_2", 2, 1, { id: "tsk_cyc_2", parentTaskId: "tsk_cyc_1" }, "task", "tsk_cyc_2", "spc_1"),
      makeEntity("entity_comment", "cmt_cyc_1", 3, 1, { id: "cmt_cyc_1", parentId: "cmt_cyc_2" }, "document", "doc_1", null),
      makeEntity("entity_comment", "cmt_cyc_2", 4, 1, { id: "cmt_cyc_2", parentId: "cmt_cyc_1" }, "document", "doc_1", null),
      makeEntity("thread_binding", "bnd_nested", 5, 1, { id: "bnd_nested", target: { entityType: "task", entityId: "tsk_cyc_2" } }, "task", "tsk_cyc_2", null),
    ];

    const taskKeys = collectCascadeDeleteKeys({ entityType: "task", entityId: "tsk_cyc_1" }, cycEntities);
    expect([...taskKeys].sort()).toEqual(["task:tsk_cyc_1", "task:tsk_cyc_2", "thread_binding:bnd_nested"]);

    const commentKeys = collectCascadeDeleteKeys(
      { entityType: "entity_comment", entityId: "cmt_cyc_1" },
      cycEntities,
    );
    expect([...commentKeys].sort()).toEqual(["entity_comment:cmt_cyc_1", "entity_comment:cmt_cyc_2"]);

    // Candidate filter invariants for root vs leaf entity types
    expect(buildCascadeCandidateFilters({ entityType: "entity_tag", entityId: "etg_1" })).toEqual([]);
    expect(buildCascadeCandidateFilters({ entityType: "space", entityId: "spc_1" })).toEqual([
      { entityType: "space", entityId: "spc_1" },
      { scopeRootId: "spc_1" },
      { spaceId: "spc_1" },
    ]);
    expect(buildCascadeCandidateFilters({ entityType: "task", entityId: "tsk_1" })).toEqual([
      { entityType: "task", entityId: "tsk_1" },
      { scopeRootId: "tsk_1" },
      { entityType: "task" },
    ]);
    expect(buildCascadeCandidateFilters({ entityType: "document", entityId: "doc_1" })).toEqual([
      { entityType: "document", entityId: "doc_1" },
      { scopeRootId: "doc_1" },
    ]);
    // All 25 SYNC_ENTITY_TYPES have well-defined cascade behavior without throwing
    for (const t of SYNC_ENTITY_TYPES.values) {
      const keys = collectCascadeDeleteKeys({ entityType: t, entityId: "id_any" }, []);
      expect(keys.has(`${t}:id_any`)).toBe(true);
    }

    // Embedded `target` field, flat polymorphic discriminator, and corrupt non-plain-record data
    const polyEntities: StoredSyncEntity[] = [
      makeEntity(
        "entity_comment",
        "cmt_embed_match",
        1,
        1,
        { id: "cmt_embed_match", target: { entityType: "task", entityId: "tsk_poly" } },
        "document",
        "doc_unrelated",
        null,
      ),
      makeEntity(
        "entity_comment",
        "cmt_embed_wrong_type",
        2,
        1,
        { id: "cmt_embed_wrong_type", target: { entityType: "document", entityId: "tsk_poly" } },
        "document",
        "doc_unrelated",
        null,
      ),
      makeEntity(
        "entity_comment",
        "cmt_embed_wrong_id",
        3,
        1,
        { id: "cmt_embed_wrong_id", target: { entityType: "task", entityId: "tsk_other" } },
        "document",
        "doc_unrelated",
        null,
      ),
      makeEntity(
        "entity_link",
        "lnk_flat_wrong_src_type",
        4,
        1,
        { id: "lnk_flat_wrong_src_type", srcType: "document", srcId: "tsk_poly", dstType: "project", dstId: "prj_other" },
        "document",
        "doc_unrelated",
        null,
      ),
      makeEntity(
        "entity_link",
        "lnk_flat_match",
        5,
        1,
        { id: "lnk_flat_match", srcType: "task", srcId: "tsk_poly", dstType: "project", dstId: "prj_other" },
        "task",
        "tsk_other",
        null,
      ),
      { ...makeEntity("task_reminder", "trem_corrupt_primitive", 6, 1, {}, "task", "tsk_other", null), data: "not-a-plain-record" },
      { ...makeEntity("task_reminder", "trem_corrupt_null", 7, 1, {}, "task", "tsk_other", null), data: null },
    ];
    expect([
      ...collectCascadeDeleteKeys({ entityType: "task", entityId: "tsk_poly" }, polyEntities),
    ].sort()).toEqual(["entity_comment:cmt_embed_match", "entity_link:lnk_flat_match", "task:tsk_poly"]);
  });

  test("shouldApplyIncomingReplicaEntity and resolveAppliedReplicaSyncSeq enforce exact monotonic & null-version boundaries", () => {
    expect(shouldApplyIncomingReplicaEntity(null, { version: 1, syncSeq: 0 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity(undefined, { version: null, syncSeq: 5 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity({ version: 2, syncSeq: 10 }, { version: 1, syncSeq: 0 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity({ version: 2, syncSeq: 1 }, { version: 1, syncSeq: 99 })).toBe(false);
    expect(shouldApplyIncomingReplicaEntity({ version: 2, syncSeq: 6 }, { version: 2, syncSeq: 5 })).toBe(false);
    expect(shouldApplyIncomingReplicaEntity({ version: 2, syncSeq: 5 }, { version: 2, syncSeq: 5 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity({ version: 2, syncSeq: 5 }, { version: null, syncSeq: 5 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity({ version: 2, syncSeq: 5 }, { version: null, syncSeq: 4 })).toBe(false);
    expect(shouldApplyIncomingReplicaEntity({ version: null, syncSeq: 5 }, { version: 2, syncSeq: 5 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity({ version: null, syncSeq: 5 }, { version: 2, syncSeq: 4 })).toBe(false);
    expect(shouldApplyIncomingReplicaEntity({ version: null, syncSeq: 5 }, { version: null, syncSeq: 5 })).toBe(true);
    expect(shouldApplyIncomingReplicaEntity({ version: null, syncSeq: 5 }, { version: null, syncSeq: 4 })).toBe(false);

    expect(resolveAppliedReplicaSyncSeq({ version: 1, syncSeq: 0 }, { version: 1, syncSeq: 7 })).toBe(7);
    expect(resolveAppliedReplicaSyncSeq({ version: 1, syncSeq: 0 }, { version: 1, syncSeq: 0 })).toBe(0);
    expect(resolveAppliedReplicaSyncSeq({ version: 1, syncSeq: 0 }, null)).toBe(0);
    expect(resolveAppliedReplicaSyncSeq({ version: 1, syncSeq: 9 }, { version: 1, syncSeq: 7 })).toBe(9);
  });

  test("P1-5: resolveScopeRootForRecord maps document_asset companionDocumentId so document deletion cascades across Memory and SQLite", async () => {
    const docId = asDocumentId("doc_asset_parent");
    const astId = asDocumentAssetId("ast_companion_1");
    const spcId = asSpaceId("spc_asset_1");
    const assetData = {
      id: astId,
      companionDocumentId: docId,
      attachmentId: asAttachmentId("att_asset_1"),
      spaceId: spcId,
    };
    const resolvedDocScope = resolveScopeRootForRecord("document_asset", astId, assetData);
    expect(resolvedDocScope).toEqual({ scopeRootType: "document", scopeRootId: docId });

    // Space-level standalone asset (companionDocumentId: null) falls back to space scope
    expect(
      resolveScopeRootForRecord("document_asset", "ast_space_only", {
        id: "ast_space_only",
        companionDocumentId: null,
        spaceId: spcId,
      }),
    ).toEqual({ scopeRootType: "space", scopeRootId: spcId });

    const bundles = await createBundles(uniqueNamespace("doc_asset_cascade"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic([
        makeEntity("document", docId, 1, 1, { id: docId, spaceId: spcId }, "document", docId, spcId),
        {
          key: `document_asset:${astId}`,
          entityType: "document_asset",
          entityId: astId,
          spaceId: spcId,
          scopeRootType: resolvedDocScope.scopeRootType,
          scopeRootId: resolvedDocScope.scopeRootId,
          syncSeq: 2,
          version: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
          data: assetData,
        },
      ]);

      await bundle.store.applyEntriesMonotonic([], [{ entityType: "document", entityId: docId }]);
      expect(await bundle.store.getEntity("document", docId), bundle.name).toBeNull();
      expect(await bundle.store.getEntity("document_asset", astId), bundle.name).toBeNull();
    }
  });

  test("resolveCascadeDeleteKeysWithLoader multi-hop filters deduplicate and enforce space vs non-space vs attachment rules", async () => {
    const hopFilters: Array<readonly CascadeCandidateFilter[]> = [];
    const childTask = makeEntity("task", "tsk_child", 1, 1, { id: "tsk_child", parentTaskId: "tsk_root" }, "task", "tsk_host", "spc_1");
    const attMetaInSpace = makeEntity(
      "attachment_meta",
      "att_meta_1",
      2,
      1,
      { id: "att_meta_1" },
      "attachment_meta",
      "att_meta_1",
      "spc_1",
    );
    const linkedEntityAttachment = makeEntity(
      "object_blob",
      "eatt_1",
      3,
      1,
      { id: "eatt_1", blobId: "att_meta_1", objectType: "document", objectId: "doc_other" },
      "document",
      "doc_other",
      null,
    );
    const childSpace = makeEntity("space", "spc_child", 4, 1, { id: "spc_child" }, "space", "spc_child", "spc_1");
    const rows = [childTask, attMetaInSpace, linkedEntityAttachment, childSpace];

    const matchesFilter = (r: StoredSyncEntity, f: CascadeCandidateFilter) =>
      (f.entityType === undefined || f.entityType === r.entityType) &&
      (f.entityId === undefined || f.entityId === r.entityId) &&
      (f.scopeRootId === undefined || f.scopeRootId === r.scopeRootId) &&
      (f.spaceId === undefined || f.spaceId === r.spaceId);

    // Verify multi-hop filters include non-null distinct scopeRootId and deduplicate repeated entityType queries

    const taskClosure = await resolveCascadeDeleteKeysWithLoader(
      { entityType: "task", entityId: "tsk_root" },
      (filters) => {
        hopFilters.push(filters);
        return Promise.resolve(rows.filter((r) => filters.some((f) => matchesFilter(r, f))));
      },
    );
    expect([...taskClosure].sort()).toEqual(["task:tsk_child", "task:tsk_root"]);
    expect(hopFilters[0]).toContainEqual({ entityType: "task" });
    expect(hopFilters[1]).toBeDefined();
    expect(hopFilters[1]).toContainEqual({ scopeRootId: "tsk_host" });
    expect(hopFilters[1]).not.toContainEqual({ entityType: "task" });
    expect(hopFilters[1]).not.toContainEqual({ spaceId: "tsk_child" });

    const spaceFilters: Array<readonly CascadeCandidateFilter[]> = [];
    const spaceClosure = await resolveCascadeDeleteKeysWithLoader(
      { entityType: "space", entityId: "spc_1" },
      (filters) => {
        spaceFilters.push(filters);
        return Promise.resolve(rows.filter((r) => filters.some((f) => matchesFilter(r, f))));
      },
    );
    expect([...spaceClosure].sort()).toEqual([
      "attachment_meta:att_meta_1",
      "object_blob:eatt_1",
      "space:spc_1",
      "space:spc_child",
      "task:tsk_child",
    ]);
    expect(spaceFilters[1]).toContainEqual({ spaceId: "spc_child" });
    expect(spaceFilters[1]).toContainEqual({ entityType: "object_blob" });
    expect(spaceFilters[1]).toContainEqual({ scopeRootId: "att_meta_1" });
    expect(spaceFilters[1]).not.toContainEqual({ spaceId: "att_meta_1" });
  });

  test("monotonic admission and syncSeq=0 normalization are identical on all stores", async () => {
    const variants: Array<{
      readonly label: string;
      readonly current: StoredSyncEntity;
      readonly incoming: StoredSyncEntity;
    }> = [
      {
        label: "equal-version-older-seq",
        current: makeEntity("calendar_event", "mono", 10, 2, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 5, 2, { v: "new" }),
      },
      {
        label: "lower-version-higher-seq",
        current: makeEntity("calendar_event", "mono", 10, 2, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 99, 1, { v: "new" }),
      },
      {
        label: "null-version-older-positive-seq",
        current: makeEntity("calendar_event", "mono", 10, null, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 5, null, { v: "new" }),
      },
      {
        label: "null-version-seq-zero",
        current: makeEntity("calendar_event", "mono", 10, null, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 0, null, { v: "new" }),
      },
      {
        label: "equal-version-seq-zero",
        current: makeEntity("calendar_event", "mono", 10, 2, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 0, 2, { v: "new" }),
      },
      {
        label: "null-version-equal-seq",
        current: makeEntity("calendar_event", "mono", 5, null, { v: "old" }),
        incoming: makeEntity("calendar_event", "mono", 5, null, { v: "new" }),
      },
    ];

    for (const [index, variant] of variants.entries()) {
      const bundles = await createBundles(uniqueNamespace(`mono_${index}`));
      const results: Record<string, unknown> = {};
      for (const bundle of bundles) {
        await bundle.store.applyEntriesMonotonic([variant.current]);
        const applied = await bundle.store.applyEntriesMonotonic([variant.incoming]);
        const stored = await bundle.store.getEntity("calendar_event", "mono");
        results[bundle.name] = {
          applied: applied.appliedCount,
          skipped: applied.skippedStaleCount,
          seq: stored?.syncSeq,
          version: stored?.version,
          data: (stored?.data as { v?: string } | undefined)?.v,
        };
      }
      const signatures = Object.values(results).map((result) => JSON.stringify(result));
      expect(new Set(signatures).size, variant.label).toBe(1);
    }
  });

  test("syncSeq=0 optimistic writes overwrite pulled data and keep the server seq", async () => {
    const bundles = await createBundles(uniqueNamespace("optimistic"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_optimistic", 10, 3, { title: "server" }, "document", "doc_optimistic"),
      ]);
      await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_optimistic", 0, 3, { title: "local" }, "document", "doc_optimistic"),
      ]);
      const stored = await bundle.store.getEntity("document", "doc_optimistic");
      expect((stored?.data as { title?: string }).title).toBe("local");
      expect(stored?.syncSeq).toBe(10);
    }
  });

  test("F-P2-25: authoritative apply overwrites local entries with higher syncSeq/version identically on Memory and SQLite", async () => {
    const bundles = await createBundles(uniqueNamespace("authoritative"));
    for (const bundle of bundles) {
      await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_auth", 50, 5, { title: "stale-ahead" }, "document", "doc_auth"),
      ]);
      const skipped = await bundle.store.applyEntriesMonotonic([
        makeEntity("document", "doc_auth", 12, 3, { title: "server-truth" }, "document", "doc_auth"),
      ]);
      expect(skipped.skippedStaleCount, bundle.name).toBe(1);
      const forced = await bundle.store.applyEntriesMonotonic(
        [makeEntity("document", "doc_auth", 12, 3, { title: "server-truth" }, "document", "doc_auth")],
        undefined,
        undefined,
        { authoritative: true },
      );
      expect(forced.skippedStaleCount, bundle.name).toBe(0);
      expect(forced.appliedCount, bundle.name).toBe(1);
      const stored = await bundle.store.getEntity("document", "doc_auth");
      expect((stored?.data as { title?: string }).title, bundle.name).toBe("server-truth");
      expect(stored?.syncSeq, bundle.name).toBe(12);
      expect(stored?.version, bundle.name).toBe(3);
    }
  });
});

describe("pull watermark admission guard", () => {
  test("rejects entries at or below the durable watermark and admits newer or optimistic ones", () => {
    expect(isReplicaEntrySupersededByPullWatermark(1, 1)).toBe(true);
    expect(isReplicaEntrySupersededByPullWatermark(5, 6)).toBe(true);
    expect(isReplicaEntrySupersededByPullWatermark(6, 6)).toBe(true);
    expect(isReplicaEntrySupersededByPullWatermark(7, 6)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(0, 6)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(-1, 6)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, 0)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, -1)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, null)).toBe(false);
    expect(isReplicaEntrySupersededByPullWatermark(5, undefined)).toBe(false);
  });

  test("MemoryReplicaStore hasAnyEntities, listEntities filters, and appliedEntities/deletedEntities match contract", async () => {
    const store = new MemoryReplicaStore("ns_mem_cov");
    expect(await store.hasAnyEntities()).toBe(false);
    expect(await store.hasAnyEntities([])).toBe(false);
    expect(await store.hasAnyEntities(["document"])).toBe(false);

    const spc1 = asSpaceId("spc_mem_1");
    const spc2 = asSpaceId("spc_mem_2");
    await store.applyEntriesMonotonic([
      {
        key: "document:doc_m1",
        entityType: "document",
        entityId: "doc_m1",
        spaceId: spc1,
        scopeRootType: "document",
        scopeRootId: "doc_m1",
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-10T00:00:00.000Z",
        data: { id: "doc_m1" },
      },
      {
        key: "task:tsk_m1",
        entityType: "task",
        entityId: "tsk_m1",
        spaceId: spc2,
        scopeRootType: "task",
        scopeRootId: "tsk_m1",
        syncSeq: 2,
        version: 1,
        updatedAt: "2026-12-10T00:00:00.000Z",
        data: { id: "tsk_m1" },
      },
    ]);

    expect(await store.hasAnyEntities()).toBe(true);
    expect(await store.hasAnyEntities(["document"])).toBe(true);
    expect(await store.hasAnyEntities(["space"])).toBe(false);
    expect(await store.hasAnyEntities([])).toBe(false);
    expect((await store.listEntities("document", { scopeRootType: "space" })).length).toBe(0);
    expect((await store.listEntities("document", { scopeRootId: "other" })).length).toBe(0);
    expect((await store.listEntities("document", { spaceId: spc1 })).length).toBe(1);
    expect(await store.deleteByRoot("document", "doc_m1")).toBe(1);
    expect(await store.deleteByRoot("document", "doc_m1")).toBe(0);
  });
});
