import { describe, expect, test } from "bun:test";
import { asApiTokenId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { InkadeApiError, type WhoAmIScopeResponse } from "@inkade/sdk";
import {
  getMobileSessionLifecycleController,
  handleMobileBootstrapAuthError,
  resetMobileSessionLifecycleForTesting,
} from "../api/mobile-session-lifecycle.ts";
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
    },
  ],
};

describe("@inkade/mobile cold-start bootstrap logic", () => {
  test("runMobileAppBootstrap transitions 401/403 to error and degrades network TypeError to offline-connected with cachedWhoami", async () => {
    const events: string[] = [];

    // 1. Missing credentials -> unconfigured
    const unconf = await runMobileAppBootstrap({
      loadCredentials: () => Promise.resolve(null),
      loadCachedWhoami: () => null,
      fetchWhoami: () => Promise.resolve(SAMPLE_WHOAMI),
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
        fetchWhoami: () => Promise.reject(new InkadeApiError(status, "UNAUTHORIZED", `HTTP ${status}`)),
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
      fetchWhoami: () => Promise.reject(new TypeError("Network request failed")),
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

  test("cold-start distinguishes ordinary 401/403 from explicit TOKEN_REVOKED and awaits async handler", async () => {
    resetMobileSessionLifecycleForTesting();
    const seenKinds: MobileBootstrapAuthDetails["kind"][] = [];

    for (const [status, code, expectedKind] of [
      [401, "UNAUTHORIZED", "session_expired"],
      [403, "FORBIDDEN", "resource_forbidden"],
      [401, "TOKEN_REVOKED", "token_revoked"],
    ] as const) {
      resetMobileSessionLifecycleForTesting();
      let asyncFinished = false;
      const outcome = await runMobileAppBootstrap({
        loadCredentials: () =>
          Promise.resolve({
            baseUrl: "https://inkade.app",
            authMode: "token",
            token: "tok_cold",
          }),
        loadCachedWhoami: () => SAMPLE_WHOAMI,
        fetchWhoami: () => Promise.reject(new InkadeApiError(status, code, `Err ${code}`)),
        onUnconfigured: () => {},
        onConnecting: () => {},
        onConnected: () => {},
        onAuthError: async (message, details) => {
          seenKinds.push(details.kind);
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
          asyncFinished = true;
        },
        onOfflineFallback: () => {},
        fallbackErrorMessage: "Unknown error",
      });
      expect(outcome).toEqual({ kind: "auth_error", status, message: `Err ${code}` });
      expect(asyncFinished).toBe(true);
    }

    expect(seenKinds).toEqual(["session_expired", "resource_forbidden", "token_revoked"]);
    expect(getMobileSessionLifecycleController().getSnapshot().phase).toBe("revoked");
    resetMobileSessionLifecycleForTesting();
  });
});
