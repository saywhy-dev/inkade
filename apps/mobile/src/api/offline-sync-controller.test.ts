import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  type SyncPushResponse,
  type SyncPullResponse,
} from "@inkade/core";
import {
  InkadeClient,
  inkadeQueryKeys,
  queryCollectionKey,
  type FetchLike,
  type InvalidationSink,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import {
  createSdkSyncTransport,
  SyncEngine,
  type DeadLetterRecord,
  type OutboxMutationRecord,
  type SyncTransport,
} from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import { createMobileHttpTransport } from "./mobile-http-transport.ts";
import {
  countOfflineMutationBuckets,
  createOfflineSyncController,
} from "./offline-sync-controller.ts";

function createTestSyncTransport(
  baseUrl: string,
  token: string | null | undefined,
  fetchImpl: FetchLike,
): SyncTransport {
  const http = createMobileHttpTransport({
    getServerBaseUrl: () => baseUrl,
    getSecureToken: () => token ?? null,
    fetchImpl,
  });
  return createSdkSyncTransport(
    new InkadeClient({
      baseUrl,
      preferJsonAttachmentUpload: true,
      fetch: http.fetch,
    }),
  );
}

const TEST_WHOAMI: WhoAmIScopeResponse = createOfflineFallbackWhoami("token");

function createInMemorySharedStores(namespace = "ns_test_ctrl"): Promise<MobileSharedSyncStores> {
  const db = new Database(":memory:");
  const expoDb: ExpoSqliteDatabaseLike = {
    execAsync(source) {
      db.exec(source);
      return Promise.resolve();
    },
    runAsync(source, params) {
      const res = db.query(source).run(...params);
      return Promise.resolve({
        changes: res.changes,
        lastInsertRowId: Number(res.lastInsertRowid),
      });
    },
    getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> {
      return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
    },
    getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> {
      return Promise.resolve(db.query(source).all(...params) as T[]);
    },
  };
  const executor = createExpoSqliteExecutor(expoDb);
  return ensureSqliteSyncSchema(executor).then(() =>
    createMobileSharedSyncStores(executor, namespace),
  );
}

function buildPullResponse(seq = 1): SyncPullResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    workspaceSchemaVersion: 1,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_1",
    syncEpoch: "ep_1",
    serverCurrentSeq: seq,
    bootstrapStartSeq: null,
    scopeHash: "sc_1",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: seq,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

describe("@inkade/mobile offline-sync-controller", () => {
  test("single-flight lock replays queued mutation only once across concurrent flushOfflineQueueNow calls", async () => {
    const stores = await createInMemorySharedStores();
    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await stores.outboxStore.enqueue({
      mutationId: "mut_single_flight",
      clientId: "cli_mobile_test",
      clientSeq: 1,
      partitionKey: "doc:doc_sf_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_sf_1"),
        patch: { title: "Single Flight Title" },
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
    });

    let pushCalls = 0;
    let releasePush!: () => void;
    const pushGate = new Promise<void>((resolve) => {
      releasePush = resolve;
    });

    const slowFetch: FetchLike = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        return new Response(
          JSON.stringify({
            workspaceId: asWorkspaceId("ws_1"),
            serverInstanceId: "srv_1",
            principalKind: "token",
            tokenId: "tok_1",
            userId: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/api/v1/sync/push")) {
        pushCalls += 1;
        await pushGate;
        const body: SyncPushResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_1",
          serverCurrentSeq: 2,
          results: [
            {
              mutationId: "mut_single_flight",
              status: "applied",
              entityType: "document",
              entityId: asDocumentId("doc_sf_1"),
              newVersion: 2,
              syncSeq: 2,
            },
          ],
        };
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/sync/pull")) {
        return new Response(JSON.stringify(buildPullResponse(2)), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ syncEpoch: "ep_1", serverCurrentSeq: 2, stale: false, buckets: [] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const syncTransitions: Array<{ syncing: boolean; pending: number; dead: number }> = [];
    let appliedBatches = 0;

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_sf",
        whoami: TEST_WHOAMI,
      }),
      createTransport: (baseUrl, _authMode, token) =>
        createTestSyncTransport(baseUrl, token, slowFetch),
      setSyncState: (syncing, pending, dead) => {
        syncTransitions.push({ syncing, pending, dead });
      },
      onApplied: () => {
        appliedBatches += 1;
      },
    });

    const p1 = controller.flushOfflineQueueNow(false);
    const p2 = controller.flushOfflineQueueNow(false);

    // Wait briefly so p1 enters syncNow() and stalls at pushGate.
    await new Promise((r) => setTimeout(r, 25));
    expect(controller.isFlushing()).toBe(true);

    releasePush();
    await Promise.all([p1, p2]);

    expect(pushCalls).toBe(1);
    expect(appliedBatches).toBe(1);
    expect(controller.isFlushing()).toBe(false);
    expect(syncTransitions.at(-1)).toEqual({ syncing: false, pending: 0, dead: 0 });
    expect(await stores.outboxStore.listMutations()).toHaveLength(0);
  });

  test("triggers onConflicts on version conflict and moves rejected mutation to dead-letter", async () => {
    const stores = await createInMemorySharedStores();
    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await stores.outboxStore.enqueue({
      mutationId: "mut_conflict",
      clientId: "cli_mobile_test",
      clientSeq: 1,
      partitionKey: "doc:doc_409",
      dependsOn: [],
      op: {
        op: "prose.patch",
        documentId: asDocumentId("doc_409"),
        baseVersion: 1,
        baseContentSha256: sha256Hex("server base"),
        contentMarkdown: "local edit",
        contentSha256: sha256Hex("local edit"),
        referencedAttachmentIds: [],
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
    });
    await stores.outboxStore.enqueue({
      mutationId: "mut_rejected",
      clientId: "cli_mobile_test",
      clientSeq: 2,
      partitionKey: "doc:doc_403",
      dependsOn: [],
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: asDocumentId("doc_403"),
        payload: {
          spaceId: asSpaceId("spc_forbidden"),
          kind: "clip",
          title: "Forbidden Note",
          contentMarkdown: "Denied",
        },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:01.000Z",
      updatedAt: "2026-12-01T00:00:01.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    const recordedConflicts: number[] = [];
    const recordedDeadLetters: number[] = [];
    const syncTransitions: Array<{ syncing: boolean; pending: number; dead: number }> = [];

    const mockFetch: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: asWorkspaceId("ws_1"),
              serverInstanceId: "srv_1",
              principalKind: "token",
              tokenId: "tok_1",
              userId: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/sync/push")) {
        const body: SyncPushResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_1",
          serverCurrentSeq: 1,
          results: [
            {
              mutationId: "mut_conflict",
              status: "conflict",
              entityType: "document",
              entityId: asDocumentId("doc_409"),
              conflict: {
                ancestorMarkdown: null,
                baseVersion: 1,
                serverVersion: 2,
                serverMarkdown: "server edit",
                localMarkdown: "local edit",
                reason: "overlapping_changes",
              },
            },
            {
              mutationId: "mut_rejected",
              status: "rejected",
              entityType: "document",
              entityId: asDocumentId("doc_403"),
              errorCode: "FORBIDDEN",
              errorMessage: "Space outside scope",
            },
          ],
        };
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(JSON.stringify(buildPullResponse(1)), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ syncEpoch: "ep_1", serverCurrentSeq: 1, stale: false, buckets: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_409",
        whoami: TEST_WHOAMI,
      }),
      createTransport: (baseUrl, _authMode, token) =>
        createTestSyncTransport(baseUrl, token, mockFetch),
      setSyncState: (syncing, pending, dead) => {
        syncTransitions.push({ syncing, pending, dead });
      },
      onConflicts: (count) => {
        recordedConflicts.push(count);
      },
      onDeadLetters: (newDead) => {
        recordedDeadLetters.push(newDead);
      },
    });

    await controller.flushOfflineQueueNow(false);

    expect(recordedConflicts).toEqual([1]);
    expect(recordedDeadLetters).toEqual([1]);
    expect(syncTransitions.at(-1)).toEqual({ syncing: false, pending: 1, dead: 1 });
    expect(SyncEngine).toBeDefined();
  });

  test("resets isSyncingQueue to false in finally when callback throws and counts mutation buckets", async () => {
    const stores = await createInMemorySharedStores();
    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_1",
      lastSeq: 1,
      scopeHash: "sc_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await stores.outboxStore.enqueue({
      mutationId: "mut_throw_1",
      clientId: "cli_mobile_test",
      clientSeq: 1,
      partitionKey: "doc:doc_err",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_err"),
        patch: { title: "Boom" },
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
    });

    const syncHistory: boolean[] = [];
    const okFetch: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: asWorkspaceId("ws_1"),
              serverInstanceId: "srv_1",
              principalKind: "token",
              tokenId: "tok_1",
              userId: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/sync/push")) {
        const body: SyncPushResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_1",
          serverCurrentSeq: 2,
          results: [
            {
              mutationId: "mut_throw_1",
              status: "applied",
              entityType: "document",
              entityId: asDocumentId("doc_err"),
              newVersion: 2,
              syncSeq: 2,
            },
          ],
        };
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(JSON.stringify(buildPullResponse(2)), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ syncEpoch: "ep_1", serverCurrentSeq: 2, stale: false, buckets: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_err",
        whoami: TEST_WHOAMI,
      }),
      createTransport: (baseUrl, _authMode, token) =>
        createTestSyncTransport(baseUrl, token, okFetch),
      setSyncState: (syncing) => {
        syncHistory.push(syncing);
      },
      onApplied: () => {
        throw new Error("Simulated query invalidation crash");
      },
    });

    const caught = await controller.flushOfflineQueueNow(false).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("Simulated query invalidation crash");
    expect(syncHistory).toContain(true);
    expect(syncHistory.at(-1)).toBe(false);
    expect(controller.isFlushing()).toBe(false);

    const mutations: OutboxMutationRecord[] = [
      {
        mutationId: "1",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "daily:2026-12-01",
        dependsOn: [],
        op: {
          op: "daily.append",
          entityId: "daily:2026-12-01",
          date: "2026-12-01",
          nodeId: "nod_1" as never,
          input: { contentMarkdown: "a" },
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
      },
      {
        mutationId: "1b",
        clientId: "cli_1",
        clientSeq: 2,
        partitionKey: "daily:2026-12-01",
        dependsOn: ["2"],
        op: {
          op: "daily.append",
          entityId: "daily:2026-12-01",
          date: "2026-12-01",
          nodeId: "nod_1b" as never,
          input: { contentMarkdown: "blocked child" },
        },
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-01T00:00:00.500Z",
        updatedAt: "2026-12-01T00:00:00.500Z",
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      },
    ];
    const deadLetters: DeadLetterRecord[] = [
      {
        mutationId: "2",
        clientId: "cli_1",
        clientSeq: 3,
        partitionKey: "daily:2026-12-01",
        dependsOn: [],
        op: {
          op: "daily.append",
          entityId: "daily:2026-12-01",
          date: "2026-12-01",
          nodeId: "nod_2" as never,
          input: { contentMarkdown: "b" },
        },
        errorCode: "BAD_REQUEST",
        errorMessage: "Bad payload",
        failedAt: "2026-12-01T00:00:01.000Z",
        retryable: false,
        groupId: null,
        derivedFromMutationId: null,
      },
    ];
    // blocked_by_dependency is excluded from actionable pendingCount
    expect(countOfflineMutationBuckets(mutations, deadLetters)).toEqual({
      pendingCount: 1,
      deadLetterCount: 1,
    });
  });

  test("ObjectReplicaController tracks conflicts and canonical aliases with scoped invalidations", async () => {
    const stores = await createInMemorySharedStores();
    const invalidatedKeys: Array<readonly unknown[]> = [];
    const sink: InvalidationSink = {
      invalidateQueries: (filters) => {
        if (filters.queryKey) {
          invalidatedKeys.push(filters.queryKey);
        }
      },
    };
    const fetchImpl: FetchLike = () =>
      Promise.resolve(
        new Response(JSON.stringify(buildPullResponse(1)), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => ({
        status: "connected",
        baseUrl: "https://inkade.example",
        authMode: "token",
        token: "tok_replica",
        whoami: TEST_WHOAMI,
      }),
      createTransport: (baseUrl, _authMode, token) =>
        createTestSyncTransport(baseUrl, token, fetchImpl),
      invalidationSink: sink,
      setSyncState: () => undefined,
    });

    const session = await controller.ensureActiveSession();
    expect(session).not.toBeNull();
    const replica = session!.replicaController;
    const clientDocId = asDocumentId("tmp_doc_mobile_1");
    const canonicalDocId = asDocumentId("doc_canonical_mobile_1");

    // Canonical aliases are ingested from the outbox without optimistic business writes.
    await stores.outboxStore.putAlias("document", clientDocId, canonicalDocId);
    await replica.refreshFromStores();
    expect(replica.resolveEntityId("document", clientDocId)).toBe(canonicalDocId);
    expect(replica.getSnapshot().canonicalRedirects[`document:${clientDocId}`]).toBe(canonicalDocId);

    // Conflict telemetry records, filters by entity type, normalizes aliases, and resolves.
    replica.recordConflict({
      entityType: "document",
      entityId: clientDocId,
      mutationId: "mut_conflict_mobile",
      reason: "Version mismatch",
      detectedAt: "2026-12-08T10:00:00.000Z",
    });
    expect(replica.listConflicts("document")).toHaveLength(1);
    expect(replica.listConflicts("document")[0]?.entityId).toBe(canonicalDocId);
    expect(replica.listConflicts("task")).toHaveLength(0);
    expect(replica.resolveConflict("document", clientDocId)).toBe(true);
    expect(replica.listConflicts("document")).toHaveLength(0);
    expect(replica.resolveConflict("document", clientDocId)).toBe(false);

    // P1-6: selfHealReset on observedReplicaStore invalidates document/task/project/custom-object prefixes
    invalidatedKeys.length = 0;
    await session!.observedReplicaStore.selfHealReset();
    const serialized = invalidatedKeys.map((k) => JSON.stringify(k));
    expect(serialized).toContain(JSON.stringify(inkadeQueryKeys.documentsPrefix()));
    expect(serialized).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));
    expect(serialized).toContain(JSON.stringify(inkadeQueryKeys.projectsPrefix()));
    expect(serialized).toContain(JSON.stringify(queryCollectionKey("custom-object")));

    // First-class SyncEngine.onLocalProjection notifies Mobile ObjectReplicaController directly on rollbackMergeReview
    invalidatedKeys.length = 0;
    const nowIso = "2026-12-08T10:05:00.000Z";
    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `document:${canonicalDocId}`,
        entityType: "document",
        entityId: canonicalDocId,
        spaceId: asSpaceId("spc_1"),
        scopeRootType: "document",
        scopeRootId: canonicalDocId,
        syncSeq: 6,
        version: 2,
        updatedAt: nowIso,
        data: {
          id: canonicalDocId,
          spaceId: "spc_1",
          kind: "article",
          title: "Merged",
          contentMarkdown: "merged body",
          version: 2,
        },
      },
    ]);
    await stores.outboxStore.putMergeReview({
      id: "mrev_mobile_proj_1",
      documentId: canonicalDocId,
      baseVersion: 1,
      mergedVersion: 2,
      baseContentMarkdown: "base body",
      mergedContentMarkdown: "merged body",
      orphanedCommentIds: [],
      mergedAt: nowIso,
      dismissed: false,
    });
    await session!.engine.rollbackMergeReview("mrev_mobile_proj_1");
    const rollbackSerialized = invalidatedKeys.map((k) => JSON.stringify(k));
    expect(rollbackSerialized).toContain(JSON.stringify(inkadeQueryKeys.document(canonicalDocId)));
    expect(rollbackSerialized).toContain(JSON.stringify(inkadeQueryKeys.revisions(canonicalDocId)));

    await controller.disposeSession();
  });

  test("MA1-08 & MA2-11: isolates workspace switches during in-flight flush and separates appliedCount from pullProgressed", async () => {
    const storesA = await createInMemorySharedStores("ns_ws_a");
    const storesB = await createInMemorySharedStores("ns_ws_b");
    let activeWorkspace: "a" | "b" = "a";
    let releaseWorkspaceAFetch!: () => void;
    const workspaceAFetchBlocked = new Promise<void>((resolve) => {
      releaseWorkspaceAFetch = resolve;
    });
    const fetchLog: string[] = [];
    const appliedEvents: Array<{
      readonly appliedCount: number;
      readonly pullProgressed: boolean | undefined;
    }> = [];

    const controller = createOfflineSyncController({
      getStores: () => (activeWorkspace === "a" ? storesA : storesB),
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: activeWorkspace === "a" ? "tok_a" : "tok_b",
        whoami: {
          ...TEST_WHOAMI,
          workspaceId: asWorkspaceId(activeWorkspace === "a" ? "ws_a" : "ws_b"),
        },
      }),
      createTransport: (baseUrl, _authMode, token) =>
        createTestSyncTransport(baseUrl, token, async (input) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          fetchLog.push(`${token}:${url}`);
          if (token === "tok_a" && url.includes("/api/v1/sync/pull")) {
            await workspaceAFetchBlocked;
            return new Response(JSON.stringify(buildPullResponse(0)), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (token === "tok_b" && url.includes("/api/v1/sync/pull")) {
            return new Response(JSON.stringify(buildPullResponse(2)), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      setSyncState: () => undefined,
      onApplied: (_state, opts) => {
        appliedEvents.push({
          appliedCount: opts.appliedCount,
          pullProgressed: opts.pullProgressed,
        });
      },
    });

    const flushAPromise = controller.flushOfflineQueueNow(false);
    // Wait a microtask so workspace A enters syncNow() and holds activeFlushPromise
    await Promise.resolve();
    await Promise.resolve();

    // Switch to workspace B while workspace A flush is still suspended
    activeWorkspace = "b";
    let settledB = false;
    const flushBPromise = controller.flushOfflineQueueNow(false).then(() => {
      settledB = true;
    });
    await Promise.resolve();
    expect(settledB).toBe(false);

    releaseWorkspaceAFetch();
    await Promise.all([flushAPromise, flushBPromise]);

    // Workspace B ran its own pull cycle (appliedCount === 0, pullProgressed === true) instead of piggybacking on A
    expect(fetchLog.some((entry) => entry.startsWith("tok_b:"))).toBe(true);
    expect(appliedEvents).toContainEqual({ appliedCount: 0, pullProgressed: true });
    await controller.disposeSession();
  });

  test("suppresses sync_engine_state and non-reset bootstrapping invalidations while preserving reset deltas", async () => {
    const stores = await createInMemorySharedStores("ns_boot_guard");
    const docBoot = asDocumentId("doc_boot_page_1");
    const docExtra = asDocumentId("doc_boot_extra");
    const spaceId = asSpaceId("spc_boot");

    const invalidatedKeys: string[] = [];
    const invalidationSink: InvalidationSink = {
      invalidateQueries: (opts) => {
        if (opts.queryKey) {
          invalidatedKeys.push(JSON.stringify(opts.queryKey));
        }
        return Promise.resolve();
      },
    };

    let pullCalls = 0;
    let releasePage2!: () => void;
    const page2Gate = new Promise<void>((resolve) => {
      releasePage2 = resolve;
    });

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => ({
        status: "connected",
        baseUrl: "http://127.0.0.1:3456",
        authMode: "token",
        token: "tok_boot_guard",
        whoami: TEST_WHOAMI,
      }),
      getIsOnline: () => true,
      createTransport: (baseUrl, _authMode, token) =>
        createTestSyncTransport(baseUrl, token, async (input) => {
          const url =
            typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/api/v1/sync/pull")) {
            pullCalls += 1;
            if (pullCalls === 1) {
              return new Response(
                JSON.stringify({
                  protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                  workspaceSchemaVersion: 1,
                  entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                  serverInstanceId: "srv_1",
                  syncEpoch: "ep_1",
                  serverCurrentSeq: 2,
                  bootstrapStartSeq: 2,
                  scopeHash: "sc_1",
                  entries: [
                    {
                      entityType: "document",
                      entityId: docBoot,
                      op: "put",
                      syncSeq: 1,
                      scopeRootType: "document",
                      scopeRootId: docBoot,
                      spaceId,
                      data: { id: docBoot, spaceId, title: "Page 1 Boot" },
                    },
                  ],
                  hasMore: true,
                  nextCursor: "page_2",
                  appliedSeq: 1,
                  rebootstrapRequired: false,
                  rebootstrapReason: null,
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            await page2Gate;
            return new Response(JSON.stringify(buildPullResponse(2)), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }),
      setSyncState: () => undefined,
      invalidationSink,
    });

    const session = await controller.ensureActiveSession();
    expect(session).not.toBeNull();
    const syncPromise = controller.flushOfflineQueueNow(true);

    // Wait until bootstrap page 1 has applied and pull is suspended at page 2 with phase="bootstrapping"
    for (let i = 0; i < 40 && pullCalls < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(pullCalls).toBe(2);
    expect(session!.engine.getState().phase).toBe("bootstrapping");

    // 1. suppressSyncEngineStateInvalidation=true + !isBootstrapping() kept invalidations empty during page 1
    expect(invalidatedKeys).toEqual([]);

    // 2. Manual settled upserts and deletes during bootstrapping must stay silent
    await session!.observedReplicaStore.applyEntriesMonotonic([
      {
        key: `document:${docExtra}`,
        entityType: "document",
        entityId: docExtra,
        spaceId,
        scopeRootType: "document",
        scopeRootId: docExtra,
        syncSeq: 2,
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        data: { id: docExtra, spaceId, title: "Mid-bootstrap extra" },
      },
    ]);
    await session!.observedReplicaStore.deleteByRoot("document", docExtra);
    await session!.observedReplicaStore.deleteEntity("document", docBoot);
    expect(invalidatedKeys).toEqual([]);

    // 3. Reset operations during bootstrapping MUST still propagate reset invalidations
    await session!.observedReplicaStore.selfHealReset();
    expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.documentsPrefix()));
    expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));

    invalidatedKeys.length = 0;
    await session!.observedReplicaStore.clearAll();
    expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.documentsPrefix()));

    // 4. Finish bootstrap and verify post-bootstrap delta invalidates normally
    releasePage2();
    await syncPromise;
    expect(session!.engine.getState().phase).toBe("idle");

    invalidatedKeys.length = 0;
    const postDoc = asDocumentId("doc_post_boot");
    await session!.observedReplicaStore.applyEntriesMonotonic([
      {
        key: `document:${postDoc}`,
        entityType: "document",
        entityId: postDoc,
        spaceId,
        scopeRootType: "document",
        scopeRootId: postDoc,
        syncSeq: 10,
        version: 1,
        updatedAt: "2026-12-01T00:00:00.000Z",
        data: { id: postDoc, spaceId, title: "Post-bootstrap delta" },
      },
    ]);
    expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(postDoc)));

    await controller.disposeSession();
  });
});
