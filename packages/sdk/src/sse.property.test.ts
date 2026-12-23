import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEventId,
  asOutlineNodeId,
  asSpaceId,
  type BatchOutlineNodesRequestInput,
  type BatchOutlineNodesResult,
  type InkadeEvent,
  type OutlineNode,
} from "@inkade/core";
import fc from "fast-check";
import { InkadeClient } from "./client.ts";
import type { FetchLike } from "./http-transport.ts";
import { MAX_OUTLINE_BATCH_OPS, OutlineBatchChunkError } from "./resources/outline.ts";
import { subscribeInkadeEvents } from "./sse.ts";
import { apiErrorResponse, FIXED_TEST_ISO, jsonResponse, makeTestEventBase } from "./test-helpers/index.ts";

const PBT_SSE = { seed: 42, numRuns: 100 } as const;
const PBT_BATCH = { seed: 42, numRuns: 80 } as const;

const UTF8_SEGMENTS = [
  "ascii-plain",
  "中文知识库同步",
  "日本語テスト",
  "🚀🎉🧪✨",
  "混合CJK与🔥Emoji\n换行与\"引号\"\\反斜杠",
  "café résumé naïve",
  "👨‍👩‍👧‍👦",
] as const;

const utf8TextArb = fc
  .array(
    fc.oneof(
      fc.constantFrom(...UTF8_SEGMENTS),
      fc.string({ minLength: 0, maxLength: 24 }),
    ),
    { minLength: 1, maxLength: 4 },
  )
  .map((parts) => parts.join(" "));

async function consumeSseByteChunks(chunks: readonly Uint8Array[]): Promise<{
  readonly events: InkadeEvent[];
  readonly errors: unknown[];
  readonly lastEventId: string | null;
}> {
  const events: InkadeEvent[] = [];
  const errors: unknown[] = [];

  return new Promise((resolve) => {
    let settled = false;
    let subscription: ReturnType<typeof subscribeInkadeEvents> | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      const finalLastEventId = subscription?.lastEventId ?? null;
      subscription?.unsubscribe();
      resolve({ events, errors, lastEventId: finalLastEventId });
    };

    const fetchFn: FetchLike = () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) {
            if (chunk.byteLength > 0) {
              controller.enqueue(chunk);
            }
          }
          controller.close();
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    subscription = subscribeInkadeEvents(
      {
        baseUrl: "http://127.0.0.1:3456",
        fetch: fetchFn,
        initialRetryDelayMs: 1_000,
      },
      {
        onEvent: (event) => events.push(event),
        onError: (err) => errors.push(err),
        onReconnect: () => finish(),
        onFatal: () => finish(),
      },
    );
  });
}

function sliceByOffsets(bytes: Uint8Array, rawCutPoints: readonly number[]): Uint8Array[] {
  if (bytes.byteLength === 0) return [];
  const cuts = [...new Set(rawCutPoints.map((n) => Math.max(1, Math.min(bytes.byteLength - 1, n))))]
    .filter((n) => n > 0 && n < bytes.byteLength)
    .sort((a, b) => a - b);

  const chunks: Uint8Array[] = [];
  let prev = 0;
  for (const cut of cuts) {
    chunks.push(bytes.subarray(prev, cut));
    prev = cut;
  }
  chunks.push(bytes.subarray(prev));
  return chunks;
}

const DOC_ID = asDocumentId("doc_pbt_outline");

interface OutlineServerModel {
  applyBatch(input: BatchOutlineNodesRequestInput): BatchOutlineNodesResult;
  snapshotNodes(): OutlineNode[];
}

/**
 * Mirrors server `/api/v1/outline-nodes/batch` semantics: resolves `tempId`s only within a single
 * HTTP request and rejects unknown references across request boundaries unless rewritten by SDK.
 */
function createOutlineBatchModel(initialNodes: readonly OutlineNode[]): OutlineServerModel {
  const nodes = new Map<string, OutlineNode>(initialNodes.map((n) => [n.id, { ...n }]));
  let nextSeq = initialNodes.length;

  const applyBatch = (input: BatchOutlineNodesRequestInput): BatchOutlineNodesResult => {
    const localTempIds: Record<string, string> = {};
    const resolve = (ref: string | null | undefined): string | null => {
      if (ref === null || ref === undefined) return null;
      return localTempIds[ref] ?? ref;
    };
    const requireNode = (ref: string | null | undefined): string | null => {
      const id = resolve(ref);
      if (id !== null && !nodes.has(id)) {
        throw new Error(`unknown node ref: ${ref}`);
      }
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
        const id = `nod_srv_${++nextSeq}`;
        const node: OutlineNode = {
          id: asOutlineNodeId(id),
          documentId: DOC_ID,
          parentNodeId: parentNodeId === null ? null : asOutlineNodeId(parentNodeId),
          orderKey: op.orderKey ?? "a0",
          contentMarkdown: op.contentMarkdown,
          contentText: op.contentMarkdown,
          checked: op.checked ?? null,
          collapsed: op.collapsed ?? false,
          authorType: op.authorType ?? "human",
          authorId: null,
          sourceBindingId: null,
          ...(mirrorOfNodeId !== null ? { mirrorOfNodeId: asOutlineNodeId(mirrorOfNodeId) } : {}),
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
          ...(op.contentMarkdown !== undefined
            ? { contentMarkdown: op.contentMarkdown, contentText: op.contentMarkdown }
            : {}),
          ...(op.checked !== undefined ? { checked: op.checked } : {}),
          ...(op.collapsed !== undefined ? { collapsed: op.collapsed } : {}),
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
          ...(op.orderKey !== undefined ? { orderKey: op.orderKey } : {}),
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
      nodes: [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
    };
  };

  return {
    applyBatch,
    snapshotNodes: () => [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

interface GeneratedBatchScenario {
  readonly initialNodes: readonly OutlineNode[];
  readonly operations: BatchOutlineNodesRequestInput["operations"];
}

const crossChunkBatchScenarioArb: fc.Arbitrary<GeneratedBatchScenario> = fc
  .record({
    totalOps: fc.oneof(
      fc.integer({ min: MAX_OUTLINE_BATCH_OPS + 1, max: MAX_OUTLINE_BATCH_OPS + 40 }),
      fc.integer({ min: MAX_OUTLINE_BATCH_OPS * 2 + 1, max: MAX_OUTLINE_BATCH_OPS * 2 + 25 }),
    ),
    patternSeed: fc.array(fc.integer({ min: 0, max: 99 }), { minLength: 24, maxLength: 24 }),
  })
  .map(({ totalOps, patternSeed }) => {
    const initialNodes: OutlineNode[] = [
      {
        id: asOutlineNodeId("nod_init_1"),
        documentId: DOC_ID,
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Initial root",
        contentText: "Initial root",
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
      },
    ];

    const liveRefs: string[] = ["nod_init_1"];
    const parentOf = new Map<string, string | null>([["nod_init_1", null]]);
    const childCount = new Map<string, number>([["nod_init_1", 0]]);
    const operations: Array<BatchOutlineNodesRequestInput["operations"][number]> = [];

    const isAncestor = (candidateAncestor: string, node: string): boolean => {
      let cur: string | null | undefined = node;
      while (cur) {
        if (cur === candidateAncestor) return true;
        cur = parentOf.get(cur) ?? null;
      }
      return false;
    };

    for (let i = 0; i < totalOps; i += 1) {
      const roll = patternSeed[i % patternSeed.length]! + (i % 7);
      const nearBoundary = i >= MAX_OUTLINE_BATCH_OPS - 2 && i <= MAX_OUTLINE_BATCH_OPS + 6;
      const mode = i < 6 ? 0 : nearBoundary ? roll % 4 : roll % 10;

      if (mode === 1 && liveRefs.length >= 2) {
        // Update an earlier node (frequently created in an earlier chunk) with cross-chunk mirrorOfNodeId
        const target = liveRefs[i % liveRefs.length]!;
        const mirror = liveRefs[(i * 3 + 1) % liveRefs.length]!;
        operations.push({
          op: "update",
          nodeId: asOutlineNodeId(target),
          contentMarkdown: `Edited #${i}`,
          ...(mirror !== target ? { mirrorOfNodeId: mirror } : {}),
        });
        continue;
      }

      if (mode === 2 && liveRefs.length >= 3) {
        // Move a node under an earlier non-descendant parent, with afterNodeId ref
        const target = liveRefs[liveRefs.length - 1]!;
        const candidateParent = liveRefs[i % Math.max(1, liveRefs.length - 1)]!;
        const afterRef = liveRefs[(i + 1) % Math.max(1, liveRefs.length - 1)]!;
        const safeParent =
          candidateParent !== target && !isAncestor(target, candidateParent)
            ? candidateParent
            : null;
        const oldParent = parentOf.get(target) ?? null;
        if (oldParent) childCount.set(oldParent, Math.max(0, (childCount.get(oldParent) ?? 1) - 1));
        parentOf.set(target, safeParent);
        if (safeParent) childCount.set(safeParent, (childCount.get(safeParent) ?? 0) + 1);
        operations.push({
          op: "move",
          nodeId: asOutlineNodeId(target),
          parentNodeId: safeParent,
          ...(afterRef !== target ? { afterNodeId: afterRef } : {}),
        });
        continue;
      }

      if (mode === 3 && liveRefs.length >= 4) {
        // Delete a leaf node so subsequent references stay valid
        const leafIdx = liveRefs.findIndex((id, idx) => idx > 0 && (childCount.get(id) ?? 0) === 0);
        if (leafIdx >= 0) {
          const leafId = liveRefs[leafIdx]!;
          const oldParent = parentOf.get(leafId) ?? null;
          if (oldParent) childCount.set(oldParent, Math.max(0, (childCount.get(oldParent) ?? 1) - 1));
          liveRefs.splice(leafIdx, 1);
          parentOf.delete(leafId);
          childCount.delete(leafId);
          operations.push({ op: "delete", nodeId: asOutlineNodeId(leafId) });
          continue;
        }
      }

      // Default: create a new node referencing earlier temp/real ids (including cross-chunk parents)
      const tempId = `tmp_pbt_${i}`;
      const parentRef = roll % 5 === 0 ? null : liveRefs[i % liveRefs.length]!;
      const siblingRef = liveRefs[(i * 2) % liveRefs.length]!;
      parentOf.set(tempId, parentRef);
      childCount.set(tempId, 0);
      if (parentRef) childCount.set(parentRef, (childCount.get(parentRef) ?? 0) + 1);
      liveRefs.push(tempId);
      operations.push({
        op: "create",
        tempId,
        parentNodeId: parentRef,
        ...(roll % 3 === 0 ? { afterNodeId: siblingRef } : {}),
        contentMarkdown: `Node ${i}`,
      });
    }

    return { initialNodes, operations };
  });

describe("packages/sdk SSE & chunked outline batch property-based invariants", () => {
  test("SSE parsing under arbitrary byte-level chunk splits (including mid-CJK/Emoji/CRLF) matches single-chunk parsing exactly", async () => {
    const encoder = new TextEncoder();

    const eventSpecArb = fc.record({
      entityId: utf8TextArb,
      action: fc.constantFrom<"created" | "updated" | "deleted">("created", "updated", "deleted"),
      explicitId: fc.boolean(),
      crlf: fc.boolean(),
      withComment: fc.boolean(),
    });

    await fc.assert(
      fc.asyncProperty(
        fc.array(eventSpecArb, { minLength: 1, maxLength: 6 }),
        fc.array(fc.integer({ min: 1, max: 2048 }), { minLength: 1, maxLength: 24 }),
        async (eventSpecs, rawCuts) => {
          const expectedEvents: InkadeEvent<"entity.changed">[] = eventSpecs.map((spec, idx) => ({
            ...makeTestEventBase({
              seq: idx + 1,
              eventId: asEventId(`evt_pbt_${idx + 1}`),
              spaceId: asSpaceId("spc_pbt"),
              actorType: "human",
            }),
            type: "entity.changed",
            payload: {
              entity: "space",
              action: spec.action,
              entityId: spec.entityId,
              entitySubtype: null,
              target: null,
              relatedDocumentId: null,
              commentId: null,
              taskId: null,
              projectId: null,
              targetTokenId: null,
              targetUserId: null,
              meta: null,
            },
          }));

          let rawStream = "";
          for (let i = 0; i < eventSpecs.length; i += 1) {
            const spec = eventSpecs[i]!;
            const evt = expectedEvents[i]!;
            const nl = spec.crlf ? "\r\n" : "\n";
            if (spec.withComment) {
              rawStream += `: keepalive-${i} 中文🚀${nl}`;
            }
            if (spec.explicitId) {
              rawStream += `id: ${evt.seq}${nl}`;
            }
            rawStream += `data: ${JSON.stringify(evt)}${nl}${nl}`;
          }

          const fullBytes = encoder.encode(rawStream);
          // Map cuts into exact byte positions across the UTF-8 byte array (intentionally slicing mid-codepoint)
          const mappedCuts = rawCuts.map((n) => (n % Math.max(1, fullBytes.byteLength - 1)) + 1);
          const slicedChunks = sliceByOffsets(fullBytes, mappedCuts);

          const single = await consumeSseByteChunks([fullBytes]);
          const chunked = await consumeSseByteChunks(slicedChunks);

          expect(single.errors).toEqual([]);
          expect(chunked.errors).toEqual([]);
          expect(single.events).toEqual(expectedEvents);
          expect(chunked.events).toEqual(single.events);
          expect(chunked.lastEventId).toBe(single.lastEventId);
          expect(chunked.lastEventId).toBe(String(expectedEvents.length));
        },
      ),
      PBT_SSE,
    );
  });

  test("chunked outlineNodes.batch (>450 ops) is state-isomorphic to single-shot execution", async () => {
    await fc.assert(
      fc.asyncProperty(crossChunkBatchScenarioArb, async ({ initialNodes, operations }) => {
        // 1. Oracle: execute entire batch atomically in a single request
        const oracleModel = createOutlineBatchModel(initialNodes);
        const singleResult = oracleModel.applyBatch({
          documentId: DOC_ID,
          operations,
        });

        // 2. SUT: execute through InkadeClient.outlineNodes.batch with real chunking & tempId rewriting
        const chunkedModel = createOutlineBatchModel(initialNodes);
        const receivedChunks: BatchOutlineNodesRequestInput[] = [];
        const fetchFn: FetchLike = (_input, init) => {
          const body = JSON.parse(
            typeof init?.body === "string" ? init.body : "{}",
          ) as BatchOutlineNodesRequestInput;
          receivedChunks.push(body);
          try {
            return Promise.resolve(jsonResponse(chunkedModel.applyBatch(body), 200));
          } catch (error) {
            return Promise.resolve(
              apiErrorResponse(400, "BAD_REQUEST", error instanceof Error ? error.message : String(error)),
            );
          }
        };
        const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: fetchFn });
        const chunkedResult = await client.outlineNodes.batch({
          documentId: DOC_ID,
          operations,
        });

        const expectedChunks = Math.ceil(operations.length / MAX_OUTLINE_BATCH_OPS);
        expect(receivedChunks).toHaveLength(expectedChunks);
        for (const chunk of receivedChunks) {
          expect(chunk.operations.length).toBeLessThanOrEqual(MAX_OUTLINE_BATCH_OPS);
          expect(chunk.documentId).toBe(DOC_ID);
        }

        expect(chunkedResult.documentId).toBe(singleResult.documentId);
        expect(chunkedResult.tempIdMap).toEqual(singleResult.tempIdMap);
        expect(chunkedResult.created).toEqual(singleResult.created);
        expect(chunkedResult.updated).toEqual(singleResult.updated);
        expect(chunkedResult.moved).toEqual(singleResult.moved);
        expect(chunkedResult.deletedIds).toEqual(singleResult.deletedIds);
        expect(chunkedResult.nodes).toEqual(singleResult.nodes);
        expect(chunkedModel.snapshotNodes()).toEqual(oracleModel.snapshotNodes());
      }),
      PBT_BATCH,
    );
  });

  test("chunk failure throws OutlineBatchChunkError whose partialResult matches exact prefix state", async () => {
    await fc.assert(
      fc.asyncProperty(
        crossChunkBatchScenarioArb,
        fc.integer({ min: 0, max: 2 }),
        async ({ initialNodes, operations }, failSeed) => {
          const totalChunks = Math.ceil(operations.length / MAX_OUTLINE_BATCH_OPS);
          const failChunkIndex = failSeed % totalChunks;

          const chunkedModel = createOutlineBatchModel(initialNodes);
          let callIdx = 0;
          const fetchFn: FetchLike = (_input, init) => {
            const currentCall = callIdx++;
            if (currentCall === failChunkIndex) {
              return Promise.resolve(apiErrorResponse(503, "UNAVAILABLE", "Simulated chunk fail"));
            }
            const body = JSON.parse(
              typeof init?.body === "string" ? init.body : "{}",
            ) as BatchOutlineNodesRequestInput;
            return Promise.resolve(jsonResponse(chunkedModel.applyBatch(body), 200));
          };
          const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: fetchFn });

          let caught: unknown;
          try {
            await client.outlineNodes.batch({ documentId: DOC_ID, operations });
          } catch (err) {
            caught = err;
          }

          expect(caught).toBeInstanceOf(OutlineBatchChunkError);
          const chunkErr = caught as OutlineBatchChunkError;
          expect(chunkErr.failedChunkIndex).toBe(failChunkIndex);
          expect(chunkErr.totalChunks).toBe(totalChunks);
          expect(chunkErr.operationCount).toBe(operations.length);

          // Compare partialResult against executing only the committed prefix operations
          const committedOps = operations.slice(0, failChunkIndex * MAX_OUTLINE_BATCH_OPS);
          if (committedOps.length === 0) {
            expect(chunkErr.partialResult.documentId).toBeNull();
            expect(chunkErr.partialResult.created).toEqual([]);
            expect(chunkErr.partialResult.nodes).toEqual([]);
          } else {
            const prefixOracle = createOutlineBatchModel(initialNodes);
            const expectedPrefix = prefixOracle.applyBatch({
              documentId: DOC_ID,
              operations: committedOps,
            });
            expect(chunkErr.partialResult.documentId).toBe(DOC_ID);
            expect(chunkErr.partialResult.tempIdMap).toEqual(expectedPrefix.tempIdMap);
            expect(chunkErr.partialResult.created).toEqual(expectedPrefix.created);
            expect(chunkErr.partialResult.updated).toEqual(expectedPrefix.updated);
            expect(chunkErr.partialResult.moved).toEqual(expectedPrefix.moved);
            expect(chunkErr.partialResult.deletedIds).toEqual(expectedPrefix.deletedIds);
            expect(chunkErr.partialResult.nodes).toEqual(expectedPrefix.nodes);
          }
        },
      ),
      PBT_BATCH,
    );
  });
});
