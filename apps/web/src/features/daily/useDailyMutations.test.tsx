import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asApprovalId,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  type AdeThreadBinding,
  type BatchOutlineNodesResult,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import {
  createInkadeClient,
  type DailyOutlineResponse,
  InkadeApiError,
  inkadeQueryKeys,
  OutlineBatchChunkError,
} from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider, toastManager } from "@inkade/ui";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { StreamDayCard } from "./StreamDayCard.tsx";
import { useDailyMutations } from "./useDailyMutations.ts";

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
    "HTMLButtonElement",
    "HTMLIFrameElement",
    "HTMLInputElement",
    "Event",
    "MouseEvent",
    "MutationObserver",
    "ResizeObserver",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) prev[k] = (globalThis as Record<string, unknown>)[k];
  Object.assign(dom.window, {
    matchMedia: () => ({
      matches: false,
      media: "",
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    HTMLButtonElement: dom.window.HTMLButtonElement,
    HTMLIFrameElement: dom.window.HTMLIFrameElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    MutationObserver: dom.window.MutationObserver,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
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

function makeDailyDoc(id: string, date: string): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_daily"),
    kind: "outline",
    title: date,
    slug: date,
    dailyDate: date,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: [],
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: `${date}T00:00:00.000Z`,
    updatedAt: `${date}T00:00:00.000Z`,
  };
}

function makeNode(id: string, documentId: string, text: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId(documentId),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: text,
    contentText: text,
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    deletedAt: null,
  };
}

describe("useDailyMutations cross-day cache isolation", () => {
  it("rolls back day 1 cache slot on error without touching day 2 cache after switching date", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const day1 = "2026-12-03";
      const day2 = "2026-12-04";
      const doc1 = makeDailyDoc("doc_day1", day1);
      const doc2 = makeDailyDoc("doc_day2", day2);
      const node1 = makeNode("node_day1", doc1.id, "Day 1 task");
      const node2 = makeNode("node_day2", doc2.id, "Day 2 task");

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day1), {
        document: doc1,
        nodes: [node1],
        created: false,
      });
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day2), {
        document: doc2,
        nodes: [node2],
        created: false,
      });

      let rejectUpdate!: (err: Error) => void;
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.tasks.update = () =>
        new Promise((_, reject) => {
          rejectUpdate = reject;
        });

      let currentMutate!: ReturnType<typeof useDailyMutations>["updateNodeMutation"]["mutate"];

      function Harness({ activeDate, dailyDoc }: { activeDate: string; dailyDoc: DocumentRecord }) {
        const { t } = useInkadeTranslation();
        const mutations = useDailyMutations({
          t,
          activeDate,
          dailyDoc,
          docsById: new Map(),
          prevOutlineDocId: null,
          rolloverTodos: [],
          dismissRollover: () => {},
          quotingDocId: null,
          setQuotingDocId: () => {},
          setExtraRolloverDatesById: () => {},
          setSchedulePopoverTaskId: () => {},
          setRecentApprovalIds: () => {},
          setSteeringDraftById: () => {},
        });
        currentMutate = mutations.updateNodeMutation.mutate;
        return <div />;
      }

      const renderHarness = (activeDate: string, dailyDoc: DocumentRecord) => {
        act(() => {
          root.render(
            <InkadeI18nProvider>
              <QueryClientProvider client={queryClient}>
                <ToastProvider>
                  <InkadeSdkProvider client={client}>
                    <Harness activeDate={activeDate} dailyDoc={dailyDoc} />
                  </InkadeSdkProvider>
                </ToastProvider>
              </QueryClientProvider>
            </InkadeI18nProvider>,
          );
        });
      };

      renderHarness(day1, doc1);

      // Start optimistic mutation on day 1
      await act(async () => {
        currentMutate({ nodeId: node1.id, patch: { checked: true } });
        await Promise.resolve();
      });

      // Switch activeDate to day 2 before request completes
      renderHarness(day2, doc2);

      // Fail day 1 mutation
      await act(async () => {
        rejectUpdate(new Error("Network error"));
        await Promise.resolve();
        await Promise.resolve();
      });

      const day1Cache = queryClient.getQueryData<DailyOutlineResponse>(
        inkadeQueryKeys.dailyOutline(day1),
      );
      const day2Cache = queryClient.getQueryData<DailyOutlineResponse>(
        inkadeQueryKeys.dailyOutline(day2),
      );

      expect(day1Cache?.nodes[0]?.checked).toBe(false);
      expect(day2Cache?.document.id).toBe(doc2.id);
      expect(day2Cache?.nodes[0]?.id).toBe(node2.id);
    } finally {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
        root.unmount();
      });
      cleanup();
    }
  });
});

describe("useDailyMutations rollover, defer, batch chunk recovery & approval error recovery", () => {
  it("carries over full subtrees, task attributes, and sourceBindingId without duplicating parent+child selection", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });

    try {
      const prevDate = "2026-12-03";
      const todayDate = "2026-12-04";
      const prevDoc = makeDailyDoc("doc_prev", prevDate);
      const todayDoc = makeDailyDoc("doc_today", todayDate);

      const parentNode: OutlineNode = {
        ...makeNode("n_parent", prevDoc.id, "Parent task"),
        orderKey: "a0",
        priority: "p1",
        dueDate: "2026-12-10",
        durationMin: 60,
        recurrenceRule: "weekly",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        scheduledDate: prevDate,
        authorId: asUserId("usr_1"),
        sourceBindingId: asThreadBindingId("bnd_parent"),
      };
      const childTodo: OutlineNode = {
        ...makeNode("n_child", prevDoc.id, "Child subtask"),
        parentNodeId: parentNode.id,
        orderKey: "a0",
        priority: "p2",
        dueDate: "2026-12-08",
      };
      const childNote: OutlineNode = {
        ...makeNode("n_note", prevDoc.id, "Plain context note"),
        parentNodeId: parentNode.id,
        orderKey: "a1",
        checked: null,
      };
      const allPrevNodes = [parentNode, childTodo, childNote];

      queryClient.setQueryData(inkadeQueryKeys.outlineNodes(prevDoc.id), allPrevNodes);
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(todayDate), {
        document: todayDoc,
        nodes: [],
        created: false,
      });

      const batchCalls: Array<{
        readonly documentId?: string | undefined;
        readonly operations: readonly OutlineBatchOperation[];
      }> = [];
      let failTargetBatch = false;

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.outlineNodes.batch = (input) => {
        batchCalls.push({ documentId: input.documentId, operations: input.operations });
        if (failTargetBatch && input.documentId === todayDoc.id) {
          return Promise.reject(new Error("Target batch failed"));
        }
        return Promise.resolve({
          documentId: input.documentId ?? todayDoc.id,
          tempIdMap: {},
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [],
        });
      };

      let rolloverMutateAsync!: ReturnType<typeof useDailyMutations>["rolloverSelectedMutation"]["mutateAsync"];
      function Harness() {
        const { t } = useInkadeTranslation();
        const mutations = useDailyMutations({
          t,
          activeDate: todayDate,
          dailyDoc: todayDoc,
          docsById: new Map(),
          prevOutlineDocId: prevDoc.id,
          rolloverTodos: [parentNode, childTodo],
          dismissRollover: () => {},
          quotingDocId: null,
          setQuotingDocId: () => {},
          setExtraRolloverDatesById: () => {},
          setSchedulePopoverTaskId: () => {},
          setRecentApprovalIds: () => {},
          setSteeringDraftById: () => {},
        });
        rolloverMutateAsync = mutations.rolloverSelectedMutation.mutateAsync;
        return <div />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider locale="en-US">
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

      // Selecting both parentNode and childTodo must clone subtree only once
      await act(async () => {
        await rolloverMutateAsync([parentNode.id, childTodo.id]);
      });

      expect(batchCalls).toHaveLength(2);
      expect(batchCalls[0]?.documentId).toBe(todayDoc.id);
      expect(batchCalls[0]?.operations).toHaveLength(3);
      expect(batchCalls[0]?.operations[0]).toMatchObject({
        op: "create",
        parentNodeId: null,
        contentMarkdown: "Parent task",
        priority: "p1",
        dueDate: "2026-12-10",
        durationMin: 60,
        recurrenceRule: "weekly",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        scheduledDate: todayDate,
        authorId: asUserId("usr_1"),
        sourceBindingId: asThreadBindingId("bnd_parent"),
      });
      expect(batchCalls[0]?.operations[1]).toMatchObject({
        op: "create",
        parentNodeId: batchCalls[0]?.operations[0] && "tempId" in batchCalls[0].operations[0]
          ? batchCalls[0].operations[0].tempId
          : undefined,
        contentMarkdown: "Child subtask",
        checked: false,
        priority: "p2",
        dueDate: "2026-12-08",
        scheduledDate: todayDate,
      });
      expect(batchCalls[0]?.operations[2]).toMatchObject({
        op: "create",
        contentMarkdown: "Plain context note",
        checked: null,
      });
      expect("scheduledDate" in (batchCalls[0]?.operations[2] ?? {})).toBe(false);

      expect(batchCalls[1]?.documentId).toBe(prevDoc.id);
      expect(batchCalls[1]?.operations).toEqual([
        { op: "update", nodeId: parentNode.id, rolledOverToDocId: todayDoc.id },
        { op: "update", nodeId: childTodo.id, rolledOverToDocId: todayDoc.id },
        { op: "update", nodeId: childNote.id, rolledOverToDocId: todayDoc.id },
      ]);

      // When target batch fails, source nodes must NOT be marked rolledOverToDocId
      batchCalls.length = 0;
      failTargetBatch = true;
      let targetError: unknown = null;
      await act(async () => {
        try {
          await rolloverMutateAsync([parentNode.id]);
        } catch (err) {
          targetError = err;
        }
      });
      expect(targetError).toBeInstanceOf(Error);
      expect((targetError as Error).message).toBe("Target batch failed");
      expect(batchCalls).toHaveLength(1);
      expect(batchCalls[0]?.documentId).toBe(todayDoc.id);
    } finally {
      queryClient.clear();
      await act(async () => {
        root.unmount();
        await new Promise((r) => setTimeout(r, 0));
      });
      cleanup();
    }
  });

  it("recovers committed partialResult on OutlineBatchChunkError in useDailyMutations and StreamDayCard, and preserves deferNode attributes", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const toastCalls: Array<{ title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title });
      return origAdd(opts);
    }) as typeof toastManager.add;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
    });

    try {
      const day1 = "2026-12-03";
      const day2 = "2026-12-04";
      const doc1 = makeDailyDoc("doc_d1", day1);
      const doc2 = makeDailyDoc("doc_d2", day2);
      const existingNode: OutlineNode = {
        ...makeNode("n_base", doc1.id, "Base node"),
        priority: "p1",
        dueDate: "2026-12-09",
        sourceBindingId: asThreadBindingId("bnd_defer"),
      };
      const partialNode = makeNode("n_real_chunk1", doc1.id, "Chunk 1 saved");

      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day1), {
        document: doc1,
        nodes: [existingNode],
        created: false,
      });

      const deferBatches: Array<{
        readonly documentId?: string | undefined;
        readonly operations: readonly OutlineBatchOperation[];
      }> = [];
      let mode: "chunkError" | "deferOk" | "deferFail" = "chunkError";

      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.threadBindings.list = () => Promise.resolve([]);
      client.documents.getDaily = () =>
        Promise.resolve({
          document: doc2,
          nodes: [],
          created: false,
        });
      client.outlineNodes.batch = (input) => {
        if (mode === "chunkError") {
          return Promise.reject(
            new OutlineBatchChunkError("Chunk 2/2 failed", {
              cause: new Error("500"),
              failedChunkIndex: 1,
              totalChunks: 2,
              operationCount: 400,
              partialResult: {
                documentId: input.documentId ?? doc1.id,
                tempIdMap: { temp_pm_1: partialNode.id },
                created: [partialNode],
                updated: [],
                moved: [],
                deletedIds: [],
                nodes: [existingNode, partialNode],
              },
            }),
          );
        }
        deferBatches.push({ documentId: input.documentId, operations: input.operations });
        if (mode === "deferFail" && input.documentId === doc2.id) {
          return Promise.reject(new Error("Defer write failed"));
        }
        return Promise.resolve({
          documentId: input.documentId ?? doc1.id,
          tempIdMap: {},
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [existingNode],
        });
      };

      let handleBatchMutate!: ReturnType<typeof useDailyMutations>["handleBatchMutate"];
      let handleDeferNode!: ReturnType<typeof useDailyMutations>["handleDeferNode"];

      function Harness() {
        const { t } = useInkadeTranslation();
        const mutations = useDailyMutations({
          t,
          activeDate: day1,
          dailyDoc: doc1,
          docsById: new Map(),
          prevOutlineDocId: null,
          rolloverTodos: [],
          dismissRollover: () => {},
          quotingDocId: null,
          setQuotingDocId: () => {},
          setExtraRolloverDatesById: () => {},
          setSchedulePopoverTaskId: () => {},
          setRecentApprovalIds: () => {},
          setSteeringDraftById: () => {},
        });
        handleBatchMutate = mutations.handleBatchMutate;
        handleDeferNode = mutations.handleDeferNode;
        return (
          <StreamDayCard
            allDocs={[]}
            dayDate={day1}
            onClickTag={() => {}}
            onDeferNode={mutations.handleDeferNode}
            onDispatch={() => {}}
            onFocusDay={() => {}}
            onMarkBindingRead={() => {}}
            onOpenBinding={() => {}}
            onOpenDate={() => {}}
            onOpenDocument={() => {}}
            onPromote={() => {}}
            onUnbindBinding={() => {}}
            rolloverDocDatesById={new Map()}
            todayStr={day1}
            workspaceTags={[]}
          />
        );
      }

      act(() => {
        root.render(
          <InkadeI18nProvider locale="en-US">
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

      const partialRes = (await handleBatchMutate([])) as BatchOutlineNodesResult | undefined;
      expect(partialRes?.tempIdMap).toEqual({ temp_pm_1: partialNode.id });
      expect(queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day1))?.nodes).toEqual([
        existingNode,
        partialNode,
      ]);
      expect(String(toastCalls[0]?.title)).toContain("partially saved");

      mode = "deferOk";
      const deferRes = await handleDeferNode(doc1.id, day1, [existingNode], existingNode, "tomorrow");
      expect(deferRes).toEqual({ targetDocId: doc2.id, targetDate: day2 });
      expect(deferBatches[0]?.documentId).toBe(doc2.id);
      expect(deferBatches[0]?.operations[0]).toMatchObject({
        op: "create",
        priority: "p1",
        dueDate: "2026-12-09",
        sourceBindingId: asThreadBindingId("bnd_defer"),
        scheduledDate: day2,
      });

      deferBatches.length = 0;
      mode = "deferFail";
      const failedDeferRes = await handleDeferNode(doc1.id, day1, [existingNode], existingNode, "tomorrow");
      expect(failedDeferRes).toBeUndefined();
      expect(deferBatches).toHaveLength(1);
    } finally {
      toastManager.add = origAdd;
      queryClient.clear();
      await act(async () => {
        root.unmount();
        await new Promise((r) => setTimeout(r, 0));
      });
      cleanup();
    }
  });

  it("rolls back ApprovalCard in DailyFocusRail when approve request rejects with HTTP 500", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const toastCalls: Array<{ title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title });
      return origAdd(opts);
    }) as typeof toastManager.add;

    try {
      initInkadeI18n("en-US");
      const todayDate = "2026-12-04";
      const dailyDoc = makeDailyDoc("doc_focus", todayDate);
      const binding: AdeThreadBinding = {
        id: asThreadBindingId("bnd_approve_1"),
        workspaceId: asWorkspaceId("ws_1"),
        documentId: dailyDoc.id,
        nodeId: null,
        selectionAnchor: null,
        adeKind: "codex",
        externalWorkspaceId: null,
        externalThreadId: "thr_approve",
        deepLink: null,
        title: "Apply schema migration",
        status: "waiting_input",
        lastSummary: null,
        unreadResult: false,
        lastSyncedAt: "2026-12-04T09:00:00.000Z",
        createdAt: "2026-12-04T09:00:00.000Z",
        pendingApproval: {
          id: asApprovalId("apr_500"),
          action: "Run SQLite migration",
          risk: "high",
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        },
      };

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });

      let rejectApprove!: (err: Error) => void;
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.threadBindings.approve = () =>
        new Promise((_, reject) => {
          rejectApprove = reject;
        });

      function Harness() {
        const { t } = useInkadeTranslation();
        const mutations = useDailyMutations({
          t,
          activeDate: todayDate,
          dailyDoc,
          docsById: new Map(),
          prevOutlineDocId: null,
          rolloverTodos: [],
          dismissRollover: () => {},
          quotingDocId: null,
          setQuotingDocId: () => {},
          setExtraRolloverDatesById: () => {},
          setSchedulePopoverTaskId: () => {},
          setRecentApprovalIds: () => {},
          setSteeringDraftById: () => {},
        });

        const fakeState = {
          t,
          navigation: { openDocument: () => {}, openInbox: () => {} },
          isReadOnly: false,
          activeDate: todayDate,
          todayStr: todayDate,
          focusRailOpen: true,
          dailyQuery: { isPending: false, isError: false },
          allDocsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
          allBindingsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
          dailyDoc,
          spaces: [],
          docsById: new Map(),
          setViewMode: () => {},
          setHighlightedNodeId: () => {},
          focusRailTasks: [],
          scheduleBuckets: { today: [], morning: [], afternoon: [], evening: [] },
          totalPlannedMinutes: 0,
          pendingAdeBindings: [binding],
          unreadAgentDocsCount: 0,
          createdTodayDocs: [],
          serendipityPicks: [],
          serendipitySectionRef: { current: null },
          setSerendipitySeedOffset: () => {},
          quotingDocId: null,
          schedulePopoverTaskId: null,
          setSchedulePopoverTaskId: () => {},
          steeringDraftById: {},
          setSteeringDraftById: () => {},
          steeringModeById: {},
          setSteeringModeById: () => {},
          ...mutations,
        };

        return <DailyFocusRail state={fakeState as unknown as Parameters<typeof DailyFocusRail>[0]["state"]} />;
      }

      act(() => {
        root.render(
          <InkadeI18nProvider locale="en-US">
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

      const approveBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Approve"),
      );
      expect(approveBtn).toBeDefined();

      await act(async () => {
        approveBtn!.click();
        await Promise.resolve();
      });

      // While pending, optimistic confirmation shows; once HTTP 500 rejects, UI must roll back
      expect(container.querySelector('[data-approval-decision="approved"]')).not.toBeNull();

      await act(async () => {
        rejectApprove(new InkadeApiError(500, "INTERNAL_ERROR", "Server exploded"));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(container.querySelector('[data-approval-decision="approved"]')).toBeNull();
      const restoredApproveBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Approve"),
      );
      expect(restoredApproveBtn).toBeDefined();
      expect(String(toastCalls[0]?.title)).toContain("Failed to submit approval");
    } finally {
      toastManager.add = origAdd;
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
        root.unmount();
      });
      cleanup();
    }
  });
});
