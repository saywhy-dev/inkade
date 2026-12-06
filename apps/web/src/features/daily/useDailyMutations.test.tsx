import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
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
import { useInkadeTranslation } from "@inkade/i18n";
import {
  type DailyOutlineResponse,
  InkadeApiError,
  inkadeQueryKeys,
  OutlineBatchChunkError,
} from "@inkade/sdk";
import { toastManager } from "@inkade/ui";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { StreamDayCard } from "./StreamDayCard.tsx";
import { useDailyMutations } from "./useDailyMutations.ts";

const FIXED_NOW_MS = Date.parse("2026-12-04T09:00:00.000Z");

function makeDailyDoc(id: string, date: string): DocumentRecord {
  return makeTestDoc({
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
    properties: null,
    createdAt: `${date}T00:00:00.000Z`,
    updatedAt: `${date}T00:00:00.000Z`,
  });
}

function makeNode(id: string, documentId: string, text: string): OutlineNode {
  return makeTestNode({
    id: asOutlineNodeId(id),
    documentId: asDocumentId(documentId),
    contentMarkdown: text,
    contentText: text,
    checked: false,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
  });
}

describe("useDailyMutations cross-day cache isolation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("rolls back day 1 cache slot on error without touching day 2 cache after switching date", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const day1 = "2026-12-03";
    const day2 = "2026-12-04";
    const doc1 = makeDailyDoc("doc_day1", day1);
    const doc2 = makeDailyDoc("doc_day2", day2);
    const node1 = makeNode("node_day1", doc1.id, "Day 1 task");
    const node2 = makeNode("node_day2", doc2.id, "Day 2 task");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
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
    const client = createTestInkadeClient();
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

    const handle = await renderWithApp(<Harness activeDate={day1} dailyDoc={doc1} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // Start optimistic mutation on day 1
      await act(async () => {
        currentMutate({ nodeId: node1.id, patch: { checked: true } });
        await Promise.resolve();
      });

      // Switch activeDate to day 2 before request completes
      await handle.rerender(<Harness activeDate={day2} dailyDoc={doc2} />);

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
      await handle.unmount();
    }
  });
});

describe("useDailyMutations rollover, defer, batch chunk recovery & approval error recovery", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("carries over full subtrees, task attributes, and sourceBindingId without duplicating parent+child selection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });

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

    const client = createTestInkadeClient();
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

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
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
        parentNodeId:
          batchCalls[0]?.operations[0] && "tempId" in batchCalls[0].operations[0]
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
      await handle.unmount();
    }
  });

  it("recovers committed partialResult on OutlineBatchChunkError in useDailyMutations and StreamDayCard, and preserves deferNode attributes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastCalls: Array<{ title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title });
      return origAdd(opts);
    }) as typeof toastManager.add;

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });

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

    const client = createTestInkadeClient();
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

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const partialRes = (await handleBatchMutate([])) as BatchOutlineNodesResult | undefined;
      expect(partialRes?.tempIdMap).toEqual({ temp_pm_1: partialNode.id });
      expect(
        queryClient.getQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day1))?.nodes,
      ).toEqual([existingNode, partialNode]);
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
      const failedDeferRes = await handleDeferNode(
        doc1.id,
        day1,
        [existingNode],
        existingNode,
        "tomorrow",
      );
      expect(failedDeferRes).toBeUndefined();
      expect(deferBatches).toHaveLength(1);
    } finally {
      toastManager.add = origAdd;
      await handle.unmount();
    }
  });

  it("rolls back ApprovalCard in DailyFocusRail when approve request rejects with HTTP 500", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Date.now = () => FIXED_NOW_MS;

    const toastCalls: Array<{ title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ title: opts.title });
      return origAdd(opts);
    }) as typeof toastManager.add;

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
        expiresAt: new Date(FIXED_NOW_MS + 120_000).toISOString(),
      },
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });

    let rejectApprove!: (err: Error) => void;
    const client = createTestInkadeClient();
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

      return (
        <DailyFocusRail
          state={fakeState as unknown as Parameters<typeof DailyFocusRail>[0]["state"]}
        />
      );
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const container = harness.container;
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
      await handle.unmount();
    }
  });
});
