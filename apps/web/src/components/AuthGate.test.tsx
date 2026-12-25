import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, asWorkspaceId, LOCAL_SYNC_STORAGE_VERSION, type WorkspaceSummary } from "@inkade/core";
import {
  inkadeQueryKeys,
  type BootstrapResponse,
  type SessionBootResponse,
  type SessionBootUnauthenticatedStatus,
} from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  useInkadeBootstrap,
  useInkadeSpaces,
  useInkadeWhoami,
  useInkadeWorkspaceSummary,
} from "@inkade/client-runtime";
import { QueryClient } from "@tanstack/react-query";
import {
  getNamespaceIdbVfsDbName,
  SyncNamespaceRegistry,
} from "@inkade/sync-engine/browser";
import { act, useEffect, useState, useSyncExternalStore } from "react";
import {
  EMBED_SESSION_ID_KEY,
  EMBED_SESSION_TOKEN_KEY,
  getEffectiveServerBaseUrl,
  getInkadeClient,
  getSidecarSecret,
  getStoredBearerToken,
  resetInkadeClient,
  setRemoteServerBaseUrl,
  setSidecarSecret,
  setStoredBearerToken,
  subscribeInkadeClient,
  TOKEN_STORAGE_KEY,
} from "../lib/api.ts";
import {
  clearDesktopRuntimePreferences,
  readDesktopDataDirPreference,
  readDesktopModePreference,
  writeDesktopDataDirPreference,
  writeDesktopModePreference,
} from "../lib/desktop-runtime.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import { PANE_WIDTH_BOUNDS } from "../features/shell/workspace-commands.ts";
import {
  clearCachedSessionSnapshot,
  clearSessionHintCookie,
  computeSessionPrincipalHint,
  readCachedSessionSnapshot,
  SESSION_HINT_COOKIE_NAME,
  writeCachedSessionSnapshot,
} from "../lib/session-snapshot.ts";
import {
  consumePrewarmedSyncSqliteWorker,
  disposePrewarmedSyncSqliteWorker,
} from "../lib/sync-runtime/worker-prewarm.ts";
import { AuthGate } from "./AuthGate.tsx";
import { useOptionalAuthRetryOnline } from "./auth/AuthGateSupport.tsx";
import {
  AuthLoadingSkeleton,
  readAuthSkeletonChrome,
  resolveAuthSkeletonVariant,
} from "./auth/AuthLoadingSkeleton.tsx";
import { GlobalStatusBannerHost } from "../features/shell/GlobalStatusBannerHost.tsx";
import { sessionConnectivityStore } from "../lib/session-connectivity-store.ts";
import { enqueueOfflineCreateDocumentDraft } from "../features/shell/new-doc-offline-queue.ts";
import { registerWebSyncSessionPurger } from "../lib/sync-session-purge.ts";
import {
  persistGenerationFenceStrict,
  readPersistedGenerationFenceSync,
} from "../lib/sync-runtime/web-session-fence.ts";
import { resetWebSessionLifecycleForTests } from "../lib/sync-runtime/web-session-lifecycle.ts";

function makeValidCachedWhoami(overrides?: Record<string, unknown>) {
  return {
    workspaceId: "ws_default",
    principalKind: "user",
    tokenId: null,
    tokenName: "",
    userId: "usr_offline",
    scope: {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
    },
    visibleSpaces: [],
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedEntityTypes: null,
      denyHardDelete: false,
    },
    ...overrides,
  };
}

function makeTestWorkspaceSummary(): WorkspaceSummary {
  return {
    spaces: [],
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
}

function makeSessionBootOk(
  whoami: ReturnType<typeof makeValidCachedWhoami> = makeValidCachedWhoami(),
  bootstrapOverrides: Partial<BootstrapResponse> = {},
): SessionBootResponse {
  return {
    bootstrap: {
      initialized: true,
      hasUsers: true,
      authMode: "better-auth",
      allowSignup: true,
      workspace: null,
      serverInstanceId: "srv_boot_web_test",
      ...bootstrapOverrides,
    },
    authenticated: true,
    authStatus: "authenticated",
    whoami: whoami as never,
    spaces: whoami.visibleSpaces ?? [],
    workspaceSummary: makeTestWorkspaceSummary(),
  };
}

function makeSessionBootUnauth(
  authStatus: SessionBootUnauthenticatedStatus = "unauthenticated",
  bootstrapOverrides: Partial<BootstrapResponse> = {},
): SessionBootResponse {
  return {
    bootstrap: {
      initialized: true,
      hasUsers: true,
      authMode: "better-auth",
      allowSignup: true,
      workspace: null,
      serverInstanceId: "srv_boot_web_test",
      ...bootstrapOverrides,
    },
    authenticated: false,
    authStatus,
  };
}

function setSessionHintForWhoami(whoami: { workspaceId: string; userId: string | null }): void {
  const hint = computeSessionPrincipalHint(whoami as never);
  document.cookie = `${SESSION_HINT_COOKIE_NAME}=${hint}; Path=/; SameSite=Lax`;
}

function setNativeInputValue(input: HTMLInputElement, nextValue: string): void {
  const win = input.ownerDocument.defaultView ?? window;
  const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

describe("AuthGate embed ticket race, 401 token cleanup, and first-run setup", () => {
  let harness: WebDomHarness | null = null;
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    setStoredBearerToken(null);
    setSidecarSecret(null);
    setRemoteServerBaseUrl(null);
    clearDesktopRuntimePreferences();
    clearCachedSessionSnapshot();
    clearSessionHintCookie();
    resetInkadeClient();
    resetWebSessionLifecycleForTests();
    sessionConnectivityStore.resetForTests();
    harness?.cleanup();
    harness = null;
  });

  it("does not persist embed access token or session id when unmounted before embedTicket exchange resolves", async () => {
    harness = installWebDomHarness({
      url: "http://localhost/?embed=1&embedTicket=tkt_race_123",
      locale: "en-US",
    });

    let resolveTicket!: (res: Response) => void;
    const ticketFetchPromise = new Promise<Response>((resolve) => {
      resolveTicket = resolve;
    });
    let exchangeCalled = false;

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/embed-ticket/exchange")) {
        exchangeCalled = true;
        return ticketFetchPromise;
      }
      return Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;
    resetInkadeClient();

    const client = createTestInkadeClient(() =>
      Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">App Ready</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    let unmounted = false;
    try {
      await waitForCondition(() => exchangeCalled, { label: "embed ticket exchange started" });

      // Unmount BEFORE the exchange response comes back
      await handle.unmount();
      unmounted = true;

      resolveTicket(
        new Response(
          JSON.stringify({
            accessToken: "ink_emb_leaked_token",
            embedSessionId: "esid_leaked",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
      await new Promise((r) => setTimeout(r, 15));

      expect(window.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY)).toBeNull();
      expect(window.sessionStorage.getItem(EMBED_SESSION_ID_KEY)).toBeNull();
      expect(getStoredBearerToken()).toBeUndefined();
    } finally {
      if (!unmounted) {
        await handle.unmount();
      }
    }
  });

  it("clears localStorage bearer token when token sign-in fails with 401", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Invalid bearer token" } }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;
    resetInkadeClient();

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () =>
      Promise.resolve(makeSessionBootUnauth("unauthenticated", { allowSignup: false }));

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">App Ready</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      // Wait for the secondary token sign-in toggle and expand the token panel
      const tokenToggle = await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLElement>('[data-testid="auth-other-methods-toggle"]'),
        { label: "token sign-in toggle" },
      );

      await act(async () => {
        tokenToggle.click();
        await Promise.resolve();
      });

      const tokenInput = await waitForCondition(
        () => harness!.container.querySelector<HTMLInputElement>('input[placeholder="ink_..."]'),
        { label: "bearer token input" },
      );

      await act(async () => {
        setNativeInputValue(tokenInput, "ink_invalid_401_token");
        await Promise.resolve();
      });

      const submitBtn = harness.container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      await act(async () => {
        submitBtn.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () =>
          harness!.container.textContent?.includes("Authentication is required") ?? false,
        { label: "localized 401 token error shown" },
      );

      expect(window.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
      expect(getStoredBearerToken()).toBeUndefined();
    } finally {
      await handle.unmount();
    }
  });

  it("renders FirstRunSetupView when bootstrap reports initialized: false (needsSetup)", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () =>
      Promise.resolve(
        makeSessionBootUnauth("unauthenticated", {
          initialized: false,
          hasUsers: false,
          allowSignup: true,
        }),
      );

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">Should Not Render Yet</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLInputElement>('input[type="email"]') !== null &&
          harness!.container.querySelector<HTMLInputElement>('input[type="password"]') !== null,
        { label: "first-run owner setup form rendered" },
      );

      expect(harness.container.querySelector('[data-testid="app-body"]')).toBeNull();
      // First-run setup has owner name + email + password and NO sign-in/token tablist
      expect(harness.container.querySelector('[role="tablist"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("uses unified PANE_WIDTH_BOUNDS.sidebar defaultWidth for AuthLoadingSkeleton", () => {
    const chrome = readAuthSkeletonChrome();
    expect(chrome.sidebarWidth).toBe(PANE_WIDTH_BOUNDS.sidebar.defaultWidth);
    expect(chrome.sidebarWidth).toBe(244);
  });

  it("enters offline workspace mode from the cached snapshot when the server is unreachable", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () => Promise.reject(new TypeError("Failed to fetch"));

    const cachedWhoami = makeValidCachedWhoami({ userId: "usr_offline" });
    setSessionHintForWhoami(cachedWhoami);
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
      cachedWhoami as never,
    );

    function OfflineWorkspaceWithBanner() {
      const retryOnline = useOptionalAuthRetryOnline();
      return (
        <>
          <GlobalStatusBannerHost onRetryConnection={retryOnline} />
          <div data-testid="app-body">Offline App Ready</div>
        </>
      );
    }

    const handle = await renderWithApp(
      <AuthGate>
        <OfflineWorkspaceWithBanner />
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () =>
          harness!.container.querySelector('[data-testid="app-body"]') !== null &&
          sessionConnectivityStore.getState().authOfflineFallback,
        { label: "offline workspace rendered from cached session snapshot" },
      );
      expect(harness.container.querySelector('[data-testid="auth-offline-banner"]')).toBeNull();
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();
      expect(sessionConnectivityStore.getState().phase).toBe("offline_local");
      expect(sessionConnectivityStore.getState().authOfflineFallback).toBe(true);
      expect(harness.container.textContent).not.toContain("Unable to connect to Inkade server");
    } finally {
      await handle.unmount();
    }
  });

  it("never falls back to the cached snapshot on a real 401/403 and clears it", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });

    const rejectedWhoami = makeValidCachedWhoami({ userId: "usr_rejected" });
    setSessionHintForWhoami(rejectedWhoami);
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
      rejectedWhoami as never,
    );

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () => Promise.resolve(makeSessionBootUnauth("session_expired"));

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">Should Not Render</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="app-body"]') === null,
        { label: "401 rejected into the auth gate" },
      );
      await waitForCondition(() => readCachedSessionSnapshot() === null, {
        label: "cached snapshot cleared after 401",
      });
      expect(harness.container.querySelector('[data-testid="auth-offline-banner"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("hydrates queryClient whoami offline on cold reload and auto-reverifies or revokes cleanly on online", async () => {
    harness = installWebDomHarness({ url: "http://localhost/settings/sync", locale: "en-US" });
    let phase: "offline" | "online_ok" | "revoked" = "offline";

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () => {
      if (phase === "offline") return Promise.reject(new TypeError("Failed to fetch"));
      if (phase === "revoked") {
        return Promise.resolve(makeSessionBootUnauth("token_revoked"));
      }
      const onlineWhoami = makeValidCachedWhoami({ userId: "usr_online" });
      setSessionHintForWhoami(onlineWhoami);
      return Promise.resolve(makeSessionBootOk(onlineWhoami));
    };

    const initialCachedWhoami = makeValidCachedWhoami({ userId: "usr_cached" });
    setSessionHintForWhoami(initialCachedWhoami);
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
      initialCachedWhoami as never,
    );

    function ChildProbe() {
      const whoami = useInkadeWhoami();
      const retryOnline = useOptionalAuthRetryOnline();
      return (
        <>
          <GlobalStatusBannerHost onRetryConnection={retryOnline} />
          <div data-testid="app-body">
            {whoami.data ? `user:${whoami.data.userId}` : "no-whoami"}
          </div>
        </>
      );
    }

    const handle = await renderWithApp(
      <AuthGate>
        <ChildProbe />
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () =>
          sessionConnectivityStore.getState().phase === "offline_local" &&
          harness!.container.querySelector('[data-testid="app-body"]')?.textContent === "user:usr_cached",
        { label: "offline snapshot hydrated whoami query data" },
      );
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();

      // Flush passive effects so the online listener is registered before firing online event
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      // Recover back online -> auto-reverifies and restores online phase
      phase = "online_ok";
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("online"));
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          sessionConnectivityStore.getState().phase === "online" &&
          harness!.container.querySelector('[data-testid="global-status-banner"]') === null &&
          harness!.container.querySelector('[data-testid="app-body"]')?.textContent === "user:usr_online",
        { label: "reconnected online clears offline phase" },
      );

      // Simulate later offline fall-back followed by online 401 revocation in a fresh mount container
      phase = "offline";
      const container2 = harness.document.createElement("div");
      harness.document.body.appendChild(container2);
      const handle2 = await renderWithApp(
        <AuthGate>
          <ChildProbe />
        </AuthGate>,
        { container: container2, client, queryClient: createTestQueryClient() },
      );
      try {
        await waitForCondition(
          () =>
            sessionConnectivityStore.getState().phase === "offline_local" &&
            container2.querySelector('[data-testid="app-body"]') !== null,
          { label: "second mount enters offline snapshot mode" },
        );
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });
        phase = "revoked";
        await act(async () => {
          harness!.window.dispatchEvent(new harness!.window.Event("online"));
          await Promise.resolve();
        });
        await waitForCondition(
          () =>
            container2.querySelector('[data-testid="app-body"]') === null &&
            readCachedSessionSnapshot() === null,
          { label: "online 401 TOKEN_REVOKED wipes cached snapshot and forces auth" },
        );
      } finally {
        await handle2.unmount();
        container2.remove();
      }
    } finally {
      await handle.unmount();
    }
  });

  it("shows DesktopModeOnboarding on Tauri first-run without probing /bootstrap, then binds sidecar url + secret and enters workspace", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    let sidecarRunning = false;
    let bootstrapRequests = 0;
    const seenSecrets: Array<string | null> = [];

    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      invoke: (command: string, args?: Record<string, unknown>) => {
        if (command === "get_sidecar_status") {
          return Promise.resolve({
            running: sidecarRunning,
            url: sidecarRunning ? "http://127.0.0.1:43210" : null,
            port: sidecarRunning ? 43210 : null,
            pid: sidecarRunning ? 7788 : null,
            secret: sidecarRunning ? "sec_first_run_123" : null,
            dataDir: sidecarRunning ? "/tmp/inkade-first-run" : null,
            serverInstanceId: sidecarRunning ? "srv_local_1" : null,
            cloudSyncWarning: null,
          });
        }
        if (command === "start_local_sidecar") {
          sidecarRunning = true;
          return Promise.resolve({
            running: true,
            url: "http://127.0.0.1:43210",
            port: 43210,
            pid: 7788,
            secret: "sec_first_run_123",
            dataDir: typeof args?.dataDir === "string" ? args.dataDir : "/tmp/inkade-first-run",
            serverInstanceId: "srv_local_1",
            cloudSyncWarning: null,
          });
        }
        return Promise.reject(new Error(`Unexpected Tauri command: ${command}`));
      },
    };

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      seenSecrets.push(headers.get("x-inkade-sidecar-secret"));
      if (url === "http://127.0.0.1:43210/api/v1/session/boot") {
        bootstrapRequests += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify(
              makeSessionBootOk(makeValidCachedWhoami({ userId: "usr_local" }), {
                hasUsers: false,
                allowSignup: false,
                authMode: "local-auto",
              }),
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === "http://127.0.0.1:43210/api/v1/bootstrap") {
        bootstrapRequests += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({ initialized: true, hasUsers: false, allowSignup: false, authMode: "local-auto", workspace: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === "http://127.0.0.1:43210/api/v1/whoami") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: "ws_default",
              principalKind: "user",
              tokenId: null,
              tokenName: "",
              userId: "usr_local",
              scope: {},
              visibleSpaces: [],
              effectiveSummary: {},
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.reject(new TypeError(`Unexpected fetch: ${url}`));
    }) as typeof fetch;
    resetInkadeClient();

    const queryClient = createTestQueryClient();
    function DynamicDesktopShell() {
      const liveClient = useSyncExternalStore(
        subscribeInkadeClient,
        getInkadeClient,
        getInkadeClient,
      );
      return (
        <InkadeSdkProvider client={liveClient} queryClient={queryClient}>
          <AuthGate>
            <div data-testid="app-body">Desktop Standalone Ready</div>
          </AuthGate>
        </InkadeSdkProvider>
      );
    }

    const handle = await renderWithApp(<DynamicDesktopShell />, {
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="desktop-auth-onboarding-shell"]') !== null,
        { label: "desktop onboarding shell rendered on cold start" },
      );
      expect(bootstrapRequests).toBe(0);
      expect(harness.container.querySelector('[data-testid="app-body"]')).toBeNull();

      const startBtn = await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLButtonElement>(
            '[data-testid="desktop-start-sidecar-btn"]',
          ),
        { label: "desktop start sidecar button" },
      );
      await act(async () => {
        startBtn.click();
        await Promise.resolve();
      });

      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="app-body"]') !== null,
        { label: "workspace entered after starting local sidecar" },
      );
      expect(getSidecarSecret()).toBe("sec_first_run_123");
      expect(getEffectiveServerBaseUrl()).toBe("http://127.0.0.1:43210");
      expect(readDesktopModePreference()).toBe("local");
      expect(readDesktopDataDirPreference()).toBe("/tmp/inkade-first-run");
      expect(seenSecrets.every((s) => s === "sec_first_run_123")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("auto-starts local sidecar on Tauri relaunch when local mode was previously saved", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    writeDesktopModePreference("local");
    writeDesktopDataDirPreference("/tmp/persisted-vault");
    setRemoteServerBaseUrl("http://127.0.0.1:11111"); // stale port from previous launch

    const startedArgs: Array<Record<string, unknown> | undefined> = [];
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      invoke: (command: string, args?: Record<string, unknown>) => {
        if (command === "get_sidecar_status") {
          return Promise.resolve({
            running: false,
            url: null,
            port: null,
            pid: null,
            secret: null,
            dataDir: null,
            serverInstanceId: null,
            cloudSyncWarning: null,
          });
        }
        if (command === "start_local_sidecar") {
          startedArgs.push(args);
          return Promise.resolve({
            running: true,
            url: "http://127.0.0.1:44556",
            port: 44556,
            pid: 8899,
            secret: "sec_relaunch_456",
            dataDir: "/tmp/persisted-vault",
            serverInstanceId: "srv_local_1",
            cloudSyncWarning: null,
          });
        }
        return Promise.reject(new Error(`Unexpected Tauri command: ${command}`));
      },
    };

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (headers.get("x-inkade-sidecar-secret") !== "sec_relaunch_456") {
        return Promise.resolve(new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), { status: 403 }));
      }
      if (url === "http://127.0.0.1:44556/api/v1/session/boot") {
        return Promise.resolve(
          new Response(
            JSON.stringify(
              makeSessionBootOk(makeValidCachedWhoami({ userId: "usr_local" }), {
                hasUsers: false,
                allowSignup: false,
                authMode: "local-auto",
              }),
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === "http://127.0.0.1:44556/api/v1/bootstrap") {
        return Promise.resolve(
          new Response(
            JSON.stringify({ initialized: true, hasUsers: false, allowSignup: false, authMode: "local-auto", workspace: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url === "http://127.0.0.1:44556/api/v1/whoami") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: "ws_default",
              principalKind: "user",
              tokenId: null,
              tokenName: "",
              userId: "usr_local",
              scope: {},
              visibleSpaces: [],
              effectiveSummary: {},
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.reject(new TypeError(`Unexpected fetch: ${url}`));
    }) as typeof fetch;
    resetInkadeClient();

    const queryClient = createTestQueryClient();
    function DynamicDesktopShell() {
      const liveClient = useSyncExternalStore(
        subscribeInkadeClient,
        getInkadeClient,
        getInkadeClient,
      );
      return (
        <InkadeSdkProvider client={liveClient} queryClient={queryClient}>
          <AuthGate>
            <div data-testid="app-body">Relaunched Offline Workspace</div>
          </AuthGate>
        </InkadeSdkProvider>
      );
    }

    const handle = await renderWithApp(<DynamicDesktopShell />, {
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="app-body"]') !== null,
        { label: "workspace auto-entered on relaunch" },
      );
      expect(startedArgs).toEqual([{ dataDir: "/tmp/persisted-vault", allowCloudSync: false }]);
      expect(getEffectiveServerBaseUrl()).toBe("http://127.0.0.1:44556");
      expect(getSidecarSecret()).toBe("sec_relaunch_456");
    } finally {
      await handle.unmount();
    }
  });

  it("re-hydrates in-memory sidecar secret via get_sidecar_status on Tauri reload with zero 403", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    setSidecarSecret(null); // simulates fresh JS context after Cmd+R reload

    let startCalls = 0;
    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      invoke: (command: string) => {
        if (command === "get_sidecar_status") {
          return Promise.resolve({
            running: true,
            url: "http://127.0.0.1:45678",
            port: 45678,
            pid: 9900,
            secret: "sec_reload_789",
            dataDir: "/tmp/reload-vault",
            serverInstanceId: "srv_local_1",
            cloudSyncWarning: null,
          });
        }
        if (command === "start_local_sidecar") {
          startCalls += 1;
        }
        return Promise.reject(new Error(`Unexpected Tauri command: ${command}`));
      },
    };

    const statuses: number[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (headers.get("x-inkade-sidecar-secret") !== "sec_reload_789") {
        statuses.push(403);
        return Promise.resolve(new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), { status: 403 }));
      }
      statuses.push(200);
      if (url.endsWith("/api/v1/session/boot")) {
        return Promise.resolve(
          new Response(
            JSON.stringify(
              makeSessionBootOk(makeValidCachedWhoami({ userId: "usr_local" }), {
                hasUsers: false,
                allowSignup: false,
                authMode: "local-auto",
              }),
            ),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.endsWith("/api/v1/bootstrap")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ initialized: true, hasUsers: false, allowSignup: false, authMode: "local-auto", workspace: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            workspaceId: "ws_default",
            principalKind: "user",
            tokenId: null,
            tokenName: "",
            userId: "usr_local",
            scope: {},
            visibleSpaces: [],
            effectiveSummary: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as typeof fetch;
    resetInkadeClient();

    const queryClient = createTestQueryClient();
    function DynamicDesktopShell() {
      const liveClient = useSyncExternalStore(
        subscribeInkadeClient,
        getInkadeClient,
        getInkadeClient,
      );
      return (
        <InkadeSdkProvider client={liveClient} queryClient={queryClient}>
          <AuthGate>
            <div data-testid="app-body">Reloaded With Secret</div>
          </AuthGate>
        </InkadeSdkProvider>
      );
    }

    const handle = await renderWithApp(<DynamicDesktopShell />, {
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="app-body"]') !== null,
        { label: "reloaded page hydrated sidecar secret" },
      );
      expect(startCalls).toBe(0);
      expect(statuses).toEqual([200]);
      expect(statuses.every((s) => s === 200)).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("offers DesktopModeOnboarding recovery escape when configured Tauri remote server is unreachable", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    writeDesktopModePreference("remote");
    setRemoteServerBaseUrl("https://down.example.com");

    (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      invoke: (command: string) => {
        if (command === "get_sidecar_status") {
          return Promise.resolve({
            running: false,
            url: null,
            port: null,
            pid: null,
            secret: null,
            dataDir: null,
            serverInstanceId: null,
            cloudSyncWarning: null,
          });
        }
        return Promise.reject(new Error(`Unexpected Tauri command: ${command}`));
      },
    };

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () => Promise.reject(new TypeError("Failed to fetch"));

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">Should Not Render</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      await waitForCondition(
        () =>
          harness!.container.querySelector('[data-testid="desktop-mode-onboarding"]') !== null &&
          (harness!.container.textContent?.includes("Unable to connect") ?? false),
        { label: "remote unreachable shows onboarding recovery alongside error" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("never unmounts child providers or active editor state across online -> offline -> online round-trip", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_1", locale: "en-US" });
    let phase: "online" | "offline" = "online";
    let mountCount = 0;
    let unmountCount = 0;

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () => {
      if (phase === "offline") return Promise.reject(new TypeError("Failed to fetch"));
      const aliceWhoami = makeValidCachedWhoami({ tokenName: "Alice", userId: "usr_alice" });
      setSessionHintForWhoami(aliceWhoami);
      return Promise.resolve(makeSessionBootOk(aliceWhoami));
    };

    function StatefulWorkspaceChild() {
      const [draftToken, setDraftToken] = useState("initial");
      const retryOnline = useOptionalAuthRetryOnline();
      useEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return (
        <div data-testid="stateful-child">
          <GlobalStatusBannerHost onRetryConnection={retryOnline} />
          <span data-testid="draft-token">{draftToken}</span>
          <button
            data-testid="mutate-draft-token"
            onClick={() => setDraftToken("edited-in-memory")}
            type="button"
          >
            Mutate
          </button>
        </div>
      );
    }

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <AuthGate>
        <StatefulWorkspaceChild />
      </AuthGate>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () =>
          harness!.container.querySelector('[data-testid="stateful-child"]') !== null &&
          mountCount === 1,
        { label: "initial online mount renders child and runs mount effect" },
      );
      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);

      // Mutate in-memory child state (simulating active WebSyncProvider / editor state)
      await act(async () => {
        (
          harness!.container.querySelector('[data-testid="mutate-draft-token"]') as HTMLButtonElement
        ).click();
        await Promise.resolve();
      });
      expect(harness.container.querySelector('[data-testid="draft-token"]')?.textContent).toBe(
        "edited-in-memory",
      );

      // Transition online -> offline -> trigger re-query failure
      phase = "offline";
      await act(async () => {
        await queryClient.invalidateQueries();
        await Promise.resolve();
      });
      await waitForCondition(
        () => sessionConnectivityStore.getState().phase === "offline_local",
        { label: "entered offline fallback phase" },
      );
      expect(harness.container.querySelector('[data-testid="auth-offline-banner"]')).toBeNull();
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();
      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(harness.container.querySelector('[data-testid="draft-token"]')?.textContent).toBe(
        "edited-in-memory",
      );

      // Transition offline -> online recovery
      phase = "online";
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("online"));
        await queryClient.invalidateQueries();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          sessionConnectivityStore.getState().phase === "online" &&
          harness!.container.querySelector('[data-testid="global-status-banner"]') === null,
        { label: "recovered back online and cleared offline phase" },
      );

      // Behavior lock: child must NEVER have unmounted or lost state across the entire round-trip
      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(harness.container.querySelector('[data-testid="draft-token"]')?.textContent).toBe(
        "edited-in-memory",
      );
    } finally {
      await handle.unmount();
    }
  });

  it("rejects tampered offline session snapshots and blocks offline fallback when cookie hint or bearer token no longer matches", () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });

    // 1. Tampered snapshot with invalid principalKind / scope must be rejected
    window.localStorage.setItem(
      "inkade.offline.session-snapshot.v1:http://localhost",
      JSON.stringify({
        version: 1,
        identity: "http://localhost",
        savedAt: new Date().toISOString(),
        bootstrap: { initialized: true, authMode: "better-auth", allowSignup: true },
        whoami: {
          workspaceId: "ws_victim",
          principalKind: "root",
          tokenId: null,
          tokenName: "forged",
          userId: "usr_victim",
          scope: { permission: "admin", spaceIds: "everything" },
          visibleSpaces: [{ id: "spc_1" }],
          effectiveSummary: { permission: "admin" },
        },
      }),
    );
    expect(readCachedSessionSnapshot("http://localhost")).toBeNull();

    // 2. Cookie-backed snapshot must be rejected once session hint cookie is cleared (session expiry)
    const aliceWhoami = makeValidCachedWhoami({ userId: "usr_alice", tokenName: "Alice" });
    setSessionHintForWhoami(aliceWhoami);
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
      aliceWhoami as never,
      "http://localhost",
    );
    expect<string | null | undefined>(readCachedSessionSnapshot("http://localhost")?.whoami.userId).toBe("usr_alice");

    clearSessionHintCookie();
    expect(readCachedSessionSnapshot("http://localhost")).toBeNull();

    // 3. Token-backed snapshot must be rejected after switching bearer tokens
    setStoredBearerToken("ink_alice_token");
    const aliceTokenWhoami = makeValidCachedWhoami({
      principalKind: "token",
      tokenId: "tok_alice",
      tokenName: "Alice Token",
      userId: null,
    });
    writeCachedSessionSnapshot(
      { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
      aliceTokenWhoami as never,
      "http://localhost",
    );
    expect<string | null | undefined>(readCachedSessionSnapshot("http://localhost")?.whoami.tokenId).toBe("tok_alice");

    setStoredBearerToken("ink_bob_token");
    expect(readCachedSessionSnapshot("http://localhost")).toBeNull();
  });

  it("syncs navigator online/offline events, wires retry via AuthOnlineRetryContext, and keeps workspace mounted on in-session 401 expiry", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_keep", locale: "en-US" });
    let serverMode: "ok" | "offline" | "expired" = "ok";
    let mountCount = 0;
    let unmountCount = 0;

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () => {
      if (serverMode === "offline") return Promise.reject(new TypeError("Failed to fetch"));
      if (serverMode === "expired") {
        return Promise.resolve(makeSessionBootUnauth("session_expired"));
      }
      const okWhoami = makeValidCachedWhoami({ userId: "usr_live" });
      setSessionHintForWhoami(okWhoami);
      return Promise.resolve(makeSessionBootOk(okWhoami));
    };

    let capturedRetryOnline: (() => void | Promise<void>) | undefined;
    function ChildEditor() {
      const retryOnline = useOptionalAuthRetryOnline();
      capturedRetryOnline = retryOnline;
      const [draft, setDraft] = useState("clean");
      useEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return (
        <div data-testid="live-child">
          <GlobalStatusBannerHost onRetryConnection={retryOnline} />
          <span data-testid="live-draft">{draft}</span>
          <button data-testid="edit-live-draft" onClick={() => setDraft("unsaved-edit")} type="button">
            Edit
          </button>
        </div>
      );
    }

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <AuthGate>
        <ChildEditor />
      </AuthGate>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(() => harness!.container.querySelector('[data-testid="live-child"]') !== null, {
        label: "live child mounted",
      });
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="edit-live-draft"]')?.click();
        await Promise.resolve();
      });

      // Browser offline/online events update sessionConnectivityStore.navigatorOnline
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("offline"));
        await Promise.resolve();
      });
      expect(sessionConnectivityStore.getState().navigatorOnline).toBe(false);
      await act(async () => {
        harness!.window.dispatchEvent(new harness!.window.Event("online"));
        await Promise.resolve();
      });
      expect(sessionConnectivityStore.getState().navigatorOnline).toBe(true);

      // Offline fallback -> Retry via AuthOnlineRetryContext (wired into SyncStatusPill popover) reverifies
      serverMode = "offline";
      await act(async () => {
        await queryClient.invalidateQueries();
        await Promise.resolve();
      });
      await waitForCondition(
        () => sessionConnectivityStore.getState().phase === "offline_local",
        { label: "offline_local phase active without duplicate global banner" },
      );
      expect(harness.container.querySelector('[data-testid="global-status-banner"]')).toBeNull();
      serverMode = "ok";
      expect(capturedRetryOnline).toBeDefined();
      await act(async () => {
        await capturedRetryOnline?.();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          sessionConnectivityStore.getState().phase === "online" &&
          harness!.container.querySelector('[data-testid="global-status-banner"]') === null,
        { label: "retry recovered session and cleared offline phase" },
      );

      // In-session 401 SESSION_EXPIRED keeps child mounted + preserves unsaved draft
      serverMode = "expired";
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-banner-kind="auth_expired"]') !== null,
        { label: "auth_expired banner rendered on in-session 401" },
      );
      expect(mountCount).toBe(1);
      expect(unmountCount).toBe(0);
      expect(harness.container.querySelector('[data-testid="live-draft"]')?.textContent).toBe("unsaved-edit");
    } finally {
      await handle.unmount();
    }
  });

  it("cold-start confirmed TOKEN_REVOKED before WebSyncProvider mounts physically wipes via SyncNamespaceRegistry, whereas plain 401 and resource 403 preserve queues and drafts", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    registerWebSyncSessionPurger(null);
    resetWebSessionLifecycleForTests();
    const prevIdbDesc = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    const deletedDbs: string[] = [];
    Reflect.set(globalThis, "indexedDB", {
      deleteDatabase(name: string) {
        const req: { onsuccess: (() => void) | null; onerror: null; onblocked: null } = {
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          deletedDbs.push(name);
          req.onsuccess?.();
        });
        return req;
      },
    });

    try {
      const scope = "http://localhost:3456";
      const ns = "ns_authgate_cold_1";
      const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
      registry.setActiveNamespace({
        namespace: ns,
        serverInstanceId: "srv_gate",
        serverOrigin: scope,
        workspaceId: asWorkspaceId("ws_default"),
        principalId: "usr_alice",
        updatedAt: "2026-12-10T00:00:00.000Z",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      });

      setStoredBearerToken("ink_alice_gate");
      const aliceWhoami = makeValidCachedWhoami({ userId: "usr_alice" });
      setSessionHintForWhoami(aliceWhoami);
      writeCachedSessionSnapshot(
        { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
        aliceWhoami as never,
        scope,
      );
      await enqueueOfflineCreateDocumentDraft(scope, "gate_queued_1", {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: "Offline Queued Before Auth",
        contentMarkdown: "Must survive 401 and 403",
        tags: [],
      });
      harness.window.localStorage.setItem(
        `inkade:doc-emergency-draft:v1:${scope}:doc_local_1`,
        JSON.stringify({ contentMarkdown: "Emergency draft", updatedAt: "2026-12-10T00:00:00.000Z" }),
      );

      // Part 1: Cold start plain 401 and single 403 preserve queue & emergency draft (0 DB deletes)
      let authMode: "401" | "403" | "revoked" = "401";
      const client = createTestInkadeClient();
      client.bootstrap.sessionBoot = () => {
        if (authMode === "401") return Promise.resolve(makeSessionBootUnauth("session_expired"));
        if (authMode === "403") return Promise.resolve(makeSessionBootUnauth("forbidden"));
        return Promise.resolve(makeSessionBootUnauth("token_revoked"));
      };

      const h401 = await renderWithApp(
        <AuthGate>
          <div data-testid="app-body">Authed</div>
        </AuthGate>,
        { container: harness.container, client, queryClient: createTestQueryClient() },
      );
      await waitForCondition(() => readCachedSessionSnapshot(scope) === null, {
        label: "plain 401 clears auth snapshot without physical wipe",
      });
      await h401.unmount();
      expect(deletedDbs).toEqual([]);
      expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();
      expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${scope}:doc_local_1`)).not.toBeNull();

      authMode = "403";
      let forbiddenBootCalls = 0;
      const prevSessionBoot = client.bootstrap.sessionBoot.bind(client.bootstrap);
      client.bootstrap.sessionBoot = () => {
        forbiddenBootCalls += 1;
        return prevSessionBoot();
      };
      writeCachedSessionSnapshot(
        { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
        aliceWhoami as never,
        scope,
      );
      const h403 = await renderWithApp(
        <AuthGate>
          <div data-testid="app-body">Authed</div>
        </AuthGate>,
        { container: harness.container, client, queryClient: createTestQueryClient() },
      );
      await waitForCondition(() => readCachedSessionSnapshot(scope) === null, {
        label: "403 reconciles auth without physical wipe",
      });
      // C-P1-13: observe 550ms+ to ensure no self-exciting sessionBoot -> whoami -> sessionBoot 403 loop.
      await new Promise((resolve) => setTimeout(resolve, 550));
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="auth-forbidden-card"]') !== null,
        { label: "readable forbidden card rendered without blank skeleton" },
      );
      expect(forbiddenBootCalls).toBeLessThanOrEqual(2);
      client.bootstrap.sessionBoot = prevSessionBoot;
      await h403.unmount();
      expect(deletedDbs).toEqual([]);
      expect(harness.window.localStorage.getItem(`inkade:offline-create-queue:v1:${scope}`)).not.toBeNull();

      // Part 2: Confirmed cold-start TOKEN_REVOKED (without WebSyncProvider!) physically wipes DBs via SyncNamespaceRegistry
      authMode = "revoked";
      writeCachedSessionSnapshot(
        { initialized: true, hasUsers: true, authMode: "better-auth", allowSignup: true, workspace: null },
        aliceWhoami as never,
        scope,
      );
      const hRevoked = await renderWithApp(
        <AuthGate>
          <div data-testid="app-body">Authed</div>
        </AuthGate>,
        { container: harness.container, client, queryClient: createTestQueryClient() },
      );
      try {
        await waitForCondition(
          () =>
            deletedDbs.includes(getNamespaceIdbVfsDbName(ns)) &&
            deletedDbs.includes(`inkade-blobs-${ns}`) &&
            registry.listKnownNamespaces().length === 0,
          { label: "cold-start TOKEN_REVOKED physically deletes DBs before WebSyncProvider mounts" },
        );
        expect(harness.window.localStorage.getItem(`inkade:doc-emergency-draft:v1:${scope}:doc_local_1`)).toBeNull();
      } finally {
        await hRevoked.unmount();
      }
    } finally {
      resetWebSessionLifecycleForTests();
      if (prevIdbDesc) Object.defineProperty(globalThis, "indexedDB", prevIdbDesc);
      else Reflect.deleteProperty(globalThis, "indexedDB");
    }
  });

  it("[P1-2] AuthGate reconciles persisted retryPending generation fence automatically on cold boot without WebSyncProvider", async () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/", locale: "en-US" });
    registerWebSyncSessionPurger(null);
    resetWebSessionLifecycleForTests();
    const prevIdbDesc = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    const deletedDbs: string[] = [];
    Reflect.set(globalThis, "indexedDB", {
      deleteDatabase(name: string) {
        const req: { onsuccess: (() => void) | null; onerror: null; onblocked: null } = {
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          deletedDbs.push(name);
          req.onsuccess?.();
        });
        return req;
      },
    });

    try {
      const scope = "http://localhost:3456";
      const ns = "ns_boot_quarantined_1";
      const registry = new SyncNamespaceRegistry({ storage: harness.window.localStorage });
      registry.setActiveNamespace({
        namespace: ns,
        serverInstanceId: "srv_boot",
        serverOrigin: scope,
        workspaceId: asWorkspaceId("ws_default"),
        principalId: "usr_boot_revoked",
        updatedAt: "2026-12-10T00:00:00.000Z",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      });

      persistGenerationFenceStrict({
        generation: 7,
        endpoint: scope,
        accountId: "usr_boot_revoked",
        sessionId: "tok:boot_revoked",
        ownerKey: "tok:boot_revoked",
        reason: "token_revoked",
        retryPending: true,
        quarantinedNamespaces: [ns],
        fencedAt: "2026-12-10T00:05:00.000Z",
      });

      const client = createTestInkadeClient();
      client.bootstrap.sessionBoot = () =>
        Promise.resolve(makeSessionBootUnauth("unauthenticated"));

      const mounted = await renderWithApp(
        <AuthGate>
          <div data-testid="app-body">Authed</div>
        </AuthGate>,
        { container: harness.container, client, queryClient: createTestQueryClient() },
      );

      try {
        await waitForCondition(
          () =>
            deletedDbs.includes(getNamespaceIdbVfsDbName(ns)) &&
            deletedDbs.includes(`inkade-blobs-${ns}`) &&
            readPersistedGenerationFenceSync()?.retryPending === false,
          { label: "AuthGate cold boot automatically retries pending revocation wipe" },
        );
        expect(readPersistedGenerationFenceSync()?.quarantinedNamespaces).toEqual([]);
        expect(registry.listKnownNamespaces()).toEqual([]);
        expect(sessionConnectivityStore.getState().syncPurgeError).toBeNull();
      } finally {
        await mounted.unmount();
      }
      } finally {
      resetWebSessionLifecycleForTests();
      if (prevIdbDesc) Object.defineProperty(globalThis, "indexedDB", prevIdbDesc);
      else Reflect.deleteProperty(globalThis, "indexedDB");
    }
  });

  it("completes cold boot in a single /api/v1/session/boot RTT and seeds bootstrap, whoami, spaces, and workspaceSummary with zero follow-up requests", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const requestedPaths: string[] = [];
    const whoamiPayload = makeValidCachedWhoami({
      userId: "usr_single_rtt",
      visibleSpaces: [
        {
          id: asSpaceId("spc_single_rtt"),
          workspaceId: asWorkspaceId("ws_default"),
          parentId: null,
          slug: "single-rtt",
          name: "Single RTT Space",
          sortOrder: 0,
          archivedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    setSessionHintForWhoami(whoamiPayload);

    const bootResponse = makeSessionBootOk(whoamiPayload, {
      serverInstanceId: "srv_single_rtt_check",
    });

    const mockFetch: typeof fetch = ((input: RequestInfo | URL) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const pathname = new URL(rawUrl).pathname;
      requestedPaths.push(pathname);
      if (pathname === "/api/v1/session/boot") {
        return Promise.resolve(
          new Response(JSON.stringify(bootResponse), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "UNEXPECTED", message: pathname } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;

    const client = createTestInkadeClient(mockFetch);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 15_000, retry: false } },
    });

    function BootConsumersProbe() {
      const bootstrap = useInkadeBootstrap();
      const whoami = useInkadeWhoami();
      const spaces = useInkadeSpaces();
      const summary = useInkadeWorkspaceSummary();
      return (
        <div data-testid="single-rtt-probe">
          {`${bootstrap.data?.serverInstanceId ?? "none"}|${whoami.data?.serverInstanceId ?? "none"}|${spaces.data?.length ?? -1}|${summary.data?.inboxCount ?? -1}`}
        </div>
      );
    }

    const handle = await renderWithApp(
      <AuthGate>
        <BootConsumersProbe />
      </AuthGate>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () =>
          harness!.container.querySelector('[data-testid="single-rtt-probe"]')?.textContent ===
          "srv_single_rtt_check|srv_single_rtt_check|1|0",
        { label: "AuthGate + child queries hydrated from single-RTT sessionBoot" },
      );
      await new Promise((r) => setTimeout(r, 25));

      expect(requestedPaths.filter((p) => p === "/api/v1/session/boot")).toHaveLength(1);
      expect(requestedPaths.filter((p) => p === "/api/v1/whoami")).toHaveLength(0);
      expect(requestedPaths.filter((p) => p === "/api/v1/bootstrap")).toHaveLength(0);
      expect(requestedPaths.filter((p) => p === "/api/v1/spaces")).toHaveLength(0);
      expect(requestedPaths.filter((p) => p === "/api/v1/workspace/summary")).toHaveLength(0);
      expect(queryClient.getQueryData(inkadeQueryKeys.bootstrap())).toEqual(bootResponse.bootstrap);
      expect(queryClient.getQueryData(inkadeQueryKeys.spaces(false))).toEqual(
        whoamiPayload.visibleSpaces,
      );
      expect(queryClient.getQueryData(inkadeQueryKeys.workspaceSummary())).toEqual(
        makeTestWorkspaceSummary(),
      );
    } finally {
      await handle.unmount();
    }
  });

  it("dispatches route-matched AuthLoadingSkeleton variants instead of one outline template", async () => {
    expect(resolveAuthSkeletonVariant("/daily")).toBe("daily");
    expect(resolveAuthSkeletonVariant("/tasks")).toBe("tasks");
    expect(resolveAuthSkeletonVariant("/library")).toBe("library");
    expect(resolveAuthSkeletonVariant("/docs/doc_1")).toBe("document");
    expect(resolveAuthSkeletonVariant("/projects/prj_1")).toBe("projects");
    expect(resolveAuthSkeletonVariant("/graph")).toBe("graph");
    expect(resolveAuthSkeletonVariant("/site/garden")).toBe("public-site");

    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const tasksApp = await renderWithApp(<AuthLoadingSkeleton pathname="/tasks" />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-slot="tasks-list-skeleton"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-slot="outline-tree-skeleton"]')).toBeNull();
    } finally {
      await tasksApp.unmount();
    }

    const siteApp = await renderWithApp(<AuthLoadingSkeleton pathname="/site/garden" />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="public-site-skeleton"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="auth-skeleton-sidebar"]')).toBeNull();
    } finally {
      await siteApp.unmount();
    }
  });

  it("prewarms sync SQLite worker strictly when online, desktop ready, not exchanging tickets, and fetching sessionBoot; disposes on auth failure, revocation, and onboarding", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const spawned: Array<{ readonly posted: unknown[]; terminateCount: number }> = [];
    const origWorkerDesc = Object.getOwnPropertyDescriptor(harness.window, "Worker");
    const origGlobalWorkerDesc = Object.getOwnPropertyDescriptor(globalThis, "Worker");
    const origOnLineDesc = Object.getOwnPropertyDescriptor(harness.window.navigator, "onLine");
    const origGlobalOnLineDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "onLine");
    class MockWorker {
      onmessage: ((event: { readonly data: unknown }) => void) | null = null;
      private readonly record: { readonly posted: unknown[]; terminateCount: number };
      constructor() {
        this.record = { posted: [], terminateCount: 0 };
        spawned.push(this.record);
      }
      postMessage(msg: unknown) {
        this.record.posted.push(msg);
      }
      terminate() {
        this.record.terminateCount += 1;
      }
    }
    Object.defineProperty(harness.window, "Worker", { configurable: true, writable: true, value: MockWorker });
    Object.defineProperty(globalThis, "Worker", { configurable: true, writable: true, value: MockWorker });

    const setOnline = (online: boolean) => {
      Object.defineProperty(harness!.window.navigator, "onLine", {
        configurable: true,
        get: () => online,
      });
      if (globalThis.navigator !== harness!.window.navigator) {
        Object.defineProperty(globalThis.navigator, "onLine", {
          configurable: true,
          get: () => online,
        });
      }
    };

    try {
      // 1. Offline cold start must NOT spawn/prewarm a worker.
      setOnline(false);
      const offlineClient = createTestInkadeClient();
      offlineClient.bootstrap.sessionBoot = () => new Promise(() => {});
      const offlineMount = await renderWithApp(
        <AuthGate>
          <div>App</div>
        </AuthGate>,
        { container: harness.container, client: offlineClient, queryClient: createTestQueryClient() },
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(spawned).toHaveLength(0);
      await offlineMount.unmount();

      // 2a. `?embed=1` without `embedTicket` must NEVER spawn/prewarm a worker (even while fetching and after auth).
      setOnline(true);
      disposePrewarmedSyncSqliteWorker();
      const prevUrl = harness.window.location.href;
      harness.window.history.replaceState(null, "", "http://localhost/?embed=1");
      let resolveEmbedBoot!: (res: SessionBootResponse) => void;
      const embedNoTicketClient = createTestInkadeClient();
      embedNoTicketClient.bootstrap.sessionBoot = () =>
        new Promise<SessionBootResponse>((resolve) => {
          resolveEmbedBoot = resolve;
        });
      const embedNoTicketMount = await renderWithApp(
        <AuthGate>
          <div data-testid="embed-no-ticket-ready">Embed Ready</div>
        </AuthGate>,
        { container: harness.container, client: embedNoTicketClient, queryClient: createTestQueryClient() },
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(spawned).toHaveLength(0);
      const embedNoTicketWhoami = makeValidCachedWhoami({ userId: "usr_embed_plain" });
      setSessionHintForWhoami(embedNoTicketWhoami);
      await act(async () => {
        resolveEmbedBoot(makeSessionBootOk(embedNoTicketWhoami));
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="embed-no-ticket-ready"]') !== null,
        { label: "embed without ticket rendered" },
      );
      expect(spawned).toHaveLength(0);
      await embedNoTicketMount.unmount();

      // 2b. `?embed=1&embedTicket=...` must NOT spawn/prewarm during exchange OR after ticket exchange settles.
      disposePrewarmedSyncSqliteWorker();
      harness.window.history.replaceState(null, "", "http://localhost/?embed=1&embedTicket=tkt_gate_1");
      let resolveTicketExchange!: (res: Response) => void;
      globalThis.fetch = Object.assign(
        (input: RequestInfo | URL) => {
          const url =
            typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
          if (url.includes("/embed-ticket/exchange")) {
            return new Promise<Response>((resolve) => {
              resolveTicketExchange = resolve;
            });
          }
          return new Promise<Response>(() => {});
        },
        { preconnect: origFetch.preconnect },
      );
      resetInkadeClient();
      const ticketWhoami = makeValidCachedWhoami({ userId: "usr_embed_ticket" });
      setSessionHintForWhoami(ticketWhoami);
      const ticketClient = createTestInkadeClient();
      ticketClient.bootstrap.sessionBoot = () => Promise.resolve(makeSessionBootOk(ticketWhoami));
      const ticketMount = await renderWithApp(
        <AuthGate>
          <div data-testid="embed-ticket-ready">Embed Ticket Ready</div>
        </AuthGate>,
        { container: harness.container, client: ticketClient, queryClient: createTestQueryClient() },
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(spawned).toHaveLength(0);
      await act(async () => {
        resolveTicketExchange(
          new Response(
            JSON.stringify({ accessToken: "ink_emb_ok", embedSessionId: "esid_ok" }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="embed-ticket-ready"]') !== null,
        { label: "embed after ticket exchange rendered" },
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(spawned).toHaveLength(0);
      await ticketMount.unmount();
      harness.window.sessionStorage.removeItem("inkade:embed:config:v1");
      globalThis.fetch = origFetch;
      resetInkadeClient();
      harness.window.history.replaceState(null, "", prevUrl);

      // 3. Authenticated online cold boot spawns once during fetch and keeps handle for WebSyncProvider.
      disposePrewarmedSyncSqliteWorker();
      let resolveBoot!: (res: SessionBootResponse) => void;
      const authClient = createTestInkadeClient();
      authClient.bootstrap.sessionBoot = () =>
        new Promise<SessionBootResponse>((resolve) => {
          resolveBoot = resolve;
        });
      const authMount = await renderWithApp(
        <AuthGate>
          <div data-testid="app-ready">Ready</div>
        </AuthGate>,
        { container: harness.container, client: authClient, queryClient: createTestQueryClient() },
      );
      await waitForCondition(() => spawned.length === 1 && spawned[0]!.posted.length === 1, {
        label: "prewarm worker spawned while sessionBoot is fetching",
      });
      expect(spawned[0]!.posted).toEqual([{ id: 0, kind: "prewarm" }]);
      expect(spawned[0]!.terminateCount).toBe(0);

      const whoami = makeValidCachedWhoami({ userId: "usr_prewarm_ok" });
      setSessionHintForWhoami(whoami);
      await act(async () => {
        resolveBoot(makeSessionBootOk(whoami));
        await Promise.resolve();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="app-ready"]') !== null,
        { label: "authenticated workspace rendered" },
      );
      expect(spawned[0]!.terminateCount).toBe(0);
      expect(consumePrewarmedSyncSqliteWorker()).not.toBeNull();
      await authMount.unmount();

      // 4. Auth failure (unauthenticated), revocation (token_revoked), and onboarding (!initialized) terminate immediately.
      const terminateCases: readonly SessionBootResponse[] = [
        makeSessionBootUnauth("unauthenticated"),
        makeSessionBootUnauth("token_revoked"),
        makeSessionBootUnauth("unauthenticated", { initialized: false, hasUsers: false }),
      ];
      for (const bootResult of terminateCases) {
        disposePrewarmedSyncSqliteWorker();
        const beforeCount = spawned.length;
        let resolveCase!: (res: SessionBootResponse) => void;
        const caseClient = createTestInkadeClient();
        caseClient.bootstrap.sessionBoot = () =>
          new Promise<SessionBootResponse>((resolve) => {
            resolveCase = resolve;
          });
        const caseMount = await renderWithApp(
          <AuthGate>
            <div>Never</div>
          </AuthGate>,
          { container: harness.container, client: caseClient, queryClient: createTestQueryClient() },
        );
        await waitForCondition(() => spawned.length === beforeCount + 1, {
          label: `prewarm spawned for ${bootResult.authStatus}`,
        });
        await act(async () => {
          resolveCase(bootResult);
          await Promise.resolve();
        });
        await waitForCondition(() => spawned[beforeCount]!.terminateCount >= 1, {
          label: `prewarm terminated for ${bootResult.authStatus}`,
        });
        await caseMount.unmount();
      }
    } finally {
      disposePrewarmedSyncSqliteWorker();
      if (origWorkerDesc) Object.defineProperty(harness.window, "Worker", origWorkerDesc);
      else Reflect.deleteProperty(harness.window, "Worker");
      if (origGlobalWorkerDesc) Object.defineProperty(globalThis, "Worker", origGlobalWorkerDesc);
      else Reflect.deleteProperty(globalThis, "Worker");
      if (origOnLineDesc) Object.defineProperty(harness.window.navigator, "onLine", origOnLineDesc);
      else Reflect.deleteProperty(harness.window.navigator, "onLine");
      if (origGlobalOnLineDesc) Object.defineProperty(globalThis.navigator, "onLine", origGlobalOnLineDesc);
      else Reflect.deleteProperty(globalThis.navigator, "onLine");
    }
  });

  it("renders localized unauthorized copy without double-wrapping when embedTicket exchange fails with 401 in zh-CN", async () => {
    harness = installWebDomHarness({
      url: "http://localhost/?embed=1&chrome=none&readonly=1&embedTicket=tkt_replayed_401",
      locale: "zh-CN",
    });

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/embed-ticket/exchange")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: { code: "UNAUTHORIZED", message: "Invalid or expired embed ticket" },
            }),
            { status: 401, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ initialized: true, authMode: "better-auth" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as typeof fetch;
    resetInkadeClient();

    const client = createTestInkadeClient();
    client.bootstrap.sessionBoot = () =>
      Promise.resolve(makeSessionBootUnauth("unauthenticated", { allowSignup: false }));

    const handle = await renderWithApp(
      <AuthGate>
        <div data-testid="app-body">Should Not Render</div>
      </AuthGate>,
      { container: harness.container, client, queryClient: createTestQueryClient() },
    );

    try {
      const alert = await waitForCondition(
        () => harness!.container.querySelector('[role="alert"]'),
        { label: "embed ticket 401 alert rendered" },
      );
      expect(harness.container.querySelector('[data-testid="app-body"]')).toBeNull();
      const alertText = alert.textContent ?? "";
      expect(alertText).toContain("登录状态已失效，请重新登录后再试。");
      expect(alertText).not.toContain("发生未知错误");
      const summaryText = alert.querySelector("span")?.textContent ?? "";
      expect(summaryText).toBe("登录状态已失效，请重新登录后再试。");
      expect(summaryText).not.toContain("Invalid or expired embed ticket");
      expect(window.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY)).toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
