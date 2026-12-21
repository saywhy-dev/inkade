/** P0-04: outline.batch conflicts must stay in the outbox and close cleanly through all resolvers. */
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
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
import type { SyncTransport } from "../types/index.ts";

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
