import { describe, expect, it } from "bun:test";
import { asAttachmentId, asDocumentId, asEntityAttachmentId, asSpaceId, asTaskId } from "@inkade/core";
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
  it("routes, infers, and rewrites tag.upsert_meta and attachment.bind_entity cleanly", () => {
    const localDocId = asDocumentId("doc_local_1");
    const canonicalDocId = asDocumentId("doc_srv_1");
    const attId = asAttachmentId("att_1");
    const bindId = asEntityAttachmentId("eatt_1");

    const tagOp = {
      kind: "tag.upsert_meta" as const,
      entityId: "roadmap",
      input: { color: "#3b82f6", description: "Launch milestone" },
    };
    expect(inferSyncEntityTypeFromOp(tagOp)).toBe("workspace_tag");
    expect(derivePartitionKey(tagOp)).toBe("tag:roadmap");
    expect(getOpTier(tagOp)).toBe(2);

    const bindOp = {
      kind: "attachment.bind_entity" as const,
      entityId: bindId,
      attachmentId: attId,
      targetType: "document" as const,
      targetId: localDocId,
      role: "inline" as const,
    };
    expect(inferSyncEntityTypeFromOp(bindOp)).toBe("entity_attachment");
    expect(derivePartitionKey(bindOp)).toBe(`document:${localDocId}:att:${attId}`);
    expect(getOpTier(bindOp)).toBe(4);

    const rewritten = rewriteOpWithAliases(bindOp, new Map([[localDocId, canonicalDocId]]));
    expect(rewritten).toEqual({
      kind: "attachment.bind_entity",
      entityId: bindId,
      attachmentId: attId,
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
        kind: "document.create",
        entityId: localDocId,
        input: { spaceId: asSpaceId("spc_1"), kind: "article", title: "Draft" },
      },
    };
    expect(deriveMutationDependencies(bindOp, [createRecord])).toEqual(["mut_create_1"]);
  });

  it("preserves and coalesces document icon and docStatus in mergePatchMetaOp", () => {
    const docId = asDocumentId("doc_1");
    const merged = mergePatchMetaOp(
      {
        kind: "document.patch_meta",
        entityId: docId,
        patch: { icon: "📐", docStatus: "draft" },
      },
      {
        kind: "document.patch_meta",
        entityId: docId,
        patch: { docStatus: "evergreen" },
      },
    );
    expect(merged.patch.icon).toBe("📐");
    expect(merged.patch.docStatus).toBe("evergreen");

    const clearedIcon = mergePatchMetaOp(merged, {
      kind: "document.patch_meta",
      entityId: docId,
      patch: { icon: null },
    });
    expect(clearedIcon.patch.icon).toBeNull();
    expect(clearedIcon.patch.docStatus).toBe("evergreen");
  });

  it("coalesces pending task.update ops, chains in-flight task.update with newVersion rebase, and flushes pending outbox ops on flushLocalDraftsNow", async () => {
    const outbox = new MemoryOutboxStore("ns_task_compaction_reg");
    const taskId = asTaskId("tsk_schedule_reg");

    // 1. Two ungrouped pending task.update ops coalesce cleanly keeping the earlier baseVersion.
    const first = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      nowIso: "2026-12-12T00:00:00.000Z",
      nowMs: 1,
      op: { kind: "task.update", entityId: taskId, baseVersion: 1, patch: { scheduledSlot: "morning" } },
    });
    const second = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      nowIso: "2026-12-12T00:00:01.000Z",
      nowMs: 2,
      op: { kind: "task.update", entityId: taskId, baseVersion: 1, patch: { durationMin: 30 } },
    });
    expect(second.mutationId).toBe(first.mutationId);
    expect(second.op).toEqual({
      kind: "task.update",
      entityId: taskId,
      baseVersion: 1,
      patch: { scheduledSlot: "morning", durationMin: 30 },
    });

    // 2. When first update is in_flight, an incoming task.update chains with derivedFromMutationId and rebases baseVersion on settle.
    await outbox.updateMutation(first.mutationId, (prev) => ({ ...prev, status: "in_flight" }));
    const followUp = await enqueueWithCompaction(outbox, {
      clientId: "cli_1",
      nowIso: "2026-12-12T00:00:02.000Z",
      nowMs: 3,
      op: { kind: "task.update", entityId: taskId, baseVersion: 1, patch: { priority: "p1" } },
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
    expect(rebased?.op.kind === "task.update" ? rebased.op.baseVersion : null).toBe(2);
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
          protocolVersion: 2,
          entityTypeManifestHash: "unused",
          serverCurrentSeq: 0,
          syncEpoch: "evt_0",
          results: [],
        }),
      pull: () =>
        Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: "unused",
          serverInstanceId: "srv_1",
          syncEpoch: "evt_0",
          serverCurrentSeq: 0,
          scopeHash: "scope_0",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 0,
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
      kind: "task.update",
      entityId: taskId,
      baseVersion: 2,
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
