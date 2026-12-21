import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type SyncPullRequest,
  type SyncPullResponse,
} from "@inkade/core";
import type { SyncTransport } from "../types/index.ts";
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
    expect(calls.filter((c) => c.startsWith("cvr_reconcile:null:"))).toHaveLength(2);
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
