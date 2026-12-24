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
import { resolveNewDocWorkspaceScope } from "../../features/shell/new-doc-draft.ts";
import { enqueueOfflineCreateDocumentDraft } from "../../features/shell/new-doc-offline-queue.ts";
import {
  clearUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
} from "../../features/shell/workspace-shell-store.ts";
import {
  isRealtimeReplicaFresh,
  SyncEngineProvider,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "@inkade/client-runtime";
import type { SyncEngine, SyncEngineState } from "@inkade/sync-engine";
import type { EmbedConfig } from "../../lib/embed-config.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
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
  const origInternalsDesc = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
  const origScrollToDesc = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");

  afterEach(() => {
    clearUnsavedNavigationBlocker();
    sessionConnectivityStore.resetForTests();
    if (origInternalsDesc) {
      Object.defineProperty(globalThis, "__TAURI_INTERNALS__", origInternalsDesc);
    } else {
      delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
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
    const docDetailRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => <div data-page="doc-detail">Doc</div>,
    });
    const routeTree = rootRoute.addChildren([docsRoute, dailyRoute, docDetailRoute]);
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

    // 1. Register a fake Tauri v2 internals bridge (`withGlobalTauri: false`) before mount
    const tauriCallbacks = new Map<number, (eventData: unknown) => void>();
    const tauriHandlerIdByEvent = new Map<string, number>();
    let nextCallbackId = 100;
    let nextEventId = 1;
    Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
      configurable: true,
      writable: true,
      value: {
        invoke: (cmd: string, args?: Record<string, unknown>) => {
          if (cmd === "plugin:event|listen") {
            const event = typeof args?.["event"] === "string" ? args["event"] : "";
            const handler = typeof args?.["handler"] === "number" ? args["handler"] : -1;
            tauriHandlerIdByEvent.set(event, handler);
            return Promise.resolve((nextEventId += 1));
          }
          if (cmd === "take_pending_deep_links") return Promise.resolve([]);
          return Promise.resolve(null);
        },
        transformCallback: (cb: (eventData: unknown) => void) => {
          const id = nextCallbackId;
          nextCallbackId += 1;
          tauriCallbacks.set(id, cb);
          return id;
        },
        unregisterCallback: (id: number) => {
          tauriCallbacks.delete(id);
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
    harness.window.localStorage.setItem("inkade:auth-token", "tok_test_offline_draft");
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
    const drainedTitles: string[] = [];
    const mockDrainEngine = {
      enqueueMutationWithProjection: (input: {
        readonly op: { readonly op: string; readonly payload?: { readonly title?: string } };
      }) => {
        if (input.op.op === "object.upsert" && input.op.payload?.title) {
          drainedTitles.push(input.op.payload.title);
        }
        return Promise.resolve({ record: { mutationId: "mut_shell_1" }, appliedEntities: [], deletedEntities: [] });
      },
      getState: () => ({ online: true }),
      subscribe: () => () => undefined,
    } as unknown as SyncEngine;
    const handle = await renderWithApp(
      <SyncEngineProvider engine={mockDrainEngine} outboxStore={null} replicaStore={null}>
        <RouterProvider router={router} />
      </SyncEngineProvider>,
      {
        container: harness.container,
        client,
        queryClient,
      },
    );

    try {
      await waitForCondition(
        () => Boolean(lifecycleApi) && tauriHandlerIdByEvent.has("inkade://navigate"),
        { label: "shell lifecycle and Tauri listeners mounted" },
      );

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

      // B. Crash snapshot drains directly into SyncEngine outbox without HTTP documents.create replay
      await waitForCondition(() => drainedTitles.length === 1, {
        label: "crash snapshot drained into SyncEngine outbox",
      });
      expect(drainedTitles).toEqual(["Queued While Offline"]);
      expect(createdTitles).toEqual([]);

      // C. Tauri `inkade://navigate` rejects protocol-relative `//evil.com` and allows `/daily`
      const navHandlerId = tauriHandlerIdByEvent.get("inkade://navigate")!;
      const emitNav = (payload: unknown) => {
        tauriCallbacks.get(navHandlerId)?.({ event: "inkade://navigate", id: 1, payload });
      };
      await act(async () => {
        emitNav("//evil.com");
        emitNav("https://evil.com/phish");
        await Promise.resolve();
      });
      expect(router.state.location.pathname).toBe("/docs");

      await act(async () => {
        emitNav("/daily");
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

  it("subscribes through Tauri v2 internals-only globals and drains cold-start deep links once", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    window.scrollTo = () => {};

    const prevTauri = Object.getOwnPropertyDescriptor(globalThis, "__TAURI__");
    const prevInternals = Object.getOwnPropertyDescriptor(globalThis, "__TAURI_INTERNALS__");
    const invokes: Array<{ cmd: string; args?: Record<string, unknown> | undefined }> = [];
    const callbacks = new Map<number, (eventData: unknown) => void>();
    const handlerIdByEvent = new Map<string, number>();
    const coldStartQueue = ["inkade://doc/doc_cold_start"];
    let nextCallbackId = 900;
    let nextEventId = 5;

    const createClient = () =>
      createTestInkadeClient((input) => {
        const url =
          typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        if (url.includes("/api/v1/events")) {
          return Promise.resolve(
            new Response(new ReadableStream(), {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      });

    try {
      // Tauri v2 default without `withGlobalTauri`: only `__TAURI_INTERNALS__` is injected.
      delete (globalThis as Record<string, unknown>).__TAURI__;
      Object.defineProperty(globalThis, "__TAURI_INTERNALS__", {
        configurable: true,
        writable: true,
        value: {
          invoke: (cmd: string, args?: Record<string, unknown>) => {
            invokes.push({ cmd, args });
            if (cmd === "plugin:event|listen") {
              const listenArgs = args as
                | { readonly event?: unknown; readonly handler?: unknown }
                | undefined;
              const event = typeof listenArgs?.event === "string" ? listenArgs.event : "";
              const handler = typeof listenArgs?.handler === "number" ? listenArgs.handler : -1;
              handlerIdByEvent.set(event, handler);
              return Promise.resolve((nextEventId += 1));
            }
            if (cmd === "take_pending_deep_links") return Promise.resolve([...coldStartQueue]);
            return Promise.resolve(null);
          },
          transformCallback: (cb: (eventData: unknown) => void) => {
            const id = nextCallbackId;
            nextCallbackId += 1;
            callbacks.set(id, cb);
            return id;
          },
          unregisterCallback: (id: number) => {
            callbacks.delete(id);
          },
        },
      });

      let lifecycleApi!: ReturnType<typeof useAppShellLifecycle>;
      const router = createTestShellRouter("/docs", (api) => {
        lifecycleApi = api;
      });
      const handle = await renderWithApp(<RouterProvider router={router} />, {
        container: harness.container,
        client: createClient(),
        queryClient: createTestQueryClient(),
      });

      try {
        await waitForCondition(() => Boolean(lifecycleApi), {
          label: "shell lifecycle mounted under Tauri v2 internals-only globals",
        });

        const listenCalls = invokes.filter((call) => call.cmd === "plugin:event|listen");
        await waitForCondition(() => listenCalls.length >= 2, {
          label: "both deep-link listeners subscribed via plugin:event|listen",
        });
        const listenedEvents = listenCalls.map((call) => (call.args as { readonly event: string }).event);
        expect(listenedEvents).toContain("inkade://navigate");
        expect(listenedEvents).toContain("inkade://deep-link");
        for (const call of listenCalls) {
          expect((call.args as { readonly target: unknown }).target).toEqual({ kind: "Any" });
          expect(typeof (call.args as { readonly handler: unknown }).handler).toBe("number");
        }

        // Cold-start deep links queued by the Rust shell navigate once the listeners are live.
        await waitForCondition(() => router.state.location.pathname === "/docs/doc_cold_start", {
          label: "cold-start deep link drained into the router",
        });
        const drainCalls = invokes.filter((call) => call.cmd === "take_pending_deep_links");
        expect(drainCalls).toHaveLength(1);

        // A live emit on the internals-subscribed channel still navigates.
        clearUnsavedNavigationBlocker();
        const navigateHandlerId = handlerIdByEvent.get("inkade://navigate");
        expect(navigateHandlerId).toBeDefined();
        await act(async () => {
          callbacks.get(navigateHandlerId!)?.({
            event: "inkade://navigate",
            id: 99,
            payload: "/daily",
          });
          await Promise.resolve();
        });
        await waitForCondition(() => router.state.location.pathname === "/daily", {
          label: "live internals event navigated to /daily",
        });
      } finally {
        await handle.unmount();
      }
    } finally {
      if (prevTauri) Object.defineProperty(globalThis, "__TAURI__", prevTauri);
      else delete (globalThis as Record<string, unknown>).__TAURI__;
      if (prevInternals) Object.defineProperty(globalThis, "__TAURI_INTERNALS__", prevInternals);
      else delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
    }
  });

  it("syncs SSE realtime state into sessionConnectivityStore, pauses on syncAuthAction, and reconnects after relogin", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs", locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    window.scrollTo = () => {};
    let sseOpenAttempts = 0;
    let sseMode: "fatal_403" | "open" = "fatal_403";

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/events")) {
        sseOpenAttempts += 1;
        if (sseMode === "fatal_403") {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "403" } }), {
              status: 403,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(new ReadableStream(), {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    let lifecycleApi!: ReturnType<typeof useAppShellLifecycle>;
    const router = createTestShellRouter("/docs", (api) => {
      lifecycleApi = api;
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient: createTestQueryClient(),
    });

    try {
      await waitForCondition(
        () =>
          Boolean(lifecycleApi) &&
          lifecycleApi.realtime.state === "fatal" &&
          sessionConnectivityStore.getState().realtimeState === "fatal",
        { label: "fatal SSE state synced into sessionConnectivityStore" },
      );
      expect(sessionConnectivityStore.getState().phase).toBe("auth_expired");
      const attemptsBeforeRelogin = sseOpenAttempts;

      // Relogin clears fatal -> connecting, triggering SSE to reopen cleanly
      sseMode = "open";
      act(() => {
        sessionConnectivityStore.resetAfterRelogin();
      });
      await waitForCondition(
        () =>
          sseOpenAttempts > attemptsBeforeRelogin &&
          sessionConnectivityStore.getState().realtimeState === "connected",
        { label: "SSE reconnected cleanly after resetAfterRelogin()" },
      );
      expect(sessionConnectivityStore.getState().phase).toBe("online");
    } finally {
      await handle.unmount();
    }
  });

  it("sets pendingCatchupPull and invokes triggerPoke on SSE reconnect after drop until pull settles", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/docs" });
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {},
    });
    window.scrollTo = () => {};

    let sseMode: "open" | "drop_500" = "open";
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/v1/events")) {
        if (sseMode === "drop_500") {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "UPSTREAM", message: "500" } }), {
              status: 500,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(new ReadableStream(), {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const listeners = new Set<(state: SyncEngineState) => void>();
    let engineState: SyncEngineState = {
      phase: "idle",
      online: true,
      isLeader: true,
      namespace: "ns_web_shell",
      clientId: "cli_web_shell",
      serverInstanceId: "srv_1",
      syncEpoch: "ep_1",
      lastSeq: 1,
      bootstrapComplete: true,
      pendingCount: 0,
      inFlightCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      pendingBlobCount: 0,
      mergeReviewCount: 0,
      lastSyncAt: "2026-12-01T00:00:00.000Z",
      lastError: null,
      quotaDegradedLevel: 0,
      droppedLegacyMutationsCount: 0,
      protocolMismatchBlocked: false,
    };
    let pokeCount = 0;
    const fakeEngine = {
      getState: () => engineState,
      subscribe: (listener: (state: SyncEngineState) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      triggerPoke: () => {
        pokeCount += 1;
        engineState = { ...engineState, phase: "syncing" };
        for (const l of listeners) l(engineState);
      },
    } as unknown as SyncEngine;

    const emitIdleSettled = () => {
      engineState = {
        ...engineState,
        phase: "idle",
        lastSeq: engineState.lastSeq + 1,
        lastSyncAt: "2026-12-01T00:00:01.000Z",
      };
      for (const l of listeners) l(engineState);
    };

    const fakeReplicaStore = {
      namespace: "ns_web_shell",
      getMeta: () => Promise.resolve(null),
      putMeta: () => Promise.resolve(),
      getEntity: () => Promise.resolve(null),
      listEntities: () => Promise.resolve([]),
      applyEntriesMonotonic: () => Promise.resolve({ appliedCount: 0, skippedStaleCount: 0, appliedEntities: [], deletedEntities: [] }),
      deleteEntity: () => Promise.resolve(),
      deleteByRoot: () => Promise.resolve(0),
      computeLocalBucketChecksums: () => Promise.resolve([]),
      listEntitiesForChecksumBucket: () => Promise.resolve([]),
      applyResolvedServerEntity: () => Promise.resolve(),
      clearAll: () => Promise.resolve(),
      selfHealReset: () => Promise.resolve(),
    };

    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };
    let lifecycleApi!: ReturnType<typeof useAppShellLifecycle>;
    function ShellWithProbe() {
      ctxRef.current = useOptionalSyncEngine();
      lifecycleApi = useAppShellLifecycle(DEFAULT_EMBED_CONFIG);
      return <Outlet />;
    }
    const rootRoute = createRootRoute({ component: ShellWithProbe });
    const docsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs",
      component: () => <div data-page="docs">Docs</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([docsRoute]),
      history: createMemoryHistory({ initialEntries: ["/docs"] }),
    });

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <SyncEngineProvider engine={fakeEngine} replicaStore={fakeReplicaStore as never} queryClient={queryClient}>
        <RouterProvider router={router} />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () => lifecycleApi?.realtime.state === "connected" && isRealtimeReplicaFresh(ctxRef.current),
        { label: "initial connected & fresh" },
      );

      // Simulate manual reconnect restart (`retryRealtime`) while upstream momentarily drops, then recovers.
      sseMode = "drop_500";
      act(() => {
        lifecycleApi.retryRealtime();
      });
      await waitForCondition(
        () => Boolean(ctxRef.current) && !isRealtimeReplicaFresh(ctxRef.current),
        { label: "dropped SSE clears freshness" },
      );

      sseMode = "open";
      await waitForCondition(
        () => lifecycleApi.realtime.state === "connected" && pokeCount >= 1,
        { label: "reconnected SSE triggered catchup poke" },
      );
      expect(ctxRef.current?.realtimeFreshness?.getSnapshot().pendingCatchupPull).toBe(true);
      expect(isRealtimeReplicaFresh(ctxRef.current)).toBe(false);

      emitIdleSettled();
      await waitForCondition(() => isRealtimeReplicaFresh(ctxRef.current) === true, {
        label: "isRealtimeReplicaFresh true after catchup settled",
      });
    } finally {
      await handle.unmount();
    }
  });
});
