import { describe, expect, spyOn, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type DocumentRecord,
  type OpenEntityType,
  type SpaceId,
  type SyncPullRequest,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  type TaskRecord,
} from "@inkade/core";
import type { OutboxMutationRecord, SyncTransport } from "../types/index.ts";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { SyncEngine } from "./engine.ts";
import { getSyncOpContainerEntityId, UnknownSyncEntityTypeError } from "./engine-helpers.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { packPushBatch } from "./partitioner.ts";
import { applySettledEntityToReplica } from "./rebase-replica.ts";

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
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title,
    icon: null,
    docStatus: null,
    slug: title.toLowerCase().replaceAll(" ", "-"),
    dailyDate: null,
    excerpt: title,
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
    spaceId: null,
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
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: EPOCH_1,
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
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
            rebootstrapRequired: false,
            rebootstrapReason: null,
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: SCOPE_WIDE,
            entries: [makeDocPut(DOC_E2_KEEP, SPC_A, "E2 Fresh", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: serverEpoch,
          serverCurrentSeq: 1,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 1,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: serverScope,
            entries,
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          };
          if (hotCalls === 1) {
            serverScope = SCOPE_NARROW;
          }
          return Promise.resolve(res);
        }
        if (req.mode === "bootstrap_full") {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: serverScope,
            entries: [makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 1,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: EPOCH_1,
          serverCurrentSeq: 1,
          scopeHash: serverScope,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 1,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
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
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_1",
              syncEpoch: EPOCH_1,
              serverCurrentSeq: 1,
              bootstrapStartSeq: 1,
              scopeHash: SCOPE_WIDE,
              entries: [makeDocPut(DOC_SPC_B, SPC_B, "Revoked Page 1", 1)],
              hasMore: true,
              nextCursor: "hot_page_2",
              appliedSeq: 0,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            bootstrapStartSeq: 1,
            scopeHash: SCOPE_NARROW,
            entries: [makeDocPut(DOC_E2_KEEP, SPC_A, "Allowed Doc", 1)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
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
          rebootstrapRequired: false,
          rebootstrapReason: null,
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: serverSeq,
            bootstrapStartSeq: serverSeq,
            scopeHash: SCOPE_WIDE,
            entries,
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.mode === "bootstrap_full" ? serverSeq : 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        seenDeltaEpochs.push(req.lastSyncEpoch);
        if (req.lastSyncEpoch && req.lastSyncEpoch !== serverEpoch) {
          rebootstrapCount += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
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
            bootstrapStartSeq: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: serverEpoch,
          serverCurrentSeq: serverSeq,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: serverSeq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      push: (req) => {
        serverSeq += 1;
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
          workspaceSchemaVersion: 1,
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
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_E2_KEEP,
        payload: {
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: serverEpoch,
            serverCurrentSeq: serverSeq,
            bootstrapStartSeq: serverSeq,
            scopeHash: SCOPE_WIDE,
            entries,
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.mode === "bootstrap_full" ? serverSeq : 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        if (serverEpoch === EPOCH_2 && failFirstDeltaAfterRotation) {
          failFirstDeltaAfterRotation = false;
          return Promise.reject(new Error("Transient network drop after push"));
        }
        if (req.lastSyncEpoch && req.lastSyncEpoch !== serverEpoch) {
          rebootstrapCount += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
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
            bootstrapStartSeq: null,
          });
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: serverEpoch,
          serverCurrentSeq: serverSeq,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: serverSeq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        });
      },
      push: (req) => {
        serverSeq += 1;
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
          workspaceSchemaVersion: 1,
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
        op: "object.upsert",
        entityType: "document",
        entityId: DOC_E2_KEEP,
        payload: {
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: hotSeq,
            bootstrapStartSeq: hotSeq,
            scopeHash: SCOPE_WIDE,
            entries: [makeDocPut(docId, SPC_A, `Hot stage ${gapLabel}`, hotSeq)],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 0,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        if (req.mode === "bootstrap_full") {
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: gapSeq,
            bootstrapStartSeq: gapSeq,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: gapSeq,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        if (req.mode === "cvr_reconcile") {
          cvrCalls += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_1,
            serverCurrentSeq: gapSeq,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: req.lastSyncSeq,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        }
        deltaWatermarks.push(req.lastSyncSeq);
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: EPOCH_1,
          serverCurrentSeq: gapSeq,
          scopeHash: SCOPE_WIDE,
          entries: req.lastSyncSeq < gapSeq ? [makeDocDelete(docId, gapSeq)] : [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: gapSeq,
          bootstrapStartSeq: null,
          rebootstrapRequired: false,
          rebootstrapReason: null,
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

  test("P0-1: checksum repair aborts outer loop and triggers selfHealReset + rebootstrap on rebootstrapRequired or syncEpoch/scope drift without phantom wipe", async () => {
    for (const driftKind of ["rebootstrapRequired", "syncEpoch", "scopeHash"] as const) {
      const replica = new MemoryReplicaStore(`p0-1-chk-${driftKind}`);
      const outbox = new MemoryOutboxStore(`p0-1-chk-${driftKind}`);
      const docKeep = asDocumentId("doc_keep_p0_1");
      const tskDrift = asTaskId("tsk_drift_p0_1");
      const docChk = computeSyncEntityChecksum(docKeep, 10);
      const tskChk = computeSyncEntityChecksum(tskDrift, 10);
      const taskRecord: TaskRecord = {
        id: tskDrift,
        workspaceId: WS_ID,
        spaceId: SPC_A,
        projectId: null,
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: "TSK-1",
        orderKey: "a0",
        title: "Drift task",
        descriptionMarkdown: "",
        descriptionText: "",
        statusId: "wst_1" as never,
        cancelRevertStatusId: null,
        priority: "none",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: null,
        scheduledDate: null,
        scheduledSlot: null,
        scheduledStartMin: null,
        durationMin: null,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: null,
        tags: [],
        version: 1,
        completedAt: null,
        canceledAt: null,
        trashedAt: null,
        createdAt: "2026-12-09T00:00:00.000Z",
        updatedAt: "2026-12-09T00:00:00.000Z",
      };

      await replica.applyEntriesMonotonic(
        [
          {
            key: `document:${docKeep}`,
            entityType: "document",
            entityId: docKeep,
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: docKeep,
            syncSeq: 10,
            version: 1,
            updatedAt: "2026-12-09T00:00:00.000Z",
            data: makeDoc(docKeep, SPC_A, "Keep Me"),
          },
          {
            key: `task:${tskDrift}`,
            entityType: "task",
            entityId: tskDrift,
            spaceId: SPC_A,
            scopeRootType: "task",
            scopeRootId: tskDrift,
            syncSeq: 10,
            version: 1,
            updatedAt: "2026-12-09T00:00:00.000Z",
            data: taskRecord,
          },
        ],
        [],
        {
          protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
          syncEpoch: EPOCH_1,
          lastSeq: 10,
          scopeHash: SCOPE_WIDE,
          bootstrapComplete: true,
          bootstrapPhase: "ready",
          bootstrapStartSeq: 10,
          bootstrapCursor: null,
          lastChecksumAt: 0,
          lastPullAt: 1000,
          lastPushAt: 1000,
          serverInstanceId: "srv_1",
        },
      );

      const bucketPulledTypes: OpenEntityType[] = [];
      let bootstrapCalls = 0;
      let clock = 2_000_000;

      const transport: SyncTransport = {
        ...createBaseTransport({
          pull: (req) => {
            if (req.bucketFilter) {
              bucketPulledTypes.push(req.bucketFilter.entityType);
              return Promise.resolve({
                protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                workspaceSchemaVersion: 1,
                serverInstanceId: "srv_1",
                syncEpoch: driftKind === "syncEpoch" ? EPOCH_2 : EPOCH_1,
                serverCurrentSeq: 10,
                scopeHash: driftKind === "scopeHash" ? SCOPE_NARROW : SCOPE_WIDE,
                bootstrapStartSeq: null,
                ...(driftKind === "rebootstrapRequired"
                  ? { rebootstrapRequired: true as const, rebootstrapReason: "epoch_mismatch" as const }
                  : { rebootstrapRequired: false as const, rebootstrapReason: null }),
                entries: [],
                hasMore: false,
                nextCursor: null,
                appliedSeq: 10,
              });
            }
            if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
              bootstrapCalls += 1;
              clock = 3_000_000;
              return Promise.resolve({
                protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
                entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                workspaceSchemaVersion: 1,
                serverInstanceId: "srv_1",
                syncEpoch: driftKind === "scopeHash" ? EPOCH_1 : EPOCH_2,
                serverCurrentSeq: 20,
                bootstrapStartSeq: 20,
                scopeHash: driftKind === "scopeHash" ? SCOPE_NARROW : SCOPE_WIDE,
                entries:
                  req.mode === "bootstrap_full"
                    ? [makeDocPut(docKeep, SPC_A, "Keep Me", 20)]
                    : [],
                hasMore: false,
                nextCursor: null,
                appliedSeq: req.mode === "bootstrap_full" ? 20 : 0,
                rebootstrapRequired: false,
                rebootstrapReason: null,
              });
            }
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_1",
              syncEpoch: EPOCH_1,
              serverCurrentSeq: 10,
              scopeHash: SCOPE_WIDE,
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 10,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          },
        }),
        checksums: () =>
          Promise.resolve({
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 10,
            stale: false,
            buckets: [
              // Both document & task buckets diverge so outer loop would run 2 iterations if not aborted!
              { entityType: "document", bucket: docChk.bucket, count: 2, hashHiSum: 1, hashLoSum: 1 },
              { entityType: "task", bucket: tskChk.bucket, count: 2, hashHiSum: 2, hashLoSum: 2 },
            ],
          }),
      };

      const engine = new SyncEngine({
        namespace: `p0-1-chk-${driftKind}`,
        replicaStore: replica,
        outboxStore: outbox,
        transport,
        now: () => clock,
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      try {
        await engine.verifyAndRepairReplica();
        // Outer driftedByType loop MUST stop immediately after the 1st bucket triggered rebootstrap
        expect(bucketPulledTypes).toHaveLength(1);
        expect(bootstrapCalls).toBe(2);
        const meta = await replica.getMeta();
        expect(meta?.bootstrapComplete).toBe(true);
        // lastChecksumAt must NOT be overwritten by pre-bootstrap `currentNow` (2_000_000)
        expect(meta?.lastChecksumAt).toBe(3_000_000);
        expect(await replica.getEntity("document", docKeep)).not.toBeNull();
      } finally {
        await engine.stop();
      }
    }
  });

  test("P1-1: push response manifest mismatch and unknown entityType fail closed into selfHealReset + rebootstrap without settling", async () => {
    for (const mode of ["manifest_mismatch", "protocol_downgrade", "unknown_entity"] as const) {
      const replica = new MemoryReplicaStore(`p1-1-${mode}`);
      const outbox = new MemoryOutboxStore(`p1-1-${mode}`);
      const docId = asDocumentId("doc_p1_1_keep");
      let injectBadPush = true;
      let bootstrapRuns = 0;

      const transport = createBaseTransport({
        pull: (req) => {
          if (req.mode === "bootstrap_hot" || req.mode === "bootstrap_full") {
            bootstrapRuns += 1;
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_1",
              syncEpoch: EPOCH_2,
              serverCurrentSeq: 5,
              bootstrapStartSeq: 5,
              scopeHash: SCOPE_WIDE,
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 5,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          if (injectBadPush) {
            return Promise.reject(new Error("Offline during pull after bad push"));
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: EPOCH_2,
            serverCurrentSeq: 5,
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 5,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
        push: (req) => {
          const bad = injectBadPush;
          injectBadPush = false;
          return Promise.resolve({
            protocolVersion:
              bad && mode === "protocol_downgrade"
                ? SYNC_WIRE_PROTOCOL_VERSION - 1
                : SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: bad && mode === "manifest_mismatch" ? "stale_server_manifest" : ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_2,
            serverCurrentSeq: 5,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "applied" as const,
              ...(bad && mode === "unknown_entity"
                ? { entityType: "future_unknown_kind" as unknown as OpenEntityType }
                : {}),
              canonicalEntityId: getSyncOpContainerEntityId(m.op),
              newVersion: 1,
              syncSeq: 5,
            })),
            workspaceSchemaVersion: 1,
          });
        },
      });

      const engine = new SyncEngine({
        namespace: `p1-1-${mode}`,
        replicaStore: replica,
        outboxStore: outbox,
        transport,
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      const beforeMut = await engine.enqueueMutation({
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: { spaceId: SPC_A, kind: "article", title: "P1-1", contentMarkdown: "# P1-1" },
      });

      await engine.syncNow();
      if (mode === "protocol_downgrade") {
        // D5: protocol version mismatch fails closed without wiping replica or rebootstrapping.
        expect(bootstrapRuns).toBe(2);
        expect(engine.getState().protocolMismatchBlocked).toBe(true);
        expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
        expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(3);
        expect((await outbox.getMutation(beforeMut.mutationId))?.retryCount).toBe(0);
      } else {
        expect(bootstrapRuns).toBe(4);
      }
      // Bad push MUST revert the mutation back to pending rather than settling & losing it!
      expect((await outbox.getMutation(beforeMut.mutationId))?.status).toBe("pending");
      await engine.stop();
    }

    // Direct applySettledEntityToReplica check rejects unknown entityType with UnknownSyncEntityTypeError
    const directReplica = new MemoryReplicaStore("p1-1-direct");
    let directCaught: unknown = null;
    try {
      await applySettledEntityToReplica(
        directReplica,
        { op: "object.lifecycle", entityType: "task", entityId: asTaskId("tsk_unk"), transition: "delete" },
        {
          mutationId: "mut_unk",
          status: "applied",
          entityType: "future_entity_x" as unknown as OpenEntityType,
          assignedFields: { foo: "bar" },
        },
        "2026-12-09T00:00:00.000Z",
      );
    } catch (err) {
      directCaught = err;
    }
    expect(directCaught).toBeInstanceOf(UnknownSyncEntityTypeError);
  });

  test("P1-2 & P1-3: 413 halving keeps atomic group intact, dead-letter preserves groupId & derivedFromMutationId, and retryDeadLetter restores atomic group", async () => {
    const replica = new MemoryReplicaStore("p1-2-3-grp");
    const outbox = new MemoryOutboxStore("p1-2-3-grp");
    const tId1 = asTaskId("tsk_grp_a1");
    const tId2 = asTaskId("tsk_grp_a2");
    const fillerDoc = asDocumentId("doc_grp_filler");
    let trigger413Once = true;
    let rejectM1Once = true;
    const pushedBatches: string[][] = [];

    const transport = createBaseTransport({
      pull: (req) =>
        Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: EPOCH_1,
          serverCurrentSeq: 2,
          bootstrapStartSeq: 2,
          scopeHash: SCOPE_WIDE,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: req.mode === "bootstrap_full" ? 2 : 0,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        }),
      push: (req) => {
        pushedBatches.push(req.mutations.map((m) => `${m.mutationId}:${m.groupId ?? ""}`));
        if (trigger413Once && req.mutations.length >= 2) {
          trigger413Once = false;
          return Promise.reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: EPOCH_1,
          serverCurrentSeq: 3,
          results: req.mutations.map((m) => {
            const primaryId = getSyncOpContainerEntityId(m.op);
            if (rejectM1Once && primaryId === tId1) {
              rejectM1Once = false;
              return {
                mutationId: m.mutationId,
                status: "rejected" as const,
                errorCode: "VALIDATION_ERROR",
                errorMessage: "bad task",
              };
            }
            if (m.groupId && primaryId === tId2 && !rejectM1Once) {
              return {
                mutationId: m.mutationId,
                status: "rejected" as const,
                errorCode: "GROUP_ABORTED",
                errorMessage: "group aborted",
              };
            }
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: primaryId,
              newVersion: 1,
              syncSeq: 3,
            };
          }),
          workspaceSchemaVersion: 1,
        });
      },
    });

    const engine = new SyncEngine({
      namespace: "p1-2-3-grp",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    await engine.syncNow();

    // Enqueue 1 standalone item + 2-member atomic group (3 items total). 413 halves batch size 3 -> 1.
    await engine.enqueueMutation({
      op: "object.upsert",
      entityType: "document",
      entityId: fillerDoc,
      payload: { spaceId: SPC_A, kind: "article", title: "Filler", contentMarkdown: "Filler" },
    });
    const [m1, m2] = await engine.enqueueMutationGroup(
      [
        { op: "object.upsert", entityType: "task", entityId: tId1, payload: { spaceId: SPC_A, title: "G1" } },
        { op: "object.upsert", entityType: "task", entityId: tId2, payload: { spaceId: SPC_A, title: "G2" } },
      ],
      "grp_atomic_p1_3",
    );
    // Attach derivedFromMutationId to verify DeadLetterRecord + retryDeadLetter roundtrip
    await outbox.updateMutation(m1!.mutationId, (prev) => ({
      ...prev,
      derivedFromMutationId: "mut_origin_1",
    }));

    await engine.syncNow();

    // Even after 413 reduced maxItems to 1, [m1, m2] were shipped TOGETHER (never split!)
    expect(pushedBatches[0]).toHaveLength(3);
    expect(pushedBatches[1]).toHaveLength(1);
    expect(pushedBatches[2]).toEqual([`${m1!.mutationId}:grp_atomic_p1_3`, `${m2!.mutationId}:grp_atomic_p1_3`]);

    const deadLetters = await outbox.listDeadLetters();
    expect(deadLetters).toHaveLength(1);
    expect(deadLetters[0]?.groupId).toBe("grp_atomic_p1_3");
    expect(deadLetters[0]?.derivedFromMutationId).toBe("mut_origin_1");

    // retryDeadLetter restores groupId + derivedFromMutationId and unblocks sibling m2 for atomic pack!
    await engine.retryDeadLetter(m1!.mutationId);
    const restoredM1 = await outbox.getMutation(m1!.mutationId);
    const restoredM2 = await outbox.getMutation(m2!.mutationId);
    expect(restoredM1?.status).toBe("pending");
    expect(restoredM1?.groupId).toBe("grp_atomic_p1_3");
    expect(restoredM1?.derivedFromMutationId).toBe("mut_origin_1");
    expect(restoredM2?.status).toBe("pending");
    expect(restoredM2?.groupId).toBe("grp_atomic_p1_3");

    const repacked = packPushBatch(await outbox.listMutations(), { now: Date.now() });
    expect(repacked.map((r) => r.mutationId)).toEqual([m1!.mutationId, m2!.mutationId]);
    await engine.stop();
  });

  test("P1-4 & P1-7: legacy outbox fails-closed without dropping, and resolveConflictAcceptServer cascade-blocks dependents and group siblings", async () => {
    // Part A (P1-4 D5 fail-closed): corrupt non-object op + legacy op preserve all local storage and block activation
    const repA = new MemoryReplicaStore("p1-4-legacy-block");
    const outA = new MemoryOutboxStore("p1-4-legacy-block");
    const docChild = asDocumentId("doc_p1_4_child");
    const docSibling = asDocumentId("doc_p1_4_sib");
    const docGrand = asDocumentId("doc_p1_4_grand");
    const docInflight = asDocumentId("doc_p1_4_inflight");

    await outA.enqueue({
      mutationId: "leg_1",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: "legacy:1",
      groupId: "grp_leg",
      dependsOn: [],
      op: { kind: "legacy.v1.op", entityId: "x" } as never,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outA.enqueue({
      mutationId: "leg_corrupt",
      clientId: "cli_1",
      clientSeq: 2,
      partitionKey: "legacy:corrupt",
      dependsOn: [],
      op: null as never,
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outA.enqueue({
      mutationId: "v2_dep",
      clientId: "cli_1",
      clientSeq: 3,
      partitionKey: `doc:${docChild}`,
      dependsOn: ["leg_1"],
      op: { op: "object.upsert", entityType: "document", entityId: docChild, payload: { spaceId: SPC_A, kind: "article", title: "Dep", contentMarkdown: "Dep" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outA.enqueue({
      mutationId: "v2_grp",
      clientId: "cli_1",
      clientSeq: 4,
      partitionKey: `doc:${docSibling}`,
      groupId: "grp_leg",
      dependsOn: [],
      op: { op: "object.upsert", entityType: "document", entityId: docSibling, payload: { spaceId: SPC_A, kind: "article", title: "Sib", contentMarkdown: "Sib" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outA.enqueue({
      mutationId: "v2_grand",
      clientId: "cli_1",
      clientSeq: 5,
      partitionKey: `doc:${docGrand}`,
      dependsOn: ["v2_grp"],
      op: { op: "object.upsert", entityType: "document", entityId: docGrand, payload: { spaceId: SPC_A, kind: "article", title: "Grand", contentMarkdown: "Grand" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outA.enqueue({
      mutationId: "v2_inflight",
      clientId: "cli_1",
      clientSeq: 6,
      partitionKey: `doc:${docInflight}`,
      dependsOn: ["leg_corrupt"],
      op: { op: "object.upsert", entityType: "document", entityId: docInflight, payload: { spaceId: SPC_A, kind: "article", title: "InFlight", contentMarkdown: "InFlight" } },
      status: "in_flight",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const engA = new SyncEngine({
      namespace: "p1-4-legacy-block",
      replicaStore: repA,
      outboxStore: outA,
      initialOnline: false,
      transport: createBaseTransport({ pull: () => Promise.reject(new Error("offline")) }),
    });
    await engA.start();
    const stateA = engA.getState();
    expect(stateA.protocolMismatchBlocked).toBe(true);
    expect(stateA.blockedReason).toBe("legacy_outbox_mutations");
    expect(stateA.droppedLegacyMutationsCount).toBe(0);
    expect(await outA.listDeadLetters()).toEqual([]);
    expect((await outA.listMutations()).length).toBe(6);
    expect((await outA.getMutation("leg_1"))?.status).toBe("pending");
    expect((await outA.getMutation("v2_inflight"))?.status).toBe("in_flight");
    await engA.stop();

    // Part B (P1-7): resolveConflictAcceptServer cascade-blocks dependents & group siblings
    const repB = new MemoryReplicaStore("p1-7-conflict-block");
    const outB = new MemoryOutboxStore("p1-7-conflict-block");
    const conflictDoc = asDocumentId("doc_p1_7_conflict");
    const childTask = asTaskId("tsk_p1_7_child");
    const sibDoc = asDocumentId("doc_p1_7_sib");

    const baseMut: OutboxMutationRecord = {
      mutationId: "mut_conflict_root",
      clientId: "cli_1",
      clientSeq: 1,
      partitionKey: `doc:${conflictDoc}`,
      groupId: "grp_conflict_1",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: conflictDoc,
        baseVersion: 1,
        baseContentSha256: sha256Hex("base"),
        contentMarkdown: "local",
        contentSha256: sha256Hex("local"),
        referencedAttachmentIds: [],
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      conflictDetail: {
        entityId: conflictDoc,
        serverVersion: 2,
        serverContentMarkdown: "server",
        localContentMarkdown: "local",
        baseVersion: 1,
        reason: "overlapping_changes",
        detectedAt: "2026-12-09T00:00:00.000Z",
      },
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };
    await outB.enqueue(baseMut);
    await outB.enqueue({
      mutationId: "mut_conflict_child",
      clientId: "cli_1",
      clientSeq: 2,
      partitionKey: `tsk:${childTask}`,
      dependsOn: ["mut_conflict_root"],
      op: { op: "object.upsert", entityType: "task", entityId: childTask, payload: { spaceId: SPC_A, title: "Depends on conflict" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outB.enqueue({
      mutationId: "mut_conflict_sib",
      clientId: "cli_1",
      clientSeq: 3,
      partitionKey: `doc:${sibDoc}`,
      groupId: "grp_conflict_1",
      dependsOn: [],
      op: { op: "object.upsert", entityType: "document", entityId: sibDoc, payload: { spaceId: SPC_A, kind: "article", title: "Sib", contentMarkdown: "Sib" } },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const engB = new SyncEngine({
      namespace: "p1-7-conflict-block",
      replicaStore: repB,
      outboxStore: outB,
      initialOnline: false,
      transport: createBaseTransport({ pull: () => Promise.reject(new Error("offline")) }),
    });
    await engB.start();
    await engB.resolveConflictAcceptServer("mut_conflict_root");
    expect((await outB.getMutation("mut_conflict_child"))?.status).toBe("blocked_by_dependency");
    expect((await outB.getMutation("mut_conflict_child"))?.lastErrorCode).toBe("CONFLICT_DISCARDED_DEPENDENCY");
    expect((await outB.getMutation("mut_conflict_sib"))?.status).toBe("blocked_by_dependency");
    expect(packPushBatch(await outB.listMutations(), { now: Date.now() })).toEqual([]);
    await engB.stop();
  });

  test("R2-P1-1: retryDeadLetter and discardDeadLetter enforce symmetric dependsOn + derivedFromMutationId + groupId closure without split-group push, orphan blocks, or retry cycles", async () => {
    const makeDocOp = (id: string) => ({
      op: "object.upsert" as const,
      entityType: "document" as const,
      entityId: asDocumentId(id),
      payload: { spaceId: SPC_A, kind: "article" as const, title: id, contentMarkdown: `# ${id}` },
    });
    const ts = "2026-12-10T00:00:00.000Z";

    // Attack B: dual dead letters blocking downstream atomic group {m_c(dependsOn:[m_a,m_b]), m_d(groupId:grp_split)}
    const repB = new MemoryReplicaStore("r2-p1-1-b");
    const outB = new MemoryOutboxStore("r2-p1-1-b");
    await outB.putDeadLetter({
      mutationId: "m_a", clientId: "c1", clientSeq: 1, partitionKey: "doc:doc_a",
      dependsOn: [], op: makeDocOp("doc_a"), errorCode: "ERR", errorMessage: "err", failedAt: ts, retryable: true,
      groupId: null,
      derivedFromMutationId: null,
    });
    await outB.putDeadLetter({
      mutationId: "m_b", clientId: "c1", clientSeq: 2, partitionKey: "doc:doc_b",
      dependsOn: [], op: makeDocOp("doc_b"), errorCode: "ERR", errorMessage: "err", failedAt: ts, retryable: true,
      groupId: null,
      derivedFromMutationId: null,
    });
    await outB.enqueue({
      mutationId: "m_c", clientId: "c1", clientSeq: 3, partitionKey: "doc:doc_c", groupId: "grp_split",
      dependsOn: ["m_a", "m_b"], op: makeDocOp("doc_c"), status: "blocked_by_dependency",
      retryCount: 0, nextRetryAt: 0, createdAt: ts, updatedAt: ts, lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await outB.enqueue({
      mutationId: "m_d", clientId: "c1", clientSeq: 4, partitionKey: "doc:doc_d", groupId: "grp_split",
      dependsOn: [], op: makeDocOp("doc_d"), status: "blocked_by_dependency",
      retryCount: 0, nextRetryAt: 0, createdAt: ts, updatedAt: ts, lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    const engB = new SyncEngine({
      namespace: "r2-p1-1-b", replicaStore: repB, outboxStore: outB, initialOnline: false,
      transport: createBaseTransport({ pull: () => Promise.reject(new Error("offline")) }),
    });
    await engB.start();
    await engB.retryDeadLetter("m_a");
    expect((await outB.getMutation("m_a"))?.status).toBe("pending");
    expect((await outB.getMutation("m_c"))?.status).toBe("blocked_by_dependency");
    expect((await outB.getMutation("m_d"))?.status).toBe("blocked_by_dependency");
    const previewB = await engB.previewDiscardDeadLetter("m_b");
    await engB.discardDeadLetter("m_b", {
      dependentAction: "drop",
      expectedAffectedIds: previewB.affectedMutationIds,
    });
    expect(await outB.getMutation("m_c")).toBeNull();
    expect(await outB.getMutation("m_d")).toBeNull();
    expect(packPushBatch(await outB.listMutations(), { now: Date.now() }).map((m) => m.mutationId)).toEqual(["m_a"]);
    await engB.stop();

    // Attack A & A2: discardDeadLetter drop and keep_detached propagate across groupId and derivedFromMutationId
    for (const action of ["drop", "keep_detached"] as const) {
      const repA = new MemoryReplicaStore(`r2-p1-1-a-${action}`);
      const outA = new MemoryOutboxStore(`r2-p1-1-a-${action}`);
      await outA.putDeadLetter({
        mutationId: "m1_root", clientId: "c1", clientSeq: 1, partitionKey: "doc:doc_1",
        dependsOn: [], op: makeDocOp("doc_1"), errorCode: "ERR", errorMessage: "err", failedAt: ts, retryable: true,
        groupId: null,
        derivedFromMutationId: null,
      });
      await outA.enqueue({
        mutationId: "m2_child_grp", clientId: "c1", clientSeq: 2, partitionKey: "doc:doc_2", groupId: "grp_down",
        dependsOn: ["m1_root"], op: makeDocOp("doc_2"), status: "blocked_by_dependency",
        retryCount: 0, nextRetryAt: 0, createdAt: ts, updatedAt: ts, lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      await outA.enqueue({
        mutationId: "m3_grp_sib", clientId: "c1", clientSeq: 3, partitionKey: "doc:doc_3", groupId: "grp_down",
        dependsOn: [], op: makeDocOp("doc_3"), status: "blocked_by_dependency",
        retryCount: 0, nextRetryAt: 0, createdAt: ts, updatedAt: ts, lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      await outA.enqueue({
        mutationId: "m4_derived_grand", clientId: "c1", clientSeq: 4, partitionKey: "doc:doc_4",
        dependsOn: [], derivedFromMutationId: "m2_child_grp", op: makeDocOp("doc_4"), status: "blocked_by_dependency",
        retryCount: 0, nextRetryAt: 0, createdAt: ts, updatedAt: ts, lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
        groupId: null,
        sentContentSnapshot: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      const engA = new SyncEngine({
        namespace: `r2-p1-1-a-${action}`, replicaStore: repA, outboxStore: outA, initialOnline: false,
        transport: createBaseTransport({ pull: () => Promise.reject(new Error("offline")) }),
      });
      await engA.start();
      const previewA = await engA.previewDiscardDeadLetter("m1_root");
      await engA.discardDeadLetter("m1_root", {
        dependentAction: action,
        expectedAffectedIds: previewA.affectedMutationIds,
      });
      if (action === "drop") {
        expect(await outA.listMutations()).toEqual([]);
      } else {
        const remaining = await outA.listMutations();
        expect(remaining.map((m) => `${m.mutationId}:${m.status}`)).toEqual([
          "m2_child_grp:pending",
          "m3_grp_sib:pending",
          "m4_derived_grand:pending",
        ]);
      }
      await engA.stop();
    }

    // Attack C: sequential retryDeadLetter of two dead-lettered siblings in same group never creates a cycle
    const repC = new MemoryReplicaStore("r2-p1-1-c");
    const outC = new MemoryOutboxStore("r2-p1-1-c");
    await outC.putDeadLetter({
      mutationId: "dl_1", clientId: "c1", clientSeq: 1, partitionKey: "doc:doc_dl1", groupId: "grp_cyc",
      dependsOn: [], op: makeDocOp("doc_dl1"), errorCode: "ERR", errorMessage: "err", failedAt: ts, retryable: true,
      derivedFromMutationId: null,
    });
    await outC.putDeadLetter({
      mutationId: "dl_2", clientId: "c1", clientSeq: 2, partitionKey: "doc:doc_dl2", groupId: "grp_cyc",
      dependsOn: ["dl_1"], op: makeDocOp("doc_dl2"), errorCode: "ERR", errorMessage: "err", failedAt: ts, retryable: true,
      derivedFromMutationId: null,
    });
    const engC = new SyncEngine({
      namespace: "r2-p1-1-c", replicaStore: repC, outboxStore: outC, initialOnline: false,
      transport: createBaseTransport({ pull: () => Promise.reject(new Error("offline")) }),
    });
    await engC.start();
    await engC.retryDeadLetter("dl_1");
    expect((await outC.getMutation("dl_1"))?.status).toBe("blocked_by_dependency");
    expect((await outC.getMutation("dl_1"))?.dependsOn).toEqual([]);
    await engC.retryDeadLetter("dl_2");
    expect((await outC.getMutation("dl_1"))?.status).toBe("pending");
    expect((await outC.getMutation("dl_2"))?.status).toBe("pending");
    expect(packPushBatch(await outC.listMutations(), { now: Date.now() }).map((m) => m.mutationId)).toEqual(["dl_1", "dl_2"]);
    await engC.stop();
  });

  test("PartialMetadataConflictIsolation: 1 conflicted doc in 5-doc batch isolates without tainting siblings and resolves via KeepLocal/AcceptServer", async () => {
    for (const strategy of ["keep_local", "accept_server"] as const) {
      const rep = new MemoryReplicaStore(`ns_partial_iso_${strategy}`);
      const out = new MemoryOutboxStore(`ns_partial_iso_${strategy}`);
      const docs = Array.from({ length: 5 }, (_, i) =>
        makeDoc(asDocumentId(`doc_iso_${strategy}_${i}`), SPC_A, `Doc ${i}`),
      );
      await rep.putMeta({
        key: "primary",
        syncEpoch: EPOCH_1,
        lastSeq: 5,
        scopeHash: SCOPE_WIDE,
        bootstrapComplete: true,
        bootstrapPhase: "full",
        bootstrapStartSeq: 5,
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
        lastPullAt: Date.now(),
        lastPushAt: null,
        serverInstanceId: "srv_1",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: 1,
      });
      await rep.applyEntriesMonotonic(
        docs.map((d, i) => ({
          key: `document:${d.id}`,
          entityType: "document" as const,
          entityId: d.id,
          spaceId: SPC_A,
          scopeRootType: "document" as const,
          scopeRootId: d.id,
          syncSeq: i + 1,
          version: d.version,
          updatedAt: d.updatedAt,
          data: d,
        })),
      );

      const pushedEntityIds: string[] = [];
      const conflictDoc = docs[2]!;
      let resolveServerConflict = false;
      const transport = createBaseTransport({
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: Math.max(5, req.lastSyncSeq),
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(5, req.lastSyncSeq),
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) => {
          for (const m of req.mutations) {
            if (m.op.op === "object.patch") pushedEntityIds.push(m.op.entityId);
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 6,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => {
              const targetId = getSyncOpContainerEntityId(m.op) as DocumentId;
              if (targetId === conflictDoc.id && !resolveServerConflict) {
                const remoteDoc: DocumentRecord = {
                  ...conflictDoc,
                  title: "Remote Edited Clip 3",
                  version: 2,
                  triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
                };
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  canonicalEntityId: conflictDoc.id,
                  newVersion: 2,
                  entity: remoteDoc,
                  conflict: {
                    reason: "metadata_version_conflict",
                    baseVersion: 1,
                    serverVersion: 2,
                    ancestorMarkdown: null,
                    serverMarkdown: conflictDoc.contentMarkdown,
                    localMarkdown: conflictDoc.contentMarkdown,
                    serverUpdatedAt: remoteDoc.updatedAt,
                    serverLastEditedByType: "human" as const,
                  },
                };
              }
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                canonicalEntityId: targetId,
                newVersion: resolveServerConflict ? 3 : 2,
                syncSeq: 6,
                entity: {
                  ...docs.find((d) => d.id === targetId)!,
                  version: resolveServerConflict ? 3 : 2,
                  triage: { archived: true, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
                },
              };
            }),
          });
        },
      });

      const engine = new SyncEngine({
        namespace: `ns_partial_iso_${strategy}`,
        replicaStore: rep,
        outboxStore: out,
        transport,
        initialOnline: false,
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 600_000,
      });
      await engine.start();

      for (const d of docs) {
        await engine.enqueueMutation({
          op: "object.patch",
          entityType: "document",
          entityId: d.id,
          expectedVersion: d.version,
          patch: { triagePatch: { archived: true } },
        });
      }
      engine.setOnline(true);
      await engine.syncNow();

      expect(await out.listDeadLetters()).toEqual([]);
      const postPushMuts = await out.listMutations();
      expect(postPushMuts).toHaveLength(1);
      expect(postPushMuts[0]?.status).toBe("conflict");
      expect(postPushMuts[0]?.conflictDetail?.entityId).toBe(conflictDoc.id);
      expect(postPushMuts[0]?.conflictDetail?.baseVersion).toBe(1);
      expect(postPushMuts[0]?.conflictDetail?.serverVersion).toBe(2);

      // Siblings 0, 1, 3, 4 settled cleanly
      expect(pushedEntityIds.filter((id) => id !== conflictDoc.id)).toHaveLength(4);

      if (strategy === "keep_local") {
        resolveServerConflict = true;
        await engine.resolveConflictKeepLocal(postPushMuts[0]!.mutationId);
        const rebasedPending = await out.listMutations();
        expect(rebasedPending[0]?.op.op === "object.patch" ? rebasedPending[0].op.expectedVersion : null).toBe(2);
        await engine.syncNow();
        expect(await out.listMutations()).toEqual([]);
        // Confirmed siblings were never re-pushed during conflict resolution
        expect(pushedEntityIds.filter((id) => id !== conflictDoc.id)).toHaveLength(4);
      } else {
        await engine.resolveConflictAcceptServer(postPushMuts[0]!.mutationId);
        expect(await out.listMutations()).toEqual([]);
        const reverted = await rep.getEntity<DocumentRecord>("document", conflictDoc.id);
        expect(reverted?.data.title).toBe("Remote Edited Clip 3");
        expect(reverted?.data.version).toBe(2);
        expect(reverted?.data.triage?.archived).toBe(false);
      }
      await engine.stop();
    }
  });

  test("Chunked150OutboxBreakpointResume: network drop after first 100 commits resumes only remaining 50 without replay", async () => {
    const rep = new MemoryReplicaStore("ns_150_resume");
    const out = new MemoryOutboxStore("ns_150_resume");
    await rep.putMeta({
      key: "primary",
      syncEpoch: EPOCH_1,
      lastSeq: 1,
      scopeHash: SCOPE_WIDE,
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: Date.now(),
      lastPullAt: Date.now(),
      lastPushAt: null,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });

    const docs = Array.from({ length: 150 }, (_, i) =>
      makeDoc(asDocumentId(`doc_150_${String(i).padStart(3, "0")}`), SPC_A, `Clip ${i}`),
    );
    const pushedBatches: string[][] = [];
    let pushCall = 0;

    const engine = new SyncEngine({
      namespace: "ns_150_resume",
      replicaStore: rep,
      outboxStore: out,
      initialOnline: false,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
      transport: createBaseTransport({
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: Math.max(1, req.lastSyncSeq),
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(1, req.lastSyncSeq),
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) => {
          pushCall += 1;
          const ids = req.mutations.map((m) => getSyncOpContainerEntityId(m.op));
          pushedBatches.push(ids);
          if (pushCall === 2) {
            engine.setOnline(false);
            return Promise.reject(new Error("Simulated offline drop on second batch"));
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 2,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "applied" as const,
              canonicalEntityId: getSyncOpContainerEntityId(m.op),
              newVersion: 2,
              syncSeq: 2,
            })),
          });
        },
      }),
    });
    await engine.start();

    for (const d of docs) {
      await engine.enqueueMutation({
        op: "object.patch",
        entityType: "document",
        entityId: d.id,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      });
    }
    expect(await out.listMutations()).toHaveLength(150);

    engine.setOnline(true);
    await engine.syncNow().catch(() => undefined);

    // First 100 acknowledged & pruned; only remaining 50 remain in Outbox
    expect(pushedBatches[0]).toHaveLength(100);
    expect(pushedBatches[1]).toHaveLength(50);
    const remaining = await out.listMutations();
    expect(remaining).toHaveLength(50);
    expect(remaining.every((m) => m.status === "pending")).toBe(true);

    // Simulated restart/reconnect -> only remaining 50 push; zero replay of committed 100
    engine.setOnline(true);
    await engine.syncNow();
    expect(pushedBatches[2]).toHaveLength(50);
    expect(new Set([...pushedBatches[0]!, ...pushedBatches[2]!]).size).toBe(150);
    expect(pushedBatches[2]!.some((id) => pushedBatches[0]!.includes(id))).toBe(false);
    expect(await out.listMutations()).toEqual([]);
    await engine.stop();
  });

  test("MetadataConflictPreservesProseEdit: metadata_version_conflict settlement and KeepLocal/AcceptServer preserve pending prose.patch", async () => {
    for (const strategy of ["keep_local", "accept_server"] as const) {
      const rep = new MemoryReplicaStore(`ns_meta_conflict_prose_${strategy}`);
      const out = new MemoryOutboxStore(`ns_meta_conflict_prose_${strategy}`);
      const initialBody = "initial synchronized body";
      const localEditedBody = "offline prose edit that must survive";
      const doc = {
        ...makeDoc(asDocumentId(`doc_meta_prose_${strategy}`), SPC_A, "Clip Original"),
        contentMarkdown: initialBody,
        contentSha256: sha256Hex(initialBody),
        triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
      };

      await rep.putMeta({
        key: "primary",
        syncEpoch: EPOCH_1,
        lastSeq: 1,
        scopeHash: SCOPE_WIDE,
        bootstrapComplete: true,
        bootstrapPhase: "full",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
        lastPullAt: Date.now(),
        lastPushAt: null,
        serverInstanceId: "srv_1",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: 1,
      });
      await rep.applyEntriesMonotonic([
        {
          key: `document:${doc.id}`,
          entityType: "document",
          entityId: doc.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: doc.id,
          syncSeq: 1,
          version: doc.version,
          updatedAt: doc.updatedAt,
          data: doc,
        },
      ]);

      let serverDoc: DocumentRecord = {
        ...doc,
        title: "Remote Renamed Title",
        version: 2,
      };
      let pushSeq = 1;
      const transport = createBaseTransport({
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: Math.max(pushSeq, req.lastSyncSeq),
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(pushSeq, req.lastSyncSeq),
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) => {
          pushSeq += 1;
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: pushSeq,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => {
              if (m.op.op === "object.patch" && m.op.entityType === "document") {
                if (m.op.expectedVersion !== serverDoc.version) {
                  return {
                    mutationId: m.mutationId,
                    status: "conflict" as const,
                    canonicalEntityId: doc.id,
                    newVersion: serverDoc.version,
                    entity: serverDoc,
                    conflict: {
                      reason: "metadata_version_conflict",
                      baseVersion: m.op.expectedVersion ?? serverDoc.version,
                      serverVersion: serverDoc.version,
                      ancestorMarkdown: null,
                      serverMarkdown: serverDoc.contentMarkdown,
                      localMarkdown: serverDoc.contentMarkdown,
                      serverUpdatedAt: serverDoc.updatedAt,
                      serverLastEditedByType: "human" as const,
                    },
                  };
                }
                serverDoc = {
                  ...serverDoc,
                  version: serverDoc.version + 1,
                  triage: {
                    archived: m.op.patch.triagePatch?.archived ?? serverDoc.triage?.archived ?? false,
                    snoozedUntil: serverDoc.triage?.snoozedUntil ?? null,
                    markedUnread: serverDoc.triage?.markedUnread ?? false,
                    noteMarkdown: null,
                  },
                };
                return {
                  mutationId: m.mutationId,
                  status: "applied" as const,
                  canonicalEntityId: doc.id,
                  newVersion: serverDoc.version,
                  syncSeq: pushSeq,
                  entity: serverDoc,
                };
              }
              if (m.op.op === "prose.patch") {
                const body = m.op.contentMarkdown ?? serverDoc.contentMarkdown;
                serverDoc = {
                  ...serverDoc,
                  version: serverDoc.version + 1,
                  contentMarkdown: body,
                  ...(serverDoc.kind === "outline" ? {} : { contentSha256: sha256Hex(body) }),
                };
                return {
                  mutationId: m.mutationId,
                  status: "applied" as const,
                  canonicalEntityId: doc.id,
                  newVersion: serverDoc.version,
                  syncSeq: pushSeq,
                  entity: serverDoc,
                };
              }
              throw new Error(`Unexpected op ${m.op.op}`);
            }),
          });
        },
      });

      const engine = new SyncEngine({
        namespace: `ns_meta_conflict_prose_${strategy}`,
        replicaStore: rep,
        outboxStore: out,
        transport,
        initialOnline: false,
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 600_000,
      });
      await engine.start();

      // Queue metadata patch first, then edit prose offline
      const metaMut = await engine.enqueueMutation({
        op: "object.patch",
        entityType: "document",
        entityId: doc.id,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      });
      const proseMut = await engine.enqueueMutation({
        op: "prose.patch",
        documentId: doc.id,
        baseVersion: 1,
        baseContentSha256: sha256Hex(initialBody),
        contentMarkdown: localEditedBody,
        referencedAttachmentIds: [],
      });

      engine.setOnline(true);
      await engine.syncNow();

      // Metadata patch hit conflict, while pending prose.patch MUST still be preserved in outbox!
      const afterConflict = await out.listMutations();
      expect(afterConflict.map((m) => [m.mutationId, m.status])).toEqual([
        [metaMut.mutationId, "conflict"],
        [proseMut.mutationId, "pending"],
      ]);
      const retainedProse = afterConflict.find((m) => m.mutationId === proseMut.mutationId);
      expect(retainedProse?.op.op === "prose.patch" ? retainedProse.op.contentMarkdown : null).toBe(
        localEditedBody,
      );

      if (strategy === "keep_local") {
        await engine.resolveConflictKeepLocal(metaMut.mutationId);
        const queuedAfterKeepLocal = await out.listMutations();
        expect(queuedAfterKeepLocal.some((m) => m.mutationId === proseMut.mutationId)).toBe(true);
        await engine.syncNow();
        expect(await out.listMutations()).toEqual([]);
        const finalDoc = await rep.getEntity<DocumentRecord>("document", doc.id);
        expect(finalDoc?.data.triage?.archived).toBe(true);
        expect(finalDoc?.data.contentMarkdown).toBe(localEditedBody);
      } else {
        await engine.resolveConflictAcceptServer(metaMut.mutationId);
        const afterAccept = await out.listMutations();
        // Server metadata stays unarchived, while pending prose.patch stays intact and overlays replica immediately
        expect(afterAccept.map((m) => [m.mutationId, m.status])).toEqual([
          [proseMut.mutationId, "pending"],
        ]);
        const overlayDoc = await rep.getEntity<DocumentRecord>("document", doc.id);
        expect(overlayDoc?.data.title).toBe("Remote Renamed Title");
        expect(overlayDoc?.data.triage?.archived).toBe(false);
        expect(overlayDoc?.data.contentMarkdown).toBe(localEditedBody);

        await engine.syncNow();
        expect(await out.listMutations()).toEqual([]);
        const syncedDoc = await rep.getEntity<DocumentRecord>("document", doc.id);
        expect(syncedDoc?.data.title).toBe("Remote Renamed Title");
        expect(syncedDoc?.data.triage?.archived).toBe(false);
        expect(syncedDoc?.data.contentMarkdown).toBe(localEditedBody);
      }
      await engine.stop();
    }
  });

  test("OfflineProseThenMetadataPatch: offline prose.patch followed by archive object.patch syncs cleanly when no external edit occurred, and conflicts when external edit occurred", async () => {
    for (const hasConcurrentExternalEdit of [false, true] as const) {
      const rep = new MemoryReplicaStore(`ns_prose_then_meta_${String(hasConcurrentExternalEdit)}`);
      const out = new MemoryOutboxStore(`ns_prose_then_meta_${String(hasConcurrentExternalEdit)}`);
      const initialBody = "initial body";
      const editedBody = "offline edited prose body";
      const doc = {
        ...makeDoc(asDocumentId(`doc_prose_then_meta_${String(hasConcurrentExternalEdit)}`), SPC_A, "Clip Draft"),
        contentMarkdown: initialBody,
        contentSha256: sha256Hex(initialBody),
        triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: null },
      };

      await rep.putMeta({
        key: "primary",
        syncEpoch: EPOCH_1,
        lastSeq: 1,
        scopeHash: SCOPE_WIDE,
        bootstrapComplete: true,
        bootstrapPhase: "full",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
        lastPullAt: Date.now(),
        lastPushAt: null,
        serverInstanceId: "srv_1",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: 1,
      });
      await rep.applyEntriesMonotonic([
        {
          key: `document:${doc.id}`,
          entityType: "document",
          entityId: doc.id,
          spaceId: SPC_A,
          scopeRootType: "document",
          scopeRootId: doc.id,
          syncSeq: 1,
          version: 1,
          updatedAt: doc.updatedAt,
          data: doc,
        },
      ]);

      let serverDoc: DocumentRecord = {
        ...doc,
        // External edit already bumped title & version to 2 on server before prose.patch arrives -> version goes 2 -> 3
        version: hasConcurrentExternalEdit ? 2 : 1,
        title: hasConcurrentExternalEdit ? "Remote External Title" : doc.title,
      };
      let seq = 1;
      const pushBatches: Array<Array<{ op: string; expectedVersion?: number | undefined }>> = [];
      const engine = new SyncEngine({
        namespace: `ns_prose_then_meta_${String(hasConcurrentExternalEdit)}`,
        replicaStore: rep,
        outboxStore: out,
        initialOnline: false,
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 600_000,
        transport: createBaseTransport({
          pull: (req) =>
            Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: EPOCH_1,
              serverCurrentSeq: Math.max(seq, req.lastSyncSeq),
              scopeHash: SCOPE_WIDE,
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: Math.max(seq, req.lastSyncSeq),
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_1",
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            }),
          push: (req) => {
            pushBatches.push(
              req.mutations.map((m) => ({
                op: m.op.op,
                expectedVersion: m.op.op === "object.patch" ? m.op.expectedVersion : undefined,
              })),
            );
            seq += 1;
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: EPOCH_1,
              serverCurrentSeq: seq,
              workspaceSchemaVersion: 1,
              results: req.mutations.map((m) => {
                if (m.op.op === "prose.patch") {
                  const body = m.op.contentMarkdown ?? serverDoc.contentMarkdown;
                  serverDoc = {
                    ...serverDoc,
                    version: serverDoc.version + 1,
                    contentMarkdown: body,
                    ...(serverDoc.kind === "outline" ? {} : { contentSha256: sha256Hex(body) }),
                  };
                  return {
                    mutationId: m.mutationId,
                    status: "applied" as const,
                    canonicalEntityId: doc.id,
                    newVersion: serverDoc.version,
                    syncSeq: seq,
                    entity: serverDoc,
                  };
                }
                if (m.op.op === "object.patch" && m.op.entityType === "document") {
                  if (m.op.expectedVersion !== serverDoc.version) {
                    return {
                      mutationId: m.mutationId,
                      status: "conflict" as const,
                      canonicalEntityId: doc.id,
                      newVersion: serverDoc.version,
                      entity: serverDoc,
                      conflict: {
                        reason: "metadata_version_conflict",
                        baseVersion: m.op.expectedVersion ?? serverDoc.version,
                        serverVersion: serverDoc.version,
                        ancestorMarkdown: null,
                        serverMarkdown: serverDoc.contentMarkdown,
                        localMarkdown: serverDoc.contentMarkdown,
                      },
                    };
                  }
                  serverDoc = {
                    ...serverDoc,
                    version: serverDoc.version + 1,
                    triage: {
                      archived: m.op.patch.triagePatch?.archived ?? serverDoc.triage?.archived ?? false,
                      snoozedUntil: serverDoc.triage?.snoozedUntil ?? null,
                      markedUnread: serverDoc.triage?.markedUnread ?? false,
                      noteMarkdown: null,
                    },
                  };
                  return {
                    mutationId: m.mutationId,
                    status: "applied" as const,
                    canonicalEntityId: doc.id,
                    newVersion: serverDoc.version,
                    syncSeq: seq,
                    entity: serverDoc,
                  };
                }
                throw new Error(`Unexpected op ${m.op.op}`);
              }),
            });
          },
        }),
      });
      await engine.start();

      // Offline step 1: edit prose, step 2: archive in inbox using stale local version 1
      await engine.enqueueMutation({
        op: "prose.patch",
        documentId: doc.id,
        baseVersion: 1,
        baseContentSha256: sha256Hex(initialBody),
        contentMarkdown: editedBody,
        referencedAttachmentIds: [],
      });
      await engine.enqueueMutation({
        op: "object.patch",
        entityType: "document",
        entityId: doc.id,
        expectedVersion: 1,
        patch: { triagePatch: { archived: true } },
      });

      engine.setOnline(true);
      await engine.syncNow();

      if (!hasConcurrentExternalEdit) {
        expect(pushBatches).toEqual([
          [{ op: "prose.patch", expectedVersion: undefined }],
          [{ op: "object.patch", expectedVersion: 2 }],
        ]);
        expect(await out.listMutations()).toEqual([]);
        const finalDoc = await rep.getEntity<DocumentRecord>("document", doc.id);
        expect(finalDoc?.data.version).toBe(3);
        expect(finalDoc?.data.contentMarkdown).toBe(editedBody);
        expect(finalDoc?.data.triage?.archived).toBe(true);
      } else {
        // Server jumped 1 -> 2 -> 3 due to external edit; metadata expectedVersion stayed 1 and rightly conflicted!
        expect(pushBatches).toEqual([
          [{ op: "prose.patch", expectedVersion: undefined }],
          [{ op: "object.patch", expectedVersion: 1 }],
        ]);
        const conflicts = await out.listMutations({ status: "conflict" });
        expect(conflicts).toHaveLength(1);
        expect(conflicts[0]?.conflictDetail?.reason).toBe("metadata_version_conflict");
        expect(conflicts[0]?.conflictDetail?.baseVersion).toBe(1);
        expect(conflicts[0]?.conflictDetail?.serverVersion).toBe(3);
      }
      await engine.stop();
    }
  });

  test("MergedPushRecordsSettledMutationVersion: merged prose.patch records newVersion for follow-up optimistic locks", async () => {
    const rep = new MemoryReplicaStore("ns_merged_settled_version");
    const out = new MemoryOutboxStore("ns_merged_settled_version");
    const doc = {
      ...makeDoc(asDocumentId("doc_merged_settled_version"), SPC_A, "Merged Draft"),
      contentMarkdown: "base body",
    };
    await rep.putMeta({
      key: "primary",
      syncEpoch: EPOCH_1,
      lastSeq: 1,
      scopeHash: SCOPE_WIDE,
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: Date.now(),
      lastPullAt: Date.now(),
      lastPushAt: null,
      serverInstanceId: "srv_1",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    await rep.applyEntriesMonotonic([
      {
        key: `document:${doc.id}`,
        entityType: "document",
        entityId: doc.id,
        spaceId: SPC_A,
        scopeRootType: "document",
        scopeRootId: doc.id,
        syncSeq: 1,
        version: 1,
        updatedAt: doc.updatedAt,
        data: doc,
      },
    ]);

    const mergedDoc: DocumentRecord = {
      ...doc,
      version: 2,
      contentMarkdown: "merged body",
    };
    const engine = new SyncEngine({
      namespace: "ns_merged_settled_version",
      replicaStore: rep,
      outboxStore: out,
      initialOnline: false,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 600_000,
      transport: createBaseTransport({
        pull: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: Math.max(2, req.lastSyncSeq),
            scopeHash: SCOPE_WIDE,
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: Math.max(2, req.lastSyncSeq),
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        push: (req) =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 3,
            workspaceSchemaVersion: 1,
            results: req.mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "merged" as const,
              canonicalEntityId: doc.id,
              newVersion: 2,
              syncSeq: 2,
              entity: mergedDoc,
            })),
          }),
      }),
    });
    await engine.start();
    const mergedMutation = await engine.enqueueMutation({
      op: "prose.patch",
      documentId: doc.id,
      baseVersion: 1,
      baseContentSha256: sha256Hex("base body"),
      contentMarkdown: "local body",
      referencedAttachmentIds: [],
    });
    engine.setOnline(true);
    await engine.syncNow();

    expect(engine.getSettledMutationVersion(mergedMutation.mutationId)).toBe(2);
    await engine.stop();
  });

  test("D5BlockAbortsRemainingCyclePhases: pull and checksum D5 blocks skip orphan blob GC and keep lastError", async () => {
    for (const blockAt of ["pull", "checksum"] as const) {
      const replica = new MemoryReplicaStore(`fv-d5-abort-${blockAt}`);
      const outbox = new MemoryOutboxStore(`fv-d5-abort-${blockAt}`);
      const docPut = makeDocPut(DOC_E2_KEEP, SPC_A, "Seed", 1);
      await replica.applyEntriesMonotonic(
        [
          {
            key: `document:${DOC_E2_KEEP}`,
            entityType: "document",
            entityId: DOC_E2_KEEP,
            version: 1,
            syncSeq: 1,
            spaceId: SPC_A,
            scopeRootType: "document",
            scopeRootId: DOC_E2_KEEP,
            updatedAt: "2026-12-01T00:00:00.000Z",
            data: docPut.data,
          },
        ],
        [],
        {
          key: "primary",
          syncEpoch: EPOCH_1,
          lastSeq: 1,
          scopeHash: SCOPE_WIDE,
          bootstrapComplete: true,
          bootstrapPhase: "ready",
          bootstrapStartSeq: 1,
          bootstrapCursor: null,
          lastChecksumAt: null,
          lastPullAt: 1000,
          lastPushAt: 1000,
          serverInstanceId: "srv_1",
          protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
          workspaceSchemaVersion: 1,
        },
      );
      const { bucket } = computeSyncEntityChecksum(DOC_E2_KEEP, 1);
      let checksumCalls = 0;
      const transport: SyncTransport = {
        ...createBaseTransport({
          pull: (req) => {
            const shouldBlock =
              (blockAt === "pull" && req.mode === "delta") ||
              (blockAt === "checksum" && req.bucketFilter !== undefined);
            return Promise.resolve({
              protocolVersion: shouldBlock
                ? SYNC_WIRE_PROTOCOL_VERSION - 1
                : SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: EPOCH_1,
              serverCurrentSeq: 1,
              scopeHash: SCOPE_WIDE,
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 1,
              workspaceSchemaVersion: 1,
              serverInstanceId: "srv_1",
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          },
        }),
        checksums: () => {
          checksumCalls += 1;
          return Promise.resolve({
            syncEpoch: EPOCH_1,
            serverCurrentSeq: 1,
            stale: false,
            buckets: [{ entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 }],
          });
        },
      };
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
        transport,
      });
      const gcSpy = spyOn(AttachmentSyncManager.prototype, "runOrphanBlobGc");
      try {
        await engine.start();
        await engine.syncNow();
        const state = engine.getState();
        expect(state.protocolMismatchBlocked, blockAt).toBe(true);
        expect(gcSpy, blockAt).not.toHaveBeenCalled();
        expect(state.lastError, blockAt).toBeTruthy();
        expect(checksumCalls, blockAt).toBe(blockAt === "pull" ? 0 : 1);
      } finally {
        gcSpy.mockRestore();
        await engine.stop();
      }
    }
  });
});
