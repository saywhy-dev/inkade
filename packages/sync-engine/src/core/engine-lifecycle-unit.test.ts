import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  LOCAL_SYNC_STORAGE_VERSION,
} from "@inkade/core";
import {
  buildEngineStateSnapshot,
  SyncEngineOperationError,
} from "./engine-helpers.ts";
import {
  applyOnlineTransition,
  confirmDiscardProtocolMismatchAndReset,
  createEngineContext,
  recheckEngineProtocolCompatibility,
  refreshEngineState,
  resumeEngineAfterRelogin,
  startEngineLifecycle,
} from "./engine-lifecycle.ts";
import { EngineTimerController } from "./engine-timers.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type { PersistedNamespaceSnapshotSource } from "./protocol-mismatch-guard.ts";
import type {
  LeaderElectionEvent,
  LeaderElector,
  SyncTransport,
} from "../types/index.ts";
import type { SyncReplicaDeltaEvent } from "./engine-types.ts";

class LifecycleLeaderElector implements LeaderElector {
  isLeader: boolean;
  onLeaderChange?: ((isLeader: boolean) => void) | undefined;
  onEvent?: ((event: LeaderElectionEvent) => void) | undefined;
  broadcasts: LeaderElectionEvent[] = [];

  constructor(initialLeader = true) {
    this.isLeader = initialLeader;
  }

  start(
    onLeaderChange: (isLeader: boolean) => void,
    onEvent: (event: LeaderElectionEvent) => void,
  ): Promise<void> {
    this.onLeaderChange = onLeaderChange;
    this.onEvent = onEvent;
    onLeaderChange(this.isLeader);
    return Promise.resolve();
  }

  broadcast(event: LeaderElectionEvent): void {
    this.broadcasts.push(event);
  }

  release(): Promise<void> {
    this.isLeader = false;
    return Promise.resolve();
  }

  emitLeader(next: boolean): void {
    this.isLeader = next;
    this.onLeaderChange?.(next);
  }

  emitEvent(event: LeaderElectionEvent): void {
    this.onEvent?.(event);
  }
}

function makeStubTransport(): SyncTransport {
  const err = () => Promise.reject(new Error("unused"));
  return {
    push: err,
    pull: err,
    checksums: err,
    uploadBlobChunk: err,
    getOversizeEntity: err,
    uploadAttachment: err,
  };
}

describe("engine-lifecycle boundaries", () => {
  test("covers offline init, canHitNetwork states, diagnostic detail, refresh counts, online transitions, relogin, and protocol mismatch confirmation", async () => {
    const elector = new LifecycleLeaderElector(true);
    const outbox = new MemoryOutboxStore("ns_lc");
    const replica = new MemoryReplicaStore("ns_lc");
    const timers = new EngineTimerController();
    let syncCalls = 0;
    const ctx = createEngineContext(
      {
        namespace: "ns_lc",
        outboxStore: outbox,
        replicaStore: replica,
        transport: makeStubTransport(),
        leaderElector: elector,
        initialOnline: false,
        now: () => 1_700_000_000_000,
      },
      timers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => {
          syncCalls += 1;
          return Promise.resolve();
        },
        getLocalDraftCompatibilityInfos: () => [],
      },
    );

    expect(ctx.state.onlineController.signal.aborted).toBe(true);
    expect(ctx.canHitNetwork()).toBe(true);

    ctx.state.protocolMismatchBlocked = true;
    expect(ctx.canHitNetwork()).toBe(false);
    ctx.state.protocolMismatchBlocked = false;
    ctx.state.phase = "paused_session_expired";
    expect(ctx.canHitNetwork()).toBe(false);
    ctx.state.phase = "revoked";
    expect(ctx.canHitNetwork()).toBe(false);
    ctx.state.phase = "offline";
    expect(ctx.canHitNetwork()).toBe(true);

    await ctx.recordDiagnostic("info", "push", "without detail");
    await ctx.recordDiagnostic("warn", "pull", "with detail", { k: 1 });
    const diags = await outbox.listDiagnostics();
    expect("detail" in (diags[0] ?? {})).toBe(false);
    expect(diags[1]?.detail).toEqual({ k: 1 });

    // refreshEngineState counts pending_upload + uploading blobs (not uploaded) and undismissed reviews
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_u1"),
      documentId: null,
      filename: "a",
      mimeType: "image/png",
      byteSize: 1,
      sha256: "a".repeat(64),
      bytes: new Uint8Array([1]),
      status: "pending_upload",
      createdAt: "2026-12-01T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_u_up"),
      documentId: null,
      filename: "u",
      mimeType: "image/png",
      byteSize: 1,
      sha256: "c".repeat(64),
      bytes: new Uint8Array([3]),
      status: "uploading",
      createdAt: "2026-12-01T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_u2"),
      documentId: null,
      filename: "b",
      mimeType: "image/png",
      byteSize: 1,
      sha256: "b".repeat(64),
      bytes: new Uint8Array([2]),
      status: "uploaded",
      createdAt: "2026-12-01T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.putMergeReview({
      id: "rev_active",
      documentId: asDocumentId("doc_1"),
      baseVersion: 1,
      mergedVersion: 2,
      baseContentMarkdown: "a",
      mergedContentMarkdown: "b",
      orphanedCommentIds: [],
      mergedAt: "2026-12-01T00:00:00.000Z",
      dismissed: false,
    });
    await outbox.putMergeReview({
      id: "rev_active_2",
      documentId: asDocumentId("doc_1"),
      baseVersion: 2,
      mergedVersion: 3,
      baseContentMarkdown: "b",
      mergedContentMarkdown: "c",
      orphanedCommentIds: [],
      mergedAt: "2026-12-01T00:00:30.000Z",
      dismissed: false,
    });
    await outbox.putMergeReview({
      id: "rev_dismissed",
      documentId: asDocumentId("doc_1"),
      baseVersion: 3,
      mergedVersion: 4,
      baseContentMarkdown: "c",
      mergedContentMarkdown: "d",
      orphanedCommentIds: [],
      mergedAt: "2026-12-01T00:01:00.000Z",
      dismissed: true,
    });
    await refreshEngineState(ctx, new Set(), () =>
      buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state),
    );
    expect(ctx.state.cachedCounts.pendingBlobCount).toBe(2);
    expect(ctx.state.cachedCounts.mergeReviewCount).toBe(2);

    // startEngineLifecycle + leader events
    let pokes = 0;
    await startEngineLifecycle(ctx, timers, () => Promise.resolve(), () => {
      pokes += 1;
    });
    await startEngineLifecycle(ctx, timers, () => Promise.resolve(), () => {
      pokes += 1;
    });
    elector.emitEvent({ type: "sync_poke", sourceClientId: "other" });
    expect(pokes).toBe(1);

    let refreshCountOnEvent = 0;
    const origRefresh = ctx.refreshState.bind(ctx);
    ctx.refreshState = () => {
      refreshCountOnEvent += 1;
      return origRefresh();
    };
    elector.emitEvent({
      type: "state_updated",
      state: buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state),
    });
    await Promise.resolve();
    expect(refreshCountOnEvent).toBe(0);

    elector.emitLeader(false);
    elector.emitEvent({ type: "sync_poke", sourceClientId: "other" });
    expect(pokes).toBe(1);
    refreshCountOnEvent = 0;
    elector.emitEvent({
      type: "state_updated",
      state: buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state),
    });
    await Promise.resolve();
    expect(refreshCountOnEvent).toBe(1);

    // Leader promotion while !canHitNetwork() must NOT start fallback timer
    timers.stopFallbackPullTimer();
    ctx.state.protocolMismatchBlocked = true;
    elector.emitLeader(true);
    expect(timers.fallbackPullTimer).toBeNull();
    ctx.state.protocolMismatchBlocked = false;

    // applyOnlineTransition preserves paused_session_expired/revoked and honors wasOnline/started/isLeader/canHitNetwork
    ctx.state.phase = "paused_session_expired";
    applyOnlineTransition(ctx, timers, false, () => Promise.resolve());
    expect(ctx.state.phase).toBe("paused_session_expired");
    applyOnlineTransition(ctx, timers, true, () => Promise.resolve());
    expect(ctx.state.phase).toBe("paused_session_expired");

    let reconnectSyncs = 0;
    const countSync = () => {
      reconnectSyncs += 1;
      return Promise.resolve();
    };
    applyOnlineTransition(ctx, timers, true, countSync);
    await new Promise((r) => setTimeout(r, 10));
    expect(reconnectSyncs).toBe(0);

    const currentPhase = () => buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state).phase;
    ctx.state.phase = "idle";
    applyOnlineTransition(ctx, timers, false, countSync);
    expect(currentPhase()).toBe("offline");
    ctx.state.started = false;
    applyOnlineTransition(ctx, timers, true, countSync);
    await new Promise((r) => setTimeout(r, 10));
    expect(reconnectSyncs).toBe(0);

    ctx.state.started = true;
    applyOnlineTransition(ctx, timers, false, countSync);
    ctx.state.isLeader = false;
    applyOnlineTransition(ctx, timers, true, countSync);
    await new Promise((r) => setTimeout(r, 10));
    expect(reconnectSyncs).toBe(0);

    ctx.state.isLeader = true;
    applyOnlineTransition(ctx, timers, false, countSync);
    ctx.state.protocolMismatchBlocked = true;
    applyOnlineTransition(ctx, timers, true, countSync);
    await new Promise((r) => setTimeout(r, 10));
    expect(reconnectSyncs).toBe(0);
    ctx.state.protocolMismatchBlocked = false;

    applyOnlineTransition(ctx, timers, false, countSync);
    applyOnlineTransition(ctx, timers, true, countSync);
    await new Promise((r) => setTimeout(r, 15));
    expect(ctx.state.phase).toBe("idle");
    expect(reconnectSyncs).toBe(1);

    // resumeEngineAfterRelogin: revoked short-circuits; paused_session_expired guards started/online/isLeader
    ctx.state.phase = "revoked";
    await resumeEngineAfterRelogin(ctx, timers, countSync);
    expect(reconnectSyncs).toBe(1);

    timers.stopFallbackPullTimer();
    ctx.state.phase = "paused_session_expired";
    ctx.state.started = false;
    await resumeEngineAfterRelogin(ctx, timers, countSync);
    expect(timers.fallbackPullTimer).toBeNull();
    expect(reconnectSyncs).toBe(2);

    ctx.state.started = true;
    ctx.state.online = false;
    ctx.state.phase = "paused_session_expired";
    await resumeEngineAfterRelogin(ctx, timers, countSync);
    expect(currentPhase()).toBe("offline");
    expect(timers.fallbackPullTimer).not.toBeNull();
    expect(reconnectSyncs).toBe(2);

    timers.stopFallbackPullTimer();
    ctx.state.online = true;
    ctx.state.isLeader = false;
    ctx.state.phase = "paused_session_expired";
    await resumeEngineAfterRelogin(ctx, timers, countSync);
    expect(timers.fallbackPullTimer).toBeNull();
    expect(reconnectSyncs).toBe(2);

    ctx.state.isLeader = true;
    ctx.state.phase = "paused_session_expired";
    ctx.state.lastError = "401";
    await resumeEngineAfterRelogin(ctx, timers, countSync);
    expect(currentPhase()).toBe("idle");
    expect(ctx.state.lastError).toBeNull();
    expect(reconnectSyncs).toBe(3);

    // Protocol mismatch recheck & confirmDiscard timer/inactive-namespace gates
    let closedInactive = 0;
    const inactiveOutbox = new MemoryOutboxStore("ns_inactive_old");
    await inactiveOutbox.enqueue({
      mutationId: "m_inact_1",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "doc:inact",
      dependsOn: [],
      op: { kind: "legacy" } as never,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const inactiveSource: PersistedNamespaceSnapshotSource = {
      namespace: "ns_inactive_old",
      protocolVersion: 2,
      outboxStore: inactiveOutbox,
      close: () => {
        closedInactive += 1;
      },
    };
    const protoTimers = new EngineTimerController();
    let protoSyncs = 0;
    const protoOutbox = new MemoryOutboxStore("ns_proto_mismatch");
    await protoOutbox.enqueue({
      mutationId: "m_v2_blocked",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "doc:1",
      dependsOn: [],
      op: { kind: "legacy" } as never,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const blockedCtx = createEngineContext(
      {
        namespace: "ns_proto_mismatch",
        outboxStore: protoOutbox,
        replicaStore: new MemoryReplicaStore("ns_proto_mismatch"),
        transport: makeStubTransport(),
        namespaceProtocolVersion: 2,
        persistedNamespaces: [inactiveSource],
      },
      protoTimers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => {
          protoSyncs += 1;
          return Promise.resolve();
        },
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    blockedCtx.state.started = true;
    blockedCtx.state.online = true;
    blockedCtx.state.isLeader = true;
    blockedCtx.state.protocolMismatchBlocked = true;
    let recheckSyncCalls = 0;
    const countRecheckSync = () => {
      recheckSyncCalls += 1;
      return Promise.resolve();
    };
    const stillBlocked = await recheckEngineProtocolCompatibility(
      blockedCtx,
      protoTimers,
      countRecheckSync,
    );
    expect(stillBlocked.blocked).toBe(true);
    expect(recheckSyncCalls).toBe(0);

    const v3Outbox = new MemoryOutboxStore("ns_proto_v3");
    await v3Outbox.enqueue({
      mutationId: "m_v2_to_discard",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "doc:1",
      dependsOn: [],
      op: { kind: "legacy" } as never,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const resetCtx = createEngineContext(
      {
        namespace: "ns_proto_v3",
        outboxStore: v3Outbox,
        replicaStore: new MemoryReplicaStore("ns_proto_v3"),
        transport: makeStubTransport(),
        namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        persistedNamespaces: [inactiveSource],
      },
      protoTimers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => {
          protoSyncs += 1;
          return Promise.resolve();
        },
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    let confirmErr: unknown = null;
    try {
      await confirmDiscardProtocolMismatchAndReset(resetCtx, protoTimers, () => Promise.resolve(), {
        confirmDiscard: false as never,
      });
    } catch (err) {
      confirmErr = err;
    }
    expect(confirmErr).toBeInstanceOf(SyncEngineOperationError);

    protoTimers.stopFallbackPullTimer();
    resetCtx.state.started = false;
    await confirmDiscardProtocolMismatchAndReset(resetCtx, protoTimers, () => Promise.resolve(), {
      confirmDiscard: true,
      includeInactiveNamespaces: false,
    });
    expect(protoTimers.fallbackPullTimer).toBeNull();
    expect(await inactiveOutbox.listMutations()).toHaveLength(1);

    protoTimers.stopFallbackPullTimer();
    resetCtx.state.started = true;
    resetCtx.state.isLeader = false;
    await confirmDiscardProtocolMismatchAndReset(resetCtx, protoTimers, () => Promise.resolve(), {
      confirmDiscard: true,
      includeInactiveNamespaces: true,
    });
    expect(protoTimers.fallbackPullTimer).toBeNull();

    // Now unblocked: recheck with isLeader=false keeps timer null, then isLeader=true starts timer.
    // Also cover wasBlocked transition gating syncNow on online && isLeader && started.
    await recheckEngineProtocolCompatibility(resetCtx, protoTimers, countRecheckSync);
    expect(protoTimers.fallbackPullTimer).toBeNull();
    expect(recheckSyncCalls).toBe(0);
    resetCtx.state.isLeader = true;
    await recheckEngineProtocolCompatibility(resetCtx, protoTimers, countRecheckSync);
    expect(protoTimers.fallbackPullTimer).not.toBeNull();
    expect(recheckSyncCalls).toBe(0);

    resetCtx.state.protocolMismatchBlocked = true;
    resetCtx.state.online = false;
    await recheckEngineProtocolCompatibility(resetCtx, protoTimers, countRecheckSync);
    expect(recheckSyncCalls).toBe(0);

    resetCtx.state.protocolMismatchBlocked = true;
    resetCtx.state.online = true;
    await recheckEngineProtocolCompatibility(resetCtx, protoTimers, countRecheckSync);
    expect(recheckSyncCalls).toBe(1);

    protoTimers.stopFallbackPullTimer();
    const clearedReport = await confirmDiscardProtocolMismatchAndReset(
      resetCtx,
      protoTimers,
      () => Promise.resolve(),
      { confirmDiscard: true, includeInactiveNamespaces: true },
    );
    expect(clearedReport.blocked).toBe(false);
    expect(protoTimers.fallbackPullTimer).not.toBeNull();
    expect(await inactiveOutbox.listMutations()).toHaveLength(0);
    expect(closedInactive).toBeGreaterThanOrEqual(1);
    expect(protoSyncs).toBe(0);
    expect(syncCalls).toBe(0);
    protoTimers.clearAllTimers();
    timers.clearAllTimers();
  });

  test("createEngineContext onReplicaDelta proxy skips no-op writes/deletes and forwards optional query methods", async () => {
    const replica = new MemoryReplicaStore("ns_delta_unit");
    const outbox = new MemoryOutboxStore("ns_delta_unit");
    const deltaEvents: SyncReplicaDeltaEvent[] = [];
    const timers = new EngineTimerController();

    const ctx = createEngineContext(
      {
        namespace: "ns_delta_unit",
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeStubTransport(),
      },
      timers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
        onReplicaDelta: (ev) => deltaEvents.push(ev),
      },
    );

    // No-op apply / missing deleteByRoot / missing deleteEntity do NOT emit events
    await ctx.replicaStore.applyEntriesMonotonic([]);
    expect(await ctx.replicaStore.deleteByRoot("document", "doc_missing")).toBe(0);
    await ctx.replicaStore.deleteEntity("document", "doc_missing");
    expect(deltaEvents).toEqual([]);

    // Real apply / hasAnyEntities / queryEntitiesByAst / deleteEntity / deleteByRoot / clearAll / selfHealReset
    await ctx.replicaStore.applyEntriesMonotonic([
      {
        key: "document:doc_u1",
        entityType: "document",
        entityId: "doc_u1",
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: "doc_u1",
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-10T00:00:00.000Z",
        data: { id: "doc_u1", title: "U1", kind: "article", visibility: "user" },
      },
      {
        key: "document:doc_u2",
        entityType: "document",
        entityId: "doc_u2",
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: "doc_u2",
        syncSeq: 2,
        version: 1,
        updatedAt: "2026-12-10T00:00:00.000Z",
        data: { id: "doc_u2", title: "U2", kind: "article", visibility: "user" },
      },
    ]);
    expect(await ctx.replicaStore.hasAnyEntities?.(["document"])).toBe(true);
    const astPage = await ctx.replicaStore.queryEntitiesByAst?.(
      { entityTypes: ["document"], limit: 10 },
      {},
    );
    expect(astPage?.items.length).toBe(2);

    await ctx.replicaStore.deleteEntity("document", "doc_u1");
    expect(await ctx.replicaStore.deleteByRoot("document", "doc_u2")).toBe(1);
    await ctx.replicaStore.clearAll();
    await ctx.replicaStore.selfHealReset();

    expect(deltaEvents.map((e) => e.source)).toEqual([
      "apply",
      "delete",
      "delete_root",
      "clear",
      "self_heal_reset",
    ]);

    // Kill conflict & uploading blob counting mutants in refreshEngineState
    await outbox.enqueue({
      mutationId: "mut_lc_conflict",
      clientId: "cli_lc",
      clientSeq: 1,
      partitionKey: "doc:doc_lc_c",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: asDocumentId("doc_lc_c"),
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "x",
        contentSha256: "a".repeat(64),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_lc_uploading"),
      documentId: asDocumentId("doc_lc_c"),
      filename: "u.bin",
      mimeType: "application/octet-stream",
      byteSize: 1,
      sha256: "a".repeat(64),
      bytes: new Uint8Array([1]),
      status: "uploading",
      createdAt: "2026-12-10T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_lc_uploading_2"),
      documentId: asDocumentId("doc_lc_c"),
      filename: "u2.bin",
      mimeType: "application/octet-stream",
      byteSize: 1,
      sha256: "c".repeat(64),
      bytes: new Uint8Array([3]),
      status: "uploading",
      createdAt: "2026-12-10T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_lc_uploaded"),
      documentId: asDocumentId("doc_lc_c"),
      filename: "d.bin",
      mimeType: "application/octet-stream",
      byteSize: 1,
      sha256: "b".repeat(64),
      bytes: new Uint8Array([2]),
      status: "uploaded",
      createdAt: "2026-12-10T00:00:00.000Z",
      orphanedAt: null,
    });
    await outbox.enqueue({
      mutationId: "mut_lc_blocked_dep",
      clientId: "cli_lc",
      clientSeq: 2,
      partitionKey: "doc:doc_lc_c",
      dependsOn: ["mut_lc_conflict"],
      op: {
        op: "prose.patch",
        documentId: asDocumentId("doc_lc_c"),
        baseVersion: 1,
        baseContentSha256: "0".repeat(64),
        contentMarkdown: "y",
        contentSha256: "b".repeat(64),
        referencedAttachmentIds: [],
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-10T00:00:01.000Z",
      updatedAt: "2026-12-10T00:00:01.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await refreshEngineState(ctx, new Set(), () =>
      buildEngineStateSnapshot(ctx.namespace, ctx.clientId, ctx.state),
    );
    expect(ctx.state.cachedCounts.conflictCount).toBe(1);
    expect(ctx.state.cachedCounts.blockedCount).toBe(1);
    expect(ctx.state.cachedCounts.pendingBlobCount).toBe(2);

    timers.clearAllTimers();
  });

  test("F-P3-11: follower merges lastSyncAt without overwriting local flags and requests state snapshot on late join", async () => {
    const leaderElector = new LifecycleLeaderElector(true);
    const leaderTimers = new EngineTimerController();
    let leaderRefreshes = 0;
    const leaderCtx = createEngineContext(
      {
        namespace: "ns_f_p3_11",
        outboxStore: new MemoryOutboxStore("ns_f_p3_11_l"),
        replicaStore: new MemoryReplicaStore("ns_f_p3_11_l"),
        transport: makeStubTransport(),
        leaderElector,
      },
      leaderTimers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => {
          leaderRefreshes += 1;
          return Promise.resolve();
        },
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    await startEngineLifecycle(leaderCtx, leaderTimers, () => Promise.resolve(), () => undefined);
    const refreshesAfterStart = leaderRefreshes;
    leaderElector.emitEvent({ type: "state_request", sourceClientId: "cli_follower" });
    await Promise.resolve();
    expect(leaderRefreshes).toBe(refreshesAfterStart + 1);

    const followerElector = new LifecycleLeaderElector(false);
    const followerTimers = new EngineTimerController();
    const followerReplica = new MemoryReplicaStore("ns_f_p3_11_f");
    await followerReplica.applyEntriesMonotonic([], [], {
      syncEpoch: "ep_79",
      lastSeq: 79,
      bootstrapComplete: true,
    });
    const followerCtx = createEngineContext(
      {
        namespace: "ns_f_p3_11",
        outboxStore: new MemoryOutboxStore("ns_f_p3_11_f"),
        replicaStore: followerReplica,
        transport: makeStubTransport(),
        leaderElector: followerElector,
        initialOnline: false,
      },
      followerTimers,
      {
        serializeOutboxOp: (fn) => fn(),
        refreshState: () => Promise.resolve(),
        flushLocalDraftsNow: () => Promise.resolve(),
        enqueueMutation: () => Promise.reject(new Error("unused")),
        syncNow: () => Promise.resolve(),
        getLocalDraftCompatibilityInfos: () => [],
      },
    );
    followerCtx.state.cachedMeta = await followerReplica.getMeta();
    followerCtx.state.lastSyncAt = null;
    followerCtx.state.phase = "offline";
    await startEngineLifecycle(followerCtx, followerTimers, () => Promise.resolve(), () => undefined);
    expect(followerElector.broadcasts.some((ev) => ev.type === "state_request")).toBe(true);

    followerElector.emitEvent({
      type: "state_updated",
      state: {
        ...buildEngineStateSnapshot("ns_f_p3_11", "cli_leader", leaderCtx.state),
        isLeader: true,
        online: true,
        phase: "idle",
        lastSyncAt: "2026-12-20T05:00:00.000Z",
      },
    });
    await Promise.resolve();
    expect(followerCtx.state.lastSyncAt as string | null).toBe("2026-12-20T05:00:00.000Z");
    expect(followerCtx.state.isLeader).toBe(false);
    expect(followerCtx.state.online).toBe(false);
    expect(followerCtx.state.phase).toBe("offline");

    leaderTimers.clearAllTimers();
    followerTimers.clearAllTimers();
  });

  test("C-P1-28 + C-P3-05: downgrade guard blocks without wiping future replica and reports Sync V4", async () => {
    const futureVersion = LOCAL_SYNC_STORAGE_VERSION + 1;
    const replica = new MemoryReplicaStore("ns_downgrade_v5");
    const outbox = new MemoryOutboxStore("ns_downgrade_v5");
    const timers = new EngineTimerController();
    const docId = asDocumentId("doc_future_keep");
    await replica.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: null,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 7,
          version: 2,
          updatedAt: "2026-12-20T00:00:00.000Z",
          data: { id: docId, title: "Keep Future Doc", kind: "article" },
        },
      ],
      [],
      {
        key: "primary",
        syncEpoch: "ep_future",
        lastSeq: 7,
        scopeHash: "sh_future",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 7,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_future",
        protocolVersion: futureVersion,
        workspaceSchemaVersion: 2,
      },
    );

    const ctx = createEngineContext(
      {
        namespace: "ns_downgrade_v5",
        namespaceProtocolVersion: futureVersion,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeStubTransport(),
        initialOnline: false,
      },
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

    await startEngineLifecycle(ctx, timers, () => Promise.resolve(), () => undefined);
    expect(ctx.state.protocolMismatchBlocked).toBe(true);
    expect(ctx.state.blockedReason).toBe("protocol_version_mismatch");
    expect(ctx.state.lastError).toContain("Sync V4 blocked");
    expect(ctx.state.lastError).toContain("before activating V4.");
    expect(ctx.state.lastError).not.toMatch(/Sync V3|activating V3/);
    expect(await replica.getEntity("document", docId)).not.toBeNull();

    // Downgrade must also refuse confirmDiscardProtocolMismatchAndReset before discarding local drafts.
    let draftsDiscarded = false;
    ctx.discardLocalDrafts = () => {
      draftsDiscarded = true;
    };
    await outbox.enqueue({
      mutationId: "mut_v5_keep",
      clientId: "cli_v5",
      clientSeq: 1,
      partitionKey: `doc:${docId}`,
      dependsOn: [],
      op: { op: "object.patch", entityType: "document", entityId: docId, patch: { title: "v5" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-20T00:00:00.000Z",
      updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    let discardErr: unknown = null;
    try {
      await confirmDiscardProtocolMismatchAndReset(ctx, timers, () => Promise.resolve(), {
        confirmDiscard: true,
      });
    } catch (err) {
      discardErr = err;
    }
    expect(discardErr).toBeInstanceOf(SyncEngineOperationError);
    expect(draftsDiscarded).toBe(false);
    expect(await outbox.listMutations()).toHaveLength(1);
    expect(await replica.getEntity("document", docId)).not.toBeNull();
    timers.clearAllTimers();
  });
});
