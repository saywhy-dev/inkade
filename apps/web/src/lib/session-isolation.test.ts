import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { QuickCapturePage } from "../pages/QuickCapturePage.tsx";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import {
  ACTIVE_WORKSPACE_ID_KEY,
  DESKTOP_SPACE_ID_KEY,
  DESKTOP_TOKEN_STORAGE_KEY,
  EMBED_SESSION_ID_KEY,
  EMBED_SESSION_TOKEN_KEY,
  getActiveWorkspaceId,
  getInkadeClient,
  resetInkadeClient,
  setActiveWorkspaceId,
  signInWithEmail,
  signOutSession,
  signUpWithEmail,
  subscribeInkadeClient,
  TOKEN_STORAGE_KEY,
  WORKSPACE_COOKIE_NAME,
} from "./api.ts";
import {
  CONTINUE_LAST_OUTLINE_STORAGE_PREFIX,
  readContinueLastOutline,
  resolveContinueLastOutlineIdentity,
  writeContinueLastOutline,
} from "./continue-last-storage.ts";
import { inspectLocalDraftRisk } from "./user-scoped-storage.ts";
import { listSessionExitAudit } from "./sync-runtime/session-exit-audit.ts";
import {
  GENERATION_FENCE_STORAGE_KEY,
  readPersistedGenerationFenceSync,
} from "./sync-runtime/web-session-fence.ts";
import { resetWebSessionLifecycleForTests } from "./sync-runtime/web-session-lifecycle.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

function setupBrowserEnv(options?: {
  readonly localInitial?: Record<string, string>;
  readonly sessionInitial?: Record<string, string>;
  readonly fetchMock?: typeof fetch;
}): {
  readonly harness: WebDomHarness;
  readonly localStorage: Storage;
  readonly sessionStorage: Storage;
  readonly cleanup: () => void;
} {
  const harness = installWebDomHarness({
    url: "http://localhost:3456/",
    locale: "en-US",
  });
  const local = harness.window.localStorage;
  const session = harness.window.sessionStorage;
  if (options?.localInitial) {
    for (const [k, v] of Object.entries(options.localInitial)) {
      local.setItem(k, v);
    }
  }
  if (options?.sessionInitial) {
    for (const [k, v] of Object.entries(options.sessionInitial)) {
      session.setItem(k, v);
    }
  }
  const prevFetch = globalThis.fetch;
  if (options?.fetchMock) {
    globalThis.fetch = options.fetchMock;
  }
  // Each helper call is a fresh browser session. A client cached by an earlier test file in the
  // same process would otherwise keep the workspace id it was created with.
  resetInkadeClient();
  return {
    harness,
    localStorage: local,
    sessionStorage: session,
    cleanup() {
      globalThis.fetch = prevFetch;
      harness.cleanup();
    },
  };
}

function countContinueLastKeys(storage: Storage): number {
  let count = 0;
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(CONTINUE_LAST_OUTLINE_STORAGE_PREFIX)) count += 1;
  }
  return count;
}

function seedContinueLastOutlineRecord(): void {
  const identity = resolveContinueLastOutlineIdentity({
    origin: "http://localhost:3456",
    userId: "usr_a",
    workspaceId: "ws_a",
  });
  if (!identity) throw new Error("missing continue-last identity");
  writeContinueLastOutline(identity, {
    docId: asDocumentId("doc_continue_isolation"),
    nodeId: asOutlineNodeId("nod_continue_isolation"),
    updatedAt: "2026-12-04T08:00:00.000Z",
  });
}

function seedQueryAndMutationCache(queryClient: QueryClient): void {
  queryClient.setQueryData(["inkade", "documents"], [{ id: "doc_tenant_a", title: "Secret A" }]);
  queryClient.setQueryData(["inkade", "whoami"], { workspaceId: "ws_a" });
  queryClient.getMutationCache().build(
    queryClient,
    { mutationKey: ["inkade", "createDoc"], mutationFn: () => Promise.resolve("ok") },
    undefined,
  );
}

describe("Session isolation & CSP enforcement", () => {
  let cleanupEnv: (() => void) | null = null;

  afterEach(() => {
    cleanupEnv?.();
    cleanupEnv = null;
  });

  test("signOutSession revokes desktop token best-effort and clears all tokens and React Query caches", async () => {
    const calls: string[] = [];
    const fetchMock = ((input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(JSON.stringify({ principalKind: "token", tokenId: "tok_desktop_1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.endsWith("/api/v1/tokens/tok_desktop_1/revoke")) {
        return Promise.resolve(
          new Response(JSON.stringify({ token: { id: "tok_desktop_1" } }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }) as typeof fetch;

    const env = setupBrowserEnv({
      localInitial: {
        [TOKEN_STORAGE_KEY]: "tok_web_session",
        [ACTIVE_WORKSPACE_ID_KEY]: "ws_team_alpha",
        [DESKTOP_TOKEN_STORAGE_KEY]: "tok_desktop_secret",
        [DESKTOP_SPACE_ID_KEY]: "spc_tenant_a",
      },
      sessionInitial: {
        [EMBED_SESSION_TOKEN_KEY]: "ink_emb_secret",
        [EMBED_SESSION_ID_KEY]: "emb_sess_1",
      },
      fetchMock,
    });
    cleanupEnv = env.cleanup;
    setActiveWorkspaceId("ws_team_alpha" as never);
    expect(getActiveWorkspaceId()).toBe("ws_team_alpha" as never);
    expect(env.harness.document.cookie).toContain(`${WORKSPACE_COOKIE_NAME}=ws_team_alpha`);
    expect(getInkadeClient().getConnectionConfig().workspaceId).toBe("ws_team_alpha");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 15_000 } },
    });
    seedQueryAndMutationCache(queryClient);

    let clientResetCount = 0;
    const unsub = subscribeInkadeClient(() => {
      clientResetCount += 1;
    });

    await signOutSession(queryClient);
    unsub();

    expect(calls).toContain("/api/v1/whoami");
    expect(calls).toContain("/api/v1/tokens/tok_desktop_1/revoke");
    expect(calls).toContain("/api/auth/sign-out");
    expect(env.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(env.localStorage.getItem(ACTIVE_WORKSPACE_ID_KEY)).toBeNull();
    expect(getActiveWorkspaceId()).toBeNull();
    expect(env.harness.document.cookie).not.toContain(`${WORKSPACE_COOKIE_NAME}=ws_team_alpha`);
    expect(env.localStorage.getItem(DESKTOP_TOKEN_STORAGE_KEY)).toBeNull();
    expect(env.localStorage.getItem(DESKTOP_SPACE_ID_KEY)).toBeNull();
    expect(env.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY)).toBeNull();
    expect(env.sessionStorage.getItem(EMBED_SESSION_ID_KEY)).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    expect(clientResetCount).toBeGreaterThanOrEqual(1);
    expect(getInkadeClient().getConnectionConfig().token).toBeUndefined();
    expect(getInkadeClient().getConnectionConfig().workspaceId).toBeUndefined();
  });

  test("signOutSession always clears tokens and QueryClient cache in finally even if network fails", async () => {
    const fetchMock = (() => Promise.reject(new Error("Network down"))) as unknown as typeof fetch;

    const env = setupBrowserEnv({
      localInitial: {
        [TOKEN_STORAGE_KEY]: "tok_web_offline",
        [DESKTOP_TOKEN_STORAGE_KEY]: "tok_desktop_offline",
        [DESKTOP_SPACE_ID_KEY]: "spc_offline",
      },
      sessionInitial: {
        [EMBED_SESSION_TOKEN_KEY]: "ink_emb_offline",
        [EMBED_SESSION_ID_KEY]: "emb_offline",
      },
      fetchMock,
    });
    cleanupEnv = env.cleanup;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 15_000 } },
    });
    seedQueryAndMutationCache(queryClient);

    await signOutSession(queryClient);

    expect(env.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
    expect(env.localStorage.getItem(DESKTOP_TOKEN_STORAGE_KEY)).toBeNull();
    expect(env.localStorage.getItem(DESKTOP_SPACE_ID_KEY)).toBeNull();
    expect(env.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY)).toBeNull();
    expect(env.sessionStorage.getItem(EMBED_SESSION_ID_KEY)).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
  });

  test("signOutSession clears continue-last outline pointers without treating them as unsaved drafts", async () => {
    const fetchMock = (() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }))) as unknown as typeof fetch;
    const env = setupBrowserEnv({
      localInitial: { [TOKEN_STORAGE_KEY]: "tok_continue_last" },
      fetchMock,
    });
    cleanupEnv = env.cleanup;
    const identity = resolveContinueLastOutlineIdentity({
      origin: "http://localhost:3456",
      userId: "usr_a",
      workspaceId: "ws_a",
    });
    if (!identity) throw new Error("missing continue-last identity");
    writeContinueLastOutline(identity, {
      docId: asDocumentId("doc_continue_logout"),
      nodeId: asOutlineNodeId("nod_continue_logout"),
      updatedAt: "2026-12-04T08:00:00.000Z",
    });
    expect(readContinueLastOutline(identity)?.docId).toBe(asDocumentId("doc_continue_logout"));
    expect(inspectLocalDraftRisk().total).toBe(0);
    expect(countContinueLastKeys(env.localStorage)).toBe(1);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 15_000 } },
    });
    await signOutSession(queryClient);

    expect(countContinueLastKeys(env.localStorage)).toBe(0);
    expect(readContinueLastOutline(identity)).toBeNull();
    expect(inspectLocalDraftRisk().total).toBe(0);
  });

  test("[P2-2] signInWithEmail and signUpWithEmail purge prior account QueryClient and mutation caches with identity_switch audit", async () => {
    resetWebSessionLifecycleForTests();
    const fetchMock = (() =>
      Promise.resolve(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      )) as unknown as typeof fetch;

    const env = setupBrowserEnv({
      localInitial: { [TOKEN_STORAGE_KEY]: "tok_old_user" },
      fetchMock,
    });
    cleanupEnv = env.cleanup;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 15_000 } },
    });
    seedQueryAndMutationCache(queryClient);
    seedContinueLastOutlineRecord();
    expect(inspectLocalDraftRisk().total).toBe(0);
    expect(countContinueLastKeys(env.localStorage)).toBe(1);

    const observedFenceGens: number[] = [];
    const peerChannel = new globalThis.BroadcastChannel(GENERATION_FENCE_STORAGE_KEY);
    peerChannel.onmessage = (event: MessageEvent<unknown>) => {
      if (
        event.data !== null &&
        typeof event.data === "object" &&
        "type" in event.data &&
        event.data.type === "fence_advance" &&
        "generation" in event.data &&
        typeof event.data.generation === "number"
      ) {
        observedFenceGens.push(event.data.generation);
        peerChannel.postMessage({ type: "fence_ack", generation: event.data.generation });
      }
    };

    try {
      await signInWithEmail("user-b@inkade.test", "supersecret123", queryClient);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(env.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();
      expect(countContinueLastKeys(env.localStorage)).toBe(0);

      const auditsAfterSignIn = listSessionExitAudit();
      expect(auditsAfterSignIn.some((e) => e.kind === "identity_switch_purged" && e.reason === "identity_switch")).toBe(true);
      expect(auditsAfterSignIn.some((e) => e.kind === "forced_revocation" || e.reason === "token_revoked")).toBe(false);
      const fenceAfterSignIn = readPersistedGenerationFenceSync();
      expect(fenceAfterSignIn?.reason).toBe("identity_switch");
      expect((fenceAfterSignIn?.generation ?? 0) >= 2).toBe(true);
      expect(observedFenceGens).toContain(fenceAfterSignIn?.generation ?? 0);

      seedQueryAndMutationCache(queryClient);
      seedContinueLastOutlineRecord();
      await signUpWithEmail("User C", "user-c@inkade.test", "supersecret123", queryClient);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(countContinueLastKeys(env.localStorage)).toBe(0);
      const auditsAfterSignUp = listSessionExitAudit();
      expect(auditsAfterSignUp.some((e) => e.kind === "forced_revocation" || e.reason === "token_revoked")).toBe(false);
      const fenceAfterSignUp = readPersistedGenerationFenceSync();
      expect(fenceAfterSignUp?.reason).toBe("identity_switch");
      expect(fenceAfterSignUp?.generation).toBeGreaterThan(fenceAfterSignIn?.generation ?? 0);
      expect(observedFenceGens).toContain(fenceAfterSignUp?.generation ?? 0);
      resetWebSessionLifecycleForTests();
    } finally {
      peerChannel.close();
    }
  });

  test("InkadeSdkProvider clears mounted QueryClient cache when client identity changes", async () => {
    const env = setupBrowserEnv();
    cleanupEnv = env.cleanup;
    let root: Root | null = null;
    try {
      const container = env.harness.container;
      const queryClient = new QueryClient({
        defaultOptions: { queries: { staleTime: 15_000 } },
      });
      const clientA = createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "tok_user_a",
      });
      const clientB = createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "tok_user_b",
      });

      root = createRoot(container);
      await act(async () => {
        await Promise.resolve();
        root!.render(
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(InkadeSdkProvider, {
              client: clientA,
              children: React.createElement("span", null, "tenant-a"),
            }),
          ),
        );
      });

      seedQueryAndMutationCache(queryClient);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(2);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(1);

      await act(async () => {
        await Promise.resolve();
        root!.render(
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(InkadeSdkProvider, {
              client: clientB,
              children: React.createElement("span", null, "tenant-b"),
            }),
          ),
        );
      });

      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    } finally {
      if (root) {
        await act(async () => {
          await Promise.resolve();
          root!.unmount();
        });
      }
    }
  });

  test("QuickCapturePage clears in-memory token and spaces on storage sign-out event", async () => {
    const fixedIso = "2026-12-04T09:00:00.000Z";
    let whoamiCalls = 0;
    const fetchMock = ((input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        whoamiCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              workspaceId: "ws_1",
              principalKind: "token",
              tokenId: "tok_1",
              tokenName: "Desktop",
              userId: null,
              scope: {
                permission: "write",
                spaceIds: "*",
                tagAllowlist: null,
                allowedEntityTypes: null,
                denyHardDelete: false,
              },
              visibleSpaces: [
                {
                  id: "spc_inbox",
                  workspaceId: "ws_1",
                  name: "Inbox",
                  slug: "inbox",
                  icon: "inbox",
                  color: null,
                  sortOrder: 0,
                  archivedAt: null,
                  createdAt: fixedIso,
                  updatedAt: fixedIso,
                },
              ],
              effectiveSummary: {
                permission: "write",
                spaceIds: "*",
                tagAllowlist: null,
                allowedEntityTypes: null,
                denyHardDelete: false,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch;

    const env = setupBrowserEnv({
      localInitial: {
        [DESKTOP_TOKEN_STORAGE_KEY]: "tok_desktop_live",
        [DESKTOP_SPACE_ID_KEY]: "spc_inbox",
      },
      fetchMock,
    });
    cleanupEnv = env.cleanup;

    let root: Root | null = null;
    try {
      const container = env.harness.container;
      root = createRoot(container);

      await act(async () => {
        await Promise.resolve();
        root!.render(
          React.createElement(
            InkadeI18nProvider,
            null,
            React.createElement(QuickCapturePage, { chromeless: true }),
          ),
        );
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(container.querySelector("select")).toBeNull();
      const spaceTrigger = container.querySelector('[data-testid="quick-capture-space-select"]');
      expect(spaceTrigger?.textContent).toContain("Inbox");
      expect(container.querySelector('input[type="password"]')).toBeNull();

      const whoamiCallsBeforeSignOut = whoamiCalls;
      await act(async () => {
        await Promise.resolve();
        env.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
        env.localStorage.removeItem(DESKTOP_SPACE_ID_KEY);
        env.harness.window.dispatchEvent(
          new env.harness.window.StorageEvent("storage", {
            key: DESKTOP_TOKEN_STORAGE_KEY,
            oldValue: "tok_desktop_live",
            newValue: null,
          }),
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });

      const tokenInput = container.querySelector<HTMLInputElement>('input[type="password"]');
      expect(tokenInput).not.toBeNull();
      expect(tokenInput?.value).toBe("");
      // signedOutByStorage must suppress automatic same-origin whoami re-probe after explicit sign-out
      expect(whoamiCalls).toBe(whoamiCallsBeforeSignOut);
      expect(
        container.querySelector('[data-testid="quick-capture-space-select"]')?.textContent ?? "",
      ).not.toContain("Inbox");

      // Manually saving new credentials resets signedOutByStorage and restores the session
      await act(async () => {
        const descriptor = Object.getOwnPropertyDescriptor(
          env.harness.window.HTMLInputElement.prototype,
          "value",
        );
        // eslint-disable-next-line @typescript-eslint/unbound-method
        const setValue = descriptor?.set;
        if (setValue && tokenInput) {
          Reflect.apply(setValue, tokenInput, ["tok_reconnected"]);
        }
        tokenInput?.dispatchEvent(new env.harness.window.Event("input", { bubbles: true }));
        tokenInput?.dispatchEvent(new env.harness.window.Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find(
        (btn) => btn.type === "button" && /save|connect|保存/i.test(btn.textContent ?? ""),
      );
      if (saveBtn) {
        await act(async () => {
          saveBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });
        expect(whoamiCalls).toBeGreaterThan(whoamiCallsBeforeSignOut);
        expect(container.querySelector('[data-testid="quick-capture-space-select"]')?.textContent).toContain("Inbox");
      }
    } finally {
      if (root) {
        await act(async () => {
          await Promise.resolve();
          root!.unmount();
        });
      }
    }
  });

  test("tauri.conf.json and apps/web/index.html enforce strict CSP without inline script or unsafe-eval", () => {
    const tauriConfig = JSON.parse(
      readFileSync(resolve(REPO_ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"),
    ) as { app?: { security?: { csp?: string | null } } };

    const tauriCsp = tauriConfig.app?.security?.csp;
    expect(typeof tauriCsp).toBe("string");
    if (typeof tauriCsp !== "string") throw new Error("tauri CSP must be a string");
    expect(tauriCsp).toContain("default-src 'self'");
    expect(tauriCsp).toContain("script-src 'self';");
    expect(tauriCsp).toContain("ipc:");
    expect(tauriCsp).toContain("http://ipc.localhost");
    // Desktop allows remote https sandbox frames plus the loopback artifact sandbox origin
    // (sidecar `http://127.0.0.1:<port>/sandbox/<ticket>`); arbitrary insecure http framing stays gone.
    expect(tauriCsp).toContain(
      "frame-src 'self' blob: https: http://127.0.0.1:* http://localhost:*",
    );
    const tauriFrameSrc = /frame-src([^;]+)/.exec(tauriCsp)?.[1] ?? "";
    expect(tauriFrameSrc).toContain("https:");
    expect(tauriFrameSrc).not.toMatch(/(?:^|\s)http:(?:\s|$)/);
    expect(tauriCsp).toContain("object-src 'none'");
    expect(tauriCsp).toContain("base-uri 'self'");
    expect(tauriCsp).not.toContain("'unsafe-eval'");
    expect(tauriCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);

    const indexHtml = readFileSync(resolve(REPO_ROOT, "apps/web/index.html"), "utf8");
    const scriptTags = [...indexHtml.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
    expect(scriptTags.length).toBeGreaterThanOrEqual(2);
    for (const tag of scriptTags) {
      expect(tag).toMatch(/\bsrc\s*=/i);
    }
    expect(indexHtml).toContain('<script src="./theme-init.js"></script>');

    const cspMetaMatch =
      /<meta\b[^>]*http-equiv=(?:"Content-Security-Policy"|'Content-Security-Policy')[^>]*content="([^"]+)"/i.exec(
        indexHtml,
      );
    expect(cspMetaMatch?.[1]).toBeDefined();
    const webCsp = cspMetaMatch![1]!;
    expect(webCsp).toContain("default-src 'self'");
    expect(webCsp).toContain("script-src 'self'");
    expect(webCsp).toContain("frame-src 'self' blob: https: http:");
    expect(webCsp).not.toContain("'unsafe-eval'");
    expect(webCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(webCsp).not.toContain("frame-ancestors");

    const themeInitSource = readFileSync(
      resolve(REPO_ROOT, "apps/web/public/theme-init.js"),
      "utf8",
    );
    expect(themeInitSource).toContain("inkade:preferences:v1");

    const env = setupBrowserEnv({
      localInitial: {
        "inkade:preferences:v1": JSON.stringify({
          state: { themePreference: "dark", shellStyle: "inset", accentPreset: "indigo" },
        }),
      },
    });
    cleanupEnv = env.cleanup;
    runInNewContext(themeInitSource, {
      localStorage: env.localStorage,
      URLSearchParams,
      window: env.harness.window,
      document: env.harness.document,
    });
    expect(env.harness.document.documentElement.classList.contains("dark")).toBe(true);
    expect(env.harness.document.documentElement.dataset.shell).toBe("inset");
    expect(env.harness.document.documentElement.dataset.accent).toBe("indigo");
    expect(env.harness.document.documentElement.dataset.themePreference).toBe("dark");

    // W1-06: OS dark + persisted explicit light must stamp data-theme-preference="light",
    // clear any stale .dark class, and be excluded by index.html's prefers-color-scheme boot rule.
    expect(indexHtml).toContain('html:not([data-theme-preference="light"]) #root .inkade-boot-shell');
    env.localStorage.setItem(
      "inkade:preferences:v1",
      JSON.stringify({ state: { themePreference: "light", surfaceTheme: "light-dimmed" } }),
    );
    env.harness.document.documentElement.classList.add("dark");
    const darkOsWindow = {
      location: { search: "" },
      matchMedia: (query: string) => ({ matches: query === "(prefers-color-scheme: dark)" }),
    };
    runInNewContext(themeInitSource, {
      localStorage: env.localStorage,
      URLSearchParams,
      window: darkOsWindow,
      document: env.harness.document,
    });
    expect(env.harness.document.documentElement.dataset.themePreference).toBe("light");
    expect(env.harness.document.documentElement.classList.contains("dark")).toBe(false);
    expect(env.harness.document.documentElement.dataset.surface).toBe("light-dimmed");

    // OS dark + persisted system must stamp data-theme-preference="system" and add .dark.
    env.localStorage.setItem(
      "inkade:preferences:v1",
      JSON.stringify({ state: { themePreference: "system" } }),
    );
    runInNewContext(themeInitSource, {
      localStorage: env.localStorage,
      URLSearchParams,
      window: darkOsWindow,
      document: env.harness.document,
    });
    expect(env.harness.document.documentElement.dataset.themePreference).toBe("system");
    expect(env.harness.document.documentElement.classList.contains("dark")).toBe(true);
  });

  test("clearUserScopedLocalStorage clears inkade:preferences:v1, inkade:workspace-tabs, and desktop markdown-mirror-config", async () => {
    const env = setupBrowserEnv({
      localInitial: {
        "inkade:preferences:v1": JSON.stringify({ state: { themePreference: "dark" } }),
        "inkade:workspace-tabs": JSON.stringify({ state: { tabs: [{ id: "tab_1" }] } }),
        "inkade:desktop:markdown-mirror-config:v1": JSON.stringify({ enabled: true, targetDir: "/tmp/mirror" }),
      },
    });
    cleanupEnv = env.cleanup;
    const { usePreferencesStore } = await import("../features/shell/preferences-store.ts");
    const {
      disposeAppMirrorSchedulerRuntime,
      ensureAppMirrorSchedulerRuntime,
    } = await import("../features/desktop/mirror-scheduler-runtime.ts");
    usePreferencesStore.getState().setThemePreference("dark");
    usePreferencesStore.getState().updatePreferences({ library: { viewMode: "grid" } });
    const mirrorRuntime = ensureAppMirrorSchedulerRuntime({
      support: "web",
      readConfig: () => ({
        enabled: true,
        intervalMinutes: "5",
        targetDir: "/tmp/mirror",
        lastMirroredAt: "2026-12-01T00:00:00.000Z",
      }),
      runMirror: () => Promise.reject(new Error("unused")),
    });
    try {
      expect(usePreferencesStore.getState().preferences.library.viewMode).toBe("grid");
      expect(mirrorRuntime.getState().config.enabled).toBe(true);
      const { clearUserScopedLocalStorage } = await import("./user-scoped-storage.ts");
      clearUserScopedLocalStorage();
      expect(env.localStorage.getItem("inkade:preferences:v1")).toBeNull();
      expect(env.localStorage.getItem("inkade:workspace-tabs")).toBeNull();
      expect(env.localStorage.getItem("inkade:desktop:markdown-mirror-config:v1")).toBeNull();
      // Even without PreferencesServerSyncWorker mounted, in-memory stores & mirror scheduler must reset
      expect(usePreferencesStore.getState().preferences.library.viewMode).toBe("list");
      expect(usePreferencesStore.getState().pendingServerPatch).toBeNull();
      expect(mirrorRuntime.getState().config.enabled).toBe(false);
      expect(mirrorRuntime.getState().lastMirroredAt).toBeNull();
    } finally {
      disposeAppMirrorSchedulerRuntime();
    }
  });
});
