import { describe, expect, it } from "bun:test";
import { asAttachmentId, asDocumentId, asEntityAttachmentId, asOutlineNodeId, asSpaceId, asTaskId, sha256Hex, SYNC_WIRE_PROTOCOL_VERSION, type SyncMutationOp } from "@inkade/core";
import { inferSyncEntityTypeFromOp, rewriteOpWithAliases } from "./alias-rewriter.ts";
import { enqueueWithCompaction } from "./compactor.ts";
import {
  mergePatchMetaOp,
  mergePlainPatchObjects,
  tryChainInFlightDocPatch,
  tryCompactOrChainTaskUpdate,
  unionAttachmentIds,
} from "./compactor-merge.ts";
import { deriveMutationDependencies } from "./dependency-graph.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { derivePartitionKey, getOpTier } from "./partitioner.ts";
import { reconcileRejectedReplica, settlePushBatch, settlePushResult } from "./rebase.ts";
import { settleConflictInTx, settleMergedInTx } from "./rebase-merge.ts";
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

describe("Slice 5.1b-1: compactor-merge, rebase-merge, and rebase invariants", () => {
  const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD1");
  const OTHER_DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD2");
  const TASK_ID = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FD3");
  const OTHER_TASK_ID = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FD4");
  const SPC_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FD5");
  const NOW = "2026-12-20T00:00:00.000Z";

  function mkRec(
    mutationId: string,
    clientSeq: number,
    op: SyncMutationOp,
    overrides: Partial<OutboxMutationRecord> = {},
  ): OutboxMutationRecord {
    return {
      mutationId,
      clientId: "cli_w0",
      clientSeq,
      partitionKey: derivePartitionKey(op),
      groupId: null,
      dependsOn: [],
      op,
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

  function readyMeta(lastChecksumAt: number | null = 50_000) {
    return {
      key: "primary" as const,
      syncEpoch: "evt_1",
      lastSeq: 5,
      scopeHash: "scope_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready" as const,
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt,
      lastPullAt: 1_000,
      lastPushAt: 1_000,
      serverInstanceId: "srv_1",
      protocolVersion: 4,
      workspaceSchemaVersion: 1,
    };
  }

  it("compactor-merge handles empty unions, optional patch keys, plain-object merging, task delete barriers, and in-flight doc chaining", async () => {
    // unionAttachmentIds returns undefined when empty, deduplicates when non-empty
    expect(unionAttachmentIds(undefined, undefined)).toBeUndefined();
    expect(unionAttachmentIds([], [])).toBeUndefined();
    expect(unionAttachmentIds([asAttachmentId("att_a")], [asAttachmentId("att_a"), asAttachmentId("att_b")])).toEqual([
      asAttachmentId("att_a"),
      asAttachmentId("att_b"),
    ]);

    // mergePatchMetaOp preserves propertiesPatch/triagePatch when only one side sets them and omits absent keys
    const onlyProps = mergePatchMetaOp(
      { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { propertiesPatch: { a: 1 } } },
      { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { pinned: true } },
    );
    expect(onlyProps.patch.propertiesPatch).toEqual({ a: 1 });
    expect("title" in onlyProps.patch).toBe(false);
    expect("addTags" in onlyProps.patch).toBe(false);
    expect("triagePatch" in onlyProps.patch).toBe(false);

    const onlyTriage = mergePatchMetaOp(
      { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { addTags: ["t1"] } },
      { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { removeTags: ["t1"], triagePatch: { archived: true } } },
    );
    expect(onlyTriage.patch.triagePatch).toEqual({ archived: true });
    expect("addTags" in onlyTriage.patch).toBe(false);
    expect("propertiesPatch" in onlyTriage.patch).toBe(false);

    const emptyMerged = mergePatchMetaOp(
      { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: {} },
      { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: {} },
    );
    expect(Object.keys(emptyMerged.patch)).toEqual([]);

    // mergePlainPatchObjects recurses only when both sides are plain records and ignores undefined
    expect(
      mergePlainPatchObjects(
        { nested: { a: 1, b: 2 }, replaceWithScalar: { k: 1 }, replaceScalar: "old", stay: true },
        { nested: { b: 3, c: undefined }, replaceWithScalar: "flat", replaceScalar: { inner: true } },
      ),
    ).toEqual({
      nested: { a: 1, b: 3 },
      replaceWithScalar: "flat",
      replaceScalar: { inner: true },
      stay: true,
    });

    // tryCompactOrChainTaskUpdate respects task delete/trash/hard_delete barriers while ignoring doc/other-task/restore lifecycles
    const outbox = new MemoryOutboxStore("ns_w0_task_barrier");
    const taskPatchOp: Extract<SyncMutationOp, { op: "object.patch" }> & { entityType: "task" } = {
      op: "object.patch",
      entityType: "task",
      entityId: TASK_ID,
      patch: { priority: "p1" },
    };
    const pk = derivePartitionKey(taskPatchOp);
    const pendingTask = mkRec("m_tp", 2, { op: "object.patch", entityType: "task", entityId: TASK_ID, patch: { title: "v1" } }, { partitionKey: pk });
    const earlierDelete = mkRec("m_td_old", 1, { op: "object.lifecycle", entityType: "task", entityId: TASK_ID, transition: "delete" }, { partitionKey: pk });
    const docDeleteSameId = mkRec("m_dd_same", 3, { op: "object.lifecycle", entityType: "document", entityId: TASK_ID as never, transition: "delete" }, { partitionKey: pk });
    const otherTaskDelete = mkRec("m_td_other", 4, { op: "object.lifecycle", entityType: "task", entityId: OTHER_TASK_ID, transition: "delete" }, { partitionKey: pk });
    const taskRestore = mkRec("m_tr", 5, { op: "object.lifecycle", entityType: "task", entityId: TASK_ID, transition: "restore" }, { partitionKey: pk });

    await outbox.runAtomicOutboxTx(async (tx) => {
      const compacted = await tryCompactOrChainTaskUpdate({
        tx,
        existing: [earlierDelete, pendingTask, docDeleteSameId, otherTaskDelete, taskRestore],
        op: taskPatchOp,
        partitionKey: pk,
        clientId: "cli_w0",
        clientSeq: 6,
        nowIso: NOW,
        deriveDeps: () => [],
      });
      expect(compacted?.mutationId).toBe("m_tp");

      for (const transition of ["delete", "hard_delete", "trash"] as const) {
        const barrier = mkRec(
          `m_tb_${transition}`,
          3,
          { op: "object.lifecycle", entityType: "task", entityId: TASK_ID, transition },
          { partitionKey: pk },
        );
        const blocked = await tryCompactOrChainTaskUpdate({
          tx,
          existing: [pendingTask, barrier],
          op: taskPatchOp,
          partitionKey: pk,
          clientId: "cli_w0",
          clientSeq: 7,
          nowIso: NOW,
          deriveDeps: () => [],
        });
        expect(blocked).toBeNull();
      }
    });

    // tryChainInFlightDocPatch matches ungrouped doc mutations and stops at intervening doc lifecycle
    const docPatchOp: Extract<SyncMutationOp, { op: "object.patch" }> & { entityType: "document" } = {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_ID,
      patch: { title: "chained" },
    };
    const docPk = derivePartitionKey(docPatchOp);
    const inFlightCandidates: OutboxMutationRecord[] = [
      mkRec("m_if_prose", 1, { op: "prose.patch", documentId: DOC_ID, baseVersion: 1, baseContentSha256: sha256Hex(""), contentMarkdown: "x", referencedAttachmentIds: [] }, { status: "in_flight", partitionKey: docPk }),
      mkRec("m_if_outline", 1, { op: "outline.batch", entityId: DOC_ID, operations: [{ op: "create", id: asOutlineNodeId("nod_x"), parentNodeId: null, contentMarkdown: "b", explicitOrderKey: "a0" }] }, { status: "in_flight", partitionKey: docPk }),
      mkRec("m_if_upsert", 1, { op: "object.upsert", entityType: "document", entityId: DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "u", contentMarkdown: "" } }, { status: "in_flight", partitionKey: docPk }),
      mkRec("m_if_life", 1, { op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "restore" }, { status: "in_flight", partitionKey: docPk }),
    ];
    await outbox.runAtomicOutboxTx(async (tx) => {
      for (const candidate of inFlightCandidates) {
        const chained = await tryChainInFlightDocPatch({
          tx,
          existing: [candidate],
          op: docPatchOp,
          partitionKey: docPk,
          clientId: "cli_w0",
          clientSeq: 10,
          nowIso: NOW,
          deriveDeps: () => [],
        });
        expect(chained?.derivedFromMutationId).toBe(candidate.mutationId);
      }

      // Grouped, other partition, other doc, or task upsert with same id must NOT chain
      const nonMatches: OutboxMutationRecord[] = [
        mkRec("m_nm_grp", 1, docPatchOp, { status: "in_flight", groupId: "grp_1", partitionKey: docPk }),
        mkRec("m_nm_pk", 1, docPatchOp, { status: "in_flight", partitionKey: "other:pk" }),
        mkRec("m_nm_prose_other", 1, { op: "prose.patch", documentId: OTHER_DOC_ID, baseVersion: 1, baseContentSha256: sha256Hex(""), contentMarkdown: "x", referencedAttachmentIds: [] }, { status: "in_flight", partitionKey: docPk }),
        mkRec("m_nm_task", 1, { op: "object.upsert", entityType: "task", entityId: DOC_ID as never, payload: { spaceId: SPC_ID, title: "t" } }, { status: "in_flight", partitionKey: docPk }),
        mkRec("m_nm_task_life", 1, { op: "object.lifecycle", entityType: "task", entityId: DOC_ID as never, transition: "trash" }, { status: "in_flight", partitionKey: docPk }),
      ];
      for (const candidate of nonMatches) {
        expect(
          await tryChainInFlightDocPatch({
            tx,
            existing: [candidate],
            op: docPatchOp,
            partitionKey: docPk,
            clientId: "cli_w0",
            clientSeq: 11,
            nowIso: NOW,
            deriveDeps: () => [],
          }),
        ).toBeNull();
      }

      // Intervening document lifecycle blocks chaining; task lifecycle does not
      const baseIf = mkRec("m_if_base", 1, docPatchOp, { status: "in_flight", partitionKey: docPk });
      const docLifeAfter = mkRec("m_doc_life_after", 2, { op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "trash" }, { partitionKey: docPk });
      const taskLifeAfter = mkRec("m_task_life_after", 2, { op: "object.lifecycle", entityType: "task", entityId: DOC_ID as never, transition: "trash" }, { partitionKey: docPk });
      expect(
        await tryChainInFlightDocPatch({ tx, existing: [baseIf, docLifeAfter], op: docPatchOp, partitionKey: docPk, clientId: "cli_w0", clientSeq: 12, nowIso: NOW, deriveDeps: () => [] }),
      ).toBeNull();
      expect(
        await tryChainInFlightDocPatch({ tx, existing: [baseIf, taskLifeAfter], op: docPatchOp, partitionKey: docPk, clientId: "cli_w0", clientSeq: 12, nowIso: NOW, deriveDeps: () => [] }),
      ).not.toBeNull();
    });
  });

  it("rebase-merge handles fallback fields, dependency-only updates, outline conflicts, followup merges, and baseVersion fallbacks", async () => {
    const outbox = new MemoryOutboxStore("ns_w0_rebase_merge");
    const baseProse = mkRec(
      "m_rm_base",
      2,
      {
        op: "prose.patch",
        documentId: DOC_ID,
        baseVersion: 1,
        baseContentSha256: sha256Hex("line1\nline2"),
        contentMarkdown: "line1-local\nline2",
        referencedAttachmentIds: [],
      },
      { sentContentSnapshot: "line1\nline2" },
    );
    const derivedProseClean = mkRec(
      "m_rm_derived_clean",
      3,
      {
        op: "prose.patch",
        documentId: DOC_ID,
        baseVersion: 1,
        baseContentSha256: sha256Hex("line1\nline2"),
        contentMarkdown: "line1-local\nline2-derived",
        referencedAttachmentIds: [],
      },
      { dependsOn: [baseProse.mutationId], derivedFromMutationId: baseProse.mutationId },
    );
    const inFlightDocPatch = mkRec("m_rm_inflight", 4, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { title: "if" } }, { status: "in_flight" });
    const earlierDocPatch = mkRec("m_rm_earlier", 1, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { title: "old" } });
    const taskPatchSameId = mkRec("m_rm_task", 5, { op: "object.patch", entityType: "task", entityId: DOC_ID as never, expectedVersion: 1, patch: { completed: true } });
    const otherDocPatch = mkRec("m_rm_other_doc", 6, { op: "object.patch", entityType: "document", entityId: OTHER_DOC_ID, expectedVersion: 1, patch: { title: "other" } });
    const noVerDocPatch = mkRec("m_rm_nover", 7, { op: "object.patch", entityType: "document", entityId: DOC_ID, patch: { pinned: true } });
    const depOnlyMutation = mkRec("m_rm_dep_only", 8, { op: "object.patch", entityType: "task", entityId: TASK_ID, patch: { title: "dep" } }, { dependsOn: [baseProse.mutationId] });
    const unrelatedMutation = mkRec("m_rm_unrelated", 9, { op: "object.patch", entityType: "task", entityId: OTHER_TASK_ID, patch: { title: "untouched" } }, { updatedAt: "2020-01-01T00:00:00.000Z" });

    for (const r of [baseProse, derivedProseClean, inFlightDocPatch, earlierDocPatch, taskPatchSameId, otherDocPatch, noVerDocPatch, depOnlyMutation, unrelatedMutation]) {
      await outbox.enqueue(r);
    }

    const rebaseEvent = await outbox.runAtomicOutboxTx(async (tx) =>
      settleMergedInTx(
        tx,
        await tx.getAllMutations(),
        baseProse,
        {
          mutationId: baseProse.mutationId,
          status: "merged",
          // Omit entity.contentMarkdown and contentSha256 to exercise empty/hash fallbacks
          entity: { id: DOC_ID, contentSha256: "" },
        },
        NOW,
      ),
    );
    expect(rebaseEvent.documentId).toBe(DOC_ID);
    expect(rebaseEvent.mergedContentMarkdown).toBe("");
    expect((await outbox.getMutation("m_rm_dep_only"))?.dependsOn).toEqual([]);
    expect((await outbox.getMutation("m_rm_unrelated"))?.updatedAt).toBe("2020-01-01T00:00:00.000Z");
    expect((await outbox.getMutation("m_rm_earlier"))?.op).toMatchObject({ expectedVersion: 1 });
    expect((await outbox.getMutation("m_rm_inflight"))?.op).toMatchObject({ expectedVersion: 1 });
    expect((await outbox.getMutation("m_rm_task"))?.op).toMatchObject({ expectedVersion: 1 });
    expect((await outbox.getMutation("m_rm_other_doc"))?.op).toMatchObject({ expectedVersion: 1 });
    expect((await outbox.getMutation("m_rm_nover"))?.op).toMatchObject({ patch: { pinned: true } });

    // Non-prose merged op resolves documentId from op.entityId when canonicalEntityId & mergeReview are absent
    const nonProseOutbox = new MemoryOutboxStore("ns_w0_rebase_merge_nonprose");
    const nonProse = mkRec("m_rm_np", 1, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 2, patch: { title: "t" } });
    const derivedBeforeSeq = mkRec("m_rm_np_child", 0, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 2, patch: { pinned: true } }, { derivedFromMutationId: nonProse.mutationId });
    await nonProseOutbox.enqueue(nonProse);
    await nonProseOutbox.enqueue(derivedBeforeSeq);
    const nonProseEvt = await nonProseOutbox.runAtomicOutboxTx(async (tx) =>
      settleMergedInTx(tx, await tx.getAllMutations(), nonProse, { mutationId: nonProse.mutationId, status: "merged", newVersion: 3, entity: { id: DOC_ID, contentMarkdown: "ok" } }, NOW),
    );
    expect(nonProseEvt.documentId).toBe(DOC_ID);
    expect((await nonProseOutbox.getMutation("m_rm_np_child"))?.op).toMatchObject({ expectedVersion: 3 });

    // baseVersion from prose.patch + entityId fallback + derivedFromMutationId-only update in settleMergedInTx
    const extraMergeOutbox = new MemoryOutboxStore("ns_w0_rm_extra");
    const proseBase5 = mkRec(
      "m_rm_bv5",
      1,
      {
        op: "prose.patch",
        documentId: DOC_ID,
        baseVersion: 5,
        baseContentSha256: sha256Hex("b"),
        contentMarkdown: "l",
        referencedAttachmentIds: [],
      },
      { sentContentSnapshot: "b" },
    );
    const derivedOnlyTask = mkRec(
      "m_rm_der_only",
      2,
      { op: "object.patch", entityType: "task", entityId: TASK_ID, patch: { priority: "p1" } },
      { derivedFromMutationId: proseBase5.mutationId, updatedAt: "2020-01-01T00:00:00.000Z" },
    );
    await extraMergeOutbox.enqueue(proseBase5);
    await extraMergeOutbox.enqueue(derivedOnlyTask);
    await extraMergeOutbox.runAtomicOutboxTx(async (tx) =>
      settleMergedInTx(tx, await tx.getAllMutations(), proseBase5, { mutationId: proseBase5.mutationId, status: "merged", newVersion: 6, entity: { id: DOC_ID, contentMarkdown: "m" } }, NOW),
    );
    expect((await extraMergeOutbox.listMergeReviews())[0]?.baseVersion).toBe(5);
    const afterDerOnly = await extraMergeOutbox.getMutation("m_rm_der_only");
    expect(afterDerOnly?.derivedFromMutationId).toBeNull();
    expect(afterDerOnly?.updatedAt).toBe(NOW);

    const entIdFallback = mkRec("m_rm_ent_fb", 1, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { title: "x" } });
    await extraMergeOutbox.enqueue(entIdFallback);
    const entFbEvt = await extraMergeOutbox.runAtomicOutboxTx(async (tx) =>
      settleMergedInTx(tx, await tx.getAllMutations(), entIdFallback, { mutationId: entIdFallback.mutationId, status: "merged", entityId: OTHER_DOC_ID, newVersion: 2, entity: { id: OTHER_DOC_ID, contentMarkdown: "m" } }, NOW),
    );
    expect(entFbEvt.documentId).toBe(OTHER_DOC_ID);

    // settleConflictInTx: outline conflict, prose followup merge (with/without contentSha256), and baseVersion fallbacks
    const confOutbox = new MemoryOutboxStore("ns_w0_rebase_conflict");
    const nodeId = asOutlineNodeId("nod_conf_1");
    const outlineMut = mkRec("m_cf_outline", 1, { op: "outline.batch", entityId: DOC_ID, operations: [{ op: "update", nodeId, contentMarkdown: "loc" }] });
    const proseConf = mkRec("m_cf_prose", 2, { op: "prose.patch", documentId: DOC_ID, baseVersion: 2, baseContentSha256: sha256Hex("b"), contentMarkdown: "c1", referencedAttachmentIds: [asAttachmentId("att_1")] });
    const proseFollow = mkRec("m_cf_follow", 3, { op: "prose.patch", documentId: DOC_ID, baseVersion: 2, baseContentSha256: sha256Hex("c1"), contentMarkdown: "c2", contentSha256: sha256Hex("c2"), referencedAttachmentIds: [asAttachmentId("att_2")] });
    const lifeConf = mkRec("m_cf_life", 4, { op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "trash", expectedVersion: 5 });
    const upsertConf = mkRec("m_cf_upsert", 5, { op: "object.upsert", entityType: "document", entityId: OTHER_DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "u", contentMarkdown: "" } });
    for (const r of [outlineMut, proseConf, proseFollow, lifeConf, upsertConf]) await confOutbox.enqueue(r);

    await confOutbox.runAtomicOutboxTx(async (tx) => {
      await settleConflictInTx(
        tx,
        await tx.getAllMutations(),
        outlineMut,
        {
          mutationId: outlineMut.mutationId,
          status: "conflict",
          conflict: {
            reason: "outline_field_diverged",
            baseVersion: 1,
            serverVersion: 2,
            ancestorMarkdown: "a",
            serverMarkdown: "srv",
            localMarkdown: "loc",
            outline: {
              documentId: DOC_ID,
              nodeId,
              kind: "field_diverged",
              fields: [],
              baseVersion: 1,
              serverVersion: 2,
              serverUpdatedAt: NOW,
              serverNode: {
                id: nodeId,
                documentId: DOC_ID,
                parentNodeId: null,
                orderKey: "a0",
                contentMarkdown: "srv-node",
                contentText: "srv-node",
                noteMarkdown: "",
                noteText: "",
                checked: false,
                collapsed: false,
                authorType: "human",
                authorId: null,
                sourceBindingId: null,
                mirrorOfNodeId: null,
                mirrorCount: null,
                rolledOverToDocId: null,
                embeddedEntity: null,
                createdAt: NOW,
                updatedAt: NOW,
                deletedAt: null,
              },
              baseContentMarkdown: "a",
              serverContentMarkdown: "srv-node",
              localContentMarkdown: "loc-node",
            },
          },
        },
        NOW,
      );
      await settleConflictInTx(tx, await tx.getAllMutations(), proseConf, { mutationId: proseConf.mutationId, status: "conflict" }, NOW);
      await settleConflictInTx(tx, await tx.getAllMutations(), lifeConf, { mutationId: lifeConf.mutationId, status: "conflict" }, NOW);
      await settleConflictInTx(tx, await tx.getAllMutations(), upsertConf, { mutationId: upsertConf.mutationId, status: "conflict" }, NOW);
    });

    const outDetail = (await confOutbox.getMutation("m_cf_outline"))?.conflictDetail;
    expect(outDetail?.nodeId).toBe(nodeId);
    expect(outDetail?.serverContentMarkdown).toBe("srv-node");
    expect(outDetail?.localContentMarkdown).toBe("loc-node");
    expect(await confOutbox.getMutation("m_cf_follow")).toBeNull();
    const proseAfter = await confOutbox.getMutation("m_cf_prose");
    expect(proseAfter?.conflictDetail?.localContentMarkdown).toBe("c2");
    expect(proseAfter?.op.op === "prose.patch" ? proseAfter.op.referencedAttachmentIds : []).toEqual([
      asAttachmentId("att_1"),
      asAttachmentId("att_2"),
    ]);
    expect((await confOutbox.getMutation("m_cf_life"))?.conflictDetail?.baseVersion).toBe(5);
    expect((await confOutbox.getMutation("m_cf_upsert"))?.conflictDetail?.baseVersion).toBe(0);

    // Extra settleConflictInTx cases: canonicalEntityId override on object.patch, object.patch expectedVersion fallback,
    // object.lifecycle without expectedVersion -> 0, and blob-backed prose followup without contentMarkdown
    const extraConfOutbox = new MemoryOutboxStore("ns_w0_rc_extra");
    const patchConf = mkRec("m_ecf_patch", 1, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 7, patch: { title: "t" } });
    const lifeNoVer = mkRec("m_ecf_life0", 2, { op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "trash" });
    const proseBlobBase = mkRec("m_ecf_pb", 3, { op: "prose.patch", documentId: DOC_ID, baseVersion: 2, baseContentSha256: sha256Hex("b"), contentMarkdown: "base-loc", referencedAttachmentIds: [] });
    const proseBlobFollow = mkRec("m_ecf_pbf", 4, { op: "prose.patch", documentId: DOC_ID, baseVersion: 2, baseContentSha256: sha256Hex("b"), contentBlobSha256: "blob_f", contentSha256: "f".repeat(64), referencedAttachmentIds: [] });
    for (const r of [patchConf, lifeNoVer, proseBlobBase, proseBlobFollow]) await extraConfOutbox.enqueue(r);
    await extraConfOutbox.runAtomicOutboxTx(async (tx) => {
      await settleConflictInTx(tx, await tx.getAllMutations(), patchConf, { mutationId: patchConf.mutationId, status: "conflict", canonicalEntityId: OTHER_DOC_ID }, NOW);
      await settleConflictInTx(tx, await tx.getAllMutations(), lifeNoVer, { mutationId: lifeNoVer.mutationId, status: "conflict" }, NOW);
      await settleConflictInTx(tx, await tx.getAllMutations(), proseBlobBase, { mutationId: proseBlobBase.mutationId, status: "conflict" }, NOW);
    });
    expect((await extraConfOutbox.getMutation("m_ecf_patch"))?.conflictDetail?.entityId).toBe(OTHER_DOC_ID);
    expect((await extraConfOutbox.getMutation("m_ecf_patch"))?.conflictDetail?.baseVersion).toBe(7);
    expect((await extraConfOutbox.getMutation("m_ecf_life0"))?.conflictDetail?.baseVersion).toBe(0);
    const pbAfter = (await extraConfOutbox.getMutation("m_ecf_pb"))?.op;
    expect(pbAfter?.op === "prose.patch" ? pbAfter.contentSha256 : "").toBe(sha256Hex("base-loc"));
  });

  it("rebase handles daily.append rejection rollback, contentText normalization, rebased rejection skipping rollback, and settlePushBatch group outcomes", async () => {
    // 1. reconcileRejectedReplica prunes optimistic daily.append document
    const dailyReplica = new MemoryReplicaStore("ns_w0_daily_rej");
    await dailyReplica.putMeta(readyMeta(50_000));
    await dailyReplica.applyEntriesMonotonic([
      {
        key: `document:${DOC_ID}`,
        entityType: "document",
        entityId: DOC_ID,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: DOC_ID,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW,
        data: { id: DOC_ID, kind: "daily", dailyDate: "2026-12-20", title: "Daily", contentMarkdown: "note" },
      },
    ]);
    const dailyOutcome = await reconcileRejectedReplica({
      replicaStore: dailyReplica,
      op: { op: "daily.append", entityId: DOC_ID, date: "2026-12-20", spaceId: SPC_ID, text: "note" } as never,
      result: { mutationId: "m_daily", status: "rejected", errorCode: "FORBIDDEN" },
      nowIso: NOW,
    });
    expect(dailyOutcome.searchDeleteDocIds).toContain(DOC_ID);

    // 2. settlePushResult: rebased task VERSION_CONFLICT skips checksum invalidation; applied delete updates replica; contentText gets derived
    const outbox = new MemoryOutboxStore("ns_w0_settle_single");
    const replica = new MemoryReplicaStore("ns_w0_settle_single");
    await replica.putMeta(readyMeta(50_000));
    const taskRebaseMut = mkRec("m_sr_task_reb", 1, { op: "object.patch", entityType: "task", entityId: TASK_ID, expectedVersion: 1, patch: { completed: true } });
    const docUpsertApplied = mkRec("m_sr_doc_app", 2, { op: "object.upsert", entityType: "document", entityId: DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "Doc", contentMarkdown: "# Heading" } });
    const docConflict = mkRec("m_sr_doc_conf", 3, { op: "object.patch", entityType: "document", entityId: OTHER_DOC_ID, expectedVersion: 1, patch: { title: "Local" } });
    await outbox.enqueue(taskRebaseMut);
    await outbox.enqueue(docUpsertApplied);
    await outbox.enqueue(docConflict);

    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: taskRebaseMut,
      result: { mutationId: taskRebaseMut.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" },
      nowIso: NOW,
    });
    expect((await replica.getMeta())?.lastChecksumAt).toBe(50_000);

    const upsertRes = await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: docUpsertApplied,
      result: {
        mutationId: docUpsertApplied.mutationId,
        status: "applied",
        newVersion: 1,
        syncSeq: 6,
        entity: { id: DOC_ID, spaceId: SPC_ID, kind: "article", title: "Doc", contentMarkdown: "# Heading", version: 1, updatedAt: NOW },
      },
      nowIso: NOW,
    });
    expect(upsertRes.searchUpsertDoc?.contentText).toBe("Heading");
    expect("redirectAlias" in upsertRes).toBe(false);
    expect("searchDeleteDocId" in upsertRes).toBe(false);

    // applied with assignedFields only (no entity), redirected outcome, and delete outcome
    const assignedMut = mkRec("m_sr_assigned", 4, { op: "object.upsert", entityType: "document", entityId: OTHER_DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "Assigned", contentMarkdown: "body" } });
    const redirMut = mkRec("m_sr_redir", 5, { op: "object.patch", entityType: "document", entityId: OTHER_DOC_ID, patch: { title: "r" } });
    const delMut = mkRec("m_sr_del", 6, { op: "object.lifecycle", entityType: "document", entityId: DOC_ID, transition: "delete" });
    for (const r of [assignedMut, redirMut, delMut]) await outbox.enqueue(r);
    const assignedOut = await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: assignedMut,
      result: { mutationId: assignedMut.mutationId, status: "applied", assignedFields: { title: "SrvAssigned", contentMarkdown: "# FromAssigned" } },
      nowIso: NOW,
    });
    expect(assignedOut.searchUpsertDoc).toBeDefined();
    const redirOut = await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: redirMut,
      result: { mutationId: redirMut.mutationId, status: "redirected", canonicalEntityId: DOC_ID },
      nowIso: NOW,
    });
    expect(redirOut.redirectAlias?.canonicalId).toBe(DOC_ID);
    const delOut = await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: delMut,
      result: { mutationId: delMut.mutationId, status: "applied" },
      nowIso: NOW,
    });
    expect(delOut.searchDeleteDocId).toBe(DOC_ID);

    // Conflict carrying entity payload must NOT write into replica
    const conflictOnlyDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD8");
    const conflictOnlyMut = mkRec("m_sr_doc_conf_only", 7, { op: "object.patch", entityType: "document", entityId: conflictOnlyDocId, expectedVersion: 1, patch: { title: "Local" } });
    await outbox.enqueue(conflictOnlyMut);
    await settlePushResult({
      replicaStore: replica,
      outboxStore: outbox,
      mutation: conflictOnlyMut,
      result: {
        mutationId: conflictOnlyMut.mutationId,
        status: "conflict",
        entity: { id: conflictOnlyDocId, spaceId: SPC_ID, kind: "article", title: "ShouldNotApply", contentMarkdown: "", version: 2, updatedAt: NOW },
      },
      nowIso: NOW,
    });
    expect(await replica.getEntity("document", conflictOnlyDocId)).toBeNull();

    // 3. settlePushBatch: empty returns []; deferredGroupAborted conflict & rebased siblings transition cleanly without rollback
    expect(await settlePushBatch({ replicaStore: replica, outboxStore: outbox, entries: [], nowIso: NOW })).toEqual([]);
    const bOutbox = new MemoryOutboxStore("ns_w0_settle_batch");
    const bReplica = new MemoryReplicaStore("ns_w0_settle_batch");
    await bReplica.putMeta(readyMeta(50_000));
    const grpConfA = mkRec("m_gb_conf_a", 1, { op: "object.patch", entityType: "document", entityId: DOC_ID, expectedVersion: 1, patch: { title: "A" } }, { groupId: "grp_conf" });
    const grpConfB = mkRec("m_gb_conf_b", 2, { op: "object.patch", entityType: "document", entityId: OTHER_DOC_ID, expectedVersion: 1, patch: { title: "B" } }, { groupId: "grp_conf" });
    const grpRebA = mkRec("m_gb_reb_a", 3, { op: "object.patch", entityType: "task", entityId: TASK_ID, expectedVersion: 1, patch: { completed: true } }, { groupId: "grp_reb" });
    const grpRebB = mkRec("m_gb_reb_b", 4, { op: "object.patch", entityType: "task", entityId: OTHER_TASK_ID, patch: { priority: "p1" } }, { groupId: "grp_reb" });
    const batchDocUpsert = mkRec("m_gb_doc_up", 5, { op: "object.upsert", entityType: "document", entityId: DOC_ID, payload: { spaceId: SPC_ID, kind: "article", title: "Batch", contentMarkdown: "# Batch" } });
    const batchNullGrpReb = mkRec("m_gb_null_reb", 6, { op: "object.patch", entityType: "task", entityId: TASK_ID, expectedVersion: 2, patch: { completed: false } });
    const batchNullGrpDef = mkRec("m_gb_null_def", 7, { op: "object.patch", entityType: "task", entityId: OTHER_TASK_ID, patch: { title: "Def" } });
    const batchDocMerged = mkRec("m_gb_doc_mrg", 8, { op: "prose.patch", documentId: OTHER_DOC_ID, baseVersion: 1, baseContentSha256: sha256Hex("a"), contentMarkdown: "b", referencedAttachmentIds: [] });
    const batchAssigned = mkRec("m_gb_assigned", 9, { op: "object.upsert", entityType: "document", entityId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FD9"), payload: { spaceId: SPC_ID, kind: "article", title: "Asgn", contentMarkdown: "x" } });
    for (const r of [grpConfA, grpConfB, grpRebA, grpRebB, batchDocUpsert, batchNullGrpReb, batchNullGrpDef, batchDocMerged, batchAssigned]) await bOutbox.enqueue(r);

    const batchOut = await settlePushBatch({
      replicaStore: bReplica,
      outboxStore: bOutbox,
      entries: [
        { mutation: grpConfA, result: { mutationId: grpConfA.mutationId, status: "conflict", entity: { id: DOC_ID, title: "SkipMe" } } },
        { mutation: grpConfB, result: { mutationId: grpConfB.mutationId, status: "rejected", errorCode: "GROUP_ABORTED" }, deferredGroupAborted: true },
        { mutation: grpRebA, result: { mutationId: grpRebA.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" } },
        { mutation: grpRebB, result: { mutationId: grpRebB.mutationId, status: "rejected", errorCode: "GROUP_ABORTED" }, deferredGroupAborted: true },
        { mutation: batchDocUpsert, result: { mutationId: batchDocUpsert.mutationId, status: "applied", newVersion: 1, syncSeq: 2, entity: { id: DOC_ID, spaceId: SPC_ID, kind: "article", title: "Batch", contentMarkdown: "# Batch", version: 1, updatedAt: NOW } } },
        { mutation: batchNullGrpReb, result: { mutationId: batchNullGrpReb.mutationId, status: "rejected", errorCode: "VERSION_CONFLICT" } },
        { mutation: batchNullGrpDef, result: { mutationId: batchNullGrpDef.mutationId, status: "rejected", errorCode: "GROUP_ABORTED" }, deferredGroupAborted: true },
        { mutation: batchDocMerged, result: { mutationId: batchDocMerged.mutationId, status: "merged", newVersion: 2, syncSeq: 3, entity: { id: OTHER_DOC_ID, spaceId: SPC_ID, kind: "article", title: "Mrg", contentMarkdown: "# Merged", version: 2, updatedAt: NOW } } },
        { mutation: batchAssigned, result: { mutationId: batchAssigned.mutationId, status: "applied", assignedFields: { title: "SrvA" } } },
      ],
      nowIso: NOW,
    });
    expect(batchOut.find((o) => o.mutation.mutationId === "m_gb_conf_b")?.cascadeBlockedWithoutSettle).toBe(true);
    expect((await bOutbox.getMutation("m_gb_conf_b"))?.lastErrorCode).toBe("DEPENDENCY_CONFLICT");
    expect((await bOutbox.getMutation("m_gb_reb_b"))?.status).toBe("pending");
    expect((await bOutbox.getMutation("m_gb_null_def"))).toBeNull();
    const docUpOutcome = batchOut.find((o) => o.mutation.mutationId === "m_gb_doc_up")?.outcome;
    expect(docUpOutcome?.searchUpsertDoc?.contentText).toBe("Batch");
    expect(docUpOutcome && "searchDeleteDocId" in docUpOutcome).toBe(false);
    expect(batchOut.find((o) => o.mutation.mutationId === "m_gb_doc_mrg")?.outcome.searchUpsertDoc?.contentText).toBe("Merged");
    expect(batchOut.find((o) => o.mutation.mutationId === "m_gb_assigned")?.outcome.searchUpsertDoc).toBeDefined();
    expect((await bReplica.getMeta())?.lastChecksumAt).toBeNull();
  });
});
