import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asUserId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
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
  saveDocumentReadingProgress,
} from "../storage/reading-progress.ts";
import {
  createExpoSqliteExecutor,
  createMobileSharedSyncStores,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type MobileSharedSyncStores,
} from "../storage/sync-sqlite-store.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami, loadCachedWhoami } from "../store/whoami-cache.ts";
import { THEME_PREF_SPECS } from "../theme/theme-prefs.ts";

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
  await ensureSqliteSyncSchema(executor);
  return createMobileSharedSyncStores(executor, namespace);
}

afterEach(async () => {
  await purgeMobileLocalSessionData();
  useAppStore.getState().clearConnection();
  useAppStore.getState().setIsOnline(true);
  removeKvKey(MOBILE_KV_KEYS.locale);
  removeKvKey(MOBILE_KV_KEYS.haptics);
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
          protocolVersion: 2,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          serverInstanceId: "srv_ent_1",
          syncEpoch: `ep_${resolveMobileSyncNamespace()}`,
          serverCurrentSeq: 2,
          scopeHash: `sc_${resolveMobileSyncNamespace()}`,
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 2,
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
