import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  sha256Hex,
  type SyncMutationOp,
} from "@inkade/core";
import {
  bufferLocalDraftContent,
  drainLocalDraftsToOutbox,
  enqueueMutationGroupWithProjectionForContext,
  enqueueSingleMutationForContext,
  enqueueSingleMutationWithProjectionForContext,
  hasAtomicReplicaProjection,
  rebaseFollowUpEnqueueInput,
} from "./engine-drafts.ts";
import { EngineTimerController } from "./engine-timers.ts";
import type {
  RunAtomicWriteTxFn,
  SyncDiagnosticLevel,
  SyncDiagnosticPhase,
} from "../types/index.ts";
import type {
  EngineRuntimeContext,
  PendingDraftEntry,
  SyncTabRpcForwarder,
} from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const SPC_ID = asSpaceId("spc_drafts_unit");

function makeCtx(options?: {
  readonly isLeader?: boolean;
  readonly forwarder?: SyncTabRpcForwarder;
  readonly useAtomicTx?: boolean;
  readonly localDebounceMs?: number;
}) {
  const outbox = new MemoryOutboxStore("ns_drafts_unit");
  const replica = new MemoryReplicaStore("ns_drafts_unit");
  const timers = new EngineTimerController();
  const diagnostics: string[] = [];
  let refreshed = 0;
  let scheduled = 0;
  let opChain = Promise.resolve();
  let atomicCalls = 0;
  const runAtomicWriteTx: RunAtomicWriteTxFn | undefined = options?.useAtomicTx
    ? (fn) => {
        atomicCalls += 1;
        return fn({ outbox, replica });
      }
    : undefined;
  const ctx: EngineRuntimeContext = {
    namespace: "ns_drafts_unit",
    clientId: "cli_drafts",
    outboxStore: outbox,
    replicaStore: replica,
    rawReplicaStore: replica,
    tabRpcForwarder: options?.forwarder,
    localDebounceMs: options?.localDebounceMs ?? 10,
    state: {
      isLeader: options?.isLeader ?? true,
      online: false,
      running: true,
      syncing: false,
      pendingCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingAttachmentCount: 0,
      lastSeq: 0,
      syncEpoch: null,
      bootstrapComplete: true,
      protocolMismatch: null,
      lastError: null,
      lastPushAt: null,
      lastPullAt: null,
      lastChecksumAt: null,
      storageDegraded: false,
      quotaWarning: null,
    },
    runAtomicWriteTx,
    now: () => 1_700_000_000_000,
    nowIso: () => "2026-12-23T00:00:00.000Z",
    serializeOutboxOp: async <T,>(fn: () => Promise<T>): Promise<T> => {
      const prev = opChain;
      let release!: () => void;
      opChain = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await fn();
      } finally {
        release();
      }
    },
    refreshState: () => {
      refreshed += 1;
      return Promise.resolve();
    },
    schedulePushOrPoke: () => {
      scheduled += 1;
    },
    flushLocalDraftsNow: () => drainLocalDraftsToOutbox(ctx, new Map(), timers),
    recordDiagnostic: (
      _level: SyncDiagnosticLevel,
      _phase: SyncDiagnosticPhase,
      msg: string,
    ) => {
      diagnostics.push(msg);
      return Promise.resolve();
    },
  } as unknown as EngineRuntimeContext;

  return {
    ctx,
    outbox,
    replica,
    timers,
    diagnostics,
    getRefreshed: () => refreshed,
    getScheduled: () => scheduled,
    getAtomicCalls: () => atomicCalls,
  };
}

describe("engine-drafts branch coverage", () => {
  test("hasAtomicReplicaProjection distinguishes empty arrays, puts, deletes, and metaUpdate", () => {
    expect(hasAtomicReplicaProjection(undefined)).toBe(false);
    expect(hasAtomicReplicaProjection({})).toBe(false);
    expect(hasAtomicReplicaProjection({ puts: [], deletes: [] })).toBe(false);
    expect(
      hasAtomicReplicaProjection({
        puts: [
          {
            key: "document:doc_1",
            entityType: "document",
            entityId: "doc_1",
            spaceId: SPC_ID,
            scopeRootType: "document",
            scopeRootId: "doc_1",
            syncSeq: 0,
            version: 1,
            updatedAt: "2026-12-23T00:00:00.000Z",
            data: {},
          },
        ],
      }),
    ).toBe(true);
    expect(
      hasAtomicReplicaProjection({ deletes: [{ entityType: "document", entityId: "doc_1" }] }),
    ).toBe(true);
    expect(hasAtomicReplicaProjection({ metaUpdate: { lastPullAt: 1 } })).toBe(true);
  });

  test("rebaseFollowUpEnqueueInput ignores non-patch ops, non-matching puts, and already-current versions", () => {
    const docId = asDocumentId("doc_rb_1");
    const lookup = () => 5;
    const lifecycleInput = {
      followUpMutationId: "mut_1",
      op: {
        op: "object.lifecycle" as const,
        entityType: "document" as const,
        entityId: docId,
        transition: "trash" as const,
      },
    };
    expect(rebaseFollowUpEnqueueInput(lifecycleInput, lookup)).toBe(lifecycleInput);

    const noVersion = {
      followUpMutationId: "mut_1",
      op: {
        op: "object.patch" as const,
        entityType: "document" as const,
        entityId: docId,
        patch: { title: "x" },
      },
    };
    expect(rebaseFollowUpEnqueueInput(noVersion, lookup)).toBe(noVersion);

    const putWithFreshDataVersion = {
      followUpMutationId: "mut_1",
      op: {
        op: "object.patch" as const,
        entityType: "document" as const,
        entityId: docId,
        expectedVersion: 2,
        patch: { title: "x" },
      },
      projection: {
        puts: [
          {
            key: `document:${docId}`,
            entityType: "document" as const,
            entityId: docId,
            spaceId: SPC_ID,
            scopeRootType: "document" as const,
            scopeRootId: docId,
            syncSeq: 0,
            version: 3,
            updatedAt: "2026-12-23T00:00:00.000Z",
            data: { version: 6 },
          },
          {
            key: `document:${docId}:str`,
            entityType: "document" as const,
            entityId: docId,
            spaceId: SPC_ID,
            scopeRootType: "document" as const,
            scopeRootId: docId,
            syncSeq: 0,
            version: "3" as unknown as number,
            updatedAt: "2026-12-23T00:00:00.000Z",
            data: { version: 1 },
          },
        ],
      },
    };
    const res = rebaseFollowUpEnqueueInput(putWithFreshDataVersion, lookup);
    expect((res.projection?.puts?.[0]?.data as { version: number }).version).toBe(6);
    expect(res.projection?.puts?.[0]?.version).toBe(5);
    expect(res.projection?.puts?.[1]).toBe(putWithFreshDataVersion.projection.puts[1]);
  });

  test("RPC dedup ledger decodes valid cached single/group results across legacy statuses and rejects malformed entries", async () => {
    const validStatuses = [
      "pending",
      "in_flight",
      "conflict",
      "blocked_by_dependency",
      "acked",
      "conflicted",
      "rejected",
      "discarded",
      "blocked",
    ] as const;
    const docId = asDocumentId("doc_dedup_1");
    const taskId = asTaskId("tsk_dedup_1");
    const makeRecord = (status: string, opName = "object.patch") => ({
      mutationId: `mut_${status}`,
      clientId: "cli_drafts",
      clientSeq: 1,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: {
        op: opName,
        entityType: "document",
        entityId: docId,
        patch: { title: "Dedup" },
      },
      status,
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-23T00:00:00.000Z",
      updatedAt: "2026-12-23T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    for (const status of validStatuses) {
      const { ctx, outbox } = makeCtx({ useAtomicTx: true });
      await outbox.putRpcDedup({
        requestId: `req_s_${status}`,
        sessionGeneration: 2,
        createdAt: 1_700_000_000_000,
        resultJson: JSON.stringify({
          record: makeRecord(status),
          appliedEntities: [{ entityType: "document", entityId: docId }],
          deletedEntities: [{ entityType: "task", entityId: taskId }],
        }),
      });
      const cached = await enqueueSingleMutationWithProjectionForContext(ctx, {
        requestId: `req_s_${status}`,
        sessionGeneration: 2,
        sentAtMs: 1_700_000_000_000,
        op: { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "x" } },
      });
      expect(String(cached.record.status)).toBe(status);
      expect(cached.appliedEntities).toEqual([{ entityType: "document", entityId: docId }]);
      expect(cached.deletedEntities).toEqual([{ entityType: "task", entityId: taskId }]);
    }

    const badSinglePayloads: unknown[] = [
      null,
      { record: null, appliedEntities: [], deletedEntities: [] },
      { record: makeRecord("bogus"), appliedEntities: [], deletedEntities: [] },
      { record: makeRecord("pending", "unknown.op"), appliedEntities: [], deletedEntities: [] },
      { record: makeRecord("pending"), appliedEntities: [null], deletedEntities: [] },
      { record: makeRecord("pending"), appliedEntities: [{ entityType: "document", entityId: 123 }], deletedEntities: [] },
      { record: makeRecord("pending"), appliedEntities: [], deletedEntities: "bad" },
    ];
    const captureError = async (promise: Promise<unknown>): Promise<unknown> => {
      try {
        await promise;
        return null;
      } catch (err) {
        return err;
      }
    };
    for (const [idx, bad] of badSinglePayloads.entries()) {
      const { ctx, outbox } = makeCtx({ useAtomicTx: false });
      await outbox.putRpcDedup({
        requestId: `req_bad_s_${idx}`,
        sessionGeneration: 1,
        createdAt: 1_700_000_000_000,
        resultJson: JSON.stringify(bad),
      });
      const err = await captureError(
        enqueueSingleMutationWithProjectionForContext(ctx, {
          requestId: `req_bad_s_${idx}`,
          sessionGeneration: 1,
          op: { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "x" } },
        }),
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain("Invalid RPC dedup cache payload");
    }

    // Group cached valid + invalid payloads
    const { ctx: grpOkCtx, outbox: grpOkOutbox } = makeCtx({ useAtomicTx: true });
    await grpOkOutbox.putRpcDedup({
      requestId: "req_grp_ok",
      sessionGeneration: 3,
      createdAt: 1_700_000_000_000,
      resultJson: JSON.stringify({
        records: [makeRecord("acked")],
        appliedEntities: [{ entityType: "document", entityId: docId }],
        deletedEntities: [],
      }),
    });
    const grpCached = await enqueueMutationGroupWithProjectionForContext(grpOkCtx, {
      requestId: "req_grp_ok",
      sessionGeneration: 3,
      sentAtMs: 1_700_000_000_000,
      ops: [{ op: "object.patch", entityType: "document", entityId: docId, patch: { title: "g" } }],
    });
    expect(grpCached.records).toHaveLength(1);

    const badGroupPayloads: unknown[] = [
      "nope",
      { records: "not-array", appliedEntities: [], deletedEntities: [] },
      { records: [makeRecord("invalid_status")], appliedEntities: [], deletedEntities: [] },
      { records: [makeRecord("pending")], appliedEntities: [{ entityType: 1, entityId: "a" }], deletedEntities: [] },
      { records: [makeRecord("pending")], appliedEntities: [], deletedEntities: [{}] },
    ];
    for (const [idx, bad] of badGroupPayloads.entries()) {
      const { ctx, outbox } = makeCtx({ useAtomicTx: false });
      await outbox.putRpcDedup({
        requestId: `req_bad_g_${idx}`,
        sessionGeneration: 1,
        createdAt: 1_700_000_000_000,
        resultJson: JSON.stringify(bad),
      });
      const err = await captureError(
        enqueueMutationGroupWithProjectionForContext(ctx, {
          requestId: `req_bad_g_${idx}`,
          sessionGeneration: 1,
          ops: [{ op: "object.patch", entityType: "document", entityId: docId, patch: { title: "g" } }],
        }),
      );
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain("Invalid RPC dedup cache payload");
    }
  });

  test("forwards optional RPC metadata for follower calls, supports non-atomic group writes, oversize sha, and concurrent draft preservation", async () => {
    const docId = asDocumentId("doc_fwd_meta");
    const calls: Array<{ readonly kind: string; readonly input: Record<string, unknown> }> = [];
    const forwarder: SyncTabRpcForwarder = {
      enqueueMutation: (input) => {
        calls.push({ kind: "single", input: { ...input } });
        return Promise.resolve({} as Awaited<ReturnType<SyncTabRpcForwarder["enqueueMutation"]>>);
      },
      enqueueMutationGroup: () => Promise.resolve([]),
      enqueueMutationWithProjection: (input) => {
        calls.push({ kind: "single_proj", input: { ...input } });
        return Promise.resolve({} as Awaited<ReturnType<SyncTabRpcForwarder["enqueueMutationWithProjection"]>>);
      },
      enqueueMutationGroupWithProjection: (input) => {
        calls.push({ kind: "group_proj", input: { ...input } });
        return Promise.resolve({} as Awaited<ReturnType<SyncTabRpcForwarder["enqueueMutationGroupWithProjection"]>>);
      },
    };
    const op: SyncMutationOp = {
      op: "object.patch",
      entityType: "document",
      entityId: docId,
      patch: { title: "M" },
    };
    const follower = makeCtx({ isLeader: false, forwarder });
    await enqueueSingleMutationForContext(follower.ctx, {
      op,
      requestId: "r1",
      sessionGeneration: 4,
      sentAtMs: 123,
    });
    await enqueueSingleMutationWithProjectionForContext(follower.ctx, {
      op,
      requestId: "r2",
      followUpMutationId: "mut_f",
      sessionGeneration: 5,
      sentAtMs: 456,
    });
    await enqueueMutationGroupWithProjectionForContext(follower.ctx, {
      ops: [op],
      requestId: "r3",
      sessionGeneration: 6,
      sentAtMs: 789,
    });
    expect(calls[0]?.input).toMatchObject({ sessionGeneration: 4, sentAtMs: 123 });
    expect(calls[1]?.input).toMatchObject({
      followUpMutationId: "mut_f",
      sessionGeneration: 5,
      sentAtMs: 456,
    });
    expect(calls[2]?.input).toMatchObject({ sessionGeneration: 6, sentAtMs: 789 });

    // Non-atomic group enqueue with projection and without ops
    const nonAtomic = makeCtx({ useAtomicTx: false });
    const grpEmpty = await enqueueMutationGroupWithProjectionForContext(nonAtomic.ctx, {
      ops: [],
      projection: { metaUpdate: { lastPushAt: 99 } },
    });
    expect(grpEmpty.records).toEqual([]);
    const grpWithProj = await enqueueMutationGroupWithProjectionForContext(nonAtomic.ctx, {
      ops: [op],
      projection: {
        puts: [
          {
            key: `document:${docId}`,
            entityType: "document",
            entityId: docId,
            spaceId: SPC_ID,
            scopeRootType: "document",
            scopeRootId: docId,
            syncSeq: 0,
            version: 1,
            updatedAt: "2026-12-23T00:00:00.000Z",
            data: { id: docId, title: "M" },
          },
        ],
      },
    });
    expect(grpWithProj.records).toHaveLength(1);
    expect(grpWithProj.appliedEntities).toHaveLength(1);
    const grpNoProj = await enqueueMutationGroupWithProjectionForContext(nonAtomic.ctx, {
      ops: [op],
    });
    expect(grpNoProj.appliedEntities).toEqual([]);

    // Non-atomic single enqueue without projection
    const singleNoProj = await enqueueSingleMutationWithProjectionForContext(nonAtomic.ctx, { op });
    expect(singleNoProj.appliedEntities).toEqual([]);

    // Oversize doc uses data.contentMarkdown sha256 instead of stale contentSha256 header
    const oversize = makeCtx({ useAtomicTx: true });
    const ovId = asDocumentId("doc_ov_sha");
    await oversize.replica.applyEntriesMonotonic([
      {
        key: `document:${ovId}`,
        entityType: "document",
        entityId: ovId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: ovId,
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-23T00:00:00.000Z",
        oversize: true,
        contentSha256: "f".repeat(64),
        data: { id: ovId, contentMarkdown: "oversize-body", contentSha256: "e".repeat(64) },
      },
    ]);
    const drafts = new Map<typeof ovId, PendingDraftEntry>();
    drafts.set(ovId, {
      documentId: ovId,
      baseVersion: 1,
      contentMarkdown: "edited",
      referencedAttachmentIds: [],
    });
    // Replace draft entry mid-flight (during resolveDraftBaseContentSha256) so drain must NOT delete the newer draft
    const origGetEntity = oversize.replica.getEntity.bind(oversize.replica);
    let swapped = false;
    oversize.replica.getEntity = async <T = unknown>(
      entityType: Parameters<typeof origGetEntity>[0],
      entityId: Parameters<typeof origGetEntity>[1],
    ) => {
      const entity = await origGetEntity<T>(entityType, entityId);
      if (!swapped) {
        swapped = true;
        drafts.set(ovId, {
          documentId: ovId,
          baseVersion: 1,
          contentMarkdown: "newer-edit",
          referencedAttachmentIds: [],
        });
      }
      return entity;
    };
    await drainLocalDraftsToOutbox(oversize.ctx, drafts, oversize.timers);
    expect(drafts.get(ovId)?.contentMarkdown).toBe("newer-edit");
    const list = await oversize.outbox.listMutations();
    expect(list[0]?.op.op).toBe("prose.patch");
    if (list[0]?.op.op === "prose.patch") {
      expect(list[0].op.baseContentSha256).toBe(sha256Hex("oversize-body"));
    }

    // Debounced bufferLocalDraftContent with debounceMs > 0
    const debounced = makeCtx({ localDebounceMs: 5 });
    const dMap = new Map<typeof ovId, PendingDraftEntry>();
    bufferLocalDraftContent(debounced.ctx, dMap, debounced.timers, {
      documentId: ovId,
      baseVersion: 1,
      contentMarkdown: "debounced",
    });
    expect(dMap.size).toBe(1);
    debounced.timers.clearAllTimers();
  });
});
