import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asObjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type CustomEntityType,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import { SyncEngine } from "./engine.ts";
import {
  createInitialMeta,
  extractErrorCode,
  getSyncOpContainerEntityId,
} from "./engine-helpers.ts";
import {
  bufferLocalDraftContent,
  drainLocalDraftsToOutbox,
  enqueueSingleMutationForContext,
  rebaseFollowUpEnqueueInput,
  stageOfflineAttachmentToOutbox,
} from "./engine-drafts.ts";
import { createEngineContext } from "./engine-lifecycle.ts";
import {
  markBatchInFlight,
  prepareWireEnvelopes,
  revertInFlightBatch,
  runAttachmentUploadPhase,
} from "./engine-push-wire.ts";
import { EngineTimerController } from "./engine-timers.ts";
import type { PendingDraftEntry, SyncTabRpcForwarder } from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import type {
  LeaderElectionEvent,
  LeaderElector,
  OutboxMutationRecord,
  SyncSearchIndex,
  SyncTransport,
} from "../types/index.ts";

const WS_ID = asWorkspaceId("ws_eng_unit");
const SPC_ID = asSpaceId("spc_eng_unit");
const CUSTOM_TYPE: CustomEntityType = "custom:unit_card";

function createStubTransport(overrides?: Partial<SyncTransport>): SyncTransport {
  return {
    push:
      overrides?.push ??
      ((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_u",
          serverCurrentSeq: 1,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: getSyncOpContainerEntityId(m.op),
            newVersion: 1,
            syncSeq: 1,
          })),
          workspaceSchemaVersion: 1,
        })),
    pull:
      overrides?.pull ??
      ((req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_u",
          syncEpoch: "ep_u",
          serverCurrentSeq: req.lastSyncSeq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
          ...(req.mode === "bootstrap_hot" || req.mode === "bootstrap_full"
            ? { bootstrapStartSeq: req.lastSyncSeq }
            : {}),
          scopeHash: "sc_u",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: req.lastSyncSeq,
        })),
    checksums:
      overrides?.checksums ??
      ((req) =>
        Promise.resolve({
          syncEpoch: req.syncEpoch,
          serverCurrentSeq: req.clientSyncSeq,
          stale: false,
          buckets: [],
        })),
    uploadBlobChunk:
      overrides?.uploadBlobChunk ??
      ((sha256, index, total, bytes) =>
        Promise.resolve({
          sha256,
          chunkIndex: index,
          totalChunks: total,
          receivedChunks: index + 1,
          complete: index + 1 === total,
          byteSize: bytes.byteLength,
        })),
    getOversizeEntity:
      overrides?.getOversizeEntity ?? (() => Promise.reject(new Error("unused"))),
    uploadAttachment:
      overrides?.uploadAttachment ??
      ((input) =>
        Promise.resolve({
          attachment: {
            id: input.id,
            workspaceId: WS_ID,
            mimeType: input.mimeType,
            byteSize: input.bytes.byteLength,
            sha256: input.sha256,
            storageKey: `att/${input.id}`,
            filename: input.filename,
            extractedText: null,
            extractionStatus: "none",
            uploadedByActorKey: null,
            draftLeaseExpiresAt: null,
            deletedAt: null,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        })),
  };
}

class ControllableLeaderElector implements LeaderElector {
  isLeader: boolean;
  onLeaderChange?: ((isLeader: boolean) => void) | undefined;
  onEvent?: ((event: LeaderElectionEvent) => void) | undefined;
  readonly broadcasted: LeaderElectionEvent[] = [];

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
    this.broadcasted.push(event);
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

function createReadyMeta() {
  return {
    ...createInitialMeta(),
    syncEpoch: "ep_u",
    lastSeq: 5,
    scopeHash: "sc_u",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: 5,
    lastChecksumAt: 1_700_000_000_000,
    serverInstanceId: "srv_u",
  };
}

function makeEngineCtx(opts?: {
  readonly outbox?: MemoryOutboxStore;
  readonly replica?: MemoryReplicaStore;
  readonly transport?: SyncTransport;
  readonly leaderElector?: LeaderElector;
  readonly tabRpcForwarder?: SyncTabRpcForwarder;
  readonly searchIndex?: SyncSearchIndex;
  readonly localDebounceMs?: number;
  readonly initialOnline?: boolean;
  readonly now?: () => number;
}) {
  const outbox = opts?.outbox ?? new MemoryOutboxStore("ns_ctx");
  const replica = opts?.replica ?? new MemoryReplicaStore("ns_ctx");
  const timers = new EngineTimerController();
  let syncCalls = 0;
  let flushCalls = 0;
  let refreshCalls = 0;
  const ctx = createEngineContext(
    {
      namespace: "ns_ctx",
      outboxStore: outbox,
      replicaStore: replica,
      transport: opts?.transport ?? createStubTransport(),
      leaderElector: opts?.leaderElector,
      tabRpcForwarder: opts?.tabRpcForwarder,
      searchIndex: opts?.searchIndex,
      localDebounceMs: opts?.localDebounceMs ?? 0,
      initialOnline: opts?.initialOnline,
      now: opts?.now ?? (() => 1_700_000_000_000),
    },
    timers,
    {
      serializeOutboxOp: (fn) => fn(),
      refreshState: () => {
        refreshCalls += 1;
        return Promise.resolve();
      },
      flushLocalDraftsNow: () => {
        flushCalls += 1;
        return Promise.resolve();
      },
      enqueueMutation: () => Promise.reject(new Error("unused")),
      syncNow: () => {
        syncCalls += 1;
        return Promise.resolve();
      },
      getLocalDraftCompatibilityInfos: () => [],
    },
  );
  return {
    ctx,
    timers,
    outbox,
    replica,
    getSyncCalls: () => syncCalls,
    getFlushCalls: () => flushCalls,
    getRefreshCalls: () => refreshCalls,
  };
}

describe("SyncEngine runSyncLoop, guards, visibility, poke, and follower forwarding", () => {
  test("runSyncLoop terminates after one cycle when idle and respects re-sync and stop/offline gates", async () => {
    const outbox = new MemoryOutboxStore("ns_loop");
    const replica = new MemoryReplicaStore("ns_loop");
    await replica.putMeta(createReadyMeta());

    let pullCount = 0;
    let getMetaCount = 0;
    const origGetMeta = replica.getMeta.bind(replica);
    replica.getMeta = async () => {
      getMetaCount += 1;
      // Fail-fast outside try/catch inside refreshEngineState if a loop mutant spins past 1 cycle
      if (pullCount > 1) {
        throw new Error("Infinite runSyncLoop guard tripped");
      }
      return origGetMeta();
    };

    const elector = new ControllableLeaderElector(true);
    const engine = new SyncEngine({
      namespace: "ns_loop",
      outboxStore: outbox,
      replicaStore: replica,
      leaderElector: elector,
      fallbackPullIntervalMs: 0,
      transport: createStubTransport({
        pull: (req) => {
          pullCount += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_u",
            syncEpoch: "ep_u",
            serverCurrentSeq: 5,
            scopeHash: "sc_u",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      }),
      initialOnline: true,
    });

    try {
      await engine.start();
      getMetaCount = 0;
      await engine.syncNow();
      expect(pullCount).toBe(1);
      expect(getMetaCount).toBeGreaterThanOrEqual(2);
    } finally {
      await engine.stop();
    }

    // Concurrent syncNow queues one rerun (`syncRequestedAgain = true`) then stops cleanly
    let pullCount2 = 0;
    let triggerNested = true;
    const replica2 = new MemoryReplicaStore("ns_loop2");
    await replica2.putMeta(createReadyMeta());
    const engine2 = new SyncEngine({
      namespace: "ns_loop2",
      outboxStore: new MemoryOutboxStore("ns_loop2"),
      replicaStore: replica2,
      fallbackPullIntervalMs: 0,
      transport: createStubTransport({
        pull: (req) => {
          pullCount2 += 1;
          if (triggerNested) {
            triggerNested = false;
            void engine2.syncNow();
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_u",
            syncEpoch: "ep_u",
            serverCurrentSeq: 5,
            bootstrapStartSeq: 5,
            scopeHash: "sc_u",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      }),
      initialOnline: true,
    });
    try {
      await engine2.start();
      await engine2.syncNow();
      expect(pullCount2).toBe(2);
    } finally {
      await engine2.stop();
    }
  });

  test("follower enqueueMutationGroup forwards via tabRpcForwarder, triggerPoke/onVisibilityVisible/syncNow/rebuildReplicaOnly honor gates", async () => {
    const outbox = new MemoryOutboxStore("ns_gates");
    const replica = new MemoryReplicaStore("ns_gates");
    await replica.putMeta(createReadyMeta());
    const elector = new ControllableLeaderElector(false);
    const forwardedGroups: Array<{ readonly requestId?: string | undefined; readonly count: number }> = [];
    let pullCalls = 0;
    let clearedSearch = 0;

    const searchIndex: SyncSearchIndex = {
      upsertDocuments: () => Promise.resolve(),
      removeDocuments: () => Promise.resolve(),
      replaceAll: () => Promise.resolve(),
      searchEnriched: () => Promise.resolve([]),
      clear: () => {
        clearedSearch += 1;
        return Promise.resolve();
      },
      getStats: () => Promise.resolve({ docCount: 0, estimatedBytes: 0 }),
    };

    const forwarder: SyncTabRpcForwarder = {
      enqueueMutation: () => Promise.reject(new Error("unused")),
      enqueueMutationGroup: (input) => {
        forwardedGroups.push({ requestId: input.requestId, count: input.ops.length });
        return Promise.resolve([]);
      },
      enqueueMutationWithProjection: () => Promise.reject(new Error("unused")),
      enqueueMutationGroupWithProjection: () => Promise.reject(new Error("unused")),
    };

    // Follower without tabRpcForwarder writes group locally
    const followerNoFwd = new SyncEngine({
      namespace: "ns_no_fwd",
      outboxStore: new MemoryOutboxStore("ns_no_fwd"),
      replicaStore: new MemoryReplicaStore("ns_no_fwd"),
      leaderElector: new ControllableLeaderElector(false),
      fallbackPullIntervalMs: 0,
      transport: createStubTransport(),
    });
    await followerNoFwd.start();
    const localGrp = await followerNoFwd.enqueueMutationGroup([
      { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_nf"), patch: { title: "NF" } },
    ]);
    expect(localGrp).toHaveLength(1);
    await followerNoFwd.stop();

    let rejectPull401 = false;
    let blockPullSignal: AbortSignal | undefined;
    let releaseBlockedPull: (() => void) | undefined;
    let notifyPullEntered: (() => void) | undefined;
    let holdPull = false;
    const engine = new SyncEngine({
      namespace: "ns_gates",
      outboxStore: outbox,
      replicaStore: replica,
      leaderElector: elector,
      tabRpcForwarder: forwarder,
      searchIndex,
      fallbackPullIntervalMs: 0,
      initialOnline: true,
      transport: createStubTransport({
        pull: async (req, opts) => {
          pullCalls += 1;
          if (holdPull) {
            blockPullSignal = opts?.signal;
            notifyPullEntered?.();
            notifyPullEntered = undefined;
            await new Promise<void>((resolve) => {
              releaseBlockedPull = resolve;
            });
          }
          if (rejectPull401) {
            throw Object.assign(new Error("401"), { status: 401, code: "SESSION_EXPIRED" });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_u",
            syncEpoch: "ep_u",
            serverCurrentSeq: 5,
            scopeHash: "sc_u",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
      }),
    });

    // Not started yet (even as leader/online) -> onVisibilityVisible and rebuildReplicaOnly do not pull
    const preStartCalls = pullCalls;
    engine.onVisibilityVisible();
    await engine.rebuildReplicaOnly();
    await Promise.resolve();
    expect(pullCalls).toBe(preStartCalls);

    let unstartedLeaderPulls = 0;
    const unstartedLeader = new SyncEngine({
      namespace: "ns_unstarted_leader",
      outboxStore: new MemoryOutboxStore("ns_unstarted_leader"),
      replicaStore: new MemoryReplicaStore("ns_unstarted_leader"),
      leaderElector: new ControllableLeaderElector(true),
      fallbackPullIntervalMs: 0,
      initialOnline: true,
      transport: createStubTransport({
        pull: () => {
          unstartedLeaderPulls += 1;
          return Promise.reject(new Error("unstarted leader must not pull"));
        },
      }),
    });
    unstartedLeader.onVisibilityVisible();
    await unstartedLeader.rebuildReplicaOnly();
    expect(unstartedLeaderPulls).toBe(0);
    await unstartedLeader.stop();

    await engine.start();
    // Follower broadcasts poke and forwards enqueueMutationGroup
    await engine.enqueueMutationGroup(
      [
        {
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_g1"),
          patch: { title: "A" },
        },
      ],
      "grp_fwd",
      { requestId: "req_g1" },
    );
    expect(forwardedGroups).toEqual([{ requestId: "req_g1", count: 1 }]);

    engine.triggerPoke();
    expect(elector.broadcasted.some((e) => e.type === "sync_poke")).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    let stateNotifications = 0;
    const unsub = engine.subscribe(() => {
      stateNotifications += 1;
    });
    await engine.syncNow();
    expect(stateNotifications).toBeGreaterThanOrEqual(1);
    const beforeFollowerVis = stateNotifications;
    engine.onVisibilityVisible();
    await new Promise((r) => setTimeout(r, 10));
    expect(stateNotifications).toBe(beforeFollowerVis);
    expect(pullCalls).toBe(0);

    // Follower rebuildReplicaOnly (started & online, !isLeader) clears without pulling
    const beforeFollowerReb = stateNotifications;
    await engine.rebuildReplicaOnly();
    expect(pullCalls).toBe(0);
    expect(stateNotifications).toBe(beforeFollowerReb + 1);

    // Promote to leader: check offline gate individually (`started && isLeader && canHitNetwork`, `!online`)
    elector.emitLeader(true);
    engine.setOnline(false);
    await new Promise((r) => setTimeout(r, 10));
    const beforeOfflinePoke = stateNotifications;
    engine.triggerPoke();
    engine.onVisibilityVisible();
    await new Promise((r) => setTimeout(r, 10));
    expect(stateNotifications).toBe(beforeOfflinePoke);
    const offlineStateBefore = stateNotifications;
    await engine.syncNow();
    expect(stateNotifications).toBe(offlineStateBefore + 1);
    const beforeOfflineReb = stateNotifications;
    await engine.rebuildReplicaOnly();
    expect(stateNotifications).toBe(beforeOfflineReb + 1);
    expect(clearedSearch).toBe(3);
    expect(pullCalls).toBe(0);

    // Online leader -> onVisibilityVisible and triggerPoke trigger sync
    engine.setOnline(true);
    await new Promise((r) => setTimeout(r, 15));
    const beforePoke = pullCalls;
    engine.triggerPoke();
    await new Promise((r) => setTimeout(r, 15));
    expect(pullCalls).toBeGreaterThan(beforePoke);

    const beforeVis = pullCalls;
    engine.onVisibilityVisible();
    await new Promise((r) => setTimeout(r, 15));
    expect(pullCalls).toBeGreaterThan(beforeVis);

    // Online leader rebuildReplicaOnly triggers pull when started && online && isLeader && canHitNetwork
    await replica.putMeta(createReadyMeta());
    const beforeOnlineRebuild = pullCalls;
    await engine.rebuildReplicaOnly();
    expect(pullCalls).toBeGreaterThan(beforeOnlineRebuild);

    // Active sync aborted cleanly when rebuildReplicaOnly runs mid-pull
    await replica.putMeta(createReadyMeta());
    holdPull = true;
    const pullEntered = new Promise<void>((resolve) => {
      notifyPullEntered = resolve;
    });
    const inflightSync = engine.syncNow();
    await pullEntered;
    holdPull = false;
    const rebuildPromise = engine.rebuildReplicaOnly();
    expect(blockPullSignal?.aborted).toBe(true);
    releaseBlockedPull?.();
    await Promise.all([inflightSync, rebuildPromise]);

    // Session expired (`!canHitNetwork()` while started, online, leader): triggerPoke, onVisibilityVisible, syncNow, rebuildReplicaOnly skip pull
    await replica.putMeta(createReadyMeta());
    rejectPull401 = true;
    await engine.syncNow();
    expect(engine.getState().phase).toBe("paused_session_expired");
    rejectPull401 = false;
    await new Promise((r) => setTimeout(r, 10));
    const callsAtPaused = pullCalls;
    const beforePausedN = stateNotifications;
    engine.triggerPoke();
    engine.onVisibilityVisible();
    await new Promise((r) => setTimeout(r, 10));
    expect(stateNotifications).toBe(beforePausedN);
    await engine.syncNow();
    expect(stateNotifications).toBe(beforePausedN + 1);
    const beforePausedReb = stateNotifications;
    await engine.rebuildReplicaOnly();
    expect(stateNotifications).toBe(beforePausedReb + 1);
    expect(pullCalls).toBe(callsAtPaused);

    // Leader with tabRpcForwarder writes locally without forwarding
    const forwardedBeforeLeader = forwardedGroups.length;
    const leaderGroup = await engine.enqueueMutationGroup([
      { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_leader_loc"), patch: { title: "Local" } },
    ]);
    expect(leaderGroup).toHaveLength(1);
    expect(forwardedGroups).toHaveLength(forwardedBeforeLeader);

    // Uncommitted draft with empty baseContentSha256 surfaces in protocol mismatch report & blocks guarded calls
    const engineDraftMismatch = new SyncEngine({
      namespace: "ns_draft_mismatch",
      outboxStore: new MemoryOutboxStore("ns_draft_mismatch"),
      replicaStore: new MemoryReplicaStore("ns_draft_mismatch"),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 10_000,
      transport: createStubTransport(),
    });
    await engineDraftMismatch.start();
    engineDraftMismatch.enqueueDraftContent({
      documentId: asDocumentId("doc_uncommit"),
      baseVersion: 1,
      baseContentSha256: "",
      contentMarkdown: "unsaved",
    });
    const draftReport = await engineDraftMismatch.recheckProtocolCompatibility();
    expect(draftReport.blocked).toBe(true);
    expect(draftReport.primaryReason).toBe("legacy_uncommitted_drafts");
    let blockedSyncErr: unknown = null;
    try {
      await engineDraftMismatch.syncNow();
    } catch (err) {
      blockedSyncErr = err;
    }
    expect(blockedSyncErr).toBeInstanceOf(Error);
    expect(blockedSyncErr instanceof Error ? blockedSyncErr.message : "").toContain("Cannot execute syncNow");
    await engineDraftMismatch.stop();

    // Valid uncommitted draft with 64-hex baseContentSha256 stays unblocked & exportAllNamespaceEscapeBundles deduplicates active namespace
    const otherOutbox = new MemoryOutboxStore("ns_exp_other");
    const otherReplica = new MemoryReplicaStore("ns_exp_other");
    const cleanDraftEngine = new SyncEngine({
      namespace: "ns_exp_active",
      outboxStore: new MemoryOutboxStore("ns_exp_active"),
      replicaStore: new MemoryReplicaStore("ns_exp_active"),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 10_000,
      persistedNamespaces: () => [
        {
          namespace: "ns_exp_active",
          outboxStore: new MemoryOutboxStore("ns_exp_active_dup"),
          replicaStore: new MemoryReplicaStore("ns_exp_active_dup"),
        },
        {
          namespace: "ns_exp_other",
          outboxStore: otherOutbox,
          replicaStore: otherReplica,
        },
      ],
      transport: createStubTransport(),
    });
    await cleanDraftEngine.start();
    cleanDraftEngine.enqueueDraftContent({
      documentId: asDocumentId("doc_valid_sha"),
      baseVersion: 1,
      baseContentSha256: "a".repeat(64),
      contentMarkdown: "ok",
    });
    const cleanReport = await cleanDraftEngine.recheckProtocolCompatibility();
    expect(cleanReport.blocked).toBe(false);
    const allBundles = await cleanDraftEngine.exportAllNamespaceEscapeBundles();
    expect(allBundles.map((b) => b.namespace)).toEqual(["ns_exp_active", "ns_exp_other"]);
    await cleanDraftEngine.stop();

    unsub();
    await engine.stop();
  });
});

describe("engine-push-wire boundaries", () => {
  test("prepareWireEnvelopes checks exact oversize threshold, entityType, contentMarkdown presence, and uploadedBlobShas dedup", async () => {
    const chunkUploads: string[] = [];
    const { ctx } = makeEngineCtx({
      transport: createStubTransport({
        uploadBlobChunk: (sha256, index, total, bytes) => {
          chunkUploads.push(`${sha256}:${index}/${total}`);
          return Promise.resolve({
            sha256,
            chunkIndex: index,
            totalChunks: total,
            receivedChunks: index + 1,
            complete: index + 1 === total,
            byteSize: bytes.byteLength,
          });
        },
      }),
    });

    const exactLimit = "a".repeat(SYNC_OVERSIZE_ENTITY_BYTES);
    const overLimit = "b".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 1);
    const overSha = sha256Hex(overLimit);
    const baseRecord = (id: string, op: SyncMutationOp): OutboxMutationRecord => ({
      mutationId: id,
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "p:1",
      dependsOn: [],
      op,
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

    const envs = await prepareWireEnvelopes(
      ctx,
      [
        baseRecord("m_exact_patch", {
          op: "prose.patch",
          documentId: asDocumentId("doc_1"),
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentMarkdown: exactLimit,
          contentSha256: sha256Hex(exactLimit),
          referencedAttachmentIds: [],
        }),
        baseRecord("m_blob_patch", {
          op: "prose.patch",
          documentId: asDocumentId("doc_1"),
          baseVersion: 1,
          baseContentSha256: "0".repeat(64),
          contentBlobSha256: "c".repeat(64),
          contentSha256: "c".repeat(64),
          referencedAttachmentIds: [],
        }),
        baseRecord("m_exact_upsert", {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_2"),
          payload: { spaceId: SPC_ID, kind: "article", title: "Exact", contentMarkdown: exactLimit },
        }),
        baseRecord("m_blob_upsert", {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_3"),
          payload: { spaceId: SPC_ID, kind: "article", title: "Blob", contentBlobSha256: "d".repeat(64) },
        }),
        baseRecord("m_custom_upsert", {
          op: "object.upsert",
          entityType: CUSTOM_TYPE,
          entityId: asObjectId("cus_1"),
          payload: { spaceId: SPC_ID, title: "Custom", data: { contentMarkdown: overLimit } },
        }),
        baseRecord("m_over_upsert_1", {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_4"),
          payload: { spaceId: SPC_ID, kind: "article", title: "Over1", contentMarkdown: overLimit },
        }),
        baseRecord("m_over_upsert_2", {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId("doc_5"),
          payload: { spaceId: SPC_ID, kind: "article", title: "Over2", contentMarkdown: overLimit },
        }),
      ],
    );

    expect(envs[0]?.op.op === "prose.patch" && "contentMarkdown" in envs[0].op).toBe(true);
    expect(envs[2]?.op.op === "object.upsert" && envs[2].op.entityType === "document" && "contentMarkdown" in envs[2].op.payload).toBe(true);
    expect(envs[5]?.op.op === "object.upsert" && envs[5].op.entityType === "document" && envs[5].op.payload.contentBlobSha256).toBe(overSha);
    // Same-POST dedup uploads identical oversize content chunks once.
    const expectedChunks = Math.ceil((SYNC_OVERSIZE_ENTITY_BYTES + 1) / SYNC_BLOB_CHUNK_MAX_BYTES);
    expect(chunkUploads.filter((u) => u.startsWith(`${overSha}:`))).toHaveLength(expectedChunks);

    // Next POST MUST re-upload because prior commit may have released its staged generation.
    await prepareWireEnvelopes(ctx, [
      baseRecord("m_over_upsert_next_post", {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_6"),
        payload: { spaceId: SPC_ID, kind: "article", title: "OverNextPost", contentMarkdown: overLimit },
      }),
    ]);
    expect(chunkUploads.filter((u) => u.startsWith(`${overSha}:`))).toHaveLength(expectedChunks * 2);
  });

  test("markBatchInFlight, revertInFlightBatch, and runAttachmentUploadPhase handle doc vs task, status guards, and auth rethrow", async () => {
    const { ctx, outbox } = makeEngineCtx({
      transport: createStubTransport({
        uploadAttachment: () => {
          const err = Object.assign(new Error("expired"), { code: "SESSION_EXPIRED" });
          return Promise.reject(err);
        },
      }),
    });

    const docUpsert: OutboxMutationRecord = {
      mutationId: "m_doc_up",
      clientId: "c1",
      clientSeq: 1,
      partitionKey: "doc:1",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_1"),
        payload: { spaceId: SPC_ID, kind: "article", title: "Doc", contentMarkdown: "SnapMD" },
      },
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
    };
    const taskUpsert: OutboxMutationRecord = {
      mutationId: "m_task_up",
      clientId: "c1",
      clientSeq: 2,
      partitionKey: "task:1",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: asTaskId("tsk_1"),
        payload: { spaceId: SPC_ID, title: "Task", statusId: "wst_1" as never },
      },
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
    };
    await outbox.enqueue(docUpsert);
    await outbox.enqueue(taskUpsert);

    const frozen = await markBatchInFlight(ctx, [docUpsert, taskUpsert]);
    expect(frozen[0]?.sentContentSnapshot).toBe("SnapMD");
    expect(frozen[1]?.sentContentSnapshot).toBeNull();

    // Revert only m_doc_up while m_task_up stays in_flight, without error
    await outbox.updateMutation("m_task_up", (m) => ({ ...m, status: "conflict" }));
    await revertInFlightBatch(ctx, frozen, { incrementRetry: false });
    const revDoc = await outbox.getMutation("m_doc_up");
    const nonInFlightTask = await outbox.getMutation("m_task_up");
    expect(revDoc?.status).toBe("pending");
    expect(revDoc?.retryCount).toBe(0);
    expect(revDoc?.lastErrorCode).toBeNull();
    expect(nonInFlightTask?.status).toBe("conflict");

    // Re-mark in_flight using fresh snapshot (stale snapshots never freeze) then revert with incrementRetry + error
    expect(revDoc).not.toBeNull();
    const refrozen = await markBatchInFlight(ctx, [revDoc!]);
    expect(refrozen).toHaveLength(1);
    await revertInFlightBatch(ctx, refrozen, {
      incrementRetry: true,
      error: Object.assign(new Error("gateway down"), { code: "BAD_GATEWAY" }),
    });
    const retried = await outbox.getMutation("m_doc_up");
    expect(retried?.retryCount).toBe(1);
    expect(retried?.lastErrorCode).toBe("BAD_GATEWAY");
    expect(retried?.lastErrorMessage).toBe("gateway down");

    // runAttachmentUploadPhase rethrows SESSION_EXPIRED instead of swallowing into diagnostic
    await outbox.putPendingBlob({
      attachmentId: asAttachmentId("att_auth_rethrow"),
      documentId: null,
      filename: "a.png",
      mimeType: "image/png",
      byteSize: 2,
      sha256: "a".repeat(64),
      bytes: new Uint8Array([1, 2]),
      status: "pending_upload",
      createdAt: "2026-12-01T00:00:00.000Z",
      orphanedAt: null,
    });
    let rethrown: unknown = null;
    try {
      await runAttachmentUploadPhase(ctx);
    } catch (err) {
      rethrown = err;
    }
    expect(extractErrorCode(rethrown)).toBe("SESSION_EXPIRED");
  });
});

describe("engine-drafts boundaries", () => {
  test("enqueueSingleMutationForContext forwards only when non-leader, bufferLocalDraftContent debounces & merges, and resolveDraftBaseContentSha256 falls back across entity shapes", async () => {
    const forwarded: string[] = [];
    const forwarder: SyncTabRpcForwarder = {
      enqueueMutation: (input) => {
        forwarded.push(input.requestId ?? "none");
        return Promise.resolve({
          mutationId: "m_fwd",
          clientId: input.clientId,
          clientSeq: 1,
          partitionKey: "doc:d1",
          dependsOn: [],
          op: input.op,
          status: "pending",
          retryCount: 0,
          nextRetryAt: 0,
          createdAt: input.nowIso,
          updatedAt: input.nowIso,
          groupId: null,
          derivedFromMutationId: null,
          sentContentSnapshot: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          conflictDetail: null,
        });
      },
      enqueueMutationGroup: () => Promise.resolve([]),
      enqueueMutationWithProjection: () => Promise.reject(new Error("unused")),
      enqueueMutationGroupWithProjection: () => Promise.reject(new Error("unused")),
    };

    const { ctx, outbox, replica, timers } = makeEngineCtx({
      tabRpcForwarder: forwarder,
      localDebounceMs: 25,
    });
    const op: SyncMutationOp = {
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_draft_1"),
      patch: { title: "Local" },
    };
    ctx.state.isLeader = true;
    await enqueueSingleMutationForContext(ctx, { op, requestId: "r_leader" });
    expect(forwarded).toEqual([]);
    expect(await outbox.listMutations()).toHaveLength(1);

    ctx.state.isLeader = false;
    await enqueueSingleMutationForContext(ctx, { op, requestId: "r_follower" });
    expect(forwarded).toEqual(["r_follower"]);

    // Buffer two edits: preserves prev.baseVersion & optional baseContentSha256 cleanly
    ctx.state.isLeader = true;
    const drafts = new Map<DocumentId, PendingDraftEntry>();
    const docId = asDocumentId("doc_buf_1");
    bufferLocalDraftContent(ctx, drafts, timers, {
      documentId: docId,
      baseVersion: 2,
      contentMarkdown: "First ![a](/api/v1/attachments/att_1/download)",
    });
    expect("baseContentSha256" in (drafts.get(docId) ?? {})).toBe(false);
    bufferLocalDraftContent(ctx, drafts, timers, {
      documentId: docId,
      baseVersion: 99,
      baseContentSha256: "custom_sha",
      contentMarkdown: "Second ![b](/api/v1/attachments/att_2/download)",
    });
    expect(drafts.get(docId)?.baseVersion).toBe(2);
    expect(drafts.get(docId)?.baseContentSha256).toBe("custom_sha");
    expect(drafts.get(docId)?.referencedAttachmentIds).toEqual([
      asAttachmentId("att_1"),
      asAttachmentId("att_2"),
    ]);
    timers.clearAllTimers();

    // Base sha resolution: empty draft.baseContentSha256 -> existing.contentSha256 -> existing.data.contentSha256 -> existing.data.contentMarkdown -> empty sha
    const docTop = asDocumentId("doc_sha_top");
    const docDataSha = asDocumentId("doc_sha_data");
    const docDataMd = asDocumentId("doc_sha_md");
    const docMissing = asDocumentId("doc_sha_missing");
    const topShaHex = "1".repeat(64);
    const dataShaHex = "2".repeat(64);
    await replica.applyEntriesMonotonic([
      {
        key: `document:${docTop}`,
        entityType: "document",
        entityId: docTop,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docTop,
        syncSeq: 1,
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        contentSha256: topShaHex,
        data: { id: docTop, contentSha256: "3".repeat(64), contentMarkdown: "ignored" },
      },
      {
        key: `document:${docDataSha}`,
        entityType: "document",
        entityId: docDataSha,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docDataSha,
        syncSeq: 2,
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        contentSha256: "",
        data: { id: docDataSha, contentSha256: dataShaHex, contentMarkdown: "ignored" },
      },
      {
        key: `document:${docDataMd}`,
        entityType: "document",
        entityId: docDataMd,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docDataMd,
        syncSeq: 3,
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        data: { id: docDataMd, contentSha256: "", contentMarkdown: "fallback md" },
      },
    ]);

    drafts.clear();
    drafts.set(docTop, { documentId: docTop, baseVersion: 1, baseContentSha256: "", contentMarkdown: "x", referencedAttachmentIds: [] });
    drafts.set(docDataSha, { documentId: docDataSha, baseVersion: 1, contentMarkdown: "y", referencedAttachmentIds: [] });
    drafts.set(docDataMd, { documentId: docDataMd, baseVersion: 1, contentMarkdown: "z", referencedAttachmentIds: [] });
    drafts.set(docMissing, { documentId: docMissing, baseVersion: 1, contentMarkdown: "w", referencedAttachmentIds: [] });
    await drainLocalDraftsToOutbox(ctx, drafts, timers);

    const muts = await outbox.listMutations();
    const shaByDoc = new Map<string, string>();
    for (const m of muts) {
      if (m.op.op === "prose.patch") {
        shaByDoc.set(m.op.documentId, m.op.baseContentSha256);
      }
    }
    expect(shaByDoc.get(docTop)).toBe(topShaHex);
    expect(shaByDoc.get(docDataSha)).toBe(dataShaHex);
    expect(shaByDoc.get(docDataMd)).toBe(sha256Hex("fallback md"));
    expect(shaByDoc.get(docMissing)).toBe(sha256Hex(""));

    // stageOfflineAttachmentToOutbox resolves alias and null documentId
    await outbox.putAlias("document", "doc_local_att", "doc_srv_att");
    const aliasedRes = await stageOfflineAttachmentToOutbox(ctx, {
      documentId: asDocumentId("doc_local_att"),
      filename: "f1.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2]),
    });
    const nullDocRes = await stageOfflineAttachmentToOutbox(ctx, {
      documentId: null,
      filename: "f2.png",
      mimeType: "image/png",
      bytes: new Uint8Array([3, 4]),
    });
    expect((await outbox.getPendingBlob(aliasedRes.attachmentId))?.documentId).toBe(asDocumentId("doc_srv_att"));
    expect((await outbox.getPendingBlob(nullDocRes.attachmentId))?.documentId).toBeNull();
  });

  test("concurrent enqueueMutation and enqueueMutationGroup await in-flight start() without deadlocking or premature tabRpcForwarder calls", async () => {
    const outbox = new MemoryOutboxStore("ns_boot_race");
    const replica = new MemoryReplicaStore("ns_boot_race");
    await outbox.enqueue({
      mutationId: "mut_orphan_boot",
      clientId: "cli_prev",
      clientSeq: 1,
      partitionKey: "doc:d_orphan",
      dependsOn: [],
      op: { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_orphan"), patch: { title: "Recovered" } },
      status: "in_flight",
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

    let releasePreflight!: () => void;
    const preflightGate = new Promise<void>((resolve) => {
      releasePreflight = resolve;
    });
    let enteredPreflight!: () => void;
    const preflightEntered = new Promise<void>((resolve) => {
      enteredPreflight = resolve;
    });
    const baseGetMeta = replica.getMeta.bind(replica);
    let gatedOnce = false;
    replica.getMeta = async () => {
      if (!gatedOnce) {
        gatedOnce = true;
        enteredPreflight();
        await preflightGate;
      }
      return baseGetMeta();
    };

    const forwarded: string[] = [];
    const leaderEvents: boolean[] = [];
    const elector = new ControllableLeaderElector(false);
    const baseElectorStart = elector.start.bind(elector);
    elector.start = async (onChange, onPeer) => {
      await baseElectorStart(onChange, onPeer);
      elector.emitLeader(true);
    };
    const engine = new SyncEngine({
      namespace: "ns_boot_race",
      outboxStore: outbox,
      replicaStore: replica,
      leaderElector: elector,
      fallbackPullIntervalMs: 0,
      initialOnline: false,
      onLeaderChange: (isLeader) => leaderEvents.push(isLeader),
      tabRpcForwarder: {
        enqueueMutation: () => {
          forwarded.push("single");
          return Promise.reject(new Error("tabRpcForwarder must not run during boot start"));
        },
        enqueueMutationGroup: () => {
          forwarded.push("group");
          return Promise.reject(new Error("tabRpcForwarder must not run during boot start"));
        },
        enqueueMutationWithProjection: () => {
          forwarded.push("single_proj");
          return Promise.reject(new Error("tabRpcForwarder must not run during boot start"));
        },
        enqueueMutationGroupWithProjection: () => {
          forwarded.push("group_proj");
          return Promise.reject(new Error("tabRpcForwarder must not run during boot start"));
        },
      },
      transport: createStubTransport(),
    });

    const startPromise = engine.start();
    await preflightEntered;

    const singlePromise = engine.enqueueMutation({
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_boot_1"),
      patch: { title: "One" },
    });
    const groupPromise = engine.enqueueMutationGroup([
      { op: "object.patch", entityType: "document", entityId: asDocumentId("doc_boot_2"), patch: { title: "Two" } },
    ]);

    releasePreflight();
    const [, singleRec, groupRecs] = await Promise.all([startPromise, singlePromise, groupPromise]);
    expect(forwarded).toEqual([]);
    expect(leaderEvents).toEqual([true]);
    expect(singleRec.mutationId).toBeTruthy();
    expect(groupRecs).toHaveLength(1);
    const allMuts = await outbox.listMutations();
    expect(allMuts.find((m) => m.mutationId === "mut_orphan_boot")?.status).toBe("pending");
    expect(allMuts).toHaveLength(3);
    await engine.stop();
  });

  test("covers projection/atomic-tx/follower-forwarder, stop/abort/pageshow, multi-namespace escape export, and settlement identity bounds", async () => {
    const outbox = new MemoryOutboxStore("ns_eng_branches");
    const replica = new MemoryReplicaStore("ns_eng_branches");
    await replica.putMeta({
      ...createInitialMeta(),
      syncEpoch: "ep_br",
      lastSeq: 1,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
    });

    const forwardedOps: string[] = [];
    const elector = new ControllableLeaderElector(true);
    let atomicTxCalls = 0;
    const engine = new SyncEngine({
      namespace: "ns_eng_branches",
      outboxStore: outbox,
      replicaStore: replica,
      leaderElector: elector,
      initialOnline: false,
      localDebounceMs: 0,
      runAtomicWriteTx: async (fn) => {
        atomicTxCalls += 1;
        return fn({
          outbox,
          replica,
        });
      },
      tabRpcForwarder: {
        enqueueMutation: async (i) => {
          forwardedOps.push("single");
          const rec: OutboxMutationRecord = {
            mutationId: "fwd_s", clientId: i.clientId, clientSeq: 91, partitionKey: "doc:d",
            dependsOn: [], op: i.op, status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: i.nowIso, updatedAt: i.nowIso,
            groupId: null,
            derivedFromMutationId: null,
            sentContentSnapshot: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            conflictDetail: null,
          };
          await outbox.enqueue(rec);
          return rec;
        },
        enqueueMutationGroup: (i) => {
          forwardedOps.push("group");
          return Promise.resolve([{
            mutationId: "fwd_g", clientId: i.clientId, clientSeq: 92, partitionKey: "doc:d",
            dependsOn: [], op: i.ops[0]!, status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: i.nowIso, updatedAt: i.nowIso,
            groupId: null,
            derivedFromMutationId: null,
            sentContentSnapshot: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            conflictDetail: null,
          }]);
        },
        enqueueMutationWithProjection: (i) => {
          forwardedOps.push("single_proj");
          return Promise.resolve({
            record: {
              mutationId: "fwd_sp", clientId: i.clientId, clientSeq: 93, partitionKey: "doc:d",
              dependsOn: [], op: i.op, status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: i.nowIso, updatedAt: i.nowIso,
              groupId: null,
              derivedFromMutationId: null,
              sentContentSnapshot: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              conflictDetail: null,
            },
            appliedEntities: [],
            deletedEntities: [],
          });
        },
        enqueueMutationGroupWithProjection: (i) => {
          forwardedOps.push("group_proj");
          return Promise.resolve({
            records: [{
              mutationId: "fwd_gp", clientId: i.clientId, clientSeq: 94, partitionKey: "doc:d",
              dependsOn: [], op: i.ops[0]!, status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: i.nowIso, updatedAt: i.nowIso,
              groupId: null,
              derivedFromMutationId: null,
              sentContentSnapshot: null,
              lastErrorCode: null,
              lastErrorMessage: null,
              conflictDetail: null,
            }],
            appliedEntities: [],
            deletedEntities: [],
          });
        },
      },
      persistedNamespaces: () => Promise.resolve([
        { namespace: "ns_eng_branches", outboxStore: outbox, replicaStore: replica },
        { namespace: "ns_other_escape", outboxStore: new MemoryOutboxStore("ns_other_escape"), replicaStore: new MemoryReplicaStore("ns_other_escape") },
      ]),
      transport: createStubTransport(),
    });

    // Calling resumeAfterPageShow before start is a no-op; concurrent start() shares one promise.
    engine.resumeAfterPageShow();
    await Promise.all([engine.start(), engine.start()]);

    const deltaEvents: Array<{ readonly upserts: number; readonly deletes: number }> = [];
    const unsubscribeDelta = engine.subscribeReplicaDelta((delta) => {
      deltaEvents.push({ upserts: delta.upserts.length, deletes: delta.deletes.length });
    });

    const docProjId = asDocumentId("doc_proj_br");
    const taskProjId = asTaskId("tsk_proj_br");
    // Empty projection + metaUpdate-only projection + puts-only + deletes-only
    const emptyProj = await engine.enqueueMutationWithProjection({
      op: { op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "E" } },
      projection: { puts: [], deletes: [] },
    });
    expect(emptyProj.appliedEntities).toEqual([]);
    const metaOnly = await engine.enqueueMutationWithProjection({
      op: { op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "M" } },
      projection: { metaUpdate: { lastPushAt: 42 } },
    });
    expect(metaOnly.record.mutationId).toBeTruthy();
    const withProj = await engine.enqueueMutationWithProjection({
      op: { op: "object.patch", entityType: "document", entityId: docProjId, patch: { title: "P" } },
      projection: {
        puts: [{
          key: `document:${docProjId}`, entityType: "document", entityId: docProjId, spaceId: SPC_ID,
          scopeRootType: "document", scopeRootId: docProjId, syncSeq: 0, version: 1,
          updatedAt: "2026-12-20T00:00:00.000Z", data: { id: docProjId, title: "P" },
        }],
      },
    });
    expect(withProj.appliedEntities).toHaveLength(1);
    const beforeInvalid = atomicTxCalls;
    for (const invalid of [
      { ops: [] },
      { ops: [{ op: "outline.batch" as const, entityId: docProjId, operations: [] }], groupId: "atomic" },
    ]) {
      const err = await engine.enqueueMutationGroupWithProjection({
        ...invalid, atomicity: "outline_sequence", projection: { deletes: [{ entityType: "document", entityId: docProjId }] },
      }).then(() => null, (reason: unknown) => reason);
      expect(err).toBeInstanceOf(Error);
      expect(atomicTxCalls).toBe(beforeInvalid);
      expect(await replica.getEntity("document", docProjId)).not.toBeNull();
    }
    const emptyGrp = await engine.enqueueMutationGroupWithProjection({ ops: [] });
    expect(emptyGrp.records).toEqual([]);
    const grpProjOnly = await engine.enqueueMutationGroupWithProjection({
      ops: [],
      projection: { metaUpdate: { lastPullAt: 55 } },
    });
    expect(grpProjOnly.records).toEqual([]);
    const withGrp = await engine.enqueueMutationGroupWithProjection({
      ops: [{ op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "G" } }],
      atomicity: "independent",
      projection: { deletes: [{ entityType: "document", entityId: docProjId }] },
    });
    expect(withGrp.deletedEntities).toHaveLength(1);
    expect(deltaEvents.some((e) => e.upserts === 1 && e.deletes === 0)).toBe(true);
    expect(deltaEvents.some((e) => e.upserts === 0 && e.deletes === 1)).toBe(true);
    expect(atomicTxCalls).toBe(5);
    unsubscribeDelta();

    // Outbox identity mismatch returns unknown instead of relabeling queued mutation.
    expect(
      await engine.getMutationSettlement({
        entityType: "document",
        entityId: taskProjId,
        mutationId: withGrp.records[0]!.mutationId,
      }),
    ).toMatchObject({ status: "unknown" });
    expect(
      await engine.getMutationSettlement({
        entityType: "task",
        entityId: asTaskId("tsk_wrong_id"),
        mutationId: withGrp.records[0]!.mutationId,
      }),
    ).toMatchObject({ status: "unknown" });

    // Exercise appliedObservations 512 cap, merged/redirected version rules, and online syncNow path.
    const capReplica = new MemoryReplicaStore("ns_eng_cap512");
    const capOutbox = new MemoryOutboxStore("ns_eng_cap512");
    await capReplica.putMeta({
      ...createInitialMeta(),
      syncEpoch: "ep_cap",
      lastSeq: 1,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      lastChecksumAt: 999_999,
    });
    const capEngine = new SyncEngine({
      namespace: "ns_eng_cap512",
      outboxStore: capOutbox,
      replicaStore: capReplica,
      initialOnline: false,
      localDebounceMs: 0,
      checksumCooldownMs: 999_999,
      now: () => 50_000,
      transport: createStubTransport({
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "ep_cap",
            serverCurrentSeq: 2,
            results: req.mutations.map((m) => {
              if (m.mutationId === "cap_merged") {
                return { mutationId: m.mutationId, status: "merged" as const, newVersion: 77 };
              }
              if (m.mutationId === "cap_redir") {
                return { mutationId: m.mutationId, status: "redirected" as const, entityType: "document" as const, entityId: "doc_cap_r", canonicalEntityId: "doc_cap_srv", newVersion: 88 };
              }
              return { mutationId: m.mutationId, status: "applied" as const, newVersion: 5 };
            }),
          }),
      }),
    });
    await capEngine.start();
    for (let i = 0; i < 513; i += 1) {
      await capOutbox.enqueue({
        mutationId: `cap_${i}`, clientId: "c1", clientSeq: i + 1, partitionKey: `tsk:cap_${i}`, dependsOn: [],
        op: { op: "object.patch", entityType: "task", entityId: asTaskId(`tsk_cap_${i}`), patch: { title: "c" } },
        status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
    }
    await capOutbox.enqueue({
      mutationId: "cap_merged", clientId: "c1", clientSeq: 600, partitionKey: "tsk:cm", dependsOn: [],
      op: { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_cm"), patch: { title: "m" } },
      status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await capOutbox.enqueue({
      // The tier-3 create must not settle before the 513 tier-4 patches evict the oldest observation.
      mutationId: "cap_redir", clientId: "c1", clientSeq: 601, partitionKey: "doc:r", dependsOn: ["cap_merged"],
      op: { op: "object.upsert", entityType: "document", entityId: asDocumentId("doc_cap_r"), payload: { spaceId: SPC_ID, kind: "article", dailyDate: "2026-12-20", title: "R", contentMarkdown: "r" } },
      status: "pending", retryCount: 0, nextRetryAt: 0, createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    capEngine.setOnline(true);
    await capEngine.syncNow();
    expect(capEngine.getSettledMutationVersion("cap_0")).toBeUndefined();
    expect(capEngine.getSettledMutationVersion("cap_merged")).toBe(77);
    expect(capEngine.getSettledMutationVersion("cap_redir")).toBeUndefined();
    expect(await capEngine.getMutationSettlement({ entityType: "document", entityId: "doc_cap_r", mutationId: "cap_redir" }))
      .toMatchObject({ status: "applied", outcome: "redirected", canonicalEntityId: "doc_cap_srv" });
    expect(await capOutbox.listMutations()).toHaveLength(0);
    expect(capEngine.getSettledMutationVersion("cap_512")).toBe(5);
    await capEngine.stop();

    // Exercise localDebounceMs <= 0 immediate flush + non-string contentMarkdown fallback.
    let immediateFlushes = 0;
    const { ctx: flushCtx, replica: flushReplica, outbox: flushOutbox, timers: flushTimers } = makeEngineCtx({
      localDebounceMs: 0,
    });
    const origFlush = flushCtx.flushLocalDraftsNow.bind(flushCtx);
    flushCtx.flushLocalDraftsNow = () => {
      immediateFlushes += 1;
      return origFlush();
    };
    const badMdDoc = asDocumentId("doc_bad_md_sha");
    await flushReplica.applyEntriesMonotonic([{
      key: `document:${badMdDoc}`, entityType: "document", entityId: badMdDoc, spaceId: SPC_ID,
      scopeRootType: "document", scopeRootId: badMdDoc, syncSeq: 1, version: 1,
      updatedAt: "2026-12-20T00:00:00.000Z", data: { id: badMdDoc, contentMarkdown: 123 },
    }]);
    const localDrafts = new Map<DocumentId, PendingDraftEntry>();
    bufferLocalDraftContent(flushCtx, localDrafts, flushTimers, {
      documentId: badMdDoc, baseVersion: 1, contentMarkdown: "now",
    });
    expect(immediateFlushes).toBe(1);
    await drainLocalDraftsToOutbox(flushCtx, localDrafts, flushTimers);
    expect(await flushOutbox.listMutations()).toHaveLength(1);
    // Re-running with empty pendingLocalDrafts is a safe no-op.
    await drainLocalDraftsToOutbox(flushCtx, localDrafts, flushTimers);

    // Invalid groupId / independent+groupId rejected before write
    let rejectedBadGroup = false;
    try {
      await engine.enqueueMutationGroupWithProjection({
        ops: [{ op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "X" } }],
        atomicity: "independent",
        groupId: "grp_nope",
      });
    } catch {
      rejectedBadGroup = true;
    }
    expect(rejectedBadGroup).toBe(true);

    // Follower forwarding paths across all 4 enqueue methods
    elector.emitLeader(false);
    await engine.enqueueMutation({ op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "f1" } });
    await engine.enqueueMutationGroup([{ op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "f2" } }]);
    await engine.enqueueMutationWithProjection({
      op: { op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "f3" } },
    });
    await engine.enqueueMutationGroupWithProjection({ ops: [{ op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "f4" } }], atomicity: "atomic" });
    expect(forwardedOps).toEqual(["single", "group", "single_proj", "group_proj"]);

    // Escape bundle export deduplicates active namespace and includes inactive persisted namespace.
    const bundles = await engine.exportAllNamespaceEscapeBundles();
    expect(bundles).toHaveLength(2);

    // Settlement identity checks: wrong entityType/entityId cannot borrow queued or dead-letter rows.
    await outbox.putDeadLetter({
      mutationId: "dl_identity_1", clientId: "c1", clientSeq: 99, partitionKey: "tsk:a", dependsOn: [],
      op: { op: "object.patch", entityType: "task", entityId: taskProjId, patch: { title: "dead" } },
      errorCode: "FORBIDDEN", errorMessage: "no", failedAt: "2026-12-20T00:00:00.000Z", retryable: false,
      groupId: null,
      derivedFromMutationId: null,
    });
    expect(await engine.getMutationSettlement({ entityType: "task", entityId: taskProjId, mutationId: "dl_identity_1" })).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });
    expect(await engine.getMutationSettlement({ entityType: "document", entityId: taskProjId, mutationId: "dl_identity_1" })).toMatchObject({ status: "unknown" });
    expect(await engine.getMutationSettlement({ entityType: "task", entityId: asTaskId("tsk_other"), mutationId: "dl_identity_1" })).toMatchObject({ status: "unknown" });

    // No-op discards do not fabricate terminal observations; real dead-letter discard records exact identity.
    await engine.discardDeadLetter("dl_missing");
    expect(engine.wasMutationDiscarded("dl_missing")).toBe(false);
    await engine.discardDeadLetter("dl_identity_1");
    expect(engine.wasMutationDiscarded("dl_identity_1")).toBe(true);
    expect(await engine.getMutationSettlement({ entityType: "task", entityId: taskProjId, mutationId: "dl_identity_1" })).toMatchObject({ status: "discarded", reason: "explicit_discard" });

    // abortInFlightSync + resumeAfterPageShow + stop({ discardLocalDrafts: true, skipStateRefresh: true })
    await engine.abortInFlightSync(10);
    engine.resumeAfterPageShow();
    engine.enqueueDraftContent({ documentId: docProjId, baseVersion: 1, contentMarkdown: "unsaved" });
    await engine.stop({ discardLocalDrafts: true, skipStateRefresh: true });
    await engine.stop({ skipStateRefresh: true });
  });

  test("followUpMutationId rebases expectedVersion and projection atomically inside serializeOutboxOp when prior push settles during lock contention", async () => {
    const docId = asDocumentId("doc_followup_toctou");
    const otherDocId = asDocumentId("doc_followup_other");
    const replica = new MemoryReplicaStore("ns_followup_toctou");
    const outbox = new MemoryOutboxStore("ns_followup_toctou");
    await replica.putMeta({
      key: "primary",
      syncEpoch: "epoch_1",
      lastSeq: 1,
      scopeHash: "scope_1",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    await replica.applyEntriesMonotonic([
      {
        key: `document:${docId}`,
        entityType: "document",
        entityId: docId,
        spaceId: SPC_ID,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 1,
        version: 2,
        updatedAt: "2026-12-20T00:00:00.000Z",
        data: { id: docId, version: 2, properties: { stage: "done" } },
      },
    ]);

    const pushStartedDeferred = { resolve: () => {} };
    const pushStarted = new Promise<void>((resolve) => {
      pushStartedDeferred.resolve = resolve;
    });
    const pushGateDeferred = { resolve: () => {} };
    const pushGate = new Promise<void>((resolve) => {
      pushGateDeferred.resolve = resolve;
    });
    let pushCount = 0;
    const pushedExpectedVersions: Array<number | undefined> = [];

    const engine = new SyncEngine({
      namespace: "ns_followup_toctou",
      clientId: "cli_followup_toctou",
      replicaStore: replica,
      outboxStore: outbox,
      leaderElector: new ControllableLeaderElector(true),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      transport: {
        whoami: () => Promise.reject(new Error("unused")),
        pull: () =>
          Promise.resolve({
            protocolVersion: 4,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "epoch_1",
            scopeHash: "scope_1",
            serverCurrentSeq: 2,
            bootstrapStartSeq: null,
            nextCursor: null,
            appliedSeq: 2,
            entries: [],
            hasMore: false,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: async (req) => {
          pushCount += 1;
          const mut = req.mutations[0]!;
          if (mut.op.op === "object.patch") {
            pushedExpectedVersions.push(mut.op.expectedVersion);
          }
          if (pushCount === 1) {
            pushStartedDeferred.resolve();
            await pushGate;
            return {
              protocolVersion: 4,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              syncEpoch: "epoch_1",
              serverCurrentSeq: 2,
              results: [
                {
                  mutationId: mut.mutationId,
                  status: "applied",
                  entityType: "document",
                  entityId: docId,
                  newVersion: 3,
                  syncSeq: 2,
                  entity: { id: docId, version: 3, properties: { stage: "done", budget: 4200 } },
                },
              ],
            };
          }
          return {
            protocolVersion: 4,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 3,
            results: [
              {
                mutationId: mut.mutationId,
                status: "applied",
                entityType: "document",
                entityId: docId,
                newVersion: 4,
                syncSeq: 3,
                entity: {
                  id: docId,
                  version: 4,
                  properties: { stage: "done", budget: 4200, approved: true },
                },
              },
            ],
          };
        },
        checksums: () => Promise.reject(new Error("unused")),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
    });

    await engine.start();
    try {
      const { record: mut2 } = await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          expectedVersion: 2,
          patch: { propertiesPatch: { stage: "done", budget: 4200 } },
        },
      });
      await pushStarted;

      // Wrap replica.applyEntriesMonotonic so mut3 enters enqueueMutationWithProjection while
      // settlePushBatch holds serializeOutboxOp (the exact TOCTOU window where mut2 has not
      // settled yet when caller inspects it, but settles before mut3 acquires serializeOutboxOp).
      const origApply = replica.applyEntriesMonotonic.bind(replica);
      let mut3Promise: ReturnType<typeof engine.enqueueMutationWithProjection> | null = null;
      replica.applyEntriesMonotonic = async (...args) => {
        const res = await origApply(...args);
        if (!mut3Promise) {
          mut3Promise = engine.enqueueMutationWithProjection({
            followUpMutationId: mut2.mutationId,
            op: {
              op: "object.patch",
              entityType: "document",
              entityId: docId,
              expectedVersion: 2,
              patch: { propertiesPatch: { stage: "done", budget: 4200, approved: true } },
            },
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
                  version: 2,
                  updatedAt: "2026-12-20T00:00:01.000Z",
                  data: {
                    id: docId,
                    version: 2,
                    properties: { stage: "done", budget: 4200, approved: true },
                  },
                },
              ],
            },
          });
        }
        return res;
      };

      pushGateDeferred.resolve();
      await engine.syncNow();
      expect(mut3Promise).not.toBeNull();
      const mut3 = await mut3Promise!;
      expect(mut3.record.op.op).toBe("object.patch");
      if (mut3.record.op.op === "object.patch") {
        expect(mut3.record.op.expectedVersion).toBe(3);
      }
      expect(pushCount).toBe(2);
      expect(pushedExpectedVersions).toEqual([2, 3]);
      const projectedDoc = await replica.getEntity<{ readonly version: number; readonly properties: Record<string, unknown> }>("document", docId);
      expect(projectedDoc?.version).toBe(4);
      expect(projectedDoc?.data.version).toBe(4);
      expect(projectedDoc?.data.properties).toEqual({ stage: "done", budget: 4200, approved: true });

      // Negative controls: wrong entity cannot borrow mut2's settled version, and unknown followUpId stays unchanged.
      const wrongEntity = await engine.enqueueMutationWithProjection({
        followUpMutationId: mut2.mutationId,
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: otherDocId,
          expectedVersion: 1,
          patch: { title: "Other" },
        },
      });
      if (wrongEntity.record.op.op === "object.patch") {
        expect(wrongEntity.record.op.expectedVersion).toBe(1);
      }
      const unknownFollowUp = await engine.enqueueMutationWithProjection({
        followUpMutationId: "mut_unknown_id",
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          expectedVersion: 2,
          patch: { title: "Stale" },
        },
      });
      if (unknownFollowUp.record.op.op === "object.patch") {
        expect(unknownFollowUp.record.op.expectedVersion).toBe(2);
      }
    } finally {
      await engine.stop();
    }
  });

  test("rebaseFollowUpEnqueueInput atomically advances expectedVersion and matching projection puts while leaving non-matching puts and no-op cases untouched", () => {
    const docId = asDocumentId("doc_rebase_unit");
    const otherDocId = asDocumentId("doc_rebase_other");
    const taskId = asTaskId("tsk_rebase_other");
    const settledLookup = (entityType: string, entityId: string, mutationId: string) =>
      entityType === "document" && entityId === docId && mutationId === "mut_settled_v5"
        ? 5
        : undefined;

    const basePatchInput = {
      followUpMutationId: "mut_settled_v5",
      op: {
        op: "object.patch" as const,
        entityType: "document" as const,
        entityId: docId,
        expectedVersion: 3,
        patch: { title: "Rebased" },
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
            updatedAt: "2026-12-20T00:00:00.000Z",
            data: { id: docId, version: 3, title: "Rebased" },
          },
          {
            key: `document:${docId}:already_fresh`,
            entityType: "document" as const,
            entityId: docId,
            spaceId: SPC_ID,
            scopeRootType: "document" as const,
            scopeRootId: docId,
            syncSeq: 0,
            version: 5,
            updatedAt: "2026-12-20T00:00:00.000Z",
            data: { id: docId, version: 5, title: "Fresh" },
          },
          {
            key: `document:${docId}:non_record_data`,
            entityType: "document" as const,
            entityId: docId,
            spaceId: SPC_ID,
            scopeRootType: "document" as const,
            scopeRootId: docId,
            syncSeq: 0,
            version: 4,
            updatedAt: "2026-12-20T00:00:00.000Z",
            data: "raw-non-record",
          },
          {
            key: `document:${otherDocId}`,
            entityType: "document" as const,
            entityId: otherDocId,
            spaceId: SPC_ID,
            scopeRootType: "document" as const,
            scopeRootId: otherDocId,
            syncSeq: 0,
            version: 2,
            updatedAt: "2026-12-20T00:00:00.000Z",
            data: { id: otherDocId, version: 2 },
          },
          {
            key: `task:${taskId}`,
            entityType: "task" as const,
            entityId: taskId,
            spaceId: SPC_ID,
            scopeRootType: "task" as const,
            scopeRootId: taskId,
            syncSeq: 0,
            version: 2,
            updatedAt: "2026-12-20T00:00:00.000Z",
            data: { id: taskId, version: 2 },
          },
        ],
      },
    };

    const rebased = rebaseFollowUpEnqueueInput(basePatchInput, settledLookup);
    expect(rebased.op.op).toBe("object.patch");
    if (rebased.op.op === "object.patch") {
      expect(rebased.op.expectedVersion).toBe(5);
    }
    const puts = rebased.projection?.puts ?? [];
    expect(puts[0]?.version).toBe(5);
    expect((puts[0]?.data as { readonly version: number }).version).toBe(5);
    expect(puts[1]).toBe(basePatchInput.projection.puts[1]);
    expect(puts[2]?.version).toBe(5);
    expect(puts[2]?.data).toBe("raw-non-record");
    expect(puts[3]).toBe(basePatchInput.projection.puts[3]);
    expect(puts[4]).toBe(basePatchInput.projection.puts[4]);

    // No projection puts -> rebases op only without synthesizing projection.
    const noProj = rebaseFollowUpEnqueueInput(
      { followUpMutationId: "mut_settled_v5", op: basePatchInput.op },
      settledLookup,
    );
    expect(noProj.projection).toBeUndefined();
    if (noProj.op.op === "object.patch") {
      expect(noProj.op.expectedVersion).toBe(5);
    }

    // Empty projection puts -> keeps projection reference while rebasing op.
    const emptyPutsInput = {
      followUpMutationId: "mut_settled_v5",
      op: basePatchInput.op,
      projection: { puts: [] },
    };
    const emptyPutsRes = rebaseFollowUpEnqueueInput(emptyPutsInput, settledLookup);
    expect(emptyPutsRes.projection).toBe(emptyPutsInput.projection);

    // No-op paths preserve input reference identically.
    const noFollowUp = { op: basePatchInput.op };
    expect(rebaseFollowUpEnqueueInput(noFollowUp, settledLookup)).toBe(noFollowUp);

    const noExpectedVersion = {
      followUpMutationId: "mut_settled_v5",
      op: {
        op: "object.patch" as const,
        entityType: "document" as const,
        entityId: docId,
        patch: { title: "NoVersion" },
      },
    };
    expect(rebaseFollowUpEnqueueInput(noExpectedVersion, settledLookup)).toBe(noExpectedVersion);

    const equalVersion = {
      followUpMutationId: "mut_settled_v5",
      op: { ...basePatchInput.op, expectedVersion: 5 },
    };
    expect(rebaseFollowUpEnqueueInput(equalVersion, settledLookup)).toBe(equalVersion);

    const higherVersion = {
      followUpMutationId: "mut_settled_v5",
      op: { ...basePatchInput.op, expectedVersion: 6 },
    };
    expect(rebaseFollowUpEnqueueInput(higherVersion, settledLookup)).toBe(higherVersion);

    const nonPatchOp = {
      followUpMutationId: "mut_settled_v5",
      op: {
        op: "object.lifecycle" as const,
        entityType: "document" as const,
        entityId: docId,
        transition: "trash" as const,
      },
    };
    expect(rebaseFollowUpEnqueueInput(nonPatchOp, settledLookup)).toBe(nonPatchOp);
  });

  test("follower enqueueMutationWithProjection forwards followUpMutationId to tabRpcForwarder", async () => {
    const outbox = new MemoryOutboxStore("ns_follower_followup");
    const replica = new MemoryReplicaStore("ns_follower_followup");
    await replica.putMeta(createReadyMeta());
    const docId = asDocumentId("doc_follower_followup");
    const forwardedFollowUpIds: Array<string | null | undefined> = [];
    const forwarder: SyncTabRpcForwarder = {
      enqueueMutation: () => Promise.reject(new Error("unused")),
      enqueueMutationGroup: () => Promise.reject(new Error("unused")),
      enqueueMutationGroupWithProjection: () => Promise.reject(new Error("unused")),
      enqueueMutationWithProjection: (input) => {
        forwardedFollowUpIds.push(input.followUpMutationId);
        return Promise.resolve({
          record: {
            mutationId: "mut_forwarded_followup",
            clientId: input.clientId,
            clientSeq: 1,
            partitionKey: `doc:${docId}`,
            groupId: null,
            dependsOn: [],
            derivedFromMutationId: null,
            op: input.op,
            sentContentSnapshot: null,
            status: "pending",
            retryCount: 0,
            nextRetryAt: 0,
            lastErrorCode: null,
            lastErrorMessage: null,
            conflictDetail: null,
            createdAt: input.nowIso,
            updatedAt: input.nowIso,
          },
          appliedEntities: [],
          deletedEntities: [],
        });
      },
    };
    const engine = new SyncEngine({
      namespace: "ns_follower_followup",
      outboxStore: outbox,
      replicaStore: replica,
      leaderElector: new ControllableLeaderElector(false),
      tabRpcForwarder: forwarder,
      transport: createStubTransport(),
      fallbackPullIntervalMs: 0,
      initialOnline: false,
    });
    try {
      await engine.start();
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          expectedVersion: 2,
          patch: { title: "Follower follow-up" },
        },
        followUpMutationId: "mut_prev_v2",
      });
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: docId,
          expectedVersion: 2,
          patch: { title: "No follow-up" },
        },
      });
      expect(forwardedFollowUpIds).toEqual(["mut_prev_v2", undefined]);
    } finally {
      await engine.stop();
    }
  });
});
