import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesRequestInput,
  type BatchOutlineNodesResult,
  type OutlineNode,
} from "@inkade/core";
import { InkadeClient } from "../client.ts";
import type { FetchLike } from "../http-transport.ts";
import { MAX_OUTLINE_BATCH_OPS, OutlineBatchChunkError } from "./outline.ts";

const DOC_ID = asDocumentId("doc_tree");
const NOW = "2026-12-01T00:00:00.000Z";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Minimal stand-in for the real `/api/v1/outline-nodes/batch` handler: it resolves temp ids only
 * within one request and rejects unknown node references, exactly like the server does.
 */
function createFakeOutlineBatchServer(options: { failOnRequestIndex?: number } = {}) {
  const requests: BatchOutlineNodesRequestInput[] = [];
  const nodes = new Map<string, OutlineNode>();
  let nextId = 0;

  const applyBatch = (input: BatchOutlineNodesRequestInput): BatchOutlineNodesResult => {
    const localTempIds: Record<string, string> = {};
    const resolve = (ref: string | null | undefined): string | null => {
      if (ref === null || ref === undefined) return null;
      return localTempIds[ref] ?? ref;
    };
    const requireNode = (ref: string | null | undefined): string | null => {
      const id = resolve(ref);
      if (id !== null && !nodes.has(id)) throw new Error(`unknown node ref: ${ref}`);
      return id;
    };

    const created: OutlineNode[] = [];
    const updated: OutlineNode[] = [];
    const moved: OutlineNode[] = [];
    const deletedIds: OutlineNode["id"][] = [];

    for (const op of input.operations) {
      if (op.op === "create") {
        const parentNodeId = requireNode(op.parentNodeId);
        requireNode(op.afterNodeId);
        requireNode(op.beforeNodeId);
        const mirrorOfNodeId = requireNode(op.mirrorOfNodeId);
        const id = `nod_${++nextId}`;
        const node: OutlineNode = {
          id: asOutlineNodeId(id),
          documentId: DOC_ID,
          parentNodeId: parentNodeId === null ? null : asOutlineNodeId(parentNodeId),
          orderKey: "a0",
          contentMarkdown: op.contentMarkdown,
          contentText: op.contentMarkdown,
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          ...(mirrorOfNodeId !== null ? { mirrorOfNodeId: asOutlineNodeId(mirrorOfNodeId) } : {}),
          createdAt: NOW,
          updatedAt: NOW,
          deletedAt: null,
        };
        nodes.set(id, node);
        if (op.tempId) localTempIds[op.tempId] = id;
        created.push(node);
        continue;
      }

      if (op.op === "update") {
        const targetId = requireNode(op.nodeId);
        const existing = targetId === null ? undefined : nodes.get(targetId);
        if (!existing) throw new Error(`unknown node ref: ${op.nodeId}`);
        const mirrorOfNodeId = requireNode(op.mirrorOfNodeId);
        const node: OutlineNode = {
          ...existing,
          ...(op.contentMarkdown !== undefined ? { contentMarkdown: op.contentMarkdown } : {}),
          ...(op.mirrorOfNodeId !== undefined && mirrorOfNodeId !== null
            ? { mirrorOfNodeId: asOutlineNodeId(mirrorOfNodeId) }
            : {}),
        };
        nodes.set(node.id, node);
        updated.push(node);
        continue;
      }

      if (op.op === "move") {
        const targetId = requireNode(op.nodeId);
        const existing = targetId === null ? undefined : nodes.get(targetId);
        if (!existing) throw new Error(`unknown node ref: ${op.nodeId}`);
        const parentNodeId = requireNode(op.parentNodeId);
        requireNode(op.afterNodeId);
        requireNode(op.beforeNodeId);
        const node: OutlineNode = {
          ...existing,
          parentNodeId: parentNodeId === null ? null : asOutlineNodeId(parentNodeId),
        };
        nodes.set(node.id, node);
        moved.push(node);
        continue;
      }

      const targetId = requireNode(op.nodeId);
      if (targetId === null || !nodes.has(targetId)) {
        throw new Error(`unknown node ref: ${op.nodeId}`);
      }
      nodes.delete(targetId);
      deletedIds.push(asOutlineNodeId(targetId));
    }

    return {
      documentId: DOC_ID,
      tempIdMap: Object.fromEntries(
        Object.entries(localTempIds).map(([tempId, id]) => [tempId, asOutlineNodeId(id)]),
      ),
      created,
      updated,
      moved,
      deletedIds,
      nodes: [...nodes.values()],
    };
  };

  const fetchFn: FetchLike = (_input, init) => {
    const requestIndex = requests.length;
    const rawBody = init?.body;
    const body = JSON.parse(
      typeof rawBody === "string" ? rawBody : "{}",
    ) as BatchOutlineNodesRequestInput;
    requests.push(body);
    if (options.failOnRequestIndex === requestIndex) {
      return Promise.resolve(
        jsonResponse(500, { error: { code: "INTERNAL_ERROR", message: "chunk failed" } }),
      );
    }
    try {
      return Promise.resolve(jsonResponse(200, applyBatch(body)));
    } catch (error) {
      return Promise.resolve(
        jsonResponse(400, {
          error: {
            code: "BAD_REQUEST",
            message: error instanceof Error ? error.message : String(error),
          },
        }),
      );
    }
  };

  return {
    fetchFn,
    requests,
    nodeCount: () => nodes.size,
    client: new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: fetchFn }),
  };
}

/** 1000 pre-order ops: chunk 0 = 0..449, chunk 1 = 450..899, chunk 2 = 900..999. */
function buildTreeOperations(): BatchOutlineNodesRequestInput["operations"] {
  const operations: BatchOutlineNodesRequestInput["operations"] = [];
  for (let i = 0; i < 448; i++) {
    operations.push({
      op: "create",
      tempId: `tmp_${i}`,
      parentNodeId: i === 0 ? null : `tmp_${i - 1}`,
      contentMarkdown: `Node ${i}`,
    });
  }
  operations.push({
    op: "update",
    nodeId: asOutlineNodeId("tmp_0"),
    contentMarkdown: "Root edited",
  }); // 448
  operations.push({ op: "move", nodeId: asOutlineNodeId("tmp_447"), parentNodeId: null }); // 449
  operations.push({
    op: "create",
    tempId: "tmp_450",
    parentNodeId: "tmp_447", // created in chunk 0: must be rewritten to the server id
    contentMarkdown: "Cross chunk",
  }); // 450
  operations.push({
    op: "update",
    nodeId: asOutlineNodeId("tmp_0"),
    mirrorOfNodeId: "tmp_447",
  }); // 451
  for (let i = 452; i <= 999; i++) {
    operations.push({
      op: "create",
      tempId: `tmp_${i}`,
      parentNodeId: i === 452 ? "tmp_450" : `tmp_${i - 1}`,
      contentMarkdown: `Node ${i}`,
    });
  }
  return operations;
}

describe("packages/sdk outlineNodes.batch chunking", () => {
  test("keeps a single request unchanged when the batch fits one chunk", async () => {
    const server = createFakeOutlineBatchServer();
    const result = await server.client.outlineNodes.batch({
      documentId: DOC_ID,
      operations: [
        { op: "create", tempId: "tmp_a", parentNodeId: null, contentMarkdown: "A" },
        { op: "create", tempId: "tmp_b", parentNodeId: "tmp_a", contentMarkdown: "B" },
      ],
    });

    expect(MAX_OUTLINE_BATCH_OPS).toBe(450);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]!.operations[1]).toMatchObject({
      op: "create",
      parentNodeId: "tmp_a",
    });
    expect(result.created).toHaveLength(2);
  });

  test("splits >450 ops into sequential chunks and rewrites temp ids across chunk boundaries", async () => {
    const server = createFakeOutlineBatchServer();
    const result = await server.client.outlineNodes.batch({
      documentId: DOC_ID,
      operations: buildTreeOperations(),
    });

    expect(server.requests).toHaveLength(3);
    expect(server.requests.map((request) => request.operations.length)).toEqual([450, 450, 100]);
    expect(server.requests.every((request) => request.documentId === DOC_ID)).toBe(true);
    expect(server.nodeCount()).toBe(997);

    expect(result.documentId).toBe(DOC_ID);
    expect(Object.keys(result.tempIdMap)).toHaveLength(997);
    expect(result.created).toHaveLength(997);
    expect(result.updated).toHaveLength(2);
    expect(result.moved).toHaveLength(1);
    expect(result.nodes).toHaveLength(997);

    const chunk1 = server.requests[1]!;
    expect(chunk1.operations[0]).toMatchObject({
      op: "create",
      tempId: "tmp_450",
      parentNodeId: "nod_448",
    });
    expect(result.tempIdMap.tmp_447).toBe(asOutlineNodeId("nod_448"));

    expect(chunk1.operations[1]).toMatchObject({
      op: "update",
      nodeId: "nod_1",
      mirrorOfNodeId: "nod_448",
    });

    // Ops inside chunk 0 still use temp ids; the server resolves them in-request.
    expect(server.requests[0]!.operations[449]).toMatchObject({
      op: "move",
      nodeId: "tmp_447",
    });
  });

  test("throws OutlineBatchChunkError carrying committed state when a later chunk fails", async () => {
    const server = createFakeOutlineBatchServer({ failOnRequestIndex: 1 });
    let thrown: unknown;
    try {
      await server.client.outlineNodes.batch({
        documentId: DOC_ID,
        operations: buildTreeOperations(),
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(OutlineBatchChunkError);
    const chunkError = thrown as OutlineBatchChunkError;
    expect(chunkError.failedChunkIndex).toBe(1);
    expect(chunkError.totalChunks).toBe(3);
    expect(chunkError.operationCount).toBe(1_000);
    expect((chunkError.cause as { status?: number }).status).toBe(500);

    // Everything chunk 0 committed is reported back so callers can preserve the rest locally.
    expect(chunkError.partialResult.documentId).toBe(DOC_ID);
    expect(chunkError.partialResult.created).toHaveLength(448);
    expect(chunkError.partialResult.updated).toHaveLength(1);
    expect(chunkError.partialResult.moved).toHaveLength(1);
    expect(chunkError.partialResult.deletedIds).toEqual([]);
    expect(Object.keys(chunkError.partialResult.tempIdMap)).toHaveLength(448);
    expect(chunkError.partialResult.tempIdMap.tmp_447).toBe(asOutlineNodeId("nod_448"));
    expect(chunkError.partialResult.nodes).toHaveLength(448);

    expect(server.requests).toHaveLength(2);
    expect(server.nodeCount()).toBe(448);
  });
});
