import { describe, expect, it } from "bun:test";
import { asAttachmentId, asDocumentId, asEntityAttachmentId, asSpaceId, asTaskId, SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
import { inferSyncEntityTypeFromOp, rewriteOpWithAliases } from "./alias-rewriter.ts";
import { enqueueWithCompaction } from "./compactor.ts";
import { mergePatchMetaOp } from "./compactor-merge.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { derivePartitionKey, getOpTier } from "./partitioner.ts";
import { settleAppliedInTx } from "./rebase-outbox.ts";
import type { OutboxMutationRecord, SyncTransport } from "../types/index.ts";

describe("Wave 0A sync engine extensions", () => {
  it("routes, infers, and rewrites workspace_tag upsert and object_blob bind cleanly", () => {
    const localDocId = asDocumentId("doc_local_1");
    const canonicalDocId = asDocumentId("doc_srv_1");
    const attId = asAttachmentId("att_1");
    const bindId = asEntityAttachmentId("eatt_1");

    const tagOp = {
      op: "object.upsert" as const,
      entityType: "workspace_tag" as const,
      entityId: "roadmap",
      payload: { color: "#3b82f6", description: "Launch milestone" },
    };
    expect(inferSyncEntityTypeFromOp(tagOp)).toBe("workspace_tag");
    expect(derivePartitionKey(tagOp)).toBe("tag:roadmap");
    expect(getOpTier(tagOp)).toBe(2);

    const bindOp = {
      op: "relation.mutate" as const,
      relation: "object_blob" as const,
      action: "bind" as const,
      entityId: bindId,
      blobId: attId,
      targetType: "document" as const,
      targetId: localDocId,
      role: "inline" as const,
    };
    expect(inferSyncEntityTypeFromOp(bindOp)).toBe("object_blob");
    expect(derivePartitionKey(bindOp)).toBe(`document:${localDocId}:att:${attId}`);
    expect(getOpTier(bindOp)).toBe(4);

    const rewritten = rewriteOpWithAliases(bindOp, new Map([[localDocId, canonicalDocId]]));
    expect(rewritten).toEqual({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      entityId: bindId,
      blobId: attId,
      targetType: "document",
      targetId: canonicalDocId,
      role: "inline",
    });

    const createRecord: OutboxMutationRecord = {
      mutationId: "mut_create_1",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${localDocId}`,
      dependsOn: [],
      nextRetryAt: 0,
      createdAt: "2026-12-11T00:00:00.000Z",
      updatedAt: "2026-12-11T00:00:00.000Z",
      status: "pending",
      retryCount: 0,
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: localDocId,
        payload: { spaceId: asSpaceId("spc_1"), kind: "article", title: "Draft", contentMarkdown: "" },
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    };
    expect(deriveMutationDependencies(bindOp, [createRecord])).toEqual(["mut_create_1"]);
  });

  it("preserves and coalesces document icon and docStatus in mergePatchMetaOp", () => {
    const docId = asDocumentId("doc_1");
    const merged = mergePatchMetaOp(
      {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        patch: { icon: "📐", docStatus: "draft" },
      },
      {
        op: "object.patch",
        entityType: "document",
        entityId: docId,
        patch: { docStatus: "evergreen" },
      },
    );
    expect(merged.patch.icon).toBe("📐");
    expect(merged.patch.docStatus).toBe("evergreen");

    const clearedIcon = mergePatchMetaOp(merged, {
      op: "object.patch",
      entityType: "document",
      entityId: docId,
      patch: { icon: null },
    });
    expect(clearedIcon.patch.icon).toBeNull();
    expect(clearedIcon.patch.docStatus).toBe("evergreen");
  });

  it("coalesces pending task patch ops, chains in-flight task patch with newVersion rebase, and flushes pending outbox ops on flushLocalDraftsNow", async () => {
    const outbox = new MemoryOutboxStore("ns_task_compaction_reg");
    const taskId = asTaskId("tsk_schedule_reg");

    // 1. Two ungrouped pending task patch ops coalesce cleanly keeping the earlier expectedVersion.
    const first = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      nowIso: "2026-12-12T00:00:00.000Z",
      nowMs: 1,
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 1,
        patch: { scheduledSlot: "morning" },
      },
    });
    const second = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      nowIso: "2026-12-12T00:00:01.000Z",
      nowMs: 2,
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 1,
        patch: { durationMin: 30 },
      },
    });
    expect(second.mutationId).toBe(first.mutationId);
    expect(second.op).toEqual({
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      expectedVersion: 1,
      patch: { scheduledSlot: "morning", durationMin: 30 },
    });

    // 2. When first update is in_flight, an incoming task patch chains with derivedFromMutationId and rebases expectedVersion on settle.
    await outbox.updateMutation(first.mutationId, (prev) => ({ ...prev, status: "in_flight" }));
    const followUp = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      nowIso: "2026-12-12T00:00:02.000Z",
      nowMs: 3,
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 1,
        patch: { priority: "p1" },
      },
    });
    expect(followUp.mutationId).not.toBe(first.mutationId);
    expect(followUp.derivedFromMutationId).toBe(first.mutationId);
    expect(followUp.dependsOn).toContain(first.mutationId);

    await outbox.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      await settleAppliedInTx(
        tx,
        all,
        first,
        { mutationId: first.mutationId, status: "applied", newVersion: 2 },
        "2026-12-12T00:00:03.000Z",
      );
    });
    const rebased = await outbox.getMutation(followUp.mutationId);
    expect(rebased?.op.op === "object.patch" ? rebased.op.expectedVersion : null).toBe(2);
    expect(rebased?.derivedFromMutationId).toBeNull();

    // 3. flushLocalDraftsNow awaits in-flight enqueueMutation writes before resolving (guards immediate page reload).
    const delayedOutbox = new MemoryOutboxStore("ns_flush_outbox_tail");
    const origRunTx = delayedOutbox.runAtomicOutboxTx.bind(delayedOutbox);
    let releaseTx!: () => void;
    const txGate = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });
    delayedOutbox.runAtomicOutboxTx = (fn) =>
      origRunTx(async (tx) => {
        await txGate;
        return fn(tx);
      });
    const noopTransport: SyncTransport = {
      push: () =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: "unused",
          serverCurrentSeq: 0,
          syncEpoch: "evt_0",
          results: [],
          workspaceSchemaVersion: 1,
        }),
      pull: () =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: "unused",
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "evt_0",
          serverCurrentSeq: 0,
          scopeHash: "scope_0",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 0,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        }),
      checksums: () =>
        Promise.resolve({
          syncEpoch: "evt_0",
          serverCurrentSeq: 0,
          stale: false,
          buckets: [],
        }),
      uploadBlobChunk: () =>
        Promise.resolve({
          sha256: "0".repeat(64),
          chunkIndex: 0,
          totalChunks: 1,
          receivedChunks: 1,
          complete: true,
          byteSize: 0,
        }),
      getOversizeEntity: () => Promise.reject(new Error("unused")),
      uploadAttachment: () => Promise.reject(new Error("unused")),
    };
    const engine = new SyncEngine({
      namespace: "ns_flush_outbox_tail",
      replicaStore: new MemoryReplicaStore("ns_flush_outbox_tail"),
      outboxStore: delayedOutbox,
      transport: noopTransport,
      initialOnline: false,
    });
    const pendingEnqueue = engine.enqueueMutation({
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      expectedVersion: 2,
      patch: { durationMin: 45 },
    });
    let flushResolved = false;
    const flushPromise = engine.flushLocalDraftsNow().then(() => {
      flushResolved = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(flushResolved).toBe(false);
    releaseTx();
    await Promise.all([pendingEnqueue, flushPromise]);
    expect(flushResolved).toBe(true);
    expect(await delayedOutbox.listMutations()).toHaveLength(1);
    await engine.stop();
  });
});
