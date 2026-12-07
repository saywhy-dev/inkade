import { describe, expect, test } from "bun:test";
import { asApiTokenId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { InkadeApiError, type WhoAmIScopeResponse } from "@inkade/sdk";
import {
  handleMobileWebShellMessage,
  isSafeMobileExternalUrl,
  runMobileAppBootstrap,
  type MobileWebShellMessageHandlers,
} from "./bootstrap-logic.ts";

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
    allowedKinds: null,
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

describe("@inkade/mobile bootstrap & web shell message logic", () => {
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
      onAuthError: () => events.push("auth_error"),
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

  test("handleMobileWebShellMessage executes sign_out credential cleanup and blocks javascript:/file: external URLs", async () => {
    const openedUrls: string[] = [];
    const actions: string[] = [];
    let clearedCreds = false;
    let clearShouldFail = false;

    const handlers: MobileWebShellMessageHandlers = {
      onReady: (path) => actions.push(`ready:${path}`),
      onServerUnreachable: (msg) => actions.push(`unreachable:${msg}`),
      onThemeSync: (p) =>
        actions.push(`theme:${String(p.isDark)}:${p.backgroundColor}:${p.preference ?? ""}`),
      onOpenNativeCapture: (p) => actions.push(`capture:${p.target ?? ""}:${p.url ?? ""}`),
      onOpenShellSettings: () => actions.push("shell"),
      clearCredentials: () => {
        clearedCreds = true;
        if (clearShouldFail) {
          return Promise.reject(new Error("Keychain delete failed"));
        }
        return Promise.resolve();
      },
      onSignOutComplete: () => actions.push("sign_out_complete"),
      openExternalUrl: (url) => {
        openedUrls.push(url);
      },
      onHaptic: (style) => actions.push(`haptic:${style}`),
      offlineFallbackMessage: "Offline",
    };

    // sign_out clears credentials and completes sign-out even if SecureStore delete rejects
    clearShouldFail = true;
    expect(
      await handleMobileWebShellMessage(JSON.stringify({ kind: "sign_out" }), handlers),
    ).toBe(true);
    expect(clearedCreds).toBe(true);
    expect(actions).toContain("sign_out_complete");

    // open_external_url blocks javascript:, file:, data: (including mixed case) and allows https:
    expect(
      await handleMobileWebShellMessage(
        JSON.stringify({ kind: "open_external_url", url: "javascript:alert(1)" }),
        handlers,
      ),
    ).toBe(false);
    expect(
      await handleMobileWebShellMessage(
        JSON.stringify({ kind: "open_external_url", url: "JaVaScRiPt:alert(1)" }),
        handlers,
      ),
    ).toBe(false);
    expect(
      await handleMobileWebShellMessage(
        JSON.stringify({ kind: "open_external_url", url: "file:///etc/passwd" }),
        handlers,
      ),
    ).toBe(false);
    expect(
      await handleMobileWebShellMessage(
        JSON.stringify({ kind: "open_external_url", url: "https://inkade.app/docs" }),
        handlers,
      ),
    ).toBe(true);
    expect(openedUrls).toEqual(["https://inkade.app/docs"]);

    // Direct helper check for dangerous protocols
    expect(isSafeMobileExternalUrl("https://inkade.app")).toBe(true);
    expect(isSafeMobileExternalUrl("HTTP://127.0.0.1:3456")).toBe(true);
    expect(isSafeMobileExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMobileExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeMobileExternalUrl("data:text/html,hi")).toBe(false);

    // ready, server_unreachable fallback message, theme_sync, capture, haptic
    await handleMobileWebShellMessage(JSON.stringify({ kind: "ready", path: "/daily" }), handlers);
    await handleMobileWebShellMessage(JSON.stringify({ kind: "server_unreachable" }), handlers);
    await handleMobileWebShellMessage(
      JSON.stringify({
        kind: "theme_sync",
        isDark: true,
        backgroundColor: "#111111",
        preference: "system",
        surface: "dark",
      }),
      handlers,
    );
    await handleMobileWebShellMessage(
      JSON.stringify({ kind: "open_native_capture", target: "clip", url: "https://example.com" }),
      handlers,
    );
    await handleMobileWebShellMessage(JSON.stringify({ kind: "haptic", style: "success" }), handlers);

    expect(actions).toEqual([
      "sign_out_complete",
      "ready:/daily",
      "unreachable:Offline",
      "theme:true:#111111:system",
      "capture:clip:https://example.com",
      "haptic:success",
    ]);
  });
});
