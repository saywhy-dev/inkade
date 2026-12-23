import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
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
});
