import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type { OutboxMutationRecord, SyncTransport } from "../types/index.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const SPC = asSpaceId("spc_r1_recovery");
const DOC_A = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5RA1");
const DOC_B = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5RA2");
const DOC_C = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5RA3");
const NOW_ISO = "2026-12-20T01:00:00.000Z";

function makeReadyMeta() {
  return {
    key: "primary" as const,
    syncEpoch: "ep_r1",
    lastSeq: 1,
    scopeHash: "sc_r1",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: null,
    bootstrapCursor: null,
    lastChecksumAt: 999_999,
    lastPullAt: 1,
    lastPushAt: 1,
    serverInstanceId: "srv_r1",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 1,
  };
}

function makeTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return {
    push: (req: SyncPushRequest): Promise<SyncPushResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_r1",
        serverCurrentSeq: 2,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          newVersion: 2,
        })),
        workspaceSchemaVersion: 1,
      }),
    pull: () =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_r1",
        syncEpoch: "ep_r1",
        serverCurrentSeq: 2,
        bootstrapStartSeq: null,
        scopeHash: "sc_r1",
        rebootstrapRequired: false,
        rebootstrapReason: null,
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 2,
      }),
    checksums: () =>
      Promise.resolve({ syncEpoch: "ep_r1", serverCurrentSeq: 2, stale: false, buckets: [] }),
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

function makeDocOp(id: ReturnType<typeof asDocumentId>, title: string) {
  return {
    op: "object.upsert" as const,
    entityType: "document" as const,
    entityId: id,
    payload: { spaceId: SPC, kind: "article" as const, title, contentMarkdown: `# ${title}` },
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
    clientId: "cli_r1",
    clientSeq,
    partitionKey: overrides?.partitionKey ?? `doc:${op.op === "prose.patch" ? op.documentId : op.entityId}`,
    dependsOn: overrides?.dependsOn ?? [],
    op,
    status: overrides?.status ?? "pending",
    retryCount: overrides?.retryCount ?? 0,
    nextRetryAt: overrides?.nextRetryAt ?? 0,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...(overrides?.groupId !== undefined ? { groupId: overrides.groupId } : {}),
    ...(overrides?.derivedFromMutationId !== undefined
      ? { derivedFromMutationId: overrides.derivedFromMutationId }
      : {}),
    ...(overrides?.lastErrorCode !== undefined ? { lastErrorCode: overrides.lastErrorCode } : {}),
    ...(overrides?.lastErrorMessage !== undefined
      ? { lastErrorMessage: overrides.lastErrorMessage }
      : {}),
  };
}

async function captureError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error("Expected operation to reject");
}

describe("R1 dead-letter and blocked recovery contracts", () => {
  test("previewDiscardDeadLetter reports exact group + transitive counts and blocks silent cascade or atomic detach", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_preview_dl");
    const replica = new MemoryReplicaStore("ns_r1_preview_dl");
    const engine = new SyncEngine({
      namespace: "ns_r1_preview_dl",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      await outbox.putDeadLetter({
        mutationId: "dl_grp_root",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_A}`,
        groupId: "grp_atomic_1",
        dependsOn: [],
        op: makeDocOp(DOC_A, "Root"),
        errorCode: "PAYLOAD_TOO_LARGE",
        errorMessage: "Too big",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_grp_sib", 2, makeDocOp(DOC_B, "Sibling"), {
          groupId: "grp_atomic_1",
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_trans_dep", 3, makeDocOp(DOC_C, "Derived"), {
          dependsOn: [],
          derivedFromMutationId: "m_grp_sib",
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );

      const preview = await engine.previewDiscardDeadLetter("dl_grp_root");
      expect(preview).toMatchObject({
        kind: "dead_letter",
        targetMutationId: "dl_grp_root",
        groupId: "grp_atomic_1",
        isAtomicGroup: true,
        hasDependents: true,
        affectedMutationIds: ["dl_grp_root", "m_grp_sib", "m_trans_dep"],
        totalCount: 3,
        sameGroupCount: 1,
        transitiveDependentCount: 1,
        allowedDependentActions: ["drop"],
      });
      expect(preview.entitySummaries.map((s) => `${s.mutationId}:${s.relation}:${s.status}`)).toEqual([
        "dl_grp_root:target:dead_letter",
        "m_grp_sib:same_group:blocked_by_dependency",
        "m_trans_dep:transitive_dependent:blocked_by_dependency",
      ]);

      // Omitting confirmation must fail closed without deleting anything
      const missingConfirm = await captureError(() => engine.discardDeadLetter("dl_grp_root"));
      expect(missingConfirm).toMatchObject({ code: "DISCARD_CONFIRMATION_REQUIRED" });
      expect(await outbox.listDeadLetters()).toHaveLength(1);
      expect(await outbox.listMutations()).toHaveLength(2);

      // Atomic group cannot be detached with keep_detached
      const detachErr = await captureError(() =>
        engine.discardDeadLetter("dl_grp_root", {
          dependentAction: "keep_detached",
          expectedAffectedIds: preview.affectedMutationIds,
        }),
      );
      expect(detachErr).toMatchObject({ code: "ATOMIC_GROUP_CANNOT_DETACH" });
      expect(await outbox.listDeadLetters()).toHaveLength(1);
      expect(await outbox.listMutations()).toHaveLength(2);

      // Stale preview fails closed with diff and zero deletions
      await outbox.enqueue(
        makeRecord("m_late_dep", 4, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_late_dep"),
          patch: { title: "Late" },
        }, {
          dependsOn: ["m_trans_dep"],
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      const staleErr = await captureError(() =>
        engine.discardDeadLetter("dl_grp_root", {
          dependentAction: "drop",
          expectedAffectedIds: preview.affectedMutationIds,
        }),
      );
      expect(staleErr).toMatchObject({
        code: "DISCARD_PREVIEW_STALE",
        details: {
          diff: {
            addedMutationIds: ["m_late_dep"],
            removedMutationIds: [],
          },
          latestPreview: {
            affectedMutationIds: ["dl_grp_root", "m_grp_sib", "m_trans_dep", "m_late_dep"],
            totalCount: 4,
          },
        },
      });
      expect(await outbox.listDeadLetters()).toHaveLength(1);
      expect(await outbox.listMutations()).toHaveLength(3);

      // Fresh preview succeeds atomically
      const freshPreview = await engine.previewDiscardDeadLetter("dl_grp_root");
      await engine.discardDeadLetter("dl_grp_root", {
        dependentAction: "drop",
        expectedAffectedIds: freshPreview.affectedMutationIds,
      });
      expect(await outbox.listDeadLetters()).toEqual([]);
      expect(await outbox.listMutations()).toEqual([]);
    } finally {
      await engine.stop();
    }
  });

  test("non-group dead letter supports keep_detached, isolated item discards directly, and export strips credentials", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_detach_export");
    const replica = new MemoryReplicaStore("ns_r1_detach_export");
    const engine = new SyncEngine({
      namespace: "ns_r1_detach_export",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      await outbox.putDeadLetter({
        mutationId: "dl_export_1",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_A}`,
        dependsOn: ["dep_prior"],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_A,
          patch: { title: "Recoverable" },
        },
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Failed with Authorization: Bearer secret_tok_12345",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_child_keep", 2, makeDocOp(DOC_B, "Child"), {
          dependsOn: ["dl_export_1"],
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );

      const exported = await engine.exportDeadLetterPayload("dl_export_1");
      expect(exported).toMatchObject({
        schemaVersion: 1,
        mutationId: "dl_export_1",
        groupId: null,
        partitionKey: `doc:${DOC_A}`,
        errorCode: "VALIDATION_ERROR",
        failedAt: NOW_ISO,
        retryable: false,
        dependsOn: ["dep_prior"],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_A,
        },
      });
      expect(JSON.stringify(exported)).not.toContain("secret_tok_12345");
      expect(exported.errorMessage).toContain("[REDACTED]");

      const preview = await engine.previewDiscardDeadLetter("dl_export_1");
      expect(preview.isAtomicGroup).toBe(false);
      expect(preview.allowedDependentActions).toEqual(["drop", "keep_detached"]);
      await engine.discardDeadLetter("dl_export_1", {
        dependentAction: "keep_detached",
        expectedAffectedIds: preview.affectedMutationIds,
      });
      expect(await outbox.listDeadLetters()).toEqual([]);
      expect(await outbox.getMutation("m_child_keep")).toMatchObject({
        status: "pending",
        dependsOn: [],
      });

      // Isolated dead letter may be discarded directly without options
      await outbox.putDeadLetter({
        mutationId: "dl_isolated",
        clientId: "cli_r1",
        clientSeq: 3,
        partitionKey: `doc:${DOC_C}`,
        dependsOn: [],
        op: makeDocOp(DOC_C, "Isolated"),
        errorCode: "FORBIDDEN",
        errorMessage: "Denied",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await engine.discardDeadLetter("dl_isolated");
      expect(await outbox.listDeadLetters()).toEqual([]);
    } finally {
      await engine.stop();
    }
  });

  test("previewDiscardBlockedMutation, stale check, and listBlockedMutationDetails report upstream blockers & actions", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_blocked_details");
    const replica = new MemoryReplicaStore("ns_r1_blocked_details");
    const engine = new SyncEngine({
      namespace: "ns_r1_blocked_details",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      await outbox.putDeadLetter({
        mutationId: "dl_up",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_A}`,
        dependsOn: [],
        op: makeDocOp(DOC_A, "Dead"),
        errorCode: "FORBIDDEN",
        errorMessage: "No access",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_conflict_up", 2, makeDocOp(DOC_B, "Conflict"), {
          status: "conflict",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_blocked_both", 3, makeDocOp(DOC_C, "Both"), {
          dependsOn: ["dl_up", "m_conflict_up"],
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_blocked_leaf", 4, {
          op: "daily.append",
          entityId: DOC_C,
          date: "2026-12-20",
          nodeId: asOutlineNodeId("nod_r1_leaf"),
          input: { contentMarkdown: "Leaf" },
        }, {
          dependsOn: ["m_blocked_both"],
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_blocked_free", 5, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_r1_free"),
          patch: { title: "Retryable" },
        }, {
          dependsOn: [],
          status: "blocked_by_dependency",
          lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        }),
      );

      const details = await engine.listBlockedMutationDetails();
      const byId = new Map(details.map((d) => [d.mutation.mutationId, d]));
      expect(byId.get("m_blocked_both")).toMatchObject({
        deadLetterBlockerIds: ["dl_up"],
        conflictBlockerIds: ["m_conflict_up"],
        canRetryDirectly: false,
        allowedActions: ["discard"],
      });
      expect(byId.get("m_blocked_leaf")).toMatchObject({
        deadLetterBlockerIds: ["dl_up"],
        conflictBlockerIds: ["m_conflict_up"],
        canRetryDirectly: false,
        allowedActions: ["discard"],
      });
      expect(byId.get("m_blocked_free")).toMatchObject({
        deadLetterBlockerIds: [],
        conflictBlockerIds: [],
        canRetryDirectly: true,
        allowedActions: ["retry", "discard"],
      });

      const preview = await engine.previewDiscardBlockedMutation("m_blocked_both");
      expect(preview).toMatchObject({
        kind: "blocked_mutation",
        targetMutationId: "m_blocked_both",
        hasDependents: true,
        affectedMutationIds: ["m_blocked_both", "m_blocked_leaf"],
        totalCount: 2,
        sameGroupCount: 0,
        transitiveDependentCount: 1,
      });

      const noConfirmErr = await captureError(() => engine.discardBlockedMutation("m_blocked_both"));
      expect(noConfirmErr).toMatchObject({ code: "DISCARD_CONFIRMATION_REQUIRED" });
      expect(await outbox.getMutation("m_blocked_both")).not.toBeNull();

      const staleErr = await captureError(() =>
        engine.discardBlockedMutation("m_blocked_both", {
          dependentAction: "drop",
          expectedAffectedIds: ["m_blocked_both"],
        }),
      );
      expect(staleErr).toMatchObject({ code: "DISCARD_PREVIEW_STALE" });

      await engine.discardBlockedMutation("m_blocked_both", {
        dependentAction: "keep_detached",
        expectedAffectedIds: preview.affectedMutationIds,
      });
      expect(await outbox.getMutation("m_blocked_both")).toBeNull();
      expect(await outbox.getMutation("m_blocked_leaf")).toMatchObject({
        status: "pending",
        dependsOn: [],
      });
    } finally {
      await engine.stop();
    }
  });

  test("oversized unit dead-letters without infinite retry and never starves unrelated inbox partition", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_no_starve");
    const replica = new MemoryReplicaStore("ns_r1_no_starve");
    await replica.putMeta(makeReadyMeta());
    let pushCalls = 0;
    const pushedIds: string[] = [];
    const engine = new SyncEngine({
      namespace: "ns_r1_no_starve",
      outboxStore: outbox,
      replicaStore: replica,
      initialOnline: false,
      transport: makeTransport({
        push: (req) => {
          pushCalls += 1;
          pushedIds.push(...req.mutations.map((m) => m.mutationId));
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_r1",
            serverCurrentSeq: 2 + pushCalls,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "applied" as const,
              newVersion: 2,
            })),
            workspaceSchemaVersion: 1,
          });
        },
      }),
    });
    await engine.start();
    try {
      await outbox.enqueue(
        makeRecord("m_huge_group_1", 1, {
          op: "prose.patch",
          documentId: DOC_A,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "a".repeat(270 * 1024),
          referencedAttachmentIds: [],
        }, { groupId: "grp_huge_r1" }),
      );
      await outbox.enqueue(
        makeRecord("m_huge_group_2", 2, {
          op: "prose.patch",
          documentId: DOC_B,
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: "b".repeat(270 * 1024),
          referencedAttachmentIds: [],
        }, { groupId: "grp_huge_r1" }),
      );
      await outbox.enqueue(
        makeRecord("m_inbox_ok", 3, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_r1_inbox"),
          patch: { title: "Inbox OK" },
        }),
      );

      engine.setOnline(true);
      await engine.syncNow();
      expect(pushedIds).toEqual(["m_inbox_ok"]);
      expect((await outbox.listDeadLetters()).map((d) => d.mutationId)).toEqual(["m_huge_group_1"]);

      // Subsequent sync cycle does not retry the oversized dead-lettered group and still pushes new inbox ops
      await outbox.enqueue(
        makeRecord("m_inbox_ok_2", 4, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_r1_inbox_2"),
          patch: { title: "Inbox OK 2" },
        }),
      );
      await engine.syncNow();
      expect(pushedIds).toEqual(["m_inbox_ok", "m_inbox_ok_2"]);
      expect((await outbox.listDeadLetters()).map((d) => d.mutationId)).toEqual(["m_huge_group_1"]);
    } finally {
      await engine.stop();
    }
  });

  test("covers missing targets, duplicate expectedAffectedIds, blocked atomic detach guard, nested export redaction, and multi-blocker keep_detached", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_edges");
    const replica = new MemoryReplicaStore("ns_r1_edges");
    const engine = new SyncEngine({
      namespace: "ns_r1_edges",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      expect(await captureError(() => engine.previewDiscardDeadLetter("missing_dl"))).toBeInstanceOf(Error);
      expect(await captureError(() => engine.previewDiscardBlockedMutation("missing_blk"))).toBeInstanceOf(Error);
      expect(await captureError(() => engine.exportDeadLetterPayload("missing_dl"))).toBeInstanceOf(Error);

      await outbox.putDeadLetter({
        mutationId: "dl_nested_secret",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: "custom:item:obj_1",
        dependsOn: [],
        op: {
          op: "object.upsert",
          entityType: "custom:item",
          entityId: "obj_1" as never,
          payload: {
            spaceId: SPC,
            title: "Keep title",
            data: {
              apiKey: "sk_live_secret_999",
              authorization: "Bearer raw_tok_abc",
              nested: [{ access_token: "tok_nested_1", note: "api_key=inline_secret_2" }],
            },
          },
        },
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Rejected api_key=err_secret_3",
        failedAt: NOW_ISO,
        retryable: false,
      });
      const exported = await engine.exportDeadLetterPayload("dl_nested_secret");
      const rawJson = JSON.stringify(exported);
      expect(rawJson).not.toContain("sk_live_secret_999");
      expect(rawJson).not.toContain("raw_tok_abc");
      expect(rawJson).not.toContain("tok_nested_1");
      expect(rawJson).not.toContain("inline_secret_2");
      expect(rawJson).not.toContain("err_secret_3");
      expect(rawJson).toContain("Keep title");

      // Duplicate IDs in expectedAffectedIds must fail closed as DISCARD_PREVIEW_STALE
      const dupErr = await captureError(() =>
        engine.discardDeadLetter("dl_nested_secret", {
          dependentAction: "drop",
          expectedAffectedIds: ["dl_nested_secret", "dl_nested_secret"],
        }),
      );
      expect(dupErr).toMatchObject({ code: "DISCARD_PREVIEW_STALE" });

      // Atomic blocked group refuses keep_detached
      await outbox.enqueue(
        makeRecord("blk_grp_1", 2, makeDocOp(DOC_A, "G1"), {
          groupId: "grp_blk_atom",
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      await outbox.enqueue(
        makeRecord("blk_grp_2", 3, makeDocOp(DOC_B, "G2"), {
          groupId: "grp_blk_atom",
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      const grpBlkPreview = await engine.previewDiscardBlockedMutation("blk_grp_1");
      expect(grpBlkPreview).toMatchObject({
        isAtomicGroup: true,
        sameGroupCount: 1,
        transitiveDependentCount: 0,
        allowedDependentActions: ["drop"],
      });
      const blkDetachErr = await captureError(() =>
        engine.discardBlockedMutation("blk_grp_1", {
          dependentAction: "keep_detached",
          expectedAffectedIds: grpBlkPreview.affectedMutationIds,
        }),
      );
      expect(blkDetachErr).toMatchObject({ code: "ATOMIC_GROUP_CANNOT_DETACH" });

      // Multi-blocker keep_detached strips discarded parent while staying blocked by remaining dead letter
      await outbox.putDeadLetter({
        mutationId: "dl_still_ext",
        clientId: "cli_r1",
        clientSeq: 4,
        partitionKey: `doc:${DOC_C}`,
        dependsOn: [],
        op: makeDocOp(DOC_C, "Still Dead"),
        errorCode: "FORBIDDEN",
        errorMessage: "Denied",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("blk_target", 5, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_target"),
          patch: { title: "Target" },
        }, {
          status: "blocked_by_dependency",
          lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        }),
      );
      await outbox.enqueue(
        makeRecord("blk_multi_child", 6, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_multi_child"),
          patch: { title: "Multi" },
        }, {
          dependsOn: ["blk_target", "dl_still_ext"],
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      const retryBlockedErr = await captureError(() => engine.retryBlockedMutation("blk_multi_child"));
      expect(retryBlockedErr instanceof Error ? retryBlockedErr.message : "").toMatch(/unresolved/i);
      const multiPreview = await engine.previewDiscardBlockedMutation("blk_target");
      await engine.discardBlockedMutation("blk_target", {
        dependentAction: "keep_detached",
        expectedAffectedIds: multiPreview.affectedMutationIds,
      });
      expect(await outbox.getMutation("blk_target")).toBeNull();
      expect(await outbox.getMutation("blk_multi_child")).toMatchObject({
        status: "blocked_by_dependency",
        dependsOn: ["dl_still_ext"],
      });

      // Same multi-blocker keep_detached on dead letter
      const dlRetainPreview = await engine.previewDiscardDeadLetter("dl_still_ext");
      await outbox.enqueue(
        makeRecord("blk_third", 7, {
          op: "object.patch",
          entityType: "task",
          entityId: asTaskId("tsk_third"),
          patch: { title: "Third" },
        }, {
          dependsOn: ["dl_still_ext", "dl_nested_secret"],
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      const staleDlRetain = await captureError(() =>
        engine.discardDeadLetter("dl_still_ext", {
          dependentAction: "keep_detached",
          expectedAffectedIds: dlRetainPreview.affectedMutationIds,
        }),
      );
      expect(staleDlRetain).toMatchObject({ code: "DISCARD_PREVIEW_STALE" });

      const freshDlRetain = await engine.previewDiscardDeadLetter("dl_still_ext");
      await engine.discardDeadLetter("dl_still_ext", {
        dependentAction: "keep_detached",
        expectedAffectedIds: freshDlRetain.affectedMutationIds,
      });
      expect(await outbox.getMutation("blk_multi_child")).toMatchObject({
        status: "pending",
        dependsOn: [],
      });
      expect(await outbox.getMutation("blk_third")).toMatchObject({
        status: "blocked_by_dependency",
        dependsOn: ["dl_nested_secret"],
      });

      // Single outline op exceeding schema string cap throws typed PAYLOAD_TOO_LARGE without partial writes
      const hugeOutlineErr = await captureError(() =>
        engine.enqueueMutationGroup(
          [
            {
              op: "outline.batch",
              entityId: DOC_A,
              operations: [
                {
                  op: "create",
                  id: asOutlineNodeId("nod_over_str_1"),
                  parentNodeId: null,
                  contentMarkdown: "x".repeat(200_001),
                },
              ],
            },
          ],
          "grp_outline_over_str",
        ),
      );
      expect(hugeOutlineErr).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
      expect(await outbox.getMutation("nod_over_str_1")).toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("drop deletes pending non-group and conflict same-group dependents matching preview, and refuses in_flight", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_drop_parity");
    const replica = new MemoryReplicaStore("ns_r1_drop_parity");
    const engine = new SyncEngine({
      namespace: "ns_r1_drop_parity",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      await outbox.putDeadLetter({
        mutationId: "dl_parity_root",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_A}`,
        groupId: "grp_parity",
        dependsOn: [],
        op: makeDocOp(DOC_A, "Root"),
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Failed",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_conflict_sib", 2, makeDocOp(DOC_B, "Conflict Sib"), {
          groupId: "grp_parity",
          status: "conflict",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_pending_dep", 3, makeDocOp(DOC_C, "Pending Non-Group Dep"), {
          dependsOn: ["dl_parity_root"],
          status: "pending",
        }),
      );

      const preview = await engine.previewDiscardDeadLetter("dl_parity_root");
      expect(preview.affectedMutationIds).toEqual([
        "dl_parity_root",
        "m_conflict_sib",
        "m_pending_dep",
      ]);

      await engine.discardDeadLetter("dl_parity_root", {
        dependentAction: "drop",
        expectedAffectedIds: preview.affectedMutationIds,
      });
      expect(await outbox.listDeadLetters()).toEqual([]);
      expect(await outbox.listMutations()).toEqual([]);

      // Blocked mutation drop also deletes pending/conflict dependents atomically
      await outbox.enqueue(
        makeRecord("blk_root", 4, makeDocOp(DOC_A, "BlkRoot"), {
          groupId: "grp_blk_parity",
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        }),
      );
      await outbox.enqueue(
        makeRecord("blk_sib_conflict", 5, makeDocOp(DOC_B, "BlkSibConflict"), {
          groupId: "grp_blk_parity",
          status: "conflict",
        }),
      );
      await outbox.enqueue(
        makeRecord("blk_dep_pending", 6, makeDocOp(DOC_C, "BlkDepPending"), {
          dependsOn: ["blk_root"],
          status: "pending",
        }),
      );
      const blkPreview = await engine.previewDiscardBlockedMutation("blk_root");
      expect(blkPreview.affectedMutationIds).toEqual([
        "blk_root",
        "blk_sib_conflict",
        "blk_dep_pending",
      ]);
      await engine.discardBlockedMutation("blk_root", {
        dependentAction: "drop",
        expectedAffectedIds: blkPreview.affectedMutationIds,
      });
      expect(await outbox.listMutations()).toEqual([]);

      // In-flight dependent aborts drop fail-closed with zero deletions
      await outbox.putDeadLetter({
        mutationId: "dl_inflight_root",
        clientId: "cli_r1",
        clientSeq: 7,
        partitionKey: `doc:${DOC_A}`,
        dependsOn: [],
        op: makeDocOp(DOC_A, "InFlightRoot"),
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Failed",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_inflight_dep", 8, makeDocOp(DOC_B, "InFlightDep"), {
          dependsOn: ["dl_inflight_root"],
          status: "in_flight",
        }),
      );
      const inflightPreview = await engine.previewDiscardDeadLetter("dl_inflight_root");
      const inflightErr = await captureError(() =>
        engine.discardDeadLetter("dl_inflight_root", {
          dependentAction: "drop",
          expectedAffectedIds: inflightPreview.affectedMutationIds,
        }),
      );
      expect(inflightErr).toMatchObject({ code: "DEPENDENT_MUTATION_IN_FLIGHT" });
      expect(await outbox.listDeadLetters()).toHaveLength(1);
      expect(await outbox.getMutation("m_inflight_dep")).not.toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("exportDeadLetterPayload redacts deeply nested secrets, max-depth overflow, cycles, and credential text patterns", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_export_redaction");
    const replica = new MemoryReplicaStore("ns_r1_export_redaction");
    const engine = new SyncEngine({
      namespace: "ns_r1_export_redaction",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      // Nest 16 levels deep (past legacy depth 12 ceiling)
      let deepObj: Record<string, unknown> = {
        password: "deep_password_val",
        note: "connect https://alice:s3cr3tPass@example.com:8443/api and password=inline_pw_1",
      };
      for (let i = 0; i < 16; i += 1) {
        deepObj = { [`lvl_${i}`]: deepObj };
      }

      // Nest 70 levels deep (past safe max depth 64 -> must fail closed as [REDACTED_MAX_DEPTH])
      let tooDeepObj: Record<string, unknown> = { secret: "ultra_deep_secret" };
      for (let i = 0; i < 70; i += 1) {
        tooDeepObj = { n: tooDeepObj };
      }

      const circular: Record<string, unknown> = { ok: "value" };
      circular.self = circular;

      await outbox.putDeadLetter({
        mutationId: "dl_deep_redact",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: "custom:item:obj_redact",
        dependsOn: [],
        op: {
          op: "object.upsert",
          entityType: "custom:item",
          entityId: "obj_redact" as never,
          payload: {
            spaceId: SPC,
            title: "Basic usage guide",
            data: {
              deep: deepObj,
              tooDeep: tooDeepObj,
              circular,
              samples: [
                "Authorization: Basic dXNlcjpwYXNz",
                "Authorization: Bearer jwt_secret_token",
                "password=pw_val_1 passwd=pw_val_2 client_secret=cs_val_3 secret=sec_val_4",
                "cookie=ck_val_5",
                "set-cookie: sid=sc_val_6; HttpOnly; Path=/",
                "https://admin:url_pass_7@db.internal:5432/inkade",
                "token=tok_val_8 api_key=ak_val_9",
              ],
            },
          },
        },
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Failed set-cookie: sid=err_cookie_0 and https://bob:err_url_pw@host.test/x",
        failedAt: NOW_ISO,
        retryable: false,
      });

      const exported = await engine.exportDeadLetterPayload("dl_deep_redact");
      const rawJson = JSON.stringify(exported);
      for (const secret of [
        "deep_password_val",
        "s3cr3tPass",
        "inline_pw_1",
        "ultra_deep_secret",
        "dXNlcjpwYXNz",
        "jwt_secret_token",
        "pw_val_1",
        "pw_val_2",
        "cs_val_3",
        "sec_val_4",
        "ck_val_5",
        "sc_val_6",
        "url_pass_7",
        "tok_val_8",
        "ak_val_9",
        "err_cookie_0",
        "err_url_pw",
      ]) {
        expect(rawJson).not.toContain(secret);
      }
      expect(rawJson).toContain("[REDACTED_MAX_DEPTH]");
      expect(rawJson).toContain("[CIRCULAR]");
      expect(rawJson).toContain("Basic usage guide");
      expect(rawJson).toContain("https://[REDACTED]@db.internal:5432/inkade");
    } finally {
      await engine.stop();
    }
  });

  test("clears lastChecksumAt on non-optimistic discard, preserves CONFLICT_DISCARDED_DEPENDENCY barrier, and guards retryBlockedMutation target status", async () => {
    const outbox = new MemoryOutboxStore("ns_r1_survivor_kills");
    const replica = new MemoryReplicaStore("ns_r1_survivor_kills");
    await replica.putMeta(makeReadyMeta());
    const engine = new SyncEngine({
      namespace: "ns_r1_survivor_kills",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await engine.start();
    try {
      // Non-optimistic patch discard resets lastChecksumAt so checksum repair runs
      await outbox.putDeadLetter({
        mutationId: "dl_checksum_reset",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_A}`,
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_A,
          patch: { title: "Trigger checksum repair" },
        },
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Bad patch",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await engine.discardDeadLetter("dl_checksum_reset");
      expect((await replica.getMeta())?.lastChecksumAt).toBeNull();

      // CONFLICT_DISCARDED_DEPENDENCY child stays blocked when upstream dead letter is retried
      await outbox.putDeadLetter({
        mutationId: "dl_conflict_guard_root",
        clientId: "cli_r1",
        clientSeq: 2,
        partitionKey: `doc:${DOC_B}`,
        dependsOn: [],
        op: makeDocOp(DOC_B, "GuardRoot"),
        errorCode: "VALIDATION_ERROR",
        errorMessage: "Temporary",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_conflict_guard_child", 3, makeDocOp(DOC_C, "GuardChild"), {
          dependsOn: ["dl_conflict_guard_root"],
          status: "blocked_by_dependency",
          lastErrorCode: "CONFLICT_DISCARDED_DEPENDENCY",
        }),
      );
      await engine.retryDeadLetter("dl_conflict_guard_root");
      expect((await outbox.getMutation("m_conflict_guard_child"))?.status).toBe(
        "blocked_by_dependency",
      );

      // retryBlockedMutation rejects both missing IDs and non-blocked pending mutations
      expect(
        await captureError(() => engine.retryBlockedMutation("missing_blk_id")),
      ).toBeInstanceOf(Error);
      await outbox.enqueue(
        makeRecord("m_pending_not_blocked", 4, makeDocOp(DOC_A, "Pending"), {
          status: "pending",
        }),
      );
      expect(
        await captureError(() => engine.retryBlockedMutation("m_pending_not_blocked")),
      ).toBeInstanceOf(Error);
      expect((await outbox.getMutation("m_pending_not_blocked"))?.status).toBe("pending");
    } finally {
      await engine.stop();
    }
  });

  test("Slice 5.1b-1: covers optimistic doc discard without checksum reset, single-quoted redaction, derived ref cleanup, group DLQ blockers, dangling dep sanitization, and oversize merge-review rollback", async () => {
    const outbox = new MemoryOutboxStore("ns_dl_slice_51b1");
    const replica = new MemoryReplicaStore("ns_dl_slice_51b1");
    const removedDocIds: string[] = [];
    let pushCount = 0;
    const baseTransport = makeTransport();
    const transport: SyncTransport = {
      ...baseTransport,
      push: (req) => {
        pushCount += 1;
        return baseTransport.push(req);
      },
    };
    await replica.putMeta(makeReadyMeta());
    await replica.applyEntriesMonotonic([
      {
        key: `document:${DOC_A}`,
        entityType: "document",
        entityId: DOC_A,
        spaceId: SPC,
        scopeRootType: "document",
        scopeRootId: DOC_A,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: DOC_A, kind: "article", title: "Local Draft", contentMarkdown: "local" },
      },
    ]);

    const engine = new SyncEngine({
      namespace: "ns_dl_slice_51b1",
      outboxStore: outbox,
      replicaStore: replica,
      transport,
      initialOnline: false,
      searchIndex: {
        upsertDocuments: () => Promise.resolve(),
        removeDocuments: (ids) => {
          removedDocIds.push(...ids);
          return Promise.resolve();
        },
        replaceAll: () => Promise.resolve(),
        clear: () => Promise.resolve(),
        getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
      },
    });
    await engine.start();
    try {
      // 1. Discarding optimistic document upsert removes replica + search entry and preserves lastChecksumAt
      await outbox.putDeadLetter({
        mutationId: "dl_opt_doc_only",
        clientId: "cli_r1",
        clientSeq: 1,
        partitionKey: `doc:${DOC_A}`,
        dependsOn: [],
        op: makeDocOp(DOC_A, "Local Draft"),
        errorCode: "VALIDATION_ERROR",
        errorMessage: "bad token='single_quoted_secret'",
        failedAt: NOW_ISO,
        retryable: false,
      });
      const exported = await engine.exportDeadLetterPayload("dl_opt_doc_only");
      expect(exported.errorMessage).toContain("token='[REDACTED]'");
      expect(exported.errorMessage).not.toContain("single_quoted_secret");

      await engine.discardDeadLetter("dl_opt_doc_only");
      expect(removedDocIds).toContain(DOC_A);
      expect(await replica.getEntity("document", DOC_A)).toBeNull();
      expect((await replica.getMeta())?.lastChecksumAt).not.toBeNull();

      // 2. discardDeadLetter drop clears derivedFromMutationId on survivor even when dependsOn does not reference target
      await outbox.putDeadLetter({
        mutationId: "dl_derived_drop",
        clientId: "cli_r1",
        clientSeq: 2,
        partitionKey: `doc:${DOC_B}`,
        dependsOn: [],
        op: makeDocOp(DOC_B, "Root"),
        errorCode: "VALIDATION_ERROR",
        errorMessage: "bad",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_derived_only_child", 3, makeDocOp(DOC_C, "DerivedChild"), {
          derivedFromMutationId: "dl_derived_drop",
          status: "blocked_by_dependency",
        }),
      );
      await engine.discardDeadLetter("dl_derived_drop", {
        dependentAction: "keep_detached",
        expectedAffectedIds: ["dl_derived_drop", "m_derived_only_child"],
      });
      const detached = await outbox.getMutation("m_derived_only_child");
      expect(detached?.derivedFromMutationId).toBeNull();
      expect(detached?.status).toBe("pending");

      // 3. Same-group dead letter blocks sibling even without explicit dependsOn edge;
      // keep_detached leaves pending sibling untouched
      await outbox.putDeadLetter({
        mutationId: "dl_grp_root",
        clientId: "cli_r1",
        clientSeq: 4,
        groupId: "grp_dl_blk",
        partitionKey: `doc:${DOC_B}`,
        dependsOn: [],
        op: makeDocOp(DOC_B, "GrpRoot"),
        errorCode: "VALIDATION_ERROR",
        errorMessage: "bad",
        failedAt: NOW_ISO,
        retryable: false,
      });
      await outbox.enqueue(
        makeRecord("m_grp_sib_blocked", 5, makeDocOp(DOC_C, "GrpSib"), {
          groupId: "grp_dl_blk",
          status: "blocked_by_dependency",
        }),
      );
      const details = await engine.listBlockedMutationDetails();
      const sibDetail = details.find((d) => d.mutation.mutationId === "m_grp_sib_blocked");
      expect(sibDetail?.deadLetterBlockerIds).toContain("dl_grp_root");
      expect(sibDetail?.canRetryDirectly).toBe(false);
      await outbox.deleteDeadLetter("dl_grp_root");
      await outbox.runAtomicOutboxTx((tx) => tx.deleteMutation("m_grp_sib_blocked"));

      // 4. retryBlockedMutation sanitizes dangling dependsOn IDs and unblocks downstream blocked child
      await outbox.enqueue(
        makeRecord("m_blk_dangling", 6, makeDocOp(DOC_B, "Dangling"), {
          dependsOn: ["mut_ghost_missing"],
          status: "blocked_by_dependency",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_blk_downstream", 7, makeDocOp(DOC_C, "Down"), {
          dependsOn: ["m_blk_dangling"],
          status: "blocked_by_dependency",
        }),
      );
      await engine.retryBlockedMutation("m_blk_dangling");
      const retriedParent = await outbox.getMutation("m_blk_dangling");
      expect(retriedParent?.status).toBe("pending");
      expect(retriedParent?.dependsOn).toEqual([]);
      expect((await outbox.getMutation("m_blk_downstream"))?.status).toBe("pending");

      // 5. discardBlockedMutation keep_detached clears derivedFromMutationId and unblocks child
      await outbox.enqueue(
        makeRecord("m_blk_disc_root", 8, makeDocOp(DOC_B, "DiscRoot"), {
          status: "blocked_by_dependency",
        }),
      );
      await outbox.enqueue(
        makeRecord("m_blk_disc_child", 9, makeDocOp(DOC_C, "DiscChild"), {
          derivedFromMutationId: "m_blk_disc_root",
          status: "blocked_by_dependency",
        }),
      );
      await engine.discardBlockedMutation("m_blk_disc_root", {
        dependentAction: "keep_detached",
        expectedAffectedIds: ["m_blk_disc_root", "m_blk_disc_child"],
      });
      const discChild = await outbox.getMutation("m_blk_disc_child");
      expect(discChild?.derivedFromMutationId).toBeNull();
      expect(discChild?.status).toBe("pending");

      // 6. rollbackMergeReview hashes contentMarkdown (not envelope contentSha256) when replicaDoc is oversize
      const docOversize = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5RA4");
      await replica.applyEntriesMonotonic([
        {
          key: `document:${docOversize}`,
          entityType: "document",
          entityId: docOversize,
          spaceId: SPC,
          scopeRootType: "document",
          scopeRootId: docOversize,
          syncSeq: 5,
          version: 4,
          updatedAt: NOW_ISO,
          oversize: true,
          contentSha256: "e".repeat(64),
          data: { id: docOversize, kind: "article", title: "Big", contentMarkdown: "Merged oversize body" },
        },
      ]);
      await outbox.putMergeReview({
        id: "mrev_oversize_rb",
        documentId: docOversize,
        baseVersion: 3,
        mergedVersion: 4,
        baseContentMarkdown: "Original base body",
        mergedContentMarkdown: "Merged oversize body",
        orphanedCommentIds: [],
        mergedAt: NOW_ISO,
        dismissed: false,
      });
      const rbMut = await engine.rollbackMergeReview("mrev_oversize_rb");
      expect(rbMut.op).toMatchObject({
        op: "prose.patch",
        baseVersion: 4,
        baseContentSha256: sha256Hex("Merged oversize body"),
      });

      // Offline engine must not trigger network pushes on discard
      expect(pushCount).toBe(0);

      // 7. Extra dead-letter branches: unrelated derivedFromMutationId, non-blocked sibling on keep_detached,
      // unrelated group conflict, searchIndex.removeDocuments NOT called on empty deletes, and online repair poke
      const rmCalls: number[] = [];
      const onlineOutbox = new MemoryOutboxStore("ns_dl_online_extra");
      const onlineReplica = new MemoryReplicaStore("ns_dl_online_extra");
      await onlineReplica.putMeta(makeReadyMeta());
      await onlineReplica.applyEntriesMonotonic([
        {
          key: `document:${DOC_A}`,
          entityType: "document",
          entityId: DOC_A,
          spaceId: SPC,
          scopeRootType: "document",
          scopeRootId: DOC_A,
          syncSeq: 0,
          version: 1,
          updatedAt: NOW_ISO,
          data: { id: DOC_A, kind: "article", title: "Opt", contentMarkdown: "" },
        },
      ]);
      let onlinePokes = 0;
      const onlineBase = makeTransport();
      const onlineEngine = new SyncEngine({
        namespace: "ns_dl_online_extra",
        outboxStore: onlineOutbox,
        replicaStore: onlineReplica,
        initialOnline: true,
        localDebounceMs: 0,
        searchIndex: {
          upsertDocuments: () => Promise.resolve(),
          removeDocuments: (ids) => {
            rmCalls.push(ids.length);
            return Promise.resolve();
          },
          replaceAll: () => Promise.resolve(),
          clear: () => Promise.resolve(),
          getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
        },
        transport: {
          ...onlineBase,
          pull: (req) => {
            onlinePokes += 1;
            return onlineBase.pull(req);
          },
        },
      });
      await onlineEngine.start();
      try {
        // Optimistic doc discard must NOT poke network checksum repair
        await onlineOutbox.putDeadLetter({
          mutationId: "dl_opt_online",
          clientId: "cli_r1",
          clientSeq: 1,
          partitionKey: `doc:${DOC_A}`,
          dependsOn: [],
          op: makeDocOp(DOC_A, "Opt"),
          errorCode: "VALIDATION_ERROR",
          errorMessage: "bad",
          failedAt: NOW_ISO,
          retryable: false,
        });
        const pokesBeforeOpt = onlinePokes;
        await onlineEngine.discardDeadLetter("dl_opt_online");
        await new Promise((r) => setTimeout(r, 25));
        expect(onlinePokes).toBe(pokesBeforeOpt);

        // Unrelated mutation carrying a different derivedFromMutationId must NOT enter discard preview
        await onlineOutbox.putDeadLetter({
          mutationId: "dl_iso_check",
          clientId: "cli_r1",
          clientSeq: 2,
          partitionKey: `task:${asTaskId("tsk_iso")}`,
          dependsOn: [],
          op: { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_iso"), patch: { title: "x" } },
          errorCode: "VALIDATION_ERROR",
          errorMessage: "bad",
          failedAt: NOW_ISO,
          retryable: false,
        });
        await onlineOutbox.enqueue(
          makeRecord("m_unrelated_derived", 3, makeDocOp(DOC_C, "Unrel"), {
            derivedFromMutationId: "mut_someone_else",
            status: "blocked_by_dependency",
          }),
        );
        await onlineOutbox.enqueue(
          makeRecord("m_unrelated_group_conflict", 4, makeDocOp(DOC_B, "OtherGrp"), {
            groupId: "grp_other",
            status: "conflict",
            conflictDetail: { entityId: DOC_B, serverVersion: 2, serverContentMarkdown: "", localContentMarkdown: "", baseVersion: 1, reason: "conflict", detectedAt: NOW_ISO },
          }),
        );
        await onlineOutbox.enqueue(
          makeRecord("m_pending_dep_of_dl", 5, makeDocOp(DOC_C, "PendDep"), {
            dependsOn: ["dl_iso_check"],
            status: "pending",
          }),
        );
        const preview = await onlineEngine.previewDiscardDeadLetter("dl_iso_check");
        expect(preview.affectedMutationIds).not.toContain("m_unrelated_derived");
        const blkDetails = await onlineEngine.listBlockedMutationDetails();
        expect(blkDetails.find((d) => d.mutation.mutationId === "m_unrelated_derived")?.conflictBlockerIds).toEqual([]);

        rmCalls.length = 0;
        const pokesBeforePatch = onlinePokes;
        await onlineEngine.discardDeadLetter("dl_iso_check", {
          dependentAction: "keep_detached",
          expectedAffectedIds: preview.affectedMutationIds,
        });
        await new Promise((r) => setTimeout(r, 25));
        expect(rmCalls).toEqual([]);
        expect((await onlineOutbox.getMutation("m_unrelated_derived"))?.status).toBe("blocked_by_dependency");
        expect((await onlineOutbox.getMutation("m_pending_dep_of_dl"))?.status).toBe("pending");
        expect(onlinePokes).toBeGreaterThan(pokesBeforePatch);

        // Online discardBlockedMutation on non-optimistic patch triggers repair poke
        await onlineOutbox.enqueue(
          makeRecord("m_blk_non_opt_online", 6, { op: "object.patch", entityType: "document", entityId: DOC_C, patch: { title: "z" } }, {
            status: "blocked_by_dependency",
          }),
        );
        const pokesBeforeBlk = onlinePokes;
        await onlineEngine.discardBlockedMutation("m_blk_non_opt_online");
        await new Promise((r) => setTimeout(r, 25));
        expect(onlinePokes).toBeGreaterThan(pokesBeforeBlk);
      } finally {
        await onlineEngine.stop();
      }
    } finally {
      await engine.stop();
    }
  });
});
