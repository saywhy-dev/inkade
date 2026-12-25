import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type ProjectMilestoneRecord,
  type Space,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type DailyOutlineResponse, type FetchLike } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestTask,
} from "../test-helpers/index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { useInkadeDailyOutline } from "../queries/outline-tasks.ts";
import { useInkadeProjectMilestones } from "../queries/projects.ts";
import { useInkadeUnifiedSearch } from "../queries/unified-search.ts";
import { hydrateQueryClientFromReplica } from "../replica/replica-hydrate.ts";
import { hydrateDocumentListsFromReplica } from "../replica/replica-hydrate-lists.ts";
import { buildReplicaEntityRecord, readReplicaDailyOutline } from "../replica/replica-readers.ts";
import { SyncEngineProvider } from "../sync-provider.tsx";
import { useLocalFirstCreateDocument } from "./local-first-documents.ts";
import { useLocalFirstDailyAppend } from "./local-first-daily.ts";
import { useLocalFirstTrashRestoreDocument } from "./local-first-document-meta.ts";
import { applyOptimisticTaskPatch } from "./local-first-task-helpers.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): unknown;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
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
const cleanups: Array<() => Promise<void>> = [];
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

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  activeClients.push(qc);
  return qc;
}

function createOfflineEngine(
  namespace: string,
  replicaStore: MemoryReplicaStore,
): { readonly engine: SyncEngine; readonly outboxStore: MemoryOutboxStore } {
  const outboxStore = new MemoryOutboxStore(namespace);
  const failingTransport: SyncTransport = {
    whoami: () => Promise.reject(new TypeError("offline")),
    pull: () => Promise.reject(new TypeError("offline")),
    push: () => Promise.reject(new TypeError("offline")),
    checksums: () => Promise.reject(new TypeError("offline")),
    uploadBlobChunk: () => Promise.reject(new TypeError("offline")),
    getOversizeEntity: () => Promise.reject(new TypeError("offline")),
    uploadAttachment: () => Promise.reject(new TypeError("offline")),
  };
  const engine = new SyncEngine({
    namespace,
    clientId: `cli_${namespace}`,
    replicaStore,
    outboxStore,
    leaderElector: new SingleTabLeaderElector(),
    transport: failingTransport,
  });
  engine.setOnline(false);
  return { engine, outboxStore };
}

async function mountComponent(element: React.ReactNode): Promise<MinimalRoot> {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
    await new Promise((r) => setTimeout(r, 15));
  });
  cleanups.push(async () => {
    await act(async () => {
      root.unmount();
      await new Promise((r) => setTimeout(r, 10));
    });
  });
  return root;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  for (const qc of activeClients) qc.clear();
  activeClients.length = 0;
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const desc = savedDescriptors.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    savedDescriptors.clear();
  }
});

describe("Wave 1 SDK correctness regressions", () => {
  test("M-P0-01: switching Daily date does NOT render previous day's document while next date is pending", async () => {
    const day1 = "2026-12-10";
    const day2 = "2026-12-11";
    const doc1 = makeTestDocument({
      id: asDocumentId("doc_day1"),
      kind: "outline",
      dailyDate: day1,
      title: "Day 1",
    });
    let resolveDay2!: (val: Response) => void;
    const requests: string[] = [];
    const fetchMock: FetchLike = (input, init) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      requests.push(`${method.toUpperCase()} ${url.pathname}`);
      if (url.pathname === `/api/v1/documents/daily/${day1}`) {
        return Promise.resolve(jsonResponse({ document: doc1, nodes: [], created: false }));
      }
      return new Promise((resolve) => {
        resolveDay2 = resolve;
      });
    };
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4501", fetch: fetchMock });
    const qc = makeQueryClient();
    const observedByDate: Array<{ date: string; renderedDate: string | null }> = [];

    function Probe({ date }: { readonly date: string }): null {
      const q = useInkadeDailyOutline(date);
      observedByDate.push({ date, renderedDate: q.data?.document.dailyDate ?? null });
      return null;
    }

    const root = await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Probe date={day1} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(observedByDate.some((o) => o.date === day1 && o.renderedDate === day1)).toBe(true);
    // Writable/uncached session calls idempotent POST ensureDaily directly (zero GET 404, zero extra whoami fetch).
    expect(requests).toEqual([`POST /api/v1/documents/daily/${day1}`]);

    observedByDate.length = 0;
    await act(async () => {
      root.render(
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <Probe date={day2} />
          </InkadeSdkProvider>
        </QueryClientProvider>,
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    // Day 2 query is pending — must NEVER render day 1's document as placeholderData
    expect(observedByDate.every((o) => o.date === day2 && o.renderedDate === null)).toBe(true);
    await act(async () => {
      resolveDay2?.(
        jsonResponse({
          document: makeTestDocument({ id: asDocumentId("doc_day2"), kind: "outline", dailyDate: day2 }),
          nodes: [],
          created: false,
        }),
      );
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(requests).toContain(`POST /api/v1/documents/daily/${day2}`);
    expect(requests.some((r) => r.includes("/api/v1/whoami"))).toBe(false);

    // Cached read-only whoami uses pure GET readDaily on uncreated 404 dates (ZERO POST, ZERO 403, ZERO extra whoami).
    const readonlyDay = "2026-12-12";
    const roRequests: string[] = [];
    const roFetchMock: FetchLike = (input, init) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      roRequests.push(`${method.toUpperCase()} ${url.pathname}`);
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Daily not found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const roClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4501",
      fetch: roFetchMock,
    });
    const readonlyWhoami = {
      workspaceId: asWorkspaceId("ws_default"),
      principalKind: "token",
      tokenId: "tok_ro",
      tokenName: "RO",
      userId: null,
      scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      visibleSpaces: [],
      effectiveSummary: {
        permission: "read",
        allowedSpaceIds: "*",
        includeDescendants: true,
        tagAllowlist: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: true,
      },
    };
    const roQc = makeQueryClient();
    roQc.setQueryData(inkadeQueryKeys.whoami(), readonlyWhoami);
    await mountComponent(
      <QueryClientProvider client={roQc}>
        <InkadeSdkProvider client={roClient}>
          <Probe date={readonlyDay} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(roRequests).toEqual([`GET /api/v1/documents/daily/${readonlyDay}`]);

    // When whoami() cache is empty, fall back to sessionBoot.whoami synchronously (still ZERO POST/whoami).
    const bootDay = "2026-12-13";
    roRequests.length = 0;
    const bootQc = makeQueryClient();
    bootQc.setQueryData(inkadeQueryKeys.sessionBoot(), {
      authenticated: true,
      whoami: readonlyWhoami,
    });
    await mountComponent(
      <QueryClientProvider client={bootQc}>
        <InkadeSdkProvider client={roClient}>
          <Probe date={bootDay} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(roRequests).toEqual([`GET /api/v1/documents/daily/${bootDay}`]);
  });

  test("MA4-03 + M-P0-01: local-first daily append verifies explicitDocId matches date and creates offline placeholder doc", async () => {
    const spcDaily = asSpaceId("spc_daily");
    const wsId = asWorkspaceId("ws_default");
    const wrongDocId = asDocumentId("doc_yesterday");
    const replica = new MemoryReplicaStore("sdk_daily_placeholder");
    const dailySpace: Space = {
      id: spcDaily,
      workspaceId: wsId,
      parentId: null,
      slug: "daily",
      name: "Daily",
      defaultKind: "outline",
      sortOrder: 0,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      icon: null,
      color: null,
      guidanceDocId: null,
    };
    await replica.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", spcDaily, dailySpace, { updatedAt: FIXED_TEST_ISO }),
      buildReplicaEntityRecord(
        "document",
        wrongDocId,
        makeTestDocument({
          id: wrongDocId,
          spaceId: spcDaily,
          kind: "outline",
          dailyDate: "2026-12-09",
          title: "Yesterday",
        }),
        { spaceId: spcDaily, updatedAt: FIXED_TEST_ISO },
      ),
    ]);
    const { engine, outboxStore } = createOfflineEngine("sdk_daily_placeholder", replica);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });

    let appendHook!: ReturnType<typeof useLocalFirstDailyAppend>;
    function Probe(): null {
      appendHook = useLocalFirstDailyAppend();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      const res = await appendHook.mutateAsync({
        date: "2026-12-10",
        documentId: wrongDocId, // stale doc id from yesterday must NOT be reused!
        input: { contentMarkdown: "Fresh offline entry" },
      });
      expect(res.documentId).not.toBe(wrongDocId);
      expect(res.documentId).toBeTruthy();
      expect(res.node.contentMarkdown).toBe("Fresh offline entry");
    });

    const cachedDaily = qc.getQueryData<DailyOutlineResponse>(
      inkadeQueryKeys.dailyOutline("2026-12-10"),
    );
    expect(cachedDaily?.document.dailyDate).toBe("2026-12-10");
    expect(cachedDaily?.nodes.map((n) => n.contentMarkdown)).toEqual(["Fresh offline entry"]);
    const replicaDaily = await readReplicaDailyOutline(replica, "2026-12-10");
    expect(replicaDaily?.nodes.map((n) => n.contentMarkdown)).toEqual(["Fresh offline entry"]);
    const outbox = await outboxStore.listMutations();
    expect(outbox[0]?.op.op === "daily.append" ? outbox[0].op.entityId : null).toBe(
      "daily:2026-12-10",
    );
  });

  test("M-P1-12: useInkadeUnifiedSearch forwards entityTypeFilter/projectIdFilter and filters offline replica tasks", async () => {
    const spcId = asSpaceId("spc_srch");
    const projA = asProjectId("prj_a");
    const projB = asProjectId("prj_b");
    const replica = new MemoryReplicaStore("sdk_unified_search_task");
    await replica.applyEntriesMonotonic([
      buildReplicaEntityRecord(
        "document",
        "doc_s1",
        makeTestDocument({
          id: asDocumentId("doc_s1"),
          spaceId: spcId,
          kind: "article",
          title: "Quantum Document",
        }),
        { spaceId: spcId, updatedAt: FIXED_TEST_ISO },
      ),
      buildReplicaEntityRecord(
        "task",
        "tsk_s1",
        makeTestTask({
          id: asTaskId("tsk_s1"),
          spaceId: spcId,
          projectId: projA,
          title: "Quantum Task A",
        }),
        { spaceId: spcId, updatedAt: FIXED_TEST_ISO },
      ),
      buildReplicaEntityRecord(
        "task",
        "tsk_s2",
        makeTestTask({
          id: asTaskId("tsk_s2"),
          spaceId: spcId,
          projectId: projB,
          title: "Quantum Task B",
        }),
        { spaceId: spcId, updatedAt: FIXED_TEST_ISO },
      ),
    ]);
    const { engine, outboxStore } = createOfflineEngine("sdk_unified_search_task", replica);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let latestResult!: ReturnType<typeof useInkadeUnifiedSearch>;
    function SearchProbe(): null {
      latestResult = useInkadeUnifiedSearch(
        { query: "quantum", entityType: "task", projectId: projA },
        { enableRemote: false },
      );
      return null;
    }

    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <SearchProbe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(latestResult.items.map((item) => item.entityId)).toEqual(["tsk_s1"]);
    expect(latestResult.items.every((item) => item.entityType === "task")).toBe(true);
  });

  test("M-P1-15: useInkadeProjectMilestones falls back to local replica when offline", async () => {
    const projectId = asProjectId("prj_ms_offline");
    const replica = new MemoryReplicaStore("sdk_ms_offline");
    const ms: ProjectMilestoneRecord = {
      id: asProjectMilestoneId("pms_1"),
      workspaceId: asWorkspaceId("ws_default"),
      projectId,
      name: "Offline M1",
      description: "",
      targetDate: "2026-12-30",
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    await replica.applyEntriesMonotonic([
      buildReplicaEntityRecord("project_milestone", ms.id, ms, {
        scopeRootType: "project",
        scopeRootId: projectId,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);
    const { engine, outboxStore } = createOfflineEngine("sdk_ms_offline", replica);
    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let milestoneQuery!: ReturnType<typeof useInkadeProjectMilestones>;
    function Probe(): null {
      milestoneQuery = useInkadeProjectMilestones(projectId);
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 25));
    });
    expect(milestoneQuery.data?.map((m) => m.name)).toEqual(["Offline M1"]);
  });

  test("M-P1-13: hydrateDocumentListsFromReplica updates trashedOnly & infinite caches on direct local mutations, and trashRestore invalidates documentChanged", async () => {
    const spcId = asSpaceId("spc_trash");
    const docId = asDocumentId("doc_trash_1");
    const doc = makeTestDocument({ id: docId, spaceId: spcId, title: "Trash Me", trashedAt: null });
    const replica = new MemoryReplicaStore("sdk_trash_hydrate");
    await replica.applyEntriesMonotonic([
      buildReplicaEntityRecord("document", docId, doc, { spaceId: spcId, updatedAt: FIXED_TEST_ISO }),
    ]);
    const { engine, outboxStore } = createOfflineEngine("sdk_trash_hydrate", replica);
    const qc = makeQueryClient();
    qc.setQueryData(inkadeQueryKeys.documents({ trashedOnly: true }), []);
    qc.setQueryData<InfiniteData<{ readonly documents: readonly { id: string }[] }>>(
      inkadeQueryKeys.infiniteDocuments({ trashedOnly: true }),
      { pages: [{ documents: [] }], pageParams: [0] },
    );

    const invalidatedKeys: string[] = [];
    const origInvalidate = qc.invalidateQueries.bind(qc);
    qc.invalidateQueries = ((filters: { queryKey: readonly unknown[] }, opts?: unknown) => {
      invalidatedKeys.push(JSON.stringify(filters.queryKey));
      return origInvalidate(filters as Parameters<QueryClient["invalidateQueries"]>[0], opts as Parameters<QueryClient["invalidateQueries"]>[1]);
    }) as QueryClient["invalidateQueries"];

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let trashHook!: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
    function Probe(): null {
      trashHook = useLocalFirstTrashRestoreDocument();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await trashHook.mutateAsync({ documentId: docId, action: "trash" });
    });

    const trashedList = qc.getQueryData<readonly { id: string }[]>(
      inkadeQueryKeys.documents({ trashedOnly: true }),
    );
    expect(trashedList?.map((d) => d.id)).toEqual([docId]);
    const infiniteTrashed = qc.getQueryData<
      InfiniteData<{ readonly documents: readonly { id: string }[] }>
    >(inkadeQueryKeys.infiniteDocuments({ trashedOnly: true }));
    expect(infiniteTrashed?.pages[0]?.documents.map((d) => d.id)).toEqual([docId]);
    expect(invalidatedKeys).toContain(JSON.stringify(inkadeQueryKeys.document(docId)));

    // Online background sync tick MUST still preserve trashedOnly caches without overwriting
    await act(async () => {
      await hydrateDocumentListsFromReplica(qc, replica, { online: true });
    });
    expect(
      qc.getQueryData<readonly { id: string }[]>(inkadeQueryKeys.documents({ trashedOnly: true }))?.length,
    ).toBe(1);
  });

  test("M-P1-07 / MA4-04: enqueueMutationWithProjection failure leaves zero optimistic entries in replica or cache", async () => {
    const replica = new MemoryReplicaStore("sdk_enqueue_fail");
    const { engine, outboxStore } = createOfflineEngine("sdk_enqueue_fail", replica);
    engine.enqueueMutationWithProjection = () =>
      Promise.reject(new Error("SESSION_EXPIRED"));

    const qc = makeQueryClient();
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:9998",
      fetch: () => Promise.reject(new TypeError("offline")),
    });
    let createHook!: ReturnType<typeof useLocalFirstCreateDocument>;
    function Probe(): null {
      createHook = useLocalFirstCreateDocument();
      return null;
    }
    await mountComponent(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
            <Probe />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    const docId = asDocumentId("doc_should_not_persist");
    let caughtError: unknown = null;
    await act(async () => {
      try {
        await createHook.mutateAsync({
          id: docId,
          spaceId: asSpaceId("spc_default"),
          kind: "article",
          title: "Ghost Note",
          contentMarkdown: "nope",
        });
      } catch (err) {
        caughtError = err;
      }
    });
    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toContain("SESSION_EXPIRED");
    expect(await replica.getEntity("document", docId)).toBeNull();
    expect(qc.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();
  });

  test("MA4-23: applyOptimisticTaskPatch syncs completedAt and canceledAt with target statusId category", () => {
    const baseTask = makeTestTask({
      id: asTaskId("tsk_cat"),
      statusId: asWorkflowStateId("wst_open"),
      completedAt: null,
      canceledAt: null,
    });
    const completed = applyOptimisticTaskPatch(
      baseTask,
      { statusId: asWorkflowStateId("wst_done") },
      FIXED_TEST_ISO,
      "completed",
    );
    expect(completed.completedAt).toBe(FIXED_TEST_ISO);
    expect(completed.canceledAt).toBeNull();

    const reopened = applyOptimisticTaskPatch(
      completed,
      { statusId: asWorkflowStateId("wst_started") },
      "2026-12-12T00:00:00.000Z",
      "started",
    );
    expect(reopened.completedAt).toBeNull();
    expect(reopened.canceledAt).toBeNull();

    const canceled = applyOptimisticTaskPatch(
      completed,
      { statusId: asWorkflowStateId("wst_canceled") },
      "2026-12-13T00:00:00.000Z",
      "canceled",
    );
    expect(canceled.completedAt).toBeNull();
    expect(canceled.canceledAt).toBe("2026-12-13T00:00:00.000Z");
  });

  test("offline daily.append placeholder doc cache is evicted/aliased across settle, pull, reject, and discard", async () => {
    const spcDaily = asSpaceId("spc_daily");
    const wsId = asWorkspaceId("ws_default");
    const dailySpace: Space = {
      id: spcDaily,
      workspaceId: wsId,
      parentId: null,
      slug: "daily",
      name: "Daily",
      defaultKind: "outline",
      sortOrder: 0,
      archivedAt: null,
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      icon: null,
      color: null,
      guidanceDocId: null,
    };

    const runScenario = async (mode: "settle" | "pull" | "reject" | "discard"): Promise<void> => {
      const date = "2026-12-20";
      const canonicalId = asDocumentId(`doc_${mode}_canonical`);
      const replica = new MemoryReplicaStore(`sdk_daily_${mode}`);
      await replica.putMeta({
        key: "primary",
        protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
        syncEpoch: "epoch_1",
        lastSeq: 10,
        scopeHash: `scope_daily_${mode}`,
        bootstrapComplete: true,
        bootstrapPhase: "full",
        bootstrapStartSeq: 0,
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
        lastPullAt: Date.now(),
        lastPushAt: null,
        serverInstanceId: "srv_1",
      });
      await replica.applyEntriesMonotonic([
        buildReplicaEntityRecord("space", spcDaily, dailySpace, { updatedAt: FIXED_TEST_ISO }),
      ]);
      const outboxStore = new MemoryOutboxStore(`sdk_daily_${mode}`);
      let queuedMutationId = "";
      let pullEntries: unknown[] = [];

      const transport: SyncTransport = {
        whoami: () => Promise.resolve({ workspaceId: wsId, actorKey: "owner", serverInstanceId: "srv_1" }),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            serverInstanceId: "srv_1",
            syncEpoch: "epoch_1",
            serverCurrentSeq: 20,
            bootstrapStartSeq: null,
            scopeHash: `scope_daily_${mode}`,
            rebootstrapRequired: false,
            rebootstrapReason: null,
            entries: pullEntries as never,
            hasMore: false,
            nextCursor: null,
            appliedSeq: 20,
          }),
        push: (req) => {
          const item = req.mutations[0]!;
          queuedMutationId = item.mutationId;
          if (mode === "reject") {
            return Promise.resolve({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 1,
              syncEpoch: "epoch_1",
              serverCurrentSeq: 20,
              results: [{ mutationId: item.mutationId, status: "rejected", errorCode: "FORBIDDEN", errorMessage: "No" }],
            });
          }
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            workspaceSchemaVersion: 1,
            syncEpoch: "epoch_1",
            serverCurrentSeq: 20,
            results: [
              {
                mutationId: item.mutationId,
                status: "applied",
                syncSeq: 15,
                canonicalEntityId: canonicalId,
                entityType: "document",
                entity: makeTestDocument({
                  id: canonicalId,
                  spaceId: spcDaily,
                  kind: "outline",
                  dailyDate: date,
                  title: date,
                }),
              },
            ],
          });
        },
        checksums: (req) =>
          Promise.resolve({ syncEpoch: req.syncEpoch, serverCurrentSeq: req.clientSyncSeq, stale: false, buckets: [] }),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      };

      const engine = new SyncEngine({
        namespace: `sdk_daily_${mode}`,
        clientId: `cli_${mode}`,
        replicaStore: replica,
        outboxStore,
        leaderElector: new SingleTabLeaderElector(),
        transport,
      });
      engine.setOnline(false);

      const qc = makeQueryClient();
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:9998",
        fetch: () => Promise.reject(new TypeError("offline")),
      });
      let appendHook!: ReturnType<typeof useLocalFirstDailyAppend>;
      function Probe(): null {
        appendHook = useLocalFirstDailyAppend();
        return null;
      }
      await mountComponent(
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <SyncEngineProvider engine={engine} replicaStore={replica} outboxStore={outboxStore}>
              <Probe />
            </SyncEngineProvider>
          </InkadeSdkProvider>
        </QueryClientProvider>,
      );

      let placeholderId!: NonNullable<ReturnType<typeof asDocumentId>>;
      await act(async () => {
        const res = await appendHook.mutateAsync({
          date,
          input: { contentMarkdown: `Note ${mode}` },
        });
        placeholderId = res.placeholderDocumentId!;
        queuedMutationId = res.mutationId!;
      });
      expect(placeholderId).toBeTruthy();
      expect(qc.getQueryData(inkadeQueryKeys.document(placeholderId))).toBeDefined();
      expect(qc.getQueryData(inkadeQueryKeys.outlineNodes(placeholderId))).toBeDefined();

      if (mode === "settle" || mode === "reject") {
        await act(async () => {
          await engine.start();
          engine.setOnline(true);
          await engine.syncNow();
        });
      } else if (mode === "pull") {
        // Hold outbox mutation back during pull to exercise pull-before-push placeholder eviction.
        await outboxStore.runAtomicOutboxTx(async (tx) => {
          const rec = (await tx.getAllMutations()).find((m) => m.mutationId === queuedMutationId)!;
          await tx.putMutation({ ...rec, nextRetryAt: Date.now() + 60_000 });
        });
        pullEntries = [
          {
            op: "put",
            entityType: "document",
            entityId: canonicalId,
            spaceId: spcDaily,
            syncSeq: 18,
            data: makeTestDocument({
              id: canonicalId,
              spaceId: spcDaily,
              kind: "outline",
              dailyDate: date,
              title: date,
            }),
          },
        ];
        await act(async () => {
          await engine.start();
          engine.setOnline(true);
          await engine.syncNow();
        });
      } else if (mode === "discard") {
        await outboxStore.runAtomicOutboxTx(async (tx) => {
          const rec = (await tx.getAllMutations()).find((m) => m.mutationId === queuedMutationId)!;
          await tx.deleteMutation(rec.mutationId);
          await tx.putDeadLetter({
            mutationId: rec.mutationId,
            clientId: rec.clientId,
            clientSeq: rec.clientSeq,
            partitionKey: rec.partitionKey,
            dependsOn: rec.dependsOn,
            op: rec.op,
            errorCode: "FORBIDDEN",
            errorMessage: "Denied",
            failedAt: FIXED_TEST_ISO,
            retryable: false,
          });
        });
        await engine.discardDeadLetter(queuedMutationId);
      }

      await act(async () => {
        await hydrateQueryClientFromReplica(qc, replica, { online: mode !== "discard" });
        await new Promise((r) => setTimeout(r, 60));
      });
      await engine.stop();

      expect(qc.getQueryData(inkadeQueryKeys.document(placeholderId))).toBeUndefined();
      expect(qc.getQueryData(inkadeQueryKeys.outlineNodes(placeholderId))).toBeUndefined();
      expect(await replica.getEntity("document", placeholderId)).toBeNull();

      const dailyCached = qc.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(date));
      if (mode === "settle" || mode === "pull") {
        expect(dailyCached?.document.id).toBe(canonicalId);
        expect(dailyCached?.nodes.map((n) => n.contentMarkdown)).toEqual([`Note ${mode}`]);
      } else {
        expect(dailyCached).toBeUndefined();
      }
    };

    await runScenario("settle");
    await runScenario("pull");
    await runScenario("reject");
    await runScenario("discard");
  });

  test("useInkadeDailyOutline awaits pending cached whoami for read-only GET and fails closed to GET when whoami rejects", async () => {
    const day = "2026-12-12";
    const doc = makeTestDocument({
      id: asDocumentId("doc_daily_ro_guard"),
      kind: "outline",
      dailyDate: day,
      title: day,
    });

    // Case 1: pending whoami query in queryCache resolves to read-only -> only GET issued
    {
      const requests: string[] = [];
      let releaseWhoami!: (value: Response) => void;
      const fetchMock: FetchLike = (input, init) => {
        const rawUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const url = new URL(rawUrl);
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        requests.push(`${method.toUpperCase()} ${url.pathname}`);
        if (url.pathname === "/api/v1/whoami") {
          return new Promise<Response>((resolve) => {
            releaseWhoami = resolve;
          });
        }
        return Promise.resolve(jsonResponse({ document: doc, nodes: [], created: false }));
      };
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:4502",
        fetch: fetchMock,
      });
      const qc = makeQueryClient();
      void qc.prefetchQuery({
        queryKey: inkadeQueryKeys.whoami(),
        queryFn: () => client.auth.whoami(),
      });
      function Probe(): null {
        useInkadeDailyOutline(day);
        return null;
      }
      const root = await mountComponent(
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <Probe />
          </InkadeSdkProvider>
        </QueryClientProvider>,
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 15));
        releaseWhoami(
          jsonResponse({
            workspaceId: "ws_test",
            principalKind: "token",
            tokenId: "tok_ro",
            tokenName: "ReadOnly",
            userId: null,
            scope: {
              permission: "read",
              spaceIds: "*",
              tagAllowlist: null,
              allowedEntityTypes: null,
              denyHardDelete: true,
            },
            visibleSpaces: [],
            effectiveSummary: {
              permission: "read",
              spaceIds: "*",
              tagAllowlist: null,
              allowedEntityTypes: null,
              denyHardDelete: true,
            },
          }),
        );
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(requests.filter((r) => r.startsWith("POST "))).toEqual([]);
      expect(requests.some((r) => r === `GET /api/v1/documents/daily/${day}`)).toBe(true);
      act(() => {
        root.unmount();
      });
    }

    // Case 2: pending whoami query rejects -> fail-closed to pure GET readDaily (never POST)
    {
      const requests: string[] = [];
      const fetchMock2: FetchLike = (input, init) => {
        const rawUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const url = new URL(rawUrl);
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        requests.push(`${method.toUpperCase()} ${url.pathname}`);
        if (url.pathname === "/api/v1/whoami") {
          return Promise.resolve(jsonResponse({ error: "unauthorized" }, 401));
        }
        return Promise.resolve(jsonResponse({ document: doc, nodes: [], created: false }));
      };
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:4503",
        fetch: fetchMock2,
      });
      const qc = makeQueryClient();
      void qc.prefetchQuery({
        queryKey: inkadeQueryKeys.whoami(),
        queryFn: () => client.auth.whoami(),
      });
      function Probe(): null {
        useInkadeDailyOutline(day);
        return null;
      }
      const root = await mountComponent(
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <Probe />
          </InkadeSdkProvider>
        </QueryClientProvider>,
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });
      expect(requests.filter((r) => r.startsWith("POST "))).toEqual([]);
      expect(requests.some((r) => r === `GET /api/v1/documents/daily/${day}`)).toBe(true);
      act(() => {
        root.unmount();
      });
    }
  });
});
