import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asSpaceId,
  asWorkspaceId,
  type BootstrapResponse,
  type WorkspaceSummary,
} from "@inkade/core";
import {
  InkadeApiError,
  inkadeQueryKeys,
  type SessionBootAuthenticatedResponse,
  type SessionBootResponse,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import type { MobileBootstrapAuthDetails } from "../shell/bootstrap-logic.ts";
import {
  createMobileSessionProbeClient,
  resetSharedMobileHttpTransport,
} from "./mobile-client-factory.ts";
import {
  applyMobileOsConnectivityTransition,
  createMobileOfflineRecoveryLoop,
  MOBILE_OFFLINE_RECOVERY_BACKOFF_MS,
  probeMobileOfflineRecoveryOnce,
} from "./mobile-offline-recovery.ts";
import { resolveReconnectDisposition } from "./reconnect-disposition.ts";
import {
  getMobileLifecycleGeneration,
  getMobileSessionLifecycleController,
  handleMobileOfflineRecoveryAuthError,
  resetMobileSessionLifecycleForTesting,
} from "./mobile-session-lifecycle.ts";

const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_rec_1"),
  principalKind: "token",
  tokenId: asApiTokenId("tok_rec_1"),
  tokenName: "Mobile Recovery",
  userId: null,
  scope: {
    permission: "write",
    spaceIds: "*",
    includeDescendants: true,
    denyHardDelete: true,
  },
  effectiveSummary: {
    permission: "write",
    allowedSpaceIds: "*",
    includeDescendants: true,
    tagAllowlist: null,
    allowedEntityTypes: null,
    allowedTrustTiers: null,
    denyHardDelete: true,
  },
  visibleSpaces: [
    {
      id: asSpaceId("spc_rec_inbox"),
      workspaceId: asWorkspaceId("ws_rec_1"),
      parentId: null,
      slug: "inbox",
      name: "Inbox",
      sortOrder: 0,
      archivedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    },
  ],
};

const SAMPLE_BOOTSTRAP: BootstrapResponse = {
  initialized: true,
  hasUsers: true,
  authMode: "better-auth",
  allowSignup: false,
  workspace: {
    id: asWorkspaceId("ws_rec_1"),
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  serverInstanceId: "srv_rec_1",
};

const SAMPLE_SUMMARY: WorkspaceSummary = {
  spaces: [{ spaceId: asSpaceId("spc_rec_inbox"), slug: "inbox", name: "Inbox", activeCount: 1 }],
  pinnedDocuments: [],
  inboxCount: 0,
  openTaskCount: 0,
  attentionThreadsCount: 0,
  runningThreadsCount: 0,
  failedThreadsCount: 0,
  waitingThreadsCount: 0,
  unreadDigestDocsCount: 0,
  failedBriefingsCount: 0,
  tags: [],
  dailyActivity: [],
};

function makeAuthenticatedBoot(): SessionBootAuthenticatedResponse {
  return {
    bootstrap: SAMPLE_BOOTSTRAP,
    authenticated: true,
    authStatus: "authenticated",
    whoami: SAMPLE_WHOAMI,
    spaces: SAMPLE_WHOAMI.visibleSpaces,
    workspaceSummary: SAMPLE_SUMMARY,
  };
}

describe("@inkade/mobile cold-start offline-fallback reachability recovery", () => {
  beforeEach(() => {
    resetMobileSessionLifecycleForTesting();
    resetSharedMobileHttpTransport();
    useAppStore.setState({
      connection: { status: "booting" },
      isOnline: true,
      needsBootstrapRecovery: false,
      sessionExpired: false,
      fetchStatus: "idle",
    });
  });

  afterEach(() => {
    resetMobileSessionLifecycleForTesting();
    resetSharedMobileHttpTransport();
    useAppStore.setState({
      connection: { status: "booting" },
      isOnline: true,
      needsBootstrapRecovery: false,
      sessionExpired: false,
      fetchStatus: "idle",
    });
  });

  test("createMobileSessionProbeClient probes sessionBoot even while store isOnline is false without mutating fetchStatus", async () => {
    useAppStore.setState({ isOnline: false, fetchStatus: "idle" });
    let fetchCalls = 0;
    const probeClient = createMobileSessionProbeClient(
      "https://inkade.test",
      "token",
      "tok_probe_1",
      null,
      3_000,
      (input) => {
        fetchCalls += 1;
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        expect(url).toBe("https://inkade.test/api/v1/session/boot");
        return Promise.resolve(
          new Response(JSON.stringify(makeAuthenticatedBoot()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    );

    const boot = await probeClient.bootstrap.sessionBoot();
    expect(fetchCalls).toBe(1);
    expect(boot.authenticated).toBe(true);
    expect(useAppStore.getState().fetchStatus).toBe("idle");
  });

  test("probeMobileOfflineRecoveryOnce recovers from transient failure to online and seeds QueryClient caches", async () => {
    const queryClient = new QueryClient();
    const creds = {
      baseUrl: "https://inkade.test",
      authMode: "local-auto" as const,
    };
    const recovered: WhoAmIScopeResponse[] = [];
    const authErrors: MobileBootstrapAuthDetails[] = [];

    const retryOutcome = await probeMobileOfflineRecoveryOnce({
      creds,
      queryClient,
      getLifecycleGeneration: () => 4,
      fetchSessionBoot: () => Promise.reject(new TypeError("Temporary unreachable")),
      onRecovered: (whoami) => recovered.push(whoami),
      onAuthError: (_msg, details) => {
        authErrors.push(details);
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(retryOutcome).toBe("retry");
    expect(recovered).toHaveLength(0);
    expect(authErrors).toHaveLength(0);

    const okOutcome = await probeMobileOfflineRecoveryOnce({
      creds,
      queryClient,
      getLifecycleGeneration: () => 4,
      fetchSessionBoot: () => Promise.resolve(makeAuthenticatedBoot()),
      onRecovered: (whoami) => recovered.push(whoami),
      onAuthError: (_msg, details) => {
        authErrors.push(details);
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(okOutcome).toBe("recovered");
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.serverInstanceId).toBe("srv_rec_1");
    expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toEqual({
      ...SAMPLE_WHOAMI,
      serverInstanceId: "srv_rec_1",
    });
    expect(authErrors).toHaveLength(0);
  });

  test("probeMobileOfflineRecoveryOnce fails closed on 401/403 or revoked authStatus and never recovers online", async () => {
    const creds = {
      baseUrl: "https://inkade.test",
      authMode: "token" as const,
      token: "tok_revoked_1",
    };
    const recovered: WhoAmIScopeResponse[] = [];
    const authErrors: MobileBootstrapAuthDetails[] = [];

    const httpRevoked = await probeMobileOfflineRecoveryOnce({
      creds,
      getLifecycleGeneration: () => 7,
      fetchSessionBoot: () =>
        Promise.reject(new InkadeApiError(401, "TOKEN_REVOKED", "Token revoked")),
      onRecovered: (whoami) => recovered.push(whoami),
      onAuthError: (_msg, details) => {
        authErrors.push(details);
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(httpRevoked).toBe("auth_error");
    expect(recovered).toHaveLength(0);
    expect(authErrors).toHaveLength(1);
    expect(authErrors[0]?.kind).toBe("token_revoked");
    expect(authErrors[0]?.generation).toBe(7);

    const unauthBody: SessionBootResponse = {
      bootstrap: SAMPLE_BOOTSTRAP,
      authenticated: false,
      authStatus: "session_expired",
      whoami: null,
      spaces: null,
      workspaceSummary: null,
    };
    const bodyExpired = await probeMobileOfflineRecoveryOnce({
      creds,
      getLifecycleGeneration: () => 7,
      fetchSessionBoot: () => Promise.resolve(unauthBody),
      onRecovered: (whoami) => recovered.push(whoami),
      onAuthError: (_msg, details) => {
        authErrors.push(details);
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(bodyExpired).toBe("auth_error");
    expect(recovered).toHaveLength(0);
    expect(authErrors).toHaveLength(2);
    expect(authErrors[1]?.kind).toBe("session_expired");
  });

  test("probeMobileOfflineRecoveryOnce discards stale response when lifecycle generation changes mid-flight", async () => {
    let generation = 2;
    let recoveredCount = 0;
    const outcome = await probeMobileOfflineRecoveryOnce({
      creds: {
        baseUrl: "https://inkade.test",
        authMode: "token",
        token: "tok_stale",
      },
      getLifecycleGeneration: () => generation,
      fetchSessionBoot: () => {
        generation = 3;
        return Promise.resolve(makeAuthenticatedBoot());
      },
      onRecovered: () => {
        recoveredCount += 1;
      },
      onAuthError: () => {},
      fallbackErrorMessage: "Unknown error",
    });

    expect(outcome).toBe("cancelled");
    expect(recoveredCount).toBe(0);
  });

  test("createMobileOfflineRecoveryLoop backs off until recovered and supports immediate triggerNow", async () => {
    const scheduledDelays: number[] = [];
    const pendingTimers = new Map<number, () => void>();
    let nextTimerId = 1;
    let attempt = 0;

    const loop = createMobileOfflineRecoveryLoop<number>({
      runProbe: () => {
        attempt += 1;
        return Promise.resolve(attempt >= 3 ? "recovered" : "retry");
      },
      setTimeoutFn: (cb, ms) => {
        scheduledDelays.push(ms);
        const id = nextTimerId++;
        pendingTimers.set(id, cb);
        return id;
      },
      clearTimeoutFn: (id) => {
        pendingTimers.delete(id);
      },
    });

    loop.start();
    expect(scheduledDelays).toEqual([MOBILE_OFFLINE_RECOVERY_BACKOFF_MS[0]]);

    // Fire attempt 1 -> retry with 2nd backoff delay
    const t1 = [...pendingTimers.values()][0];
    pendingTimers.clear();
    t1?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(attempt).toBe(1);
    expect(scheduledDelays).toEqual([
      MOBILE_OFFLINE_RECOVERY_BACKOFF_MS[0],
      MOBILE_OFFLINE_RECOVERY_BACKOFF_MS[1],
    ]);

    // Trigger immediate probe (e.g. foreground resume) -> attempt 2 retry -> resets to backoff[0]
    loop.triggerNow();
    await Promise.resolve();
    await Promise.resolve();
    expect(attempt).toBe(2);
    expect(scheduledDelays).toEqual([
      MOBILE_OFFLINE_RECOVERY_BACKOFF_MS[0],
      MOBILE_OFFLINE_RECOVERY_BACKOFF_MS[1],
      MOBILE_OFFLINE_RECOVERY_BACKOFF_MS[0],
    ]);

    // Fire attempt 3 -> recovered -> no more timers scheduled
    const t3 = [...pendingTimers.values()][0];
    pendingTimers.clear();
    t3?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(attempt).toBe(3);
    expect(pendingTimers.size).toBe(0);
    loop.stop();
  });

  test("real handleMobileOfflineRecoveryAuthError enforces fail-closed wipe/pause/error after setConnectionOfflineReady without identity_mismatch", async () => {
    const creds = {
      baseUrl: "https://inkade.test",
      authMode: "token" as const,
      token: "tok_live_offline",
    };

    // 1. TOKEN_REVOKED after setConnectionOfflineReady -> handled=true, action=token_revoked, exits connected session
    useAppStore.getState().setConnectionOfflineReady({
      baseUrl: creds.baseUrl,
      authMode: creds.authMode,
      token: creds.token,
      whoami: SAMPLE_WHOAMI,
    });
    expect(useAppStore.getState().needsBootstrapRecovery).toBe(true);
    const revokedOutcomes: Array<Awaited<ReturnType<typeof handleMobileOfflineRecoveryAuthError>>> =
      [];
    const revokedRes = await probeMobileOfflineRecoveryOnce({
      creds,
      getLifecycleGeneration: getMobileLifecycleGeneration,
      fetchSessionBoot: () =>
        Promise.reject(new InkadeApiError(401, "TOKEN_REVOKED", "Token revoked")),
      onRecovered: () => {
        throw new Error("Must not recover revoked session");
      },
      onAuthError: async (msg, details) => {
        revokedOutcomes.push(await handleMobileOfflineRecoveryAuthError(msg, details));
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(revokedRes).toBe("auth_error");
    expect(revokedOutcomes[0]?.handled).toBe(true);
    expect(revokedOutcomes[0]?.action).toBe("token_revoked");
    expect(useAppStore.getState().connection.status).toBe("error");
    expect(useAppStore.getState().needsBootstrapRecovery).toBe(false);

    // 2. SESSION_EXPIRED after setConnectionOfflineReady -> handled=true, pauses session preserving local work
    resetMobileSessionLifecycleForTesting();
    useAppStore.getState().setConnectionOfflineReady({
      baseUrl: creds.baseUrl,
      authMode: creds.authMode,
      token: creds.token,
      whoami: SAMPLE_WHOAMI,
    });
    const expiredOutcomes: Array<Awaited<ReturnType<typeof handleMobileOfflineRecoveryAuthError>>> =
      [];
    const expiredRes = await probeMobileOfflineRecoveryOnce({
      creds,
      getLifecycleGeneration: getMobileLifecycleGeneration,
      fetchSessionBoot: () =>
        Promise.resolve({
          bootstrap: SAMPLE_BOOTSTRAP,
          authenticated: false,
          authStatus: "session_expired",
          whoami: null,
          spaces: null,
          workspaceSummary: null,
        }),
      onRecovered: () => {
        throw new Error("Must not recover expired session");
      },
      onAuthError: async (msg, details) => {
        expiredOutcomes.push(await handleMobileOfflineRecoveryAuthError(msg, details));
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(expiredRes).toBe("auth_error");
    expect(expiredOutcomes[0]?.handled).toBe(true);
    expect(expiredOutcomes[0]?.action).toBe("paused_session_expired");
    expect(useAppStore.getState().sessionExpired).toBe(true);
    expect(useAppStore.getState().connection.status).toBe("connected");
    expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("paused_session_expired");

    // 3. 403 FORBIDDEN after setConnectionOfflineReady -> handled=true, exits forbidden workspace
    resetMobileSessionLifecycleForTesting();
    useAppStore.getState().setConnectionOfflineReady({
      baseUrl: creds.baseUrl,
      authMode: creds.authMode,
      token: creds.token,
      whoami: SAMPLE_WHOAMI,
    });
    const forbiddenOutcomes: Array<Awaited<ReturnType<typeof handleMobileOfflineRecoveryAuthError>>> =
      [];
    const forbiddenRes = await probeMobileOfflineRecoveryOnce({
      creds,
      getLifecycleGeneration: getMobileLifecycleGeneration,
      fetchSessionBoot: () =>
        Promise.reject(new InkadeApiError(403, "FORBIDDEN", "Workspace forbidden")),
      onRecovered: () => {
        throw new Error("Must not recover forbidden workspace");
      },
      onAuthError: async (msg, details) => {
        forbiddenOutcomes.push(await handleMobileOfflineRecoveryAuthError(msg, details));
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(forbiddenRes).toBe("auth_error");
    expect(forbiddenOutcomes[0]?.handled).toBe(true);
    expect(forbiddenOutcomes[0]?.action).toBe("resource_denied");
    expect(useAppStore.getState().connection.status).toBe("error");
    expect(useAppStore.getState().needsBootstrapRecovery).toBe(false);

    // 4. Endpoint mismatch fails closed (ignored, active session untouched)
    resetMobileSessionLifecycleForTesting();
    useAppStore.getState().setConnectionOfflineReady({
      baseUrl: creds.baseUrl,
      authMode: creds.authMode,
      token: creds.token,
      whoami: SAMPLE_WHOAMI,
    });
    const wrongEndpointOutcome = await handleMobileOfflineRecoveryAuthError("Stale endpoint", {
      status: 401,
      code: "TOKEN_REVOKED",
      kind: "token_revoked",
      creds: { baseUrl: "https://other.example", authMode: "token", token: "tok_other" },
      generation: getMobileLifecycleGeneration(),
    });
    expect(wrongEndpointOutcome.handled).toBe(false);
    expect(wrongEndpointOutcome.ignoredReason).toBe("identity_mismatch");
    expect(useAppStore.getState().connection.status).toBe("connected");
  });

  test("OS reconnect keeps synthetic offline_fallback session gated behind sessionBoot recovery before flipping online", async () => {
    const syntheticWhoami = createOfflineFallbackWhoami("token", null);
    useAppStore.getState().setConnectionOfflineReady({
      baseUrl: "https://inkade.test",
      authMode: "token",
      token: "tok_synth",
      whoami: syntheticWhoami,
    });
    expect(useAppStore.getState().isOnline).toBe(false);
    expect(useAppStore.getState().needsBootstrapRecovery).toBe(true);

    const syncOnlineCalls: boolean[] = [];
    let probeTriggered = 0;
    applyMobileOsConnectivityTransition({
      networkOnline: true,
      needsBootstrapRecovery: useAppStore.getState().needsBootstrapRecovery,
      setStoreOnline: (next) => useAppStore.getState().setIsOnline(next),
      setSyncOnline: (next) => syncOnlineCalls.push(next),
      triggerRecoveryProbe: () => {
        probeTriggered += 1;
      },
    });
    // Must NOT blindly go online on synthetic ws_default whoami
    expect(useAppStore.getState().isOnline).toBe(false);
    expect(syncOnlineCalls).toEqual([false]);
    expect(probeTriggered).toBe(1);

    // Once sessionBoot succeeds, real whoami replaces synthetic ws_default and clears needsBootstrapRecovery
    const outcome = await probeMobileOfflineRecoveryOnce({
      creds: { baseUrl: "https://inkade.test", authMode: "token", token: "tok_synth" },
      getLifecycleGeneration: getMobileLifecycleGeneration,
      fetchSessionBoot: () => Promise.resolve(makeAuthenticatedBoot()),
      onRecovered: (whoami) => {
        useAppStore.getState().setConnectionReady({
          baseUrl: "https://inkade.test",
          authMode: "token",
          token: "tok_synth",
          whoami,
        });
        useAppStore.getState().setIsOnline(true);
      },
      onAuthError: () => {},
      fallbackErrorMessage: "Unknown error",
    });
    expect(outcome).toBe("recovered");
    expect(useAppStore.getState().isOnline).toBe(true);
    expect(useAppStore.getState().needsBootstrapRecovery).toBe(false);
    const conn = useAppStore.getState().connection;
    expect(conn.status).toBe("connected");
    if (conn.status === "connected") {
      expect(conn.whoami.workspaceId).toBe(SAMPLE_WHOAMI.workspaceId);
      expect(conn.whoami.serverInstanceId).toBe("srv_rec_1");
    }
  });

  test("OS connectivity restores isOnline=true when offline-fallback exits via auth error, sessionExpired, or sign-out so /connect never deadlocks", () => {
    const syncCalls: boolean[] = [];

    // 1. Active offline-fallback stays offline while awaiting sessionBoot
    applyMobileOsConnectivityTransition({
      networkOnline: true,
      needsBootstrapRecovery: true,
      sessionExpired: false,
      connectionStatus: "connected",
      setStoreOnline: (next) => useAppStore.getState().setIsOnline(next),
      setSyncOnline: (next) => syncCalls.push(next),
    });
    expect(useAppStore.getState().isOnline).toBe(false);

    // 2. SESSION_EXPIRED pauses offline-fallback -> restores isOnline=true for /connect re-auth
    applyMobileOsConnectivityTransition({
      networkOnline: true,
      needsBootstrapRecovery: true,
      sessionExpired: true,
      connectionStatus: "connected",
      setStoreOnline: (next) => useAppStore.getState().setIsOnline(next),
      setSyncOnline: (next) => syncCalls.push(next),
    });
    expect(useAppStore.getState().isOnline).toBe(true);

    // 3. TOKEN_REVOKED / 403 / sign-out (error or unconfigured) -> restores isOnline=true
    useAppStore.getState().setIsOnline(false);
    applyMobileOsConnectivityTransition({
      networkOnline: true,
      needsBootstrapRecovery: false,
      sessionExpired: false,
      connectionStatus: "error",
      setStoreOnline: (next) => useAppStore.getState().setIsOnline(next),
      setSyncOnline: (next) => syncCalls.push(next),
    });
    expect(useAppStore.getState().isOnline).toBe(true);
    expect(syncCalls).toEqual([false, true, true]);
  });

  test("resolveReconnectDisposition resumes same principal when expired session holds synthetic offline_fallback whoami and blocks mismatched creds", () => {
    const syntheticWhoami = createOfflineFallbackWhoami("token", null);
    const previousConnection = {
      status: "connected" as const,
      baseUrl: "https://inkade.test",
      authMode: "token" as const,
      token: "tok_same_1",
      whoami: syntheticWhoami,
    };

    const samePrincipal = resolveReconnectDisposition({
      previousConnection,
      previousLifecycleIdentity: null,
      previousLifecyclePhase: "paused_session_expired",
      previousCreds: {
        baseUrl: "https://inkade.test",
        authMode: "token",
        token: "tok_same_1",
      },
      sessionExpired: true,
      nextBaseUrl: "https://inkade.test",
      nextAuthMode: "token",
      nextToken: "tok_same_1",
      nextWhoami: SAMPLE_WHOAMI,
      hasUnsyncedWork: true,
    });
    expect(samePrincipal).toBe("resume_same_principal");

    const differentTokenWithUnsynced = resolveReconnectDisposition({
      previousConnection,
      previousLifecycleIdentity: null,
      previousLifecyclePhase: "paused_session_expired",
      previousCreds: {
        baseUrl: "https://inkade.test",
        authMode: "token",
        token: "tok_same_1",
      },
      sessionExpired: true,
      nextBaseUrl: "https://inkade.test",
      nextAuthMode: "token",
      nextToken: "tok_other_2",
      nextWhoami: SAMPLE_WHOAMI,
      hasUnsyncedWork: true,
    });
    expect(differentTokenWithUnsynced).toBe("block_principal_mismatch");
  });
});
