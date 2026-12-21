import { afterEach, describe, expect, test } from "bun:test";
import { asSavedViewId, asWorkspaceId, SYNC_WIRE_PROTOCOL_VERSION, type SavedView, type SyncPullResponse, type SyncPushResponse } from "@inkade/core";
import { PROTOCOL_LITE_MANIFEST_HASH } from "@inkade/core/protocol-lite";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { FIXED_TEST_ISO, jsonResponse, waitForCondition } from "../../test-helpers.ts";
import { InkadeSdkProvider } from "../provider.tsx";
import { useInkadeSavedViews } from "../queries/workspace.ts";
import {
  isRealtimeReplicaFresh,
  SyncEngineProvider,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "../sync-provider.tsx";
import { useInkadeMutation } from "./mutation-helpers.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): { remove(): void };
  };
  close(): void;
}
type JsdomCtor = new (html: string, options: { url: string }) => { readonly window: JsdomWindowLike };

const webRequire = createRequire(resolve(import.meta.dir, "../../../../../apps/web/package.json"));
const { JSDOM } = webRequire("jsdom") as { readonly JSDOM: JsdomCtor };
const { createRoot } = webRequire("react-dom/client") as { readonly createRoot: CreateRootFn };

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function mountInDom(element: React.ReactElement): { unmount(): Promise<void> } {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.window.document;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });

  return {
    async unmount() {
      act(() => {
        root.unmount();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));
      });
      container.remove();
      dom.window.close();
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    },
  };
}

function makeSavedView(id: string, name: string): SavedView {
  return {
    id: asSavedViewId(id),
    workspaceId: asWorkspaceId("ws_default"),
    targetEntityType: "task",
    name,
    filter: { target: "tasks" },
    displayMode: "table",
    groupByField: null,
    visibleColumns: null,
    columnWidths: null,
    sortRules: null,
    sortOrder: 0,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
  };
}

function createHeldPullTransport(pullPromise: Promise<void>): SyncTransport {
  return {
    pull: async (): Promise<SyncPullResponse> => {
      await pullPromise;
      return {
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        serverInstanceId: "srv_mut_1",
        syncEpoch: "epoch_1",
        serverCurrentSeq: 2,
        scopeHash: "scope_1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 2,
        workspaceSchemaVersion: 1,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      };
    },
    push: (): Promise<SyncPushResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        serverInstanceId: "srv_mut_1",
        syncEpoch: "epoch_1",
        serverCurrentSeq: 2,
        results: [],
        workspaceSchemaVersion: 1,
      }),
    checksums: () =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        serverInstanceId: "srv_mut_1",
        syncEpoch: "epoch_1",
        serverCurrentSeq: 2,
        scopeHash: "scope_1",
        stale: false,
        workspaceSchemaVersion: 1,
        buckets: [],
      }),
    uploadBlobChunk: () => Promise.reject(new Error("unused")),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
  };
}

describe("useInkadeMutation online catchup & invalidation ordering", () => {
  test("arms catchup barrier before invalidating so Replica-First queries immediately fetch authoritative HTTP state", async () => {
    const ns = "ns_mut_catchup_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    await replicaStore.applyEntriesMonotonic([], [], {
      syncEpoch: "epoch_1",
      lastSeq: 1,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
    });

    let releasePull!: () => void;
    const pullGate = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createHeldPullTransport(pullGate),
    });
    await engine.start();
    cleanups.push(async () => {
      releasePull();
      await engine.stop();
    });

    const serverViews: SavedView[] = [];
    let listHttpCalls = 0;
    const client = createInkadeClient({
      baseUrl: "https://inkade.test",
      fetch: (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/saved-views") && (init?.method ?? "GET") === "POST") {
          const created = makeSavedView("viw_new_1", "Fresh View");
          serverViews.push(created);
          return Promise.resolve(jsonResponse({ savedView: created }, 201));
        }
        if (url.includes("/api/v1/saved-views")) {
          listHttpCalls += 1;
          return Promise.resolve(jsonResponse({ savedViews: [...serverViews] }));
        }
        return Promise.resolve(jsonResponse({}, 404));
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: 15_000 } },
    });
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };
    const order: string[] = [];
    let triggerCreate!: () => Promise<SavedView>;
    let observedNames: string[] = [];

    function Probe(): null {
      ctxRef.current = useOptionalSyncEngine();
      const viewsQ = useInkadeSavedViews();
      observedNames = (viewsQ.data ?? []).map((v) => v.name);
      const createMut = useInkadeMutation<SavedView, string>(
        {
          mutationFn: (c, name) => c.savedViews.create({ name, targetEntityType: "task", filter: {} }),
          onSuccessInvalidate: ({ queryClient: qc }) => {
            order.push("invalidate");
            return inkadeInvalidations.savedViewChanged(qc);
          },
        },
        {
          onSuccess: () => {
            order.push("callerOnSuccess");
          },
        },
      );
      triggerCreate = () => createMut.mutateAsync("Fresh View");
      return null;
    }

    const mount = mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => mount.unmount());

    const syncCtx = await waitForCondition(() => ctxRef.current, { label: "syncCtx ready" });
    act(() => {
      syncCtx.realtimeFreshness?.setRealtimeConnected(true);
    });
    await waitForCondition(() => isRealtimeReplicaFresh(syncCtx) === true, { label: "fresh replica" });
    expect(observedNames).toEqual([]);
    const listCallsBefore = listHttpCalls;

    await act(async () => {
      await triggerCreate();
    });

    expect(order).toEqual(["invalidate", "callerOnSuccess"]);
    expect(isRealtimeReplicaFresh(syncCtx)).toBe(false);
    expect(listHttpCalls).toBeGreaterThan(listCallsBefore);
    await waitForCondition(() => observedNames.includes("Fresh View"), {
      label: "saved view immediately visible from authoritative HTTP response",
    });
  });

  test("honors invalidateOrder: afterOnSuccess and skips catchup poke when engine is offline", async () => {
    const ns = "ns_mut_after_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: false,
      transport: createHeldPullTransport(Promise.resolve()),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    const client = createInkadeClient({
      baseUrl: "https://inkade.test",
      fetch: () => Promise.resolve(jsonResponse({ ok: true })),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const events: string[] = [];
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };
    let runAfter!: () => Promise<string>;
    let runPlain!: () => Promise<string>;

    function Probe(): null {
      ctxRef.current = useOptionalSyncEngine();
      const afterMut = useInkadeMutation<string, void>(
        {
          mutationFn: () => Promise.resolve("done"),
          invalidateOrder: "afterOnSuccess",
          onSuccessInvalidate: () => {
            events.push("invalidate");
            return Promise.resolve();
          },
        },
        {
          onSuccess: () => {
            events.push("caller");
          },
        },
      );
      const plainMut = useInkadeMutation<string, void>({
        mutationFn: () => Promise.resolve("plain"),
      });
      runAfter = () => afterMut.mutateAsync();
      runPlain = () => plainMut.mutateAsync();
      return null;
    }

    const mount = mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => mount.unmount());

    const syncCtx = await waitForCondition(() => ctxRef.current, { label: "offline syncCtx" });
    await act(async () => {
      await runAfter();
      await runPlain();
    });
    expect(events).toEqual(["caller", "invalidate"]);
    expect(syncCtx.realtimeFreshness?.getSnapshot().pendingCatchupPull).toBe(false);
  });
});
