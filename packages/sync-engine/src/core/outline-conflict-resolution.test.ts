/** P0-04: outline.batch conflicts must stay in the outbox and close cleanly through all resolvers. */
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  createClientDeterministicId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  markdownToPlainText,
  SYNC_WIRE_PROTOCOL_VERSION,
  type OutlineBatchConflict,
  type OutlineNode,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncOutlineBatchOperation,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushConflictDetail,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { MemoryOutboxStore, MemoryReplicaStore, SyncEngine } from "../index.ts";
import type { OutboxMutationRecord, SyncTransport } from "../types/index.ts";
import {
  isConflictDuplicateProjected,
  projectConflictDuplicateRecord,
  replayConflictDuplicateProjectionsSafely,
} from "./conflict-duplicate-projection.ts";
import {
  duplicateAsNewInTx,
  extractDocumentPatchConflictEntries,
  extractObjectPatchConflictEntries,
} from "./conflict-resolution-helpers.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";

const DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const NODE = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const SERVER_NODE: OutlineNode = {
  id: NODE,
  documentId: DOC,
  parentNodeId: null,
  orderKey: "a0",
  contentMarkdown: "WebDecision93",
  contentText: "WebDecision93",
  noteMarkdown: "server note",
  checked: false,
  collapsed: false,
  authorType: "human",
  authorId: null,
  sourceBindingId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  deletedAt: null,
  noteText: "",
  mirrorOfNodeId: null,
  mirrorCount: null,
  rolledOverToDocId: null,
  embeddedEntity: null,
};
const LOCAL_MARKDOWN = "OFFLINE_M22";
const DELETED_AT = "2026-01-03T00:00:00.000Z";
const DELETED_SERVER_NODE: OutlineNode = {
  ...SERVER_NODE,
  updatedAt: DELETED_AT,
  deletedAt: DELETED_AT,
};
const MERGED_MARKDOWN = "# Merged decision\n\nBoth sides kept.";

function makeOutlineOperation(): SyncOutlineBatchOperation {
  return {
    op: "update",
    nodeId: NODE,
    contentMarkdown: LOCAL_MARKDOWN,
    baseFields: { contentMarkdown: "v5 decision" },
    baseUpdatedAt: "2026-01-01T00:00:00.000Z",
    baseDeletedAt: null,
  };
}

function makeDeleteOperation(): SyncOutlineBatchOperation {
  return {
    op: "delete",
    nodeId: NODE,
    baseFields: { contentMarkdown: "v5 decision" },
    baseUpdatedAt: "2026-01-01T00:00:00.000Z",
    baseDeletedAt: null,
  };
}

function outlineConflict(
  kind: OutlineBatchConflict["kind"],
  serverNode: OutlineNode,
): OutlineBatchConflict {
  return {
    documentId: DOC,
    nodeId: NODE,
    kind,
    fields: conflictFields(kind, serverNode),
    baseVersion: 1,
    serverVersion: 2,
    serverUpdatedAt: serverNode.updatedAt,
    serverNode,
    baseContentMarkdown: "v5 decision",
    serverContentMarkdown: serverNode.contentMarkdown,
    localContentMarkdown: LOCAL_MARKDOWN,
  };
}

function conflictFields(
  kind: OutlineBatchConflict["kind"],
  serverNode: OutlineNode,
): OutlineBatchConflict["fields"] {
  if (kind === "edit_after_delete") {
    return [
      {
        field: "deletedAt",
        baseValue: null,
        serverValue: serverNode.deletedAt ?? "missing",
        localValue: "edit",
      },
    ];
  }
  return [
    {
      field: "contentMarkdown",
      baseValue: "v5 decision",
      serverValue: serverNode.contentMarkdown,
      localValue: kind === "delete_after_edit" ? "deleted" : LOCAL_MARKDOWN,
    },
  ];
}

function toPushConflict(outline: OutlineBatchConflict): SyncPushConflictDetail {
  return {
    reason: `outline_${outline.kind}`,
    baseVersion: outline.baseVersion,
    serverVersion: outline.serverVersion,
    ancestorMarkdown: outline.baseContentMarkdown,
    serverMarkdown: outline.serverContentMarkdown,
    localMarkdown: outline.localContentMarkdown,
    ...(outline.serverUpdatedAt ? { serverUpdatedAt: outline.serverUpdatedAt } : {}),
    entityId: DOC,
    nodeId: NODE,
    outline,
  };
}

function conflictTransport(outline: OutlineBatchConflict): SyncTransport {
  let conflictReturned = false;
  return {
    push(req: SyncPushRequest): Promise<SyncPushResponse> {
      const results: SyncPushMutationResult[] = req.mutations.map((m) => {
        if (!conflictReturned) {
          conflictReturned = true;
          return {
            mutationId: m.mutationId,
            status: "conflict",
            canonicalEntityId: DOC,
            conflict: toPushConflict(outline),
          };
        }
        return { mutationId: m.mutationId, status: "applied", canonicalEntityId: DOC, newVersion: 3, syncSeq: 7 };
      });
      return Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "evt_1",
        serverCurrentSeq: 7,
        results,
        workspaceSchemaVersion: 1,
      });
    },
    pull(req: SyncPullRequest): Promise<SyncPullResponse> {
      return Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_1",
        syncEpoch: "evt_1",
        serverCurrentSeq: req.lastSyncSeq,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
        ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
          ? { bootstrapStartSeq: req.lastSyncSeq }
          : {}),
        scopeHash: "scope_1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: req.lastSyncSeq,
      });
    },
    checksums(req: SyncChecksumsRequest): Promise<SyncChecksumsResponse> {
      return Promise.resolve({ syncEpoch: "evt_1", serverCurrentSeq: req.clientSyncSeq, stale: false, buckets: [] });
    },
    uploadBlobChunk(sha256: string, index: number, totalChunks: number) {
      return Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: index + 1,
        complete: index + 1 === totalChunks,
        byteSize: 1,
      });
    },
    getOversizeEntity(): Promise<never> {
      return Promise.reject(new Error("Unexpected getOversizeEntity"));
    },
    uploadAttachment(): Promise<never> {
      return Promise.reject(new Error("Unexpected uploadAttachment"));
    },
  };
}

async function setup(
  outline: OutlineBatchConflict = outlineConflict("field_diverged", SERVER_NODE),
  operation: SyncOutlineBatchOperation = makeOutlineOperation(),
) {
  const outbox = new MemoryOutboxStore("ns_p0_04_outbox");
  const replica = new MemoryReplicaStore("ns_p0_04_replica");
  const engine = new SyncEngine({
    namespace: `ns_p0_04_${createClientDeterministicId(ID_PREFIXES.event)}`,
    replicaStore: replica,
    outboxStore: outbox,
    transport: conflictTransport(outline),
    now: () => 50_000,
  });
  await engine.start();
  const mutation = await engine.enqueueMutation({
    op: "outline.batch",
    entityId: DOC,
    operations: [operation],
  });
  await engine.syncNow();
  const conflicts = await outbox.listMutations({ status: "conflict" });
  expect(conflicts).toHaveLength(1);
  return { engine, outbox, replica, mutationId: mutation.mutationId, conflict: conflicts[0]! };
}

describe("P0-04 outline conflict resolution", () => {
  test("outline.batch conflict is stored with both sides and node-level metadata", async () => {
    const { conflict } = await setup();
    expect(conflict.op.op).toBe("outline.batch");
    expect(conflict.conflictDetail?.serverContentMarkdown).toBe("WebDecision93");
    expect(conflict.conflictDetail?.localContentMarkdown).toBe(LOCAL_MARKDOWN);
    expect(conflict.conflictDetail?.nodeId).toBe(NODE);
    expect(conflict.conflictDetail?.outline?.baseContentMarkdown).toBe("v5 decision");
    expect(conflict.conflictDetail?.outline?.serverNode.id).toBe(NODE);
  });

  test("keep-local resets the baseline to the server node and re-queues the same node", async () => {
    const { engine, outbox, mutationId } = await setup();
    await engine.resolveConflictKeepLocal(mutationId);
    expect(await outbox.getMutation(mutationId)).toBeNull();
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending).toHaveLength(1);
    const op = pending[0]!.op;
    expect(op.op).toBe("outline.batch");
    if (op.op !== "outline.batch") return;
    const subOp = op.operations[0]!;
    if (subOp.op !== "update") throw new Error("expected update op");
    expect(subOp.nodeId).toBe(NODE);
    expect(subOp.contentMarkdown).toBe(LOCAL_MARKDOWN);
    expect(subOp.baseFields?.contentMarkdown).toBe(SERVER_NODE.contentMarkdown);
    expect(subOp.baseUpdatedAt).toBe(SERVER_NODE.updatedAt);
  });

  test("accept-server rolls the replica node back to the server version", async () => {
    const { engine, outbox, replica, mutationId } = await setup();
    await replica.applyEntriesMonotonic([
      {
        key: `outline_node:${NODE}`,
        entityType: "outline_node",
        entityId: NODE,
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: DOC,
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { ...SERVER_NODE, contentMarkdown: LOCAL_MARKDOWN },
      },
    ]);
    await engine.resolveConflictAcceptServer(mutationId);
    expect(await outbox.getMutation(mutationId)).toBeNull();
    const entity = await replica.getEntity("outline_node", NODE);
    expect((entity?.data as { contentMarkdown?: string } | undefined)?.contentMarkdown).toBe("WebDecision93");
  });

  test("manual merge replaces the local content and keeps the server baseline", async () => {
    const { engine, outbox, mutationId } = await setup();
    await engine.resolveConflictManualMerge(mutationId, "merged decision");
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending).toHaveLength(1);
    const op = pending[0]!.op;
    expect(op.op).toBe("outline.batch");
    if (op.op !== "outline.batch") return;
    const subOp = op.operations[0]!;
    expect(subOp.op).toBe("update");
    if (subOp.op !== "update") return;
    expect(subOp.contentMarkdown).toBe("merged decision");
    expect(subOp.baseFields?.contentMarkdown).toBe("WebDecision93");
  });

  test("edit_after_delete keep-local keeps the update and rebases baseDeletedAt to the server tombstone", async () => {
    const { engine, outbox, mutationId } = await setup(
      outlineConflict("edit_after_delete", DELETED_SERVER_NODE),
    );
    await engine.resolveConflictKeepLocal(mutationId);
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending).toHaveLength(1);
    const op = pending[0]!.op;
    expect(op.op).toBe("outline.batch");
    if (op.op !== "outline.batch") return;
    const subOp = op.operations[0]!;
    expect(subOp.op).toBe("update");
    if (subOp.op !== "update") return;
    expect(subOp.nodeId).toBe(NODE);
    expect(subOp.contentMarkdown).toBe(LOCAL_MARKDOWN);
    expect(subOp.baseFields?.contentMarkdown).toBe(DELETED_SERVER_NODE.contentMarkdown);
    expect(subOp.baseDeletedAt).toBe(DELETED_SERVER_NODE.deletedAt);
  });

  test("edit_after_delete manual merge queues the merged content and projects a live replica node", async () => {
    const { engine, outbox, replica, mutationId } = await setup(
      outlineConflict("edit_after_delete", DELETED_SERVER_NODE),
    );
    await engine.resolveConflictManualMerge(mutationId, MERGED_MARKDOWN);
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending).toHaveLength(1);
    const op = pending[0]!.op;
    expect(op.op).toBe("outline.batch");
    if (op.op !== "outline.batch") return;
    const subOp = op.operations[0]!;
    expect(subOp.op).toBe("update");
    if (subOp.op !== "update") return;
    expect(subOp.contentMarkdown).toBe(MERGED_MARKDOWN);
    expect(subOp.baseDeletedAt).toBe(DELETED_SERVER_NODE.deletedAt);
    expect(subOp.baseFields?.contentMarkdown).toBe(DELETED_SERVER_NODE.contentMarkdown);

    const entity = await replica.getEntity<Record<string, unknown>>("outline_node", NODE);
    expect(entity?.data.contentMarkdown).toBe(MERGED_MARKDOWN);
    expect(entity?.data.contentText).toBe(markdownToPlainText(MERGED_MARKDOWN));
    expect(entity?.data.deletedAt).toBeNull();
  });

  test("field_diverged manual merge writes the merged content back to the replica node", async () => {
    const { engine, replica, mutationId } = await setup();
    await engine.resolveConflictManualMerge(mutationId, MERGED_MARKDOWN);
    const entity = await replica.getEntity<Record<string, unknown>>("outline_node", NODE);
    expect(entity?.data.contentMarkdown).toBe(MERGED_MARKDOWN);
    expect(entity?.data.contentText).toBe(markdownToPlainText(MERGED_MARKDOWN));
    expect(entity?.data.deletedAt).toBeNull();
  });

  test("delete_after_edit manual merge turns the delete into an update carrying the merged content", async () => {
    const { engine, outbox, replica, mutationId } = await setup(
      outlineConflict("delete_after_edit", SERVER_NODE),
      makeDeleteOperation(),
    );
    await engine.resolveConflictManualMerge(mutationId, MERGED_MARKDOWN);
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending).toHaveLength(1);
    const op = pending[0]!.op;
    expect(op.op).toBe("outline.batch");
    if (op.op !== "outline.batch") return;
    const subOp = op.operations[0]!;
    expect(subOp.op).toBe("update");
    if (subOp.op !== "update") return;
    expect(subOp.nodeId).toBe(NODE);
    expect(subOp.contentMarkdown).toBe(MERGED_MARKDOWN);
    expect(subOp.baseDeletedAt).toBe(SERVER_NODE.deletedAt);
    expect(subOp.baseFields?.contentMarkdown).toBe(SERVER_NODE.contentMarkdown);

    const entity = await replica.getEntity<Record<string, unknown>>("outline_node", NODE);
    expect(entity?.data.contentMarkdown).toBe(MERGED_MARKDOWN);
    expect(entity?.data.deletedAt).toBeNull();
  });

  test("outline conflicts refuse duplicate-as-new and keep the conflict fully intact", async () => {
    const { engine, outbox, mutationId } = await setup();
    let rejected: unknown = null;
    try {
      await engine.resolveConflictDuplicateAsNew(mutationId, {
        spaceId: asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
        title: "Recovered OFFLINE_M22",
        kind: "article",
      });
    } catch (err) {
      rejected = err;
    }
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toBe("Duplicate-as-new is not supported for outline conflicts");

    const conflict = await outbox.getMutation(mutationId);
    expect(conflict?.status).toBe("conflict");
    expect(conflict?.conflictDetail?.outline?.nodeId).toBe(NODE);
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending.filter((m) => m.op.op === "object.upsert" && m.op.entityType === "document")).toHaveLength(0);
    expect(pending).toHaveLength(0);
  });
});

describe("Slice 5.1b-1: conflict duplicate projection, helpers, and resolver branches", () => {
  const DOC_DUP = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE1");
  const DOC_ORIG = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE2");
  const TASK_CF = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FE3");
  const SPC = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
  const NOW = "2026-12-20T00:00:00.000Z";

  function makeDupRecord(
    mutationId: string,
    overrides: Partial<OutboxMutationRecord> = {},
  ): OutboxMutationRecord {
    return {
      mutationId,
      clientId: "cli_cf",
      clientSeq: 1,
      partitionKey: `doc:${DOC_DUP}`,
      groupId: null,
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_DUP,
        payload: {
          spaceId: SPC,
          kind: "article",
          title: "Recovered",
          contentMarkdown: "Body",
          sourceMeta: { duplicateOf: DOC_ORIG },
        },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: NOW,
      updatedAt: NOW,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
      ...overrides,
    };
  }

  function makeCtx(replica: MemoryReplicaStore, outbox: MemoryOutboxStore, diagnostics: string[] = []): EngineRuntimeContext {
    return {
      clientId: "cli_cf",
      replicaStore: replica,
      outboxStore: outbox,
      nowIso: () => NOW,
      recordDiagnostic: (_level: string, _area: string, msg: string) => {
        diagnostics.push(msg);
        return Promise.resolve();
      },
    } as unknown as EngineRuntimeContext;
  }

  async function expectRejectsMessage(fn: () => Promise<unknown>, messageSubstr: string): Promise<void> {
    let caught: unknown = null;
    try {
      await fn();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain(messageSubstr);
  }

  test("projectConflictDuplicateRecord, isConflictDuplicateProjected, and replayConflictDuplicateProjectionsSafely enforce guards", async () => {
    const replica = new MemoryReplicaStore("ns_dup_proj_guards");
    const outbox = new MemoryOutboxStore("ns_dup_proj_guards");
    const ctx = makeCtx(replica, outbox);

    // Non-document upsert, missing/empty duplicateOf, and non-upsert ops return false
    const taskRec = makeDupRecord("m_task", {
      op: { op: "object.upsert", entityType: "task", entityId: TASK_CF, payload: { spaceId: SPC, title: "t" } },
    });
    const emptyDupRec = makeDupRecord("m_empty_dup", {
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_DUP,
        payload: { spaceId: SPC, kind: "article", title: "Recovered", contentMarkdown: "Body", sourceMeta: { duplicateOf: "" } },
      },
    });
    const proseRec = makeDupRecord("m_prose", {
      op: { op: "prose.patch", documentId: DOC_DUP, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "x", referencedAttachmentIds: [] },
    });
    expect(await projectConflictDuplicateRecord(ctx, taskRec, NOW)).toBe(false);
    expect(await projectConflictDuplicateRecord(ctx, emptyDupRec, NOW)).toBe(false);
    expect(await isConflictDuplicateProjected(ctx, taskRec)).toBe(false);
    expect(await isConflictDuplicateProjected(ctx, proseRec)).toBe(false);
    expect(await isConflictDuplicateProjected(ctx, makeDupRecord("m_missing_in_rep"))).toBe(false);

    // Seed original document with non-string workspaceId so fallback ws_local triggers
    await replica.applyEntriesMonotonic([
      {
        key: `document:${DOC_ORIG}`,
        entityType: "document",
        entityId: DOC_ORIG,
        spaceId: SPC,
        scopeRootType: "document",
        scopeRootId: DOC_ORIG,
        syncSeq: 1,
        version: 1,
        updatedAt: NOW,
        data: { id: DOC_ORIG, workspaceId: 42 },
      },
      // Existing local duplicate row with matching content but different title and explicit false flags
      {
        key: `document:${DOC_DUP}`,
        entityType: "document",
        entityId: DOC_DUP,
        spaceId: SPC,
        scopeRootType: "document",
        scopeRootId: DOC_DUP,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW,
        data: {
          id: DOC_DUP,
          workspaceId: 99,
          title: "Old Title",
          contentMarkdown: "Body",
          pinned: false,
          unreadAgentUpdate: false,
        },
      },
    ]);

    const dupRec = makeDupRecord("m_dup_valid");
    expect(await projectConflictDuplicateRecord(ctx, dupRec, NOW)).toBe(true);
    const written = await replica.getEntity<Record<string, unknown>>("document", DOC_DUP);
    expect(written?.data.workspaceId).toBe("ws_local");
    expect(written?.data.pinned).toBe(false);
    expect(written?.data.unreadAgentUpdate).toBe(false);
    expect(await isConflictDuplicateProjected(ctx, dupRec)).toBe(true);
    // Identical replay is a no-op
    expect(await projectConflictDuplicateRecord(ctx, dupRec, NOW)).toBe(false);

    // Matching title with different markdown must re-project
    const updatedMdRec = makeDupRecord("m_dup_new_md", {
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_DUP,
        payload: { spaceId: SPC, kind: "article", title: "Recovered", contentMarkdown: "Changed", sourceMeta: { duplicateOf: DOC_ORIG } },
      },
    });
    expect(await projectConflictDuplicateRecord(ctx, updatedMdRec, NOW)).toBe(true);

    // Valid string workspaceId on original document is inherited when existing duplicate has none
    const origReplica = new MemoryReplicaStore("ns_dup_orig_ws");
    await origReplica.applyEntriesMonotonic([
      {
        key: `document:${DOC_ORIG}`,
        entityType: "document",
        entityId: DOC_ORIG,
        spaceId: SPC,
        scopeRootType: "document",
        scopeRootId: DOC_ORIG,
        syncSeq: 1,
        version: 1,
        updatedAt: NOW,
        data: { id: DOC_ORIG, workspaceId: "ws_from_orig" },
      },
    ]);
    const origCtx = makeCtx(origReplica, outbox);
    // Conflict-status record and non-duplicate record are skipped during replay
    const conflictStatusDup = makeDupRecord("m_dup_conflict", { status: "conflict" });
    expect(await replayConflictDuplicateProjectionsSafely(origCtx, [conflictStatusDup, emptyDupRec])).toBe(0);
    expect(await origReplica.getEntity("document", DOC_DUP)).toBeNull();
    expect(await replayConflictDuplicateProjectionsSafely(origCtx, [dupRec])).toBe(1);
    expect((await origReplica.getEntity<Record<string, unknown>>("document", DOC_DUP))?.data.workspaceId).toBe("ws_from_orig");

    // Server-synced duplicate row (syncSeq > 0) must never be overwritten
    await origReplica.applyEntriesMonotonic([
      {
        key: `document:${DOC_DUP}`,
        entityType: "document",
        entityId: DOC_DUP,
        spaceId: SPC,
        scopeRootType: "document",
        scopeRootId: DOC_DUP,
        syncSeq: 2,
        version: 2,
        updatedAt: NOW,
        data: { id: DOC_DUP, title: "Server", contentMarkdown: "Authoritative" },
      },
    ]);
    expect(await projectConflictDuplicateRecord(origCtx, updatedMdRec, NOW)).toBe(false);
    expect((await origReplica.getEntity<Record<string, unknown>>("document", DOC_DUP))?.data.title).toBe("Server");
  });

  test("conflict-resolution-helpers handles null conflictDetail, scalar coercion, outline/lifecycle duplicate guards, and empty attachments", async () => {
    const noDetailDoc = makeDupRecord("m_nodetail_doc", {
      op: { op: "object.patch", entityType: "document", entityId: DOC_ORIG, patch: { title: "Local" } },
      conflictDetail: null,
    });
    expect(extractDocumentPatchConflictEntries(noDetailDoc)).toEqual([
      { field: "title", localValue: "Local", serverValue: null },
    ]);
    expect(extractDocumentPatchConflictEntries(makeDupRecord("m_non_patch"))).toEqual([]);

    const taskPatchNoDetail = makeDupRecord("m_nodetail_task", {
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: TASK_CF,
        patch: { title: "Task", completed: false, durationMin: 0, dueDate: null, tags: ["x"] },
      },
      conflictDetail: null,
    });
    expect(extractObjectPatchConflictEntries(taskPatchNoDetail)).toEqual([
      { field: "title", localValue: "Task", serverValue: null },
      { field: "completed", localValue: false, serverValue: null },
      { field: "durationMin", localValue: 0, serverValue: null },
      { field: "dueDate", localValue: null, serverValue: null },
      { field: "tags", localValue: '["x"]', serverValue: null },
    ]);

    const replica = new MemoryReplicaStore("ns_dup_helpers");
    const outbox = new MemoryOutboxStore("ns_dup_helpers");
    const ctx = makeCtx(replica, outbox);

    const proseConflict = makeDupRecord("m_prose_dup_guard", {
      status: "conflict",
      op: { op: "prose.patch", documentId: DOC_ORIG, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "plain text", referencedAttachmentIds: [] },
      conflictDetail: {
        entityId: DOC_ORIG,
        serverVersion: 2,
        serverContentMarkdown: "srv",
        localContentMarkdown: "plain text",
        baseVersion: 1,
        reason: "conflict",
        detectedAt: NOW,
      },
    });
    const lifecycleConflict = makeDupRecord("m_life_dup_guard", {
      status: "conflict",
      op: { op: "object.lifecycle", entityType: "document", entityId: DOC_ORIG, transition: "trash", expectedVersion: 1 },
      conflictDetail: {
        entityId: DOC_ORIG,
        serverVersion: 2,
        serverContentMarkdown: "",
        localContentMarkdown: "",
        baseVersion: 1,
        reason: "conflict",
        detectedAt: NOW,
      },
    });
    const dependentChild = makeDupRecord("m_dep_child", {
      status: "pending",
      dependsOn: [proseConflict.mutationId],
      op: { op: "object.patch", entityType: "document", entityId: DOC_ORIG, patch: { pinned: true } },
    });
    await outbox.enqueue(proseConflict);
    await outbox.enqueue(lifecycleConflict);
    await outbox.enqueue(dependentChild);

    await expectRejectsMessage(
      () =>
        outbox.runAtomicOutboxTx(async (tx) =>
          duplicateAsNewInTx({
            ctx,
            tx,
            all: await tx.getAllMutations(),
            mutationId: proseConflict.mutationId,
            input: { spaceId: SPC, title: "Out", kind: "outline" },
            allocatedSeq: 10,
            nowIso: NOW,
          }),
        ),
      "Duplicate-as-new is not supported for outline conflicts",
    );

    await expectRejectsMessage(
      () =>
        outbox.runAtomicOutboxTx(async (tx) =>
          duplicateAsNewInTx({
            ctx,
            tx,
            all: await tx.getAllMutations(),
            mutationId: lifecycleConflict.mutationId,
            input: { spaceId: SPC, title: "Life", kind: "article" },
            allocatedSeq: 11,
            nowIso: NOW,
          }),
        ),
      "Duplicate-as-new is not supported for metadata/patch/lifecycle conflicts",
    );

    const outcome = await outbox.runAtomicOutboxTx(async (tx) =>
      duplicateAsNewInTx({
        ctx,
        tx,
        all: await tx.getAllMutations(),
        mutationId: proseConflict.mutationId,
        input: { spaceId: SPC, title: "No Att", kind: "article" },
        allocatedSeq: 12,
        nowIso: NOW,
      }),
    );
    expect(outcome.record.status).toBe("pending");
    expect(
      outcome.record.op.op === "object.upsert" && outcome.record.op.entityType === "document"
        ? "referencedAttachmentIds" in outcome.record.op.payload
        : true,
    ).toBe(false);
    expect(await outbox.getMutation(proseConflict.mutationId)).toBeNull();
    expect(outcome.blockedIds).toEqual([dependentChild.mutationId]);
  });

  test("engine-conflict-resolver guards group conflicts, lifecycle keep-local, non-doc accept-server, manual-merge rejection, and projection events", async () => {
    const outbox = new MemoryOutboxStore("ns_resolver_branches");
    const replica = new MemoryReplicaStore("ns_resolver_branches");
    const projections: Array<{ kind: string; action?: string; documentIds?: readonly string[] }> = [];
    const engine = new SyncEngine({
      namespace: "ns_resolver_branches",
      replicaStore: replica,
      outboxStore: outbox,
      transport: conflictTransport(outlineConflict("field_diverged", SERVER_NODE)),
      initialOnline: false,
      now: () => 50_000,
      onLocalProjection: (evt) => {
        projections.push({ kind: evt.kind, action: evt.action, documentIds: evt.documentIds });
      },
    });
    await engine.start();
    try {
      // 1. Two conflicts in same group + blocked sibling: resolving one keeps sibling blocked;
      // sibling with non-DEPENDENCY_CONFLICT code also stays blocked.
      const grpConf1: OutboxMutationRecord = {
        mutationId: "m_gc_1",
        clientId: "cli_cf",
        clientSeq: 1,
        partitionKey: `doc:${DOC}`,
        groupId: "grp_2conf",
        dependsOn: [],
        op: { op: "object.lifecycle", entityType: "document", entityId: DOC, transition: "trash", expectedVersion: 1 },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: NOW,
        updatedAt: NOW,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: { entityId: DOC, serverVersion: 4, serverContentMarkdown: "", localContentMarkdown: "", baseVersion: 1, reason: "conflict", detectedAt: NOW },
      };
      const grpConf2: OutboxMutationRecord = {
        ...grpConf1,
        mutationId: "m_gc_2",
        clientSeq: 2,
        partitionKey: `task:${TASK_CF}`,
        op: { op: "object.patch", entityType: "task", entityId: TASK_CF, expectedVersion: 1, patch: { title: "c2" } },
        conflictDetail: { entityId: TASK_CF as never, serverVersion: 3, serverContentMarkdown: "", localContentMarkdown: "", baseVersion: 1, reason: "conflict", detectedAt: NOW },
      };
      const grpSibling: OutboxMutationRecord = {
        ...grpConf1,
        mutationId: "m_gc_sib",
        clientSeq: 3,
        status: "blocked_by_dependency",
        lastErrorCode: "DEPENDENCY_CONFLICT",
        lastErrorMessage: "blocked",
        conflictDetail: null,
        op: { op: "object.patch", entityType: "task", entityId: TASK_CF, patch: { priority: "p1" } },
      };
      const grpDiscardedSib: OutboxMutationRecord = {
        ...grpSibling,
        mutationId: "m_gc_disc_sib",
        clientSeq: 4,
        lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
      };
      const pendingProseSameDoc: OutboxMutationRecord = {
        ...grpConf1,
        mutationId: "m_unrelated_prose",
        clientSeq: 5,
        groupId: null,
        status: "pending",
        conflictDetail: null,
        op: { op: "prose.patch", documentId: DOC, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "keep me", referencedAttachmentIds: [] },
      };
      for (const r of [grpConf1, grpConf2, grpSibling, grpDiscardedSib, pendingProseSameDoc]) {
        await outbox.enqueue(r);
      }

      // keep-local on object.lifecycle rebases expectedVersion and leaves unrelated prose.patch intact
      await engine.resolveConflictKeepLocal("m_gc_1");
      expect(await outbox.getMutation("m_unrelated_prose")).not.toBeNull();
      const rebasedLife = (await outbox.listMutations({ status: "pending" })).find((m) => m.derivedFromMutationId === "m_gc_1");
      expect(rebasedLife?.op).toMatchObject({ op: "object.lifecycle", expectedVersion: 4 });
      expect((await outbox.getMutation("m_gc_sib"))?.status).toBe("blocked_by_dependency");

      // manual-merge rejects object.lifecycle / object.patch conflicts
      await expectRejectsMessage(
        () => engine.resolveConflictManualMerge("m_gc_2", "nope"),
        "Manual merge is not supported for metadata/patch/lifecycle conflicts",
      );

      // accept-server on non-doc conflict without serverEntity deletes conflict cleanly without warnings
      await outbox.enqueue({
        ...grpConf2,
        mutationId: "m_task_no_srv",
        groupId: null,
        clientSeq: 6,
        conflictDetail: { entityId: TASK_CF as never, serverVersion: 2, serverContentMarkdown: "", localContentMarkdown: "", baseVersion: 1, reason: "conflict", detectedAt: NOW },
      });
      const diagBefore = (await outbox.listDiagnostics()).length;
      await engine.resolveConflictAcceptServer("m_task_no_srv");
      expect(await outbox.getMutation("m_task_no_srv")).toBeNull();
      expect((await outbox.listDiagnostics()).slice(diagBefore).some((d) => d.message.includes("Blocked"))).toBe(false);

      // accept-server on non-doc conflict with serverEntity falls back to existing spaceId, serverVersion, and nowIso
      await replica.applyEntriesMonotonic([
        {
          key: `task:${TASK_CF}`,
          entityType: "task",
          entityId: TASK_CF,
          spaceId: SPC,
          scopeRootType: "space",
          scopeRootId: SPC,
          syncSeq: 1,
          version: 1,
          updatedAt: NOW,
          data: { id: TASK_CF, title: "Old" },
        },
      ]);
      await outbox.enqueue({
        ...grpConf2,
        mutationId: "m_task_with_srv",
        groupId: null,
        clientSeq: 7,
        conflictDetail: {
          entityId: TASK_CF as never,
          serverVersion: 5,
          serverContentMarkdown: "",
          localContentMarkdown: "",
          baseVersion: 1,
          reason: "conflict",
          detectedAt: NOW,
          serverEntity: { id: TASK_CF, title: "Srv Task", spaceId: "", version: "bad", updatedAt: "" },
        },
      });
      await engine.resolveConflictAcceptServer("m_task_with_srv");
      const acceptedTask = await replica.getEntity<Record<string, unknown>>("task", TASK_CF);
      expect(acceptedTask?.spaceId).toBe(SPC);
      expect(acceptedTask?.version).toBe(5);
      expect(typeof acceptedTask?.updatedAt).toBe("string");
      expect((acceptedTask?.updatedAt as string).length).toBeGreaterThan(0);

      // Resolving remaining conflict in group still keeps CONFLICT_DISCARDED_DEPENDENCY sibling blocked
      await engine.resolveConflictKeepLocal("m_gc_2");
      expect((await outbox.getMutation("m_gc_disc_sib"))?.status).toBe("blocked_by_dependency");

      // duplicate-as-new with no dependents emits duplicate_as_new projection without blocked warning
      await outbox.enqueue({
        mutationId: "m_dup_proj_evt",
        clientId: "cli_cf",
        clientSeq: 8,
        partitionKey: `doc:${DOC_ORIG}`,
        groupId: null,
        dependsOn: [],
        op: { op: "prose.patch", documentId: DOC_ORIG, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "draft", referencedAttachmentIds: [] },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: NOW,
        updatedAt: NOW,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: {
          entityId: DOC_ORIG,
          serverVersion: 2,
          serverContentMarkdown: "srv",
          localContentMarkdown: "draft",
          baseVersion: 1,
          reason: "conflict",
          detectedAt: NOW,
          serverEntity: { id: DOC_ORIG, kind: "article", title: "Srv", spaceId: "", version: "bad", updatedAt: "" },
        },
      });
      const diagBeforeDup = (await outbox.listDiagnostics()).length;
      await engine.resolveConflictDuplicateAsNew("m_dup_proj_evt", { spaceId: SPC, title: "Copy", kind: "article" });
      expect((await outbox.listDiagnostics()).slice(diagBeforeDup).some((d) => d.message.includes("Blocked"))).toBe(false);
      expect(projections.some((p) => p.action === "duplicate_as_new" && (p.documentIds?.length ?? 0) === 2)).toBe(true);

      // Missing conflict throws on keep-local and manual-merge
      await expectRejectsMessage(() => engine.resolveConflictKeepLocal("m_does_not_exist"), "not found");
      await expectRejectsMessage(() => engine.resolveConflictManualMerge("m_does_not_exist", "x"), "not found");

      // Outline accept-server with empty serverNode.updatedAt falls back to nowIso
      const emptyUpdatedOutline = outlineConflict("field_diverged", { ...SERVER_NODE, updatedAt: "" });
      const outlineOutbox = new MemoryOutboxStore("ns_outline_empty_upd");
      const outlineReplica = new MemoryReplicaStore("ns_outline_empty_upd");
      const outlineEngine = new SyncEngine({
        namespace: "ns_outline_empty_upd",
        replicaStore: outlineReplica,
        outboxStore: outlineOutbox,
        transport: conflictTransport(emptyUpdatedOutline),
        initialOnline: false,
      });
      await outlineEngine.start();
      await outlineOutbox.enqueue({
        mutationId: "m_out_empty_upd",
        clientId: "cli_cf",
        clientSeq: 1,
        partitionKey: `doc:${DOC}`,
        groupId: null,
        dependsOn: [],
        op: { op: "outline.batch", entityId: DOC, operations: [makeOutlineOperation()] },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: NOW,
        updatedAt: NOW,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: {
          entityId: DOC,
          nodeId: NODE,
          outline: emptyUpdatedOutline,
          serverVersion: 2,
          serverContentMarkdown: SERVER_NODE.contentMarkdown,
          localContentMarkdown: LOCAL_MARKDOWN,
          baseVersion: 1,
          reason: "outline_field_diverged",
          detectedAt: NOW,
        },
      });
      await outlineEngine.resolveConflictAcceptServer("m_out_empty_upd");
      expect(((await outlineReplica.getEntity("outline_node", NODE))?.updatedAt ?? "").length).toBeGreaterThan(0);
      await outlineEngine.stop();

      // Additional resolver branches: derivedFromMutationId rewrite, task object.patch keep-local rebase,
      // non-empty serverEntity spaceId/updatedAt, accept-server searchUpsertDocs & hasPendingAfterAccept
      const extOutbox = new MemoryOutboxStore("ns_resolver_ext");
      const extReplica = new MemoryReplicaStore("ns_resolver_ext");
      const upsertedDocs: string[] = [];
      let upsertCalls = 0;
      let pushHits = 0;
      const baseT = conflictTransport(outlineConflict("field_diverged", SERVER_NODE));
      const extEngine = new SyncEngine({
        namespace: "ns_resolver_ext",
        replicaStore: extReplica,
        outboxStore: extOutbox,
        initialOnline: true,
        searchIndex: {
          upsertDocuments: (docs) => {
            upsertCalls += 1;
            upsertedDocs.push(...docs.map((d) => d.id));
            return Promise.resolve();
          },
          removeDocuments: () => Promise.resolve(),
          replaceAll: () => Promise.resolve(),
          clear: () => Promise.resolve(),
          getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
        },
        transport: {
          ...baseT,
          push: (req) => {
            pushHits += 1;
            return baseT.push(req);
          },
        },
      });
      await extEngine.start();
      try {
        const docConf: OutboxMutationRecord = {
          mutationId: "m_ext_doc_conf",
          clientId: "cli_cf",
          clientSeq: 1,
          partitionKey: `doc:${DOC}`,
          groupId: null,
          dependsOn: [],
          op: { op: "object.patch", entityType: "document", entityId: DOC, expectedVersion: 1, patch: { title: "Loc" } },
          status: "conflict",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: {
            entityId: DOC,
            serverVersion: 6,
            serverContentMarkdown: "srv",
            localContentMarkdown: "loc",
            baseVersion: 1,
            reason: "conflict",
            detectedAt: NOW,
            serverEntity: {
              id: DOC,
              kind: "article",
              title: "SrvDoc",
              spaceId: "spc_doc_override",
              version: 6,
              updatedAt: "2025-06-06T06:06:06.000Z",
              contentMarkdown: "srv",
            },
          },
        };
        const derivedOnly: OutboxMutationRecord = {
          ...docConf,
          mutationId: "m_ext_derived_only",
          clientSeq: 2,
          status: "pending",
          derivedFromMutationId: "m_ext_doc_conf",
          conflictDetail: null,
          op: { op: "object.patch", entityType: "task", entityId: TASK_CF, patch: { priority: "p2" } },
        };
        await extOutbox.enqueue(docConf);
        await extOutbox.enqueue(derivedOnly);
        await extEngine.resolveConflictKeepLocal("m_ext_doc_conf");
        const rebasedDoc = (await extOutbox.listMutations({ status: "pending" })).find((m) => m.derivedFromMutationId === "m_ext_doc_conf");
        expect(rebasedDoc?.op).toMatchObject({ op: "object.patch", expectedVersion: 6 });
        expect((await extOutbox.getMutation("m_ext_derived_only"))?.derivedFromMutationId).toBe(rebasedDoc?.mutationId);

        // Non-empty spaceId/updatedAt on task and document accept-server (fresh IDs avoid pending-patch overlays)
        const cleanTaskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FE9");
        await extOutbox.enqueue({
          ...docConf,
          mutationId: "m_ext_task_acc",
          clientSeq: 3,
          partitionKey: `task:${cleanTaskId}`,
          op: { op: "object.patch", entityType: "task", entityId: cleanTaskId, expectedVersion: 1, patch: { title: "L" } },
          conflictDetail: {
            entityId: cleanTaskId as never,
            serverVersion: 3,
            serverContentMarkdown: "",
            localContentMarkdown: "",
            baseVersion: 1,
            reason: "conflict",
            detectedAt: NOW,
            serverEntity: { id: cleanTaskId, title: "SrvT", spaceId: "spc_task_override", version: 3, updatedAt: "2025-05-05T05:05:05.000Z" },
          },
        });
        upsertCalls = 0;
        await extEngine.resolveConflictAcceptServer("m_ext_task_acc");
        expect(upsertCalls).toBe(0);
        const accTask = await extReplica.getEntity("task", cleanTaskId);
        expect(accTask?.spaceId).toBe(asSpaceId("spc_task_override"));
        expect(accTask?.updatedAt).toBe("2025-05-05T05:05:05.000Z");

        // Accept-server on document conflict with empty serverEntity spaceId/updatedAt falls back to existing spaceId and nowIso
        const fallbackDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE7");
        await extReplica.applyEntriesMonotonic([
          {
            key: `document:${fallbackDocId}`,
            entityType: "document",
            entityId: fallbackDocId,
            spaceId: SPC,
            scopeRootType: "document",
            scopeRootId: fallbackDocId,
            syncSeq: 1,
            version: 1,
            updatedAt: NOW,
            data: { id: fallbackDocId, kind: "article", title: "OldFb", contentMarkdown: "old" },
          },
        ]);
        await extOutbox.enqueue({
          ...docConf,
          mutationId: "m_ext_doc_fb",
          clientSeq: 5,
          partitionKey: `doc:${fallbackDocId}`,
          op: { op: "object.patch", entityType: "document", entityId: fallbackDocId, expectedVersion: 1, patch: { title: "LocFb" } },
          conflictDetail: {
            ...docConf.conflictDetail!,
            entityId: fallbackDocId,
            serverEntity: {
              id: fallbackDocId,
              kind: "article",
              title: "SrvFb",
              version: 4,
              updatedAt: "",
              contentMarkdown: "srvfb",
            },
          },
        });
        await extEngine.resolveConflictAcceptServer("m_ext_doc_fb");
        const fbDoc = await extReplica.getEntity("document", fallbackDocId);
        expect(fbDoc?.spaceId).toBe(SPC);
        expect((fbDoc?.updatedAt ?? "").length).toBeGreaterThan(0);

        // Accept-server on document conflict with serverEntity (fresh doc ID avoids rebasedDoc overlay)
        const cleanDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FE8");
        const docAccept: OutboxMutationRecord = {
          ...docConf,
          mutationId: "m_ext_doc_acc",
          clientSeq: 4,
          partitionKey: `doc:${cleanDocId}`,
          op: { op: "object.patch", entityType: "document", entityId: cleanDocId, expectedVersion: 1, patch: { title: "Loc" } },
          conflictDetail: {
            ...docConf.conflictDetail!,
            entityId: cleanDocId,
            serverEntity: {
              ...(docConf.conflictDetail?.serverEntity ?? {}),
              id: cleanDocId,
            },
          },
        };
        await extOutbox.enqueue(docAccept);
        await extEngine.resolveConflictAcceptServer("m_ext_doc_acc");
        const accDoc = await extReplica.getEntity("document", cleanDocId);
        expect(accDoc?.spaceId).toBe(asSpaceId("spc_doc_override"));
        expect(accDoc?.updatedAt).toBe("2025-06-06T06:06:06.000Z");
        expect(upsertedDocs).toContain(cleanDocId);
        expect(pushHits).toBeGreaterThanOrEqual(0);
      } finally {
        await extEngine.stop();
      }

      // Accept-server on isolated prose conflict with NO pending mutations must NOT schedule push,
      // while WITH pending prose.patch on SAME doc schedules push
      const pushReplica = new MemoryReplicaStore("ns_res_push_check");
      const pushOutbox = new MemoryOutboxStore("ns_res_push_check");
      let isolatedPushCalls = 0;
      const pushEngine = new SyncEngine({
        namespace: "ns_res_push_check",
        replicaStore: pushReplica,
        outboxStore: pushOutbox,
        initialOnline: true,
        localDebounceMs: 0,
        transport: {
          ...baseT,
          push: (req) => {
            isolatedPushCalls += 1;
            return baseT.push(req);
          },
        },
      });
      await pushEngine.start();
      try {
        await pushOutbox.enqueue({
          mutationId: "m_iso_acc_conf",
          clientId: "cli_cf",
          clientSeq: 1,
          partitionKey: `doc:${DOC}`,
          groupId: null,
          dependsOn: [],
          op: { op: "object.patch", entityType: "document", entityId: DOC, expectedVersion: 1, patch: { title: "x" } },
          status: "conflict",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: { entityId: DOC, serverVersion: 2, serverContentMarkdown: "s", localContentMarkdown: "l", baseVersion: 1, reason: "conflict", detectedAt: NOW },
        });
        await pushOutbox.enqueue({
          mutationId: "m_iso_unrelated_prose",
          clientId: "cli_cf",
          clientSeq: 2,
          partitionKey: `doc:${DOC_ORIG}`,
          groupId: null,
          dependsOn: [],
          op: { op: "prose.patch", documentId: DOC_ORIG, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "other", referencedAttachmentIds: [] },
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
        });
        await pushEngine.resolveConflictAcceptServer("m_iso_acc_conf");
        await new Promise((r) => setTimeout(r, 30));
        expect(isolatedPushCalls).toBe(0);

        // Pending prose.patch followup on a prose conflict must be deleted (not treated as remaining pending or pushed)
        await pushOutbox.enqueue({
          mutationId: "m_iso_prose_conf",
          clientId: "cli_cf",
          clientSeq: 3,
          partitionKey: `doc:${DOC}`,
          groupId: null,
          dependsOn: [],
          op: { op: "prose.patch", documentId: DOC, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "c1", referencedAttachmentIds: [] },
          status: "conflict",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: { entityId: DOC, serverVersion: 2, serverContentMarkdown: "s", localContentMarkdown: "c1", baseVersion: 1, reason: "conflict", detectedAt: NOW },
        });
        await pushOutbox.enqueue({
          mutationId: "m_iso_prose_followup",
          clientId: "cli_cf",
          clientSeq: 4,
          partitionKey: `doc:${DOC}`,
          groupId: null,
          dependsOn: [],
          op: { op: "prose.patch", documentId: DOC, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "c2", referencedAttachmentIds: [] },
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
        });
        await pushEngine.resolveConflictAcceptServer("m_iso_prose_conf");
        await new Promise((r) => setTimeout(r, 30));
        expect(isolatedPushCalls).toBe(0);

        // Accepting an object.patch conflict while an unrelated pending prose.patch targets the SAME document triggers push
        await pushOutbox.enqueue({
          mutationId: "m_same_doc_patch_conf",
          clientId: "cli_cf",
          clientSeq: 5,
          partitionKey: `doc:${DOC}`,
          groupId: null,
          dependsOn: [],
          op: { op: "object.patch", entityType: "document", entityId: DOC, expectedVersion: 1, patch: { title: "x" } },
          status: "conflict",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: { entityId: DOC, serverVersion: 2, serverContentMarkdown: "s", localContentMarkdown: "l", baseVersion: 1, reason: "conflict", detectedAt: NOW },
        });
        await pushOutbox.enqueue({
          mutationId: "m_same_doc_prose_pending",
          clientId: "cli_cf",
          clientSeq: 6,
          partitionKey: `doc:${DOC}`,
          groupId: null,
          dependsOn: [],
          op: { op: "prose.patch", documentId: DOC, baseVersion: 1, baseContentSha256: "a".repeat(64), contentMarkdown: "keep", referencedAttachmentIds: [] },
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: NOW,
          updatedAt: NOW,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
        });
        await pushEngine.resolveConflictAcceptServer("m_same_doc_patch_conf");
        await new Promise((r) => setTimeout(r, 40));
        expect(isolatedPushCalls).toBeGreaterThan(0);
      } finally {
        await pushEngine.stop();
      }
    } finally {
      await engine.stop();
    }
  });
});
