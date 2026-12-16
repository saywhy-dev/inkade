import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  ENTITY_TYPE_MANIFEST_HASH,
  PROTOCOL_VERSION_MISMATCH,
  SYNC_SCHEMA_VERSION,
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
    protocolVersion: SYNC_SCHEMA_VERSION,
    workspaceSchemaVersion: overrides?.workspaceSchemaVersion ?? 1,
  };
}

function pullResponse(overrides?: Partial<SyncPullResponse>): SyncPullResponse {
  return {
    protocolVersion: SYNC_SCHEMA_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 1,
    serverInstanceId: "srv_w1c",
    syncEpoch: "ep_w1c",
    serverCurrentSeq: 10,
    scopeHash: "scope_w1c",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 10,
    ...overrides,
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
        protocolVersion: SYNC_SCHEMA_VERSION,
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
          protocolVersion: SYNC_SCHEMA_VERSION,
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
});
