import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  ENTITY_TYPE_MANIFEST_HASH,
  PROTOCOL_VERSION_MISMATCH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import type { OutboxMutationRecord, SyncTransport } from "../types/index.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";

const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

function readyMeta(overrides?: { readonly workspaceSchemaVersion?: number }) {
  return {
    key: "primary" as const,
    syncEpoch: "ep_w1c",
    lastSeq: 10,
    scopeHash: "scope_w1c",
    bootstrapComplete: true,
    bootstrapPhase: "ready" as const,
    bootstrapStartSeq: 10,
    bootstrapCursor: null,
    lastChecksumAt: 999_999,
    lastPullAt: 1000,
    lastPushAt: 1000,
    serverInstanceId: "srv_w1c",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: overrides?.workspaceSchemaVersion ?? 1,
  };
}

function pullResponse(overrides?: Partial<SyncPullResponse>): SyncPullResponse {
  const base = {
    protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_w1c",
    syncEpoch: "ep_w1c",
    serverCurrentSeq: 10,
    bootstrapStartSeq: null,
    scopeHash: "scope_w1c",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 10,
  };
  if (overrides?.rebootstrapRequired) {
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

function docPatchRecord(): OutboxMutationRecord {
  return {
    mutationId: "mut_w1c_meta_1",
    clientId: "cli_w1c",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_ID,
      expectedVersion: 3,
      patch: { title: "Optimistic Title" },
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeTransport(partial: Pick<SyncTransport, "push" | "pull">): SyncTransport {
  const unused = () => Promise.reject(new Error("unused in this test"));
  return {
    push: partial.push,
    pull: partial.pull,
    checksums: unused,
    uploadBlobChunk: unused,
    getOversizeEntity: unused,
    uploadAttachment: unused,
  };
}

function protocolMismatchError(): Error & { status: number; code: string } {
  return Object.assign(new Error("Unsupported sync protocolVersion 2"), {
    status: 400,
    code: PROTOCOL_VERSION_MISMATCH,
  });
}

describe("Wave 1C client sync edge reliability", () => {
  test("PROTOCOL_VERSION_MISMATCH on push blocks sync and keeps Outbox mutations pending (no dead letters)", async () => {
    const replica = new MemoryReplicaStore("ns_w1c_push_mismatch");
    const outbox = new MemoryOutboxStore("ns_w1c_push_mismatch");
    await replica.putMeta(readyMeta());
    await outbox.enqueue(docPatchRecord());
    let pushCalls = 0;
    const transport = makeTransport({
      push: () => {
        pushCalls += 1;
        return Promise.reject(protocolMismatchError());
      },
      pull: () => Promise.resolve(pullResponse()),
    });
    const engine = new SyncEngine({
      namespace: "ns_w1c_push_mismatch",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      requestTimeoutMs: 1_000,
    });
    await engine.start();
    await engine.syncNow();

    const state = engine.getState();
    expect(pushCalls).toBe(1);
    expect(state.protocolMismatchBlocked).toBe(true);
    expect(state.blockedReason).toBe("protocol_version_mismatch");
    expect(state.protocolMismatch?.primaryReason).toBe("protocol_version_mismatch");
    expect(state.deadLetterCount).toBe(0);
    expect(await outbox.listDeadLetters()).toEqual([]);
    const remaining = await outbox.listMutations();
    expect(remaining.map((m) => [m.mutationId, m.status])).toEqual([["mut_w1c_meta_1", "pending"]]);
    // Further sync attempts fail closed while blocked, leaving the outbox untouched.
    let blockedSyncError: unknown = null;
    try {
      await engine.syncNow();
    } catch (error) {
      blockedSyncError = error;
    }
    expect(blockedSyncError).toBeInstanceOf(Error);
    expect((blockedSyncError as Error).message).toMatch(/protocol mismatch guard/i);
    expect((await outbox.listMutations()).length).toBe(1);
    await engine.stop();
  });

  test("PROTOCOL_VERSION_MISMATCH on pull blocks sync without resetting the replica", async () => {
    const replica = new MemoryReplicaStore("ns_w1c_pull_mismatch");
    const outbox = new MemoryOutboxStore("ns_w1c_pull_mismatch");
    await replica.putMeta(readyMeta());
    let pullCalls = 0;
    let selfHealCalls = 0;
    const originalSelfHeal = replica.selfHealReset.bind(replica);
    replica.selfHealReset = () => {
      selfHealCalls += 1;
      return originalSelfHeal();
    };
    const transport = makeTransport({
      push: () => Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        syncEpoch: "ep_w1c",
        serverCurrentSeq: 10,
        results: [],
      } satisfies SyncPushResponse),
      pull: () => {
        pullCalls += 1;
        return Promise.reject(protocolMismatchError());
      },
    });
    const engine = new SyncEngine({
      namespace: "ns_w1c_pull_mismatch",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      requestTimeoutMs: 1_000,
    });
    await engine.start();
    await engine.syncNow();
    const state = engine.getState();
    expect(pullCalls).toBe(1);
    expect(selfHealCalls).toBe(0);
    expect(state.protocolMismatchBlocked).toBe(true);
    expect(state.blockedReason).toBe("protocol_version_mismatch");
    expect(state.deadLetterCount).toBe(0);
    await engine.stop();
  });

  test("invalid workspaceSchemaVersion response blocks sync instead of persisting corrupt metadata", async () => {
    const replica = new MemoryReplicaStore("ns_w1c_schema");
    const outbox = new MemoryOutboxStore("ns_w1c_schema");
    await replica.putMeta(readyMeta({ workspaceSchemaVersion: 2 }));
    await outbox.enqueue(docPatchRecord());
    let pushCalls = 0;
    const transport = makeTransport({
      push: (req: SyncPushRequest) => {
        pushCalls += 1;
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          syncEpoch: "ep_w1c",
          serverCurrentSeq: 10,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
          })),
        } satisfies SyncPushResponse);
      },
      pull: () => Promise.resolve(pullResponse()),
    });
    const engine = new SyncEngine({
      namespace: "ns_w1c_schema",
      replicaStore: replica,
      outboxStore: outbox,
      transport,
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      requestTimeoutMs: 1_000,
    });
    await engine.start();
    await engine.syncNow();
    const state = engine.getState();
    expect(pushCalls).toBeGreaterThanOrEqual(1);
    expect(state.protocolMismatchBlocked).toBe(true);
    expect((await replica.getMeta())?.workspaceSchemaVersion).toBe(2);
    expect((await outbox.listMutations()).map((m) => m.status)).toEqual(["pending"]);
    await engine.stop();
  });

  test("pending local draft stays buffered when outbox persistence fails and flushes on the next attempt", async () => {
    const replica = new MemoryReplicaStore("ns_w1c_drafts");
    const outbox = new MemoryOutboxStore("ns_w1c_drafts");
    const engine = new SyncEngine({
      namespace: "ns_w1c_drafts",
      replicaStore: replica,
      outboxStore: outbox,
      transport: makeTransport({
        push: () => Promise.reject(new Error("offline")),
        pull: () => Promise.resolve(pullResponse()),
      }),
      initialOnline: false,
      localDebounceMs: 60_000,
    });
    await engine.start();
    const originalRunAtomic = outbox.runAtomicOutboxTx.bind(outbox);
    let failOnce = true;
    outbox.runAtomicOutboxTx = async (fn) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("disk temporarily unavailable");
      }
      return originalRunAtomic(fn);
    };
    engine.enqueueDraftContent({
      documentId: DOC_ID,
      baseVersion: 1,
      baseContentSha256: "a".repeat(64),
      contentMarkdown: "draft that must survive a failed outbox write",
    });
    let flushError: unknown = null;
    try {
      await engine.flushLocalDraftsNow();
    } catch (error) {
      flushError = error;
    }
    expect(flushError).toBeInstanceOf(Error);
    expect((flushError as Error).message).toContain("disk temporarily unavailable");
    expect(await outbox.listMutations()).toHaveLength(0);

    // Next flush must retry the retained pendingLocalDrafts entry and persist it durably.
    outbox.runAtomicOutboxTx = originalRunAtomic;
    await engine.flushLocalDraftsNow();
    const persisted = await outbox.listMutations();
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.op.op).toBe("prose.patch");
    if (persisted[0]?.op.op === "prose.patch") {
      expect(persisted[0].op.contentMarkdown).toBe("draft that must survive a failed outbox write");
    }
    await engine.stop();
  });

  test("checksum phase sends protocolVersion and blocks D5 permanently on PROTOCOL_VERSION_MISMATCH (background & manual)", async () => {
    // Background sync cycle checksum mismatch
    const replicaBg = new MemoryReplicaStore("ns_w1c_chk_bg");
    const outboxBg = new MemoryOutboxStore("ns_w1c_chk_bg");
    await replicaBg.putMeta({ ...readyMeta(), lastChecksumAt: null });
    let capturedProtocolVersion: number | undefined;
    let checksumCalls = 0;
    let selfHealCalls = 0;
    const origResetBg = replicaBg.selfHealReset.bind(replicaBg);
    replicaBg.selfHealReset = () => {
      selfHealCalls += 1;
      return origResetBg();
    };
    const engineBg = new SyncEngine({
      namespace: "ns_w1c_chk_bg",
      replicaStore: replicaBg,
      outboxStore: outboxBg,
      transport: {
        push: () => Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          workspaceSchemaVersion: 1,
          syncEpoch: "ep_w1c",
          serverCurrentSeq: 10,
          results: [],
        }),
        pull: () => Promise.resolve(pullResponse()),
        checksums: (req) => {
          checksumCalls += 1;
          capturedProtocolVersion = req.protocolVersion;
          return Promise.reject(protocolMismatchError());
        },
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 0,
      requestTimeoutMs: 1_000,
    });
    await engineBg.start();
    await engineBg.syncNow();
    expect(checksumCalls).toBe(1);
    expect(capturedProtocolVersion).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    expect(selfHealCalls).toBe(0);
    expect(engineBg.getState().protocolMismatchBlocked).toBe(true);
    expect(engineBg.getState().blockedReason).toBe("protocol_version_mismatch");
    expect(engineBg.getState().deadLetterCount).toBe(0);
    await engineBg.stop();

    // Manual verifyAndRepairReplica checksum mismatch
    const replicaManual = new MemoryReplicaStore("ns_w1c_chk_manual");
    const outboxManual = new MemoryOutboxStore("ns_w1c_chk_manual");
    await replicaManual.putMeta({ ...readyMeta(), lastChecksumAt: null });
    const engineManual = new SyncEngine({
      namespace: "ns_w1c_chk_manual",
      replicaStore: replicaManual,
      outboxStore: outboxManual,
      transport: {
        push: () => Promise.reject(new Error("unused")),
        pull: () => Promise.resolve(pullResponse()),
        checksums: () => Promise.reject(protocolMismatchError()),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      requestTimeoutMs: 1_000,
    });
    await engineManual.start();
    let caught: unknown = null;
    try {
      await engineManual.verifyAndRepairReplica();
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: PROTOCOL_VERSION_MISMATCH });
    expect(engineManual.getState().protocolMismatchBlocked).toBe(true);
    expect(engineManual.getState().deadLetterCount).toBe(0);
    await engineManual.stop();
  });

  test("bootstrap hot and full stages block D5 without selfHealReset or retry loop when server returns incompatible protocolVersion", async () => {
    for (const stage of ["hot", "full"] as const) {
      const replica = new MemoryReplicaStore(`ns_w1c_boot_${stage}`);
      const outbox = new MemoryOutboxStore(`ns_w1c_boot_${stage}`);
      await outbox.enqueue(docPatchRecord());
      let pullCalls = 0;
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const engine = new SyncEngine({
        namespace: `ns_w1c_boot_${stage}`,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: () => Promise.reject(new Error("should not push when bootstrap blocked")),
          pull: (req) => {
            pullCalls += 1;
            if (stage === "hot" && req.mode === "bootstrap_hot") {
              return Promise.resolve(pullResponse({ protocolVersion: 2 }));
            }
            if (stage === "full" && req.mode === "bootstrap_full") {
              return Promise.resolve(pullResponse({ protocolVersion: 2 }));
            }
            return Promise.resolve(pullResponse({ hasMore: false, nextCursor: null }));
          },
        }),
        initialOnline: true,
        fallbackPullIntervalMs: 0,
        requestTimeoutMs: 1_000,
      });
      await engine.start();
      await engine.syncNow();
      expect(pullCalls, stage).toBe(stage === "hot" ? 1 : 2);
      expect(selfHealCalls, stage).toBe(0);
      expect(engine.getState().protocolMismatchBlocked, stage).toBe(true);
      expect(engine.getState().blockedReason, stage).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion, stage).toBe(2);
      expect(engine.getState().deadLetterCount, stage).toBe(0);
      const pending = await outbox.listMutations();
      expect(pending.map((m) => [m.status, m.retryCount]), stage).toEqual([["pending", 0]]);
      await engine.stop();
    }
  });
});
