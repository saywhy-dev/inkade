import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type TaskRecord,
} from "@inkade/core";
import type { ListTasksParams } from "@inkade/sdk";
import type { PaginatedTaskListResponse } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TasksView } from "./TasksView.tsx";

interface Fixture {
  readonly tasks: TaskRecord[];
  readonly p1: TaskRecord;
  readonly calls: readonly ListTasksParams[];
}

function make207Tasks(): Fixture {
  const tasks: TaskRecord[] = [];
  for (let i = 1; i <= 207; i += 1) {
    const isP1 = i === 207;
    tasks.push(
      makeTestTask({
        id: asTaskId(`tsk_${i}`),
        taskKey: `RD-${i}`,
        title: isP1 ? "RD-207 unique P1" : `RD-${i} routine`,
        priority: isP1 ? "p1" : "p3",
        orderKey: `a${String(i).padStart(4, "0")}`,
        spaceId: asSpaceId("spc_research"),
        statusId: asWorkflowStateId("wfs_todo"),
      }),
    );
  }
  return { tasks, p1: tasks[206]!, calls: [] };
}

function createP1Client(
  fixture: Fixture,
  options: { readonly delayFirstP1Ms?: number; readonly emptyWithHasMore?: boolean } = {},
) {
  const calls: ListTasksParams[] = [];
  const client = createTestInkadeClient();
  client.spaces.list = () => Promise.resolve([makeTestSpace()]);
  client.documents.list = () => Promise.resolve([]);
  client.savedViews.list = () => Promise.resolve([]);
  client.workflows.listStates = () => Promise.resolve([makeTestWorkflowState()]);
  client.projects.list = () => Promise.resolve([]);
  client.threadBindings.list = () => Promise.resolve([]);
  client.tasks.listPage = async (params: ListTasksParams = {}) => {
    calls.push(params);
    if (options.delayFirstP1Ms && calls.length === 1) {
      await new Promise((resolve) => setTimeout(resolve, options.delayFirstP1Ms));
    }
    if (options.emptyWithHasMore) {
      return {
        tasks: [],
        total: fixture.tasks.length,
        hasMore: true,
        nextCursor: "cur_empty_more",
      } satisfies PaginatedTaskListResponse;
    }
    const rules = decodeFilterRulesFromParam(params.filterRules);
    const priorityRule = rules.find((rule) => rule.dimId === "priority");
    const expectedPriority = priorityRule?.values[0] ?? params.priority;
    const matched = fixture.tasks.filter(
      (task) => expectedPriority === undefined || task.priority === expectedPriority,
    );
    const start = params.cursor ? Number.parseInt(params.cursor.replace(/^cur_/, ""), 10) || 0 : 0;
    const limit = params.limit ?? 50;
    const slice = matched.slice(start, start + limit);
    const next = start + slice.length;
    const hasMore = next < matched.length;
    return {
      tasks: slice,
      total: matched.length,
      hasMore,
      nextCursor: hasMore ? `cur_${next}` : null,
    } satisfies PaginatedTaskListResponse;
  };
  return { client, calls };
}

const p1Filter = encodeFilterRulesToParam([{ dimId: "priority", operator: "is", values: ["p1"] }]);
const p2Filter = encodeFilterRulesToParam([{ dimId: "priority", operator: "is", values: ["p2"] }]);

describe("P1-10 task center filter pushdown (207 tasks, unique P1 on last page)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("direct URL with priority=p1 finds RD-207 on the first page instead of reporting no matches", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const fixture = make207Tasks();
    const { client, calls } = createP1Client(fixture);
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <TasksView urlState={{ filter: p1Filter, status: "open", group: "all" }} />,
      { client, queryClient },
    );
    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("RD-207 unique P1") === true,
        { label: "unique P1 task from direct filter URL" },
      );
      const sentRules = decodeFilterRulesFromParam(calls[0]?.filterRules);
      expect(sentRules).toContainEqual({ dimId: "priority", operator: "is", values: ["p1"] });
      expect(harness.container.textContent).not.toContain("No matching tasks");
    } finally {
      await handle.unmount();
    }
  });

  it("a late response from a stale filter never overwrites the current filter result", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const fixture = make207Tasks();
    const withP2 = makeTestTask({ id: asTaskId("tsk_p2"), taskKey: "RD-P2", title: "unique P2", priority: "p2" });
    fixture.tasks.push(withP2);
    const { client } = createP1Client(fixture, { delayFirstP1Ms: 250 });
    const handle = await renderWithApp(
      <TasksView urlState={{ filter: p1Filter, status: "open", group: "all" }} />,
      { client, queryClient: createTestQueryClient() },
    );
    try {
      await act(async () => {
        await handle.rerender(
          <TasksView urlState={{ filter: p2Filter, status: "open", group: "all" }} />,
        );
      });
      await waitForCondition(
        () => harness!.container.textContent?.includes("unique P2") === true,
        { label: "newest filter result rendered" },
      );
      expect(harness.container.textContent).not.toContain("RD-207 unique P1");
    } finally {
      await handle.unmount();
    }
  });

  it("switching project/clearing filters and re-entering the same filtered URL still finds RD-207", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const fixture = make207Tasks();
    const { client } = createP1Client(fixture);
    const handle = await renderWithApp(
      <TasksView urlState={{ status: "open", group: "all" }} />,
      { client, queryClient: createTestQueryClient() },
    );
    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("RD-1 routine") === true,
        { label: "unfiltered first page" },
      );
      await act(async () => {
        await handle.rerender(
          <TasksView urlState={{ filter: p1Filter, status: "open", group: "all" }} />,
        );
      });
      await waitForCondition(
        () => harness!.container.textContent?.includes("RD-207 unique P1") === true,
        { label: "filtered URL after early pages" },
      );
      await act(async () => {
        await handle.rerender(<TasksView urlState={{ status: "open", group: "all" }} />);
      });
      await waitForCondition(
        () => harness!.container.textContent?.includes("RD-1 routine") === true,
        { label: "filters cleared" },
      );
      await act(async () => {
        await handle.rerender(
          <TasksView urlState={{ filter: p1Filter, status: "open", group: "all" }} />,
        );
      });
      await waitForCondition(
        () => harness!.container.textContent?.includes("RD-207 unique P1") === true,
        { label: "same filtered URL re-entered" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("does not render a definitive empty state while more pages remain", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const fixture = make207Tasks();
    const { client } = createP1Client(fixture, { emptyWithHasMore: true });
    const handle = await renderWithApp(
      <TasksView urlState={{ status: "open", group: "all" }} />,
      { client, queryClient: createTestQueryClient() },
    );
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="tasks-pagination-footer"]') !== null,
        { label: "pagination footer stays available during partial scan" },
      );
      expect(harness.container.textContent).not.toContain("No matching tasks");
    } finally {
      await handle.unmount();
    }
  });
});
