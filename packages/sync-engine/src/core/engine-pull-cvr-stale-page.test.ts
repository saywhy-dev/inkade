import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type SyncPullRequest,
  type SyncPullResponse,
} from "@inkade/core";
import type { SyncSearchDocInput, SyncTransport } from "../types/index.ts";
import { runTwoStageBootstrap } from "./engine-bootstrap.ts";
import { applyHydratedPullBatch, hydratePullEntries } from "./engine-pull-apply.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { SyncEngine } from "./engine.ts";

/**
 * Regression coverage for DEF-02 (C-01 `syncEpoch` regression / C-02 CVR-revoked document
 * resurrected by a pre-CVR delta page that was already in flight).
 *
 * The scripted transport reproduces the exact server sequence a scope change can produce:
 * a delta page is produced at t1 against the old scope, then the CVR reconcile answers at t2
 * after the document was revoked and the epoch rotated.
 */

const WS_ID = asWorkspaceId("ws_test01");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const REVOKED_DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB1");

const SCOPE_OLD = "scope_hash_old";
const SCOPE_NEW = "scope_hash_new";
const EPOCH_OLD = "evt_epoch_old";
const EPOCH_NEW = "evt_epoch_new";

function makeRevokedDocRecord(): DocumentRecord {
  return {
    id: REVOKED_DOC,
    workspaceId: WS_ID,
    spaceId: SPC_A,
    kind: "article",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: "Revoked secret",
    icon: null,
    docStatus: null,
    slug: "revoked-secret",
    dailyDate: null,
    excerpt: "secret",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    contentMarkdown: "secret",
    contentText: "secret",
  };
}

function makePullResponse(overrides: Partial<SyncPullResponse>): SyncPullResponse {
  const base = {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_cvr",
    syncEpoch: EPOCH_OLD,
    serverCurrentSeq: 10,
    bootstrapStartSeq: null,
    scopeHash: SCOPE_OLD,
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 5,
  };
  if (overrides.rebootstrapRequired) {
    return {
      ...base,
      ...overrides,
      rebootstrapRequired: true,
      rebootstrapReason: overrides.rebootstrapReason ?? "epoch_mismatch",
    };
  }
  return {
    ...base,
    ...overrides,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

const stalePutEntry = {
  entityType: "document",
  entityId: REVOKED_DOC,
  op: "put",
  syncSeq: 5,
  spaceId: SPC_A,
  scopeRootType: "document",
  scopeRootId: REVOKED_DOC,
  data: makeRevokedDocRecord(),
} as const;

const revocationTombstone = {
  entityType: "document",
  entityId: REVOKED_DOC,
  op: "del",
  syncSeq: 6,
  spaceId: SPC_A,
  scopeRootType: "document",
  scopeRootId: REVOKED_DOC,
} as const;

function createTransport(handlers: {
  readonly delta: (req: SyncPullRequest, callIndex: number) => Promise<SyncPullResponse>;
  readonly cvr: (req: SyncPullRequest) => Promise<SyncPullResponse>;
  readonly onPull?: ((req: SyncPullRequest) => void) | undefined;
}): SyncTransport {
  let deltaCalls = 0;
  return {
    push: (req) =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: EPOCH_OLD,
        serverCurrentSeq: 10,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          canonicalEntityId: m.op.op === "prose.patch" ? m.op.documentId : m.op.entityId,
          newVersion: 1,
          syncSeq: 10,
        })),
        workspaceSchemaVersion: 1,
      }),
    pull: (req) => {
      handlers.onPull?.(req);
      if (req.mode === "cvr_reconcile") return handlers.cvr(req);
      deltaCalls += 1;
      return handlers.delta(req, deltaCalls);
    },
    checksums: (req) =>
      Promise.resolve({
        syncEpoch: req.syncEpoch,
        serverCurrentSeq: req.clientSyncSeq,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: (sha256, index, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: index + 1,
        complete: index + 1 === totalChunks,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: (entityType, entityId) =>
      Promise.reject(new Error(`Unexpected oversized entity ${entityType}:${entityId}`)),
    uploadAttachment: (input) =>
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
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      }),
  };
}

async function seedReadyReplica(
  replica: MemoryReplicaStore,
  syncEpoch = EPOCH_NEW,
): Promise<void> {
  await replica.putMeta({
    key: "primary",
    syncEpoch,
    lastSeq: 5,
    scopeHash: SCOPE_OLD,
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: 0,
    bootstrapCursor: null,
    // Keep the checksum phase inside its cooldown so the cycle under test is the pull phase only.
    lastChecksumAt: 100_000,
    lastPullAt: 1_000,
    lastPushAt: 1_000,
    serverInstanceId: "srv_cvr",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 1,
  });
}

function createEngine(replica: MemoryReplicaStore, transport: SyncTransport): SyncEngine {
  return new SyncEngine({
    namespace: "ns_cvr_stale_page",
    replicaStore: replica,
    outboxStore: new MemoryOutboxStore("ns_cvr_stale_page"),
    transport,
    now: () => 100_000,
    checksumCooldownMs: 60_000,
  });
}

describe("DEF-02 C-01/C-02: CVR reconcile vs stale pre-CVR delta page", () => {
  test("drops the pre-CVR page, keeps the rotated epoch, and starts a clean delta pull from the CVR watermark", async () => {
    const replica = new MemoryReplicaStore("ns_cvr_stale_page_clean");
    await seedReadyReplica(replica);
    const pulls: SyncPullRequest[] = [];

    const transport = createTransport({
      onPull: (req) => {
        pulls.push(req);
      },
      // The stale page: produced before the revoke, already carries the new scope hash and the
      // revoked document, but still the OLD epoch.
      delta: (_req, callIndex) =>
        callIndex === 1
          ? Promise.resolve(
              makePullResponse({
                entries: [stalePutEntry as never],
                scopeHash: SCOPE_NEW,
                syncEpoch: EPOCH_OLD,
                appliedSeq: 5,
              }),
            )
          : Promise.resolve(
              makePullResponse({
                entries: [],
                scopeHash: SCOPE_NEW,
                syncEpoch: EPOCH_NEW,
                appliedSeq: 6,
              }),
            ),
      cvr: () =>
        Promise.resolve(
          makePullResponse({
            entries: [revocationTombstone as never],
            scopeHash: SCOPE_NEW,
            syncEpoch: EPOCH_NEW,
            appliedSeq: 5,
          }),
        ),
    });

    const engine = createEngine(replica, transport);
    await engine.start();
    await engine.syncNow();

    const meta = await replica.getMeta();
    expect(meta?.syncEpoch).toBe(EPOCH_NEW);
    expect(meta?.scopeHash).toBe(SCOPE_NEW);
    expect(meta?.lastSeq).toBe(6);
    expect(await replica.getEntity("document", REVOKED_DOC)).toBeNull();

    const cvrCalls = pulls.filter((p) => p.mode === "cvr_reconcile");
    expect(cvrCalls).toHaveLength(1);
    const deltaAfterCvr = pulls.filter(
      (p) => p.mode === "delta" && p.lastSyncEpoch === EPOCH_NEW && p.lastScopeHash === SCOPE_NEW,
    );
    expect(deltaAfterCvr.length).toBeGreaterThan(0);
    // The server echoes the client watermark on CVR pages, so the clean restart resumes from it.
    expect(deltaAfterCvr[0]?.lastSyncSeq).toBe(5);
    await engine.stop();
  });

  test("never regresses the epoch or replays revoked entries when the server keeps answering stale pages", async () => {
    const replica = new MemoryReplicaStore("ns_cvr_stale_page_loop");
    await seedReadyReplica(replica);
    let deltaCalls = 0;

    const transport = createTransport({
      onPull: (req) => {
        if (req.mode === "delta") deltaCalls += 1;
      },
      // Adversarial (or badly cached) server: every delta page still carries the OLD epoch and
      // replays the revoked document with its pre-revoke sequence.
      delta: () =>
        Promise.resolve(
          makePullResponse({
            entries: [stalePutEntry as never],
            scopeHash: SCOPE_NEW,
            syncEpoch: EPOCH_OLD,
            appliedSeq: 5,
          }),
        ),
      cvr: () =>
        Promise.resolve(
          makePullResponse({
            entries: [revocationTombstone as never],
            scopeHash: SCOPE_NEW,
            syncEpoch: EPOCH_NEW,
            appliedSeq: 5,
          }),
        ),
    });

    const engine = createEngine(replica, transport);
    await engine.start();
    await engine.syncNow();

    const meta = await replica.getMeta();
    expect(meta?.syncEpoch).toBe(EPOCH_NEW);
    // Fail-closed: nothing was applied, so the durable watermark cannot advance.
    expect(meta?.lastSeq).toBe(5);
    expect(await replica.getEntity("document", REVOKED_DOC)).toBeNull();
    // Bounded restart guard: the cycle cannot spin forever on a contradictory server.
    expect(deltaCalls).toBeLessThanOrEqual(5);
    await engine.stop();
  });

  test("rejects entries at or below the durable watermark so a stale put cannot resurrect a revoked entity", async () => {
    const replica = new MemoryReplicaStore("ns_cvr_watermark_floor");
    await seedReadyReplica(replica, EPOCH_OLD);
    // Same scope and epoch: no CVR is involved, only the monotonic watermark guard protects us.
    const newerDoc = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC1");
    const transport = createTransport({
      delta: () =>
        Promise.resolve(
          makePullResponse({
            entries: [
              stalePutEntry as never,
              {
                entityType: "document",
                entityId: newerDoc,
                op: "put",
                syncSeq: 7,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: newerDoc,
                data: { ...makeRevokedDocRecord(), id: newerDoc, title: "Allowed" },
              } as never,
            ],
            scopeHash: SCOPE_OLD,
            syncEpoch: EPOCH_OLD,
            appliedSeq: 7,
          }),
        ),
      cvr: () => Promise.reject(new Error("CVR must not run without a scope change")),
    });

    const engine = createEngine(replica, transport);
    await engine.start();
    await engine.syncNow();

    expect(await replica.getEntity("document", REVOKED_DOC)).toBeNull();
    expect(await replica.getEntity("document", newerDoc)).not.toBeNull();
    await engine.stop();
  });

  test("P0-2: multi-page CVR does not commit scopeHash/lastSeq on intermediate page; re-runs full CVR after disconnect on page 2", async () => {
    const replica = new MemoryReplicaStore("ns_cvr_multipage_drop");
    await seedReadyReplica(replica, EPOCH_OLD);

    const page1Revoked = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FP1");
    const page2Revoked = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FP2");
    await replica.applyEntriesMonotonic([
      {
        key: `document:${page1Revoked}`,
        entityType: "document",
        entityId: page1Revoked,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: page1Revoked,
        syncSeq: 4,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { ...makeRevokedDocRecord(), id: page1Revoked, title: "P1 Revoked" },
      },
      {
        key: `document:${page2Revoked}`,
        entityType: "document",
        entityId: page2Revoked,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: page2Revoked,
        syncSeq: 5,
        version: 1,
        updatedAt: "2026-01-01T00:00:00.000Z",
        data: { ...makeRevokedDocRecord(), id: page2Revoked, title: "P2 Revoked" },
      },
    ]);

    let failPage2Once = true;
    const calls: string[] = [];

    const transport = createTransport({
      onPull: (req) => {
        calls.push(`${req.mode}:${req.cursor ?? "null"}:seq=${req.lastSyncSeq}:scope=${req.lastScopeHash ?? "null"}`);
      },
      delta: () =>
        Promise.resolve(
          makePullResponse({
            entries: [],
            scopeHash: SCOPE_NEW,
            syncEpoch: EPOCH_OLD,
            appliedSeq: 12,
          }),
        ),
      cvr: (req) => {
        if (!req.cursor) {
          return Promise.resolve(
            makePullResponse({
              entries: [
                {
                  entityType: "document",
                  entityId: page1Revoked,
                  op: "del",
                  syncSeq: 6,
                  spaceId: SPC_A,
                  scopeRootType: "document",
                  scopeRootId: page1Revoked,
                },
              ],
              scopeHash: SCOPE_NEW,
              syncEpoch: EPOCH_OLD,
              hasMore: true,
              nextCursor: "cvr_p2",
              appliedSeq: 12,
            }),
          );
        }
        if (failPage2Once) {
          failPage2Once = false;
          return Promise.reject(new Error("CVR page 2 network timeout"));
        }
        return Promise.resolve(
          makePullResponse({
            entries: [
              {
                entityType: "document",
                entityId: page2Revoked,
                op: "del",
                syncSeq: 7,
                spaceId: SPC_A,
                scopeRootType: "document",
                scopeRootId: page2Revoked,
              },
            ],
            scopeHash: SCOPE_NEW,
            syncEpoch: EPOCH_OLD,
            hasMore: false,
            nextCursor: null,
            appliedSeq: 12,
          }),
        );
      },
    });

    const engine = createEngine(replica, transport);
    await engine.start();

    // Cycle 1: page 2 drops mid-CVR -> meta MUST keep SCOPE_OLD and lastSeq 5!
    await engine.syncNow();
    const midMeta = await replica.getMeta();
    expect(midMeta?.scopeHash).toBe(SCOPE_OLD);
    expect(midMeta?.lastSeq).toBe(5);
    expect(await replica.getEntity("document", page1Revoked)).toBeNull();
    expect(await replica.getEntity("document", page2Revoked)).not.toBeNull();

    // Cycle 2: reconnect triggers full CVR again and deletes page-2 revoked document!
    await engine.syncNow();
    const endMeta = await replica.getMeta();
    expect(endMeta?.scopeHash).toBe(SCOPE_NEW);
    expect(endMeta?.lastSeq).toBe(12);
    expect(await replica.getEntity("document", page2Revoked)).toBeNull();
    const cvrPage1Calls = calls.filter((c) => c.startsWith("cvr_reconcile:null:"));
    expect(cvrPage1Calls).toHaveLength(2);
    expect(cvrPage1Calls.every((c) => c.endsWith(`:scope=${SCOPE_OLD}`))).toBe(true);
    await engine.stop();
  });

  test("P0-2: CVR fails closed into selfHealReset + rebootstrap on epoch mismatch or mid-CVR scope drift", async () => {
    for (const driftMode of ["epoch_on_page1", "scope_between_pages"] as const) {
      const replica = new MemoryReplicaStore(`ns_cvr_drift_${driftMode}`);
      await seedReadyReplica(replica, EPOCH_OLD);
      await replica.applyEntriesMonotonic([stalePutEntry as never]);

      let bootstrapped = false;
      const transport = {
        ...createTransport({
          delta: () =>
            Promise.resolve(
              makePullResponse({
                entries: [],
                scopeHash: SCOPE_NEW,
                syncEpoch: driftMode === "epoch_on_page1" ? EPOCH_OLD : EPOCH_OLD,
                appliedSeq: 5,
              }),
            ),
          cvr: (req) => {
            if (driftMode === "epoch_on_page1") {
              return Promise.resolve(
                makePullResponse({
                  entries: [],
                  scopeHash: SCOPE_NEW,
                  syncEpoch: EPOCH_NEW,
                  appliedSeq: 5,
                }),
              );
            }
            if (!req.cursor) {
              return Promise.resolve(
                makePullResponse({
                  entries: [],
                  scopeHash: SCOPE_NEW,
                  syncEpoch: EPOCH_OLD,
                  hasMore: true,
                  nextCursor: "cvr_p2",
                  appliedSeq: 5,
                }),
              );
            }
            return Promise.resolve(
              makePullResponse({
                entries: [],
                scopeHash: "scope_drifted_page2",
                syncEpoch: EPOCH_OLD,
                hasMore: false,
                nextCursor: null,
                appliedSeq: 5,
              }),
            );
          },
        }),
        pull: (req: SyncPullRequest) => {
          if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
            bootstrapped = true;
            return Promise.resolve(
              makePullResponse({
                syncEpoch: driftMode === "epoch_on_page1" ? EPOCH_NEW : EPOCH_OLD,
                scopeHash: SCOPE_NEW,
                bootstrapStartSeq: 8,
                serverCurrentSeq: 8,
                appliedSeq: 8,
              }),
            );
          }
          if (req.mode === "cvr_reconcile") {
            if (driftMode === "epoch_on_page1") {
              return Promise.resolve(
                makePullResponse({
                  entries: [],
                  scopeHash: SCOPE_NEW,
                  syncEpoch: EPOCH_NEW,
                  appliedSeq: 5,
                }),
              );
            }
            if (!req.cursor) {
              return Promise.resolve(
                makePullResponse({
                  entries: [],
                  scopeHash: SCOPE_NEW,
                  syncEpoch: EPOCH_OLD,
                  hasMore: true,
                  nextCursor: "cvr_p2",
                  appliedSeq: 5,
                }),
              );
            }
            return Promise.resolve(
              makePullResponse({
                entries: [],
                scopeHash: "scope_drifted_page2",
                syncEpoch: EPOCH_OLD,
                hasMore: false,
                nextCursor: null,
                appliedSeq: 5,
              }),
            );
          }
          return Promise.resolve(
            makePullResponse({
              entries: [],
              scopeHash: SCOPE_NEW,
              syncEpoch: EPOCH_OLD,
              appliedSeq: 5,
            }),
          );
        },
      };

      const engine = createEngine(replica, transport);
      await engine.start();
      await engine.syncNow();
      expect(bootstrapped).toBe(true);
      expect(await replica.getEntity("document", REVOKED_DOC)).toBeNull();
      expect((await replica.getMeta())?.bootstrapComplete).toBe(true);
      await engine.stop();
    }
  });
});

describe("Slice 5.1b-1: engine-bootstrap and engine-pull-apply branches", () => {
  const NOW_ISO = "2026-12-20T00:00:00.000Z";
  const DOC_1 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB2");
  const DOC_2 = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB3");
  const DAILY_CANON = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB4");
  const DAILY_PLACEHOLDER = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB5");
  const NODE_1 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FB6");
  const NODE_2 = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FB7");
  const ATT_1 = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5FB8");

  function makeBootstrapCtx(
    replica: MemoryReplicaStore,
    pullFn: (req: SyncPullRequest) => Promise<SyncPullResponse>,
  ): { readonly ctx: EngineRuntimeContext; readonly blockedReasons: string[] } {
    const blockedReasons: string[] = [];
    const ctx = {
      clientId: "cli_bs",
      replicaStore: replica,
      outboxStore: new MemoryOutboxStore("ns_bs_unit"),
      transport: {
        pull: pullFn,
        getOversizeEntity: () => Promise.reject(new Error("unused")),
      },
      state: {
        phase: "idle",
        lastError: null,
        quotaDegradedLevel: 0,
      },
      now: () => 10_000,
      nowIso: () => NOW_ISO,
      callWithTimeout: <T>(fn: (signal: AbortSignal) => Promise<T>) => fn(new AbortController().signal),
      serializeOutboxOp: <T>(fn: () => Promise<T>) => fn(),
      recordDiagnostic: (_level: string, _area: string, msg: string) => {
        blockedReasons.push(msg);
        return Promise.resolve();
      },
      refreshState: () => Promise.resolve(),
      clearTimers: () => undefined,
      stopFallbackPullTimer: () => undefined,
    } as unknown as EngineRuntimeContext;
    return { ctx, blockedReasons };
  }

  test("runTwoStageBootstrap resumes hot cursor, resets on epoch/scope mismatch, blocks on too-high protocolVersion, and caps restarts", async () => {
    // 1. Hot cursor resume + mid-hot epoch mismatch triggers rebootstrap
    const replica1 = new MemoryReplicaStore("ns_bs_hot_resume");
    await replica1.putMeta({
      key: "primary",
      syncEpoch: EPOCH_OLD,
      lastSeq: 0,
      scopeHash: SCOPE_OLD,
      bootstrapComplete: false,
      bootstrapPhase: "hot",
      bootstrapStartSeq: 3,
      bootstrapCursor: "hot_cursor_2",
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    const seenCursors: Array<string | null | undefined> = [];
    let attemptNum = 0;
    const { ctx: ctx1 } = makeBootstrapCtx(replica1, (req) => {
      seenCursors.push(req.cursor);
      attemptNum += 1;
      if (attemptNum === 1) {
        return Promise.resolve(
          makePullResponse({
            syncEpoch: EPOCH_NEW,
            scopeHash: SCOPE_OLD,
            serverCurrentSeq: 5,
            bootstrapStartSeq: 5,
          }),
        );
      }
      return Promise.resolve(
        makePullResponse({
          syncEpoch: EPOCH_NEW,
          scopeHash: SCOPE_NEW,
          serverCurrentSeq: 5,
          bootstrapStartSeq: 5,
        }),
      );
    });
    expect(await runTwoStageBootstrap(ctx1, 0)).toBe(true);
    expect(seenCursors[0]).toBe("hot_cursor_2");
    expect(seenCursors[1]).toBeUndefined();

    // 2. Too-high protocolVersion during hot stage ONLY blocks bootstrap (returns false)
    const replica2 = new MemoryReplicaStore("ns_bs_hot_proto_high");
    const { ctx: ctx2 } = makeBootstrapCtx(replica2, (req) =>
      Promise.resolve(
        makePullResponse({
          protocolVersion: req.mode === "bootstrap_hot" ? 99 : SYNC_WIRE_PROTOCOL_VERSION,
        }),
      ),
    );
    expect(await runTwoStageBootstrap(ctx2, 0)).toBe(false);
    expect(ctx2.state.protocolMismatchBlocked).toBe(true);
    expect(ctx2.state.blockedReason).toBe("protocol_version_mismatch");

    // 2b. Idle phase carrying stale syncEpoch/scopeHash must NOT trigger a hot epoch/scope mismatch reset
    const replicaIdle = new MemoryReplicaStore("ns_bs_idle_stale_meta");
    await replicaIdle.putMeta({
      key: "primary",
      syncEpoch: "stale_epoch",
      lastSeq: 0,
      scopeHash: "stale_scope",
      bootstrapComplete: false,
      bootstrapPhase: "idle",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    let idlePullCalls = 0;
    const { ctx: ctxIdle } = makeBootstrapCtx(replicaIdle, () => {
      idlePullCalls += 1;
      return Promise.resolve(
        makePullResponse({
          syncEpoch: "fresh_epoch",
          scopeHash: "fresh_scope",
          serverCurrentSeq: 3,
          bootstrapStartSeq: 3,
        }),
      );
    });
    expect(await runTwoStageBootstrap(ctxIdle, 0)).toBe(true);
    expect(idlePullCalls).toBe(2);

    // 2c. Matching epoch resets only when mismatched (hot stage with exact epoch proceeds once)
    expect(attemptNum).toBe(3);

    // 3. Too-high protocolVersion during full stage blocks bootstrap (returns false)
    const replica3 = new MemoryReplicaStore("ns_bs_full_proto_high");
    const { ctx: ctx3 } = makeBootstrapCtx(replica3, (req) =>
      Promise.resolve(
        makePullResponse({
          protocolVersion: req.mode === "bootstrap_full" ? 99 : SYNC_WIRE_PROTOCOL_VERSION,
          serverCurrentSeq: 4,
          bootstrapStartSeq: 4,
        }),
      ),
    );
    expect(await runTwoStageBootstrap(ctx3, 0)).toBe(false);
    expect(ctx3.state.protocolMismatchBlocked).toBe(true);
    expect(ctx3.state.blockedReason).toBe("protocol_version_mismatch");

    // 4. Restart cap allows attempt === MAX_BOOTSTRAP_RESTARTS (2) and throws on MAX_BOOTSTRAP_RESTARTS + 1 (3)
    const replica4 = new MemoryReplicaStore("ns_bs_cap");
    let capCalls = 0;
    const { ctx: ctx4 } = makeBootstrapCtx(replica4, () => {
      capCalls += 1;
      return Promise.resolve(makePullResponse({ entityTypeManifestHash: "bad_hash" }));
    });
    let capErr: unknown = null;
    try {
      await runTwoStageBootstrap(ctx4, 2);
    } catch (err) {
      capErr = err;
    }
    expect(capErr).toBeInstanceOf(Error);
    expect((capErr as Error).message).toContain("Exceeded maximum bootstrap restart attempts");
    expect(capCalls).toBe(1);
  });

  test("hydratePullEntries and applyHydratedPullBatch cover stale deletes, oversize doc sha256, outline aggregation, daily placeholders, confirmedBaselines, and attachment callback", async () => {
    const replica = new MemoryReplicaStore("ns_pull_apply_ext");
    const searchUpserts: SyncSearchDocInput[] = [];
    const searchDeletes: string[] = [];
    const readyAtts: string[] = [];
    const oversizeDocPayload = {
      ...makeRevokedDocRecord(),
      id: DOC_1,
      title: "Oversize Doc",
      contentMarkdown: "# Big Body",
      spaceId: SPC_A,
      version: 3,
      updatedAt: NOW_ISO,
    };
    const oversizeSerialized = JSON.stringify(oversizeDocPayload);
    const oversizeJsonSha = sha256Hex(oversizeSerialized);

    // Seed newer doc, hidden outline doc, live outline doc, optimistic daily placeholder + node
    await replica.applyEntriesMonotonic([
      {
        key: `document:${DOC_2}`,
        entityType: "document",
        entityId: DOC_2,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_2,
        syncSeq: 10,
        version: 2,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: DOC_2, kind: "outline", title: "Live Outline" },
      },
      {
        key: `document:${DAILY_PLACEHOLDER}`,
        entityType: "document",
        entityId: DAILY_PLACEHOLDER,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DAILY_PLACEHOLDER,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: DAILY_PLACEHOLDER, kind: "outline", dailyDate: "2026-12-20", title: "Placeholder" },
      },
      {
        key: `outline_node:${NODE_1}`,
        entityType: "outline_node",
        entityId: NODE_1,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DAILY_PLACEHOLDER,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: NODE_1, documentId: DAILY_PLACEHOLDER, contentMarkdown: "Keep bullet", contentText: "Keep bullet", orderKey: "a0", deletedAt: null },
      },
      {
        key: `outline_node:${NODE_2}`,
        entityType: "outline_node",
        entityId: NODE_2,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_2,
        syncSeq: 10,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: NODE_2, documentId: DOC_2, contentMarkdown: "Old bullet", contentText: "Old bullet", orderKey: "a0", deletedAt: null },
      },
    ]);

    const ctx = {
      clientId: "cli_pa",
      replicaStore: replica,
      outboxStore: new MemoryOutboxStore("ns_pull_apply_ext"),
      transport: {
        getOversizeEntity: () =>
          Promise.resolve({ data: oversizeDocPayload, contentSha256: oversizeJsonSha }),
      },
      searchIndex: {
        upsertDocuments: (docs: readonly SyncSearchDocInput[]) => {
          searchUpserts.push(...docs);
          return Promise.resolve();
        },
        removeDocuments: (ids: readonly string[]) => {
          searchDeletes.push(...ids);
          return Promise.resolve();
        },
        clear: () => Promise.resolve(),
      },
      onAttachmentMetaReady: (id: string) => {
        readyAtts.push(id);
      },
      state: { phase: "idle", lastError: null, quotaDegradedLevel: 0 },
      now: () => 10_000,
      nowIso: () => NOW_ISO,
      callWithTimeout: <T>(fn: (signal: AbortSignal) => Promise<T>) => fn(new AbortController().signal),
      serializeOutboxOp: <T>(fn: () => Promise<T>) => fn(),
      recordDiagnostic: () => Promise.resolve(),
      refreshState: () => Promise.resolve(),
    } as unknown as EngineRuntimeContext;

    const batch = await hydratePullEntries(ctx, [
      // Stale delete (syncSeq 5 < existing 10) must be ignored
      { entityType: "document", entityId: DOC_2, op: "del", syncSeq: 5, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DOC_2 },
      // Oversize document hashes contentMarkdown rather than JSON envelope
      {
        entityType: "document",
        entityId: DOC_1,
        op: "put",
        syncSeq: 11,
        spaceId: null,
        scopeRootType: "document",
        scopeRootId: DOC_1,
        oversize: true,
        contentSha256: oversizeJsonSha,
        byteSize: oversizeSerialized.length,
        contentUrl: `/v1/sync/entities/document/${DOC_1}`,
      },
      // Canonical daily document evicts optimistic placeholder and adopts NODE_1
      {
        entityType: "document",
        entityId: DAILY_CANON,
        op: "put",
        syncSeq: 12,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DAILY_CANON,
        data: { ...makeRevokedDocRecord(), id: DAILY_CANON, kind: "outline", dailyDate: "2026-12-20", title: "Daily" },
      },
      // Deleted outline node removes Old bullet from live outline FTS
      { entityType: "outline_node", entityId: NODE_2, op: "del", syncSeq: 13, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DOC_2 },
      // Attachment meta triggers callback
      {
        entityType: "attachment_meta",
        entityId: ATT_1,
        op: "put",
        syncSeq: 14,
        spaceId: SPC_A,
        scopeRootType: "attachment_meta",
        scopeRootId: ATT_1,
        data: { id: ATT_1 },
      },
    ]);

    expect(batch.deletes.some((d) => d.entityId === DOC_2)).toBe(false);
    expect(batch.deletes.some((d) => d.entityId === DAILY_PLACEHOLDER)).toBe(true);
    const oversizePut = batch.puts.find((p) => p.entityId === DOC_1);
    expect(oversizePut?.spaceId).toBe(SPC_A);
    expect(oversizePut?.contentSha256).toBe(sha256Hex("# Big Body"));
    const movedNode = batch.puts.find((p) => p.entityId === NODE_1);
    expect(movedNode?.scopeRootId).toBe(DAILY_CANON);

    // Seed confirmedBaselines so stale put (< slot.syncSeq) is skipped while matching delete reconciles
    await replica.putMeta({
      key: "primary",
      syncEpoch: EPOCH_OLD,
      lastSeq: 5,
      scopeHash: SCOPE_OLD,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: 10_000,
      lastPullAt: 10_000,
      lastPushAt: 10_000,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
      confirmedBaselines: {
        [`document:${DOC_1}`]: {
          kind: "present",
          entity: {
            key: `document:${DOC_1}`,
            entityType: "document",
            entityId: DOC_1,
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: DOC_1,
            syncSeq: 20,
            version: 5,
            updatedAt: NOW_ISO,
            data: oversizeDocPayload,
          },
        },
        [`document:${DAILY_PLACEHOLDER}`]: {
          kind: "present",
          entity: {
            key: `document:${DAILY_PLACEHOLDER}`,
            entityType: "document",
            entityId: DAILY_PLACEHOLDER,
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: DAILY_PLACEHOLDER,
            syncSeq: 0,
            version: 1,
            updatedAt: NOW_ISO,
            data: { ...makeRevokedDocRecord(), id: DAILY_PLACEHOLDER },
          },
        },
      },
    } as never);

    await applyHydratedPullBatch(ctx, batch);
    expect(readyAtts).toEqual([ATT_1]);
    expect(searchDeletes).toContain(DAILY_PLACEHOLDER);
    expect(searchUpserts.some((d) => d.id === DOC_1)).toBe(true);
    // Missing outline parents fallback without getEntitiesByKeys (2 parents)
    const noBatchReplica = new MemoryReplicaStore("ns_pull_no_batch");
    Object.defineProperty(noBatchReplica, "getEntitiesByKeys", { value: undefined });
    const hiddenDoc = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FB9");
    await noBatchReplica.applyEntriesMonotonic([
      {
        key: `document:${DOC_2}`,
        entityType: "document",
        entityId: DOC_2,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_2,
        syncSeq: 1,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: DOC_2, kind: "outline", title: "Parent 1" },
      },
      {
        key: `document:${hiddenDoc}`,
        entityType: "document",
        entityId: hiddenDoc,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: hiddenDoc,
        syncSeq: 1,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: hiddenDoc, kind: "outline", trashedAt: NOW_ISO, title: "Trashed Parent" },
      },
    ]);
    const twoParentBatch = await hydratePullEntries(
      { ...ctx, replicaStore: noBatchReplica },
      [
        { entityType: "outline_node", entityId: NODE_1, op: "put", syncSeq: 2, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DOC_2, data: { id: NODE_1, documentId: DOC_2, contentMarkdown: "live" } },
        { entityType: "outline_node", entityId: NODE_2, op: "put", syncSeq: 3, spaceId: SPC_A, scopeRootType: "document", scopeRootId: hiddenDoc, data: { id: NODE_2, documentId: hiddenDoc, contentMarkdown: "hidden" } },
      ],
    );
    expect(twoParentBatch.searchDeletes).toContain(hiddenDoc);
    expect(twoParentBatch.searchUpserts.some((d) => d.id === DOC_2)).toBe(true);
    expect(twoParentBatch.searchUpserts.some((d) => d.id === hiddenDoc)).toBe(false);

    // Additional engine-pull-apply branches: zero-seq delete, oversize non-doc, null/string data fallbacks,
    // empty dailyDate, same-id daily doc, duplicate-in-batch node, doc put+del in same batch, equal syncSeq baseline
    const extraReplica = new MemoryReplicaStore("ns_pull_extra");
    const extraUpserts: SyncSearchDocInput[] = [];
    const extraTaskId = "tsk_01ARZ3NDEKTSV4RRFFQ69G5FC1";
    const extraDocId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC2");
    const emptyDailyId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FC3");
    const nodeInDataOnly = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FC4");
    const nodeInPutKeys = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FC5");
    const taskOversizeSha = sha256Hex(JSON.stringify({ id: extraTaskId, contentMarkdown: "ignore" }));
    await extraReplica.applyEntriesMonotonic([
      {
        key: `document:${DOC_2}`,
        entityType: "document",
        entityId: DOC_2,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DOC_2,
        syncSeq: 10,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: DOC_2 },
      },
      {
        key: `document:${emptyDailyId}`,
        entityType: "document",
        entityId: emptyDailyId,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: emptyDailyId,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: emptyDailyId, dailyDate: "" },
      },
      {
        key: `document:${DAILY_CANON}`,
        entityType: "document",
        entityId: DAILY_CANON,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DAILY_CANON,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: DAILY_CANON, dailyDate: "2026-12-21" },
      },
      {
        key: `document:${DAILY_PLACEHOLDER}`,
        entityType: "document",
        entityId: DAILY_PLACEHOLDER,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DAILY_PLACEHOLDER,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { ...makeRevokedDocRecord(), id: DAILY_PLACEHOLDER, dailyDate: "2026-12-21" },
      },
      {
        key: `outline_node:${nodeInDataOnly}`,
        entityType: "outline_node",
        entityId: nodeInDataOnly,
        spaceId: SPC_A,
        scopeRootType: "space",
        scopeRootId: SPC_A,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: nodeInDataOnly, documentId: DAILY_PLACEHOLDER, contentMarkdown: "From data" },
      },
      {
        key: `outline_node:${nodeInPutKeys}`,
        entityType: "outline_node",
        entityId: nodeInPutKeys,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: DAILY_PLACEHOLDER,
        syncSeq: 0,
        version: 1,
        updatedAt: NOW_ISO,
        data: { id: nodeInPutKeys, documentId: DAILY_PLACEHOLDER, contentMarkdown: "Stale local" },
      },
    ]);
    const extraCtx = {
      ...ctx,
      replicaStore: extraReplica,
      transport: {
        getOversizeEntity: () =>
          Promise.resolve({ data: { id: extraTaskId, contentMarkdown: "ignore" }, contentSha256: taskOversizeSha }),
      },
      searchIndex: {
        upsertDocuments: (docs: readonly SyncSearchDocInput[]) => {
          extraUpserts.push(...docs);
          return Promise.resolve();
        },
        removeDocuments: () => Promise.resolve(),
        clear: () => Promise.resolve(),
      },
    } as unknown as EngineRuntimeContext;

    const extraBatch = await hydratePullEntries(extraCtx, [
      // syncSeq 0 delete must NOT be filtered as stale against existing syncSeq 10
      { entityType: "document", entityId: DOC_2, op: "del", syncSeq: 0, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DOC_2 },
      // Oversize non-document retains envelope contentSha256
      { entityType: "task", entityId: extraTaskId, op: "put", syncSeq: 1, spaceId: SPC_A, scopeRootType: "space", scopeRootId: SPC_A, oversize: true, contentSha256: taskOversizeSha, byteSize: 40, contentUrl: `/v1/sync/entities/task/${extraTaskId}` },
      // Put with null data exercises version=null and updatedAt=nowIso
      { entityType: "task", entityId: "tsk_null_data", op: "put", syncSeq: 2, spaceId: SPC_A, scopeRootType: "space", scopeRootId: SPC_A, data: { id: "tsk_null_data", version: "bad", updatedAt: "2025-02-02T00:00:00.000Z" } },
      // Empty dailyDate must not trigger placeholder reconciliation
      { entityType: "document", entityId: extraDocId, op: "put", syncSeq: 3, spaceId: SPC_A, scopeRootType: "document", scopeRootId: extraDocId, data: { ...makeRevokedDocRecord(), id: extraDocId, dailyDate: "", title: "Keep" } },
      // Canonical daily doc matching its own syncSeq:0 copy must NOT self-evict, while placeholder is evicted;
      // nodeInPutKeys already in puts must NOT be duplicated from placeholder reconciliation
      { entityType: "document", entityId: DAILY_CANON, op: "put", syncSeq: 4, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DAILY_CANON, data: { ...makeRevokedDocRecord(), id: DAILY_CANON, kind: "outline", dailyDate: "2026-12-21", title: "Canon" } },
      { entityType: "outline_node", entityId: nodeInPutKeys, op: "put", syncSeq: 5, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DAILY_CANON, data: { id: nodeInPutKeys, documentId: DAILY_CANON, contentMarkdown: "Fresh server" } },
      // Put followed by del in same batch strips extraDocId from searchUpserts
      { entityType: "document", entityId: extraDocId, op: "del", syncSeq: 6, spaceId: SPC_A, scopeRootType: "document", scopeRootId: extraDocId },
      // Non-outline_node entity referencing a live outline document must never leak into its FTS aggregation
      { entityType: "task", entityId: "tsk_outline_leak_guard", op: "put", syncSeq: 7, spaceId: SPC_A, scopeRootType: "document", scopeRootId: DAILY_CANON, data: { id: "tsk_outline_leak_guard", documentId: DAILY_CANON, contentMarkdown: "TaskLeakToken" } },
    ]);
    expect(extraBatch.deletes.some((d) => d.entityId === DOC_2)).toBe(true);
    expect(extraBatch.deletes.some((d) => d.entityId === emptyDailyId)).toBe(false);
    expect(extraBatch.deletes.some((d) => d.entityId === DAILY_CANON)).toBe(false);
    expect(extraBatch.deletes.some((d) => d.entityId === DAILY_PLACEHOLDER)).toBe(true);
    expect(extraBatch.puts.find((p) => p.entityId === extraTaskId)?.contentSha256).toBe(taskOversizeSha);
    expect(extraBatch.puts.find((p) => p.entityId === "tsk_null_data")?.version).toBeNull();
    expect(extraBatch.puts.find((p) => p.entityId === "tsk_null_data")?.updatedAt).toBe("2025-02-02T00:00:00.000Z");
    expect(extraBatch.puts.find((p) => p.entityId === nodeInDataOnly)?.scopeRootId).toBe(DAILY_CANON);
    expect(extraBatch.puts.filter((p) => p.entityId === nodeInPutKeys)).toHaveLength(1);
    expect(extraBatch.searchUpserts.some((d) => d.id === extraDocId)).toBe(false);
    expect(extraBatch.searchUpserts.some((d) => d.contentText.includes("TaskLeakToken"))).toBe(false);

    // Equal syncSeq confirmedBaselines entry must reconcile (not skip as stale)
    await extraReplica.putMeta({
      key: "primary",
      syncEpoch: EPOCH_OLD,
      lastSeq: 0,
      scopeHash: SCOPE_OLD,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: 10_000,
      lastPullAt: 10_000,
      lastPushAt: 10_000,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
      confirmedBaselines: {
        [`document:${DAILY_CANON}`]: {
          kind: "present",
          entity: {
            key: `document:${DAILY_CANON}`,
            entityType: "document",
            entityId: DAILY_CANON,
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: DAILY_CANON,
            syncSeq: 4,
            version: 1,
            updatedAt: NOW_ISO,
            data: { ...makeRevokedDocRecord(), id: DAILY_CANON, title: "Old" },
          },
        },
      },
    } as never);
    await applyHydratedPullBatch(extraCtx, {
      puts: [
        {
          key: `document:${DAILY_CANON}`,
          entityType: "document",
          entityId: DAILY_CANON,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: DAILY_CANON,
          syncSeq: 4,
          version: 2,
          updatedAt: NOW_ISO,
          data: { ...makeRevokedDocRecord(), id: DAILY_CANON, title: "Reconciled" },
        },
      ],
      deletes: [],
      searchUpserts: [],
      searchDeletes: [],
    });
    expect(extraUpserts.some((d) => d.id === DAILY_CANON && d.title === "Reconciled")).toBe(true);
  });
});
