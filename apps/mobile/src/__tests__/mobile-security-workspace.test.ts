import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAttachmentId,
  asDocumentId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_MAX_PROTOCOL_VERSION,
  type SyncPullResponse,
} from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import {
  InkadeClient,
  inkadeQueryKeys,
  type FetchLike,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import { createSdkSyncTransport } from "@inkade/sync-engine";
import { ensureSqliteSyncSchema } from "@inkade/sync-engine/sqlite-adapter";
import {
  createConfiguredInkadeClient,
  executeSignOutMobileSession,
  getSharedMobileHttpTransport,
  mobileQueryClient,
  purgeMobileLocalSessionData,
  resolveMobileSyncNamespace,
  signOutOutcomeMessage,
  switchMobileWorkspace,
  type SignOutOutcome,
} from "../api/mobile-sync-runtime.ts";
import {
  executeSignOutWithLifecycle,
  getMobileSessionLifecycleController,
  handleMobileAuthLifecycleEvent,
  handleMobileBootstrapAuthError,
  hasMobileUnsyncedLocalWork,
  isMobileLifecycleWriteAllowed,
  reconcileMobileSessionFenceOnStartup,
  registerMobileLifecycleRuntimeHooks,
  resetMobileSessionLifecycleForTesting,
  resumeMobileSessionAfterRelogin,
} from "../api/mobile-session-lifecycle.ts";
import { resolveReconnectDisposition } from "../api/reconnect-disposition.ts";
import {
  buildMobileCrashDraftKvKey,
  createMobileCrashDraftStorageAdapter,
  getMobileDraftSafetyController,
  quiesceMobileDraftSafetyController,
  readIsolatedOwnerDrafts,
} from "../storage/draft-safety-store.ts";
import { resetSharedMobileHttpTransport } from "../api/mobile-client-factory.ts";
import { createMobileHttpTransport } from "../api/mobile-http-transport.ts";
import { createOfflineSyncController } from "../api/offline-sync-controller.ts";
import {
  MOBILE_KV_KEYS,
  MOBILE_KV_PREFIXES,
  MOBILE_THEME_PREF_KV_KEYS,
} from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import {
  getDocumentReadingProgress,
  registerReadingProgressCancelListener,
  saveDocumentReadingProgress,
} from "../storage/reading-progress.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  getSharedMobileSyncStores,
  resetMobileSqliteHandleRegistryForTesting,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami, loadCachedWhoami, saveCachedWhoami } from "../store/whoami-cache.ts";
import { THEME_PREF_SPECS } from "../theme/theme-prefs.ts";
import {
  getMockOfflineShellState,
  getMockSecureStoreValue,
  installExpoSecureStoreMock,
  installExpoSqliteMock,
  installOfflineShellNativeMock,
  openInMemoryExpoSqlite,
  resetMockOfflineShellState,
  resetMockSqliteDbs,
  resetRnMocks,
  setMockSecureStoreValue,
} from "../test-utils/rn-module-mocks.ts";

function makeWhoami(overrides?: Partial<WhoAmIScopeResponse>): WhoAmIScopeResponse {
  return {
    ...createOfflineFallbackWhoami("token"),
    workspaceId: asWorkspaceId("ws_alpha"),
    serverInstanceId: "srv_ent_1",
    principalKind: "token",
    tokenId: asApiTokenId("tok_mobile_99"),
    tokenName: "iPhone Pro",
    ...overrides,
  };
}

async function createMemoryStores(namespace: string): Promise<MobileSharedSyncStores> {
  const expoDb: ExpoSqliteDatabaseLike = openInMemoryExpoSqlite(`mem-helper-${namespace}.db`);
  const executor = createExpoSqliteExecutor(expoDb);
  await ensureSqliteSyncSchema(executor);
  return createMobileSharedSyncStores(executor, namespace);
}

function ensureExpoSqliteMock(): void {
  installExpoSecureStoreMock();
  installOfflineShellNativeMock();
  installExpoSqliteMock();
}

beforeEach(() => {
  resetRnMocks();
  resetMockSqliteDbs();
  resetMockOfflineShellState();
  resetMobileSessionLifecycleForTesting();
  ensureExpoSqliteMock();
});

afterEach(async () => {
  installExpoSqliteMock();
  installOfflineShellNativeMock();
  await purgeMobileLocalSessionData();
  useAppStore.getState().clearConnection();
  useAppStore.getState().setIsOnline(true);
  removeKvKey(MOBILE_KV_KEYS.locale);
  removeKvKey(MOBILE_KV_KEYS.haptics);
  resetMockSqliteDbs();
  resetMockOfflineShellState();
  resetMobileSessionLifecycleForTesting();
});

describe("@inkade/mobile sign-out revocation, full KV wipe & multi-workspace switching", () => {
  test("MOBILE_THEME_PREF_KV_KEYS stays 1:1 symmetric with THEME_PREF_SPECS", () => {
    const specKeys = Object.values(THEME_PREF_SPECS).map((spec) => spec.key).sort();
    const purgeKeys = [...MOBILE_THEME_PREF_KV_KEYS].sort();
    expect(purgeKeys).toEqual(specKeys);
  });

  test("signOutMobileSession revokes API token BEFORE clearing credentials and wipes all user-scoped KV keys", async () => {
    const events: string[] = [];
    const seenRequests: Array<{
      readonly method: string;
      readonly url: string;
      readonly workspace: string | null;
    }> = [];

    const whoami = makeWhoami({
      workspaceId: asWorkspaceId("ws_alpha"),
      principalKind: "token",
      tokenId: asApiTokenId("tok_revoke_me"),
    });
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret_live",
      whoami,
    });

    // Populate every user-scoped KV category + device-level keys + React Query cache
    saveDocumentReadingProgress("doc_secret_1", 0.68);
    writeKvString(`${MOBILE_KV_PREFIXES.readingProgress}.extra`, "legacy_progress");
    for (const themeKey of MOBILE_THEME_PREF_KV_KEYS) {
      writeKvString(themeKey, "custom_value");
    }
    writeKvString(`${MOBILE_KV_PREFIXES.themeLegacy}custom`, "dark");
    writeKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_123`, "unsaved private draft");
    writeKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_456`, "another draft");
    writeKvString(MOBILE_KV_KEYS.locale, "zh-CN");
    writeKvString(MOBILE_KV_KEYS.haptics, "true");
    mobileQueryClient.setQueryData(inkadeQueryKeys.spaces(false), [{ id: "spc_secret" }]);

    const mockFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenRequests.push({
        method: init?.method ?? "GET",
        url,
        workspace: headers.get("x-inkade-workspace"),
      });
      events.push(`http:${init?.method ?? "GET"}:${new URL(url).pathname}`);
      return Promise.resolve(
        new Response(JSON.stringify({ revoked: true, tokenId: "tok_revoke_me" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };

    let signedOutCalled = false;
    const outcome = await executeSignOutMobileSession(
      () => {
        signedOutCalled = true;
        events.push("onSignedOut");
      },
      {
        clientFactory: (baseUrl, authMode, token, workspaceId) =>
          new InkadeClient({
            baseUrl,
            ...(authMode === "token" && token ? { token } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            fetch: mockFetch,
          }),
        clearCredentialsFn: () => {
          events.push("clearCredentials");
          return Promise.resolve();
        },
        forceDiscardUnsynced: true,
      },
    );

    // Server revocation MUST happen BEFORE credential clear and sign-out callback
    expect(events).toEqual([
      "http:POST:/api/v1/tokens/self/revoke",
      "clearCredentials",
      "onSignedOut",
    ]);
    expect(outcome.remoteStatus).toBe("revoked");
    expect(outcome.localCleared).toBe(true);
    expect(signOutOutcomeMessage(outcome)).toBe(
      inkadeT("mobile.settings.signOutRemoteRevoked"),
    );
    expect(seenRequests[0]?.workspace).toBe("ws_alpha");
    expect(signedOutCalled).toBe(true);

    // All user-scoped KV keys & caches MUST be wiped
    expect(getDocumentReadingProgress("doc_secret_1")).toBe(0);
    expect(readKvString(MOBILE_KV_KEYS.readingProgress)).toBeNull();
    expect(readKvString(`${MOBILE_KV_PREFIXES.readingProgress}.extra`)).toBeNull();
    for (const themeKey of MOBILE_THEME_PREF_KV_KEYS) {
      expect(readKvString(themeKey)).toBeNull();
    }
    expect(readKvString(`${MOBILE_KV_PREFIXES.themeLegacy}custom`)).toBeNull();
    expect(readKvString(MOBILE_KV_KEYS.activeWorkspaceId)).toBeNull();
    expect(readKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_123`)).toBeNull();
    expect(readKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_456`)).toBeNull();
    expect(loadCachedWhoami()).toBeNull();
    expect(mobileQueryClient.getQueryData(inkadeQueryKeys.spaces(false))).toBeUndefined();
    expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
    expect(useAppStore.getState().activeWorkspaceId).toBeNull();

    // Device-level settings stay intact
    expect(readKvString(MOBILE_KV_KEYS.locale)).toBe("zh-CN");
    expect(readKvString(MOBILE_KV_KEYS.haptics)).toBe("true");
  });

  test("signOutMobileSession calls client.auth.signOut() for user principal and stays non-blocking offline or on hung server", async () => {
    const calledPaths: string[] = [];
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "local-auto",
      whoami: makeWhoami({
        principalKind: "user",
        userId: asUserId("usr_alice"),
        tokenId: null,
      }),
    });

    const sessionOutcome = await executeSignOutMobileSession(() => undefined, {
      clientFactory: (baseUrl) =>
        new InkadeClient({
          baseUrl,
          fetch: (input: string | URL | Request) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            calledPaths.push(new URL(url).pathname);
            return Promise.resolve(new Response(null, { status: 204 }));
          },
        }),
      clearCredentialsFn: () => Promise.resolve(),
    });
    expect(calledPaths).toEqual(["/api/auth/sign-out"]);
    // local-auto mode has no real remote session: a 204 no-op must never be shown as remote revocation.
    expect(sessionOutcome.remoteStatus).toBe("local_only_failed");
    expect(signOutOutcomeMessage(sessionOutcome)).toBe(
      inkadeT("mobile.settings.signOutLocalFailedToast"),
    );

    // Offline / hung server must never block sign-out beyond revokeTimeoutMs
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_hung",
      whoami: makeWhoami({ tokenId: asApiTokenId("tok_hung_id") }),
    });
    writeKvString(`${MOBILE_KV_PREFIXES.crashDraft}offline_doc`, "wipe me even offline");

    let cleared = false;
    let navigated = false;
    const startedAt = Date.now();
    const offlineOutcome = await executeSignOutMobileSession(
      () => {
        navigated = true;
      },
      {
        revokeTimeoutMs: 40,
        clientFactory: (baseUrl, _authMode, token) =>
          new InkadeClient({
            baseUrl,
            ...(token ? { token } : {}),
            fetch: () => new Promise<Response>(() => undefined),
          }),
        clearCredentialsFn: () => {
          cleared = true;
          return Promise.resolve();
        },
        forceDiscardUnsynced: true,
      },
    );
    const elapsedMs = Date.now() - startedAt;
    expect(elapsedMs).toBeLessThan(1_000);
    expect(cleared).toBe(true);
    expect(navigated).toBe(true);
    expect(offlineOutcome.remoteStatus).toBe("local_only_offline_or_timeout");
    expect(offlineOutcome.localCleared).toBe(true);
    expect(signOutOutcomeMessage(offlineOutcome)).toBe(
      inkadeT("mobile.settings.signOutLocalOfflineToast"),
    );
    expect(readKvString(`${MOBILE_KV_PREFIXES.crashDraft}offline_doc`)).toBeNull();
    expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
  });

  test("signOutMobileSession reports a 403 self-revoke refusal as owner-required local disconnect", async () => {
    const paths: string[] = [];
    let cleared = false;
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_owner_governed",
      whoami: makeWhoami({
        tokenId: asApiTokenId("tok_owner_governed_id"),
        scope: {
          permission: "admin",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: true,
          allowGovernanceMutation: true,
        },
      }),
    });

    const outcome: SignOutOutcome = await executeSignOutMobileSession(() => undefined, {
      clientFactory: (baseUrl, _authMode, token) =>
        new InkadeClient({
          baseUrl,
          ...(token ? { token } : {}),
          fetch: (input: string | URL | Request) => {
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            paths.push(new URL(url).pathname);
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    code: "FORBIDDEN",
                    message: "Owner governance required",
                    details: { requiresOwner: true },
                  },
                }),
                { status: 403, headers: { "content-type": "application/json" } },
              ),
            );
          },
        }),
      clearCredentialsFn: () => {
        cleared = true;
        return Promise.resolve();
      },
    });

    expect(paths).toEqual(["/api/v1/tokens/self/revoke"]);
    expect(cleared).toBe(true);
    expect(outcome.remoteStatus).toBe("local_only_requires_owner_revoke");
    expect(outcome.localCleared).toBe(true);
    const message = signOutOutcomeMessage(outcome);
    expect(message).toBe(inkadeT("mobile.settings.signOutLocalOwnerRevokeToast"));
    expect(message).not.toBe(inkadeT("mobile.settings.signOutRemoteRevoked"));
    expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
  });

  test("switchMobileWorkspace rotates X-Inkade-Workspace, updates whoami & SyncNamespace, isolates caches, and rolls back cleanly on 403", async () => {
    const wsA = asWorkspaceId("ws_alpha");
    const wsB = asWorkspaceId("ws_beta");
    const wsDenied = asWorkspaceId("ws_forbidden");

    const whoamiA = makeWhoami({ workspaceId: wsA, tokenName: "Alpha Token" });
    const whoamiB = makeWhoami({ workspaceId: wsB, tokenName: "Beta Token" });

    useAppStore.getState().setActiveWorkspaceId(wsA);
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_multi_ws",
      whoami: whoamiA,
    });

    const nsA = resolveMobileSyncNamespace();
    const storesByNs = new Map<string, MobileSharedSyncStores>();
    const getOrCreateStores = async (ns: string): Promise<MobileSharedSyncStores> => {
      const existing = storesByNs.get(ns);
      if (existing) return existing;
      const created = await createMemoryStores(ns);
      await created.replicaStore.putMeta({
        key: "primary",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        syncEpoch: `ep_${ns}`,
        lastSeq: 1,
        scopeHash: `sc_${ns}`,
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: null,
        lastPullAt: null,
        lastPushAt: null,
        serverInstanceId: "srv_ent_1",
      });
      storesByNs.set(ns, created);
      return created;
    };

    const requests: Array<{ readonly path: string; readonly workspace: string | null }> = [];
    const mockFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const path = new URL(url).pathname;
      const headers = new Headers(init?.headers);
      const wsHeader = headers.get("x-inkade-workspace");
      requests.push({ path, workspace: wsHeader });

      if (path === "/api/v1/whoami") {
        if (wsHeader === wsDenied) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ error: { code: "FORBIDDEN", message: "Not a member" } }),
              { status: 403, headers: { "content-type": "application/json" } },
            ),
          );
        }
        const payload = wsHeader === wsB ? whoamiB : whoamiA;
        return Promise.resolve(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (path === "/api/v1/sync/pull") {
        const pullRes: SyncPullResponse = {
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          workspaceSchemaVersion: 1,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_ent_1",
          syncEpoch: `ep_${resolveMobileSyncNamespace()}`,
          serverCurrentSeq: 2,
          bootstrapStartSeq: null,
          scopeHash: `sc_${resolveMobileSyncNamespace()}`,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 2,
          rebootstrapRequired: false,
          rebootstrapReason: null,
        };
        return Promise.resolve(
          new Response(JSON.stringify(pullRes), {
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

    const makeMockClient: typeof createConfiguredInkadeClient = (
      baseUrl,
      authMode,
      token,
      workspaceId,
    ) => {
      const http = createMobileHttpTransport({
        getServerBaseUrl: () => baseUrl,
        getSecureToken: () => (authMode === "token" ? (token ?? null) : null),
        getWorkspaceId: () => workspaceId ?? useAppStore.getState().activeWorkspaceId,
        fetchImpl: mockFetch,
      });
      return new InkadeClient({
        baseUrl,
        ...(authMode === "token" && token ? { token } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        preferJsonAttachmentUpload: true,
        fetch: http.fetch,
      });
    };

    const controller = createOfflineSyncController({
      getStores: () => getOrCreateStores(resolveMobileSyncNamespace()),
      getConnection: () => useAppStore.getState().connection,
      getIsOnline: () => useAppStore.getState().isOnline,
      createTransport: (baseUrl, authMode, token) =>
        createSdkSyncTransport(
          makeMockClient(baseUrl, authMode, token, useAppStore.getState().activeWorkspaceId),
        ),
      setSyncState: (syncing, pending, dead) => {
        useAppStore.getState().setSyncState(syncing, pending, dead);
      },
    });

    const sessionA = await controller.ensureActiveSession();
    expect(sessionA?.namespace).toBe(nsA);

    // Seed Workspace A query cache & capture shared transport for wsA
    mobileQueryClient.setQueryData(inkadeQueryKeys.spaces(false), [{ id: "spc_alpha_only" }]);
    const transportA = getSharedMobileHttpTransport("https://notes.example.com", "token", "tok_multi_ws");

    // 1. Forbidden workspace switch (403) MUST leave prior connection, caches, transport & session intact
    const deniedOk = await switchMobileWorkspace(wsDenied, {
      clientFactory: makeMockClient,
      controller,
    });
    expect(deniedOk).toBe(false);
    expect(useAppStore.getState().activeWorkspaceId).toBe(wsA);
    const connAfterDenied = useAppStore.getState().connection;
    expect(connAfterDenied.status).toBe("connected");
    if (connAfterDenied.status === "connected") {
      expect(connAfterDenied.whoami.workspaceId).toBe(wsA);
    }
    expect(mobileQueryClient.getQueryData(inkadeQueryKeys.spaces(false))).toEqual([
      { id: "spc_alpha_only" },
    ]);
    expect(controller.getActiveSession()).toBe(sessionA);
    expect(getSharedMobileHttpTransport("https://notes.example.com", "token", "tok_multi_ws")).toBe(
      transportA,
    );

    // 2. Valid workspace switch to wsB rotates X-Inkade-Workspace, clears caches, switches SyncNamespace, and pulls
    requests.length = 0;
    const switchedOk = await switchMobileWorkspace(wsB, {
      clientFactory: makeMockClient,
      controller,
    });
    expect(switchedOk).toBe(true);
    expect(useAppStore.getState().activeWorkspaceId).toBe(wsB);
    expect(readKvString(MOBILE_KV_KEYS.activeWorkspaceId)).toBe(wsB);
    const connAfterSwitch = useAppStore.getState().connection;
    expect(connAfterSwitch.status).toBe("connected");
    if (connAfterSwitch.status === "connected") {
      expect(connAfterSwitch.whoami.workspaceId).toBe(wsB);
    }
    expect(mobileQueryClient.getQueryData(inkadeQueryKeys.spaces(false))).toBeUndefined();

    const nsB = resolveMobileSyncNamespace();
    expect(nsB).not.toBe(nsA);
    const sessionB = controller.getActiveSession();
    expect(sessionB).not.toBeNull();
    expect(sessionB?.namespace).toBe(nsB);
    expect(sessionB?.engine).not.toBe(sessionA?.engine);

    // Shared HTTP transport rotates cleanly for the new active workspace
    const transportB = getSharedMobileHttpTransport("https://notes.example.com", "token", "tok_multi_ws");
    expect(transportB).not.toBe(transportA);

    // Both whoami probe and fresh sync pull carried X-Inkade-Workspace: ws_beta
    expect(requests.some((r) => r.path === "/api/v1/whoami" && r.workspace === wsB)).toBe(true);
    expect(requests.some((r) => r.path === "/api/v1/sync/pull" && r.workspace === wsB)).toBe(true);

    await controller.disposeSession();

    // 3. Disconnected state returns false safely
    useAppStore.getState().clearConnection();
    expect(await switchMobileWorkspace(wsA)).toBe(false);
  });
});

const UNSYNCED_DOC_ID = asDocumentId("doc_mobile_unsynced_guard");

function makePendingMutation(mutationId: string, status: "pending" | "conflict") {
  return {
    mutationId,
    clientId: "cli_mobile_guard",
    clientSeq: status === "pending" ? 1 : 2,
    partitionKey: `doc:${UNSYNCED_DOC_ID}`,
    dependsOn: [],
    op: {
      op: "prose.patch" as const,
      documentId: UNSYNCED_DOC_ID,
      baseVersion: 1,
      baseContentSha256: "f".repeat(64),
      contentMarkdown: `${mutationId} must never be destroyed by a silent sign-out.`,
      contentSha256: "0".repeat(64),
      referencedAttachmentIds: [],
    },
    status,
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail:
      status === "conflict"
        ? {
            entityId: UNSYNCED_DOC_ID,
            serverVersion: 2,
            serverContentMarkdown: "server body",
            localContentMarkdown: "local body",
            baseVersion: 1,
            reason: "content_changed",
            detectedAt: "2026-12-01T00:00:00.000Z",
          }
        : null,
  };
}

/** Seeds one pending mutation, one conflict, one dead letter and one staged attachment. */
async function seedUnsyncedOutboxWork(stores: MobileSharedSyncStores): Promise<void> {
  await stores.outboxStore.enqueue(makePendingMutation("mut_mobile_pending_1", "pending"));
  await stores.outboxStore.enqueue(makePendingMutation("mut_mobile_conflict_1", "conflict"));
  await stores.outboxStore.putDeadLetter({
    mutationId: "mut_mobile_dead_1",
    clientId: "cli_mobile_guard",
    clientSeq: 3,
    partitionKey: `doc:${UNSYNCED_DOC_ID}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: UNSYNCED_DOC_ID,
      baseVersion: 1,
      baseContentSha256: "f".repeat(64),
      contentMarkdown: "dead letter body",
      contentSha256: "1".repeat(64),
      referencedAttachmentIds: [],
    },
    errorCode: "VALIDATION_FAILED",
    errorMessage: "rejected",
    failedAt: "2026-12-01T00:00:00.000Z",
    retryable: false,
    groupId: null,
    derivedFromMutationId: null,
  });
  await stores.outboxStore.putPendingBlob({
    attachmentId: asAttachmentId("att_mobile_guard_1"),
    documentId: UNSYNCED_DOC_ID,
    filename: "guard.png",
    mimeType: "image/png",
    byteSize: 3,
    sha256: "2".repeat(64),
    bytes: new Uint8Array([1, 2, 3]),
    status: "pending_upload",
    createdAt: "2026-12-01T00:00:00.000Z",
    orphanedAt: null,
  });
}

function connectUnsyncedTokenSession(): void {
  useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
  useAppStore.getState().setConnectionReady({
    baseUrl: "https://notes.example.com",
    authMode: "token",
    token: "tok_unsynced_live",
    whoami: makeWhoami({ tokenId: asApiTokenId("tok_unsynced_live_id") }),
  });
}

function makeRecordingSignOutClient(events: string[], paths: string[]) {
  return (baseUrl: string, authMode: "token" | "local-auto", token?: string | null) =>
    new InkadeClient({
      baseUrl,
      ...(authMode === "token" && token ? { token } : {}),
      fetch: (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        paths.push(new URL(url).pathname);
        events.push(`http:POST:${new URL(url).pathname}`);
        return Promise.resolve(
          new Response(JSON.stringify({ revoked: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });
}

describe("P0-01 mobile sign-out blocks on unsynced SQLite work", () => {
  test("blocks sign-out with unsynced mutations, conflicts, dead letters and staged attachments and touches nothing", async () => {
    ensureExpoSqliteMock();
    connectUnsyncedTokenSession();
    const stores = await getSharedMobileSyncStores(resolveMobileSyncNamespace());
    await seedUnsyncedOutboxWork(stores);

    const events: string[] = [];
    const paths: string[] = [];
    const outcome = await executeSignOutMobileSession(
      () => {
        events.push("onSignedOut");
      },
      {
        clientFactory: makeRecordingSignOutClient(events, paths),
        clearCredentialsFn: () => {
          events.push("clearCredentials");
          return Promise.resolve();
        },
      },
    );

    expect(outcome.remoteStatus).toBe("blocked_unsynced");
    expect(outcome.localCleared).toBe(false);
    expect(outcome.unsynced).toMatchObject({
      blocked: true,
      pendingCount: 1,
      conflictCount: 1,
      deadLetterCount: 1,
      pendingBlobCount: 1,
      mergeReviewCount: 0,
      inspectionErrors: 0,
      totalCount: 4,
    });
    expect(signOutOutcomeMessage(outcome)).toBe(
      inkadeT("mobile.settings.signOutBlockedUnsyncedToast", { count: 4 }),
    );

    // No remote revocation, no credential clear, no local purge, no connection reset, no callback.
    expect(paths).toEqual([]);
    expect(events).toEqual([]);
    expect(useAppStore.getState().connection.status).toBe("connected");
    expect(useAppStore.getState().activeWorkspaceId).toBe(asWorkspaceId("ws_alpha"));
    expect(await stores.outboxStore.listMutations()).toHaveLength(2);
    expect(await stores.outboxStore.listDeadLetters()).toHaveLength(1);
    expect(await stores.outboxStore.listPendingBlobs()).toHaveLength(1);
  });

  test("blocks sign-out on unsynced work left in a historical namespace the current session never opened", async () => {
    ensureExpoSqliteMock();
    connectUnsyncedTokenSession();
    const historical = await getSharedMobileSyncStores("ns_mobile_guard_historical");
    await historical.outboxStore.enqueue(makePendingMutation("mut_historical_dead_1", "pending"));

    const events: string[] = [];
    const paths: string[] = [];
    const outcome = await executeSignOutMobileSession(
      () => {
        events.push("onSignedOut");
      },
      {
        clientFactory: makeRecordingSignOutClient(events, paths),
        clearCredentialsFn: () => {
          events.push("clearCredentials");
          return Promise.resolve();
        },
      },
    );

    expect(outcome.remoteStatus).toBe("blocked_unsynced");
    expect(outcome.localCleared).toBe(false);
    expect(outcome.unsynced?.pendingCount).toBe(1);
    expect(paths).toEqual([]);
    expect(events).toEqual([]);
    expect(await historical.outboxStore.listMutations()).toHaveLength(1);
  });

  test("forceDiscardUnsynced is the only path that revokes and wipes the unsynced stores", async () => {
    ensureExpoSqliteMock();
    connectUnsyncedTokenSession();
    const activeNs = resolveMobileSyncNamespace();
    const stores = await getSharedMobileSyncStores(activeNs);
    await seedUnsyncedOutboxWork(stores);

    const events: string[] = [];
    const paths: string[] = [];
    const outcome = await executeSignOutMobileSession(
      () => {
        events.push("onSignedOut");
      },
      {
        clientFactory: makeRecordingSignOutClient(events, paths),
        clearCredentialsFn: () => {
          events.push("clearCredentials");
          return Promise.resolve();
        },
        forceDiscardUnsynced: true,
      },
    );

    expect(events).toEqual([
      "http:POST:/api/v1/tokens/self/revoke",
      "clearCredentials",
      "onSignedOut",
    ]);
    expect(paths).toEqual(["/api/v1/tokens/self/revoke"]);
    expect(outcome.remoteStatus).toBe("revoked");
    expect(outcome.localCleared).toBe(true);
    for (const call of [
      stores.outboxStore.listMutations(),
      stores.outboxStore.listDeadLetters(),
      stores.outboxStore.listPendingBlobs(),
    ]) {
      let rejected = false;
      try {
        await call;
      } catch (err) {
        rejected = /closed/i.test(err instanceof Error ? err.message : String(err));
      }
      expect(rejected).toBe(true);
    }

    const freshStores = await getSharedMobileSyncStores(activeNs);
    expect(await freshStores.outboxStore.listMutations()).toEqual([]);
    expect(await freshStores.outboxStore.listDeadLetters()).toEqual([]);
    expect(await freshStores.outboxStore.listPendingBlobs()).toEqual([]);
    expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
  });

  test("deleteDatabaseAsync failure surfaces localCleared: false with localError while SecureStore and WebView still wipe in finally", async () => {
    installExpoSecureStoreMock();
    installOfflineShellNativeMock();
    installExpoSqliteMock({
      onDelete: () => Promise.reject(new Error("EIO: database delete locked")),
    });
    setMockSecureStoreValue(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({ baseUrl: "https://notes.example.com", authMode: "token", token: "tok_fail" }),
    );

    connectUnsyncedTokenSession();
    const activeNs = resolveMobileSyncNamespace();
    const stores = await getSharedMobileSyncStores(activeNs);
    await seedUnsyncedOutboxWork(stores);

    const outcome = await executeSignOutMobileSession(() => undefined, {
      clientFactory: makeRecordingSignOutClient([], []),
      forceDiscardUnsynced: true,
    });

    expect(outcome.remoteStatus).toBe("revoked");
    expect(outcome.localCleared).toBe(false);
    expect(outcome.localError).toContain("EIO: database delete locked");
    expect(getMockSecureStoreValue(MOBILE_KV_KEYS.credentials)).toBeNull();
    expect(getMockOfflineShellState().webViewClearedCount).toBeGreaterThanOrEqual(1);

    installExpoSqliteMock();
    await purgeMobileLocalSessionData();
  });

  test("delayed stale-generation revocation and ordinary 401 never wipe new Account B or existing data", async () => {
    ensureExpoSqliteMock();

    // 1. Account A active on gen A with real configured transport
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_account_a",
      whoami: makeWhoami({ tokenId: asApiTokenId("tok_a") }),
    });
    const controllerA = getMobileSessionLifecycleController();
    const genA = controllerA.getGeneration();
    const clientA = createConfiguredInkadeClient("https://notes.example.com", "token", "tok_account_a");
    expect(clientA).toBeDefined();

    // 2. Switch to Account B with active stores and credentials
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_account_b",
      whoami: makeWhoami({ tokenId: asApiTokenId("tok_b") }),
    });
    const controllerB = getMobileSessionLifecycleController();
    expect(controllerB.getGeneration()).toBeGreaterThan(genA);
    const nsB = resolveMobileSyncNamespace();
    const storesB = await getSharedMobileSyncStores(nsB);
    await storesB.outboxStore.enqueue(makePendingMutation("mut_account_b_keep", "pending"));

    // 3. Delayed HTTP 401 TOKEN_REVOKED response arrives for stale Account A identity/generation
    const originalFetch = globalThis.fetch;
    let delayedCalled = false;
    let resolveDelayedA = (): void => undefined;
    const delayedFetchA: FetchLike = () =>
      new Promise<Response>((resolve) => {
        delayedCalled = true;
        resolveDelayedA = () =>
          resolve(
            new Response(
              JSON.stringify({ error: { code: "TOKEN_REVOKED", message: "Old token revoked" } }),
              {
                status: 401,
                headers: { "content-type": "application/json" },
              },
            ),
          );
      });
    globalThis.fetch = delayedFetchA as typeof fetch;
    try {
      const httpA = getSharedMobileHttpTransport("https://notes.example.com", "token", "tok_account_a");
      expect(httpA).toBeDefined();
      const staleReq = clientA.spaces.list().catch((e: unknown) => e);
      while (!delayedCalled) {
        await new Promise((r) => setTimeout(r, 2));
      }
      resolveDelayedA();
      await staleReq;
    } finally {
      globalThis.fetch = originalFetch;
    }

    // 4. Account B's SQLite work and connection remain intact.
    expect(useAppStore.getState().connection.status).toBe("connected");
    expect(await storesB.outboxStore.listMutations()).toHaveLength(1);

    // 5. Ordinary 401 SESSION_EXPIRED on active Account B pauses session without deleting SQLite DB.
    const expiredOutcome = await controllerB.handleAuthEvent({
      kind: "session_expired",
      status: 401,
      code: "SESSION_EXPIRED",
      generation: controllerB.getGeneration(),
      identity: controllerB.getSnapshot().identity ?? undefined,
    });
    expect(expiredOutcome.action).toBe("paused_session_expired");
    expect(expiredOutcome.preservedLocalWork).toBe(true);
    expect(expiredOutcome.localCleared).toBe(false);
    expect(await storesB.outboxStore.listMutations()).toHaveLength(1);
  });

  test("blocked token_revoked DB delete persists quarantine fence across simulated cold restart and completes retry via reconcileMobileSessionFenceOnStartup once unlocked", async () => {
    ensureExpoSqliteMock();
    setMockSecureStoreValue(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({ baseUrl: "https://notes.example.com", authMode: "token", token: "tok_locked_revoked" }),
    );
    connectUnsyncedTokenSession();

    const activeNs = resolveMobileSyncNamespace();
    const activeDbName = `inkade-sync-${activeNs}.db`;
    const stores = await getSharedMobileSyncStores(activeNs);
    await seedUnsyncedOutboxWork(stores);

    const controller = getMobileSessionLifecycleController();
    const activeIdentity = controller.getSnapshot().identity;
    expect(activeIdentity).not.toBeNull();

    // Fail physical SQLite database deletion while revocation runs
    installExpoSqliteMock({
      onDelete: () => Promise.reject(new Error("SQLITE_BUSY: locked by background handle")),
    });

    const outcome = await handleMobileAuthLifecycleEvent({
      kind: "token_revoked",
      code: "TOKEN_REVOKED",
      message: "Token revoked while DB busy",
      generation: controller.getGeneration(),
      ...(activeIdentity ? { identity: activeIdentity } : {}),
    });
    expect(outcome.action).toBe("token_revoked_cleanup_failed");
    expect(outcome.localCleared).toBe(false);
    expect(outcome.retryRequired).toBe(true);
    expect(outcome.localError).toContain("SQLITE_BUSY");

    const fenceBeforeRestart = JSON.parse(readKvString(MOBILE_KV_KEYS.sessionGenerationFence) ?? "{}") as {
      retryPending?: boolean;
      quarantinedNamespaces?: string[];
    };
    expect(fenceBeforeRestart.retryPending).toBe(true);
    expect(fenceBeforeRestart.quarantinedNamespaces).toContain(activeDbName);

    // Simulate OS kill + cold app restart preserving KV fence + SQLite memory files
    resetMobileSqliteHandleRegistryForTesting();
    useAppStore.getState().clearConnection();
    resetMobileSessionLifecycleForTesting({ preservePersistedFence: true });

    // Cold boot reconciliation while lock still held keeps quarantine active and blocks writes
    const blockedBoot = await reconcileMobileSessionFenceOnStartup();
    expect(blockedBoot.fenced).toBe(true);
    expect(blockedBoot.retryPending).toBe(true);
    expect(blockedBoot.quarantinedNamespaces).toContain(activeDbName);
    expect(isMobileLifecycleWriteAllowed(activeDbName)).toBe(false);

    // Release SQLite lock and run cold-boot reconciliation again -> physically wipes DB and clears fence
    installExpoSqliteMock();
    await reconcileMobileSessionFenceOnStartup();

    const fenceAfterRecovery = JSON.parse(readKvString(MOBILE_KV_KEYS.sessionGenerationFence) ?? "{}") as {
      retryPending?: boolean;
      quarantinedNamespaces?: string[];
    };
    expect(fenceAfterRecovery.retryPending).toBe(false);
    expect(fenceAfterRecovery.quarantinedNamespaces).toEqual([]);

    const reopened = await getSharedMobileSyncStores(activeNs);
    expect(await reopened.outboxStore.listMutations()).toEqual([]);
  });

  test("concurrent identity switch isolates delayed handleMobileBootstrapAuthError (both stale generation and omitted-generation mismatched credentials)", async () => {
    ensureExpoSqliteMock();
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_alice_concurrent",
      whoami: makeWhoami({
        principalKind: "token",
        tokenId: asApiTokenId("tok_alice_concurrent_id"),
      }),
    });
    const genA = getMobileSessionLifecycleController().getGeneration();

    // Switch concurrently to Account B
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_beta"));
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_bob_winner",
      whoami: makeWhoami({
        principalKind: "token",
        tokenId: asApiTokenId("tok_bob_winner_id"),
        workspaceId: asWorkspaceId("ws_beta"),
      }),
    });
    setMockSecureStoreValue(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({ baseUrl: "https://notes.example.com", authMode: "token", token: "tok_bob_winner" }),
    );
    const storesB = await getSharedMobileSyncStores(resolveMobileSyncNamespace());
    await storesB.outboxStore.enqueue(makePendingMutation("mut_bob_protected", "pending"));

    // 1. Stale generation bootstrap auth callback for Alice
    const staleGenOutcome = await handleMobileBootstrapAuthError("Stale bootstrap revoke", {
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      creds: { baseUrl: "https://notes.example.com", authMode: "token", token: "tok_alice_concurrent" },
      generation: genA,
    });
    expect(staleGenOutcome.action).toBe("ignored");
    expect(staleGenOutcome.ignoredReason).toBe("stale_generation");

    // 2. Mismatched identity bootstrap callback without generation number (cannot spoof Bob's active identity)
    const mismatchOutcome = await handleMobileBootstrapAuthError("Delayed mismatched bootstrap revoke", {
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      creds: { baseUrl: "https://notes.example.com", authMode: "token", token: "tok_alice_concurrent" },
    });
    expect(mismatchOutcome.action).toBe("ignored");
    expect(mismatchOutcome.ignoredReason).toBe("identity_mismatch");

    expect(useAppStore.getState().connection.status).toBe("connected");
    expect(getMockSecureStoreValue(MOBILE_KV_KEYS.credentials)).not.toBeNull();
    expect(await storesB.outboxStore.listMutations()).toHaveLength(1);
  });

  test("[P0-2] executeSignOutMobileSession never bypasses SessionExitBlockedError even when forceDiscardUnsynced is true", async () => {
    ensureExpoSqliteMock();
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_p02_keep",
      whoami: makeWhoami({ tokenId: asApiTokenId("tok_p02_id") }),
    });
    setMockSecureStoreValue(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({ baseUrl: "https://notes.example.com", authMode: "token", token: "tok_p02_keep" }),
    );
    const ns = resolveMobileSyncNamespace();
    const stores = await getSharedMobileSyncStores(ns);
    await stores.outboxStore.enqueue(makePendingMutation("mut_p02_initial", "pending"));
    writeKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_p02`, "keep draft alive");

    let remoteRevokeCalls = 0;
    let credentialsCleared = false;
    let signedOutCalled = false;
    let flushPhase = 0;
    registerMobileLifecycleRuntimeHooks({
      getActiveNamespace: () => ns,
      flushEngineDrafts: async () => {
        flushPhase += 1;
        // Simulate a concurrent write appearing between initial inspection and final recheck
        if (flushPhase === 2) {
          await stores.outboxStore.enqueue(makePendingMutation("mut_p02_concurrent", "pending"));
        }
      },
    });

    try {
      const outcomeNewWrite = await executeSignOutMobileSession(
        () => {
          signedOutCalled = true;
        },
        {
          forceDiscardUnsynced: true,
          clientFactory: (baseUrl, _authMode, token) =>
            new InkadeClient({
              baseUrl,
              ...(token ? { token } : {}),
              fetch: () => {
                remoteRevokeCalls += 1;
                return Promise.resolve(new Response(JSON.stringify({ revoked: true }), { status: 200 }));
              },
            }),
          clearCredentialsFn: () => {
            credentialsCleared = true;
            return Promise.resolve();
          },
        },
      );

      expect(outcomeNewWrite.remoteStatus).toBe("blocked_unsynced");
      expect(outcomeNewWrite.localCleared).toBe(false);
      expect(remoteRevokeCalls).toBe(0);
      expect(credentialsCleared).toBe(false);
      expect(signedOutCalled).toBe(false);
      expect(useAppStore.getState().connection.status).toBe("connected");
      expect((await stores.outboxStore.listMutations()).length).toBeGreaterThanOrEqual(2);
      expect(readKvString(`${MOBILE_KV_PREFIXES.crashDraft}doc_p02`)).toBe("keep draft alive");

      // Part B: inspection error during confirmation/recheck with forceDiscardUnsynced: true also blocks safely
      flushPhase = 0;
      registerMobileLifecycleRuntimeHooks({
        getActiveNamespace: () => ns,
        flushEngineDrafts: () => {
          flushPhase += 1;
          if (flushPhase === 2) {
            throw new Error("Simulated SQLite inspection failure on recheck");
          }
          return Promise.resolve();
        },
      });
      const outcomeInspectErr = await executeSignOutMobileSession(
        () => {
          signedOutCalled = true;
        },
        {
          forceDiscardUnsynced: true,
          clientFactory: (baseUrl, _authMode, token) =>
            new InkadeClient({
              baseUrl,
              ...(token ? { token } : {}),
              fetch: () => {
                remoteRevokeCalls += 1;
                return Promise.resolve(new Response(JSON.stringify({ revoked: true }), { status: 200 }));
              },
            }),
          clearCredentialsFn: () => {
            credentialsCleared = true;
            return Promise.resolve();
          },
        },
      );
      expect(outcomeInspectErr.remoteStatus).toBe("blocked_unsynced");
      expect(outcomeInspectErr.localCleared).toBe(false);
      expect(remoteRevokeCalls).toBe(0);
      expect(credentialsCleared).toBe(false);
      expect(signedOutCalled).toBe(false);
      expect(useAppStore.getState().connection.status).toBe("connected");
    } finally {
      registerMobileLifecycleRuntimeHooks({
        getActiveNamespace: () => "default",
        flushEngineDrafts: () => Promise.resolve(),
      });
    }
  });

  test("[P1-4] voluntary sign-out catches flushed KV crashDrafts AND cold bootstrap TOKEN_REVOKED preserves real ownerKey standalone drafts", async () => {
    ensureExpoSqliteMock();
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    const whoami = makeWhoami({ tokenId: asApiTokenId("tok_cold_user"), userId: null });
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_cold_secret",
      whoami,
    });

    // Part A: flushed crashDraft:* in KV (entry.dirty === false) with zero outbox mutations must block voluntary sign-out
    const draftSafety = getMobileDraftSafetyController();
    const ownerKey = "https://notes.example.com::token:tok_cold_user";
    draftSafety.markDirty({
      entityType: "document",
      entityId: "tmp_flushed_standalone",
      ownerKey,
      payload: {
        docId: "tmp_flushed_standalone",
        baseVersion: 0,
        markdown: "# Flushed offline scratch",
        title: "Flushed Scratch",
        updatedAt: 1_700_000_000_000,
        origin: "local_standalone",
        derivedFromServerReplica: false,
        serverEntityId: null,
        ownerKey,
      },
    });
    await draftSafety.flushNow();
    expect(draftSafety.getEntityState("document", "tmp_flushed_standalone").dirty).toBe(false);

    let signedOut = false;
    const blockedRes = await executeSignOutMobileSession(() => {
      signedOut = true;
    });
    expect(blockedRes.remoteStatus).toBe("blocked_unsynced");
    expect(blockedRes.localCleared).toBe(false);
    expect(blockedRes.unsynced?.totalCount).toBeGreaterThanOrEqual(1);
    expect(signedOut).toBe(false);
    expect(readKvString(buildMobileCrashDraftKvKey("tmp_flushed_standalone", ownerKey))).not.toBeNull();

    // Part B: simulate cold boot (disconnected store + cached whoami on disk + real SQLite namespace)
    const activeNs = resolveMobileSyncNamespace();
    await getSharedMobileSyncStores(activeNs);
    useAppStore.getState().clearConnection();
    saveCachedWhoami(whoami, { baseUrl: "https://notes.example.com", authMode: "token" });
    resetMobileSessionLifecycleForTesting();

    const bootstrapOutcome = await handleMobileBootstrapAuthError("Token revoked cold", {
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      creds: { baseUrl: "https://notes.example.com", authMode: "token", token: "tok_cold_secret" },
    });

    expect(bootstrapOutcome.action).toBe("token_revoked");
    expect(bootstrapOutcome.localCleared).toBe(true);
    expect(readKvString(buildMobileCrashDraftKvKey("tmp_flushed_standalone", ownerKey))).toBeNull();
    expect(readIsolatedOwnerDrafts(ownerKey).map((d) => d.id)).toEqual(["tmp_flushed_standalone"]);
  });

  test("[P1-5] getSharedMobileHttpTransport rebuilds on lifecycleGeneration increment so 401 TOKEN_REVOKED triggers physical wipe instead of stale_generation", async () => {
    ensureExpoSqliteMock();
    resetSharedMobileHttpTransport();
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    const whoami = makeWhoami({ tokenId: asApiTokenId("tok_gen_p15"), userId: null });
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_gen_p15_secret",
      whoami,
    });
    setMockSecureStoreValue(
      MOBILE_KV_KEYS.credentials,
      JSON.stringify({ baseUrl: "https://notes.example.com", authMode: "token", token: "tok_gen_p15_secret" }),
    );
    const ns = resolveMobileSyncNamespace();
    const stores = await getSharedMobileSyncStores(ns);
    await stores.outboxStore.enqueue(makePendingMutation("mut_p15", "pending"));

    // Acquire cached transport at generation G
    const firstTransport = getSharedMobileHttpTransport();

    // Advance lifecycle generation for same account/workspace without explicitly resetting transport cache
    const controller = getMobileSessionLifecycleController();
    const identity = controller.getSnapshot().identity!;
    const switchResult = await controller.switchAccount({
      nextIdentity: identity,
    });
    expect(switchResult.switched).toBe(true);
    expect(switchResult.generation).toBeGreaterThan(1);

    // Must rebuild a new transport bound to the updated generation
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { code: "TOKEN_REVOKED", message: "Revoked at new gen" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      )) as unknown as typeof fetch;
    try {
      const rebuiltTransport = getSharedMobileHttpTransport();
      expect(rebuiltTransport).not.toBe(firstTransport);

      const fetchErr = await rebuiltTransport
        .fetch("https://notes.example.com/api/v1/whoami")
        .catch((err: unknown) => err);
      expect(fetchErr).toBeDefined();
      await new Promise((r) => setTimeout(r, 30));

      expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("revoked");
      expect(useAppStore.getState().connection.status).toBe("error");
      expect(
        await stores.outboxStore.listMutations().catch((err: unknown) => String(err)),
      ).toContain("has been closed");
      const reopened = await getSharedMobileSyncStores(ns);
      expect(await reopened.outboxStore.listMutations()).toEqual([]);
    } finally {
      globalThis.fetch = prevFetch;
      resetSharedMobileHttpTransport();
    }
  });

  test("[P2-1] cold-start TOKEN_REVOKED passes persisted: true for unopened historical DBs and enters cleanup_failed on delete error", async () => {
    ensureExpoSqliteMock();
    const whoami = makeWhoami({ tokenId: asApiTokenId("tok_hist_cold"), userId: null });
    useAppStore.getState().setActiveWorkspaceId(asWorkspaceId("ws_alpha"));
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_hist_cold_secret",
      whoami,
    });
    const histNs = resolveMobileSyncNamespace();
    const histDbName = `inkade-sync-${histNs}.db`;
    const histStores = await getSharedMobileSyncStores(histNs);
    await histStores.outboxStore.enqueue(makePendingMutation("mut_hist_unopened", "pending"));

    // Simulate full cold restart: openedDbEntries is empty (historical DB is NOT opened in this process)
    resetMobileSqliteHandleRegistryForTesting();
    useAppStore.getState().clearConnection();
    saveCachedWhoami(whoami, { baseUrl: "https://notes.example.com", authMode: "token" });
    resetMobileSessionLifecycleForTesting();

    // Inject ERR_DATABASE_NOT_FOUND: fails ONLY when persisted: true (never fails-open as a non-existent DB)
    installExpoSqliteMock({
      onDelete: (dbName) => {
        if (dbName === histDbName) {
          const err = new Error(`ERR_DATABASE_NOT_FOUND: ${dbName}`) as Error & { code?: string };
          err.code = "ERR_DATABASE_NOT_FOUND";
          return Promise.reject(err);
        }
        return Promise.resolve();
      },
    });

    const outcome = await handleMobileBootstrapAuthError("Token revoked cold historical", {
      kind: "token_revoked",
      status: 401,
      code: "TOKEN_REVOKED",
      creds: { baseUrl: "https://notes.example.com", authMode: "token", token: "tok_hist_cold_secret" },
    });

    expect(outcome.action).toBe("token_revoked_cleanup_failed");
    expect(outcome.localCleared).toBe(false);
    expect(outcome.retryRequired).toBe(true);
    expect(outcome.failedNamespaces).toContain(histDbName);
    expect(outcome.localError).toContain("ERR_DATABASE_NOT_FOUND");
    expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("cleanup_failed");

    const persistedFence = JSON.parse(readKvString(MOBILE_KV_KEYS.sessionGenerationFence) ?? "{}") as {
      retryPending?: boolean;
      quarantinedNamespaces?: string[];
    };
    expect(persistedFence.retryPending).toBe(true);
    expect(persistedFence.quarantinedNamespaces).toContain(histDbName);

    // Once deletion succeeds on retry, startup reconciliation clears quarantine cleanly
    installExpoSqliteMock();
    await reconcileMobileSessionFenceOnStartup();
    const recoveredFence = JSON.parse(readKvString(MOBILE_KV_KEYS.sessionGenerationFence) ?? "{}") as {
      retryPending?: boolean;
      quarantinedNamespaces?: string[];
    };
    expect(recoveredFence.retryPending).toBe(false);
    expect(recoveredFence.quarantinedNamespaces).toEqual([]);
  });
});

describe("Wave 2 · Session Recovery, Purge Completeness & Sync Isolation", () => {
  test("M-P1-01 & MA1-10: runtime 401 SESSION_EXPIRED freezes writes, then same-principal reconnect unfreezes and resumes sync without restart", async () => {
    const stores = await createMemoryStores("ns_reauth_resume");
    const creds = {
      baseUrl: "https://notes.example.com",
      authMode: "token" as const,
      token: "tok_mobile_99",
    };
    const whoami = makeWhoami();
    useAppStore.getState().setConnectionReady({
      ...creds,
      whoami,
    });
    await reconcileMobileSessionFenceOnStartup();

    let pullCount = 0;
    const controller = createOfflineSyncController({
      getStores: () => stores,
      getConnection: () => useAppStore.getState().connection,
      createTransport: (baseUrl, _authMode, token) =>
        createSdkSyncTransport(
          new InkadeClient({
            baseUrl,
            preferJsonAttachmentUpload: true,
            fetch: createMobileHttpTransport({
              getServerBaseUrl: () => baseUrl,
              getSecureToken: () => token ?? null,
              fetchImpl: () => {
                pullCount += 1;
                const payload: SyncPullResponse = {
                  protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
                  workspaceSchemaVersion: 1,
                  entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
                  serverInstanceId: "srv_ent_1",
                  syncEpoch: "ep_reauth",
                  serverCurrentSeq: 1,
                  bootstrapStartSeq: null,
                  scopeHash: "sc_reauth",
                  entries: [],
                  hasMore: false,
                  nextCursor: null,
                  appliedSeq: 1,
                  rebootstrapRequired: false,
                  rebootstrapReason: null,
                };
                return Promise.resolve(
                  new Response(JSON.stringify(payload), {
                    status: 200,
                    headers: { "content-type": "application/json" },
                  }),
                );
              },
            }).fetch,
          }),
        ),
      isWriteAllowed: (ns) => isMobileLifecycleWriteAllowed(ns),
      setSyncState: () => undefined,
    });
    registerMobileLifecycleRuntimeHooks({
      getSyncController: () => controller,
      getActiveNamespace: () => stores.namespace,
    });

    try {
      await controller.ensureActiveSession();
      expect(isMobileLifecycleWriteAllowed("ns_reauth_resume")).toBe(true);
      expect(isMobileLifecycleWriteAllowed("inkade-sync-ns_reauth_resume.db")).toBe(true);

      await handleMobileAuthLifecycleEvent({
        kind: "session_expired",
        message: "401 SESSION_EXPIRED",
      });

      expect(useAppStore.getState().sessionExpired).toBe(true);
      expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe(
        "paused_session_expired",
      );
      expect(isMobileLifecycleWriteAllowed("ns_reauth_resume")).toBe(false);

      // Same-principal reconnect disposition avoids destructive purge
      expect(
        resolveReconnectDisposition({
          previousConnection: useAppStore.getState().connection,
          previousLifecycleIdentity: getMobileSessionLifecycleController().getSnapshot().identity,
          previousLifecyclePhase: getMobileSessionLifecycleController().getSnapshot().phase,
          previousCreds: null,
          sessionExpired: true,
          nextBaseUrl: creds.baseUrl,
          nextAuthMode: creds.authMode,
          nextToken: "tok_mobile_99_refreshed",
          nextWhoami: whoami,
          hasUnsyncedWork: true,
        }),
      ).toBe("resume_same_principal");

      // Different principal while expired with unsynced work is blocked without discard confirmation
      expect(
        resolveReconnectDisposition({
          previousConnection: useAppStore.getState().connection,
          previousLifecycleIdentity: getMobileSessionLifecycleController().getSnapshot().identity,
          previousLifecyclePhase: getMobileSessionLifecycleController().getSnapshot().phase,
          previousCreds: null,
          sessionExpired: true,
          nextBaseUrl: creds.baseUrl,
          nextAuthMode: creds.authMode,
          nextToken: "tok_other_user",
          nextWhoami: makeWhoami({ tokenId: asApiTokenId("tok_other_principal") }),
          hasUnsyncedWork: true,
        }),
      ).toBe("block_principal_mismatch");

      const pullsBefore = pullCount;
      const resumed = await resumeMobileSessionAfterRelogin({ controller });
      expect(resumed).toBe(true);
      expect(useAppStore.getState().sessionExpired).toBe(false);
      expect(useAppStore.getState().sessionExpiredMessage).toBeNull();
      expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("active");
      expect(isMobileLifecycleWriteAllowed("ns_reauth_resume")).toBe(true);
      expect(pullCount).toBeGreaterThan(pullsBefore);
    } finally {
      resetMobileSessionLifecycleForTesting();
      await controller.disposeSession();
    }
  });

  test("M-P1-02: DraftSafetyController & reading-progress quiesce before KV purge and reject ownerless drafts", async () => {
    const adapter = createMobileCrashDraftStorageAdapter();
    let missingOwnerErr: unknown = null;
    try {
      await adapter.saveDraft({
        key: "document:doc_ownerless",
        entityType: "document",
        entityId: "doc_ownerless",
        ownerKey: "",
        revision: 1,
        savedAt: new Date().toISOString(),
        payload: {
          docId: "doc_ownerless",
          baseVersion: 1,
          markdown: "orphan body",
          updatedAt: Date.now(),
        },
      });
    } catch (err) {
      missingOwnerErr = err;
    }
    expect(missingOwnerErr).toBeInstanceOf(Error);
    expect(missingOwnerErr instanceof Error ? missingOwnerErr.message : "").toContain("ownerKey");

    // Legacy envelope missing ownerKey fails closed on loadDraft
    writeKvString(
      `${MOBILE_KV_PREFIXES.crashDraft}doc_legacy_orphan`,
      JSON.stringify({
        docId: "doc_legacy_orphan",
        baseVersion: 1,
        markdown: "legacy text",
        updatedAt: Date.now(),
      }),
    );
    expect(adapter.loadDraft("document", "doc_legacy_orphan", "tok_valid")).toBeNull();

    let cancelListenerCount = 0;
    const unsubscribeCancel = registerReadingProgressCancelListener(() => {
      cancelListenerCount += 1;
    });
    const staleDraftController = getMobileDraftSafetyController();
    staleDraftController.markDirty({
      entityType: "document",
      entityId: asDocumentId("doc_quiesce"),
      payload: {
        docId: "doc_quiesce",
        baseVersion: 1,
        markdown: "unflushed edit",
        updatedAt: Date.now(),
        ownerKey: "owner_1",
      },
      ownerKey: "owner_1",
    });
    saveDocumentReadingProgress("doc_quiesce", 0.72);
    expect(await hasMobileUnsyncedLocalWork()).toBe(true);

    try {
      await purgeMobileLocalSessionData();
      expect(cancelListenerCount).toBe(1);
      expect(getDocumentReadingProgress("doc_quiesce")).toBe(0);
      expect(readKvString(buildMobileCrashDraftKvKey("doc_quiesce", "owner_1"))).toBeNull();

      // Disposed controller cannot be called later to resurrect an ownerless draft
      quiesceMobileDraftSafetyController();
      expect(() =>
        staleDraftController.markDirty({
          entityType: "document",
          entityId: asDocumentId("doc_quiesce"),
          payload: {
            docId: "doc_quiesce",
            baseVersion: 1,
            markdown: "post-purge leak",
            updatedAt: Date.now(),
          },
          ownerKey: "",
        }),
      ).toThrow();
      expect(readKvString(buildMobileCrashDraftKvKey("doc_quiesce", "owner_1"))).toBeNull();
    } finally {
      unsubscribeCancel();
    }
  });

  test("M-P1-04: propagates clearOfflineShellWebViewStorage failure into cleanup_failed sign-out outcome", async () => {
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_mobile_99",
      whoami: makeWhoami(),
    });
    installOfflineShellNativeMock({
      onClearWebViewStorage: () => Promise.reject(new Error("WebView storage locked")),
    });
    registerMobileLifecycleRuntimeHooks({
      getActiveNamespace: () => resolveMobileSyncNamespace(),
    });
    try {
      const outcome = await executeSignOutWithLifecycle(() => undefined, {
        forceDiscardUnsynced: true,
      });
      expect(outcome.localCleared).toBe(false);
      expect(outcome.localError).toContain("WebView storage locked");
      expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("cleanup_failed");
    } finally {
      resetMobileSessionLifecycleForTesting();
      installOfflineShellNativeMock();
    }
  });
});
