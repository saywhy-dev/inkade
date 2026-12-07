import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  enqueueOfflineCreateDocumentDraft,
  resolveNewDocWorkspaceScope,
} from "../../features/shell/new-doc-draft.ts";
import {
  clearUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
} from "../../features/shell/workspace-shell-store.ts";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useAppShellLifecycle } from "./useAppShellLifecycle.ts";

const DEFAULT_EMBED_CONFIG: EmbedConfig = {
  embed: false,
  chrome: "full",
  hidden: [],
  hideSidebar: false,
  hideTopbar: false,
  hideInspector: false,
  hideMobileNav: false,
  hideQuickCapture: false,
  themeOverride: null,
  density: "comfortable",
  readonly: false,
  hostId: null,
  embedTicket: null,
};

describe("useAppShellLifecycle navigation guard, online offline-queue flush & Tauri deep-link guard", () => {
  let harness: WebDomHarness | null = null;
  const origTauriDesc = Object.getOwnPropertyDescriptor(globalThis, "__TAURI__");
  const origScrollToDesc = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");

  afterEach(() => {
    clearUnsavedNavigationBlocker();
    if (origTauriDesc) {
      Object.defineProperty(globalThis, "__TAURI__", origTauriDesc);
    } else {
      delete (globalThis as Record<string, unknown>).__TAURI__;
    }
    if (origScrollToDesc) {
      Object.defineProperty(globalThis, "scrollTo", origScrollToDesc);
    } else {
      delete (globalThis as Record<string, unknown>).scrollTo;
    }
    harness?.cleanup();
    harness = null;
  });

  function createTestShellRouter(
    initialEntry: string,
    onLifecycle: (api: ReturnType<typeof useAppShellLifecycle>) => void,
    embedConfig: EmbedConfig = DEFAULT_EMBED_CONFIG,
  ) {
    function RootShell() {
      const lifecycle = useAppShellLifecycle(embedConfig);
      onLifecycle(lifecycle);
      return <Outlet />;
    }

    const rootRoute = createRootRoute({ component: RootShell });
    const docsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs",
      component: () => <div data-page="docs">Docs</div>,
    });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <div data-page="daily">Daily</div>,
    });
    const routeTree = rootRoute.addChildren([docsRoute, dailyRoute]);
    return createRouter({
      routeTree,
      history: createMemoryHistory({ initialEntries: [initialEntry] }),
    });
  }

  it("blocks leaving when onSaveAndLeave returns false, replays offline queue on online event, and filters Tauri inkade://navigate", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    window.scrollTo = () => {};

    // 1. Register a fake Tauri v2 event listener bridge before mount
    const tauriListeners = new Map<string, (ev: { readonly payload: unknown }) => void>();
    Object.defineProperty(globalThis, "__TAURI__", {
      configurable: true,
      writable: true,
      value: {
        core: {
          invoke: () => Promise.resolve(null),
        },
        event: {
          listen: (eventName: string, cb: (ev: { readonly payload: unknown }) => void) => {
            tauriListeners.set(eventName, cb);
            return Promise.resolve(() => {
              tauriListeners.delete(eventName);
            });
          },
        },
      },
    });

    const createdTitles: string[] = [];
    const seenEventUrls: string[] = [];
    const seenEventSecrets: Array<string | null> = [];
    const client = createTestInkadeClient((input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/events")) {
        seenEventUrls.push(url);
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined),
        );
        seenEventSecrets.push(headers.get("x-inkade-sidecar-secret"));
        return Promise.resolve(
          new Response(new ReadableStream(), {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      if (url.includes("/workspace/summary")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              summary: { unreadDigestDocsCount: 0, attentionThreadsCount: 0 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    client.documents.create = (input) => {
      const resolvedTitle = input.title ?? "Untitled";
      createdTitles.push(resolvedTitle);
      return Promise.resolve(
        makeTestDoc({
          id: asDocumentId("doc_replayed_online"),
          title: resolvedTitle,
        }),
      );
    };

    // Start offline so initial mount does not flush yet; queue a draft to flush on `online`
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      value: false,
    });
    const scope = resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl);
    await enqueueOfflineCreateDocumentDraft(scope, "offline_shell_1", {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Queued While Offline",
      contentMarkdown: "Saved offline",
    });

    let lifecycleApi!: ReturnType<typeof useAppShellLifecycle>;
    const router = createTestShellRouter("/docs", (api) => {
      lifecycleApi = api;
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(() => Boolean(lifecycleApi) && tauriListeners.has("inkade://navigate"), {
        label: "shell lifecycle and Tauri listeners mounted",
      });

      // 0. SSE realtime stream must inherit client.getConnectionConfig().baseUrl (not hardcoded relative base path)
      await waitForCondition(() => seenEventUrls.length > 0, {
        label: "SSE subscription connected via SDK client baseUrl",
      });
      expect(seenEventUrls[0]).toBe(`${client.getConnectionConfig().baseUrl}/api/v1/events`);
      expect(seenEventSecrets.length).toBeGreaterThan(0);

      // A. Unsaved blocker: onSaveAndLeave returning false keeps user on /docs
      let saveAndLeaveCalls = 0;
      setUnsavedNavigationBlocker({
        shouldBlock: true,
        confirmMessage: "Unsaved changes",
        options: {
          onSaveAndLeave: () => {
            saveAndLeaveCalls += 1;
            return Promise.resolve(false);
          },
        },
      });

      await act(async () => {
        void router.navigate({ to: "/daily" });
        await Promise.resolve();
      });
      await waitForCondition(() => lifecycleApi.blockerBlocked, {
        label: "navigation blocker activated",
      });

      await act(async () => {
        lifecycleApi.handleUnsavedSaveAndLeave();
        await Promise.resolve();
      });
      await waitForCondition(() => !lifecycleApi.leavingSavePending && !lifecycleApi.blockerBlocked, {
        label: "failed save-and-leave reset blocker",
      });
      expect(saveAndLeaveCalls).toBe(1);
      expect(router.state.location.pathname).toBe("/docs");

      // Clear blocker for Tauri navigation tests
      clearUnsavedNavigationBlocker();

      // B. `online` event flushes queued offline draft
      expect(createdTitles).toEqual([]);
      Object.defineProperty(window.navigator, "onLine", {
        configurable: true,
        value: true,
      });
      act(() => {
        window.dispatchEvent(new window.Event("online"));
      });
      await waitForCondition(() => createdTitles.length === 1, {
        label: "online event replayed offline queue",
      });
      expect(createdTitles).toEqual(["Queued While Offline"]);

      // C. Tauri `inkade://navigate` rejects protocol-relative `//evil.com` and allows `/daily`
      const navListener = tauriListeners.get("inkade://navigate")!;
      await act(async () => {
        navListener({ payload: "//evil.com" });
        navListener({ payload: "https://evil.com/phish" });
        await Promise.resolve();
      });
      expect(router.state.location.pathname).toBe("/docs");

      await act(async () => {
        navListener({ payload: "/daily" });
        await Promise.resolve();
      });
      await waitForCondition(() => router.state.location.pathname === "/daily", {
        label: "Tauri navigate allowed /daily",
      });
      expect(router.state.location.pathname).toBe("/daily");
    } finally {
      await handle.unmount();
    }
  });

  it("disables browser SSE /api/v1/events streaming when running inside the bundled mobile RPC bridge", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    window.scrollTo = () => {};
    window.__INKADE_MOBILE_SHELL__ = {
      version: 1,
      platform: "android",
      authMode: "token",
      token: "tok_mobile_bundled",
      nativeBridge: true,
      offlineShellOrigin: "https://appassets.androidplatform.net",
      serverOrigin: "http://192.168.1.10:3456",
    };

    const seenEventUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/events")) {
        seenEventUrls.push(url);
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    let lifecycleMounted = false;
    const router = createTestShellRouter("/docs", () => {
      lifecycleMounted = true;
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient: createTestQueryClient(),
    });

    try {
      await waitForCondition(() => lifecycleMounted, {
        label: "shell lifecycle mounted inside bundled mobile RPC bridge",
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
      });
      expect(seenEventUrls).toEqual([]);
    } finally {
      delete window.__INKADE_MOBILE_SHELL__;
      await handle.unmount();
    }
  });
});
