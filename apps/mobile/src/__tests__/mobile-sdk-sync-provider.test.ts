import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_MAX_PROTOCOL_VERSION,
  type DocumentRecord,
  type OutlineNode,
  type Space,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@inkade/core";
import {
  inkadeQueryKeys,
  InkadeClient,
  type DailyOutlineResponse,
  type DraftStorageAdapter,
  type FetchLike,
  type PersistedDraftRecord,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import {
  isRealtimeReplicaFresh,
  useInkadeDocument,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "@inkade/client-runtime";
import { act } from "react";
import { createRoot, installMobileJsdomSession } from "../test-utils/rn-dom-queries.ts";
import {
  type MobileAppStateAdapter,
  type MobileAppStateValue,
  type MobileInteractionManagerLike,
} from "../providers/MobileSdkSyncProvider.tsx";
import { createSdkSyncTransport, type SyncTransport } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { createMobileHttpTransport } from "../api/mobile-http-transport.ts";
import {
  createConfiguredInkadeClient,
  createDisconnectedInkadeClient,
  DISCONNECTED_MOBILE_BASE_URL,
  disposeMobileSyncSession,
  purgeMobileLocalSessionData,
} from "../api/mobile-sync-runtime.ts";
import {
  createOfflineSyncController,
  getMobileConnectionSessionKey,
} from "../api/offline-sync-controller.ts";
import {
  hydrateMobileQueryClientFromSession,
  KeyboardHost,
  MobileSdkSyncProvider,
  resolveMobileSdkClient,
  resolveNativeKeyboardProvider,
  type KeyboardHostProps,
} from "../providers/index.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  listPersistedMobileNamespaceSnapshots,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import {
  createMobileDraftSafetyController,
  setMobileDraftSafetyControllerForTesting,
  type MobileSafetyDraftPayload,
} from "../storage/draft-safety-store.ts";
import {
  createMobilePlatformSessionAdapter,
  exportMobileProtocolMismatchEscapeArchive,
} from "../api/mobile-session-adapter.ts";
import { mobileZipArchiveCodec } from "../storage/zip-archive-codec.ts";
import { useAppStore, type ConnectionState } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";

function makeTestWhoami(overrides?: Partial<WhoAmIScopeResponse>): WhoAmIScopeResponse {
  return {
    ...createOfflineFallbackWhoami("token"),
    workspaceId: asWorkspaceId("ws_mobile_a"),
    serverInstanceId: "srv_mobile_a",
    principalKind: "token",
    tokenId: asApiTokenId("tok_mobile_a"),
    tokenName: "Mobile A",
    ...overrides,
  };
}

function createInMemoryMobileExecutor(): ReturnType<typeof createExpoSqliteExecutor> {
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
  return createExpoSqliteExecutor(expoDb);
}

async function createInMemoryMobileStores(
  namespace = "ns_mobile_provider_test",
): Promise<MobileSharedSyncStores> {
  const executor = createInMemoryMobileExecutor();
  await ensureSqliteSyncSchema(executor);
  return createMobileSharedSyncStores(executor, namespace);
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: "offlineFirst",
        retry: false,
      },
    },
  });
}

function createTestMobileSyncTransport(options: {
  readonly baseUrl: string;
  readonly token?: string | null | undefined;
  readonly isOnline?: (() => boolean) | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}): SyncTransport {
  const http = createMobileHttpTransport({
    getServerBaseUrl: () => options.baseUrl,
    getSecureToken: () => options.token ?? null,
    ...(options.isOnline ? { isOnline: options.isOnline } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  return createSdkSyncTransport(
    new InkadeClient({
      baseUrl: options.baseUrl,
      preferJsonAttachmentUpload: true,
      fetch: http.fetch,
    }),
  );
}

function buildPullResponse(seq: number): SyncPullResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    workspaceSchemaVersion: 1,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_mobile_a",
    syncEpoch: "ep_mobile_1",
    serverCurrentSeq: seq,
    scopeHash: "sc_mobile_1",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: seq,
    bootstrapStartSeq: null,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

afterEach(async () => {
  await disposeMobileSyncSession();
  useAppStore.getState().clearConnection();
  useAppStore.getState().setIsOnline(true);
});

describe("@inkade/mobile MobileSdkSyncProvider & single SyncEngine runtime", () => {
  test("resolves safe disconnected fallback client when unconfigured and configured client when connected", async () => {
    const fallbackClient = createDisconnectedInkadeClient();

    const nonConnectedStates: readonly ConnectionState[] = [
      { status: "booting" },
      { status: "unconfigured" },
      {
        status: "connecting",
        baseUrl: "https://notes.example.com",
        authMode: "token",
        token: "tok_connecting",
      },
      { status: "error", message: "Auth failed" },
    ];

    for (const state of nonConnectedStates) {
      const resolved = resolveMobileSdkClient(state, fallbackClient);
      expect(resolved.isConnected).toBe(false);
      expect(resolved.connectionKey).toBeNull();
      expect(resolved.client).toBe(fallbackClient);
      expect(resolved.client.getConnectionConfig().baseUrl).toBe(DISCONNECTED_MOBILE_BASE_URL);
    }

    const rejected = await fallbackClient.auth.whoami().catch((err: unknown) => err);
    expect(rejected).toBeInstanceOf(TypeError);

    const tokenConnected: ConnectionState = {
      status: "connected",
      baseUrl: "https://notes.example.com/",
      authMode: "token",
      token: "secret_token_1",
      whoami: makeTestWhoami(),
    };
    const resolvedToken = resolveMobileSdkClient(
      tokenConnected,
      fallbackClient,
      createConfiguredInkadeClient,
    );
    expect(resolvedToken.isConnected).toBe(true);
    expect(resolvedToken.connectionKey).toBe(getMobileConnectionSessionKey(tokenConnected));
    expect(resolvedToken.client.getConnectionConfig().baseUrl).toBe("https://notes.example.com");
    expect(resolvedToken.client.getConnectionConfig().token).toBe("secret_token_1");
    expect(resolvedToken.client.getConnectionConfig().preferJsonAttachmentUpload).toBe(true);

    const localAutoConnected: ConnectionState = {
      status: "connected",
      baseUrl: "http://10.0.2.2:3456",
      authMode: "local-auto",
      token: "ignored_in_local_auto",
      whoami: makeTestWhoami({ principalKind: "user", userId: asUserId("usr_1"), tokenId: null }),
    };
    const resolvedLocal = resolveMobileSdkClient(
      localAutoConnected,
      fallbackClient,
      createConfiguredInkadeClient,
    );
    expect(resolvedLocal.isConnected).toBe(true);
    expect(resolvedLocal.client.getConnectionConfig().baseUrl).toBe("http://10.0.2.2:3456");
    expect(resolvedLocal.client.getConnectionConfig().token).toBeUndefined();
  });

  test("shares the exact single SyncEngine instance across concurrent ensureActiveSession and flushOfflineQueueNow", async () => {
    const stores = await createInMemoryMobileStores("ns_shared_single");
    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_mobile_1",
      lastSeq: 1,
      scopeHash: "sc_mobile_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_mobile_a",
    });

    await stores.outboxStore.enqueue({
      mutationId: "mut_shared_1",
      clientId: "cli_mobile_shared",
      clientSeq: 1,
      partitionKey: "doc:doc_shared_1",
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: asDocumentId("doc_shared_1"),
        patch: { title: "Shared Engine Edit" },
      },
      status: "pending",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });

    let storesRequests = 0;
    let pushCount = 0;
    let online = false;

    const mockFetch: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: asWorkspaceId("ws_mobile_a"),
              serverInstanceId: "srv_mobile_a",
              principalKind: "token",
              tokenId: "tok_mobile_a",
              userId: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/sync/push")) {
        pushCount += 1;
        const body: SyncPushResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_mobile_1",
          serverCurrentSeq: 2,
          results: [
            {
              mutationId: "mut_shared_1",
              status: "applied",
              entityType: "document",
              entityId: asDocumentId("doc_shared_1"),
              newVersion: 2,
              syncSeq: 2,
            },
          ],
          workspaceSchemaVersion: 1,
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
          JSON.stringify({ syncEpoch: "ep_mobile_1", serverCurrentSeq: 2, stale: false, buckets: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    };

    const connection: ConnectionState = {
      status: "connected",
      baseUrl: "http://127.0.0.1:3456",
      authMode: "token",
      token: "tok_shared",
      whoami: makeTestWhoami(),
    };

    const controller = createOfflineSyncController({
      getStores: async () => {
        storesRequests += 1;
        await Promise.resolve();
        return stores;
      },
      getConnection: () => connection,
      getIsOnline: () => online,
      createTransport: (baseUrl, _authMode, token) =>
        createTestMobileSyncTransport({ baseUrl, token, fetchImpl: mockFetch }),
      setSyncState: () => {
        // Observed through SyncEngine state directly.
      },
    });

    let notifications = 0;
    const unsubscribe = controller.subscribeSession(() => {
      notifications += 1;
    });

    const [s1, s2] = await Promise.all([
      controller.ensureActiveSession(),
      controller.ensureActiveSession(),
    ]);

    expect(s1).not.toBeNull();
    expect(s1).toBe(s2);
    expect(storesRequests).toBe(1);
    expect(notifications).toBe(1);
    expect(controller.getActiveSession()?.engine).toBe(s1?.engine);
    expect(s1?.engine.getState().online).toBe(false);
    expect(pushCount).toBe(0);

    // Go online and flush queue: must reuse the exact same SyncEngine instance.
    online = true;
    await controller.flushOfflineQueueNow(true);

    expect(controller.getActiveSession()?.engine).toBe(s1?.engine);
    expect(storesRequests).toBe(1);
    expect(pushCount).toBe(1);
    expect(await stores.outboxStore.listMutations()).toHaveLength(0);

    unsubscribe();
    await controller.disposeSession();
    expect(controller.getActiveSession()).toBeNull();
  });

  test("hydrates mobileQueryClient directly from SQLite replica offline for instant zero-flash rendering", async () => {
    const stores = await createInMemoryMobileStores("ns_offline_hydrate");
    const spaceId = asSpaceId("spc_inbox");
    const articleId = asDocumentId("doc_offline_article");
    const dailyId = asDocumentId("doc_daily_20261208");
    const nodeId = asOutlineNodeId("nod_daily_1");
    const nowIso = "2026-12-08T08:00:00.000Z";

    await stores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_offline_1",
      lastSeq: 5,
      scopeHash: "sc_offline_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_765_180_800_000,
      lastPushAt: null,
      serverInstanceId: "srv_mobile_a",
    });

    const space: Space = {
      id: spaceId,
      workspaceId: asWorkspaceId("ws_mobile_a"),
      parentId: null,
      slug: "inbox",
      name: "Inbox",
      sortOrder: 0,
      archivedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    };

    const article: DocumentRecord = {
      id: articleId,
      workspaceId: asWorkspaceId("ws_mobile_a"),
      spaceId,
      kind: "article",
      visibility: "user",
      title: "Offline Architecture Notes",
      slug: "offline-architecture-notes",
      dailyDate: null,
      contentMarkdown: "# Offline First\n\nCached in SQLite.",
      contentText: "Offline First Cached in SQLite.",
      excerpt: "Offline First Cached in SQLite.",
      tags: ["mobile"],
      version: 3,
      pinned: true,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };

    const dailyDoc: DocumentRecord = {
      id: dailyId,
      workspaceId: asWorkspaceId("ws_mobile_a"),
      spaceId,
      kind: "outline",
      visibility: "user",
      title: "2026-12-08",
      slug: "daily-2026-12-08",
      dailyDate: "2026-12-08",
      contentMarkdown: "- Ship Wave 0 Slice B",
      contentText: "Ship Wave 0 Slice B",
      excerpt: "Ship Wave 0 Slice B",
      tags: [],
      version: 2,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };

    const dailyNode: OutlineNode = {
      id: nodeId,
      documentId: dailyId,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Ship Wave 0 Slice B",
      contentText: "Ship Wave 0 Slice B",
      noteMarkdown: "",
      noteText: "",
      checked: false,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };

    await stores.replicaStore.applyEntriesMonotonic([
      {
        key: `space:${spaceId}`,
        entityType: "space",
        entityId: spaceId,
        spaceId,
        scopeRootType: "space",
        scopeRootId: spaceId,
        syncSeq: 1,
        version: 1,
        updatedAt: nowIso,
        data: space,
      },
      {
        key: `document:${articleId}`,
        entityType: "document",
        entityId: articleId,
        spaceId,
        scopeRootType: "document",
        scopeRootId: articleId,
        syncSeq: 2,
        version: 3,
        updatedAt: nowIso,
        data: article,
      },
      {
        key: `document:${dailyId}`,
        entityType: "document",
        entityId: dailyId,
        spaceId,
        scopeRootType: "document",
        scopeRootId: dailyId,
        syncSeq: 3,
        version: 2,
        updatedAt: nowIso,
        data: dailyDoc,
      },
      {
        key: `outline_node:${nodeId}`,
        entityType: "outline_node",
        entityId: nodeId,
        spaceId,
        scopeRootType: "document",
        scopeRootId: dailyId,
        syncSeq: 4,
        version: 1,
        updatedAt: nowIso,
        data: dailyNode,
      },
    ]);

    let networkCalls = 0;
    const connection: ConnectionState = {
      status: "connected",
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_offline",
      whoami: makeTestWhoami(),
    };

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => connection,
      getIsOnline: () => false,
      createTransport: (baseUrl, _authMode, token) =>
        createTestMobileSyncTransport({
          baseUrl,
          token,
          isOnline: () => false,
          fetchImpl: () => {
            networkCalls += 1;
            return Promise.reject(new TypeError("Offline"));
          },
        }),
      setSyncState: () => {
        // Not needed for hydration assertions.
      },
    });

    const session = await controller.ensureActiveSession();
    expect(session).not.toBeNull();
    if (!session) throw new Error("Expected active session");

    const queryClient = createTestQueryClient();
    await hydrateMobileQueryClientFromSession(queryClient, session, false);

    expect(networkCalls).toBe(0);

    const spaces = queryClient.getQueryData<readonly Space[]>(inkadeQueryKeys.spaces(false));
    expect(spaces?.map((s) => s.id)).toEqual([spaceId]);

    const docs = queryClient.getQueryData<readonly { readonly id: string }[]>(
      inkadeQueryKeys.documents({}),
    );
    expect(docs?.map((d) => d.id).sort()).toEqual([dailyId, articleId].sort());

    const hydratedDoc = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(articleId));
    expect(hydratedDoc?.title).toBe("Offline Architecture Notes");
    expect(hydratedDoc?.contentMarkdown).toContain("Cached in SQLite.");

    const hydratedDaily = queryClient.getQueryData<DailyOutlineResponse>(
      inkadeQueryKeys.dailyOutline("2026-12-08"),
    );
    expect(hydratedDaily?.document.id).toBe(dailyId);
    expect(hydratedDaily?.nodes.map((n) => n.id)).toEqual([nodeId]);

    await controller.disposeSession();
  });

  test("disposes previous SyncEngine on server/account switch, disconnect, and mid-startup cancellation", async () => {
    const storesA = await createInMemoryMobileStores("ns_server_a");
    const storesB = await createInMemoryMobileStores("ns_server_b");

    let currentConnection: ConnectionState = {
      status: "connected",
      baseUrl: "https://server-a.example.com",
      authMode: "token",
      token: "tok_a",
      whoami: makeTestWhoami({ workspaceId: asWorkspaceId("ws_a"), serverInstanceId: "srv_a" }),
    };

    const controller = createOfflineSyncController({
      getStores: () =>
        currentConnection.status === "connected" && currentConnection.baseUrl.includes("server-b")
          ? storesB
          : storesA,
      getConnection: () => currentConnection,
      getIsOnline: () => false,
      createTransport: (baseUrl, _authMode, token) =>
        createTestMobileSyncTransport({ baseUrl, token, isOnline: () => false }),
      setSyncState: () => {
        // Tracked via session lifecycle assertions.
      },
    });

    const sessionA = await controller.ensureActiveSession();
    expect(sessionA).not.toBeNull();
    expect(sessionA?.namespace).toBe("ns_server_a");

    // Switch to Server B -> must replace SyncEngine with a distinct instance for Server B.
    currentConnection = {
      status: "connected",
      baseUrl: "https://server-b.example.com",
      authMode: "token",
      token: "tok_b",
      whoami: makeTestWhoami({ workspaceId: asWorkspaceId("ws_b"), serverInstanceId: "srv_b" }),
    };

    const sessionB = await controller.ensureActiveSession();
    expect(sessionB).not.toBeNull();
    expect(sessionB?.namespace).toBe("ns_server_b");
    expect(sessionB?.engine).not.toBe(sessionA?.engine);
    expect(sessionB?.connectionKey).not.toBe(sessionA?.connectionKey);

    // Disconnect -> must clear active session cleanly.
    currentConnection = { status: "unconfigured" };
    const afterDisconnect = await controller.ensureActiveSession();
    expect(afterDisconnect).toBeNull();
    expect(controller.getActiveSession()).toBeNull();

    // Mid-startup cancellation race: disposeSession() while getStores() is pending never publishes zombie engine.
    let releaseSlowStores!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowStores = resolve;
    });
    const slowConnection: ConnectionState = {
      status: "connected",
      baseUrl: "https://server-c.example.com",
      authMode: "token",
      token: "tok_c",
      whoami: makeTestWhoami({ workspaceId: asWorkspaceId("ws_c"), serverInstanceId: "srv_c" }),
    };
    const raceController = createOfflineSyncController({
      getStores: async () => {
        await slowGate;
        return storesA;
      },
      getConnection: () => slowConnection,
      getIsOnline: () => false,
      createTransport: (baseUrl, _authMode, token) =>
        createTestMobileSyncTransport({ baseUrl, token, isOnline: () => false }),
      setSyncState: () => {
        // Race verification only.
      },
    });

    const pendingStartup = raceController.ensureActiveSession();
    await raceController.disposeSession();
    releaseSlowStores();
    const raceResult = await pendingStartup;
    expect(raceResult).toBeNull();
    expect(raceController.getActiveSession()).toBeNull();
  });

  test("KeyboardHost and MobileSdkSyncProvider import and degrade cleanly in non-RN Bun environment", async () => {
    expect(typeof MobileSdkSyncProvider).toBe("function");
    expect(resolveNativeKeyboardProvider()).toBeNull();

    const child = React.createElement("mock-child", null, "ready");
    const passthrough = KeyboardHost({ children: child });
    expect(passthrough.props).toEqual({ children: child });

    const seenProps: KeyboardHostProps[] = [];
    const FakeNativeKeyboardProvider = (props: KeyboardHostProps): React.ReactElement => {
      seenProps.push(props);
      return React.createElement(React.Fragment, null, props.children);
    };

    const wrapped = KeyboardHost({
      children: child,
      enabled: true,
      preload: false,
      providerComponent: FakeNativeKeyboardProvider,
    });
    expect(wrapped.type).toBe(FakeNativeKeyboardProvider);
    expect(wrapped.props).toMatchObject({ enabled: true, preload: false, children: child });

    // Verify purgeMobileLocalSessionData cleans up cleanly without throwing in Bun.
    const purgeResult = await purgeMobileLocalSessionData();
    expect(purgeResult).toBeUndefined();
    expect(seenProps).toHaveLength(0);
  });

  test("D5 fail-closed guard blocks push on legacy SQLite outbox rows without silent dead-lettering", async () => {
    const executor = createInMemoryMobileExecutor();
    await ensureSqliteSyncSchema(executor);
    const stores = createMobileSharedSyncStores(executor, "ns_mobile_d5_guard");

    await executor.run(
      `INSERT INTO local_outbox_mutations (
        mutation_id, client_id, client_seq, partition_key, group_id,
        depends_on_json, op_json, status, retry_count, next_retry_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "mut_mobile_legacy_v2",
        "cli_mobile_legacy",
        1,
        "doc:doc_mobile_legacy",
        null,
        "[]",
        JSON.stringify({
          kind: "document.create",
          entityId: "doc_mobile_legacy",
          input: {
            spaceId: "spc_inbox",
            kind: "clip",
            title: "Legacy Offline Note",
            contentMarkdown: "Preserved until exported or discarded",
          },
        }),
        "pending",
        0,
        0,
        "2026-12-08T00:00:00.000Z",
        "2026-12-08T00:00:00.000Z",
      ],
    );

    let pushCount = 0;
    const blockedReasons: Array<string | null> = [];
    const connection: ConnectionState = {
      status: "connected",
      baseUrl: "https://server-d5.example.com",
      authMode: "token",
      token: "tok_d5",
      whoami: makeTestWhoami({ workspaceId: asWorkspaceId("ws_mobile_a"), serverInstanceId: "srv_mobile_a" }),
    };

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => connection,
      getIsOnline: () => true,
      createTransport: (baseUrl, _authMode, token) =>
        createTestMobileSyncTransport({
          baseUrl,
          token,
          isOnline: () => true,
          fetchImpl: (input) => {
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input.url;
            if (url.endsWith("/api/v1/sync/push")) {
              pushCount += 1;
            }
            return Promise.resolve(
              new Response(JSON.stringify(buildPullResponse(0)), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          },
        }),
      setSyncState: () => {
        // Guard state verified directly below.
      },
      onProtocolMismatchBlocked: (reason) => {
        blockedReasons.push(reason);
      },
    });

    const session = await controller.ensureActiveSession();
    expect(session).not.toBeNull();
    const blockedState = session!.engine.getState();
    expect(blockedState.protocolMismatchBlocked).toBe(true);
    expect(blockedState.blockedReason).toBe("legacy_outbox_mutations");
    expect(blockedReasons).toEqual(["legacy_outbox_mutations"]);

    const blockedError = await session!.engine.syncNow().catch((error: unknown) => error);
    expect(blockedError).toBeInstanceOf(Error);
    expect(blockedError instanceof Error ? blockedError.message : "").toContain(
      "Cannot execute syncNow while Sync V4 protocol mismatch guard is blocking recovery",
    );
    expect(await controller.flushOfflineQueueNow(true)).toBeUndefined();
    expect(await controller.flushOfflineQueueNow(false)).toBeUndefined();
    expect(pushCount).toBe(0);

    const remainingOutbox = await stores.outboxStore.listMutations();
    expect(remainingOutbox.map((m) => m.mutationId)).toEqual(["mut_mobile_legacy_v2"]);
    const deadLetters = await stores.outboxStore.listDeadLetters();
    expect(deadLetters).toHaveLength(0);

    const bundles = await session!.engine.exportAllNamespaceEscapeBundles();
    expect(bundles).toHaveLength(1);
    expect(bundles[0]?.mutations.map((m) => m.mutationId)).toEqual(["mut_mobile_legacy_v2"]);

    await session!.engine.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
    expect(session!.engine.getState().protocolMismatchBlocked).toBe(false);
    expect(await stores.outboxStore.listMutations()).toHaveLength(0);

    await controller.disposeSession();
  });

  test("[W3D P1-4b] Mobile SyncEngine isolates dirty inactive namespace diagnostics while active namespace syncs and closes inactive handles", async () => {
    // Verify listPersistedMobileNamespaceSnapshots degrades gracefully without expo-sqlite in Bun runtime
    expect(await listPersistedMobileNamespaceSnapshots("ns_mobile_clean_active")).toEqual([]);

    const activeExec = createInMemoryMobileExecutor();
    await ensureSqliteSyncSchema(activeExec);
    const activeStores = createMobileSharedSyncStores(activeExec, "ns_mobile_clean_active");
    await activeStores.replicaStore.putMeta({
      key: "primary",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      syncEpoch: "ep_mob_v3",
      lastSeq: 1,
      scopeHash: "sc_mob_v3",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: null,
      lastPushAt: null,
      serverInstanceId: "srv_mob_v3",
    });

    const inactiveExec = createInMemoryMobileExecutor();
    await ensureSqliteSyncSchema(inactiveExec);
    const inactiveStores = createMobileSharedSyncStores(inactiveExec, "ns_mobile_inactive_v2");
    await inactiveExec.run(
      `INSERT INTO local_outbox_mutations (
        mutation_id, client_id, client_seq, partition_key, group_id,
        depends_on_json, op_json, status, retry_count, next_retry_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "mut_mobile_inactive_v2",
        "cli_mob_inactive",
        1,
        "doc:doc_mob_inactive_v2",
        null,
        "[]",
        JSON.stringify({
          kind: "document.update_content",
          entityId: "doc_mob_inactive_v2",
          baseVersion: 1,
          contentMarkdown: "inactive V2 edit",
        }),
        "pending",
        0,
        0,
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z",
      ],
    );

    let closeCallCount = 0;
    const blockedReasons: Array<string | null> = [];
    const connection: ConnectionState = {
      status: "connected",
      baseUrl: "https://server-d5-inactive.example.com",
      authMode: "token",
      token: "tok_mobile_v3",
      whoami: makeTestWhoami(),
    };

    const controller = createOfflineSyncController({
      getStores: () => activeStores,
      getPersistedNamespaces: (activeNs) => {
        expect(activeNs).toBe("ns_mobile_clean_active");
        return [
          {
            namespace: "ns_mobile_inactive_v2",
            outboxStore: inactiveStores.outboxStore,
            replicaStore: inactiveStores.replicaStore,
            close: () => {
              closeCallCount += 1;
            },
          },
        ];
      },
      getConnection: () => connection,
      getIsOnline: () => true,
      createTransport: () =>
        createSdkSyncTransport(
          new InkadeClient({
            baseUrl: connection.baseUrl,
            fetch: () => Promise.reject(new Error("offline")),
          }),
        ),
      setSyncState: () => {
        // Guard state verified directly below.
      },
      onProtocolMismatchBlocked: (reason) => {
        blockedReasons.push(reason);
      },
    });

    const session = await controller.ensureActiveSession();
    expect(session).not.toBeNull();
    const state = session!.engine.getState();
    expect(state.protocolMismatchBlocked).toBe(false);
    expect(state.blockedReason).toBeNull();
    expect(blockedReasons).toEqual([]);
    expect(state.inactiveNamespaceDiagnostics).toHaveLength(1);
    expect(state.inactiveNamespaceDiagnostics?.[0]).toMatchObject({
      namespace: "ns_mobile_inactive_v2",
      active: false,
      incompatibleMutationCount: 1,
    });
    expect(closeCallCount).toBe(1);

    // Active discard must never cascade into the inactive namespace.
    await session!.engine.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
    expect((await inactiveStores.outboxStore.listMutations()).map((m) => m.mutationId)).toEqual([
      "mut_mobile_inactive_v2",
    ]);
    expect(session!.engine.getState().inactiveNamespaceDiagnostics).toHaveLength(1);

    const bundles = await session!.engine.exportAllNamespaceEscapeBundles();
    expect(bundles.map((b) => b.mutations.map((m) => m.mutationId))).toEqual([
      [],
      ["mut_mobile_inactive_v2"],
    ]);
    expect(closeCallCount).toBe(3);

    await controller.disposeSession();
  });

  test("merges DraftSafetyController drafts into mobile supplemental escape exports and protocol-mismatch archive", async () => {
    const persisted = new Map<string, PersistedDraftRecord<MobileSafetyDraftPayload>>();
    const storage: DraftStorageAdapter<MobileSafetyDraftPayload> = {
      saveDraft(record) {
        persisted.set(record.key, record);
      },
      loadDraft(_entityType, entityId) {
        return [...persisted.values()].find((record) => record.entityId === entityId) ?? null;
      },
      deleteDraft(_entityType, entityId) {
        for (const [key, record] of persisted) {
          if (record.entityId === entityId) persisted.delete(key);
        }
      },
      listDrafts() {
        return [...persisted.values()];
      },
    };
    const updatedAtMs = Date.UTC(2026, 11, 12, 8, 0, 0);
    const draftController = createMobileDraftSafetyController({ storage, debounceMs: 60_000 });
    draftController.markDirty({
      entityType: "document",
      entityId: asDocumentId("doc_mobile_escape_draft"),
      ownerKey: "user:usr_mobile_escape",
      payload: {
        docId: "doc_mobile_escape_draft",
        baseVersion: 2,
        markdown: "Unsaved mobile local prose",
        title: "Mobile Escape Draft",
        updatedAt: updatedAtMs,
      },
    });
    setMobileDraftSafetyControllerForTesting(draftController);
    try {
      const adapter = createMobilePlatformSessionAdapter(() => 1);
      const drafts = await adapter.exportSupplementalEscapeDrafts?.();
      expect(drafts).toEqual([
        {
          id: "draft:doc_mobile_escape_draft",
          title: "Mobile Escape Draft",
          contentMarkdown: "Unsaved mobile local prose",
          updatedAt: new Date(updatedAtMs).toISOString(),
        },
      ]);

      const result = await exportMobileProtocolMismatchEscapeArchive({
        bundles: [
          {
            exportedAt: "2026-12-12T08:00:00.000Z",
            namespace: "ns_mobile_escape",
            mutations: [],
            deadLetters: [],
            pendingBlobs: [],
          },
        ],
      });
      expect(result.supplementalDrafts).toBe(1);
      const entries = mobileZipArchiveCodec.unzip(result.bytes);
      expect(Object.keys(entries)).toContain("supplemental-drafts.json");
      const supplemental = JSON.parse(
        new TextDecoder().decode(entries["supplemental-drafts.json"]),
      ) as { readonly drafts: readonly { readonly contentMarkdown: string }[] };
      expect(supplemental.drafts[0]?.contentMarkdown).toBe("Unsaved mobile local prose");
      expect(Object.keys(entries).some((key) => key.startsWith("drafts/local-draft_doc_mobile_escape_draft"))).toBe(true);
    } finally {
      setMobileDraftSafetyControllerForTesting(null);
    }
  });

  test("MobileForegroundRealtimeBridge disconnects SSE on background/inactive, resumes with Last-Event-ID, and gates isRealtimeReplicaFresh until catchup pull completes", async () => {
    const stores = await createInMemoryMobileStores("ns_mob_fg_sse");
    await stores.replicaStore.applyEntriesMonotonic(
      [
        {
          key: "space:spc_fg_1",
          entityType: "space",
          entityId: asSpaceId("spc_fg_1"),
          spaceId: asSpaceId("spc_fg_1"),
          scopeRootType: "space",
          scopeRootId: asSpaceId("spc_fg_1"),
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-08T10:00:00.000Z",
          data: {
            id: asSpaceId("spc_fg_1"),
            workspaceId: asWorkspaceId("ws_mobile_a"),
            parentId: null,
            name: "Foreground",
            slug: "foreground",
            icon: "book",
            color: "sky",
            defaultKind: "article",
            guidanceDocId: null,
            sortOrder: 0,
            archivedAt: null,
            createdAt: "2026-12-08T10:00:00.000Z",
            updatedAt: "2026-12-08T10:00:00.000Z",
          } satisfies Space,
        },
      ],
      [],
      {
        key: "primary",
        syncEpoch: "ep_fg",
        lastSeq: 1,
        scopeHash: "sc_fg",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_mobile_a",
      },
    );

    let pullSeq = 1;
    let releasePull!: () => void;
    let gatePullPromise: Promise<void> | null = null;
    const connection: ConnectionState = {
      status: "connected",
      baseUrl: "https://fg-sse.example.com",
      authMode: "token",
      token: "tok_fg",
      whoami: makeTestWhoami(),
    };

    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => connection,
      getIsOnline: () => true,
      createTransport: () => ({
        push: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_fg",
            serverCurrentSeq: pullSeq,
            results: [],
            workspaceSchemaVersion: 1,
          }),
        pull: async (): Promise<SyncPullResponse> => {
          if (gatePullPromise) {
            await gatePullPromise;
          }
          pullSeq += 1;
          return {
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_mobile_a",
            syncEpoch: "ep_fg",
            serverCurrentSeq: pullSeq,
            scopeHash: "sc_fg",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: pullSeq,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          };
        },
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_fg",
            serverCurrentSeq: pullSeq,
            stale: false,
            buckets: [],
          }),
        uploadBlobChunk: () =>
          Promise.reject(new Error("uploadBlobChunk not used")),
        getOversizeEntity: () =>
          Promise.reject(new Error("getOversizeEntity not used")),
        uploadAttachment: () =>
          Promise.reject(new Error("uploadAttachment not used")),
      }),
      setSyncState: () => undefined,
    });

    const jsdom = installMobileJsdomSession();
    const prevConnection = useAppStore.getState().connection;
    const prevOnline = useAppStore.getState().isOnline;
    useAppStore.setState({ connection, isOnline: true });

    let appStateNow: MobileAppStateValue = "active";
    const appStateListeners = new Set<(next: MobileAppStateValue) => void>();
    const appStateAdapter: MobileAppStateAdapter = {
      getCurrentState: () => appStateNow,
      subscribe: (listener) => {
        appStateListeners.add(listener);
        return () => appStateListeners.delete(listener);
      },
    };
    const emitAppState = (next: MobileAppStateValue): void => {
      appStateNow = next;
      act(() => {
        for (const listener of appStateListeners) listener(next);
      });
    };

    const sseOpenCalls: Array<{ readonly lastEventId: string | null; readonly aborted: () => boolean }> = [];
    const realtimeFetch: FetchLike = (input, init) => {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const signal = init?.signal;
      const entry = {
        lastEventId: headers.get("last-event-id"),
        aborted: () => Boolean(signal?.aborted),
      };
      sseOpenCalls.push(entry);

      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          if (sseOpenCalls.length === 1) {
            const ev = {
              id: "42",
              seq: 42,
              type: "sync.poke",
              workspaceId: "ws_mobile_a",
              occurredAt: "2026-12-08T10:01:00.000Z",
              payload: { reason: "test", serverCurrentSeq: 42 },
            };
            ctrl.enqueue(new TextEncoder().encode(`id: 42\nevent: sync.poke\ndata: ${JSON.stringify(ev)}\n\n`));
          }
          signal?.addEventListener("abort", () => {
            try {
              ctrl.close();
            } catch {
              // intentional-fallback: stream already closed during teardown
            }
          });
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    };

    const syncCtxRef: { current: SyncEngineContextValue | null } = { current: null };
    const subtreeRenders = { count: 0 };
    function ChildProbe(): null {
      subtreeRenders.count += 1;
      syncCtxRef.current = useOptionalSyncEngine();
      return null;
    }

    const waitUntil = async (pred: () => boolean, label: string): Promise<void> => {
      const deadline = Date.now() + 2500;
      while (!pred()) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for: ${label}`);
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot(jsdom.container);
    let origTriggerPoke: (() => void) | null = null;
    let triggerPokeCount = 0;

    try {
      act(() => {
        root.render(
          React.createElement(MobileSdkSyncProvider, {
            appStateAdapter,
            children: React.createElement(ChildProbe),
            controller,
            createClient: () =>
              new InkadeClient({
                baseUrl: connection.baseUrl,
                token: connection.token ?? undefined,
              }),
            queryClient,
            realtimeFetch,
          }),
        );
      });

      await waitUntil(
        () =>
          syncCtxRef.current?.engine !== null &&
          sseOpenCalls.length >= 1 &&
          isRealtimeReplicaFresh(syncCtxRef.current),
        "mobile initial active SSE connected & fresh",
      );

      const rendersBeforeBackground = subtreeRenders.count;
      const engine = syncCtxRef.current!.engine!;
      origTriggerPoke = engine.triggerPoke.bind(engine);
      engine.triggerPoke = () => {
        triggerPokeCount += 1;
        origTriggerPoke!();
      };

      // Backgrounding immediately aborts open SSE connection and drops freshness.
      emitAppState("background");
      await waitUntil(
        () => Boolean(sseOpenCalls[0]?.aborted()) && !isRealtimeReplicaFresh(syncCtxRef.current),
        "background immediately disconnects SSE",
      );

      // Inactive intermediate step stays disconnected cleanly.
      emitAppState("inactive");
      expect(sseOpenCalls).toHaveLength(1);

      // Returning to active resumes SSE with Last-Event-ID=42, sets pendingCatchupPull=true & calls triggerPoke().
      const pokesBeforeResume = triggerPokeCount;
      gatePullPromise = new Promise<void>((resolve) => {
        releasePull = resolve;
      });
      emitAppState("active");

      await waitUntil(
        () => sseOpenCalls.length >= 2 && triggerPokeCount > pokesBeforeResume,
        "foreground resume reopens SSE and triggers catchup poke",
      );
      expect(sseOpenCalls[1]?.lastEventId).toBe("42");
      expect(syncCtxRef.current?.realtimeFreshness?.getSnapshot().pendingCatchupPull).toBe(true);
      expect(isRealtimeReplicaFresh(syncCtxRef.current)).toBe(false);

      // Release blocked pull -> freshness turns true once pull completes, with 0 provider subtree re-renders!
      releasePull();
      gatePullPromise = null;
      await waitUntil(() => isRealtimeReplicaFresh(syncCtxRef.current) === true, "fresh after catchup");
      expect(subtreeRenders.count).toBe(rendersBeforeBackground);
    } finally {
      act(() => {
        root.unmount();
      });
      await controller.disposeSession();
      useAppStore.setState({ connection: prevConnection, isOnline: prevOnline });
      jsdom.restore();
    }
  });

  test("Task 4.3: yields delta hydration via InteractionManager.runAfterInteractions without dropping queued updates", async () => {
    const stores = await createInMemoryMobileStores("ns_mob_yield_hydrate");
    const doc1Id = asDocumentId("doc_yield_1");
    const doc2Id = asDocumentId("doc_yield_2");
    const baseDoc = (id: typeof doc1Id, version: number, title: string): DocumentRecord => ({
      id,
      workspaceId: asWorkspaceId("ws_mobile_a"),
      spaceId: asSpaceId("spc_yield"),
      kind: "article",
      visibility: "user",
      title,
      slug: id,
      dailyDate: null,
      contentMarkdown: `# ${title}`,
      contentText: title,
      excerpt: title,
      tags: [],
      version,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-12-08T10:00:00.000Z",
      updatedAt: `2026-12-08T10:0${version}:00.000Z`,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    });

    await stores.replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${doc1Id}`,
          entityType: "document",
          entityId: doc1Id,
          spaceId: asSpaceId("spc_yield"),
          scopeRootType: "document",
          scopeRootId: doc1Id,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-08T10:01:00.000Z",
          data: baseDoc(doc1Id, 1, "Doc 1 Initial"),
        },
        {
          key: `document:${doc2Id}`,
          entityType: "document",
          entityId: doc2Id,
          spaceId: asSpaceId("spc_yield"),
          scopeRootType: "document",
          scopeRootId: doc2Id,
          syncSeq: 1,
          version: 1,
          updatedAt: "2026-12-08T10:01:00.000Z",
          data: baseDoc(doc2Id, 1, "Doc 2 Initial"),
        },
      ],
      [],
      {
        key: "primary",
        syncEpoch: "ep_yield",
        lastSeq: 1,
        scopeHash: "sc_yield",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        workspaceSchemaVersion: 1,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
        lastPullAt: Date.now(),
        lastPushAt: null,
        serverInstanceId: "srv_mobile_a",
      },
    );

    let pullSeq = 1;
    let pullStep = 0;
    let pullsEnabled = false;
    const connection: ConnectionState = {
      status: "connected",
      baseUrl: "https://yield.example.com",
      authMode: "token",
      token: "tok_yield",
      whoami: makeTestWhoami(),
    };
    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => connection,
      getIsOnline: () => true,
      createTransport: () => ({
        push: () =>
          Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_yield",
            serverCurrentSeq: pullSeq,
            results: [],
            workspaceSchemaVersion: 1,
          }),
        pull: (): Promise<SyncPullResponse> => {
          if (!pullsEnabled) {
            return Promise.resolve({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_mobile_a",
              syncEpoch: "ep_yield",
              serverCurrentSeq: pullSeq,
              scopeHash: "sc_yield",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: pullSeq,
              workspaceSchemaVersion: 1,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          pullStep += 1;
          if (pullStep === 1) {
            pullSeq = 2;
            return Promise.resolve({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_mobile_a",
              syncEpoch: "ep_yield",
              serverCurrentSeq: 2,
              scopeHash: "sc_yield",
              entries: [
                {
                  entityType: "document",
                  entityId: doc1Id,
                  op: "put",
                  syncSeq: 2,
                  spaceId: asSpaceId("spc_yield"),
                  scopeRootType: "document",
                  scopeRootId: doc1Id,
                  data: baseDoc(doc1Id, 2, "Doc 1 Updated Delta"),
                },
              ],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 2,
              workspaceSchemaVersion: 1,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          if (pullStep === 2) {
            pullSeq = 3;
            return Promise.resolve({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              serverInstanceId: "srv_mobile_a",
              syncEpoch: "ep_yield",
              serverCurrentSeq: 3,
              scopeHash: "sc_yield",
              entries: [
                {
                  entityType: "document",
                  entityId: doc2Id,
                  op: "put",
                  syncSeq: 3,
                  spaceId: asSpaceId("spc_yield"),
                  scopeRootType: "document",
                  scopeRootId: doc2Id,
                  data: baseDoc(doc2Id, 2, "Doc 2 Updated Delta"),
                },
              ],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 3,
              workspaceSchemaVersion: 1,
              bootstrapStartSeq: null,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            });
          }
          return Promise.resolve({
            protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            serverInstanceId: "srv_mobile_a",
            syncEpoch: "ep_yield",
            serverCurrentSeq: pullSeq,
            scopeHash: "sc_yield",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: pullSeq,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          });
        },
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_yield",
            serverCurrentSeq: pullSeq,
            stale: false,
            buckets: [],
          }),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      }),
      setSyncState: () => undefined,
    });

    const jsdom = installMobileJsdomSession();
    const prevConnection = useAppStore.getState().connection;
    const prevOnline = useAppStore.getState().isOnline;
    useAppStore.setState({ connection, isOnline: true });

    const deferredInteractions: Array<{ readonly task: () => void; cancelled: boolean }> = [];
    const interactionManager: MobileInteractionManagerLike = {
      runAfterInteractions: (task) => {
        const entry = { task, cancelled: false };
        deferredInteractions.push(entry);
        return {
          cancel: () => {
            entry.cancelled = true;
          },
        };
      },
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(inkadeQueryKeys.document(doc1Id), baseDoc(doc1Id, 1, "Doc 1 Initial"));
    queryClient.setQueryData(inkadeQueryKeys.document(doc2Id), baseDoc(doc2Id, 1, "Doc 2 Initial"));
    const syncCtxRef: { current: SyncEngineContextValue | null } = { current: null };
    function ObserverProbe(): null {
      syncCtxRef.current = useOptionalSyncEngine();
      useInkadeDocument(doc1Id, { enabled: true, staleTime: Infinity });
      useInkadeDocument(doc2Id, { enabled: true, staleTime: Infinity });
      return null;
    }

    const appStateAdapter: MobileAppStateAdapter = {
      getCurrentState: () => "active",
      subscribe: () => () => undefined,
    };
    const realtimeFetch: FetchLike = () =>
      Promise.resolve(
        new Response(new ReadableStream(), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
    const root = createRoot(jsdom.container);

    const waitUntil = async (pred: () => boolean, label: string): Promise<void> => {
      const deadline = Date.now() + 2500;
      while (!pred()) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for: ${label}`);
        }
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    try {
      act(() => {
        root.render(
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(MobileSdkSyncProvider, {
              appStateAdapter,
              children: React.createElement(ObserverProbe),
              controller,
              createClient: () =>
                new InkadeClient({
                  baseUrl: connection.baseUrl,
                  token: connection.token ?? undefined,
                  fetch: (input: RequestInfo | URL) => {
                    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
                    if (url.includes(doc1Id)) {
                      return Promise.resolve(
                        new Response(JSON.stringify({ document: baseDoc(doc1Id, 1, "Doc 1 Initial") }), {
                          status: 200,
                          headers: { "content-type": "application/json" },
                        }),
                      );
                    }
                    if (url.includes(doc2Id)) {
                      return Promise.resolve(
                        new Response(JSON.stringify({ document: baseDoc(doc2Id, 1, "Doc 2 Initial") }), {
                          status: 200,
                          headers: { "content-type": "application/json" },
                        }),
                      );
                    }
                    return Promise.resolve(
                      new Response(JSON.stringify({}), {
                        status: 200,
                        headers: { "content-type": "application/json" },
                      }),
                    );
                  },
                }),
              interactionManager,
              queryClient,
              realtimeFetch,
            }),
          ),
        );
      });

      await waitUntil(() => syncCtxRef.current?.engine !== null, "engine ready");
      const engine = syncCtxRef.current!.engine!;
      pullsEnabled = true;

      await engine.syncNow();
      await engine.syncNow();
      await waitUntil(
        () => deferredInteractions.length > 0,
        "InteractionManager deferred hydration",
      );
      await new Promise((r) => setTimeout(r, 70));

      // Animation still active -> cache MUST NOT preempt animation frames
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc1Id))?.version,
      ).toBe(1);
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc2Id))?.version,
      ).toBe(1);

      // Flush interaction callbacks once transition completes -> BOTH queued deltas hydrate!
      await act(async () => {
        while (deferredInteractions.length > 0) {
          const batch = deferredInteractions.splice(0, deferredInteractions.length);
          for (const item of batch) {
            if (!item.cancelled) item.task();
          }
          await new Promise((r) => setTimeout(r, 30));
        }
      });

      await waitUntil(
        () =>
          queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc1Id))?.version ===
            2 &&
          queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc2Id))?.version ===
            2,
        "all queued deltas hydrated after InteractionManager yield",
      );

      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc1Id))?.title,
      ).toBe("Doc 1 Updated Delta");
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(doc2Id))?.title,
      ).toBe("Doc 2 Updated Delta");
    } finally {
      act(() => {
        root.unmount();
      });
      await controller.disposeSession();
      useAppStore.setState({ connection: prevConnection, isOnline: prevOnline });
      jsdom.restore();
    }
  });
});
