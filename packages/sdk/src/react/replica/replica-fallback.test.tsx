import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityTagId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentRecord,
  type EntityTagRecord,
  type SyncPullResponse,
  type SyncPushResponse,
  type TaskRecord,
} from "@inkade/core";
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
import React, { act, useEffect, useState } from "react";
import { createInkadeClient } from "../../client.ts";
import { InkadeApiError, isInkadeApiError } from "../../errors.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestTask,
  waitForCondition,
} from "../../test-helpers.ts";
import { InkadeSdkProvider } from "../provider.tsx";
import {
  useInkadeBacklinks,
  useInkadeCalendarEvents,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeEntityTags,
  useInkadeRelatedDocuments,
  useInkadeRevisions,
  useInkadeTasks,
  useInkadeWorkspaceSummary,
} from "../queries/index.ts";
import {
  isRealtimeReplicaFresh,
  SyncEngineProvider,
  useOptionalSyncEngine,
  type SyncEngineContextValue,
} from "../sync-provider.tsx";
import {
  DEFAULT_REPLICA_FALLBACK_STALE_TIME,
  executeReplicaFirstQuery,
  isOfflineOrNetworkFailure,
  resolveReplicaFirstStaleTime,
  usePrimeQueryFromReplica,
  useRealtimeReplicaFresh,
} from "./replica-fallback.ts";
import { hydrateQueryClientFromReplica } from "./replica-hydrate.ts";
import { readReplicaDocument } from "./replica-readers.ts";
import { isReplicaFirstSyncedEntity } from "./synced-entity-registry.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomElementLike {
  remove(): void;
}
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): JsdomElementLike;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const cleanups: Array<() => Promise<void> | void> = [];
const activeClients: QueryClient[] = [];
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

function mountInDom(element: React.ReactNode): { readonly unmount: () => void } {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: DEFAULT_REPLICA_FALLBACK_STALE_TIME },
      mutations: { retry: false },
    },
  });
  activeClients.push(qc);
  return qc;
}

function createMockTransport(overrides: Partial<SyncTransport> = {}): SyncTransport {
  return {
    whoami: () =>
      Promise.resolve({
        workspaceId: asWorkspaceId("ws_rf_test"),
        actorKey: "human:usr_1",
        serverInstanceId: "srv_test_1",
      }),
    pull: (): Promise<SyncPullResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        serverInstanceId: "srv_test_1",
        syncEpoch: "epoch_1",
        serverCurrentSeq: 1,
        scopeHash: "scope_1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 1,
        workspaceSchemaVersion: 1,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      }),
    push: (): Promise<SyncPushResponse> =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
        syncEpoch: "epoch_1",
        serverCurrentSeq: 1,
        results: [],
        workspaceSchemaVersion: 1,
      }),
    checksums: () =>
      Promise.resolve({
        syncEpoch: "epoch_1",
        serverCurrentSeq: 1,
        stale: false,
        buckets: [],
      }),
    uploadBlobChunk: (sha256, index, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex: index,
        totalChunks,
        receivedChunks: totalChunks,
        complete: true,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
    ...overrides,
  };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  while (activeClients.length > 0) activeClients.pop()?.clear();
  if (activeDom) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    activeDom.window.close();
    activeDom = null;
  }
  for (const key of DOM_KEYS) {
    const prev = savedDescriptors.get(key);
    if (prev) Object.defineProperty(globalThis, key, prev);
    else Reflect.deleteProperty(globalThis, key);
  }
  savedDescriptors.clear();
});

describe("Task 3.1: Replica-First online primary reads & dynamic Infinity staleTime", () => {
  test("steady-state isRealtimeReplicaFresh serves core synced entities from SQLite with 0 HTTP requests and penetrates on local miss or forceRemote", async () => {
    const ns = "ns_rf_steady_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const doc1 = makeTestDocument({ id: asDocumentId("doc_rf_1"), title: "Replica Doc 1", version: 2 });
    const missingDocId = asDocumentId("doc_rf_missing");
    const task1 = makeTestTask({ id: asTaskId("tsk_rf_1"), title: "Replica Task 1" });

    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${doc1.id}`,
          entityType: "document",
          entityId: doc1.id,
          spaceId: doc1.spaceId,
          scopeRootType: "document",
          scopeRootId: doc1.id,
          syncSeq: 10,
          version: doc1.version,
          updatedAt: doc1.updatedAt,
          data: doc1,
        },
        {
          key: `task:${task1.id}`,
          entityType: "task",
          entityId: task1.id,
          spaceId: task1.spaceId,
          scopeRootType: "task",
          scopeRootId: task1.id,
          syncSeq: 11,
          version: task1.version,
          updatedAt: task1.updatedAt,
          data: task1,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 11, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    const httpRequests: string[] = [];
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4390",
      fetch: (input: string | URL | Request) => {
        const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        httpRequests.push(rawUrl);
        if (rawUrl.includes(`/documents/${missingDocId}`)) {
          return Promise.resolve(
            jsonResponse({ document: makeTestDocument({ id: missingDocId, title: "Remote Only Doc", version: 1 }) }),
          );
        }
        return Promise.resolve(jsonResponse({ unexpected: true }, 500));
      },
    });

    const queryClient = makeQueryClient();
    const observed: {
      docs?: readonly { readonly id: string; readonly title: string }[] | undefined;
      doc?: DocumentRecord | undefined;
      missingDoc?: DocumentRecord | undefined;
      tasks?: readonly TaskRecord[] | undefined;
      syncCtx?: SyncEngineContextValue | null | undefined;
    } = {};

    function SyncRegistrar(): null {
      observed.syncCtx = useOptionalSyncEngine();
      return null;
    }

    function Probe({ showMissing }: { readonly showMissing: boolean }): null {
      const docsQ = useInkadeDocuments();
      const docQ = useInkadeDocument(doc1.id);
      const missingQ = useInkadeDocument(showMissing ? missingDocId : undefined);
      const tasksQ = useInkadeTasks();
      useEffect(() => {
        if (docsQ.data) observed.docs = docsQ.data;
        if (docQ.data) observed.doc = docQ.data;
        if (missingQ.data) observed.missingDoc = missingQ.data;
        if (tasksQ.data) observed.tasks = tasksQ.data;
      }, [docsQ.data, docQ.data, missingQ.data, tasksQ.data]);
      return null;
    }

    let setActiveProbe!: (active: boolean) => void;
    function Harness(): React.ReactNode {
      const [probeActive, setProbe] = useState(false);
      setActiveProbe = setProbe;
      return (
        <QueryClientProvider client={queryClient}>
          <InkadeSdkProvider client={client} queryClient={queryClient}>
            <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
              <SyncRegistrar />
              {probeActive ? <Probe showMissing={true} /> : null}
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    }

    const mount = mountInDom(<Harness />);
    cleanups.push(() => mount.unmount());

    const ctx = await waitForCondition(() => observed.syncCtx, { label: "syncCtx mounted" });
    act(() => {
      ctx.realtimeFreshness?.setRealtimeConnected(true);
    });
    expect(isRealtimeReplicaFresh(ctx)).toBe(true);
    expect(resolveReplicaFirstStaleTime(ctx, "document")).toBe(Number.POSITIVE_INFINITY);
    expect(resolveReplicaFirstStaleTime(ctx, "task")).toBe(Number.POSITIVE_INFINITY);

    httpRequests.length = 0;

    // Mount query observers only after realtime freshness is true.
    act(() => {
      setActiveProbe(true);
    });

    await waitForCondition(
      () =>
        observed.docs?.some((d) => d.id === doc1.id) &&
        observed.doc?.title === "Replica Doc 1" &&
        observed.missingDoc?.title === "Remote Only Doc" &&
        observed.tasks?.some((t) => t.id === task1.id),
      { label: "core entities loaded from replica + local miss penetrated" },
    );

    // Zero HTTP requests for docs list, doc1 detail, and tasks list; ONLY missingDoc penetrated!
    expect(httpRequests).toEqual([`http://127.0.0.1:4390/api/v1/documents/${missingDocId}`]);

    // Calling executeReplicaFirstQuery again for doc1 hits SQLite (0 HTTP), while forceRemote hits HTTP.
    const forcedResult = await executeReplicaFirstQuery({
      syncCtx: ctx,
      entityType: "document",
      forceRemote: false,
      fetchRemote: () => {
        httpRequests.push("unexpected-remote");
        return Promise.resolve(doc1);
      },
      readReplica: (store) => readReplicaDocument(store, doc1.id),
    });
    expect(forcedResult.title).toBe("Replica Doc 1");
    expect(httpRequests.includes("unexpected-remote")).toBe(false);

    let forceRemoteHits = 0;
    await executeReplicaFirstQuery({
      syncCtx: ctx,
      entityType: "document",
      forceRemote: true,
      fetchRemote: () => {
        forceRemoteHits += 1;
        return Promise.resolve(makeTestDocument({ id: doc1.id, title: "Forced Server Doc" }));
      },
      readReplica: (store) => readReplicaDocument(store, doc1.id),
    });
    expect(forceRemoteHits).toBe(1);
  });

  test("inactive route marked stale by Delta refetchType='none' reads latest SQLite replica on remount with 0 HTTP", async () => {
    const ns = "ns_rf_inactive_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const docId = asDocumentId("doc_inactive_1");
    const docV1 = makeTestDocument({ id: docId, title: "Draft v1", version: 1 });
    const docV2 = makeTestDocument({
      id: docId,
      title: "Delta Updated v2",
      version: 2,
      updatedAt: "2026-12-02T00:00:00.000Z",
    });

    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: docV1.spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 1,
          version: 1,
          updatedAt: docV1.updatedAt,
          data: docV1,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    let httpCalls = 0;
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4391",
      fetch: () => {
        httpCalls += 1;
        return Promise.resolve(jsonResponse([]));
      },
    });
    const queryClient = makeQueryClient();

    let latestTitles: string[] = [];
    function LibraryView({ showRoute }: { readonly showRoute: boolean }): React.ReactNode {
      return showRoute ? <LibraryRoute /> : null;
    }
    function LibraryRoute(): null {
      const ctx = useOptionalSyncEngine();
      useEffect(() => {
        ctx?.realtimeFreshness?.setRealtimeConnected(true);
      }, [ctx]);
      const docsQ = useInkadeDocuments();
      if (docsQ.data) {
        latestTitles = docsQ.data.map((d) => d.title);
      }
      return null;
    }

    let setShowRoute!: (visible: boolean) => void;
    function AppShell(): React.ReactNode {
      const [showRoute, setShow] = useState(true);
      setShowRoute = setShow;
      return (
        <QueryClientProvider client={queryClient}>
          <InkadeSdkProvider client={client} queryClient={queryClient}>
            <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
              <LibraryView showRoute={showRoute} />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    }

    const mount = mountInDom(<AppShell />);
    cleanups.push(() => mount.unmount());

    await waitForCondition(() => latestTitles.includes("Draft v1"), {
      label: "initial mounted route rendered v1 from replica",
    });

    // Simulate HTTP count reset + navigate away so `inkadeQueryKeys.documents({})` becomes inactive.
    httpCalls = 0;
    act(() => {
      setShowRoute(false);
    });
    expect(queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.documents({}) })?.getObserversCount()).toBe(0);

    // Apply W2 delta to SQLite replica and trigger delta hydration (`refetchType: "none"` marks inactive stale).
    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: docV2.spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 2,
          version: 2,
          updatedAt: docV2.updatedAt,
          data: docV2,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 2, bootstrapComplete: true, bootstrapPhase: "ready" },
    );
    await hydrateQueryClientFromReplica(queryClient, replicaStore, {
      delta: { upserts: [{ entityType: "document", entityId: docId }] },
    });

    const cachedQuery = queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.documents({}) });
    expect(cachedQuery?.isStale()).toBe(true);
    expect(httpCalls).toBe(0);

    // Remount route: even with dynamic Infinity staleTime, the invalidated inactive cache immediately
    // re-executes queryFn -> reads SQLite v2 in 1-3ms -> 0 HTTP requests!
    act(() => {
      setShowRoute(true);
    });
    await waitForCondition(() => latestTitles.includes("Delta Updated v2"), {
      label: "remounted route immediately served latest replica v2",
    });
    expect(latestTitles).toEqual(["Delta Updated v2"]);
    expect(httpCalls).toBe(0);
  });

  test("pendingCatchupPull === true during SSE reconnect or mobile resume forces remote verification instead of stale local replica", async () => {
    const ns = "ns_rf_catchup_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const docId = asDocumentId("doc_catchup_1");
    const staleLocal = makeTestDocument({ id: docId, title: "Lagging Local Copy", version: 1 });
    const freshRemote = makeTestDocument({ id: docId, title: "Authoritative Server Copy", version: 5 });

    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: staleLocal.spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 1,
          version: 1,
          updatedAt: staleLocal.updatedAt,
          data: staleLocal,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    let pullHold!: () => void;
    const pullBlockedPromise = new Promise<void>((resolve) => {
      pullHold = resolve;
    });
    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport({
        pull: async () => {
          await pullBlockedPromise;
          return {
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_test_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: 5,
            scopeHash: "scope_1",
            entries: [],
            hasMore: false,
            nextCursor: null,
            appliedSeq: 5,
            workspaceSchemaVersion: 1,
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          };
        },
      }),
    });
    await engine.start();
    cleanups.push(async () => {
      pullHold();
      await engine.stop();
    });

    const queryClient = makeQueryClient();
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };
    const freshStates: boolean[] = [];

    function SyncReader(): null {
      const ctx = useOptionalSyncEngine();
      ctxRef.current = ctx;
      const isFresh = useRealtimeReplicaFresh(ctx);
      freshStates.push(isFresh);
      return null;
    }

    const mount = mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
          <SyncReader />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => mount.unmount());

    const syncCtx = await waitForCondition(() => ctxRef.current, { label: "syncCtx available" });
    act(() => {
      syncCtx.realtimeFreshness?.setRealtimeConnected(true);
    });
    await waitForCondition(() => isRealtimeReplicaFresh(syncCtx) === true, {
      label: "steady-state fresh became true",
    });
    expect(resolveReplicaFirstStaleTime(syncCtx, "document")).toBe(Number.POSITIVE_INFINITY);

    // Zero re-renders on unrelated pendingCount/lastSeq sync ticks when freshness stays true.
    const rendersAtSteady = freshStates.length;
    act(() => {
      engine.setOnline(true);
    });
    expect(freshStates.length).toBe(rendersAtSteady);

    // Trigger SSE reconnect / foreground resume catch-up pull -> pendingCatchupPull === true!
    act(() => {
      syncCtx.realtimeFreshness?.requestCatchupPull();
    });
    expect(isRealtimeReplicaFresh(syncCtx)).toBe(false);
    expect(resolveReplicaFirstStaleTime(syncCtx, "document")).toBe(DEFAULT_REPLICA_FALLBACK_STALE_TIME);

    let remoteHits = 0;
    const result = await executeReplicaFirstQuery({
      syncCtx,
      entityType: "document",
      fetchRemote: () => {
        remoteHits += 1;
        return Promise.resolve(freshRemote);
      },
      readReplica: (store) => readReplicaDocument(store, docId),
    });

    expect(remoteHits).toBe(1);
    expect(result.title).toBe("Authoritative Server Copy");
  });

  test("!bootstrapComplete usePrimeQueryFromReplica never locks initial remote fetch via staleTime Infinity", async () => {
    const ns = "ns_rf_preboot_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const docId = asDocumentId("doc_preboot_1");
    const staleCachedDoc = makeTestDocument({ id: docId, title: "Preboot Replica Old", version: 1 });
    const serverFreshDoc = makeTestDocument({ id: docId, title: "Authoritative Initial Remote", version: 3 });

    // Pre-existing replica row while bootstrapComplete is explicitly FALSE.
    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: staleCachedDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 0,
          version: 1,
          updatedAt: staleCachedDoc.updatedAt,
          data: staleCachedDoc,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 0, bootstrapComplete: false },
    );

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    let remoteGetCalls = 0;
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4392",
      fetch: (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes(`/documents/${docId}`)) {
          remoteGetCalls += 1;
          return Promise.resolve(jsonResponse({ document: serverFreshDoc }));
        }
        return Promise.resolve(jsonResponse({ documents: [], total: 0, hasMore: false }));
      },
    });
    const queryClient = makeQueryClient();
    const observed: {
      staleTime?: number | undefined;
      latestTitle?: string | undefined;
      seededViaHook?: boolean;
    } = {};

    function PrebootProbe(): null {
      const ctx = useOptionalSyncEngine();
      const fresh = useRealtimeReplicaFresh(ctx);
      observed.staleTime = resolveReplicaFirstStaleTime(fresh, "document");
      usePrimeQueryFromReplica({
        queryKey: inkadeQueryKeys.document(docId),
        enabled: true,
        syncCtx: ctx,
        readReplica: (store) => readReplicaDocument(store, docId),
      });
      const q = useInkadeDocument(docId);
      if (q.data) {
        observed.latestTitle = q.data.title;
      }
      return null;
    }

    const mount = mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
            <PrebootProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => mount.unmount());

    await waitForCondition(() => observed.latestTitle === "Authoritative Initial Remote", {
      label: "initial remote fetch completed despite preboot priming",
    });
    expect(observed.staleTime).toBe(DEFAULT_REPLICA_FALLBACK_STALE_TIME);
    expect(remoteGetCalls).toBeGreaterThanOrEqual(1);
    expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docId))?.title).toBe(
      "Authoritative Initial Remote",
    );
  });

  test("authoritative HTTP errors (401/403/404/409) strictly throw and never fall back to local replica", async () => {
    const ns = "ns_rf_http_errors";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const docId = asDocumentId("doc_err_1");
    const replicaDoc = makeTestDocument({ id: docId, title: "Restricted Doc", version: 2 });

    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: replicaDoc.spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 2,
          version: 2,
          updatedAt: replicaDoc.updatedAt,
          data: replicaDoc,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 2, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    const syncCtx = { engine, replicaStore, outboxStore };
    for (const [status, code] of [
      [401, "UNAUTHORIZED"],
      [403, "FORBIDDEN"],
      [404, "NOT_FOUND"],
      [409, "VERSION_CONFLICT"],
    ] as const) {
      expect(isOfflineOrNetworkFailure(new InkadeApiError(status, code, code), engine)).toBe(false);
      let caught: unknown = null;
      try {
        await executeReplicaFirstQuery({
          syncCtx,
          entityType: "document",
          forceRemote: true,
          fetchRemote: () => Promise.reject(new InkadeApiError(status, code, `Denied ${status}`)),
          readReplica: (store) => readReplicaDocument(store, docId),
        });
      } catch (err) {
        caught = err;
      }
      expect(isInkadeApiError(caught) && caught.status === status).toBe(true);
    }

    // Network error DOES fall back to replica when offline / transport fails.
    const recovered = await executeReplicaFirstQuery({
      syncCtx,
      entityType: "document",
      fetchRemote: () => Promise.reject(new TypeError("Failed to fetch")),
      readReplica: (store) => readReplicaDocument(store, docId),
    });
    expect(recovered.title).toBe("Restricted Doc");
  });

  test("derived and non-synced queries (workspaceSummary, revisions, backlinks, relatedDocuments, calendarEvents, audit) never enable Replica-First or Infinity staleTime", async () => {
    const ns = "ns_rf_derived_1";
    const replicaStore = new MemoryReplicaStore(ns);
    const outboxStore = new MemoryOutboxStore(ns);
    const docId = asDocumentId("doc_derived_1");
    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 1,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
          data: makeTestDocument({ id: docId, spaceId: asSpaceId("spc_1") }),
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 1, bootstrapComplete: true, bootstrapPhase: "ready" },
    );

    const engine = new SyncEngine({
      namespace: ns,
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await engine.start();
    cleanups.push(() => engine.stop());

    const calledEndpoints: string[] = [];
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4393",
      fetch: (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calledEndpoints.push(url);
        if (url.includes("/workspace/summary")) {
          return Promise.resolve(
            jsonResponse({
              counts: { all: 7, pinned: 0, unread: 0, trashed: 0 },
              byKind: {},
              byTag: [],
              recent: [],
            }),
          );
        }
        if (url.includes("/revisions")) {
          return Promise.resolve(jsonResponse({ revisions: [] }));
        }
        if (url.includes("/backlinks")) {
          return Promise.resolve(jsonResponse({ backlinks: [] }));
        }
        if (url.includes("/related")) {
          return Promise.resolve(jsonResponse({ related: [] }));
        }
        if (url.includes("/calendar-events")) {
          return Promise.resolve(jsonResponse({ events: [] }));
        }
        return Promise.resolve(jsonResponse([]));
      },
    });
    const queryClient = makeQueryClient();
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };

    function DerivedProbe(): null {
      const ctx = useOptionalSyncEngine();
      ctxRef.current = ctx;
      useEffect(() => {
        ctx?.realtimeFreshness?.setRealtimeConnected(true);
      }, [ctx]);
      useInkadeWorkspaceSummary();
      useInkadeRevisions(docId);
      useInkadeBacklinks(docId);
      useInkadeRelatedDocuments(docId);
      useInkadeCalendarEvents({ start: "2026-12-01", end: "2026-12-02" });
      return null;
    }

    const mount = mountInDom(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
            <DerivedProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => mount.unmount());

    const freshCtx = await waitForCondition(
      () => (ctxRef.current && isRealtimeReplicaFresh(ctxRef.current) ? ctxRef.current : null),
      { label: "fresh sync context established" },
    );

    // Registry & staleTime resolver must exclude all non-synced / derived types.
    for (const nonCore of [
      "workspace",
      "workspace_summary",
      "calendar_event",
      "revisions",
      "backlinks",
      "related_documents",
      "audit",
      "attachment_meta",
      "custom:unknown_type",
    ]) {
      expect(isReplicaFirstSyncedEntity(nonCore)).toBe(false);
      expect(resolveReplicaFirstStaleTime(freshCtx, nonCore)).toBe(DEFAULT_REPLICA_FALLBACK_STALE_TIME);
    }
    expect(isReplicaFirstSyncedEntity("document")).toBe(true);
    expect(resolveReplicaFirstStaleTime(freshCtx, "document")).toBe(Number.POSITIVE_INFINITY);

    await waitForCondition(
      () =>
        calledEndpoints.some((u) => u.includes("/workspace/summary")) &&
        calledEndpoints.some((u) => u.includes("/revisions")) &&
        calledEndpoints.some((u) => u.includes("/backlinks")) &&
        calledEndpoints.some((u) => u.includes("/related")) &&
        calledEndpoints.some((u) => u.includes("/calendar-events")),
      { label: "derived endpoints still hit remote even when realtime replica is fresh" },
    );

    const summaryQuery = queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.workspaceSummary() });
    expect((summaryQuery?.options as { staleTime?: number } | undefined)?.staleTime).toBe(
      DEFAULT_REPLICA_FALLBACK_STALE_TIME,
    );
  });

  test("offline -> online reconnect arms catchup barrier and marks non-bootstrap queries stale with zero immediate HTTP burst", async () => {
    const ns = "ns_rf_reconnect_1";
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
      transport: createMockTransport({
        pull: async () => {
          await pullGate;
          return {
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: PROTOCOL_LITE_MANIFEST_HASH,
            serverInstanceId: "srv_rec_1",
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
      }),
    });
    await engine.start();
    cleanups.push(async () => {
      releasePull();
      await engine.stop();
    });

    const queryClient = makeQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);
    queryClient.setQueryData(inkadeQueryKeys.bootstrap(), { workspaceId: "ws_default" });
    const ctxRef: { current: SyncEngineContextValue | null } = { current: null };

    function Reader(): null {
      ctxRef.current = useOptionalSyncEngine();
      return null;
    }

    const mount = mountInDom(
      <QueryClientProvider client={queryClient}>
        <SyncEngineProvider engine={engine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={queryClient}>
          <Reader />
        </SyncEngineProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => mount.unmount());

    const syncCtx = await waitForCondition(() => ctxRef.current, { label: "reconnect ctx" });
    act(() => {
      syncCtx.realtimeFreshness?.setRealtimeConnected(true);
    });
    expect(isRealtimeReplicaFresh(syncCtx)).toBe(true);
    expect(queryClient.getQueryState(inkadeQueryKeys.savedViews())?.isInvalidated).toBe(false);

    let sawOfflineEvent = false;
    const unsubProbe = engine.subscribe((s) => {
      if (!s.online) sawOfflineEvent = true;
    });
    cleanups.push(unsubProbe);

    act(() => {
      engine.setOnline(false);
    });
    await waitForCondition(() => sawOfflineEvent && !isRealtimeReplicaFresh(syncCtx), {
      label: "engine emitted offline state",
    });

    act(() => {
      engine.setOnline(true);
    });
    await waitForCondition(
      () => {
        const svState = queryClient.getQueryState(inkadeQueryKeys.savedViews());
        const isStale = svState?.isInvalidated === true || svState?.dataUpdatedAt === 0;
        return !isRealtimeReplicaFresh(syncCtx) && isStale;
      },
      { label: "reconnect armed catchup barrier and marked non-bootstrap queries stale" },
    );
    expect(queryClient.getQueryState(inkadeQueryKeys.bootstrap())?.isInvalidated).toBe(false);

    releasePull();
    await waitForCondition(() => isRealtimeReplicaFresh(syncCtx) === true, {
      label: "freshness restored after reconnect pull settles",
    });
  });

  test("useInkadeEntityTags reads Replica-First when fresh/offline (0 REST) and falls back to REST when unbootstrapped", async () => {
    const docId = asDocumentId("doc_tag_rf_1");
    const spaceId = asSpaceId("spc_tag_rf_1");
    const replicaTag: EntityTagRecord = {
      id: asEntityTagId("etg_rf_1"),
      workspaceId: asWorkspaceId("ws_rf_tags"),
      spaceId,
      entityType: "document",
      entityId: docId,
      tagKey: "replica-tag",
      createdAt: FIXED_TEST_ISO,
      deletedAt: null,
    };
    const remoteTag: EntityTagRecord = {
      ...replicaTag,
      id: asEntityTagId("etg_rf_remote"),
      tagKey: "remote-tag",
    };

    // 1. Fresh online replica hits SQLite with 0 REST requests.
    const nsFresh = "ns_rf_entity_tags_fresh";
    const freshStore = new MemoryReplicaStore(nsFresh);
    const freshOutbox = new MemoryOutboxStore(nsFresh);
    await freshStore.applyEntriesMonotonic(
      [
        {
          key: `entity_tag:${replicaTag.id}`,
          entityType: "entity_tag",
          entityId: replicaTag.id,
          spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 5,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
          data: replicaTag,
        },
      ],
      [],
      { syncEpoch: "epoch_1", lastSeq: 5, bootstrapComplete: true, bootstrapPhase: "ready" },
    );
    const freshEngine = new SyncEngine({
      namespace: nsFresh,
      replicaStore: freshStore,
      outboxStore: freshOutbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await freshEngine.start();
    cleanups.push(() => freshEngine.stop());

    let freshRestCalls = 0;
    const freshClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4395",
      fetch: () => {
        freshRestCalls += 1;
        return Promise.resolve(jsonResponse({ tags: [remoteTag] }));
      },
    });
    const freshQc = makeQueryClient();
    const observedFresh: { tags?: readonly EntityTagRecord[] | undefined; syncCtx?: SyncEngineContextValue | null } = {};
    function FreshTagProbe({ active }: { readonly active: boolean }): null {
      observedFresh.syncCtx = useOptionalSyncEngine();
      const q = useInkadeEntityTags(active ? "document" : undefined, active ? docId : undefined);
      useEffect(() => {
        if (q.data) observedFresh.tags = q.data;
      }, [q.data]);
      return null;
    }
    let setFreshActive!: (v: boolean) => void;
    function FreshHarness(): React.ReactNode {
      const [active, setActive] = useState(false);
      setFreshActive = setActive;
      return (
        <QueryClientProvider client={freshQc}>
          <InkadeSdkProvider client={freshClient} queryClient={freshQc}>
            <SyncEngineProvider engine={freshEngine} replicaStore={freshStore} outboxStore={freshOutbox} queryClient={freshQc}>
              <FreshTagProbe active={active} />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    }
    const freshMount = mountInDom(<FreshHarness />);
    cleanups.push(() => freshMount.unmount());
    const freshCtx = await waitForCondition(() => observedFresh.syncCtx, { label: "fresh tag syncCtx" });
    act(() => {
      freshCtx.realtimeFreshness?.setRealtimeConnected(true);
      setFreshActive(true);
    });
    await waitForCondition(() => observedFresh.tags?.map((t) => t.tagKey).includes("replica-tag"), {
      label: "fresh entity tags served from replica",
    });
    expect(freshRestCalls).toBe(0);

    // 2. Offline replica also serves entity tags with 0 REST requests.
    const nsOff = "ns_rf_entity_tags_offline";
    const offStore = new MemoryReplicaStore(nsOff);
    const offOutbox = new MemoryOutboxStore(nsOff);
    await offStore.applyEntriesMonotonic([
      {
        key: `entity_tag:${replicaTag.id}`,
        entityType: "entity_tag",
        entityId: replicaTag.id,
        spaceId,
        scopeRootType: "document",
        scopeRootId: docId,
        syncSeq: 1,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
        data: replicaTag,
      },
    ]);
    const offEngine = new SyncEngine({
      namespace: nsOff,
      replicaStore: offStore,
      outboxStore: offOutbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: false,
      transport: createMockTransport(),
    });
    await offEngine.start();
    cleanups.push(() => offEngine.stop());
    let offRestCalls = 0;
    const offClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4396",
      fetch: () => {
        offRestCalls += 1;
        return Promise.resolve(jsonResponse({ tags: [remoteTag] }));
      },
    });
    const offQc = makeQueryClient();
    const observedOff: { tags?: readonly EntityTagRecord[] | undefined } = {};
    function OffTagProbe(): null {
      const q = useInkadeEntityTags("document", docId);
      useEffect(() => {
        if (q.data) observedOff.tags = q.data;
      }, [q.data]);
      return null;
    }
    const offMount = mountInDom(
      <QueryClientProvider client={offQc}>
        <InkadeSdkProvider client={offClient} queryClient={offQc}>
          <SyncEngineProvider engine={offEngine} replicaStore={offStore} outboxStore={offOutbox} queryClient={offQc}>
            <OffTagProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => offMount.unmount());
    await waitForCondition(() => observedOff.tags?.map((t) => t.tagKey).includes("replica-tag"), {
      label: "offline entity tags served from replica",
    });
    expect(offRestCalls).toBe(0);

    // 3. Unbootstrapped online replica falls back to REST.
    const nsUnboot = "ns_rf_entity_tags_unboot";
    const unbootStore = new MemoryReplicaStore(nsUnboot);
    const unbootOutbox = new MemoryOutboxStore(nsUnboot);
    const unbootEngine = new SyncEngine({
      namespace: nsUnboot,
      replicaStore: unbootStore,
      outboxStore: unbootOutbox,
      leaderElector: new SingleTabLeaderElector(),
      fallbackPullIntervalMs: 0,
      localDebounceMs: 0,
      initialOnline: true,
      transport: createMockTransport(),
    });
    await unbootEngine.start();
    cleanups.push(() => unbootEngine.stop());
    let unbootRestCalls = 0;
    const unbootClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4397",
      fetch: () => {
        unbootRestCalls += 1;
        return Promise.resolve(jsonResponse({ tags: [remoteTag] }));
      },
    });
    const unbootQc = makeQueryClient();
    const observedUnboot: { tags?: readonly EntityTagRecord[] | undefined } = {};
    function UnbootTagProbe(): null {
      const q = useInkadeEntityTags("document", docId);
      useEffect(() => {
        if (q.data) observedUnboot.tags = q.data;
      }, [q.data]);
      return null;
    }
    const unbootMount = mountInDom(
      <QueryClientProvider client={unbootQc}>
        <InkadeSdkProvider client={unbootClient} queryClient={unbootQc}>
          <SyncEngineProvider engine={unbootEngine} replicaStore={unbootStore} outboxStore={unbootOutbox} queryClient={unbootQc}>
            <UnbootTagProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    cleanups.push(() => unbootMount.unmount());
    await waitForCondition(() => observedUnboot.tags?.map((t) => t.tagKey).includes("remote-tag"), {
      label: "unbootstrapped entity tags fetched from REST",
    });
    expect(unbootRestCalls).toBe(1);
  });
});
