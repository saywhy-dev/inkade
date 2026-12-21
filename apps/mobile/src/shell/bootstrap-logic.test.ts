import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asApiTokenId, asSpaceId, asWorkspaceId, type BootstrapResponse, type WorkspaceSummary } from "@inkade/core";
import {
  InkadeApiError,
  inkadeQueryKeys,
  type SessionBootAuthenticatedResponse,
  type SessionBootResponse,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { getSharedMobileHttpTransport } from "../api/mobile-client-factory.ts";
import {
  getMobileSessionLifecycleController,
  handleMobileBootstrapAuthError,
  resetMobileSessionLifecycleForTesting,
} from "../api/mobile-session-lifecycle.ts";
import { useAppStore } from "../store/app-store.ts";
import { runMobileAppBootstrap, type MobileBootstrapAuthDetails } from "./bootstrap-logic.ts";

const SAMPLE_WHOAMI: WhoAmIScopeResponse = {
  workspaceId: asWorkspaceId("ws_1"),
  principalKind: "token",
  tokenId: asApiTokenId("tok_mobile_1"),
  tokenName: "Mobile Phone",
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
      id: asSpaceId("spc_inbox"),
      workspaceId: asWorkspaceId("ws_1"),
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
    id: asWorkspaceId("ws_1"),
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  },
  serverInstanceId: "srv_boot_mobile_1",
};

const SAMPLE_SUMMARY: WorkspaceSummary = {
  spaces: [{ spaceId: asSpaceId("spc_inbox"), slug: "inbox", name: "Inbox", activeCount: 2 }],
  pinnedDocuments: [],
  inboxCount: 1,
  openTaskCount: 3,
  attentionThreadsCount: 0,
  runningThreadsCount: 0,
  failedThreadsCount: 0,
  waitingThreadsCount: 0,
  unreadDigestDocsCount: 0,
  failedBriefingsCount: 0,
  tags: [],
  dailyActivity: [],
};

function makeAuthenticatedSessionBoot(): SessionBootAuthenticatedResponse {
  return {
    bootstrap: SAMPLE_BOOTSTRAP,
    authenticated: true,
    authStatus: "authenticated",
    whoami: SAMPLE_WHOAMI,
    spaces: SAMPLE_WHOAMI.visibleSpaces,
    workspaceSummary: SAMPLE_SUMMARY,
  };
}

describe("@inkade/mobile cold-start bootstrap logic", () => {
  beforeEach(() => {
    resetMobileSessionLifecycleForTesting();
    useAppStore.setState({ connection: { status: "booting" } });
  });

  afterEach(() => {
    resetMobileSessionLifecycleForTesting();
    useAppStore.setState({ connection: { status: "booting" } });
  });

  test("runMobileAppBootstrap seeds caches on single-RTT auth, transitions 401/403 to error, and degrades TypeError offline", async () => {
    const events: string[] = [];

    // 1. Missing credentials -> unconfigured
    const unconf = await runMobileAppBootstrap({
      loadCredentials: () => Promise.resolve(null),
      loadCachedWhoami: () => null,
      fetchSessionBoot: () => Promise.resolve(makeAuthenticatedSessionBoot()),
      onUnconfigured: () => events.push("unconfigured"),
      onConnecting: () => events.push("connecting"),
      onConnected: () => events.push("connected"),
      onAuthError: () => {
        events.push("auth_error");
      },
      onOfflineFallback: () => events.push("offline_fallback"),
      fallbackErrorMessage: "Unknown error",
    });
    expect(unconf).toEqual({ kind: "unconfigured" });
    expect(events).toEqual(["unconfigured"]);

    // 1b. Authenticated sessionBoot seeds QueryClient caches (bootstrap, whoami + serverInstanceId, spaces, workspaceSummary)
    const queryClient = new QueryClient();
    const okBoot = makeAuthenticatedSessionBoot();
    const okOutcome = await runMobileAppBootstrap({
      loadCredentials: () =>
        Promise.resolve({
          baseUrl: "https://inkade.app",
          authMode: "token",
          token: "tok_valid_1",
        }),
      loadCachedWhoami: () => null,
      fetchSessionBoot: () => Promise.resolve(okBoot),
      queryClient,
      onUnconfigured: () => {},
      onConnecting: () => {},
      onConnected: () => {},
      onAuthError: () => {},
      onOfflineFallback: () => {},
      fallbackErrorMessage: "Unknown error",
    });
    expect(okOutcome.kind).toBe("connected");
    expect(queryClient.getQueryData(inkadeQueryKeys.bootstrap())).toEqual(SAMPLE_BOOTSTRAP);
    expect(queryClient.getQueryData(inkadeQueryKeys.spaces(false))).toEqual(SAMPLE_WHOAMI.visibleSpaces);
    expect(queryClient.getQueryData(inkadeQueryKeys.workspaceSummary())).toEqual(SAMPLE_SUMMARY);
    expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toEqual({
      ...SAMPLE_WHOAMI,
      serverInstanceId: "srv_boot_mobile_1",
    });

    // 2. 401 Unauthorized & 403 Forbidden -> auth_error (never offline fallback)
    for (const status of [401, 403] as const) {
      let authErrMsg = "";
      let offlineCalled = false;
      const res = await runMobileAppBootstrap({
        loadCredentials: () =>
          Promise.resolve({
            baseUrl: "https://inkade.app",
            authMode: "token",
            token: "tok_revoked",
          }),
        loadCachedWhoami: () => SAMPLE_WHOAMI,
        fetchSessionBoot: () =>
          Promise.reject(new InkadeApiError(status, "UNAUTHORIZED", `HTTP ${status}`)),
        onUnconfigured: () => {},
        onConnecting: () => {},
        onConnected: () => {},
        onAuthError: (msg) => {
          authErrMsg = msg;
        },
        onOfflineFallback: () => {
          offlineCalled = true;
        },
        fallbackErrorMessage: "Unknown error",
      });
      expect(res).toEqual({ kind: "auth_error", status, message: `HTTP ${status}` });
      expect(authErrMsg).toBe(`HTTP ${status}`);
      expect(offlineCalled).toBe(false);
    }

    // 3. Network TypeError -> offline fallback preserving cachedWhoami
    const preservedWhoamis: Array<WhoAmIScopeResponse | null> = [];
    const offlineRes = await runMobileAppBootstrap({
      loadCredentials: () =>
        Promise.resolve({
          baseUrl: "https://inkade.app",
          authMode: "token",
          token: "tok_valid",
        }),
      loadCachedWhoami: () => SAMPLE_WHOAMI,
      fetchSessionBoot: () => Promise.reject(new TypeError("Network request failed")),
      onUnconfigured: () => {},
      onConnecting: () => {},
      onConnected: () => {},
      onAuthError: () => {
        throw new Error("Network failure must not trigger auth error");
      },
      onOfflineFallback: (cached) => {
        preservedWhoamis.push(cached);
      },
      fallbackErrorMessage: "Unknown error",
    });
    expect(offlineRes).toEqual({ kind: "offline_fallback", cachedWhoami: SAMPLE_WHOAMI });
    expect(preservedWhoamis).toEqual([SAMPLE_WHOAMI]);
  });

  test("cold-start distinguishes sessionBoot authStatus states (token_revoked wipes and evicts transport cache, never degrades offline)", async () => {
    resetMobileSessionLifecycleForTesting();
    const seenKinds: MobileBootstrapAuthDetails["kind"][] = [];

    for (const [authStatus, expectedStatus, expectedKind] of [
      ["session_expired", 401, "session_expired"],
      ["invalid_token", 401, "session_expired"],
      ["unauthenticated", 401, "session_expired"],
      ["forbidden", 403, "resource_forbidden"],
      ["token_revoked", 401, "token_revoked"],
    ] as const) {
      resetMobileSessionLifecycleForTesting();
      const queryClient = new QueryClient();
      queryClient.setQueryData(inkadeQueryKeys.whoami(), SAMPLE_WHOAMI);
      const cachedTransportBefore = getSharedMobileHttpTransport(
        "https://inkade.app",
        "token",
        "tok_cold_boot",
      );
      let offlineCalled = false;
      let asyncFinished = false;
      const bootResponse: SessionBootResponse = {
        bootstrap: SAMPLE_BOOTSTRAP,
        authenticated: false,
        authStatus,
      };
      const outcome = await runMobileAppBootstrap({
        loadCredentials: () =>
          Promise.resolve({
            baseUrl: "https://inkade.app",
            authMode: "token",
            token: "tok_cold_boot",
          }),
        loadCachedWhoami: () => SAMPLE_WHOAMI,
        fetchSessionBoot: () => Promise.resolve(bootResponse),
        queryClient,
        onUnconfigured: () => {},
        onConnecting: () => {},
        onConnected: () => {},
        onAuthError: async (message, details) => {
          seenKinds.push(details.kind);
          expect(details.status).toBe(expectedStatus);
          expect(details.kind).toBe(expectedKind);
          const lifecycleOutcome = await handleMobileBootstrapAuthError(message, details);
          if (details.kind === "token_revoked") {
            expect(lifecycleOutcome.action).toBe("token_revoked");
            expect(lifecycleOutcome.localCleared).toBe(true);
            expect(lifecycleOutcome.preservedLocalWork).toBe(false);
          } else {
            expect(lifecycleOutcome.preservedLocalWork).toBe(true);
            expect(lifecycleOutcome.localCleared).toBe(false);
          }
          expect(queryClient.getQueryData(inkadeQueryKeys.whoami())).toBeUndefined();
          expect(
            getSharedMobileHttpTransport("https://inkade.app", "token", "tok_cold_boot"),
          ).not.toBe(cachedTransportBefore);
          asyncFinished = true;
        },
        onOfflineFallback: () => {
          offlineCalled = true;
        },
        fallbackErrorMessage: "Unknown error",
      });
      expect(outcome.kind).toBe("auth_error");
      expect(offlineCalled).toBe(false);
      expect(asyncFinished).toBe(true);
    }

    expect(seenKinds).toEqual([
      "session_expired",
      "session_expired",
      "session_expired",
      "resource_forbidden",
      "token_revoked",
    ]);
    expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("revoked");
    resetMobileSessionLifecycleForTesting();
  });

  test("propagates errors thrown by onAuthError instead of degrading to offline_fallback", async () => {
    let offlineCalled = false;
    const authBoom = new Error("auth handler assertion failure");
    let caught: unknown = null;
    try {
      await runMobileAppBootstrap({
        loadCredentials: () =>
          Promise.resolve({
            baseUrl: "https://inkade.app",
            authMode: "token",
            token: "tok_expired",
          }),
        loadCachedWhoami: () => SAMPLE_WHOAMI,
        fetchSessionBoot: () =>
          Promise.resolve({
            bootstrap: SAMPLE_BOOTSTRAP,
            authenticated: false,
            authStatus: "session_expired",
          }),
        onUnconfigured: () => {},
        onConnecting: () => {},
        onConnected: () => {},
        onAuthError: () => Promise.reject(authBoom),
        onOfflineFallback: () => {
          offlineCalled = true;
        },
        fallbackErrorMessage: "Unknown error",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(authBoom);
    expect(offlineCalled).toBe(false);
  });
});
