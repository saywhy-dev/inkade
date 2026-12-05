import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type BatchRollbackResult,
  type DocumentRecord,
  type Space,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider, toastManager } from "@inkade/ui";
import { InboxQueuePane } from "./InboxQueuePane.tsx";
import { InboxView } from "./InboxView.tsx";
import { useBriefingJobs } from "./useBriefingJobs.ts";
import { useInboxTriage } from "./useInboxTriage.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "KeyboardEvent",
    "Event",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) prev[k] = (globalThis as Record<string, unknown>)[k];
  const noopResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  if (!dom.window.Element.prototype.getAnimations) {
    dom.window.Element.prototype.getAnimations = () => [];
  }
  Object.defineProperty(dom.window, "matchMedia", {
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    }),
    configurable: true,
    writable: true,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    KeyboardEvent: dom.window.KeyboardEvent,
    Event: dom.window.Event,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: noopResizeObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    dom,
    cleanup: () => {
      for (const k of keys) (globalThis as Record<string, unknown>)[k] = prev[k];
      dom.window.close();
    },
  };
}

function makeClip(id: string, title: string, snoozedUntil: string | null = null): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title,
    slug: id,
    dailyDate: null,
    contentMarkdown: title,
    contentText: title,
    excerpt: title,
    tags: [],
    properties: null,
    triage: snoozedUntil ? { archived: false, snoozedUntil, markedUnread: false } : undefined,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-04T08:00:00.000Z",
    updatedAt: "2026-12-04T09:00:00.000Z",
  };
}

describe("useInboxTriage selection race & minute snooze clock", () => {
  it("removes vars.itemId instead of newly selected item when archive resolves after switching selection", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const inboxSpace: Space = {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Inbox",
        slug: "inbox",
        icon: "inbox",
        color: "slate",
        defaultKind: "clip",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const researchSpace: Space = {
        ...inboxSpace,
        id: asSpaceId("spc_research"),
        name: "Research",
        slug: "research",
      };
      const doc1 = makeClip("doc_clip_1", "Clip One");
      const doc2 = makeClip("doc_clip_2", "Clip Two");

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: {
          permission: "admin",
          spaceIds: "*",
          tagAllowlist: "*",
          allowedKinds: ["outline", "article", "clip"],
          denyHardDelete: false,
        },
      });
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace]);
      queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
      queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

      let resolveArchive!: (doc: DocumentRecord) => void;
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }));
          }
          if (url.includes("/documents/doc_clip_1")) {
            return Promise.resolve(new Response(JSON.stringify({ document: doc1 }), { status: 200 }));
          }
          if (url.includes("/documents/doc_clip_2")) {
            return Promise.resolve(new Response(JSON.stringify({ document: doc2 }), { status: 200 }));
          }
          if (url.includes("/briefings/runs")) {
            return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
          }
          if (url.includes("/audit-logs/batches")) {
            return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
          }
          if (url.includes("/thread-bindings")) {
            return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("[]", { status: 200 }));
        },
      });
      client.documents.update = () =>
        new Promise<DocumentRecord>((resolve) => {
          resolveArchive = resolve;
        });

      let latestTriage!: ReturnType<typeof useInboxTriage>;

      function Harness() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        latestTriage = useInboxTriage({
          initialTab: "clips",
          initialItemId: "clip:doc_clip_1",
          scrollToIndexRef,
        });
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_1");

      // Start archiving clip 1
      await act(async () => {
        latestTriage.archiveOutMutation.mutate(doc1);
        await Promise.resolve();
      });

      // Before archive resolves, user switches selection to clip 2
      act(() => {
        latestTriage.setSelectedItemId("clip:doc_clip_2");
      });
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_2");

      // Archive for doc_clip_1 finishes
      await act(async () => {
        resolveArchive({
          ...doc1,
          spaceId: researchSpace.id,
          triage: { archived: true, snoozedUntil: null, markedUnread: false },
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      // Must animate-exit clip:doc_clip_1 (NOT clip:doc_clip_2) and keep clip:doc_clip_2 selected!
      expect(latestTriage.exitingItemIds.has("clip:doc_clip_1")).toBe(true);
      expect(latestTriage.exitingItemIds.has("clip:doc_clip_2")).toBe(false);
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_2");
    } finally {
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });

  it("resurfaces snoozed documents automatically when the 60s clock ticks past snoozedUntil", () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const realDateNow = Date.now;
    const realSetInterval = dom.window.setInterval;
    const intervalCallbacks: Array<() => void> = [];
    let currentNow = Date.parse("2026-12-04T10:00:00.000Z");

    Date.now = () => currentNow;
    dom.window.setInterval = ((cb: () => void, ms?: number) => {
      if (ms === 60_000) {
        intervalCallbacks.push(cb);
      }
      return 1;
    }) as typeof dom.window.setInterval;
    dom.window.clearInterval = () => {};

    try {
      const inboxSpace: Space = {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Inbox",
        slug: "inbox",
        icon: "inbox",
        color: "slate",
        defaultKind: "clip",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const snoozedClip = makeClip(
        "doc_snoozed",
        "Snoozed Clip",
        "2026-12-04T10:00:30.000Z",
      );

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: {
          permission: "admin",
          spaceIds: "*",
          tagAllowlist: "*",
          allowedKinds: ["outline", "article", "clip"],
          denyHardDelete: false,
        },
      });
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
      queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [snoozedClip]);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
      queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }));
          }
          if (url.includes("/briefings/runs")) {
            return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
          }
          if (url.includes("/audit-logs/batches")) {
            return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
          }
          if (url.includes("/thread-bindings")) {
            return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("[]", { status: 200 }));
        },
      });

      let latestTriage!: ReturnType<typeof useInboxTriage>;
      function Harness() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        latestTriage = useInboxTriage({
          initialTab: "clips",
          scrollToIndexRef,
        });
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={queryClient}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      expect(latestTriage.snoozedItems.length).toBe(1);
      expect(latestTriage.unifiedItems.length).toBe(0);

      // Advance clock past snoozedUntil and fire 60s interval ticks
      currentNow = Date.parse("2026-12-04T10:01:00.000Z");
      act(() => {
        for (const cb of intervalCallbacks) cb();
      });

      expect(latestTriage.snoozedItems.length).toBe(0);
      expect(latestTriage.unifiedItems.some((item) => item.id === "clip:doc_snoozed")).toBe(true);
    } finally {
      Date.now = realDateNow;
      dom.window.setInterval = realSetInterval;
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });
});

describe("PR-14 Inbox & Briefings remediation regressions", () => {
  it("never shows success toast when briefing/inbox batch rollback has conflicts or 0 rolledBackCount", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const toastCalls: Array<{ type?: string | undefined; title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ type: opts.type, title: opts.title });
      return origAdd(opts);
    }) as typeof toastManager.add;

    let queryClient: QueryClient | undefined;
    try {
      const batchId = asAuditBatchId("bat_test_1");
      let nextRollbackResult: BatchRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 0,
        conflicts: [
          {
            documentId: asDocumentId("doc_c1"),
            documentTitle: "Edited Note",
            conflictReason: "Human edited after batch",
            conflictingAuditIds: [asAuditLogId("aud_1")],
            latestHumanEditAt: "2026-12-04T11:00:00.000Z",
          },
        ],
        items: [],
      };

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(
              new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }),
            );
          }
          if (url.includes("/briefings/jobs")) {
            return Promise.resolve(new Response(JSON.stringify({ jobs: [], presets: [] }), { status: 200 }));
          }
          if (url.includes("/briefings/runs")) {
            return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
          }
          if (url.includes("/audit-logs/batches")) {
            return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
          }
          if (url.includes("/thread-bindings")) {
            return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
          }
          if (url.includes("/tokens")) {
            return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
          }
          if (url.includes("/briefings/runs")) {
            return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
          }
          if (url.includes("/audit-logs/batches")) {
            return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
          }
          if (url.includes("/thread-bindings")) {
            return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("[]", { status: 200 }));
        },
      });
      client.auditLogs.rollbackBatch = () => Promise.resolve(nextRollbackResult);

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", allowedKinds: ["article"], denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.spaces(false), []);
      qc.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
      qc.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      qc.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
      qc.setQueryData(inkadeQueryKeys.auditBatches(20), []);
      qc.setQueryData(inkadeQueryKeys.briefingJobs(), { jobs: [], presets: [] });
      qc.setQueryData(inkadeQueryKeys.contextPacks(), []);

      let briefingsState!: ReturnType<typeof useBriefingJobs>;
      let triageState!: ReturnType<typeof useInboxTriage>;

      function Harness() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        briefingsState = useBriefingJobs();
        triageState = useInboxTriage({ scrollToIndexRef });
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      // 1. rolledBackCount === 0 && conflicts.length > 0 -> error toast, never success
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("error");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 2. rolledBackCount > 0 && conflicts.length > 0 -> warning toast, never success
      toastCalls.length = 0;
      nextRollbackResult = { ...nextRollbackResult, rolledBackCount: 2 };
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("warning");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 3. rolledBackCount === 0 && conflicts.length === 0 -> info toast, never success
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 3,
        conflicts: [],
        items: [],
      };
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("info");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 4. force: true on Inbox undoBatchMutation with 0 rolled back and conflicts -> error toast
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 0,
        conflicts: [
          {
            documentId: asDocumentId("doc_c1"),
            documentTitle: "Edited Note",
            conflictReason: "Locked",
            conflictingAuditIds: [asAuditLogId("aud_2")],
            latestHumanEditAt: "2026-12-04T11:00:00.000Z",
          },
        ],
        items: [],
      };
      await act(async () => {
        await triageState.undoBatchMutation.mutateAsync({ batchId, force: true });
      });
      expect(toastCalls[0]?.type).toBe("error");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 5. Clean rollback (conflicts === 0 && rolledBackCount > 0) -> success toast
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 2,
        skippedAlreadyReversedCount: 0,
        conflicts: [],
        items: [],
      };
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("success");
    } finally {
      toastManager.add = origAdd;
      await queryClient?.cancelQueries();
      act(() => {
        root.unmount();
        queryClient?.clear();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      cleanup();
    }
  });

  it("blocks false Inbox Zero when docs/threadBindings/briefingRuns return HTTP 500 and renders retry alert", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const inboxSpace: Space = {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Inbox",
        slug: "inbox",
        icon: "inbox",
        color: "slate",
        defaultKind: "clip",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };

      let failQueueEndpoint = true;
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(
              new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }),
            );
          }
          if (url.includes("/spaces")) {
            return Promise.resolve(new Response(JSON.stringify({ spaces: [inboxSpace] }), { status: 200 }));
          }
          if (failQueueEndpoint && (url.includes("/api/v1/documents") || url.includes("/thread-bindings") || url.includes("/briefings/runs"))) {
            return Promise.resolve(new Response(JSON.stringify({ error: "Internal Server Error" }), { status: 500 }));
          }
          if (url.includes("/api/v1/documents")) {
            return Promise.resolve(new Response(JSON.stringify({ documents: [], total: 0, hasMore: false }), { status: 200 }));
          }
          if (url.includes("/thread-bindings")) {
            return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
          }
          if (url.includes("/briefings/runs")) {
            return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
          }
          if (url.includes("/audit-logs/batches")) {
            return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("{}", { status: 200 }));
        },
      });

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", allowedKinds: ["article", "clip"], denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);

      let latestTriage!: ReturnType<typeof useInboxTriage>;
      function TriageProbe() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        latestTriage = useInboxTriage({ scrollToIndexRef });
        return null;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <TriageProbe />
                  <InboxView />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      for (let i = 0; i < 25 && !latestTriage.isQueueSourcesError; i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }

      expect(latestTriage.isQueueSourcesError).toBe(true);
      expect(latestTriage.isEmptyInboxZero).toBe(false);
      expect(container.textContent).not.toContain("Inbox Zero");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Failed to load Inbox");

      // Clicking Retry in InboxView refetches failed queries and recovers when server returns 200
      failQueueEndpoint = false;
      const viewRetryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Retry"),
      );
      expect(viewRetryBtn).toBeDefined();
      act(() => {
        viewRetryBtn!.click();
      });
      for (let i = 0; i < 25 && latestTriage.isQueueSourcesError; i += 1) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 15));
        });
      }
      expect(latestTriage.isQueueSourcesError).toBe(false);
      expect(latestTriage.isEmptyInboxZero).toBe(true);
      expect(container.textContent).toContain("Inbox Zero");

      // Also verify standalone InboxQueuePane blocks Inbox Zero when isError is true
      let retriedStandalone = false;
      act(() => {
        const paneScrollRef = { current: null };
        root.render(
          <InkadeI18nProvider>
            <InboxQueuePane
              activeTab="exceptions"
              clearReadPending={false}
              exitingItemIds={new Set()}
              filterText=""
              filteredItems={[]}
              isError
              isLoading={false}
              onChangeFilterText={() => {}}
              onChangeTab={() => {}}
              onClearRead={() => {}}
              onOpenQuickCapture={() => {}}
              onRetry={() => {
                retriedStandalone = true;
              }}
              onSelectItem={() => {}}
              scrollToIndexRef={paneScrollRef}
              selectedItemId={null}
              snoozedCount={0}
              tabCounts={{ all: 0, exceptions: 0, digest: 0, clips: 0, snoozed: 0 }}
            />
          </InkadeI18nProvider>,
        );
      });
      expect(container.textContent).not.toContain("Inbox Zero");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("Failed to load Inbox");
      const retryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Retry"),
      );
      expect(retryBtn).toBeDefined();
      act(() => {
        retryBtn!.click();
      });
      expect(retriedStandalone).toBe(true);
    } finally {
      await queryClient?.cancelQueries();
      act(() => {
        root.unmount();
        queryClient?.clear();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      cleanup();
    }
  });

  it("compensates committed updates in clearReadMutation and orphan article in convertToArticleMutation", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    let queryClient: QueryClient | undefined;

    try {
      const inboxSpace: Space = {
        id: asSpaceId("spc_inbox"),
        workspaceId: asWorkspaceId("ws_1"),
        parentId: null,
        name: "Inbox",
        slug: "inbox",
        icon: "inbox",
        color: "slate",
        defaultKind: "clip",
        sortOrder: 0,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const researchSpace: Space = {
        ...inboxSpace,
        id: asSpaceId("spc_research"),
        name: "Research",
        slug: "research",
      };
      const doc1 = makeClip("doc_read_1", "Read Clip One");
      const doc2 = makeClip("doc_read_2", "Read Clip Two");

      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient = qc;
      qc.setQueryData(inkadeQueryKeys.whoami(), {
        principalId: "usr_1",
        scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", allowedKinds: ["article", "clip"], denyHardDelete: false },
      });
      qc.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace]);
      qc.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
      qc.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      qc.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
      qc.setQueryData(inkadeQueryKeys.auditBatches(20), []);

      const updateCalls: Array<{ id: string; input: unknown }> = [];
      const deleteCalls: Array<{ id: string; hard?: boolean | undefined }> = [];
      const trashCalls: string[] = [];
      let invalidateSpyCount = 0;

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/whoami")) {
            return Promise.resolve(new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), { status: 200 }));
          }
          if (url.includes("/briefings/runs")) {
            return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
          }
          if (url.includes("/audit-logs/batches")) {
            return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
          }
          if (url.includes("/thread-bindings")) {
            return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
          }
          if (url.includes("/workspace/summary")) {
            return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
          }
          return Promise.resolve(new Response("[]", { status: 200 }));
        },
      });
      client.documents.update = (id, input) => {
        updateCalls.push({ id, input });
        if (id === doc2.id) return Promise.reject(new Error("Second clip failed"));
        return Promise.resolve({ ...doc1, spaceId: researchSpace.id });
      };
      client.documents.create = (input) =>
        Promise.resolve({
          ...doc1,
          id: asDocumentId("doc_orphan_article"),
          kind: "article",
          spaceId: input.spaceId,
          title: input.title ?? "",
        });
      client.documents.trash = (id) => {
        trashCalls.push(id);
        if (id === doc1.id) return Promise.reject(new Error("Trash source clip failed"));
        return Promise.resolve({ ...doc1, id, trashedAt: "2026-12-04T12:00:00.000Z" });
      };
      client.documents.delete = (id, opts) => {
        deleteCalls.push({ id, hard: opts?.hard });
        return Promise.resolve({ deleted: true, id });
      };

      const origInvalidate = qc.invalidateQueries.bind(qc);
      qc.invalidateQueries = (...args: Parameters<typeof origInvalidate>) => {
        invalidateSpyCount += 1;
        return origInvalidate(...args);
      };

      let latestTriage!: ReturnType<typeof useInboxTriage>;
      function Harness() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
        return null;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <QueryClientProvider client={qc}>
              <ToastProvider>
                <InkadeSdkProvider client={client}>
                  <Harness />
                </InkadeSdkProvider>
              </ToastProvider>
            </QueryClientProvider>
          </InkadeI18nProvider>,
        );
      });

      // 1. clearReadMutation fails on 2nd doc -> compensates 1st doc back to inboxSpace + archived:false
      let clearReadRejected = false;
      await act(async () => {
        try {
          await latestTriage.clearReadMutation.mutateAsync();
        } catch {
          clearReadRejected = true;
        }
      });
      expect(clearReadRejected).toBe(true);
      expect(updateCalls).toEqual([
        { id: doc1.id, input: { spaceId: researchSpace.id, triage: { archived: true } } },
        { id: doc2.id, input: { spaceId: researchSpace.id, triage: { archived: true } } },
        { id: doc1.id, input: { spaceId: inboxSpace.id, triage: { archived: false } } },
      ]);
      expect(invalidateSpyCount).toBeGreaterThan(0);

      // 2. convertToArticleMutation fails on trash(doc1) -> compensates orphan article via delete(hard:true)
      const invBeforeConvert = invalidateSpyCount;
      let convertRejected = false;
      await act(async () => {
        try {
          await latestTriage.convertToArticleMutation.mutateAsync(doc1);
        } catch {
          convertRejected = true;
        }
      });
      expect(convertRejected).toBe(true);
      expect(deleteCalls).toEqual([{ id: "doc_orphan_article", hard: true }]);
      expect(invalidateSpyCount).toBeGreaterThan(invBeforeConvert);

      // 3. When delete(hard:true) fails (e.g. 403), falls back to trash(article.id)
      deleteCalls.length = 0;
      trashCalls.length = 0;
      client.documents.delete = () => Promise.reject(new Error("403 hard delete forbidden"));
      convertRejected = false;
      await act(async () => {
        try {
          await latestTriage.convertToArticleMutation.mutateAsync(doc1);
        } catch {
          convertRejected = true;
        }
      });
      expect(convertRejected).toBe(true);
      expect(trashCalls).toEqual([doc1.id, "doc_orphan_article"]);
    } finally {
      await queryClient?.cancelQueries();
      act(() => {
        root.unmount();
        queryClient?.clear();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      cleanup();
    }
  });
});
