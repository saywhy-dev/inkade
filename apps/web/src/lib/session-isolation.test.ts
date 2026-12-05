import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { QuickCapturePage } from "../pages/QuickCapturePage.tsx";
import {
  DESKTOP_SPACE_ID_KEY,
  DESKTOP_TOKEN_STORAGE_KEY,
  EMBED_SESSION_ID_KEY,
  EMBED_SESSION_TOKEN_KEY,
  getInkadeClient,
  signInWithEmail,
  signOutSession,
  signUpWithEmail,
  subscribeInkadeClient,
  TOKEN_STORAGE_KEY,
} from "./api.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function setupBrowserEnv(options?: {
  readonly localInitial?: Record<string, string>;
  readonly sessionInitial?: Record<string, string>;
  readonly fetchMock?: typeof fetch;
}): {
  readonly dom: JSDOM;
  readonly localStorage: Storage;
  readonly sessionStorage: Storage;
  readonly cleanup: () => void;
} {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost:3456/",
  });
  const local = createMemoryStorage(options?.localInitial);
  const session = createMemoryStorage(options?.sessionInitial);
  Object.defineProperty(dom.window, "localStorage", { value: local, configurable: true });
  Object.defineProperty(dom.window, "sessionStorage", { value: session, configurable: true });

  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    StorageEvent: globalThis.StorageEvent,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    Element: globalThis.Element,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    fetch: globalThis.fetch,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
  };

  globalThis.window = dom.window as unknown as Window & typeof globalThis;
  globalThis.document = dom.window.document;
  globalThis.navigator = dom.window.navigator;
  globalThis.localStorage = local;
  globalThis.sessionStorage = session;
  globalThis.StorageEvent = dom.window.StorageEvent;
  globalThis.Event = dom.window.Event;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.Element = dom.window.Element;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    Number(setTimeout(() => cb(Date.now()), 0)));
  globalThis.cancelAnimationFrame = (id: number) => {
    clearTimeout(id);
  };
  if (options?.fetchMock) {
    globalThis.fetch = options.fetchMock;
  }
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  return {
    dom,
    localStorage: local,
    sessionStorage: session,
    cleanup() {
      globalThis.window = prev.window;
      globalThis.document = prev.document;
      globalThis.navigator = prev.navigator;
      globalThis.localStorage = prev.localStorage;
      globalThis.sessionStorage = prev.sessionStorage;
      globalThis.StorageEvent = prev.StorageEvent;
      globalThis.Event = prev.Event;
      globalThis.KeyboardEvent = prev.KeyboardEvent;
      globalThis.HTMLElement = prev.HTMLElement;
      globalThis.Node = prev.Node;
      globalThis.Element = prev.Element;
      globalThis.requestAnimationFrame = prev.requestAnimationFrame;
      globalThis.cancelAnimationFrame = prev.cancelAnimationFrame;
      globalThis.fetch = prev.fetch;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT =
        prev.IS_REACT_ACT_ENVIRONMENT;
      dom.window.close();
    },
  };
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

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("SZ-13 session isolation & CSP enforcement", () => {
  test("signOutSession revokes desktop token best-effort and clears all tokens and React Query caches", async () => {
    const calls: string[] = [];
    const fetchMock = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ principalKind: "token", tokenId: "tok_desktop_1" }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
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
        [DESKTOP_TOKEN_STORAGE_KEY]: "tok_desktop_secret",
        [DESKTOP_SPACE_ID_KEY]: "spc_tenant_a",
      },
      sessionInitial: {
        [EMBED_SESSION_TOKEN_KEY]: "ink_emb_secret",
        [EMBED_SESSION_ID_KEY]: "emb_sess_1",
      },
      fetchMock,
    });

    try {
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
      expect(env.localStorage.getItem(DESKTOP_TOKEN_STORAGE_KEY)).toBeNull();
      expect(env.localStorage.getItem(DESKTOP_SPACE_ID_KEY)).toBeNull();
      expect(env.sessionStorage.getItem(EMBED_SESSION_TOKEN_KEY)).toBeNull();
      expect(env.sessionStorage.getItem(EMBED_SESSION_ID_KEY)).toBeNull();
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(clientResetCount).toBeGreaterThanOrEqual(1);
      expect(getInkadeClient().getConnectionConfig().token).toBeUndefined();
    } finally {
      env.cleanup();
    }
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

    try {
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
    } finally {
      env.cleanup();
    }
  });

  test("signInWithEmail and signUpWithEmail purge prior account QueryClient and mutation caches", async () => {
    const fetchMock = (() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }))) as unknown as typeof fetch;

    const env = setupBrowserEnv({
      localInitial: { [TOKEN_STORAGE_KEY]: "tok_old_user" },
      fetchMock,
    });

    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { staleTime: 15_000 } },
      });
      seedQueryAndMutationCache(queryClient);

      await signInWithEmail("user-b@inkade.test", "supersecret123", queryClient);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
      expect(env.localStorage.getItem(TOKEN_STORAGE_KEY)).toBeNull();

      seedQueryAndMutationCache(queryClient);
      await signUpWithEmail("User C", "user-c@inkade.test", "supersecret123", queryClient);
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    } finally {
      env.cleanup();
    }
  });

  test("InkadeSdkProvider clears mounted QueryClient cache when client identity changes", async () => {
    const env = setupBrowserEnv();
    let root: Root | null = null;
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const { createRoot } = await import("react-dom/client");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { staleTime: 15_000 } },
      });
      const clientA = createInkadeClient({ baseUrl: "http://127.0.0.1:3456", token: "tok_user_a" });
      const clientB = createInkadeClient({ baseUrl: "http://127.0.0.1:3456", token: "tok_user_b" });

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
        // Wait for @tiptap/react's 1ms scheduled destruction timer before closing JSDOM window.
        await new Promise((r) => setTimeout(r, 25));
      }
      env.cleanup();
    }
  });

  test("QuickCapturePage clears in-memory token and spaces on storage sign-out event", async () => {
    const fetchMock = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/whoami")) {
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
                allowedKinds: null,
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
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
              effectiveSummary: {
                permission: "write",
                spaceIds: "*",
                tagAllowlist: null,
                allowedKinds: null,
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

    let root: Root | null = null;
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const { createRoot } = await import("react-dom/client");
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

      await act(async () => {
        await Promise.resolve();
        env.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
        env.localStorage.removeItem(DESKTOP_SPACE_ID_KEY);
        env.dom.window.dispatchEvent(
          new env.dom.window.StorageEvent("storage", {
            key: DESKTOP_TOKEN_STORAGE_KEY,
            oldValue: "tok_desktop_live",
            newValue: null,
          }),
        );
      });

      const tokenInput = container.querySelector<HTMLInputElement>('input[type="password"]');
      expect(tokenInput).not.toBeNull();
      expect(tokenInput?.value).toBe("");
      expect(
        container.querySelector('[data-testid="quick-capture-space-select"]')?.textContent ?? "",
      ).not.toContain("Inbox");
    } finally {
      if (root) {
        await act(async () => {
          await Promise.resolve();
          root!.unmount();
        });
        // Wait for @tiptap/react's 1ms scheduled destruction timer before closing JSDOM window.
        await new Promise((r) => setTimeout(r, 25));
      }
      env.cleanup();
    }
  });

  test("tauri.conf.json and apps/web/index.html enforce strict CSP without inline script or unsafe-eval", () => {
    const tauriConfig = JSON.parse(
      readFileSync(resolve(REPO_ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf8"),
    ) as { app?: { security?: { csp?: string | null } } };

    const tauriCsp = tauriConfig.app?.security?.csp;
    expect(typeof tauriCsp).toBe("string");
    expect(tauriCsp).toContain("default-src 'self'");
    expect(tauriCsp).toContain("script-src 'self';");
    expect(tauriCsp).toContain("ipc:");
    expect(tauriCsp).toContain("http://ipc.localhost");
    expect(tauriCsp).toContain("frame-src 'self' blob: https: http:");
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

    const themeInitSource = readFileSync(resolve(REPO_ROOT, "apps/web/public/theme-init.js"), "utf8");
    expect(themeInitSource).toContain("inkade:preferences:v1");

    const env = setupBrowserEnv({
      localInitial: {
        "inkade:preferences:v1": JSON.stringify({
          state: { themePreference: "dark", shellStyle: "inset", accentPreset: "indigo" },
        }),
      },
    });
    try {
      runInNewContext(themeInitSource, {
        localStorage: env.localStorage,
        URLSearchParams,
        window: env.dom.window,
        document: env.dom.window.document,
      });
      expect(env.dom.window.document.documentElement.classList.contains("dark")).toBe(true);
      expect(env.dom.window.document.documentElement.dataset.shell).toBe("inset");
      expect(env.dom.window.document.documentElement.dataset.accent).toBe("indigo");
    } finally {
      env.cleanup();
    }
  });
});
