import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  projectYesterdayRolloverTasks,
  type DocumentRecord,
  type OutlineBatchOperation,
  type OutlineNode,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
  makeTestTask,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { appendRolloverOriginBacklink } from "./daily-outline-helpers.ts";
import { DailyFocusRail } from "./DailyFocusRail.tsx";
import { useDailyMutations } from "./useDailyMutations.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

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

describe("Web Daily yesterday rollover tasks & origin backlink", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("appends origin date backlink once without duplicating existing markers", () => {
    expect(appendRolloverOriginBacklink("Follow up invoice", "2026-12-22")).toBe(
      "Follow up invoice ([[2026-12-22]])",
    );
    expect(
      appendRolloverOriginBacklink("Follow up invoice ([[2026-12-22]])", "2026-12-22"),
    ).toBe("Follow up invoice ([[2026-12-22]])");
    expect(appendRolloverOriginBacklink("Note", null)).toBe("Note");
    expect(appendRolloverOriginBacklink("", "2026-12-22")).toBe("[[2026-12-22]]");
  });

  it("renders original yesterday & overdue tasks without auto-cloning or auto-rescheduling, and patches only scheduledDate on explicit click", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const todayDate = "2026-12-23";
    const dailyDoc = makeDailyDoc("doc_today", todayDate);
    const yesterdayTask = makeTestTask({
      id: asTaskId("tsk_yest"),
      spaceId: dailyDoc.spaceId,
      title: "Send draft contract",
      scheduledDate: "2026-12-22",
      scheduledEndDate: "2026-12-22",
      dueDate: "2026-12-28",
      dueTimeMin: 1020,
      version: 3,
    });
    const overdueTask = makeTestTask({
      id: asTaskId("tsk_old"),
      spaceId: dailyDoc.spaceId,
      title: "Renew domain",
      scheduledDate: "2026-12-19",
      dueDate: "2026-12-20",
      dueTimeMin: null,
      version: 1,
    });
    const projected = projectYesterdayRolloverTasks({
      activeDate: todayDate,
      candidates: [yesterdayTask, overdueTask],
    });

    const updateCalls: Array<{
      readonly id: string;
      readonly patch: Readonly<Record<string, unknown>>;
    }> = [];
    const createCalls: unknown[] = [];
    const client = createTestInkadeClient();
    client.tasks.update = (id, patch) => {
      updateCalls.push({ id, patch: { ...patch } });
      return Promise.resolve({
        ...yesterdayTask,
        scheduledDate:
          patch.scheduledDate !== undefined ? patch.scheduledDate : yesterdayTask.scheduledDate,
        scheduledEndDate:
          patch.scheduledEndDate !== undefined
            ? patch.scheduledEndDate
            : (yesterdayTask.scheduledEndDate ?? null),
      });
    };
    client.tasks.create = (input) => {
      createCalls.push(input);
      return Promise.resolve(yesterdayTask);
    };

    const openedTaskIds: string[] = [];

    function Harness() {
      const { t } = useInkadeTranslation();
      const mutations = useDailyMutations({
        t,
        activeDate: todayDate,
        dailyDoc,
        spaces: [makeTestSpace({ id: dailyDoc.spaceId })],
        prevOutlineDocId: null,
        prevOutlineDate: null,
        rolloverTodos: [],
        dismissRollover: () => {},
        quotingDocId: null,
        setQuotingDocId: () => {},
        setExtraRolloverDatesById: () => {},
        setRecentApprovalIds: () => {},
        setSteeringDraftById: () => {},
      });

      const railState = {
        t,
        navigation: {
          openDocument: () => undefined,
          openInbox: () => undefined,
          openProject: () => undefined,
          openTasks: () => undefined,
        },
        isReadOnly: false,
        activeDate: todayDate,
        todayStr: todayDate,
        focusRailOpen: true,
        dailyQuery: { isPending: false, isError: false },
        allDocsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
        dailyDoc,
        spaces: [],
        focusRailTasks: [],
        scheduleBuckets: { morning: [], afternoon: [], evening: [], unslotted: [] },
        totalPlannedMinutes: 0,
        yesterdayRolloverTasks: projected,
        unreadAgentDocsCount: 0,
        createdTodayDocs: [],
        serendipityPicks: [],
        quotingDocId: null,
        schedulePopoverTaskId: null,
        setSchedulePopoverTaskId: () => {},
        openTaskDetail: (taskId: TaskRecord["id"]) => openedTaskIds.push(taskId),
        ...mutations,
      } as unknown as DailyWorkspaceState;

      return <DailyFocusRail state={railState} />;
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container, client });
    try {
      const section = harness.container.querySelector('[data-testid="daily-yesterday-rollover-section"]');
      expect(section).not.toBeNull();
      expect(section?.textContent).toContain("Send draft contract");
      expect(section?.textContent).toContain("Scheduled 2026-12-22");
      expect(section?.textContent).toContain("Due 2026-12-28 17:00");
      expect(section?.textContent).toContain("Overdue since 2026-12-19");
      // Strictly no auto-clone or auto-reschedule on render
      expect(createCalls).toHaveLength(0);
      expect(updateCalls).toHaveLength(0);

      const openBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="daily-yesterday-rollover-open-${yesterdayTask.id}"]`,
      );
      expect(openBtn).not.toBeNull();
      act(() => {
        openBtn?.click();
      });
      expect(openedTaskIds).toEqual([yesterdayTask.id]);

      const scheduleBtn = harness.container.querySelector<HTMLButtonElement>(
        `[data-testid="daily-yesterday-rollover-schedule-${yesterdayTask.id}"]`,
      );
      expect(scheduleBtn).not.toBeNull();
      await act(async () => {
        scheduleBtn?.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(createCalls).toHaveLength(0);
      expect(updateCalls).toHaveLength(1);
      expect(updateCalls[0]?.id).toBe(yesterdayTask.id);
      expect(updateCalls[0]?.patch).toEqual({
        scheduledDate: todayDate,
        scheduledEndDate: null,
      });
      expect("dueDate" in (updateCalls[0]?.patch ?? {})).toBe(false);
      expect("dueTimeMin" in (updateCalls[0]?.patch ?? {})).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("preserves [[sourceDate]] origin backlink on root outline node only during manual rollover", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevDate = "2026-12-22";
    const todayDate = "2026-12-23";
    const prevDoc = makeDailyDoc("doc_prev", prevDate);
    const todayDoc = makeDailyDoc("doc_today", todayDate);
    const parentNode: OutlineNode = makeTestNode({
      id: asOutlineNodeId("n_parent"),
      documentId: prevDoc.id,
      orderKey: "a0",
      contentMarkdown: "Review proposal",
      contentText: "Review proposal",
      checked: false,
    });
    const childNode: OutlineNode = makeTestNode({
      id: asOutlineNodeId("n_child"),
      documentId: prevDoc.id,
      parentNodeId: parentNode.id,
      orderKey: "a0",
      contentMarkdown: "Check appendix",
      contentText: "Check appendix",
      checked: false,
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(prevDoc.id), [parentNode, childNode]);
    queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(todayDate), {
      document: todayDoc,
      nodes: [],
      created: false,
    });

    const batchCalls: Array<{
      readonly documentId?: string | undefined;
      readonly operations: readonly OutlineBatchOperation[];
    }> = [];
    const client = createTestInkadeClient();
    client.outlineNodes.batch = (input) => {
      batchCalls.push({ documentId: input.documentId, operations: input.operations });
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
        spaces: [makeTestSpace({ id: todayDoc.spaceId })],
        prevOutlineDocId: prevDoc.id,
        prevOutlineDate: prevDate,
        rolloverTodos: [parentNode, childNode],
        dismissRollover: () => {},
        quotingDocId: null,
        setQuotingDocId: () => {},
        setExtraRolloverDatesById: () => {},
        setRecentApprovalIds: () => {},
        setSteeringDraftById: () => {},
      });
      rolloverMutateAsync = mutations.rolloverSelectedMutation.mutateAsync;
      return null;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await act(async () => {
        await rolloverMutateAsync([parentNode.id, childNode.id]);
      });

      expect(batchCalls).toHaveLength(2);
      const targetOps = batchCalls[0]?.operations ?? [];
      expect(targetOps).toHaveLength(2);
      expect(targetOps[0]).toMatchObject({
        op: "create",
        parentNodeId: null,
        contentMarkdown: "Review proposal ([[2026-12-22]])",
      });
      expect(targetOps[1]).toMatchObject({
        op: "create",
        contentMarkdown: "Check appendix",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("appends [[sourceDate]] origin backlink idempotently on root nodes after rolloverAllMutation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevDate = "2026-12-22";
    const todayDate = "2026-12-23";
    const prevDoc = makeDailyDoc("doc_prev", prevDate);
    const todayDoc = makeDailyDoc("doc_today", todayDate);
    const rolledRoot: OutlineNode = makeTestNode({
      id: asOutlineNodeId("n_rolled_root"),
      documentId: todayDoc.id,
      orderKey: "a0",
      contentMarkdown: "Finish report",
      contentText: "Finish report",
      checked: false,
    });
    const rolledChild: OutlineNode = makeTestNode({
      id: asOutlineNodeId("n_rolled_child"),
      documentId: todayDoc.id,
      parentNodeId: rolledRoot.id,
      orderKey: "a0",
      contentMarkdown: "Double-check charts",
      contentText: "Double-check charts",
      checked: false,
    });

    const batchCalls: Array<{
      readonly documentId?: string | undefined;
      readonly operations: readonly OutlineBatchOperation[];
    }> = [];
    const client = createTestInkadeClient();
    client.outlineNodes.rollover = () => Promise.resolve([rolledRoot, rolledChild]);
    client.outlineNodes.batch = (input) => {
      batchCalls.push({ documentId: input.documentId, operations: input.operations });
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

    let rolloverAllMutateAsync!: ReturnType<typeof useDailyMutations>["rolloverAllMutation"]["mutateAsync"];
    function Harness() {
      const { t } = useInkadeTranslation();
      const mutations = useDailyMutations({
        t,
        activeDate: todayDate,
        dailyDoc: todayDoc,
        spaces: [makeTestSpace({ id: todayDoc.spaceId })],
        prevOutlineDocId: prevDoc.id,
        prevOutlineDate: prevDate,
        rolloverTodos: [],
        dismissRollover: () => {},
        quotingDocId: null,
        setQuotingDocId: () => {},
        setExtraRolloverDatesById: () => {},
        setRecentApprovalIds: () => {},
        setSteeringDraftById: () => {},
      });
      rolloverAllMutateAsync = mutations.rolloverAllMutation.mutateAsync;
      return null;
    }

    const handle = await renderWithApp(<Harness />, { container: harness.container, client });
    try {
      await act(async () => {
        await rolloverAllMutateAsync();
      });

      expect(batchCalls).toHaveLength(1);
      expect(batchCalls[0]?.documentId).toBe(todayDoc.id);
      expect(batchCalls[0]?.operations).toEqual([
        {
          op: "update",
          nodeId: rolledRoot.id,
          contentMarkdown: "Finish report ([[2026-12-22]])",
        },
      ]);
    } finally {
      await handle.unmount();
    }
  });

  it("warns when rollover backlink batch fails instead of swallowing it silently", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevDate = "2026-12-22";
    const todayDate = "2026-12-23";
    const prevDoc = makeDailyDoc("doc_prev_warn", prevDate);
    const todayDoc = makeDailyDoc("doc_today_warn", todayDate);
    const rolledRoot: OutlineNode = makeTestNode({
      id: asOutlineNodeId("n_rolled_warn"),
      documentId: todayDoc.id,
      orderKey: "a0",
      contentMarkdown: "Finish report",
      contentText: "Finish report",
      checked: false,
    });
    const client = createTestInkadeClient();
    client.outlineNodes.rollover = () => Promise.resolve([rolledRoot]);
    client.outlineNodes.batch = () => Promise.reject(new Error("backlink write failed"));
    const warningSpy = spyOn(inkadeNotifier, "warning");
    let rolloverAllMutateAsync!: ReturnType<typeof useDailyMutations>["rolloverAllMutation"]["mutateAsync"];
    function Harness() {
      const { t } = useInkadeTranslation();
      const mutations = useDailyMutations({
        t,
        activeDate: todayDate,
        dailyDoc: todayDoc,
        spaces: [makeTestSpace({ id: todayDoc.spaceId })],
        prevOutlineDocId: prevDoc.id,
        prevOutlineDate: prevDate,
        rolloverTodos: [],
        dismissRollover: () => {},
        quotingDocId: null,
        setQuotingDocId: () => {},
        setExtraRolloverDatesById: () => {},
        setRecentApprovalIds: () => {},
        setSteeringDraftById: () => {},
      });
      rolloverAllMutateAsync = mutations.rolloverAllMutation.mutateAsync;
      return null;
    }
    const handle = await renderWithApp(<Harness />, { container: harness.container, client });
    try {
      await act(async () => {
        await rolloverAllMutateAsync();
      });
      expect(warningSpy).toHaveBeenCalled();
      expect(String(warningSpy.mock.calls[0]?.[0] ?? "")).toContain("origin backlinks failed");
    } finally {
      warningSpy.mockRestore();
      await handle.unmount();
    }
  });

  it("compensates by deleting cloned target nodes when rollover second-phase source marking fails", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevDate = "2026-12-22";
    const todayDate = "2026-12-23";
    const prevDoc = makeDailyDoc("doc_prev_comp", prevDate);
    const todayDoc = makeDailyDoc("doc_today_comp", todayDate);
    const parentNode: OutlineNode = makeTestNode({
      id: asOutlineNodeId("n_comp_parent"),
      documentId: prevDoc.id,
      orderKey: "a0",
      contentMarkdown: "Parent item",
      contentText: "Parent item",
      checked: false,
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(prevDoc.id), [parentNode]);
    queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(todayDate), {
      document: todayDoc,
      nodes: [],
      created: false,
    });
    const batchCalls: Array<{ readonly documentId?: string | undefined; readonly operations: readonly OutlineBatchOperation[] }> = [];
    const client = createTestInkadeClient();
    client.outlineNodes.batch = (input) => {
      batchCalls.push({ documentId: input.documentId, operations: input.operations });
      if (input.documentId === prevDoc.id) {
        return Promise.reject(new Error("mark source failed"));
      }
      if (batchCalls.length === 1) {
        return Promise.resolve({
          documentId: input.documentId ?? todayDoc.id,
          tempIdMap: { rollover_1: asOutlineNodeId("n_cloned_comp") },
          created: [makeTestNode({ id: asOutlineNodeId("n_cloned_comp"), documentId: todayDoc.id })],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [],
        });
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
        spaces: [makeTestSpace({ id: todayDoc.spaceId })],
        prevOutlineDocId: prevDoc.id,
        prevOutlineDate: prevDate,
        rolloverTodos: [parentNode],
        dismissRollover: () => {},
        quotingDocId: null,
        setQuotingDocId: () => {},
        setExtraRolloverDatesById: () => {},
        setRecentApprovalIds: () => {},
        setSteeringDraftById: () => {},
      });
      rolloverMutateAsync = mutations.rolloverSelectedMutation.mutateAsync;
      return null;
    }
    const handle = await renderWithApp(<Harness />, { container: harness.container, client, queryClient });
    try {
      await act(async () => {
        try {
          await rolloverMutateAsync([parentNode.id]);
        } catch {
          // expected second-phase failure
        }
      });
      expect(batchCalls).toHaveLength(3);
      expect(batchCalls[2]?.documentId).toBe(todayDoc.id);
      expect(batchCalls[2]?.operations).toEqual([
        { op: "delete", nodeId: asOutlineNodeId("n_cloned_comp") },
      ]);
    } finally {
      await handle.unmount();
    }
  });

  it("compensates by deleting cloned target nodes when defer source marking fails", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const sourceDate = "2026-12-23";
    const sourceDoc = makeDailyDoc("doc_defer_src", sourceDate);
    const targetDate = "2026-12-24";
    const targetDoc = makeDailyDoc("doc_defer_tgt", targetDate);
    const node = makeTestNode({
      id: asOutlineNodeId("n_defer_src"),
      documentId: sourceDoc.id,
      orderKey: "a0",
      contentMarkdown: "Carry me",
      contentText: "Carry me",
      checked: false,
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(sourceDate), {
      document: sourceDoc,
      nodes: [node],
      created: false,
    });
    const batchCalls: Array<{ readonly documentId?: string | undefined; readonly operations: readonly OutlineBatchOperation[] }> = [];
    const client = createTestInkadeClient();
    client.documents.getDaily = () =>
      Promise.resolve({ document: targetDoc, nodes: [], created: false });
    client.outlineNodes.batch = (input) => {
      batchCalls.push({ documentId: input.documentId, operations: input.operations });
      if (input.documentId === sourceDoc.id) {
        return Promise.reject(new Error("mark defer source failed"));
      }
      if (batchCalls.length === 1) {
        return Promise.resolve({
          documentId: input.documentId ?? targetDoc.id,
          tempIdMap: { defer_1: asOutlineNodeId("n_cloned_defer") },
          created: [makeTestNode({ id: asOutlineNodeId("n_cloned_defer"), documentId: targetDoc.id })],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [],
        });
      }
      return Promise.resolve({
        documentId: input.documentId ?? targetDoc.id,
        tempIdMap: {},
        created: [],
        updated: [],
        moved: [],
        deletedIds: [],
        nodes: [],
      });
    };
    let handleDeferNode!: ReturnType<typeof useDailyMutations>["handleDeferNode"];
    function Harness() {
      const { t } = useInkadeTranslation();
      const mutations = useDailyMutations({
        t,
        activeDate: sourceDate,
        dailyDoc: sourceDoc,
        spaces: [makeTestSpace({ id: sourceDoc.spaceId })],
        prevOutlineDocId: null,
        rolloverTodos: [],
        dismissRollover: () => {},
        quotingDocId: null,
        setQuotingDocId: () => {},
        setExtraRolloverDatesById: () => {},
        setRecentApprovalIds: () => {},
        setSteeringDraftById: () => {},
      });
      handleDeferNode = mutations.handleDeferNode;
      return null;
    }
    const handle = await renderWithApp(<Harness />, { container: harness.container, client, queryClient });
    try {
      await act(async () => {
        await handleDeferNode(sourceDoc.id, sourceDate, [node], node, "tomorrow");
      });
      expect(batchCalls).toHaveLength(3);
      expect(batchCalls[2]?.documentId).toBe(targetDoc.id);
      expect(batchCalls[2]?.operations).toEqual([
        { op: "delete", nodeId: asOutlineNodeId("n_cloned_defer") },
      ]);
    } finally {
      await handle.unmount();
    }
  });

  it("omits duplicate due date when rollover sourceDate equals originalDueDate", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const todayDate = "2026-12-23";
    const dailyDoc = makeDailyDoc("doc_today_dup", todayDate);
    const sameDayNoTime = makeTestTask({
      id: asTaskId("tsk_same_day"),
      spaceId: dailyDoc.spaceId,
      title: "Same day task",
      scheduledDate: "2026-12-22",
      dueDate: "2026-12-22",
      dueTimeMin: null,
    });
    const sameDayWithTime = makeTestTask({
      id: asTaskId("tsk_same_day_time"),
      spaceId: dailyDoc.spaceId,
      title: "Same day timed task",
      scheduledDate: "2026-12-22",
      dueDate: "2026-12-22",
      dueTimeMin: 900,
    });
    const projected = projectYesterdayRolloverTasks({
      activeDate: todayDate,
      candidates: [sameDayNoTime, sameDayWithTime],
    });
    function Harness() {
      const { t } = useInkadeTranslation();
      const railState = {
        t,
        navigation: { openDocument: () => undefined, openInbox: () => undefined, openProject: () => undefined, openTasks: () => undefined },
        isReadOnly: false,
        activeDate: todayDate,
        todayStr: todayDate,
        focusRailOpen: true,
        dailyQuery: { isPending: false, isError: false },
        allDocsQuery: { isPending: false, isError: false, refetch: () => Promise.resolve() },
        dailyDoc,
        spaces: [],
        focusRailTasks: [],
        scheduleBuckets: { morning: [], afternoon: [], evening: [], unslotted: [] },
        totalPlannedMinutes: 0,
        yesterdayRolloverTasks: projected,
        unreadAgentDocsCount: 0,
        createdTodayDocs: [],
        serendipityPicks: [],
        quotingDocId: null,
        schedulePopoverTaskId: null,
        setSchedulePopoverTaskId: () => {},
        scheduleTaskForTodayMutation: { isPending: false, mutate: () => {} },
        toggleFocusTaskMutation: { mutate: () => {} },
      } as unknown as DailyWorkspaceState;
      return <DailyFocusRail state={railState} />;
    }
    const handle = await renderWithApp(<Harness />, { container: harness.container });
    try {
      expect(harness.container.querySelector(`[data-testid="daily-yesterday-rollover-due-${sameDayNoTime.id}"]`)).toBeNull();
      const timedDue = harness.container.querySelector(`[data-testid="daily-yesterday-rollover-due-${sameDayWithTime.id}"]`);
      expect(timedDue?.textContent).toBe("Due 15:00");
    } finally {
      await handle.unmount();
    }
  });
});
