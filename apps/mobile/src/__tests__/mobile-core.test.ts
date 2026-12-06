import { Database } from "bun:sqlite";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { runInNewContext } from "node:vm";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  PROPERTY_OPTION_COLORS,
  type Space,
} from "@inkade/core";
import {
  InkadeApiError,
  InkadeClient,
  isLikelyNetworkError,
  type FetchLike,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import {
  discardDeadLetterMutation,
  flushOfflineMutationQueue,
  formatDeadLetterAsMarkdown,
  listDeadLetterMutations,
  retryDeadLetterMutation,
} from "@inkade/sdk/offline";
import {
  CAPTURE_TARGETS,
  formatCaptureRoutePath,
  isCaptureTarget,
  parseCaptureIncomingParams,
} from "../lib/capture-intent.ts";
import { formatErrorMessage } from "../lib/errors.ts";
import { isHttpUrl, isStrictHttpUrl, normalizeServerBaseUrl } from "../lib/url.ts";
import {
  ALMOST_READY_THRESHOLD,
  DEFAULT_HOLD_DURATION_MS,
  advanceMobileHoldProgress,
} from "../lib/v35-primitives.ts";
import {
  deriveCaptureTitle,
  formatDeadLetterItemViewModel,
  formatPrincipalDisplayName,
  resolveDefaultCaptureSpaceId,
  resolveOfflineBannerState,
  resolveToastAccentColor,
  resolveWebFallbackViewState,
  selectActiveSpaces,
} from "../lib/view-models.ts";
import {
  buildWebShellBootstrapScript,
  classifyWebViewNavigation,
  mapDeepLinkToShellAction,
  resolveShellRouteUrl,
} from "../shell/web-shell-bridge.ts";
import { redirectSystemPath } from "../../app/+native-intent.tsx";
import { isMobileAuthMode } from "../storage/credentials.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { writeKvString } from "../storage/kv.ts";
import {
  SqliteOfflineCacheBackend,
  type SqliteBindPrimitive,
  type SqliteDbDriver,
} from "../storage/sqlite-offline-backend.ts";
import { loadCachedWhoami } from "../store/whoami-cache.ts";
import { useAppStore } from "../store/app-store.ts";
import { readAllThemePrefs, THEME_PREF_SPECS } from "../theme/theme-prefs.ts";
import {
  buildMobileTheme,
  getMinTouchTarget,
  MOTION_DURATIONS,
  resolveSpaceColor,
  SPACE_COLOR_HEX,
  TYPESET_SPECS,
} from "../theme/tokens.ts";

function createBunSqliteDriver(): { driver: SqliteDbDriver; db: Database } {
  const db = new Database(":memory:");
  const driver: SqliteDbDriver = {
    execAsync(source) {
      db.exec(source);
      return Promise.resolve();
    },
    runAsync(source: string, params: readonly SqliteBindPrimitive[]) {
      return Promise.resolve(db.query(source).run(...params));
    },
    getFirstAsync<T>(source: string, params: readonly SqliteBindPrimitive[]): Promise<T | null> {
      return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
    },
    getAllAsync<T>(source: string, params: readonly SqliteBindPrimitive[]): Promise<T[]> {
      return Promise.resolve(db.query(source).all(...params) as T[]);
    },
  };
  return { driver, db };
}

function makeTestWhoami(overrides?: Partial<WhoAmIScopeResponse>): WhoAmIScopeResponse {
  return {
    workspaceId: asWorkspaceId("ws_1"),
    principalKind: "token",
    tokenId: null,
    tokenName: "Mobile Dev",
    userId: null,
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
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
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedKinds: null,
      denyHardDelete: true,
    },
    ...overrides,
  };
}

afterEach(() => {
  useAppStore.getState().clearConnection();
});

function executeBootstrapInSandbox(
  script: string,
  initialStorage: Record<string, string> = {},
): {
  readonly returnValue: unknown;
  readonly shellPayload: unknown;
  readonly storage: Map<string, string>;
  readonly dataset: Record<string, string>;
} {
  const storage = new Map<string, string>(Object.entries(initialStorage));
  const dataset: Record<string, string> = {};
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  };
  const win: Record<string, unknown> = { localStorage };
  const doc = { documentElement: { dataset } };
  const returnValue: unknown = runInNewContext(script, {
    window: win,
    document: doc,
    localStorage,
  });
  return {
    returnValue,
    shellPayload: win["__INKADE_MOBILE_SHELL__"],
    storage,
    dataset,
  };
}

function hexLuminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return Number.NaN;
  const r = Number.parseInt(match[1]!, 16) / 255;
  const g = Number.parseInt(match[2]!, 16) / 255;
  const b = Number.parseInt(match[3]!, 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe("apps/mobile thin-shell core logic", () => {
  test("executes XSS-safe WebView bootstrap script in VM sandbox for token and local-auto modes", () => {
    const tokenWithScriptTag = "ink_live_123</script><img onerror=alert(1)>";
    const tokenScript = buildWebShellBootstrapScript({
      authMode: "token",
      token: tokenWithScriptTag,
      platform: "android",
      locale: "zh-CN",
    });
    // Raw script text must escape HTML closing tags so inline injection cannot break out of <script>.
    expect(tokenScript).not.toContain("</script>");
    expect(tokenScript).not.toContain("<img");

    const tokenRun = executeBootstrapInSandbox(tokenScript);
    expect(tokenRun.returnValue).toBe(true);
    expect(tokenRun.shellPayload).toEqual({
      version: 1,
      platform: "android",
      authMode: "token",
      token: tokenWithScriptTag,
      locale: "zh-CN",
    });
    expect(tokenRun.storage.get("inkade:auth-token")).toBe(tokenWithScriptTag);
    expect(tokenRun.storage.get("inkade:locale")).toBe("zh-CN");
    expect(tokenRun.dataset).toEqual({
      mobileShell: "native",
      mobilePlatform: "android",
    });

    const localAutoScript = buildWebShellBootstrapScript({
      authMode: "local-auto",
      token: "ignored_token",
      platform: "ios",
    });
    expect(localAutoScript).not.toContain("ignored_token");

    const localAutoRun = executeBootstrapInSandbox(localAutoScript, {
      "inkade:auth-token": "stale_previous_token",
    });
    expect(localAutoRun.returnValue).toBe(true);
    expect(localAutoRun.shellPayload).toEqual({
      version: 1,
      platform: "ios",
      authMode: "local-auto",
    });
    expect(localAutoRun.storage.has("inkade:auth-token")).toBe(false);
    expect(localAutoRun.dataset).toEqual({
      mobileShell: "native",
      mobilePlatform: "ios",
    });
  });

  test("resolves safe same-origin workspace URLs and rejects open redirects", () => {
    expect(resolveShellRouteUrl("http://127.0.0.1:3488///", "/threads")).toBe(
      "http://127.0.0.1:3488/threads",
    );
    expect(resolveShellRouteUrl("https://notes.example.com", "//evil.com")).toBe(
      "https://notes.example.com/daily",
    );
    expect(resolveShellRouteUrl("https://notes.example.com", "https://evil.com")).toBe(
      "https://notes.example.com/daily",
    );
  });

  test("maps inkade:// deep links and Android share links into shell or web routes", () => {
    expect(
      mapDeepLinkToShellAction("inkade://capture?target=inbox&text=hello&title=Greeting"),
    ).toEqual({
      kind: "capture",
      params: { target: "inbox", text: "hello", title: "Greeting" },
    });
    expect(mapDeepLinkToShellAction("inkade://doc/doc_42")).toEqual({
      kind: "web_path",
      path: "/docs/doc_42",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-11-24")).toEqual({
      kind: "web_path",
      path: "/daily/2026-11-24",
    });
    expect(mapDeepLinkToShellAction("inkade://threads")).toEqual({
      kind: "web_path",
      path: "/threads",
    });
    expect(mapDeepLinkToShellAction("inkade://web?path=%2Flibrary")).toEqual({
      kind: "web_path",
      path: "/library",
    });
    expect(mapDeepLinkToShellAction("/library")).toEqual({
      kind: "web_path",
      path: "/library",
    });
    expect(mapDeepLinkToShellAction("inkade://web?path=%2F%2Fevil.com")).toEqual({
      kind: "web_path",
      path: "/daily",
    });
    expect(mapDeepLinkToShellAction("inkade://shell")).toEqual({ kind: "shell" });
    expect(mapDeepLinkToShellAction("inkade://connect")).toEqual({ kind: "connect" });
    expect(mapDeepLinkToShellAction("https://example.com")).toBeNull();

    // Explicit paths must NOT be hijacked into capture by a stray ?url= or ?text= query param
    expect(mapDeepLinkToShellAction("inkade://settings?url=https://x.example")).toEqual({
      kind: "web_path",
      path: "/settings",
    });
    expect(mapDeepLinkToShellAction("inkade://doc/doc_123?url=https://x.example&text=hi")).toEqual({
      kind: "web_path",
      path: "/docs/doc_123",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-12-01?url=https://x.example")).toEqual({
      kind: "web_path",
      path: "/daily/2026-12-01",
    });
    expect(mapDeepLinkToShellAction("inkade://shell?url=https://x.example")).toEqual({
      kind: "shell",
    });
    expect(mapDeepLinkToShellAction("inkade://connect?url=https://x.example")).toEqual({
      kind: "connect",
    });

    // Only capture, share, or root paths enter capture via url/text query params
    expect(mapDeepLinkToShellAction("inkade://share?url=https://inkade.app&title=Shared")).toEqual({
      kind: "capture",
      params: { url: "https://inkade.app", title: "Shared" },
    });
    expect(mapDeepLinkToShellAction("inkade://?url=https://inkade.app")).toEqual({
      kind: "capture",
      params: { url: "https://inkade.app" },
    });
    expect(mapDeepLinkToShellAction("/?text=QuickNote")).toEqual({
      kind: "capture",
      params: { text: "QuickNote" },
    });

    // redirectSystemPath preserves route equivalence with mapDeepLinkToShellAction
    useAppStore.getState().consumePendingWebPath();
    expect(
      redirectSystemPath({ path: "inkade://settings?url=https://x.example", initial: true }),
    ).toBe("/web");
    expect(useAppStore.getState().pendingWebPath).toBe("/settings");

    expect(
      redirectSystemPath({ path: "inkade://doc/doc_99?url=https://x.example", initial: false }),
    ).toBe("/web");
    expect(useAppStore.getState().pendingWebPath).toBe("/docs/doc_99");

    expect(
      redirectSystemPath({ path: "inkade://share?url=https://inkade.app&title=Clip", initial: true }),
    ).toBe("/capture?url=https%3A%2F%2Finkade.app&title=Clip");
    expect(redirectSystemPath({ path: "inkade://shell", initial: false })).toBe("/shell");
    expect(redirectSystemPath({ path: "inkade://connect", initial: false })).toBe("/connect");
    expect(redirectSystemPath({ path: "inkade://unknown-route", initial: false })).toBe("/web");
    expect(redirectSystemPath({ path: "/custom-local", initial: false })).toBe("/custom-local");
  });

  test("unifies inkade:// deep-link routes without %2520 double-encoding and rejects open redirects", () => {
    expect(mapDeepLinkToShellAction("inkade://doc/doc%2042")).toEqual({
      kind: "web_path",
      path: "/docs/doc%2042",
    });
    expect(mapDeepLinkToShellAction("inkade://docs/doc_99#node=nod_3")).toEqual({
      kind: "web_path",
      path: "/docs/doc_99?nodeId=nod_3",
    });
    expect(mapDeepLinkToShellAction("inkade://thread/bb/thr_123")).toEqual({
      kind: "web_path",
      path: "/threads?ade=bb&threadId=thr_123",
    });
    expect(mapDeepLinkToShellAction("inkade://settings/tokens")).toEqual({
      kind: "web_path",
      path: "/settings/tokens",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-11-24?nodeId=nod_42")).toEqual({
      kind: "web_path",
      path: "/daily/2026-11-24?nodeId=nod_42",
    });
    expect(mapDeepLinkToShellAction("inkade://daily/2026-02-31")).toBeNull();
    expect(mapDeepLinkToShellAction("//evil.com")).toBeNull();
    expect(mapDeepLinkToShellAction("/\\evil.com")).toBeNull();
    expect(mapDeepLinkToShellAction("inkade://web?path=%2F%2Fevil.com")).toEqual({
      kind: "web_path",
      path: "/daily",
    });
  });

  test("classifies WebView navigation URLs strictly by origin and scheme safety", () => {
    const base = "http://127.0.0.1:3488";
    expect(classifyWebViewNavigation("http://127.0.0.1:3488/daily", base)).toBe(
      "allow_in_webview",
    );
    expect(classifyWebViewNavigation("about:blank", base)).toBe("allow_in_webview");
    expect(classifyWebViewNavigation("https://inkade.app/docs", base)).toBe("open_external");
    expect(classifyWebViewNavigation("bb://thread/thr_1", base)).toBe("open_external");
    expect(classifyWebViewNavigation("paseo://workspace/main", base)).toBe("open_external");
    expect(classifyWebViewNavigation("cursor://thread/cur_1", base)).toBe("open_external");
    expect(classifyWebViewNavigation("javascript:alert(1)", base)).toBe("block");
    expect(classifyWebViewNavigation("JaVaScRiPt:alert(1)", base)).toBe("block");
    expect(classifyWebViewNavigation("DATA:text/html,<script>alert(1)</script>", base)).toBe("block");
    expect(classifyWebViewNavigation("FiLe:///etc/passwd", base)).toBe("block");
    expect(classifyWebViewNavigation("VbScRiPt:msgbox(1)", base)).toBe("block");
    expect(classifyWebViewNavigation("BlOb:https://inkade.app/1", base)).toBe("block");
    expect(classifyWebViewNavigation("about:srcdoc", base)).toBe("block");
    expect(classifyWebViewNavigation("file:///etc/passwd", base)).toBe("block");
  });

  test("persists and replays mutations via real SQLite OfflineMutationQueueBackend", async () => {
    const { driver } = createBunSqliteDriver();
    const backend = new SqliteOfflineCacheBackend(() => Promise.resolve(driver));

    await backend.putMutation({
      id: "m1",
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_1"),
      documentId: asDocumentId("doc_sql_1"),
      queuedAt: "2026-11-24T01:00:00.000Z",
      attempts: 0,
      input: { title: "Updated Title", expectedVersion: 1 },
    });

    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              document: {
                id: asDocumentId("doc_sql_1"),
                title: "Updated Title",
                version: 2,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });

    const result = await flushOfflineMutationQueue(backend, client);
    expect(result.applied).toEqual(["m1"]);
    expect(result.remaining).toBe(0);
    expect(await backend.listMutations()).toEqual([]);
    expect(normalizeServerBaseUrl("https://notes.example.com///")).toBe("https://notes.example.com");
    expect(normalizeServerBaseUrl("ftp://bad.host")).toBeNull();
  });

  test("logs structured warnings and recovers valid rows when SQLite contains corrupted mutations", async () => {
    const { driver, db } = createBunSqliteDriver();
    const backend = new SqliteOfflineCacheBackend(() => Promise.resolve(driver));

    await backend.putMutation({
      id: "m_valid",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_1"),
      date: "2026-12-06",
      queuedAt: "2026-12-06T03:00:00.000Z",
      attempts: 0,
      input: { contentMarkdown: "Keep me" },
    });
    db.query(
      "INSERT INTO offline_mutations (id, queued_at, attempts, payload_json) VALUES (?, ?, ?, ?)",
    ).run("m_bad_json", "2026-12-06T01:00:00.000Z", 0, "{not-valid-json");
    db.query(
      "INSERT INTO offline_mutations (id, queued_at, attempts, payload_json) VALUES (?, ?, ?, ?)",
    ).run(
      "m_bad_schema",
      "2026-12-06T02:00:00.000Z",
      0,
      JSON.stringify({ id: "m_bad_schema", kind: "unknown_kind", queuedAt: "x", attempts: 0 }),
    );

    const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const recovered = await backend.listMutations();
      expect(recovered).toHaveLength(1);
      expect(recovered[0]?.id).toBe("m_valid");
      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy.mock.calls[0]?.[1]).toMatchObject({ rowId: "m_bad_json" });
      expect(warnSpy.mock.calls[1]?.[1]).toMatchObject({ rowId: "m_bad_schema" });
    } finally {
      warnSpy.mockRestore();
    }
  });

  test("normalizes capture intent, URLs, auth modes, and route paths consistently", () => {
    expect(CAPTURE_TARGETS).toEqual(["daily", "inbox", "clip"]);
    expect(isCaptureTarget("inbox")).toBe(true);
    expect(isCaptureTarget("unknown")).toBe(false);
    expect(isMobileAuthMode("token")).toBe(true);
    expect(isMobileAuthMode("local-auto")).toBe(true);
    expect(isMobileAuthMode("oauth")).toBe(false);
    expect(isHttpUrl("https://inkade.app/docs")).toBe(true);
    expect(isStrictHttpUrl("https://inkade.app/docs")).toBe(true);
    expect(isStrictHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isStrictHttpUrl("https://")).toBe(false);
    expect(
      formatCaptureRoutePath({ target: "inbox", text: "note", spaceId: "spc_1" }),
    ).toBe("/capture?target=inbox&text=note&spaceId=spc_1");

    expect(
      parseCaptureIncomingParams({
        text: "SharedNoteFromAndroid https://inkade.app/docs",
        title: "ShareTitle",
      }),
    ).toEqual({
      target: "inbox",
      content: "SharedNoteFromAndroid https://inkade.app/docs",
      url: "https://inkade.app/docs",
      title: "ShareTitle",
      detectedUrl: "https://inkade.app/docs",
    });

    expect(parseCaptureIncomingParams({ url: "https://inkade.app" })).toEqual({
      target: "clip",
      content: "",
      url: "https://inkade.app",
      title: "",
      detectedUrl: "https://inkade.app",
    });

    expect(
      parseCaptureIncomingParams({ text: "DeepLinkTest", url: "https://inkade.app" }),
    ).toEqual({
      target: "inbox",
      content: "DeepLinkTest\n\nhttps://inkade.app",
      url: "https://inkade.app",
      title: "",
      detectedUrl: "https://inkade.app",
    });

    expect(
      parseCaptureIncomingParams({ target: "daily", text: "Quick thought" }),
    ).toEqual({
      target: "daily",
      content: "Quick thought",
      url: "",
      title: "",
      detectedUrl: null,
    });

    expect(isLikelyNetworkError(new TypeError("Network request failed"))).toBe(true);
    expect(isLikelyNetworkError(new InkadeApiError(409, "CONFLICT", "Version conflict"))).toBe(false);
  });

  test("enforces ConnectionState discriminated union, whoami validation, and toastTimers cleanup", async () => {
    const store = useAppStore.getState();
    store.setConnectionBooting();
    expect(useAppStore.getState().connection).toEqual({ status: "booting" });

    store.setConnectionConnecting("https://notes.example.com", "token", "tok_secret");
    expect(useAppStore.getState().connection).toEqual({
      status: "connecting",
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret",
    });

    const validWhoami = makeTestWhoami();
    store.setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret",
      whoami: validWhoami,
    });
    expect(useAppStore.getState().connection).toEqual({
      status: "connected",
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_secret",
      whoami: validWhoami,
    });
    expect(loadCachedWhoami()).toEqual(validWhoami);

    // Corrupted cached whoami payloads must fail runtime validation cleanly.
    writeKvString(
      MOBILE_KV_KEYS.whoamiCache,
      JSON.stringify({ workspaceId: "ws_1", visibleSpaces: "not-an-array" }),
    );
    expect(loadCachedWhoami()).toBeNull();

    store.setConnectionError("Unauthorized");
    expect(useAppStore.getState().connection).toEqual({
      status: "error",
      message: "Unauthorized",
    });

    const clearSpy = spyOn(globalThis, "clearTimeout");
    try {
      const id1 = store.showToast({ message: "First", tone: "default" }, 40);
      store.dismissToast(id1);
      expect(clearSpy).toHaveBeenCalled();
      expect(useAppStore.getState().toasts).toHaveLength(0);

      store.showToast({ message: "Session A", tone: "warning" }, 40);
      store.clearConnection();
      expect(useAppStore.getState().connection).toEqual({ status: "unconfigured" });
      expect(useAppStore.getState().toasts).toHaveLength(0);

      // Show a fresh toast after clearing connection; old 40ms timer must never clear it early.
      const idNew = store.showToast({ message: "Session B", tone: "success" }, 150);
      await Bun.sleep(60);
      expect(useAppStore.getState().toasts.map((toast) => toast.id)).toContain(idNew);
      store.dismissToast(idNew);
    } finally {
      clearSpy.mockRestore();
    }
  });

  test("resolves offline banner, toast colors, capture helpers, and theme preferences cleanly", () => {
    expect(
      resolveOfflineBannerState({
        isOnline: true,
        isSyncingQueue: false,
        pendingMutationCount: 0,
        deadLetterMutationCount: 0,
      }),
    ).toBeNull();

    expect(
      resolveOfflineBannerState({
        isOnline: true,
        isSyncingQueue: true,
        pendingMutationCount: 3,
        deadLetterMutationCount: 1,
      }),
    ).toEqual({
      tone: "warning",
      icon: "sync",
      messageKey: "mobile.offline.bannerSyncing",
      showManageDeadLetter: true,
      showSyncNow: false,
    });

    expect(
      resolveOfflineBannerState({
        isOnline: true,
        isSyncingQueue: false,
        pendingMutationCount: 0,
        deadLetterMutationCount: 2,
      }),
    ).toEqual({
      tone: "destructive",
      icon: "danger",
      messageKey: "mobile.offline.bannerDeadLetter",
      messageParams: { count: 2 },
      showManageDeadLetter: true,
      showSyncNow: false,
    });

    expect(
      resolveOfflineBannerState({
        isOnline: false,
        isSyncingQueue: false,
        pendingMutationCount: 4,
        deadLetterMutationCount: 0,
      }),
    ).toEqual({
      tone: "warning",
      icon: "offline",
      messageKey: "mobile.offline.bannerOfflineQueued",
      messageParams: { count: 4 },
      showManageDeadLetter: false,
      showSyncNow: false,
    });

    const theme = buildMobileTheme({ preference: "system", systemScheme: "light" });
    expect(resolveToastAccentColor(theme)).toEqual({
      success: theme.colors.success,
      warning: theme.colors.warning,
      error: theme.colors.destructive,
      default: theme.colors.primary,
    });

    expect(formatPrincipalDisplayName(makeTestWhoami({ tokenName: "Phone" }), "None")).toBe("Phone");
    expect(formatPrincipalDisplayName(null, "None")).toBe("None");

    expect(
      formatDeadLetterItemViewModel(
        {
          id: "m_dl",
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_1"),
          date: "2026-12-06",
          queuedAt: "2026-12-06T00:00:00.000Z",
          attempts: 1,
          status: "dead_letter",
          nextRetryAt: null,
          lastError: { status: 403, message: "Forbidden", at: "2026-12-06T00:01:00.000Z" },
          input: { contentMarkdown: "body" },
        },
        "Unknown",
      ),
    ).toEqual({
      id: "m_dl",
      title: "Daily · 2026-12-06",
      kind: "daily_append",
      errorText: "HTTP 403 · Forbidden",
    });

    expect(resolveWebFallbackViewState({ code: 502, message: "Bad Gateway" }, true, false, "Offline")).toEqual({
      showFallbackOverlay: true,
      errorReason: "502",
    });
    expect(resolveWebFallbackViewState(null, true, true, "Offline")).toEqual({
      showFallbackOverlay: false,
      errorReason: "Offline",
    });

    const spaces: readonly Space[] = [
      {
        id: asSpaceId("spc_arch"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        slug: "old",
        name: "Old",
        sortOrder: 0,
        archivedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      ...makeTestWhoami().visibleSpaces,
    ];
    const activeSpaces = selectActiveSpaces(spaces);
    expect(activeSpaces).toHaveLength(1);
    expect(resolveDefaultCaptureSpaceId(undefined, activeSpaces)).toBe(asSpaceId("spc_inbox"));
    expect(deriveCaptureTitle("", "First line\nSecond line", "Fallback")).toBe("First line");
    expect(formatErrorMessage(new Error("Boom"), () => "Unknown error")).toBe("Boom");
    expect(formatErrorMessage({ weird: true }, () => "Unknown error")).toBe("Unknown error");

    writeKvString(THEME_PREF_SPECS.surface.key, "invalid-surface");
    writeKvString(THEME_PREF_SPECS.accent.key, "sage");
    expect(readAllThemePrefs()).toMatchObject({
      surface: "system",
      accent: "sage",
      paper: "default",
    });
  });

  test("keeps SPACE_COLOR_HEX aligned 1:1 with canonical 10-hue semantic palette", () => {
    expect(Object.keys(SPACE_COLOR_HEX)).toEqual([...PROPERTY_OPTION_COLORS]);

    for (const hex of Object.values(SPACE_COLOR_HEX)) {
      expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(resolveSpaceColor("emerald")).toBe("#059669");
    expect(resolveSpaceColor("#123456")).toBe("#123456");
    expect(resolveSpaceColor("not-a-hue")).toBe("#4f46e5");
  });

  test("enforces theme token invariants, touch-target minimums, and monotonic clamped hold progress", () => {
    const hexPattern = /^#[0-9a-f]{6}$/i;
    expect(MOTION_DURATIONS.fast).toBe(220);
    expect(TYPESET_SPECS.standard.fontSizePx).toBe(15.5);

    // Motion durations are strictly increasing positive values.
    expect(MOTION_DURATIONS.stagger).toBeGreaterThan(0);
    expect(MOTION_DURATIONS.stagger).toBeLessThan(MOTION_DURATIONS.micro);
    expect(MOTION_DURATIONS.micro).toBeLessThan(MOTION_DURATIONS.quick);
    expect(MOTION_DURATIONS.quick).toBeLessThan(MOTION_DURATIONS.fast);
    expect(MOTION_DURATIONS.fast).toBeLessThan(MOTION_DURATIONS.medium);
    expect(MOTION_DURATIONS.medium).toBeLessThan(MOTION_DURATIONS.slow);

    // Typeset presets progress monotonically from compact -> standard -> relaxed.
    expect(TYPESET_SPECS.compact.fontSizePx).toBeLessThan(TYPESET_SPECS.standard.fontSizePx);
    expect(TYPESET_SPECS.standard.fontSizePx).toBeLessThan(TYPESET_SPECS.relaxed.fontSizePx);
    expect(TYPESET_SPECS.compact.lineHeight).toBeLessThan(TYPESET_SPECS.relaxed.lineHeight);

    // Platform minimum touch targets satisfy iOS HIG (>= 44pt) and Material Design (>= 48dp).
    expect(getMinTouchTarget("ios")).toBeGreaterThanOrEqual(44);
    expect(getMinTouchTarget("android")).toBeGreaterThanOrEqual(48);

    // Light and dark themes resolve valid hex tokens with clear luminance separation.
    const lightTheme = buildMobileTheme({ preference: "system", systemScheme: "light" });
    const darkTheme = buildMobileTheme({ preference: "system", systemScheme: "dark" });
    expect(lightTheme.isDark).toBe(false);
    expect(darkTheme.isDark).toBe(true);
    for (const theme of [lightTheme, darkTheme]) {
      expect(theme.colors.ground).toMatch(hexPattern);
      expect(theme.colors.background).toMatch(hexPattern);
      expect(theme.colors.foreground).toMatch(hexPattern);
      expect(theme.colors.primary).toMatch(hexPattern);
    }
    expect(hexLuminance(lightTheme.colors.ground)).toBeGreaterThan(
      hexLuminance(darkTheme.colors.ground),
    );
    expect(
      Math.abs(hexLuminance(lightTheme.colors.foreground) - hexLuminance(lightTheme.colors.background)),
    ).toBeGreaterThan(0.5);
    expect(
      Math.abs(hexLuminance(darkTheme.colors.foreground) - hexLuminance(darkTheme.colors.background)),
    ).toBeGreaterThan(0.5);

    // Hold-to-confirm math: monotonic fill/drain and clamped strictly inside [0, 1].
    expect(DEFAULT_HOLD_DURATION_MS).toBeGreaterThan(0);
    expect(ALMOST_READY_THRESHOLD).toBeGreaterThan(0);
    expect(ALMOST_READY_THRESHOLD).toBeLessThan(1);

    let filled = 0;
    for (let step = 0; step < 5; step++) {
      const next = advanceMobileHoldProgress(filled, 300, DEFAULT_HOLD_DURATION_MS, "fill");
      expect(next).toBeGreaterThanOrEqual(filled);
      expect(next).toBeLessThanOrEqual(1);
      filled = next;
    }
    expect(filled).toBe(1);
    expect(advanceMobileHoldProgress(0.9, 5000, DEFAULT_HOLD_DURATION_MS, "fill")).toBe(1);

    let drained = 1;
    for (let step = 0; step < 5; step++) {
      const next = advanceMobileHoldProgress(drained, 150, DEFAULT_HOLD_DURATION_MS, "drain");
      expect(next).toBeLessThanOrEqual(drained);
      expect(next).toBeGreaterThanOrEqual(0);
      drained = next;
    }
    expect(drained).toBe(0);
    expect(advanceMobileHoldProgress(0.1, 5000, DEFAULT_HOLD_DURATION_MS, "drain")).toBe(0);
  });

  test("preserves 401/429 and 409/403 dead-letter mutations in real SQLite backend with explicit recovery", async () => {
    const { driver } = createBunSqliteDriver();
    const backend = new SqliteOfflineCacheBackend(() => Promise.resolve(driver));

    await backend.putMutation({
      id: "m_sql_dead",
      kind: "create_document",
      workspaceId: asWorkspaceId("ws_1"),
      queuedAt: "2026-12-01T01:00:00.000Z",
      attempts: 0,
      input: {
        spaceId: asSpaceId("spc_inbox"),
        kind: "clip",
        title: "Mobile Offline Note",
        contentMarkdown: "Preserved mobile body",
      },
    });
    await backend.putMutation({
      id: "m_sql_tail",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_1"),
      date: "2026-12-01",
      queuedAt: "2026-12-01T02:00:00.000Z",
      attempts: 0,
      input: { contentMarkdown: "Second daily entry" },
    });

    let phase: "401" | "403_first" | "201" = "401";
    const fakeFetch: FetchLike = (input) => {
      let url: string;
      if (typeof input === "string") {
        url = input;
      } else if (input instanceof URL) {
        url = input.toString();
      } else {
        url = input.url;
      }
      if (phase === "401") {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Expired" } }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (phase === "403_first" && url.endsWith("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Denied" } }), {
            status: 403,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/documents/daily/2026-12-01")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              document: { id: asDocumentId("doc_daily"), workspaceId: asWorkspaceId("ws_1") },
              nodes: [],
              bindings: [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            document: { id: asDocumentId("doc_new"), title: "Mobile Offline Note" },
            node: { id: "nod_1" },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
      );
    };
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: fakeFetch,
    });

    const first = await flushOfflineMutationQueue(backend, client);
    expect(first.remaining).toBe(2);
    expect(first.deadLetterCount).toBe(0);

    phase = "403_first";
    // Tight-loop test: ignore the 1s backoff written by the 401 so the next FIFO item still runs.
    const second = await flushOfflineMutationQueue(backend, client, { respectBackoff: false });
    expect(second.applied).toEqual(["m_sql_tail"]);
    expect(second.remaining).toBe(0);
    expect(second.deadLetterCount).toBe(1);

    const deadLetters = await listDeadLetterMutations(backend);
    expect(deadLetters).toHaveLength(1);
    expect(formatDeadLetterAsMarkdown(deadLetters[0]!)).toContain("Preserved mobile body");

    phase = "201";
    const retried = await retryDeadLetterMutation(backend, "m_sql_dead");
    expect(retried?.status).toBe("pending");
    expect(retried?.attempts).toBe(0);

    const recovered = await flushOfflineMutationQueue(backend, client);
    expect(recovered.applied).toEqual(["m_sql_dead"]);
    expect(await backend.listMutations()).toHaveLength(0);

    await backend.putMutation({
      ...retried!,
      id: "m_sql_discard",
      status: "dead_letter",
      nextRetryAt: null,
      lastError: {
        message: "Simulated discard dead-letter",
        at: new Date().toISOString(),
      },
    });
    expect(await discardDeadLetterMutation(backend, "m_sql_discard")).toBe(true);
    expect(await listDeadLetterMutations(backend)).toHaveLength(0);
  });
});
