import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  OUTLINE_BATCH_MAX_OPS,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_JSON_BODY_MAX_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type { OutboxMutationRecord, SyncTransport } from "../types/index.ts";
import { SyncEngine } from "./engine.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import { runPushPhase } from "./engine-push-phase.ts";
import { markBatchInFlight, matchesFrozenMutationRecord } from "./engine-push-wire.ts";
import { EngineTimerController } from "./engine-timers.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { derivePartitionKey, evaluatePushBatchFeasibility, evaluatePushUnitFeasibility, findOversizedPushUnit, packPushBatch } from "./partitioner.ts";

const SPC = asSpaceId("spc_settle");
const DOC_A = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_B = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA2");

function makeReadyMeta() {
  return {
    key: "primary" as const,
    syncEpoch: "ep_settle",
    lastSeq: 1,
    scopeHash: "scope_settle",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: 999_999,
    lastPullAt: 1,
    lastPushAt: 1,
    serverInstanceId: "srv_1",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 3,
  };
}

function makeTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return {
    push: (req: SyncPushRequest): Promise<SyncPushResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_settle",
        serverCurrentSeq: 2,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          newVersion: 2,
        })),
        workspaceSchemaVersion: 3,
      }),
    pull: () =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 3,
        serverInstanceId: "srv_1",
        syncEpoch: "ep_settle",
        serverCurrentSeq: 2,
        scopeHash: "scope_settle",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 2,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      }),
    checksums: () =>
      Promise.resolve({ syncEpoch: "ep_settle", serverCurrentSeq: 2, stale: false, buckets: [] }),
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
    ...overrides,
  };
}

function makeRecord(
  mutationId: string,
  clientSeq: number,
  op: OutboxMutationRecord["op"],
  overrides?: Partial<OutboxMutationRecord>,
): OutboxMutationRecord {
  return {
    mutationId,
    clientId: "cli_legacy",
    clientSeq,
    partitionKey: overrides?.partitionKey ?? derivePartitionKey(op),
    dependsOn: overrides?.dependsOn ?? [],
    op,
    status: overrides?.status ?? "pending",
    retryCount: overrides?.retryCount ?? 0,
    nextRetryAt: overrides?.nextRetryAt ?? 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...(overrides?.groupId !== undefined ? { groupId: overrides.groupId } : {}),
  };
}

describe("A2a sync settlement & budget invariants", () => {
  test("independent staged intents larger in aggregate than a single group progress through freeze and push", async () => {
    const namespace = "ns_mixed_expand";
    const outboxStore = new MemoryOutboxStore(namespace);
    const replicaStore = new MemoryReplicaStore(namespace);
    await replicaStore.putMeta(makeReadyMeta());
    const contentMarkdown = "界".repeat(1_400_000);
    const rows = Array.from({ length: 9 }, (_, i) => makeRecord("mix_" + i, i + 1, {
      op: "object.upsert", entityType: "document", entityId: asDocumentId("doc_mix_" + i),
      payload: { spaceId: SPC, kind: "article", title: "Independent", contentMarkdown },
    }));
    expect(new TextEncoder().encode(contentMarkdown).length * rows.length).toBeGreaterThan(32 * 1024 * 1024);
    for (const row of rows) await outboxStore.enqueue(row);
    const sent: string[] = [];
    const control = makeTransport();
    const transport = makeTransport({
      push: (req) => {
        sent.push(...req.mutations.map((m) => m.mutationId));
        return control.push(req);
      },
    });
    const ctx = createEngineContext(
      { namespace, outboxStore, replicaStore, transport, initialOnline: true, now: () => 5_000 },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(), refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(), enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(), getLocalDraftCompatibilityInfos: () => [],
      },
    );
    // Bound a no-progress loop without relying on a timer firing between microtasks.
    let iterations = 0;
    await runPushPhase({ ...ctx, canHitNetwork: () => ++iterations <= 2 });
    expect(sent).toEqual(rows.map((row) => row.mutationId));
    expect(await outboxStore.listMutations()).toHaveLength(0);
    expect(await outboxStore.listDeadLetters()).toEqual([]);
  });

  test("no-op discard cannot fabricate a terminal observation and queued identity cannot be relabeled", async () => {
    const namespace = "ns_identity_settlement";
    const outboxStore = new MemoryOutboxStore(namespace);
    const replicaStore = new MemoryReplicaStore(namespace);
    const engine = new SyncEngine({ namespace, outboxStore, replicaStore, transport: makeTransport(), initialOnline: false });
    await engine.start();
    try {
      const orig = { entityType: "document" as const, entityId: DOC_A, mutationId: "missing" };
      await engine.discardDeadLetter(orig.mutationId);
      expect(engine.wasMutationDiscarded(orig.mutationId)).toBe(false);
      expect(await engine.getMutationSettlement(orig)).toMatchObject({ status: "unknown" });
      const saved = await engine.enqueueMutation({
        op: "object.patch", entityType: "document", entityId: DOC_A, patch: { title: "Saved" },
      });
      const key = { ...orig, mutationId: saved.mutationId };
      await engine.discardBlockedMutation(saved.mutationId);
      expect(engine.wasMutationDiscarded(saved.mutationId)).toBe(false);
      expect(await engine.getMutationSettlement(key)).toMatchObject({ status: "saved_locally" });
      expect(await engine.getMutationSettlement({ ...key, entityId: DOC_B })).toMatchObject({ status: "unknown" });
      expect(await engine.getMutationSettlement({ ...key, entityType: "task" })).toMatchObject({ status: "unknown" });
    } finally {
      await engine.stop();
    }
  });

  test("a matching mutation ID with a foreign entity ACK cannot consume a task update", async () => {
    const namespace = "ns_wrong_target";
    const outboxStore = new MemoryOutboxStore(namespace);
    const replicaStore = new MemoryReplicaStore(namespace);
    await replicaStore.putMeta(makeReadyMeta());
    const transport = makeTransport({
      push: (req) => Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_settle", serverCurrentSeq: 2,
        results: req.mutations.map(({ mutationId }) => ({
          mutationId, status: "applied" as const, newVersion: 42,
          entityType: "task" as const, entityId: "tsk_other", canonicalEntityId: "tsk_other",
        })),
        workspaceSchemaVersion: 3,
      }),
    });
    const engine = new SyncEngine({ namespace, outboxStore, replicaStore, transport, initialOnline: false, now: () => 90_000 });
    await engine.start();
    try {
      const taskId = asTaskId("tsk_here");
      const saved = await engine.enqueueMutation({
        op: "object.patch", entityType: "task", entityId: taskId, patch: { title: "Mine" },
      });
      engine.setOnline(true);
      await engine.syncNow();
      expect(engine.getSettledMutationVersion(saved.mutationId)).toBeUndefined();
      const retained = await outboxStore.getMutation(saved.mutationId);
      expect(retained).toMatchObject({ status: "pending", op: saved.op });
      expect(retained?.nextRetryAt).toBeGreaterThan(90_000);
      expect(await replicaStore.getEntity("task", "tsk_other")).toBeNull();
      expect(await outboxStore.listDeadLetters()).toEqual([]);
    } finally {
      await engine.stop();
    }
  });

  test("enqueue rejects appending past 100 items, oversized outline.batch, 65 distinct blobs, and >32 MiB expanded group", async () => {
    const outbox = new MemoryOutboxStore("ns_enq_limits");
    const replica = new MemoryReplicaStore("ns_enq_limits");
    const engine = new SyncEngine({
      namespace: "ns_enq_limits",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      const exact100 = Array.from({ length: SYNC_MAX_PUSH_BATCH_SIZE }, (_, i) => ({
        op: "object.patch" as const,
        entityType: "task" as const,
        entityId: asTaskId(`tsk_e_${i}`),
        patch: { title: "ok" },
      }));
      await engine.enqueueMutationGroup(exact100, "grp_append_100");
      const appendErr = await engine
        .enqueueMutation(
          {
            op: "object.patch",
            entityType: "task",
            entityId: asTaskId("tsk_e_101"),
            patch: { title: "overflow" },
          },
          { groupId: "grp_append_100" },
        )
        .then(() => null, (err: unknown) => err);
      expect(appendErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect((await outbox.listMutations()).length).toBe(100);

      // 65 distinct staged blobs inside one atomic group rejected before persisting
      const blobs65 = Array.from({ length: 65 }, (_, i) => ({
        op: "object.upsert" as const,
        entityType: "document" as const,
        entityId: asDocumentId(`doc_b_${i}`),
        payload: {
          spaceId: SPC,
          kind: "article" as const,
          title: `B${i}`,
          contentMarkdown: `${String(i).padStart(4, "0")}${"x".repeat(410 * 1024)}`,
        },
      }));
      const slotErr = await engine
        .enqueueMutationGroup(blobs65, "grp_65_blobs")
        .then(() => null, (err: unknown) => err);
      expect(slotErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect((await outbox.listMutations()).length).toBe(100);

      // Same 4 MiB body repeated 9x in one atomic group exceeds 32 MiB expanded budget
      const repeatedBody = "中".repeat(1_400_000);
      const byteLen = new TextEncoder().encode(repeatedBody).byteLength;
      expect(byteLen * 9).toBeGreaterThan(32 * 1024 * 1024);
      const expanded9 = Array.from({ length: 9 }, (_, i) => ({
        op: "object.upsert" as const,
        entityType: "document" as const,
        entityId: asDocumentId(`doc_exp_${i}`),
        payload: {
          spaceId: SPC,
          kind: "article" as const,
          title: `E${i}`,
          contentMarkdown: repeatedBody,
        },
      }));
      const expErr = await engine
        .enqueueMutationGroup(expanded9, "grp_expanded")
        .then(() => null, (err: unknown) => err);
      expect(expErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect((await outbox.listMutations()).length).toBe(100);

      // Outline 500 ops > 3 MiB single wire cap rejected before persisting; 501 ops rejected by schema
      const hugeOutline500 = {
        op: "outline.batch" as const,
        entityId: DOC_A,
        operations: Array.from({ length: OUTLINE_BATCH_MAX_OPS }, (_, i) => ({
          op: "create" as const,
          id: asOutlineNodeId(`nod_h_${i}`),
          parentNodeId: null,
          contentMarkdown: "x".repeat(Math.ceil(SYNC_JSON_BODY_MAX_BYTES / OUTLINE_BATCH_MAX_OPS) + 32),
        })),
      };
      const outlineErr = await engine
        .enqueueMutation(hugeOutline500)
        .then(() => null, (err: unknown) => err);
      expect(outlineErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });

      const outline501 = {
        op: "outline.batch" as const,
        entityId: DOC_A,
        operations: Array.from({ length: OUTLINE_BATCH_MAX_OPS + 1 }, (_, i) => ({
          op: "create" as const,
          id: asOutlineNodeId(`nod_o_${i}`),
          parentNodeId: null,
          contentMarkdown: "ok",
        })),
      };
      const schema501Err = await engine
        .enqueueMutation(outline501)
        .then(() => null, (err: unknown) => err);
      expect(schema501Err).toBeInstanceOf(Error);
      expect((await outbox.listMutations()).length).toBe(100);
    } finally {
      await engine.stop();
    }
  });

  test("an outline sequence waits for ACK and retains its blocked suffix while inbox syncs", async () => {
    const outbox = new MemoryOutboxStore("outline_sequence");
    const replica = new MemoryReplicaStore("outline_sequence");
    await replica.putMeta(makeReadyMeta());
    const pushed: string[] = [];
    const engine = new SyncEngine({
      namespace: "outline_sequence", outboxStore: outbox, replicaStore: replica, initialOnline: false,
      transport: makeTransport({
        push: (req) => {
          pushed.push(...req.mutations.map((m) => m.mutationId));
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_settle", serverCurrentSeq: 3,
            results: req.mutations.map((m) => m.op.op === "outline.batch"
              ? { mutationId: m.mutationId, status: "rejected" as const, errorCode: "VALIDATION_ERROR", errorMessage: "bad edit" }
              : { mutationId: m.mutationId, status: "applied" as const, newVersion: 2 }),
            workspaceSchemaVersion: 3,
          });
        },
      }),
    });
    await engine.start();
    try {
      const { records } = await engine.enqueueMutationGroupWithProjection({
        atomicity: "outline_sequence",
        ops: [1, 2, 3].map((n) => ({
          op: "outline.batch", entityId: DOC_A,
          operations: [{ op: "update", nodeId: asOutlineNodeId("nod_same"), contentMarkdown: String(n) }],
        })),
      });
      const [first, second, third] = records;
      if (!first || !second || !third) throw new Error("Missing outline records");
      expect(second.dependsOn).toEqual([first.mutationId]);
      expect(third.dependsOn).toEqual([second.mutationId]);
      expect(packPushBatch(records, { now: 10 })).toEqual([first]);
      const creation = makeRecord("doc_create", 1, {
        op: "object.upsert", entityType: "document", entityId: DOC_A,
        payload: { spaceId: SPC, kind: "outline", title: "New", contentMarkdown: "" },
      });
      const page = { ...first, clientSeq: 2, dependsOn: [creation.mutationId] };
      expect(packPushBatch([creation, page], { now: 10 })).toEqual([creation, page]);
      const free = await engine.enqueueMutation({
        op: "object.patch", entityType: "task", entityId: asTaskId("tsk_inbox"), patch: { title: "inbox" },
      });
      engine.setOnline(true);
      await engine.syncNow();
      expect(pushed.sort()).toEqual([free.mutationId, first.mutationId].sort());
      expect((await outbox.listDeadLetters()).map((item) => item.mutationId)).toEqual([first.mutationId]);
      for (const item of [second, third]) {
        expect(await outbox.getMutation(item.mutationId)).toMatchObject({ status: "blocked_by_dependency", op: item.op });
      }
    } finally {
      await engine.stop();
    }
  });

  test("legacy oversized group dead-letters atomically, blocks sibling & downstream, refuses verbatim retry, and never starves unrelated inbox", async () => {
    const outbox = new MemoryOutboxStore("ns_legacy_over");
    const replica = new MemoryReplicaStore("ns_legacy_over");
    await replica.putMeta(makeReadyMeta());
    const pushedIds: string[] = [];
    const engine = new SyncEngine({
      namespace: "ns_legacy_over",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport({
        push: (req) => {
          pushedIds.push(...req.mutations.map((m) => m.mutationId));
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_settle",
            serverCurrentSeq: 3,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "applied" as const,
              newVersion: 2,
            })),
            workspaceSchemaVersion: 3,
          });
        },
      }),
      initialOnline: false,
      now: () => 10_000,
    });
    await engine.start();
    try {
      const halfPlus = 265 * 1024;
      const g1 = makeRecord("leg_g1", 1, {
        op: "prose.patch",
        documentId: DOC_A,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "a".repeat(halfPlus),
        referencedAttachmentIds: [],
      }, { groupId: "grp_legacy_huge" });
      const g2 = makeRecord("leg_g2", 2, {
        op: "prose.patch",
        documentId: DOC_B,
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "b".repeat(halfPlus),
        referencedAttachmentIds: [],
      }, { groupId: "grp_legacy_huge" });
      const downstream = makeRecord("leg_down", 3, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_down"),
        patch: { title: "downstream" },
      }, { dependsOn: ["leg_g2"] });
      const unrelated = makeRecord("inbox_free", 4, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_inbox"),
        patch: { title: "inbox" },
      });
      for (const rec of [g1, g2, downstream, unrelated]) await outbox.enqueue(rec);

      engine.setOnline(true);
      await engine.syncNow();

      expect(pushedIds).toEqual(["inbox_free"]);
      const dls = await outbox.listDeadLetters();
      expect(dls).toHaveLength(1);
      expect(dls[0]).toMatchObject({
        mutationId: "leg_g1",
        errorCode: "PAYLOAD_TOO_LARGE",
        retryable: false,
        groupId: "grp_legacy_huge",
      });
      expect((await outbox.getMutation("leg_g2"))?.status).toBe("blocked_by_dependency");
      expect((await outbox.getMutation("leg_down"))?.status).toBe("blocked_by_dependency");
      expect(await outbox.getMutation("inbox_free")).toBeNull();

      const retryErr = await engine
        .retryDeadLetter("leg_g1")
        .then(() => null, (err: unknown) => err);
      expect(retryErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });

      expect(
        await engine.getMutationSettlement({ entityType: "document", entityId: DOC_A, mutationId: "leg_g1" }),
      ).toMatchObject({ status: "rejected", errorCode: "PAYLOAD_TOO_LARGE", retryable: false });
      expect(
        await engine.getMutationSettlement({ entityType: "document", entityId: DOC_B, mutationId: "leg_g2" }),
      ).toMatchObject({ status: "blocked" });
      expect(
        await engine.getMutationSettlement({ entityType: "task", entityId: asTaskId("tsk_inbox"), mutationId: "inbox_free" }),
      ).toMatchObject({ status: "applied", outcome: "applied", serverVersion: 2 });
    } finally {
      await engine.stop();
    }
  });

  test("cross-POST re-upload occurs after commit and RATE_LIMITED stays retryable", async () => {
    const outbox = new MemoryOutboxStore("ns_reupload");
    const replica = new MemoryReplicaStore("ns_reupload");
    await replica.putMeta(makeReadyMeta());
    const uploads: string[] = [];
    const hugeBody = "文".repeat(150_000);
    const hugeSha = sha256Hex(hugeBody);
    const expectedChunks = Math.ceil(new TextEncoder().encode(hugeBody).byteLength / SYNC_BLOB_CHUNK_MAX_BYTES);
    let failRateLimitOnce = false;

    const engine = new SyncEngine({
      namespace: "ns_reupload",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport({
        uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) => {
          if (failRateLimitOnce) {
            failRateLimitOnce = false;
            return Promise.reject(Object.assign(new Error("quota busy"), { code: "RATE_LIMITED", status: 429 }));
          }
          uploads.push(`${sha256}:${chunkIndex}/${totalChunks}`);
          return Promise.resolve({
            sha256,
            chunkIndex,
            totalChunks,
            receivedChunks: chunkIndex + 1,
            complete: chunkIndex + 1 === totalChunks,
            byteSize: bytes.byteLength,
          });
        },
      }),
      initialOnline: false,
      now: () => 20_000,
    });
    await engine.start();
    try {
      await engine.enqueueMutationGroup([
        {
          op: "object.upsert",
          entityType: "document",
          entityId: DOC_A,
          payload: { spaceId: SPC, kind: "article", title: "A", contentMarkdown: hugeBody },
        },
        {
          op: "object.upsert",
          entityType: "document",
          entityId: DOC_B,
          payload: { spaceId: SPC, kind: "article", title: "B", contentMarkdown: hugeBody },
        },
      ], "grp_same_sha");
      engine.setOnline(true);
      await engine.syncNow();
      expect(uploads.filter((u) => u.startsWith(`${hugeSha}:`))).toHaveLength(expectedChunks);

      // Next POST with same content MUST upload again.
      const docC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA3");
      await engine.enqueueMutation({
        op: "object.upsert",
        entityType: "document",
        entityId: docC,
        payload: { spaceId: SPC, kind: "article", title: "C", contentMarkdown: hugeBody },
      });
      await engine.syncNow();
      expect(uploads.filter((u) => u.startsWith(`${hugeSha}:`))).toHaveLength(expectedChunks * 2);

      // RATE_LIMITED during blob upload retains mutation as pending with backoff (never dead-letter).
      failRateLimitOnce = true;
      const docD = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA4");
      const rateLimitedMut = await engine.enqueueMutation({
        op: "object.upsert",
        entityType: "document",
        entityId: docD,
        payload: { spaceId: SPC, kind: "article", title: "D", contentMarkdown: hugeBody },
      });
      engine.setOnline(true);
      await engine.syncNow().catch(() => undefined);
      expect(await outbox.listDeadLetters()).toEqual([]);
      expect((await outbox.getMutation(rateLimitedMut.mutationId))?.status).toBe("pending");
    } finally {
      await engine.stop();
    }
  });

  test("partial atomic group ACK defers entire group while unrelated singleton settles and markBatchInFlight never resurrects deleted rows", async () => {
    const outbox = new MemoryOutboxStore("ns_ack_grp");
    const replica = new MemoryReplicaStore("ns_ack_grp");
    await replica.putMeta(makeReadyMeta());
    const engine = new SyncEngine({
      namespace: "ns_ack_grp",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport({
        push: (req) => {
          const results: SyncPushMutationResult[] = [];
          for (const m of req.mutations) {
            if (m.mutationId.endsWith("_g2")) continue;
            results.push({ mutationId: m.mutationId, status: "applied", newVersion: 5 });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_settle",
            serverCurrentSeq: 9,
            results: results.reverse(),
            workspaceSchemaVersion: 3,
          });
        },
      }),
      initialOnline: false,
      now: () => 50_000,
    });
    await engine.start();
    try {
      const g1 = makeRecord("ack_g1", 1, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_ag1"),
        patch: { title: "1" },
      }, { groupId: "grp_ack" });
      const g2 = makeRecord("ack_g2", 2, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_ag2"),
        patch: { title: "2" },
      }, { groupId: "grp_ack" });
      const solo = makeRecord("ack_solo", 3, {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_solo"),
        patch: { title: "solo" },
      });
      for (const r of [g1, g2, solo]) await outbox.enqueue(r);

      engine.setOnline(true);
      await engine.syncNow();

      expect(await outbox.getMutation("ack_solo")).toBeNull();
      expect(engine.getSettledMutationVersion("ack_solo")).toBe(5);
      expect(await outbox.getMutation("ack_g1")).toMatchObject({ status: "pending" });
      expect(await outbox.getMutation("ack_g2")).toMatchObject({ status: "pending" });
      expect(engine.getSettledMutationVersion("ack_g1")).toBeUndefined();
      expect((await outbox.getMutation("ack_g1"))?.nextRetryAt).toBeGreaterThan(50_000);
    } finally {
      await engine.stop();
    }

    // markBatchInFlight must refuse stale/deleted selection with zero partial in_flight rows
    const raceOutbox = new MemoryOutboxStore("ns_race_freeze");
    const raceReplica = new MemoryReplicaStore("ns_race_freeze");
    const timers = new EngineTimerController();
    const ctx = createEngineContext(
      { namespace: "ns_race_freeze", outboxStore: raceOutbox, replicaStore: raceReplica, transport: makeTransport() },
      timers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    const r1 = makeRecord("race_1", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_r1"),
      patch: { title: "r1" },
    }, { groupId: "grp_race" });
    const r2 = makeRecord("race_2", 2, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_r2"),
      patch: { title: "r2" },
    }, { groupId: "grp_race" });
    await raceOutbox.enqueue(r1);
    await raceOutbox.enqueue(r2);
    const picked = packPushBatch(await raceOutbox.listMutations(), { now: 0 });
    expect(picked).toHaveLength(2);
    // Delete r2 concurrently before freeze
    await raceOutbox.runAtomicOutboxTx((tx) => tx.deleteMutation("race_2"));
    const frozen = await markBatchInFlight(ctx, picked);
    expect(frozen).toEqual([]);
    expect((await raceOutbox.getMutation("race_1"))?.status).toBe("pending");
    expect(await raceOutbox.getMutation("race_2")).toBeNull();
    expect(findOversizedPushUnit([
      makeRecord("solo_over", 1, {
        op: "outline.batch",
        entityId: DOC_A,
        operations: Array.from({ length: 10 }, (_, i) => ({
          op: "create" as const,
          id: asOutlineNodeId(`nod_so_${i}`),
          parentNodeId: null,
          contentMarkdown: "x".repeat(330_000),
        })),
      }),
    ], 0)?.records.map((m) => m.mutationId)).toEqual(["solo_over"]);
  });

  test("proxy HTTP 413 on tiny single-mutation request retains input with retry backoff instead of dead-lettering", async () => {
    const outbox = new MemoryOutboxStore("ns_proxy_413");
    const replica = new MemoryReplicaStore("ns_proxy_413");
    await replica.putMeta(makeReadyMeta());
    const engine = new SyncEngine({
      namespace: "ns_proxy_413",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport({
        push: () => Promise.reject(Object.assign(new Error("edge limit"), { status: 413 })),
      }),
      initialOnline: false,
      now: () => 80_000,
    });
    await engine.start();
    try {
      const m = await engine.enqueueMutation({
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_tiny_413"),
        patch: { title: "small" },
      });
      engine.setOnline(true);
      await engine.syncNow().catch(() => undefined);
      expect(await outbox.listDeadLetters()).toEqual([]);
      const kept = await outbox.getMutation(m.mutationId);
      expect(kept?.status).toBe("pending");
      expect(kept?.nextRetryAt).toBeGreaterThan(80_000);
    } finally {
      await engine.stop();
    }
  });

  test("markBatchInFlight validates every concurrency guard and partitioner enforces 64-blob splitting and empty/blocked feasibility", async () => {
    const outbox = new MemoryOutboxStore("ns_freeze_guards");
    const replica = new MemoryReplicaStore("ns_freeze_guards");
    const timers = new EngineTimerController();
    const ctx = createEngineContext(
      { namespace: "ns_freeze_guards", outboxStore: outbox, replicaStore: replica, transport: makeTransport(), now: () => 5_000 },
      timers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );

    expect(await markBatchInFlight(ctx, [])).toEqual([]);
    const base = makeRecord("fg_1", 10, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fg_1"),
      patch: { title: "v1" },
    }, { dependsOn: ["dep_a"] });
    await outbox.enqueue(base);

    // Guard: deleted row
    expect(await markBatchInFlight(ctx, [{ ...base, mutationId: "fg_missing" }])).toEqual([]);
    // Guard: status drifted
    await outbox.updateMutation("fg_1", (m) => ({ ...m, status: "in_flight" }));
    expect(await markBatchInFlight(ctx, [base])).toEqual([]);
    await outbox.updateMutation("fg_1", (m) => ({ ...m, status: "pending" }));
    // Guard: nextRetryAt moved into future
    await outbox.updateMutation("fg_1", (m) => ({ ...m, nextRetryAt: 9_999 }));
    expect(await markBatchInFlight(ctx, [base])).toEqual([]);
    await outbox.updateMutation("fg_1", (m) => ({ ...m, nextRetryAt: 0 }));
    // Guard: updatedAt drifted
    expect(await markBatchInFlight(ctx, [{ ...base, updatedAt: "2020-01-01T00:00:00.000Z" }])).toEqual([]);
    // Two compactions may use the same wall clock tick; timestamps are not content revisions.
    const stale = { ...base, op: { op: "object.patch" as const, entityType: "task" as const,
      entityId: asTaskId("tsk_fg_1"), patch: { title: "earlier in the same millisecond" } } };
    expect(await markBatchInFlight(ctx, [stale])).toEqual([]);
    expect(await outbox.getMutation(base.mutationId)).toEqual(base);
    // Guard: clientSeq drifted
    expect(await markBatchInFlight(ctx, [{ ...base, clientSeq: 99 }])).toEqual([]);
    // Guard: partitionKey drifted
    expect(await markBatchInFlight(ctx, [{ ...base, partitionKey: "tsk:other" }])).toEqual([]);
    // Guard: groupId drifted
    expect(await markBatchInFlight(ctx, [{ ...base, groupId: "grp_other" }])).toEqual([]);
    // Guard: dependsOn length / element drifted
    expect(await markBatchInFlight(ctx, [{ ...base, dependsOn: [] }])).toEqual([]);
    expect(await markBatchInFlight(ctx, [{ ...base, dependsOn: ["dep_b"] }])).toEqual([]);
    // Guard: earlier clientSeq inserted on same partition
    const jumped = makeRecord("fg_jump", 5, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fg_1"),
      patch: { title: "jump" },
    });
    await outbox.enqueue(jumped);
    expect(await markBatchInFlight(ctx, [base])).toEqual([]);
    await outbox.runAtomicOutboxTx((tx) => tx.deleteMutation("fg_jump"));
    // Guard: new sibling appended to group
    const g1 = makeRecord("fg_g1", 20, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fg_g1"),
      patch: { title: "g1" },
    }, { groupId: "grp_fg" });
    const g2 = makeRecord("fg_g2", 21, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fg_g2"),
      patch: { title: "g2" },
    }, { groupId: "grp_fg" });
    await outbox.enqueue(g1);
    await outbox.enqueue(g2);
    expect(await markBatchInFlight(ctx, [g1])).toEqual([]);
    expect(await markBatchInFlight(ctx, [g1, g2])).toHaveLength(2);

    // Partitioner: empty feasibility, 65 distinct independent staged blobs split 64 + 1, blocked standalone skipped
    expect(evaluatePushUnitFeasibility([])).toEqual({ ok: true, wireBytes: 0 });
    const independent65 = Array.from({ length: 65 }, (_, i) =>
      makeRecord(`ind_b_${i}`, i + 1, {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId(`doc_ib_${i}`),
        payload: {
          spaceId: SPC,
          kind: "article",
          title: `I${i}`,
          contentMarkdown: `${String(i).padStart(4, "0")}${"y".repeat(410 * 1024)}`,
        },
      }),
    );
    const firstPack = packPushBatch(independent65, { now: 0 });
    expect(firstPack).toHaveLength(64);
    expect(packPushBatch(independent65.slice(64), { now: 0 })).toHaveLength(1);

    const blockedHugeStandalone = makeRecord("blk_solo_over", 1, {
      op: "outline.batch",
      entityId: DOC_A,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create" as const,
        id: asOutlineNodeId(`nod_bs_${i}`),
        parentNodeId: null,
        contentMarkdown: "x".repeat(330_000),
      })),
    }, { nextRetryAt: 9_999 });
    expect(findOversizedPushUnit([blockedHugeStandalone], 0)).toBeNull();
    expect(findOversizedPushUnit([{ ...blockedHugeStandalone, nextRetryAt: 0, status: "blocked_by_dependency" }], 0)).toBeNull();
    expect(findOversizedPushUnit([{ ...blockedHugeStandalone, nextRetryAt: 0 }], 0)?.records).toHaveLength(1);
    expect(findOversizedPushUnit([{ ...blockedHugeStandalone, nextRetryAt: 0, groupId: "grp_bs" }], 0)?.records).toHaveLength(1);
  });

  test("separate legal atomic groups >32 MiB combined pass freeze, in-flight append & bad groupIds fail before write, stale oversized group survives, and valid daily/alias ACKs settle", async () => {
    // 1. Two separate legal groups each <=32 MiB expanded (5 * 4 MiB = 20 MiB each, 40 MiB combined) both push cleanly.
    const nsTwo = "ns_two_legal_groups";
    const twoOutbox = new MemoryOutboxStore(nsTwo);
    const twoReplica = new MemoryReplicaStore(nsTwo);
    await twoReplica.putMeta(makeReadyMeta());
    const bodyA = "甲".repeat(1_400_000);
    const bodyB = "乙".repeat(1_400_000);
    const grpA = Array.from({ length: 5 }, (_, i) => makeRecord(`ga_${i}`, i + 1, {
      op: "object.upsert", entityType: "document", entityId: asDocumentId(`doc_ga_${i}`),
      payload: { spaceId: SPC, kind: "article", title: "A", contentMarkdown: bodyA },
    }, { groupId: "grp_legal_a" }));
    const grpB = Array.from({ length: 5 }, (_, i) => makeRecord(`gb_${i}`, i + 6, {
      op: "object.upsert", entityType: "document", entityId: asDocumentId(`doc_gb_${i}`),
      payload: { spaceId: SPC, kind: "article", title: "B", contentMarkdown: bodyB },
    }, { groupId: "grp_legal_b" }));
    // The same two sets become unsendable as one semantic unit, even with only two distinct blobs.
    const oneGroup = [...grpA, ...grpB].map((row) => ({ ...row, groupId: "one_atomic_group" }));
    expect(evaluatePushBatchFeasibility(oneGroup)).toMatchObject({ ok: false, reason: "group_expanded_bytes_exceeded" });
    expect(packPushBatch(oneGroup, { now: 5_000 })).toEqual([]);
    expect(evaluatePushBatchFeasibility([...grpA, ...grpB]).ok).toBe(true);
    for (const row of [...grpA, ...grpB]) await twoOutbox.enqueue(row);
    const sentTwo: string[] = [];
    const baseControl = makeTransport();
    const ctxTwo = createEngineContext(
      {
        namespace: nsTwo, outboxStore: twoOutbox, replicaStore: twoReplica,
        transport: makeTransport({ push: (req) => { sentTwo.push(...req.mutations.map((m) => m.mutationId)); return baseControl.push(req); } }),
        initialOnline: true, now: () => 5_000,
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(), refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(), enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(), getLocalDraftCompatibilityInfos: () => [],
      },
    );
    let loops = 0;
    await runPushPhase({ ...ctxTwo, canHitNetwork: () => ++loops <= 3 });
    expect(sentTwo.toSorted()).toEqual([...grpA, ...grpB].map((r) => r.mutationId).toSorted());
    expect(await twoOutbox.listMutations()).toHaveLength(0);
    expect(await twoOutbox.listDeadLetters()).toEqual([]);

    // 2. Appending to an in-flight group and untrimmed/>128/empty groupIds fail before persisting.
    const nsGuard = "ns_inflight_append";
    const gOutbox = new MemoryOutboxStore(nsGuard);
    const gReplica = new MemoryReplicaStore(nsGuard);
    const gEngine = new SyncEngine({ namespace: nsGuard, outboxStore: gOutbox, replicaStore: gReplica, transport: makeTransport(), initialOnline: false });
    await gEngine.start();
    try {
      const m1 = await gEngine.enqueueMutation(
        { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_inf_1"), patch: { title: "1" } },
        { groupId: "grp_inflight" },
      );
      await gOutbox.updateMutation(m1.mutationId, (m) => ({ ...m, status: "in_flight" }));
      const appendInFlightErr = await gEngine
        .enqueueMutation(
          { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_inf_2"), patch: { title: "2" } },
          { groupId: "grp_inflight" },
        )
        .then(() => null, (err: unknown) => err);
      expect(appendInFlightErr).toBeInstanceOf(Error);
      expect((await gOutbox.listMutations())).toHaveLength(1);

      for (const bad of ["", " grp", "grp ", "g".repeat(129)]) {
        const badErr = await gEngine
          .enqueueMutation(
            { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_bad_g"), patch: { title: "x" } },
            { groupId: bad },
          )
          .then(() => null, (err: unknown) => err);
        expect(badErr).toBeInstanceOf(Error);
      }
      expect(await gOutbox.listMutations()).toHaveLength(1);
    } finally {
      await gEngine.stop();
    }

    // 3. Stale same-ms rewrite inside runPushPhase does NOT dead-letter the rewritten smaller row.
    const nsStale = "ns_stale_dlq";
    const sOutbox = new MemoryOutboxStore(nsStale);
    const sReplica = new MemoryReplicaStore(nsStale);
    await sReplica.putMeta(makeReadyMeta());
    const hugeSolo = makeRecord("stale_dlq_1", 1, {
      op: "outline.batch",
      entityId: DOC_A,
      operations: Array.from({ length: 10 }, (_, i) => ({
        op: "create" as const, id: asOutlineNodeId(`nod_sd_${i}`), parentNodeId: null, contentMarkdown: "x".repeat(330_000),
      })),
    });
    await sOutbox.enqueue(hugeSolo);
    const origSerialize = async <T>(fn: () => Promise<T>) => {
      // Rewrite same ID with a small op at the exact same updatedAt before deadLetterBatchAsRejected commits.
      const live = await sOutbox.getMutation("stale_dlq_1");
      if (live && live.op.op === "outline.batch") {
        await sOutbox.updateMutation("stale_dlq_1", (m) => ({
          ...m,
          op: { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_rewritten"), patch: { title: "small" } },
        }));
      }
      return fn();
    };
    const sentStale: string[] = [];
    const ctxStale = createEngineContext(
      {
        namespace: nsStale, outboxStore: sOutbox, replicaStore: sReplica,
        transport: makeTransport({ push: (req) => { sentStale.push(...req.mutations.map((m) => m.mutationId)); return baseControl.push(req); } }),
        initialOnline: true, now: () => 5_000,
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: origSerialize, refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(), enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(), getLocalDraftCompatibilityInfos: () => [],
      },
    );
    await runPushPhase(ctxStale);
    expect(await sOutbox.listDeadLetters()).toEqual([]);
    expect(sentStale).toEqual(["stale_dlq_1"]);

    // 4. Legitimate omitted-field legacy ACK, alias ACK, daily redirect, and daily.append all settle cleanly.
    const nsAckOk = "ns_ack_valid_controls";
    const okOutbox = new MemoryOutboxStore(nsAckOk);
    const okReplica = new MemoryReplicaStore(nsAckOk);
    await okReplica.putMeta(makeReadyMeta());
    await okOutbox.putAlias("document", "doc_tmp_alias", "doc_canon_alias");
    const okEngine = new SyncEngine({
      namespace: nsAckOk, outboxStore: okOutbox, replicaStore: okReplica, initialOnline: false, now: () => 50_000,
      transport: makeTransport({
        push: (req) => Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_settle", serverCurrentSeq: 12,
          results: req.mutations.map((m) => {
            if (m.mutationId === "ok_legacy") return { mutationId: m.mutationId, status: "applied" as const, newVersion: 7 };
            if (m.mutationId === "ok_alias") return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: "doc_canon_alias", canonicalEntityId: "doc_canon_alias", newVersion: 8 };
            if (m.mutationId === "ok_redir") return { mutationId: m.mutationId, status: "redirected" as const, entityType: "document" as const, entityId: "doc_local_day", canonicalEntityId: "doc_srv_day" };
            return { mutationId: m.mutationId, status: "applied" as const, entityType: "document" as const, entityId: "nod_day_1", canonicalEntityId: "doc_srv_day", newVersion: 9 };
          }),
          workspaceSchemaVersion: 3,
        }),
      }),
    });
    await okEngine.start();
    try {
      await okOutbox.enqueue(makeRecord("ok_legacy", 1, { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_ok_l"), patch: { title: "L" } }));
      await okOutbox.enqueue(makeRecord("ok_alias", 2, { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_tmp_alias"), patch: { title: "A" } }));
      await okOutbox.enqueue(makeRecord("ok_redir", 3, {
        op: "object.upsert", entityType: "document", entityId: asDocumentId("doc_local_day"),
        payload: { spaceId: SPC, kind: "outline", title: "2026-12-20", dailyDate: "2026-12-20", contentMarkdown: "" },
      }));
      await okOutbox.enqueue(makeRecord("ok_append", 4, {
        op: "daily.append", date: "2026-12-20", entityId: asDocumentId("doc_srv_day"), nodeId: asOutlineNodeId("nod_day_1"),
        input: { contentMarkdown: "hi" },
      }));
      okEngine.setOnline(true);
      await okEngine.syncNow();
      expect(await okOutbox.listMutations()).toHaveLength(0);
      expect(okEngine.getSettledMutationVersion("ok_legacy")).toBe(7);
      expect(okEngine.getSettledMutationVersion("ok_alias")).toBe(8);
      expect(okEngine.getSettledMutationVersion("ok_redir")).toBeUndefined();
      expect(okEngine.getSettledMutationVersion("ok_append")).toBe(9);
    } finally {
      await okEngine.stop();
    }
  });

  test("matchesFrozenMutationRecord compares deep op payloads, arrays, null/primitives, and optional IDs accurately", () => {
    const base = makeRecord("eq_1", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_eq"),
      patch: { title: "Same", tags: ["a", "b"], properties: { k1: 1, k2: null } },
    });
    const withOp = (op: unknown, overrides?: Partial<OutboxMutationRecord>): OutboxMutationRecord => ({
      ...base,
      ...overrides,
      op: op as OutboxMutationRecord["op"],
    });

    // Equal with reordered object keys and null optional IDs
    expect(
      matchesFrozenMutationRecord(
        withOp(
          {
            patch: { properties: { k2: null, k1: 1 }, tags: ["a", "b"], title: "Same" },
            entityId: asTaskId("tsk_eq"),
            entityType: "task",
            op: "object.patch",
          },
          { groupId: null },
        ),
        withOp(base.op, { groupId: null }),
      ),
    ).toBe(true);
    expect(
      matchesFrozenMutationRecord(
        { ...base, derivedFromMutationId: null },
        Object.assign({}, base, { derivedFromMutationId: undefined }),
      ),
    ).toBe(true);
    expect(
      matchesFrozenMutationRecord(
        { ...base, groupId: "grp_a" },
        { ...base, groupId: null },
      ),
    ).toBe(false);

    // Object key count, missing key, and differing value
    expect(matchesFrozenMutationRecord(withOp({ ...base.op, patch: { title: "Same" } }), base)).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: ["a", "b"], extra: 1 } }),
        base,
      ),
    ).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Diff", tags: ["a", "b"], properties: { k1: 1, k2: null } } }),
        base,
      ),
    ).toBe(false);

    // Array length, element difference, array vs object, null vs object, primitive vs object, non-plain object
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: ["a"], properties: { k1: 1, k2: null } } }),
        base,
      ),
    ).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: ["a", "c"], properties: { k1: 1, k2: null } } }),
        base,
      ),
    ).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: { 0: "a", 1: "b" }, properties: { k1: 1, k2: null } } }),
        base,
      ),
    ).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: ["a", "b"], properties: null } }),
        base,
      ),
    ).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: ["a", "b"], properties: "str" } }),
        base,
      ),
    ).toBe(false);
    expect(
      matchesFrozenMutationRecord(
        withOp({ ...base.op, patch: { title: "Same", tags: ["a", "b"], properties: new Date(1) } }),
        withOp({ ...base.op, patch: { title: "Same", tags: ["a", "b"], properties: new Date(2) } }),
      ),
    ).toBe(false);
  });

  test("runPushPhase bisects oversized multi-op batches and dead-letters solo/atomic-group oversizes on frozenFeasibility and finalWireBudget", async () => {
    const HUGE = "z".repeat(3 * 1024 * 1024 + 1024);
    const MID = "m".repeat(300 * 1024);

    // 1. frozenFeasibility: batch of 2 (normal + oversized) bisects to 1, delivers normal, dead-letters oversized without 8x starvation
    const nsFrozen = "ns_frozen_bisect";
    const fOutbox = new MemoryOutboxStore(nsFrozen);
    const fReplica = new MemoryReplicaStore(nsFrozen);
    await fReplica.putMeta(makeReadyMeta());
    let fExpand = false;
    let fSawInFlight = false;
    const fOk = makeRecord("fb_ok", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fb_ok"),
      patch: { title: "ok" },
    });
    const fHugePayload = {
      title: "huge",
      toJSON: () => (fExpand ? HUGE : "tiny"),
    };
    const fHuge = makeRecord("fb_huge", 2, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fb_huge"),
      patch: fHugePayload as unknown as Record<string, unknown>,
    });
    await fOutbox.enqueue(fOk);
    await fOutbox.enqueue(fHuge);
    const fOutboxWrapped = Object.assign(Object.create(fOutbox) as MemoryOutboxStore, {
      listMutations: () => {
        fExpand = false;
        return fOutbox.listMutations();
      },
      runAtomicOutboxTx: (fn: Parameters<MemoryOutboxStore["runAtomicOutboxTx"]>[0]) =>
        fOutbox.runAtomicOutboxTx(async (tx) => {
          const wrappedTx = {
            ...tx,
            putMutation: async (m: OutboxMutationRecord) => {
              if (m.status === "in_flight" && m.mutationId === "fb_huge") {
                fSawInFlight = true;
              }
              await tx.putMutation(m);
            },
          };
          const res = await fn(wrappedTx);
          if (fSawInFlight) {
            fExpand = true;
            fSawInFlight = false;
          }
          return res;
        }),
    });
    const fSent: string[] = [];
    const baseTransport = makeTransport();
    const fCtx = createEngineContext(
      {
        namespace: nsFrozen,
        outboxStore: fOutboxWrapped,
        replicaStore: fReplica,
        transport: makeTransport({
          push: (req) => {
            fSent.push(...req.mutations.map((m) => m.mutationId));
            return baseTransport.push(req);
          },
        }),
        initialOnline: true,
        now: () => 10_000,
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    let fLoops = 0;
    await runPushPhase({ ...fCtx, canHitNetwork: () => ++fLoops <= 10 });
    expect(fSent).toEqual(["fb_ok"]);
    expect(fLoops).toBeLessThan(8);
    expect(await fOutbox.listMutations()).toHaveLength(0);
    const fDlq = await fOutbox.listDeadLetters();
    expect(fDlq.map((d) => ({ id: d.mutationId, code: d.errorCode }))).toEqual([
      { id: "fb_huge", code: "PAYLOAD_TOO_LARGE" },
    ]);

    // 2. finalWireBudget: 2 medium ops (>512 KiB combined, <3 MiB solo) bisect & both succeed; 1 >3 MiB op dead-letters
    const nsWire = "ns_final_wire_bisect";
    const wOutbox = new MemoryOutboxStore(nsWire);
    const wReplica = new MemoryReplicaStore(nsWire);
    await wReplica.putMeta(makeReadyMeta());
    const makeWireCountingPatch = (label: string, wireValue: string) => {
      let calls = 0;
      const patch = {
        title: label,
        toJSON: () => {
          calls += 1;
          // Call 1: packPushBatch, Call 2: frozenFeasibility, Call 3+: measureSyncPushRequestUtf8Bytes
          return calls >= 3 ? wireValue : "s";
        },
        reset: () => {
          calls = 0;
        },
      };
      return patch;
    };
    const pW1 = makeWireCountingPatch("w1", MID);
    const pW2 = makeWireCountingPatch("w2", MID);
    const pW3 = makeWireCountingPatch("w3", HUGE);
    const w1 = makeRecord("fw_1", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fw_1"),
      patch: pW1 as unknown as Record<string, unknown>,
    });
    const w2 = makeRecord("fw_2", 2, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fw_2"),
      patch: pW2 as unknown as Record<string, unknown>,
    });
    const w3 = makeRecord("fw_3", 3, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fw_3"),
      patch: pW3 as unknown as Record<string, unknown>,
    });
    await wOutbox.enqueue(w1);
    await wOutbox.enqueue(w2);
    await wOutbox.enqueue(w3);
    const wOutboxWrapped = Object.assign(Object.create(wOutbox) as MemoryOutboxStore, {
      listMutations: () => {
        pW1.reset();
        pW2.reset();
        pW3.reset();
        return wOutbox.listMutations();
      },
    });
    const wSent: string[] = [];
    const wDiags: string[] = [];
    const wCtx = createEngineContext(
      {
        namespace: nsWire,
        outboxStore: wOutboxWrapped,
        replicaStore: wReplica,
        transport: makeTransport({
          push: (req) => {
            wSent.push(...req.mutations.map((m) => m.mutationId));
            return baseTransport.push(req);
          },
        }),
        initialOnline: true,
        now: () => 20_000,
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    const origRecordDiag = wCtx.recordDiagnostic.bind(wCtx);
    wCtx.recordDiagnostic = async (level, scope, message, details) => {
      wDiags.push(message);
      await origRecordDiag(level, scope, message, details);
    };
    let wLoops = 0;
    await runPushPhase({ ...wCtx, canHitNetwork: () => ++wLoops <= 10 });
    expect(wDiags.some((m) => m.includes("final_wire_budget"))).toBe(true);
    expect(wSent.toSorted()).toEqual(["fw_1", "fw_2"]);
    expect(wLoops).toBeLessThan(8);
    expect(await wOutbox.listMutations()).toHaveLength(0);
    const wDlq = await wOutbox.listDeadLetters();
    expect(wDlq.map((d) => ({ id: d.mutationId, code: d.errorCode }))).toEqual([
      { id: "fw_3", code: "PAYLOAD_TOO_LARGE" },
    ]);

    // 3. Single oversized atomic group at frozenFeasibility dead-letters atomically without infinite loop
    const nsGrp = "ns_frozen_group_over";
    const gOutbox = new MemoryOutboxStore(nsGrp);
    const gReplica = new MemoryReplicaStore(nsGrp);
    await gReplica.putMeta(makeReadyMeta());
    let gExpand = false;
    let gSawInFlight = false;
    const g1 = makeRecord("fg_o1", 1, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fgo_1"),
      patch: { title: "g1", toJSON: () => (gExpand ? HUGE : "tiny") } as unknown as Record<string, unknown>,
    }, { groupId: "grp_frozen_over" });
    const g2 = makeRecord("fg_o2", 2, {
      op: "object.patch",
      entityType: "task",
      entityId: asTaskId("tsk_fgo_2"),
      patch: { title: "g2" },
    }, { groupId: "grp_frozen_over" });
    await gOutbox.enqueue(g1);
    await gOutbox.enqueue(g2);
    const gOutboxWrapped = Object.assign(Object.create(gOutbox) as MemoryOutboxStore, {
      listMutations: () => {
        gExpand = false;
        return gOutbox.listMutations();
      },
      runAtomicOutboxTx: (fn: Parameters<MemoryOutboxStore["runAtomicOutboxTx"]>[0]) =>
        gOutbox.runAtomicOutboxTx(async (tx) => {
          const wrappedTx = {
            ...tx,
            putMutation: async (m: OutboxMutationRecord) => {
              if (m.status === "in_flight" && m.mutationId === "fg_o1") {
                gSawInFlight = true;
              }
              await tx.putMutation(m);
            },
          };
          const res = await fn(wrappedTx);
          if (gSawInFlight) {
            gExpand = true;
            gSawInFlight = false;
          }
          return res;
        }),
    });
    const gCtx = createEngineContext(
      {
        namespace: nsGrp,
        outboxStore: gOutboxWrapped,
        replicaStore: gReplica,
        transport: makeTransport(),
        initialOnline: true,
        now: () => 30_000,
      },
      new EngineTimerController(),
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    let gLoops = 0;
    await runPushPhase({ ...gCtx, canHitNetwork: () => ++gLoops <= 5 });
    expect(gLoops).toBeLessThan(4);
    const gRemaining = await gOutbox.listMutations();
    expect(gRemaining.map((m) => ({ id: m.mutationId, status: m.status, code: m.lastErrorCode }))).toEqual([
      { id: "fg_o2", status: "blocked_by_dependency", code: "DEPENDENCY_DEAD_LETTERED" },
    ]);
    const gDlq = await gOutbox.listDeadLetters();
    expect(gDlq.map((d) => ({ id: d.mutationId, code: d.errorCode }))).toEqual([
      { id: "fg_o1", code: "PAYLOAD_TOO_LARGE" },
    ]);
  });
});
