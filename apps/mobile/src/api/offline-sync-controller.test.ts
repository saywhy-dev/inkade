import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  type SyncPushResponse,
  type SyncPullResponse,
} from "@inkade/core";
import { InkadeClient, type FetchLike, type WhoAmIScopeResponse } from "@inkade/sdk";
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

function createInMemorySharedStores(): Promise<MobileSharedSyncStores> {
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
    createMobileSharedSyncStores(executor, "ns_test_ctrl"),
  );
}

function buildPullResponse(seq = 1): SyncPullResponse {
  return {
    protocolVersion: 2,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_1",
    syncEpoch: "ep_1",
    serverCurrentSeq: seq,
    scopeHash: "sc_1",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: seq,
  };
}

describe("@inkade/mobile offline-sync-controller", () => {
  test("single-flight lock replays queued mutation only once across concurrent flushOfflineQueueNow calls", async () => {
    const stores = await createInMemorySharedStores();
    await stores.replicaStore.putMeta({
      key: "primary",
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
        kind: "document.patch_meta",
        entityId: asDocumentId("doc_sf_1"),
        patch: { title: "Single Flight Title" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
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
          protocolVersion: 2,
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
        kind: "document.update_content",
        entityId: asDocumentId("doc_409"),
        baseVersion: 1,
        contentMarkdown: "local edit",
        contentSha256: sha256Hex("local edit"),
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    await stores.outboxStore.enqueue({
      mutationId: "mut_rejected",
      clientId: "cli_mobile_test",
      clientSeq: 2,
      partitionKey: "doc:doc_403",
      dependsOn: [],
      op: {
        kind: "document.create",
        entityId: asDocumentId("doc_403"),
        input: {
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
          protocolVersion: 2,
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
        kind: "document.patch_meta",
        entityId: asDocumentId("doc_err"),
        patch: { title: "Boom" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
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
          protocolVersion: 2,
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
          kind: "daily.append",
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
      },
      {
        mutationId: "1b",
        clientId: "cli_1",
        clientSeq: 2,
        partitionKey: "daily:2026-12-01",
        dependsOn: ["2"],
        op: {
          kind: "daily.append",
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
          kind: "daily.append",
          entityId: "daily:2026-12-01",
          date: "2026-12-01",
          nodeId: "nod_2" as never,
          input: { contentMarkdown: "b" },
        },
        errorCode: "BAD_REQUEST",
        errorMessage: "Bad payload",
        failedAt: "2026-12-01T00:00:01.000Z",
        retryable: false,
      },
    ];
    // blocked_by_dependency is excluded from actionable pendingCount
    expect(countOfflineMutationBuckets(mutations, deadLetters)).toEqual({
      pendingCount: 1,
      deadLetterCount: 1,
    });
  });
});
