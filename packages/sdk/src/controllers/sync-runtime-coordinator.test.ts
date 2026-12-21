import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, sha256Hex } from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  type LocalReplicaStore,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncEngine,
  type SyncEngineState,
} from "@inkade/sync-engine";
import { createSyncRuntimeCoordinator } from "./sync-runtime-coordinator.ts";

const DOC_1 = asDocumentId("doc_coord_1");
const SPC_1 = asSpaceId("spc_coord_1");

function makeDocEntity(
  documentId = DOC_1,
  syncSeq = 5,
  title = "Coordinated Doc",
): StoredSyncEntity {
  return {
    key: `document:${documentId}`,
    entityType: "document",
    entityId: documentId,
    spaceId: SPC_1,
    scopeRootType: "document",
    scopeRootId: documentId,
    syncSeq,
    version: 1,
    updatedAt: "2026-12-17T00:00:00.000Z",
    data: {
      id: documentId,
      spaceId: SPC_1,
      title,
      kind: "article",
    },
  };
}

function makeMutation(
  id: string,
  status: OutboxMutationRecord["status"] = "pending",
): OutboxMutationRecord {
  return {
    mutationId: id,
    clientId: "cli_coord",
    clientSeq: 1,
    partitionKey: `doc:${DOC_1}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: DOC_1,
      baseVersion: 1,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: "updated",
      contentSha256: sha256Hex("updated"),
      referencedAttachmentIds: [],
    },
    status,
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeStubEngine(initial: Partial<SyncEngineState> = {}): {
  readonly engine: SyncEngine;
  emit: (patch: Partial<SyncEngineState>) => void;
  getSubscriberCount: () => number;
} {
  let state: SyncEngineState = {
    namespace: "coord-test",
    clientId: "cli_coord",
    serverInstanceId: "srv_coord",
    syncEpoch: "ep_1",
    phase: "idle",
    online: true,
    isLeader: true,
    bootstrapComplete: true,
    lastSeq: 0,
    pendingCount: 0,
    inFlightCount: 0,
    conflictCount: 0,
    deadLetterCount: 0,
    pendingBlobCount: 0,
    mergeReviewCount: 0,
    lastSyncAt: null,
    lastError: null,
    quotaDegradedLevel: 0,
    droppedLegacyMutationsCount: 0,
    protocolMismatchBlocked: false,
    blockedReason: null,
    protocolMismatch: null,
    ...initial,
  };
  const listeners = new Set<(next: SyncEngineState) => void>();
  const engine = {
    getState: () => state,
    subscribe: (listener: (next: SyncEngineState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as unknown as SyncEngine;

  return {
    engine,
    emit: (patch) => {
      state = { ...state, ...patch };
      for (const listener of listeners) {
        listener(state);
      }
    },
    getSubscriberCount: () => listeners.size,
  };
}

describe("SyncRuntimeCoordinator", () => {
  test("enforces suppressSyncEngineStateInvalidation and coalesces store refreshes to counter changes only", async () => {
    const rawReplica = new MemoryReplicaStore("coord-coalesce");
    const rawOutbox = new MemoryOutboxStore("coord-coalesce");
    let listMutationsCalls = 0;
    const origListMutations = rawOutbox.listMutations.bind(rawOutbox);
    rawOutbox.listMutations = async (filter) => {
      listMutationsCalls += 1;
      return origListMutations(filter);
    };

    const invalidatedKeys: string[] = [];
    const coordinator = createSyncRuntimeCoordinator({
      replicaStore: rawReplica,
      outboxStore: rawOutbox,
      invalidationSink: {
        invalidateQueries: ({ queryKey }) => {
          invalidatedKeys.push(JSON.stringify(queryKey));
        },
      },
    });

    const stub = makeStubEngine({ phase: "idle", lastSeq: 1, pendingCount: 0 });
    const detach = coordinator.attachEngine(stub.engine);
    expect(stub.getSubscriberCount()).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(listMutationsCalls).toBe(1);
    expect(invalidatedKeys).toEqual([]);

    // Non-counter engine ticks (e.g. phase polling / lastSyncAt changes) must NOT refresh stores
    stub.emit({ phase: "syncing", lastSyncAt: "2026-12-17T00:01:00.000Z" });
    stub.emit({ phase: "idle", lastSyncAt: "2026-12-17T00:02:00.000Z" });
    stub.emit({ online: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(listMutationsCalls).toBe(1);
    expect(invalidatedKeys).toEqual([]);

    // Counter change (lastSeq advances / pendingCount changes) triggers one coalesced refresh
    stub.emit({ lastSeq: 2, pendingCount: 1 });
    stub.emit({ lastSeq: 3, inFlightCount: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(listMutationsCalls).toBeGreaterThanOrEqual(2);
    expect(listMutationsCalls).toBeLessThanOrEqual(3);
    expect(invalidatedKeys).toEqual([]);

    detach();
    coordinator.dispose();
  });

  test("silences non-reset replica changes while bootstrapping or outbox pending, while reset always penetrates", async () => {
    const rawReplica = new MemoryReplicaStore("coord-guard");
    const rawOutbox = new MemoryOutboxStore("coord-guard");
    const invalidatedKeys: string[] = [];

    let bootstrapping = true;
    const coordinator = createSyncRuntimeCoordinator({
      replicaStore: rawReplica,
      outboxStore: rawOutbox,
      isBootstrapping: () => bootstrapping,
      invalidationSink: {
        invalidateQueries: ({ queryKey }) => {
          invalidatedKeys.push(JSON.stringify(queryKey));
        },
      },
    });

    const stub = makeStubEngine({ phase: "bootstrapping", bootstrapComplete: false });
    coordinator.attachEngine(stub.engine);

    // 1. During bootstrapping, settled upserts and deletes are silenced
    await coordinator.observedReplicaStore.applyEntriesMonotonic([makeDocEntity(DOC_1, 10)]);
    expect(invalidatedKeys).toEqual([]);
    await coordinator.observedReplicaStore.deleteByRoot("document", DOC_1);
    expect(invalidatedKeys).toEqual([]);

    // 2. selfHealReset & clearAll ALWAYS penetrate bootstrapping
    await coordinator.observedReplicaStore.selfHealReset();
    expect(invalidatedKeys.length).toBeGreaterThan(0);
    invalidatedKeys.length = 0;

    bootstrapping = false;
    stub.emit({ phase: "idle", bootstrapComplete: true });

    // 3. Pending outbox (via observedOutboxStore or engine state) silences non-reset changes
    await coordinator.observedOutboxStore.enqueue(makeMutation("mut_pending_1"));
    expect(coordinator.hasPendingOutbox()).toBe(true);
    await coordinator.observedReplicaStore.applyEntriesMonotonic([makeDocEntity(DOC_1, 11)]);
    expect(invalidatedKeys).toEqual([]);

    // Reset still penetrates while outbox has pending items!
    await coordinator.observedReplicaStore.clearAll();
    expect(invalidatedKeys.length).toBeGreaterThan(0);
    invalidatedKeys.length = 0;

    // 4. Clearing pending outbox resumes normal replica change notifications
    await coordinator.observedOutboxStore.runAtomicOutboxTx(async (tx) => {
      await tx.deleteMutation("mut_pending_1");
    });
    stub.emit({ pendingCount: 0, inFlightCount: 0 });
    expect(coordinator.hasPendingOutbox()).toBe(false);

    await coordinator.observedReplicaStore.applyEntriesMonotonic([makeDocEntity(DOC_1, 12)]);
    expect(invalidatedKeys.some((k) => k.includes(DOC_1))).toBe(true);
    coordinator.dispose();
  });

  test("stale generation fence rejects fenced writes and drops delayed callbacks", async () => {
    const rawReplica = new MemoryReplicaStore("coord-fence");
    const rawOutbox = new MemoryOutboxStore("coord-fence");
    let currentGen = 1;
    let stateCallbacks = 0;

    const coordinator = createSyncRuntimeCoordinator({
      replicaStore: rawReplica,
      outboxStore: rawOutbox,
      isWriteAllowed: () => currentGen === 1,
      assertWriteAllowed: () => {
        if (currentGen !== 1) {
          throw new Error("stale-generation-blocked");
        }
      },
    });

    const stub = makeStubEngine({ lastSeq: 1 });
    coordinator.attachEngine(stub.engine, () => {
      stateCallbacks += 1;
    });
    expect(stateCallbacks).toBe(1);

    // Generation flips -> stale writer is blocked
    currentGen = 2;
    expect(coordinator.isWriteAllowed()).toBe(false);
    expect(
      coordinator.observedReplicaStore.applyEntriesMonotonic([makeDocEntity(DOC_1, 20)]),
    ).rejects.toThrow("stale-generation-blocked");
    expect(coordinator.observedReplicaStore.selfHealReset()).rejects.toThrow(
      "stale-generation-blocked",
    );
    expect(
      coordinator.observedOutboxStore.enqueue(makeMutation("mut_stale")),
    ).rejects.toThrow("stale-generation-blocked");
    expect(await rawReplica.getEntity("document", DOC_1)).toBeNull();

    // Delayed engine notifications & local projections no-op for stale generation
    stub.emit({ lastSeq: 2, conflictCount: 1 });
    expect(stateCallbacks).toBe(1);
    expect(coordinator.replicaController.getSnapshot().conflictCount).toBe(0);

    await coordinator.handleLocalProjection({
      kind: "merge_review_rollback",
      action: "rollback_merge_review",
      documentIds: [DOC_1],
    });
    expect(coordinator.replicaController.getSnapshot().conflicts).toEqual([]);

    // clearAll stays unfenced for cleanup disposal
    await coordinator.observedReplicaStore.clearAll();
    await coordinator.observedOutboxStore.clearAll();
    coordinator.dispose();
  });

  test("delegates optional replica store methods without prototype mutation and ingests outbox aliases on settle", async () => {
    const rawReplica: MemoryReplicaStore & LocalReplicaStore = new MemoryReplicaStore("coord-alias");
    const rawOutbox = new MemoryOutboxStore("coord-alias");
    let hasAnyCalled = 0;
    let queryByAstCalled = 0;
    let queryIdsCalled = 0;
    let getByKeysCalled = 0;
    rawReplica.hasAnyEntities = (entityTypes) => {
      hasAnyCalled += 1;
      return Promise.resolve((entityTypes ?? []).includes("document"));
    };
    const origQueryByAst = rawReplica.queryEntitiesByAst.bind(rawReplica);
    rawReplica.queryEntitiesByAst = (ast, scopeFilter) => {
      queryByAstCalled += 1;
      return origQueryByAst(ast, scopeFilter);
    };
    rawReplica.queryEntityIdsByAst = () => {
      queryIdsCalled += 1;
      return Promise.resolve({ entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null });
    };
    rawReplica.getEntitiesByKeys = () => {
      getByKeysCalled += 1;
      return Promise.resolve([]);
    };

    const coordinator = createSyncRuntimeCoordinator({
      replicaStore: rawReplica,
      outboxStore: rawOutbox,
    });

    // Explicit wrappers never inherit store prototypes.
    expect(Object.getPrototypeOf(coordinator.observedReplicaStore)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(coordinator.observedOutboxStore)).toBe(Object.prototype);
    expect(coordinator.observedReplicaStore).not.toBeInstanceOf(MemoryReplicaStore);
    expect(coordinator.observedOutboxStore).not.toBeInstanceOf(MemoryOutboxStore);

    await rawReplica.applyEntriesMonotonic([makeDocEntity(DOC_1, 30, "Canonical Title")]);
    expect(await coordinator.observedReplicaStore.hasAnyEntities?.(["document"])).toBe(true);
    expect(hasAnyCalled).toBe(1);

    const astPage = await coordinator.observedReplicaStore.queryEntitiesByAst?.(
      { entityTypes: ["document"], includeSystem: false, includeTrashed: false, limit: 10 },
      {},
    );
    expect(astPage?.items).toHaveLength(1);
    expect(queryByAstCalled).toBe(1);

    expect(
      await coordinator.observedReplicaStore.queryEntityIdsByAst?.(
        { entityTypes: ["document"], includeSystem: false, includeTrashed: false, limit: 10 },
        {},
      ),
    ).toEqual({ entityKeys: [], totalCount: 0, hasMore: false, nextCursor: null });
    expect(queryIdsCalled).toBe(1);

    expect(
      await coordinator.observedReplicaStore.getEntitiesByKeys?.([`document:${DOC_1}`]),
    ).toEqual([]);
    expect(getByKeysCalled).toBe(1);

    // Outbox aliases are ingested by the shared refresh and resolve canonical IDs.
    const tmpId = asDocumentId("doc_tmp_alias_1");
    await rawOutbox.putAlias("document", tmpId, DOC_1);
    await coordinator.settleAliasesFromOutbox();
    expect(coordinator.replicaController.resolveEntityId("document", tmpId)).toBe(DOC_1);
    expect(
      coordinator.replicaController.getSnapshot().canonicalRedirects[`document:${tmpId}`],
    ).toBe(DOC_1);

    // Optional methods missing on the raw store stay absent so engine fallbacks can detect them.
    const bareReplica = new MemoryReplicaStore("coord-bare");
    Object.defineProperty(bareReplica, "hasAnyEntities", { value: undefined, configurable: true });
    Object.defineProperty(bareReplica, "queryEntitiesByAst", { value: undefined, configurable: true });
    Object.defineProperty(bareReplica, "queryEntityIdsByAst", { value: undefined, configurable: true });
    Object.defineProperty(bareReplica, "getEntitiesByKeys", { value: undefined, configurable: true });
    const bareCoordinator = createSyncRuntimeCoordinator({
      replicaStore: bareReplica,
      outboxStore: new MemoryOutboxStore("coord-bare"),
    });
    expect("hasAnyEntities" in bareCoordinator.observedReplicaStore).toBe(false);
    expect("queryEntitiesByAst" in bareCoordinator.observedReplicaStore).toBe(false);
    expect("queryEntityIdsByAst" in bareCoordinator.observedReplicaStore).toBe(false);
    expect("getEntitiesByKeys" in bareCoordinator.observedReplicaStore).toBe(false);

    bareCoordinator.dispose();
    coordinator.dispose();
  });
});
