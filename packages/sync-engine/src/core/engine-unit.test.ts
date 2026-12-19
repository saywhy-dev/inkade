import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asObjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  SYNC_SCHEMA_VERSION,
  type CustomEntityType,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import { SyncEngine } from "./engine.ts";
import {
  createInitialMeta,
  extractErrorCode,
  getSyncOpEntityId,
} from "./engine-helpers.ts";
import {
  bufferLocalDraftContent,
  drainLocalDraftsToOutbox,
  enqueueSingleMutationForContext,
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
          protocolVersion: SYNC_SCHEMA_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_u",
          serverCurrentSeq: 1,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: getSyncOpEntityId(m.op),
            newVersion: 1,
            syncSeq: 1,
          })),
        })),
    pull:
      overrides?.pull ??
      ((req) =>
        Promise.resolve({
          protocolVersion: SYNC_SCHEMA_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_u",
          syncEpoch: "ep_u",
          serverCurrentSeq: req.lastSyncSeq,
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
            protocolVersion: SYNC_SCHEMA_VERSION,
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
            protocolVersion: SYNC_SCHEMA_VERSION,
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
            protocolVersion: SYNC_SCHEMA_VERSION,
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
    });

    const uploaded = new Set<string>();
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
      uploaded,
    );

    expect(envs[0]?.op.op === "prose.patch" && "contentMarkdown" in envs[0].op).toBe(true);
    expect(envs[2]?.op.op === "object.upsert" && envs[2].op.entityType === "document" && "contentMarkdown" in envs[2].op.payload).toBe(true);
    expect(envs[5]?.op.op === "object.upsert" && envs[5].op.entityType === "document" && envs[5].op.payload.contentBlobSha256).toBe(overSha);
    // Dedup ensures identical oversize content chunks upload once
    const expectedChunks = Math.ceil((SYNC_OVERSIZE_ENTITY_BYTES + 1) / SYNC_BLOB_CHUNK_MAX_BYTES);
    expect(chunkUploads.filter((u) => u.startsWith(`${overSha}:`))).toHaveLength(expectedChunks);
    expect(uploaded.has(overSha)).toBe(true);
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
    expect("lastErrorCode" in (revDoc ?? {})).toBe(false);
    expect(nonInFlightTask?.status).toBe("conflict");

    // Re-mark in_flight then revert with incrementRetry + error
    await markBatchInFlight(ctx, [docUpsert]);
    await revertInFlightBatch(ctx, [docUpsert], {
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
});
