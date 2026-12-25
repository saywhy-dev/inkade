import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asApprovalId,
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  asWorkspaceInvitationId,
  cloneDefaultUserPreferences,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  decodeBoundCursor,
  encodeBoundCursor,
  resolveScopeForWorkspaceRole,
  summarizeEffectiveScope,
  type AdeThreadBinding,
  type EntityCommentRecord,
  type ProjectWithTaskStats,
  type SearchHit,
  type Space,
  type UserPreferencesRecord,
  type WhoAmIResponse,
} from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SingleTabLeaderElector,
  SyncEngine,
  type ReplicaSyncMeta,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type React from "react";
import { act, useEffect } from "react";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestDocument,
  makeTestProject,
  makeTestTask,
  waitForCondition,
} from "./test-helpers/index.ts";
import * as sdkReactExports from "./index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  SyncEngineProvider,
  useAcceptWorkspaceInvitationMutation,
  useApproveThreadBindingMutation,
  useCreateSpaceMutation,
  useCreateTokenMutation,
  useCreateWorkspaceMutation,
  buildReplicaEntityRecord,
  useInfiniteInkadeDocuments,
  useInfiniteInkadeTasks,
  useInkadeAccountSessions,
  useInkadeEntityComments,
  useInkadeInvitationPreview,
  useInkadeProjects,
  useInkadeUnifiedSearch,
  useInkadeWorkspaceInvitations,
  useInkadeWorkspaceMembers,
  useInkadeWorkspaces,
  useLocalFirstProjectMutations,
  usePreferencesBidirectionalSync,
  useRevokeAccountSessionMutation,
  useSessionCapabilities,
  useRevokeTokenMutation,
  useSteerThreadBindingMutation,
  useUndoThreadApprovalMutation,
  useUpdateSpaceMutation,
  type PreferencesLocalSnapshot,
  type PreferencesStorageAdapter,
  type UseInfiniteInkadeDocumentsResult,
  type UseInfiniteInkadeTasksResult,
  type UseInkadeUnifiedSearchResult,
  type UsePreferencesBidirectionalSyncResult,
} from "./index.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: { readonly body: { appendChild(node: unknown): void }; createElement(tag: string): unknown };
  close(): void;
}
interface JsdomInstance { readonly window: JsdomWindowLike }
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as { readonly createRoot: CreateRootFn };

const DOM_KEYS = ["window", "document", "navigator", "Element", "HTMLElement", "Node", "MutationObserver", "Event", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT"] as const;
const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const cleanups: Array<() => Promise<void>> = [];
const activeClients: QueryClient[] = [];
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  activeClients.push(qc);
  return qc;
}

function makeBootstrappedMeta(lastSeq = 1): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "epoch_1",
    lastSeq,
    scopeHash: "scope_1",
    bootstrapComplete: true,
    bootstrapPhase: "full",
    bootstrapStartSeq: 0,
    bootstrapCursor: null,
    lastChecksumAt: null,
    lastPullAt: 1_700_000_000_000,
    lastPushAt: null,
    serverInstanceId: "srv_test_1",
  };
}

async function flushTick(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
}

async function renderNode(element: React.ReactNode): Promise<{ rerender: (next: React.ReactNode) => Promise<void> }> {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  await flushTick();
  cleanups.push(async () => {
    act(() => {
      root.unmount();
    });
    await flushTick();
  });
  return {
    rerender: async (next) => {
      act(() => {
        root.render(next);
      });
      await flushTick();
    },
  };
}

function createOfflineEngine(replicaStore: MemoryReplicaStore): SyncEngine {
  const outboxStore = new MemoryOutboxStore("test_ns");
  const failingTransport: SyncTransport = {
    whoami: () => Promise.reject(new TypeError("Failed to fetch")),
    pull: () => Promise.reject(new TypeError("Failed to fetch")),
    push: () => Promise.reject(new TypeError("Failed to fetch")),
    checksums: () => Promise.reject(new TypeError("Failed to fetch")),
    uploadBlobChunk: () => Promise.reject(new TypeError("Failed to fetch")),
    getOversizeEntity: () => Promise.reject(new TypeError("Failed to fetch")),
    uploadAttachment: () => Promise.reject(new TypeError("Failed to fetch")),
  };
  const engine = new SyncEngine({
    namespace: "test_ns",
    clientId: "cli_test",
    replicaStore,
    outboxStore,
    leaderElector: new SingleTabLeaderElector(),
    transport: failingTransport,
  });
  engine.setOnline(false);
  return engine;
}

beforeEach(() => {
  installDom();
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  while (activeClients.length > 0) activeClients.pop()?.clear();
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedDescriptors.clear();
  }
});

describe("@inkade/sdk/react shared cross-platform hooks & public export boundary", () => {
  test("react/index.ts privatizes internal replica helpers and omits dead functions", () => {
    const exportedKeys = new Set(Object.keys(sdkReactExports));
    for (const publicApi of [
      "executeReplicaFirstQuery",
      "isOfflineOrNetworkFailure",
      "resolveReplicaFirstStaleTime",
      "useRealtimeReplicaFresh",
      "isReplicaFirstSyncedEntity",
      "hydrateQueryClientFromReplica",
      "readReplicaDocuments",
      "readReplicaEntityComments",
      "readReplicaTasks",
      "useInfiniteInkadeDocuments",
      "useInkadeEntityComments",
      "useInkadeUnifiedSearch",
      "usePreferencesBidirectionalSync",
      "useSessionCapabilities",
    ]) {
      expect(exportedKeys.has(publicApi)).toBe(true);
    }
    for (const privateOrDead of [
      "requireInkadeClient",
      "readReplicaWorkspaceSummary",
      "hydrateDocumentListsFromReplica",
      "usePrimeQueryFromReplica",
      "toDocumentSummary",
      "readReplicaHighlights",
      "useInkadeWorkspaceHighlights",
    ]) {
      expect(exportedKeys.has(privateOrDead)).toBe(false);
    }
  });

  test("useInfiniteInkadeDocuments paginates online and falls back to LocalReplicaStore offline", async () => {
    const doc1 = makeTestDocument({ id: asDocumentId("doc_p1"), title: "Doc 1", updatedAt: "2026-12-03T00:00:00.000Z" });
    const doc2 = makeTestDocument({ id: asDocumentId("doc_p2"), title: "Doc 2", updatedAt: "2026-12-02T00:00:00.000Z" });
    const doc3 = makeTestDocument({ id: asDocumentId("doc_p3"), title: "Doc 3", updatedAt: "2026-12-01T00:00:00.000Z" });

    const fetchFn: FetchLike = (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const cursor = url.searchParams.get("cursor");
      const offset = cursor ? Number(cursor.replace("cur_", "")) : 0;
      const limit = Number(url.searchParams.get("limit") ?? "2");
      const all = [doc1, doc2, doc3];
      const slice = all.slice(offset, offset + limit);
      const next = offset + slice.length;
      const hasMore = next < all.length;
      return Promise.resolve(
        jsonResponse({
          documents: slice,
          total: all.length,
          hasMore,
          nextCursor: hasMore ? `cur_${next}` : null,
        }),
      );
    };

    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchFn });
    const queryClient = makeQueryClient();
    const box: { current: UseInfiniteInkadeDocumentsResult | null } = { current: null };

    function Harness() {
      const res = useInfiniteInkadeDocuments({ kind: "clip" }, { pageSize: 2 });
      useEffect(() => {
        box.current = res;
      });
      return null;
    }

    await renderNode(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => box.current?.documents.length === 2, { label: "first page" });
    expect(box.current?.total).toBe(3);
    expect(box.current?.hasNextPage).toBe(true);

    await act(async () => {
      await box.current?.fetchNextPage();
    });
    await waitForCondition(() => box.current?.documents.length === 3, { label: "second page" });
    expect(box.current?.hasNextPage).toBe(false);

    // Offline replica fallback pagination
    const replicaStore = new MemoryReplicaStore("test_ns");
    await replicaStore.putMeta(makeBootstrappedMeta(2));
    await replicaStore.applyEntriesMonotonic([
      { key: `document:${doc1.id}`, entityType: "document", entityId: doc1.id, spaceId: doc1.spaceId, scopeRootType: "document", scopeRootId: doc1.id, syncSeq: 1, version: 1, updatedAt: doc1.updatedAt, data: doc1 },
      { key: `document:${doc2.id}`, entityType: "document", entityId: doc2.id, spaceId: doc2.spaceId, scopeRootType: "document", scopeRootId: doc2.id, syncSeq: 2, version: 1, updatedAt: doc2.updatedAt, data: doc2 },
    ]);
    const offlineEngine = createOfflineEngine(replicaStore);
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const offlineQc = makeQueryClient();
    const offlineBox: { current: UseInfiniteInkadeDocumentsResult | null } = { current: null };

    function OfflineHarness() {
      const res = useInfiniteInkadeDocuments({}, { pageSize: 1 });
      useEffect(() => {
        offlineBox.current = res;
      });
      return null;
    }

    await renderNode(
      <QueryClientProvider client={offlineQc}>
        <InkadeSdkProvider client={offlineClient} queryClient={offlineQc}>
          <SyncEngineProvider engine={offlineEngine} replicaStore={replicaStore} queryClient={offlineQc}>
            <OfflineHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => offlineBox.current?.documents.length === 1 && offlineBox.current.total === 2, {
      label: "offline replica page 1",
    });
    expect(offlineBox.current?.hasNextPage).toBe(true);
    await act(async () => {
      await offlineBox.current?.fetchNextPage();
    });
    await waitForCondition(() => offlineBox.current?.documents.length === 2, { label: "offline replica page 2" });
    expect(offlineBox.current?.hasNextPage).toBe(false);
  });

  test("useInkadeEntityComments reads & filters local replica entity comments offline", async () => {
    const spcA = asSpaceId("spc_a");
    const spcB = asSpaceId("spc_b");
    const docA = makeTestDocument({ id: asDocumentId("doc_hl_a"), spaceId: spcA, title: "Alpha Spec", tags: ["Backend"] });
    const docB = makeTestDocument({ id: asDocumentId("doc_hl_b"), spaceId: spcB, title: "Beta Notes", tags: ["Design"] });
    const cmt1: EntityCommentRecord = {
      id: asEntityCommentId("cmt_1"), workspaceId: asWorkspaceId("ws_default"), spaceId: spcA,
      targetType: "document", targetId: docA.id, parentId: null,
      anchorKind: "text_quote", color: "amber",
      anchor: { quote: "Zero DOM hooks", prefixContext: "", suffixContext: "", anchorStatus: "anchored" },
      bodyMarkdown: "important", status: "open", trustTier: "owner_authored",
      authorType: "human", authorId: null, authorName: "Owner",
      bindingId: null, wakeEventId: null, sentToAgentAt: null,
      resolvedAt: null, resolvedByType: null, version: 1,
      createdAt: "2026-12-02T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", deletedAt: null,
    };
    const cmt2: EntityCommentRecord = {
      id: asEntityCommentId("cmt_2"), workspaceId: asWorkspaceId("ws_default"), spaceId: spcB,
      targetType: "document", targetId: docB.id, parentId: null,
      anchorKind: "text_quote", color: "slate",
      anchor: { quote: "Other note", prefixContext: "", suffixContext: "", anchorStatus: "anchored" },
      bodyMarkdown: "", status: "resolved", trustTier: "owner_authored",
      authorType: "human", authorId: null, authorName: "Owner",
      bindingId: null, wakeEventId: null, sentToAgentAt: null,
      resolvedAt: FIXED_TEST_ISO, resolvedByType: "human", version: 1,
      createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", deletedAt: null,
    };

    const replicaStore = new MemoryReplicaStore("test_ns");
    await replicaStore.putMeta(makeBootstrappedMeta(4));
    await replicaStore.applyEntriesMonotonic([
      { key: `document:${docA.id}`, entityType: "document", entityId: docA.id, spaceId: spcA, scopeRootType: "document", scopeRootId: docA.id, syncSeq: 1, version: 1, updatedAt: FIXED_TEST_ISO, data: docA },
      { key: `document:${docB.id}`, entityType: "document", entityId: docB.id, spaceId: spcB, scopeRootType: "document", scopeRootId: docB.id, syncSeq: 2, version: 1, updatedAt: FIXED_TEST_ISO, data: docB },
      { key: `entity_comment:${cmt1.id}`, entityType: "entity_comment", entityId: cmt1.id, spaceId: spcA, scopeRootType: "document", scopeRootId: docA.id, syncSeq: 3, version: 1, updatedAt: FIXED_TEST_ISO, data: cmt1 },
      { key: `entity_comment:${cmt2.id}`, entityType: "entity_comment", entityId: cmt2.id, spaceId: spcB, scopeRootType: "document", scopeRootId: docB.id, syncSeq: 4, version: 1, updatedAt: FIXED_TEST_ISO, data: cmt2 },
    ]);

    const offlineEngine = createOfflineEngine(replicaStore);
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const qc = makeQueryClient();
    const resultBox: { count: number; targetId: string | null } = { count: -1, targetId: null };

    function Harness() {
      const q = useInkadeEntityComments({ spaceId: spcA, anchorKind: "text_quote", status: "open" });
      useEffect(() => {
        if (q.data) {
          resultBox.count = q.data.length;
          resultBox.targetId = q.data[0]?.targetId ?? null;
        }
      }, [q.data]);
      return null;
    }

    await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={offlineClient} queryClient={qc}>
          <SyncEngineProvider engine={offlineEngine} replicaStore={replicaStore} queryClient={qc}>
            <Harness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => resultBox.count === 1, { label: "filtered offline comments" });
    expect(resultBox.targetId).toBe(docA.id);
  });

  test("useInkadeUnifiedSearch fuses remote and local hits with highlight segments", async () => {
    const docBoth = asDocumentId("doc_both");
    const docRemote = asDocumentId("doc_remote");
    const docLocal = asDocumentId("doc_local");
    const remoteHits: SearchHit[] = [
      { entityType: "document", entityId: docBoth, documentId: docBoth, nodeId: null, spaceId: asSpaceId("spc_1"), kind: "article", title: "Sync Engine Guide", snippet: "Offline sync engine architecture", tags: ["sync"], score: 10, updatedAt: FIXED_TEST_ISO },
      { entityType: "document", entityId: docRemote, documentId: docRemote, nodeId: null, spaceId: asSpaceId("spc_1"), kind: "article", title: "Remote Sync Note", snippet: "Server FTS hit", tags: [], score: 6, updatedAt: FIXED_TEST_ISO },
    ];

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.resolve(jsonResponse({ hits: remoteHits })),
    });
    const qc = makeQueryClient();
    const box: { current: UseInkadeUnifiedSearchResult | null } = { current: null };

    function Harness() {
      const res = useInkadeUnifiedSearch(
        { query: "sync", limit: 10 },
        {
          searchLocal: () => [
            { documentId: docBoth, title: "Sync Engine Guide", kind: "article", excerpt: "Local copy", spaceId: asSpaceId("spc_1"), score: 5, updatedAt: FIXED_TEST_ISO },
            { documentId: docLocal, title: "Local Sync Draft", kind: "article", excerpt: "Draft only", spaceId: asSpaceId("spc_1"), score: 4, updatedAt: FIXED_TEST_ISO },
          ],
        },
      );
      useEffect(() => {
        box.current = res;
      });
      return null;
    }

    await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => box.current?.items.length === 3, { label: "fused search items" });
    const first = box.current!.items[0]!;
    expect(first.id).toBe(docBoth);
    expect(first.source).toBe("both");
    expect(first.titleSegments.some((s) => s.highlighted && s.text.toLowerCase() === "sync")).toBe(true);
    expect(box.current!.items.find((i) => i.id === docLocal)?.source).toBe("local");
    expect(box.current!.items.find((i) => i.id === docRemote)?.source).toBe("remote");
  });

  test("usePreferencesBidirectionalSync queues offline pendingPatch, reconciles updatedAt, and flushes on reconnect", async () => {
    const basePrefs = cloneDefaultUserPreferences();
    let persisted: PreferencesLocalSnapshot | null = {
      preferences: basePrefs,
      updatedAt: "2026-12-01T10:00:00.000Z",
      pendingPatch: null,
    };
    const appliedSnapshots: PreferencesLocalSnapshot[] = [];
    const adapter: PreferencesStorageAdapter = {
      readLocal: () => persisted,
      writeLocal: (next) => {
        persisted = next;
      },
      applyLocal: (next) => {
        appliedSnapshots.push(next);
      },
    };

    const serverPatches: unknown[] = [];
    let serverRecord: UserPreferencesRecord = {
      preferences: { ...basePrefs, tasks: { ...basePrefs.tasks, viewMode: "board" } },
      updatedAt: "2026-12-01T12:00:00.000Z",
    };

    const prefsFetch: FetchLike = (_input, init) => {
      if ((init?.method ?? "GET") === "PATCH") {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const patch = JSON.parse(rawBody) as Record<
          string,
          Record<string, unknown>
        >;
        serverPatches.push(patch);
        serverRecord = {
          preferences: {
            ...serverRecord.preferences,
            layout: { ...serverRecord.preferences.layout, ...(patch.layout ?? {}) },
            reader: { ...serverRecord.preferences.reader, ...(patch.reader ?? {}) },
          },
          updatedAt: "2026-12-01T15:00:00.000Z",
        };
        return Promise.resolve(jsonResponse(serverRecord));
      }
      return Promise.resolve(jsonResponse(serverRecord));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: prefsFetch,
    });

    const qc = makeQueryClient();
    const box: { current: UsePreferencesBidirectionalSyncResult | null } = { current: null };

    function Harness({ online }: { readonly online: boolean }) {
      const res = usePreferencesBidirectionalSync({ adapter, isOnline: online, debounceMs: 0 });
      useEffect(() => {
        box.current = res;
      });
      return null;
    }

    const mounted = await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <Harness online={true} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    // 1. Newer server snapshot reconciles into local state & adapter
    await waitForCondition(
      () => box.current?.preferences.tasks.viewMode === "board" && box.current.updatedAt === "2026-12-01T12:00:00.000Z",
      { label: "remote preferences reconciled" },
    );
    expect(appliedSnapshots.length).toBeGreaterThanOrEqual(2);

    // 2. Go offline and make two edits -> coalesced into pendingPatch with 0 PATCH requests
    await mounted.rerender(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <Harness online={false} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await box.current!.updatePreferences({ layout: { workspaceCanvasWidth: "centered" } });
      await box.current!.updatePreferences({ reader: { fontSize: "lg" } });
    });
    expect(serverPatches).toHaveLength(0);
    expect(box.current?.pendingPatch).toEqual({
      layout: { workspaceCanvasWidth: "centered" },
      reader: { fontSize: "lg" },
    });
    expect(persisted?.pendingPatch).toEqual({
      layout: { workspaceCanvasWidth: "centered" },
      reader: { fontSize: "lg" },
    });

    // 3. Reconnect -> queued pendingPatch automatically flushes and clears!
    await mounted.rerender(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <Harness online={true} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => serverPatches.length === 1 && box.current?.pendingPatch === null, {
      label: "offline preferences flushed on reconnect",
    });
    expect(serverPatches[0]).toEqual({
      layout: { workspaceCanvasWidth: "centered" },
      reader: { fontSize: "lg" },
    });
    expect(box.current?.preferences.layout.workspaceCanvasWidth).toBe("centered");
    expect(box.current?.preferences.reader.fontSize).toBe("lg");
    expect(persisted?.pendingPatch).toBeNull();
  });

  test("SaaS workspace/account hooks, thread/token/space mutations, and workspaceId cache isolation work end-to-end", async () => {
    const wsId = asWorkspaceId("ws_1");
    const spcId = asSpaceId("spc_new");
    const bindingId = asThreadBindingId("bnd_1");
    const tokenId = asApiTokenId("tok_1");
    const called: string[] = [];

    const docId = asDocumentId("doc_1");
    const mockBinding: AdeThreadBinding = {
      id: bindingId, workspaceId: wsId, spaceId: spcId,
      target: { entityType: "document", entityId: docId }, anchor: null,
      adeKind: "codex", externalWorkspaceId: null, externalThreadId: "thr_1",
      deepLink: null, title: "Thread 1", status: "waiting_input", lastSummary: null,
      activities: [], lastAckAt: null, cancelRequestedAt: null, leaseExpiresAt: null, releasedAt: null,
      unreadResult: false, lastSyncedAt: FIXED_TEST_ISO,
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "run_test",
        risk: "low",
        context: "Run test",
        decision: null,
        decisionNote: null,
        decidedAt: null,
      },
      createdAt: FIXED_TEST_ISO,
      targetTitle: null,
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      steeringQueue: [],
    };
    const mockSpace: Space = {
      id: spcId, workspaceId: wsId, parentId: null, slug: "eng", name: "Engineering",
      sortOrder: 0, archivedAt: null, createdAt: FIXED_TEST_ISO, updatedAt: FIXED_TEST_ISO,
      icon: null,
      color: null,
      defaultKind: null,
      guidanceDocId: null,
    };

    const fetchFn: FetchLike = (input, init) => {
      const path = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url).pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      called.push(`${method} ${path}`);
      if (path === "/api/v1/workspaces" && method === "GET") {
        return Promise.resolve(jsonResponse({ workspaces: [{ workspaceId: wsId, slug: "w1", name: "W1", role: "owner", ownerUserId: asUserId("usr_1"), memberCount: 1, createdAt: FIXED_TEST_ISO }] }));
      }
      if (path === "/api/v1/workspaces" && method === "POST") {
        return Promise.resolve(jsonResponse({ workspace: { workspaceId: asWorkspaceId("ws_2"), slug: "w2", name: "W2", role: "owner", ownerUserId: asUserId("usr_1"), memberCount: 1, createdAt: FIXED_TEST_ISO } }));
      }
      if (path === `/api/v1/workspaces/${wsId}/members`) return Promise.resolve(jsonResponse({ members: [] }));
      if (path === `/api/v1/workspaces/${wsId}/invitations`) return Promise.resolve(jsonResponse({ invitations: [] }));
      if (path === "/api/v1/invitations/tok_inv") {
        return Promise.resolve(jsonResponse({ invitation: { workspaceId: wsId, workspaceName: "W1", workspaceSlug: "w1", role: "editor", email: "x@y.z", expiresAt: FIXED_TEST_ISO, status: "pending" } }));
      }
      if (path === "/api/v1/invitations/tok_inv/accept") {
        return Promise.resolve(jsonResponse({ workspace: { workspaceId: wsId, slug: "w1", name: "W1", role: "editor", ownerUserId: asUserId("usr_1"), memberCount: 2, createdAt: FIXED_TEST_ISO } }));
      }
      if (path === "/api/v1/account/sessions" && method === "GET") return Promise.resolve(jsonResponse({ sessions: [] }));
      if (path === "/api/v1/account/sessions/s1" && method === "DELETE") return Promise.resolve(jsonResponse({ revoked: true, sessionId: "s1" }));
      if (path === `/api/v1/thread-bindings/${bindingId}/approve`) return Promise.resolve(jsonResponse({ binding: { ...mockBinding, status: "running" } }));
      if (path === `/api/v1/thread-bindings/${bindingId}` && method === "PATCH") return Promise.resolve(jsonResponse({ binding: mockBinding }));
      if (path === `/api/v1/thread-bindings/${bindingId}/steer`) return Promise.resolve(jsonResponse({ binding: mockBinding }));
      if (path === "/api/v1/tokens" && method === "POST") return Promise.resolve(jsonResponse({ token: { id: tokenId }, rawToken: "ink_raw" }));
      if (path === `/api/v1/tokens/${tokenId}/revoke`) return Promise.resolve(jsonResponse({ token: { id: tokenId } }));
      if (path === "/api/v1/spaces" && method === "POST") return Promise.resolve(jsonResponse({ space: mockSpace }));
      if (path === `/api/v1/spaces/${spcId}` && method === "PATCH") return Promise.resolve(jsonResponse({ space: { ...mockSpace, name: "Eng v2" } }));
      return Promise.resolve(jsonResponse({}));
    };

    const client1 = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", workspaceId: wsId, fetch: fetchFn });
    const qc = makeQueryClient();
    const actions: { runAll?: () => Promise<void> } = {};
    let loadedQueries = false;

    function Harness() {
      const ws = useInkadeWorkspaces();
      const members = useInkadeWorkspaceMembers(wsId);
      const invites = useInkadeWorkspaceInvitations(wsId);
      const preview = useInkadeInvitationPreview("tok_inv");
      const sessions = useInkadeAccountSessions();
      const createWs = useCreateWorkspaceMutation();
      const acceptInv = useAcceptWorkspaceInvitationMutation();
      const revokeSess = useRevokeAccountSessionMutation();
      const approveThread = useApproveThreadBindingMutation();
      const undoThread = useUndoThreadApprovalMutation();
      const steerThread = useSteerThreadBindingMutation();
      const createToken = useCreateTokenMutation();
      const revokeToken = useRevokeTokenMutation();
      const createSpace = useCreateSpaceMutation();
      const updateSpace = useUpdateSpaceMutation();

      useEffect(() => {
        loadedQueries = Boolean(ws.data && members.data && invites.data && preview.data && sessions.data);
        actions.runAll = async () => {
          await createWs.mutateAsync({ name: "W2" });
          await acceptInv.mutateAsync("tok_inv");
          await revokeSess.mutateAsync("s1");
          await approveThread.mutateAsync({ bindingId, input: { decision: "approved" } });
          await undoThread.mutateAsync(mockBinding);
          await steerThread.mutateAsync({ bindingId, input: { text: "Keep going", mode: "interrupt" } });
          await createToken.mutateAsync({ name: "CI", scope: { spaceIds: [], tagAllowlist: [], allowedEntityTypes: ["document"], permission: "read", denyHardDelete: true } });
          await revokeToken.mutateAsync(tokenId);
          await createSpace.mutateAsync({ name: "Engineering" });
          await updateSpace.mutateAsync({ spaceId: spcId, input: { name: "Eng v2" } });
        };
      });
      return null;
    }

    const mounted = await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client1} queryClient={qc}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(() => loadedQueries, { label: "all SaaS queries loaded" });
    await act(async () => {
      await actions.runAll?.();
    });
    expect(called).toContain(`POST /api/v1/thread-bindings/${bindingId}/approve`);
    expect(called).toContain(`POST /api/v1/thread-bindings/${bindingId}/undo-approval`);
    expect(called).toContain(`POST /api/v1/thread-bindings/${bindingId}/steer`);
    expect(called).toContain("POST /api/v1/tokens");
    expect(called).toContain(`POST /api/v1/tokens/${tokenId}/revoke`);
    expect(called).toContain("POST /api/v1/spaces");
    expect(called).toContain(`PATCH /api/v1/spaces/${spcId}`);
    expect(qc.getQueryData(inkadeQueryKeys.space(spcId))).toBeDefined();

    // Switching workspaceId on InkadeSdkProvider clears QueryClient cache for tenant isolation!
    const client2 = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", workspaceId: asWorkspaceId("ws_2"), fetch: fetchFn });
    await mounted.rerender(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client2} queryClient={qc}>
          <div />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    expect(qc.getQueryData(inkadeQueryKeys.space(spcId))).toBeUndefined();
    expect(asWorkspaceInvitationId("winv_check")).toBe(asWorkspaceInvitationId("winv_check"));
  });

  test("useInkadeProjects and useInfiniteInkadeTasks aggregate and paginate the complete offline replica", async () => {
    const spaceId = asSpaceId("spc_p1_11_offline");
    const project = makeTestProject({
      id: asProjectId("prj_p1_11_offline"),
      spaceId,
      name: "P1-11 Offline",
      keyPrefix: "P11",
    });
    const tasks = Array.from({ length: 207 }, (_, index) => {
      const position = index + 1;
      return makeTestTask({
        id: asTaskId(`tsk_p1_11_offline_${String(position).padStart(3, "0")}`),
        spaceId,
        projectId: project.id,
        title: `P1-11 offline task ${position}`,
        orderKey: `a${String(position).padStart(6, "0")}`,
        completedAt: position > 200 ? FIXED_TEST_ISO : null,
      });
    });
    const replicaStore = new MemoryReplicaStore("test_p1_11_offline");
    await replicaStore.putMeta(makeBootstrappedMeta(207));
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("project", project.id, project, {
        spaceId,
        scopeRootType: "space",
        scopeRootId: spaceId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
      ...tasks.map((task) =>
        buildReplicaEntityRecord("task", task.id, task, {
          spaceId,
          scopeRootType: "task",
          scopeRootId: task.id,
          version: 1,
          updatedAt: FIXED_TEST_ISO,
        }),
      ),
    ]);

    const offlineEngine = createOfflineEngine(replicaStore);
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });
    const offlineQc = makeQueryClient();
    const projectBox: { current: { readonly data: readonly ProjectWithTaskStats[] | undefined } | null } = { current: null };
    const taskBox: { current: UseInfiniteInkadeTasksResult | null } = { current: null };

    function OfflineStatsHarness() {
      const projects = useInkadeProjects({ includeArchived: true });
      const taskPage = useInfiniteInkadeTasks(
        { projectId: project.id, includeCompleted: true },
        { pageSize: 100 },
      );
      useEffect(() => {
        projectBox.current = projects;
        taskBox.current = taskPage;
      });
      return null;
    }

    await renderNode(
      <QueryClientProvider client={offlineQc}>
        <InkadeSdkProvider client={offlineClient} queryClient={offlineQc}>
          <SyncEngineProvider engine={offlineEngine} replicaStore={replicaStore} queryClient={offlineQc}>
            <OfflineStatsHarness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(
      () => projectBox.current?.data?.[0]?.taskStats.totalTaskCount === 207,
      { label: "offline project stats" },
    );
    expect(projectBox.current?.data?.[0]?.taskStats).toEqual({
      totalTaskCount: 207,
      completedTaskCount: 7,
    });
    await waitForCondition(() => taskBox.current?.tasks.length === 100, {
      label: "offline task page 1",
    });
    expect(taskBox.current?.total).toBe(207);
    expect(taskBox.current?.hasNextPage).toBe(true);

    await act(async () => {
      await taskBox.current?.fetchNextPage();
    });
    await waitForCondition(() => taskBox.current?.tasks.length === 200, {
      label: "offline task page 2",
    });
    await act(async () => {
      await taskBox.current?.fetchNextPage();
    });
    await waitForCondition(() => taskBox.current?.tasks.length === 207, {
      label: "offline task page 3",
    });
    expect(taskBox.current?.hasNextPage).toBe(false);
    expect(taskBox.current?.tasks.at(-1)?.id).toBe(asTaskId("tsk_p1_11_offline_207"));
  });

  test("useSessionCapabilities exposes token admin without workspace owner elevation and strict read-only gates", async () => {
    const workspaceId = asWorkspaceId("ws_cap_hook");
    const tokenScope = {
      permission: "admin" as const,
      spaceIds: "*" as const,
      includeDescendants: true,
      denyHardDelete: true,
      allowGovernanceMutation: true,
    };
    const tokenWhoami: WhoAmIResponse = {
      workspaceId,
      principalKind: "token",
      tokenId: asApiTokenId("tok_cap_admin"),
      tokenName: "Admin Agent",
      userId: null,
      scope: tokenScope,
      visibleSpaces: [],
      effectiveSummary: summarizeEffectiveScope(tokenScope, []),
    };
    const viewerWhoami: WhoAmIResponse = {
      workspaceId,
      principalKind: "user",
      tokenId: null,
      tokenName: "Owner Session",
      userId: asUserId("usr_cap_viewer"),
      scope: resolveScopeForWorkspaceRole("viewer"),
      visibleSpaces: [],
      effectiveSummary: summarizeEffectiveScope(resolveScopeForWorkspaceRole("viewer"), []),
      workspaceRole: "viewer",
    };
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.resolve(jsonResponse({}, 500)),
    });
    const queryClient = makeQueryClient();
    const box: { current: ReturnType<typeof useSessionCapabilities> | null } = { current: null };

    function Harness({ whoami }: { readonly whoami: WhoAmIResponse }) {
      const caps = useSessionCapabilities({ whoami });
      useEffect(() => {
        box.current = caps;
      });
      return null;
    }

    const view = await renderNode(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <Harness whoami={tokenWhoami} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    expect(box.current?.isPending).toBe(false);
    expect(box.current?.whoami?.principalKind).toBe("token");
    expect(box.current?.isTokenPrincipal).toBe(true);
    expect(box.current?.workspaceRole).toBeNull();
    expect(box.current?.isWorkspaceOwner).toBe(false);
    expect(box.current?.canManageWorkspaceAsUser).toBe(false);
    expect(box.current?.canAdminTokens).toBe(true);
    expect(box.current?.isOperatorReadOnly).toBe(false);
    expect(box.current?.capabilities.isOperatorReadOnly).toBe(false);

    await view.rerender(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <Harness whoami={viewerWhoami} />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    expect(box.current?.isUserPrincipal).toBe(true);
    expect(box.current?.workspaceRole).toBe("viewer");
    expect(box.current?.canWriteContent).toBe(false);
    expect(box.current?.isOperatorReadOnly).toBe(true);
    expect(box.current?.canAdminTokens).toBe(false);
  });

  test("useInfiniteInkadeDocuments bridges a local replica cursor onto strict server cursors without 400 or duplicates", async () => {
    const wsId = asWorkspaceId("ws_bridge");
    const spcId = asSpaceId("spc_bridge");
    const d0 = makeTestDocument({ id: asDocumentId("doc_br_0"), workspaceId: wsId, spaceId: spcId, title: "Newer Server Doc", updatedAt: "2026-12-10T00:00:00.000Z" });
    const d1 = makeTestDocument({ id: asDocumentId("doc_br_1"), workspaceId: wsId, spaceId: spcId, title: "Doc 1", updatedAt: "2026-12-09T00:00:00.000Z" });
    const d2 = makeTestDocument({ id: asDocumentId("doc_br_2"), workspaceId: wsId, spaceId: spcId, title: "Doc 2", updatedAt: "2026-12-08T00:00:00.000Z" });
    const d3 = makeTestDocument({ id: asDocumentId("doc_br_3"), workspaceId: wsId, spaceId: spcId, title: "Doc 3", updatedAt: "2026-12-07T00:00:00.000Z" });
    const d4 = makeTestDocument({ id: asDocumentId("doc_br_4"), workspaceId: wsId, spaceId: spcId, title: "Doc 4", updatedAt: "2026-12-06T00:00:00.000Z" });
    const d5 = makeTestDocument({ id: asDocumentId("doc_br_5"), workspaceId: wsId, spaceId: spcId, title: "Doc 5", updatedAt: "2026-12-05T00:00:00.000Z" });
    const serverAll = [d0, d1, d2, d3, d4, d5];
    const sort = [
      { field: "pinned", dir: "desc" as const },
      { field: "updated_at", dir: "desc" as const },
      { field: "id", dir: "asc" as const },
    ];
    const serverFp = computeDocumentListFingerprint({
      scopeHash: computeBoundCursorScopeHash({ workspaceId: wsId }),
      spaceId: spcId,
      sort,
    });
    const replicaFp = computeDocumentListFingerprint({
      scopeHash: "replica",
      spaceId: spcId,
      sort,
    });
    const replicaCursorAfterD2 = encodeBoundCursor({
      domain: "documents",
      fingerprint: replicaFp,
      sort,
      key: [0, d2.updatedAt, d2.id],
    });
    const receivedCursors: (string | null)[] = [];
    const fetchFn: FetchLike = (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const cur = url.searchParams.get("cursor");
      receivedCursors.push(cur);
      const limit = Number(url.searchParams.get("limit") ?? "2");
      let remaining = serverAll;
      if (cur) {
        try {
          const decoded = decodeBoundCursor(cur, { domain: "documents", fingerprint: serverFp, sort, keyLength: 3 });
          const [, updatedAt, id] = decoded.key;
          remaining = serverAll.filter(
            (doc) => doc.updatedAt < String(updatedAt) || (doc.updatedAt === String(updatedAt) && doc.id > String(id)),
          );
        } catch {
          return Promise.resolve(
            jsonResponse({ error: { code: "VALIDATION_ERROR", message: "cross-scope cursor rejected" } }, 400),
          );
        }
      }
      const slice = remaining.slice(0, limit);
      const hasMore = remaining.length > limit;
      const last = slice[slice.length - 1];
      const nextCursor =
        hasMore && last
          ? encodeBoundCursor({ domain: "documents", fingerprint: serverFp, sort, key: [0, last.updatedAt, last.id] })
          : null;
      return Promise.resolve(
        jsonResponse({ documents: slice, total: serverAll.length, hasMore, nextCursor }),
      );
    };

    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchFn });
    const queryClient = makeQueryClient();
    const filter = { spaceId: spcId };
    queryClient.setQueryData(inkadeQueryKeys.infiniteDocuments(filter), {
      pages: [{ documents: [d1, d2], total: 5, hasMore: true, nextCursor: replicaCursorAfterD2 }],
      pageParams: [null],
    });
    const box: { current: UseInfiniteInkadeDocumentsResult | null } = { current: null };
    function Harness() {
      const res = useInfiniteInkadeDocuments(filter, { pageSize: 2, staleTime: Infinity });
      useEffect(() => {
        box.current = res;
      });
      return null;
    }
    await renderNode(
      <QueryClientProvider client={queryClient}>
        <InkadeSdkProvider client={client} queryClient={queryClient}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );
    await waitForCondition(() => box.current?.hasNextPage === true, { label: "seeded replica page 1" });
    await act(async () => {
      await box.current?.fetchNextPage();
    });
    await waitForCondition(() => (box.current?.documents.length ?? 0) >= 3, { label: "bridged page 2 loaded" });
    expect(receivedCursors).not.toContain(replicaCursorAfterD2);
    expect(box.current?.documents.map((d) => d.id)).toEqual([d1.id, d2.id, d3.id]);

    while (box.current?.hasNextPage) {
      const prevLen = box.current.documents.length;
      await act(async () => {
        await box.current?.fetchNextPage();
      });
      await waitForCondition(() => (box.current?.documents.length ?? 0) > prevLen, { label: "subsequent server page" });
    }
    expect(box.current?.documents.map((d) => d.id)).toEqual([d1.id, d2.id, d3.id, d4.id, d5.id]);
    expect(receivedCursors.every((cur) => cur !== replicaCursorAfterD2)).toBe(true);
  });

  test("C-P1-29: useInkadeProjects with includeArchived=true forces remote fetch even when online replica is fresh", async () => {
    const spaceId = asSpaceId("spc_p1_29_arch");
    const activeProj = makeTestProject({
      id: asProjectId("prj_p1_29_active"),
      spaceId,
      name: "Active Project",
      keyPrefix: "ACT",
      archivedAt: null,
    });
    const archivedProj = makeTestProject({
      id: asProjectId("prj_p1_29_archived"),
      spaceId,
      name: "Archived Project",
      keyPrefix: "ARC",
      archivedAt: FIXED_TEST_ISO,
    });

    const replicaStore = new MemoryReplicaStore("test_p1_29_online");
    await replicaStore.putMeta(makeBootstrappedMeta(10));
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("project", activeProj.id, activeProj, {
        spaceId,
        scopeRootType: "space",
        scopeRootId: spaceId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    const outboxStore = new MemoryOutboxStore("test_p1_29_online");
    const onlineEngine = new SyncEngine({
      namespace: "test_p1_29_online",
      clientId: "cli_p1_29",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      transport: {
        whoami: () => Promise.reject(new Error("unused")),
        pull: () => Promise.reject(new Error("unused")),
        push: () => Promise.reject(new Error("unused")),
        checksums: () => Promise.reject(new Error("unused")),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
    });
    await onlineEngine.start();

    const requestedUrls: string[] = [];
    const fetchArchived: FetchLike = (input) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(rawUrl);
      return Promise.resolve(jsonResponse({ projects: [activeProj, archivedProj] }));
    };
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: fetchArchived,
    });
    const qc = makeQueryClient();
    const box: { current: { readonly data: readonly ProjectWithTaskStats[] | undefined } | null } = {
      current: null,
    };

    function Harness() {
      const projects = useInkadeProjects({ includeArchived: true });
      useEffect(() => {
        box.current = projects;
      });
      return null;
    }

    await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <SyncEngineProvider
            engine={onlineEngine}
            replicaStore={replicaStore}
            outboxStore={outboxStore}
            queryClient={qc}
          >
            <Harness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(
      () => box.current?.data?.some((p) => p.id === archivedProj.id) === true,
      { label: "remote archived project visible" },
    );
    expect(requestedUrls.some((url) => url.includes("includeArchived=true"))).toBe(true);
    await onlineEngine.stop();
  });

  test("C-P1-29 (R1): local-first project create/update preserves remote archived projects in includeArchived=true cache", async () => {
    const spaceId = asSpaceId("spc_p1_29_preserve");
    const activeProj = makeTestProject({
      id: asProjectId("prj_p1_29_p_active"),
      spaceId,
      name: "Active P",
      keyPrefix: "APA",
      archivedAt: null,
    });
    const archivedProj: ProjectWithTaskStats = {
      ...makeTestProject({
        id: asProjectId("prj_p1_29_p_archived"),
        spaceId,
        name: "Remote Archived P",
        keyPrefix: "RPA",
        archivedAt: FIXED_TEST_ISO,
      }),
      taskStats: { totalTaskCount: 2, completedTaskCount: 1 },
    };

    const replicaStore = new MemoryReplicaStore("test_p1_29_preserve");
    await replicaStore.putMeta(makeBootstrappedMeta(5));
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("project", activeProj.id, activeProj, {
        spaceId,
        scopeRootType: "space",
        scopeRootId: spaceId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    const offlineEngine = createOfflineEngine(replicaStore);
    const qc = makeQueryClient();
    const archivedKey = inkadeQueryKeys.projects({ includeArchived: true });
    qc.setQueryData(archivedKey, [
      { ...activeProj, taskStats: { totalTaskCount: 0, completedTaskCount: 0 } },
      archivedProj,
    ]);

    let mutations!: ReturnType<typeof useLocalFirstProjectMutations>;
    function Harness() {
      mutations = useLocalFirstProjectMutations();
      return null;
    }

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: () => Promise.reject(new TypeError("offline")),
    });

    await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <SyncEngineProvider engine={offlineEngine} replicaStore={replicaStore} queryClient={qc}>
            <Harness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await mutations.create.mutateAsync({
        id: asProjectId("prj_p1_29_p_new"),
        input: { spaceId, name: "Created Offline P" },
      });
    });

    const cachedAfterCreate = qc.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey) ?? [];
    expect(cachedAfterCreate.some((p) => p.id === archivedProj.id)).toBe(true);
    expect(cachedAfterCreate.some((p) => p.name === "Created Offline P")).toBe(true);

    // Explicitly removing an archived project still evicts it from includeArchived=true cache.
    await act(async () => {
      await mutations.remove.mutateAsync(archivedProj.id);
    });
    const cachedAfterRemove = qc.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey) ?? [];
    expect(cachedAfterRemove.some((p) => p.id === archivedProj.id)).toBe(false);
  });

  test("C-P1-29 (R3): online local-first remove/archive/unarchive update caches deterministically without pre-push GET races", async () => {
    const spaceId = asSpaceId("spc_p1_29_r3");
    const activeProj = makeTestProject({
      id: asProjectId("prj_p1_29_r3_active"),
      spaceId,
      name: "R3 Active",
      keyPrefix: "R3A",
      archivedAt: null,
    });
    const remoteArchivedDelete: ProjectWithTaskStats = {
      ...makeTestProject({
        id: asProjectId("prj_p1_29_r3_del"),
        spaceId,
        name: "R3 Remote Archived Delete",
        keyPrefix: "R3D",
        archivedAt: FIXED_TEST_ISO,
      }),
      taskStats: { totalTaskCount: 1, completedTaskCount: 0 },
    };
    const remoteArchivedRestore: ProjectWithTaskStats = {
      ...makeTestProject({
        id: asProjectId("prj_p1_29_r3_res"),
        spaceId,
        name: "R3 Remote Archived Restore",
        keyPrefix: "R3R",
        archivedAt: FIXED_TEST_ISO,
      }),
      taskStats: { totalTaskCount: 0, completedTaskCount: 0 },
    };

    const replicaStore = new MemoryReplicaStore("test_p1_29_r3");
    await replicaStore.putMeta(makeBootstrappedMeta(5));
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("project", activeProj.id, activeProj, {
        spaceId,
        scopeRootType: "space",
        scopeRootId: spaceId,
        version: 1,
        updatedAt: FIXED_TEST_ISO,
      }),
    ]);

    const outboxStore = new MemoryOutboxStore("test_p1_29_r3");
    const onlineEngine = new SyncEngine({
      namespace: "test_p1_29_r3",
      clientId: "cli_p1_29_r3",
      replicaStore,
      outboxStore,
      leaderElector: new SingleTabLeaderElector(),
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      transport: {
        whoami: () => Promise.reject(new Error("unused")),
        pull: () => Promise.reject(new Error("unused")),
        push: () => Promise.reject(new Error("unused")),
        checksums: () => Promise.reject(new Error("unused")),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
    });
    await onlineEngine.start();

    let remoteGetCount = 0;
    const staleRemoteList = [
      { ...activeProj, taskStats: { totalTaskCount: 0, completedTaskCount: 0 } },
      remoteArchivedDelete,
      remoteArchivedRestore,
    ];
    const fetchR3: FetchLike = () => {
      remoteGetCount += 1;
      return Promise.resolve(jsonResponse({ projects: staleRemoteList }));
    };
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", fetch: fetchR3 });
    const qc = makeQueryClient();
    const activeKey = inkadeQueryKeys.projects({ includeArchived: false });
    const archivedKey = inkadeQueryKeys.projects({ includeArchived: true });
    const scopedArchivedKey = inkadeQueryKeys.projects({ spaceId, includeArchived: true });

    let mutations!: ReturnType<typeof useLocalFirstProjectMutations>;
    function Harness() {
      useInkadeProjects({ includeArchived: true });
      mutations = useLocalFirstProjectMutations();
      return null;
    }

    await renderNode(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client} queryClient={qc}>
          <SyncEngineProvider engine={onlineEngine} replicaStore={replicaStore} outboxStore={outboxStore} queryClient={qc}>
            <Harness />
          </SyncEngineProvider>
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await waitForCondition(
      () => qc.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey)?.length === 3,
      { label: "initial remote archived list loaded" },
    );
    qc.setQueryData(scopedArchivedKey, staleRemoteList);
    qc.setQueryData(activeKey, [{ ...activeProj, taskStats: { totalTaskCount: 0, completedTaskCount: 0 } }]);
    const getsBeforeMutations = remoteGetCount;

    // 1. Online delete of remote-archived project MUST NOT fire a pre-push GET or resurrect it.
    await act(async () => {
      await mutations.remove.mutateAsync(remoteArchivedDelete.id);
      await flushTick();
    });
    expect(remoteGetCount).toBe(getsBeforeMutations);
    expect(
      (qc.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey) ?? []).some(
        (p) => p.id === remoteArchivedDelete.id,
      ),
    ).toBe(false);
    expect(
      (qc.getQueryData<readonly ProjectWithTaskStats[]>(scopedArchivedKey) ?? []).some(
        (p) => p.id === remoteArchivedDelete.id,
      ),
    ).toBe(false);

    // 2. Online archive of active project removes it from includeArchived=false and keeps it archived in includeArchived=true.
    await act(async () => {
      await mutations.update.mutateAsync({ projectId: activeProj.id, patch: { archived: true } });
      await flushTick();
    });
    expect(remoteGetCount).toBe(getsBeforeMutations);
    expect(
      (qc.getQueryData<readonly ProjectWithTaskStats[]>(activeKey) ?? []).some(
        (p) => p.id === activeProj.id,
      ),
    ).toBe(false);
    expect(
      (qc.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey) ?? []).find(
        (p) => p.id === activeProj.id,
      )?.archivedAt,
    ).not.toBeNull();

    // 3. Online unarchive of remote-archived project (never in replicaStore or detail cache) immediately enters includeArchived=false.
    expect(await replicaStore.getEntity("project", remoteArchivedRestore.id)).toBeNull();
    expect(qc.getQueryData(inkadeQueryKeys.project(remoteArchivedRestore.id))).toBeUndefined();
    await act(async () => {
      await mutations.update.mutateAsync({
        projectId: remoteArchivedRestore.id,
        patch: { archived: false },
      });
      await flushTick();
    });
    expect(remoteGetCount).toBe(getsBeforeMutations);
    expect(
      (qc.getQueryData<readonly ProjectWithTaskStats[]>(activeKey) ?? []).some(
        (p) => p.id === remoteArchivedRestore.id,
      ),
    ).toBe(true);
    const archivedAfterRestore = qc.getQueryData<readonly ProjectWithTaskStats[]>(archivedKey) ?? [];
    expect(archivedAfterRestore.filter((p) => p.id === remoteArchivedRestore.id)).toHaveLength(1);
    expect(
      archivedAfterRestore.find((p) => p.id === remoteArchivedRestore.id)?.archivedAt,
    ).toBeNull();

    await onlineEngine.stop();
  });
});
