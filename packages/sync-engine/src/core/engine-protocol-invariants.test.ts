import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  type DocumentId,
  type DocumentRecord,
  type SpaceId,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type { SyncTransport } from "../types/index.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

/**
 * Regression tests for the 3 cross-stage protocol invariants discovered by
 * `.agents/skills/verify-sync-protocol/spec/SyncProtocol.tla`:
 *   1. NoBootstrapEpochSkewLeak  (epoch rotation between bootstrap_hot and bootstrap_full)
 *   2. NoBootstrapScopeSkewLeak  (scope shrink between bootstrap_hot and bootstrap_full, or mid-hot)
 *   3. NoPushMasksEpochRotation  (runPushPhase must not overwrite meta.syncEpoch on rotation)
 */

const WS_ID = asWorkspaceId("ws_fv01");
const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5GA1");
const SPC_B = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5GA2");
const DOC_E1_PHANTOM = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5GB1");
const DOC_E2_KEEP = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5GB2");
const DOC_SPC_B = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5GB3");
const DOC_GAP_TAG = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5GC1");
const DOC_GAP_DELETE = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5GC2");

const EPOCH_1 = "evt_epoch_1";
const EPOCH_2 = "evt_epoch_2";
const SCOPE_WIDE = "scope_wide";
const SCOPE_NARROW = "scope_narrow";

function makeDoc(id: DocumentId, spaceId: SpaceId, title: string): DocumentRecord {
  return {
    id,
    workspaceId: WS_ID,
    spaceId,
    kind: "article",
    visibility: "user",
    title,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    dailyDate: null,
    excerpt: title,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
    contentMarkdown: `# ${title}`,
    contentText: title,
  };
}

function makeDocPut(id: DocumentId, spaceId: SpaceId, title: string, syncSeq: number) {
  return {
    entityType: "document" as const,
    entityId: id,
    op: "put" as const,
    syncSeq,
    spaceId,
    scopeRootType: "document" as const,
    scopeRootId: id,
    data: makeDoc(id, spaceId, title),
  };
}

function makeDocDelete(id: DocumentId, syncSeq: number) {
  return {
    entityType: "document" as const,
    entityId: id,
    op: "del" as const,
    syncSeq,
    scopeRootType: "document" as const,
    scopeRootId: id,
  };
}

function createBaseTransport(handlers: {
  readonly pull: (req: SyncPullRequest) => Promise<SyncPullResponse>;
  readonly push?: ((req: SyncPushRequest) => Promise<SyncPushResponse>) | undefined;
}): SyncTransport {
  return {
    pull: handlers.pull,
    push:
      handlers.push ??
      ((req) =>
        Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: EPOCH_1,
          serverCurrentSeq: 1,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: m.op.entityId,
            newVersion: 1,
            syncSeq: 1,
          })),
        })),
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
          createdAt: "2026-12-09T00:00:00.000Z",
        },
      }),
  };
}

describe("SyncEngine protocol invariants (TLA+ verified)", () => {
  test("NoBootstrapEpochSkewLeak: restarts cleanly when syncEpoch rotates between hot and full bootstrap", async () => {
    const replica = new MemoryReplicaStore("fv-boot-epoch");
    const outbox = new MemoryOutboxStore("fv-boot-epoch");
    let serverEpoch = EPOCH_1;
    let hotCalls = 0;
    let fullCalls = 0;

    const transport = createBaseTransport({
      pull: (req) => {
        if (req.mode === "bootstrap_hot") {
          hotCalls += 1;
          const res: SyncPullResponse = {
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: SCOPE_WIDE,
            entries:
              serverEpoch === EPOCH_1
                ? [makeDocPut(DOC_E1_PHANTOM, SPC_A, "E1 Hot Phantom", 1)]
                : [makeDocPut(DOC_E2_KEEP, SPC_A, "E2 Fresh", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
          };
          // Rotate epoch right after the first hot stage completes.
          if (hotCalls === 1) {
            serverEpoch = EPOCH_2;
          }
          return Promise.resolve(res);
        }
        if (req.mode === "bootstrap_full") {
          fullCalls += 1;
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: SCOPE_WIDE,
            entries: [makeDocPut(DOC_E2_KEEP, SPC_A, "E2 Fresh", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
          });
        }
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: serverEpoch,
          serverCurrentSeq: 1,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "fv-boot-epoch",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      await engine.syncNow();
      const meta = await replica.getMeta();
      expect(meta?.bootstrapComplete).toBe(true);
      expect(meta?.syncEpoch).toBe(EPOCH_2);
      expect(hotCalls).toBe(2);
      expect(fullCalls).toBe(2);
      expect(await replica.getEntity("document", DOC_E1_PHANTOM)).toBeNull();
      expect(await replica.getEntity("document", DOC_E2_KEEP)).not.toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("NoBootstrapScopeSkewLeak: restarts cleanly when space scope shrinks between hot and full bootstrap", async () => {
    const replica = new MemoryReplicaStore("fv-boot-scope");
    const outbox = new MemoryOutboxStore("fv-boot-scope");
    let serverScope = SCOPE_WIDE;
    let hotCalls = 0;

    const transport = createBaseTransport({
      pull: (req) => {
        if (req.mode === "bootstrap_hot") {
          hotCalls += 1;
          const entries =
            serverScope === SCOPE_WIDE
              ? [
                  makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1),
                  makeDocPut(DOC_SPC_B, SPC_B, "Revoked Space Doc", 1),
                ]
              : [makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1)];
          const res: SyncPullResponse = {
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: serverScope,
            entries,
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
          };
          if (hotCalls === 1) {
            serverScope = SCOPE_NARROW;
          }
          return Promise.resolve(res);
        }
        if (req.mode === "bootstrap_full") {
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: serverScope,
            entries: [makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
          });
        }
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: EPOCH_1,
          serverCurrentSeq: 1,
          scopeHash: serverScope,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "fv-boot-scope",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      await engine.syncNow();
      const meta = await replica.getMeta();
      expect(meta?.bootstrapComplete).toBe(true);
      expect(meta?.scopeHash).toBe(SCOPE_NARROW);
      expect(hotCalls).toBe(2);
      expect(await replica.getEntity("document", DOC_SPC_B)).toBeNull();
      expect(await replica.getEntity("document", DOC_E2_KEEP)).not.toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("NoBootstrapScopeSkewLeak (mid-hot): resets when scope changes between hot bootstrap pages", async () => {
    const replica = new MemoryReplicaStore("fv-boot-hot-pages");
    const outbox = new MemoryOutboxStore("fv-boot-hot-pages");
    let hotCalls = 0;

    const transport = createBaseTransport({
      pull: (req) => {
        if (req.mode === "bootstrap_hot") {
          hotCalls += 1;
          if (hotCalls === 1) {
            return Promise.resolve({
              protocolVersion: 2,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_1",
              syncEpoch: EPOCH_1,
              serverCurrentSeq: 1,
              bootstrapStartSeq: 1,
              scopeHash: SCOPE_WIDE,
              entries: [makeDocPut(DOC_SPC_B, SPC_B, "Revoked Page 1", 1)],
              hasMore: true,
              nextCursor: "hot_page_2",
              appliedSeq: 0,
            });
          }
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: SCOPE_NARROW,
            entries: [makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
          });
        }
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: EPOCH_1,
          serverCurrentSeq: 1,
          bootstrapStartSeq: 1,
          scopeHash: SCOPE_NARROW,
          entries:
            req.mode === "bootstrap_full"
              ? [makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1)]
              : [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "fv-boot-hot-pages",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      await engine.syncNow();
      const meta = await replica.getMeta();
      expect(meta?.bootstrapComplete).toBe(true);
      expect(meta?.scopeHash).toBe(SCOPE_NARROW);
      expect(hotCalls).toBe(3);
      expect(await replica.getEntity("document", DOC_SPC_B)).toBeNull();
      expect(await replica.getEntity("document", DOC_E2_KEEP)).not.toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("NoPushMasksEpochRotation: push preserves local syncEpoch so pull triggers epoch_mismatch rebootstrap", async () => {
    const replica = new MemoryReplicaStore("fv-push-epoch");
    const outbox = new MemoryOutboxStore("fv-push-epoch");
    let serverEpoch = EPOCH_1;
    let serverSeq = 1;
    let clock = 1_700_000_000_000;
    let rebootstrapCount = 0;
    const seenDeltaEpochs: (string | undefined)[] = [];

    const transport = createBaseTransport({
      pull: (req) => {
        if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
          const entries =
            serverEpoch === EPOCH_1
              ? [makeDocPut(DOC_E1_PHANTOM, SPC_A, "E1 Phantom", 1)]
              : [makeDocPut(DOC_E2_KEEP, SPC_A, "E2 Pushed Doc", serverSeq)];
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: serverSeq,
            bootstrapStartSeq: serverSeq,
            scopeHash: SCOPE_WIDE,
            entries,
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.mode === "bootstrap_full" ? serverSeq : 0,
          });
        }
        seenDeltaEpochs.push(req.lastSyncEpoch);
        if (req.lastSyncEpoch && req.lastSyncEpoch !== serverEpoch) {
          rebootstrapCount += 1;
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: serverSeq,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            rebootstrapRequired: true,
            rebootstrapReason: "epoch_mismatch",
          });
        }
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: serverEpoch,
          serverCurrentSeq: serverSeq,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: serverSeq,
        });
      },
      push: (req) => {
        serverSeq += 1;
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverCurrentSeq: serverSeq,
          syncEpoch: serverEpoch,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: DOC_E2_KEEP,
            newVersion: 1,
            syncSeq: serverSeq,
            entity: makeDoc(DOC_E2_KEEP, SPC_A, "E2 Pushed Doc"),
          })),
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "fv-push-epoch",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      now: () => clock,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      // 1. Clean bootstrap at epoch 1 containing DOC_E1_PHANTOM.
      await engine.syncNow();
      expect((await replica.getMeta())?.syncEpoch).toBe(EPOCH_1);
      expect(await replica.getEntity("document", DOC_E1_PHANTOM)).not.toBeNull();

      // 2. Server rotates to epoch 2 (DOC_E1_PHANTOM no longer exists); client edits offline.
      serverEpoch = EPOCH_2;
      serverSeq = 1;
      clock += 10_000;
      await engine.enqueueMutation({
        kind: "document.create",
        entityId: DOC_E2_KEEP,
        input: {
          spaceId: SPC_A,
          kind: "article",
          title: "E2 Pushed Doc",
          contentMarkdown: "# E2 Pushed Doc",
        },
      });

      // 3. Next sync cycle pushes first, preserves EPOCH_1 in meta, so pull triggers epoch_mismatch!
      await engine.syncNow();
      const meta = await replica.getMeta();
      expect(rebootstrapCount).toBe(1);
      expect(seenDeltaEpochs).toContain(EPOCH_1);
      expect(meta?.syncEpoch).toBe(EPOCH_2);
      expect(meta?.bootstrapComplete).toBe(true);
      expect(await replica.getEntity("document", DOC_E1_PHANTOM)).toBeNull();
      expect(await replica.getEntity("document", DOC_E2_KEEP)).not.toBeNull();
    } finally {
      await engine.stop();
    }
  });

  test("NoPushMasksEpochRotation (interrupted pull): local epoch remains old if pull fails after push", async () => {
    const replica = new MemoryReplicaStore("fv-push-interrupted");
    const outbox = new MemoryOutboxStore("fv-push-interrupted");
    let serverEpoch = EPOCH_1;
    let serverSeq = 1;
    let failFirstDeltaAfterRotation = true;
    let rebootstrapCount = 0;

    const transport = createBaseTransport({
      pull: (req) => {
        if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
          const entries =
            serverEpoch === EPOCH_1
              ? [makeDocPut(DOC_E1_PHANTOM, SPC_A, "E1 Phantom", 1)]
              : [makeDocPut(DOC_E2_KEEP, SPC_A, "E2 Pushed Doc", serverSeq)];
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: serverSeq,
            bootstrapStartSeq: serverSeq,
            scopeHash: SCOPE_WIDE,
            entries,
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.mode === "bootstrap_full" ? serverSeq : 0,
          });
        }
        if (serverEpoch === EPOCH_2 && failFirstDeltaAfterRotation) {
          failFirstDeltaAfterRotation = false;
          return Promise.reject(new Error("Transient network drop after push"));
        }
        if (req.lastSyncEpoch && req.lastSyncEpoch !== serverEpoch) {
          rebootstrapCount += 1;
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: serverSeq,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            rebootstrapRequired: true,
            rebootstrapReason: "epoch_mismatch",
          });
        }
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: serverEpoch,
          serverCurrentSeq: serverSeq,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: serverSeq,
        });
      },
      push: (req) => {
        serverSeq += 1;
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverCurrentSeq: serverSeq,
          syncEpoch: serverEpoch,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: DOC_E2_KEEP,
            newVersion: 1,
            syncSeq: serverSeq,
            entity: makeDoc(DOC_E2_KEEP, SPC_A, "E2 Pushed Doc"),
          })),
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "fv-push-interrupted",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      await engine.syncNow();
      serverEpoch = EPOCH_2;
      serverSeq = 1;
      await engine.enqueueMutation({
        kind: "document.create",
        entityId: DOC_E2_KEEP,
        input: {
          spaceId: SPC_A,
          kind: "article",
          title: "E2 Pushed Doc",
          contentMarkdown: "# E2 Pushed Doc",
        },
      });

      // Cycle 1: push succeeds, pull fails with transient network error.
      await engine.syncNow();
      expect((await replica.getMeta())?.syncEpoch).toBe(EPOCH_1);
      expect(rebootstrapCount).toBe(0);

      // Cycle 2: pull sees preserved EPOCH_1 and triggers epoch_mismatch rebootstrap.
      await engine.syncNow();
      expect(rebootstrapCount).toBe(1);
      expect((await replica.getMeta())?.syncEpoch).toBe(EPOCH_2);
      expect(await replica.getEntity("document", DOC_E1_PHANTOM)).toBeNull();
      expect(await replica.getEntity("document", DOC_E2_KEEP)).not.toBeNull();
    } finally {
      await engine.stop();
    }
  });

  /**
   * A mutation committed after the hot snapshot but before the full snapshot has `syncSeq` greater
   * than the watermark the hot stage locked. The full snapshot omits the entity, so the only way
   * to purge the hot-stage copy is a trailing delta pull from the earlier watermark.
   */
  async function expectGapTombstoneDelivered(
    namespace: string,
    docId: DocumentId,
    gapLabel: string,
  ): Promise<void> {
    const replica = new MemoryReplicaStore(namespace);
    const outbox = new MemoryOutboxStore(namespace);
    const hotSeq = 10;
    const gapSeq = 11;
    const deltaWatermarks: number[] = [];
    let cvrCalls = 0;

    const transport = createBaseTransport({
      pull: (req) => {
        if (req.mode === "bootstrap_hot") {
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: hotSeq,
            bootstrapStartSeq: hotSeq,
            scopeHash: SCOPE_WIDE,
            entries: [makeDocPut(docId, SPC_A, `Hot stage ${gapLabel}`, hotSeq)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
          });
        }
        if (req.mode === "bootstrap_full") {
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: gapSeq,
            bootstrapStartSeq: gapSeq,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: gapSeq,
          });
        }
        if (req.mode === "cvr_reconcile") {
          cvrCalls += 1;
          return Promise.resolve({
            protocolVersion: 2,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: gapSeq,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
          });
        }
        deltaWatermarks.push(req.lastSyncSeq);
        return Promise.resolve({
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_1",
          syncEpoch: EPOCH_1,
          serverCurrentSeq: gapSeq,
          scopeHash: SCOPE_WIDE,
          entries: req.lastSyncSeq < gapSeq ? [makeDocDelete(docId, gapSeq)] : [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: gapSeq,
        });
      },
    });

    const engine = new SyncEngine({
      namespace,
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    try {
      await engine.syncNow();
      // The full stage must not advance the durable watermark past the hot-stage snapshot.
      expect(deltaWatermarks).toEqual([hotSeq]);
      expect(cvrCalls).toBe(0);
      expect((await replica.getMeta())?.lastSeq).toBe(gapSeq);
      expect(await replica.getEntity("document", docId)).toBeNull();
    } finally {
      await engine.stop();
    }
  }

  test("NoBootstrapGapTombstoneLeak: tag-scope revocation between hot and full bootstrap is purged by the trailing delta", async () => {
    await expectGapTombstoneDelivered("fv-boot-tag-gap", DOC_GAP_TAG, "tag revocation");
  });

  test("NoBootstrapGapTombstoneLeak: unrestricted document trash between hot and full bootstrap is purged by the trailing delta", async () => {
    await expectGapTombstoneDelivered("fv-boot-delete-gap", DOC_GAP_DELETE, "trash");
  });

});
