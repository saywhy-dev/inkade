/** P0-04: outline.batch conflicts must stay in the outbox and close cleanly through all resolvers. */
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  createClientDeterministicId,
  ENTITY_TYPE_MANIFEST_HASH,
  ID_PREFIXES,
  type OutlineNode,
  type SyncChecksumsRequest,
  type SyncChecksumsResponse,
  type SyncOutlineBatchOperation,
  type SyncPullRequest,
  type SyncPullResponse,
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
};
const LOCAL_MARKDOWN = "OFFLINE_M22";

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

function conflictTransport(): SyncTransport {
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
            conflict: {
              reason: "outline_field_diverged",
              baseVersion: 1,
              serverVersion: 2,
              ancestorMarkdown: "v5 decision",
              serverMarkdown: SERVER_NODE.contentMarkdown,
              localMarkdown: LOCAL_MARKDOWN,
              serverUpdatedAt: SERVER_NODE.updatedAt,
              entityId: DOC,
              nodeId: NODE,
              outline: {
                documentId: DOC,
                nodeId: NODE,
                kind: "field_diverged",
                fields: [{ field: "contentMarkdown", baseValue: "v5 decision", serverValue: "WebDecision93", localValue: LOCAL_MARKDOWN }],
                baseVersion: 1,
                serverVersion: 2,
                serverUpdatedAt: SERVER_NODE.updatedAt,
                serverNode: SERVER_NODE,
                baseContentMarkdown: "v5 decision",
                serverContentMarkdown: SERVER_NODE.contentMarkdown,
                localContentMarkdown: LOCAL_MARKDOWN,
              },
            },
          };
        }
        return { mutationId: m.mutationId, status: "applied", canonicalEntityId: DOC, newVersion: 3, syncSeq: 7 };
      });
      return Promise.resolve({
        protocolVersion: 2,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "evt_1",
        serverCurrentSeq: 7,
        results,
      });
    },
    pull(req: SyncPullRequest): Promise<SyncPullResponse> {
      return Promise.resolve({
        protocolVersion: 2,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        serverInstanceId: "srv_1",
        syncEpoch: "evt_1",
        serverCurrentSeq: req.lastSyncSeq,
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

async function setup() {
  const outbox = new MemoryOutboxStore("ns_p0_04_outbox");
  const replica = new MemoryReplicaStore("ns_p0_04_replica");
  const engine = new SyncEngine({
    namespace: `ns_p0_04_${createClientDeterministicId(ID_PREFIXES.event)}`,
    replicaStore: replica,
    outboxStore: outbox,
    transport: conflictTransport(),
    now: () => 50_000,
  });
  await engine.start();
  const mutation = await engine.enqueueMutation({
    kind: "outline.batch",
    entityId: DOC,
    operations: [makeOutlineOperation()],
  });
  await engine.syncNow();
  const conflicts = await outbox.listMutations({ status: "conflict" });
  expect(conflicts).toHaveLength(1);
  return { engine, outbox, replica, mutationId: mutation.mutationId, conflict: conflicts[0]! };
}

describe("P0-04 outline conflict resolution", () => {
  test("outline.batch conflict is stored with both sides and node-level metadata", async () => {
    const { conflict } = await setup();
    expect(conflict.op.kind).toBe("outline.batch");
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
    expect(op.kind).toBe("outline.batch");
    if (op.kind !== "outline.batch") return;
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
    expect(op.kind).toBe("outline.batch");
    if (op.kind !== "outline.batch") return;
    const subOp = op.operations[0]!;
    expect(subOp.op).toBe("update");
    if (subOp.op !== "update") return;
    expect(subOp.contentMarkdown).toBe("merged decision");
    expect(subOp.baseFields?.contentMarkdown).toBe("WebDecision93");
  });

  test("duplicate-as-new creates an atomic copy with the local outline content", async () => {
    const { engine, outbox, mutationId } = await setup();
    await engine.resolveConflictDuplicateAsNew(mutationId, {
      spaceId: asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1"),
      title: "Recovered OFFLINE_M22",
      kind: "article",
    });
    expect(await outbox.getMutation(mutationId)).toBeNull();
    const pending = await outbox.listMutations({ status: "pending" });
    expect(pending).toHaveLength(1);
    const op = pending[0]!.op;
    expect(op.kind).toBe("document.create");
    if (op.kind !== "document.create") return;
    expect(op.entityId).not.toBe(DOC);
    expect(op.input.contentMarkdown).toBe(LOCAL_MARKDOWN);
    expect(op.input.sourceMeta?.duplicateOf).toBe(DOC);
  });
});
