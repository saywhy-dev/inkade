import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  decodeFilterRulesFromParam,
  isTaskCompleted,
  type CalendarScheduledTaskItem,
  type TaskRecord,
} from "@inkade/core";
import type { ListTasksParams } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { getTodayDailyDate } from "../shell/dates.ts";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { TasksView } from "./TasksView.tsx";

function makeTask({
  id,
  title,
  ...overrides
}: { readonly id: string; readonly title: string } & Omit<Partial<TaskRecord>, "id" | "title">): TaskRecord {
  return makeTestTask({
    id: asTaskId(id),
    taskKey: id.replace("tsk_", "TSK-"),
    statusId: asWorkflowStateId("wfs_todo"),
    title,
    ...overrides,
  });
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function eventTexts(container: HTMLElement): string {
  return [...container.querySelectorAll<HTMLElement>(".inkade-fc-task-event")]
    .map((node) => node.textContent ?? "")
    .join(" ");
}

describe("TasksView Agenda unified filters and completion visibility", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    usePreferencesStore.getState().updatePreferences({
      tasks: {
        viewMode: "list",
        groupFilter: "all",
        statusFilter: "open",
        boardGroupBy: "schedule",
      },
      agenda: {
        defaultView: "timeGridWeek",
        sidebarCollapsed: false,
        showCompleted: true,
      },
    });
    harness?.cleanup();
    harness = null;
  });

  it("filters both the calendar grid and backlog from the top-bar trigger while showCompleted stays independent", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const h = harness;
    const today = getTodayDailyDate();
    const spaceA = makeTestSpace({ id: asSpaceId("spc_alpha"), name: "Alpha" });
    const spaceB = makeTestSpace({ id: asSpaceId("spc_beta"), name: "Beta" });
    const projectA = makeTestProject({ id: asProjectId("prj_alpha"), name: "Alpha Project", keyPrefix: "ALP" });
    const projectB = makeTestProject({ id: asProjectId("prj_beta"), name: "Beta Project", keyPrefix: "BET" });
    const workflowState = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo" });

    const tasks: TaskRecord[] = [
      makeTask({
        id: "tsk_p1_sched",
        title: "P1 scheduled focus",
        priority: "p1",
        spaceId: spaceA.id,
        projectId: projectA.id,
        scheduledDate: today,
        scheduledStartMin: 9 * 60,
        scheduledSlot: "morning",
        durationMin: 45,
      }),
      makeTask({
        id: "tsk_p1_backlog",
        title: "P1 backlog task",
        priority: "p1",
        spaceId: spaceA.id,
        projectId: projectA.id,
        scheduledDate: null,
      }),
      makeTask({
        id: "tsk_p2_sched",
        title: "P2 scheduled focus",
        priority: "p2",
        spaceId: spaceB.id,
        projectId: projectB.id,
        scheduledDate: today,
        scheduledStartMin: 10 * 60,
        scheduledSlot: "morning",
        durationMin: 30,
      }),
      makeTask({
        id: "tsk_p2_backlog",
        title: "P2 backlog task",
        priority: "p2",
        spaceId: spaceB.id,
        projectId: projectB.id,
        scheduledDate: null,
      }),
      makeTask({
        id: "tsk_done_sched",
        title: "Completed scheduled focus",
        priority: "p3",
        spaceId: spaceA.id,
        projectId: projectA.id,
        scheduledDate: today,
        scheduledStartMin: 11 * 60,
        scheduledSlot: "morning",
        durationMin: 30,
        completedAt: WEB_TEST_ISO,
      }),
    ];

    const listCalls: ListTasksParams[] = [];
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([spaceA, spaceB]);
    client.documents.list = () => Promise.resolve([]);
    client.savedViews.list = () => Promise.resolve([]);
    client.workflows.listStates = () => Promise.resolve([workflowState]);
    client.projects.list = () => Promise.resolve([projectA, projectB]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.calendar.listSubscriptions = () => Promise.resolve([]);
    const overviewP2: CalendarScheduledTaskItem = {
      taskId: asTaskId("tsk_p2_sched"),
      taskKey: "TSK-p2_sched",
      spaceId: spaceB.id,
      projectId: projectB.id,
      statusId: workflowState.id,
      priority: "p2",
      title: "P2 scheduled focus",
      scheduledDate: today,
      scheduledStartMin: 10 * 60,
      scheduledSlot: "morning",
      durationMin: 30,
      dueDate: null,
      dueTimeMin: null,
      recurrenceRule: null,
      completedAt: null,
      canceledAt: null,
    };
    client.calendar.getScheduleOverview = () =>
      Promise.resolve({ events: [], tasks: [overviewP2] });
    client.tasks.listPage = (params: ListTasksParams = {}) => {
      listCalls.push(params);
      const rules = decodeFilterRulesFromParam(params.filterRules);
      const statusRule = rules.find((rule) => rule.dimId === "status");
      const matched = tasks.filter((task) => {
        if (!statusRule) return true;
        const status = isTaskCompleted(task) ? "completed" : "open";
        const hit = statusRule.values.includes(status);
        return statusRule.operator === "is_not" ? !hit : hit;
      });
      return Promise.resolve({
        tasks: matched,
        total: matched.length,
        hasMore: false,
        nextCursor: null,
      });
    };

    usePreferencesStore.getState().updatePreferences({
      tasks: { viewMode: "agenda", groupFilter: "all", statusFilter: "open" },
      agenda: { defaultView: "timeGridWeek", sidebarCollapsed: false, showCompleted: true },
    });

    rendered = await renderWithApp(
      <TasksView urlState={{ view: "agenda", group: "all", status: "open" }} />,
      { client, queryClient: createTestQueryClient(), container: h.container },
    );

    await waitForCondition(
      () =>
        h.container.querySelector('[data-testid="tasks-agenda-view"]') !== null &&
        eventTexts(h.container).includes("P1 scheduled focus") &&
        eventTexts(h.container).includes("P2 scheduled focus"),
      { label: "agenda grid renders scheduled tasks" },
    );
    await waitForCondition(
      () => h.container.querySelector('[data-fc-task-id="tsk_p1_backlog"]') !== null &&
        h.container.querySelector('[data-fc-task-id="tsk_p2_backlog"]') !== null,
      { label: "backlog rail renders unscheduled tasks" },
    );

    // Agenda fetches all statuses by default so showCompleted owns completed visibility.
    expect(
      listCalls.some((call) =>
        decodeFilterRulesFromParam(call.filterRules).some((rule) => rule.dimId === "status" && rule.values.includes("open")),
      ),
    ).toBe(false);
    expect(eventTexts(h.container)).toContain("Completed scheduled focus");

    act(() => {
      usePreferencesStore.getState().updatePreferences({ agenda: { showCompleted: false } });
    });
    await waitForCondition(
      () => !eventTexts(h.container).includes("Completed scheduled focus"),
      { label: "preference hides completed agenda events" },
    );
    expect(eventTexts(h.container)).toContain("P1 scheduled focus");

    // Apply P1 through the real top-bar UnifiedFilterTrigger.
    const trigger = h.container.querySelector<HTMLButtonElement>('[data-testid="tasks-filter-trigger"]');
    click(trigger);
    await waitForCondition(
      () => h.document.body.querySelector('[data-filter-dimension="priority"]') !== null,
      { label: "filter dimension list opens" },
    );
    click(h.document.body.querySelector('[data-filter-dimension="priority"]'));
    await waitForCondition(
      () => h.document.body.querySelector('[data-filter-value="p1"]') !== null,
      { label: "priority values render" },
    );
    click(h.document.body.querySelector('[data-filter-value="p1"]'));

    await waitForCondition(
      () =>
        eventTexts(h.container).includes("P1 scheduled focus") &&
        !eventTexts(h.container).includes("P2 scheduled focus"),
      { label: "priority filter narrows the agenda grid" },
    );
    await waitForCondition(
      () =>
        h.container.querySelector('[data-fc-task-id="tsk_p1_backlog"]') !== null &&
        h.container.querySelector('[data-fc-task-id="tsk_p2_backlog"]') === null,
      { label: "priority filter narrows the backlog pool" },
    );
  });

  it("renders completed scheduled tasks in agenda grid when showCompleted is false but top-bar explicitly filters status=completed", async () => {
    const todayIso = getTodayDailyDate();
    const space = makeTestSpace({ id: asSpaceId("spc_ag_done"), name: "Main", slug: "main" });
    const todoState = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_ag_done_todo"),
      name: "Todo",
      category: "unstarted",
    });
    const doneState = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_ag_done_cmp"),
      name: "Done",
      category: "completed",
    });

    const openScheduled = makeTask({
      id: "tsk_ag_open",
      spaceId: space.id,
      statusId: todoState.id,
      title: "Open agenda item",
      scheduledDate: todayIso,
      scheduledStartMin: 540,
      durationMin: 30,
    });
    const completedScheduled = makeTask({
      id: "tsk_ag_completed",
      spaceId: space.id,
      statusId: doneState.id,
      title: "Completed agenda target",
      scheduledDate: todayIso,
      scheduledStartMin: 600,
      durationMin: 30,
      completedAt: WEB_TEST_ISO,
    });
    const tasks = [openScheduled, completedScheduled];

    const h = installWebDomHarness({ locale: "en-US" });
    harness = h;
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "usr_1",
              scope: { permission: "admin", spaceIds: "*" },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200 }));
      }
      if (url.includes("/api/v1/workflow-states")) {
        return Promise.resolve(
          new Response(JSON.stringify({ states: [todoState, doneState] }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/projects")) {
        return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/calendar/sources")) {
        return Promise.resolve(new Response(JSON.stringify({ sources: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/calendar/subscriptions")) {
        return Promise.resolve(new Response(JSON.stringify({ subscriptions: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/calendar/events")) {
        return Promise.resolve(new Response(JSON.stringify({ events: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/calendar/overview")) {
        return Promise.resolve(new Response(JSON.stringify({ events: [], tasks: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(new Response(JSON.stringify({ documents: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/saved-views")) {
        return Promise.resolve(new Response(JSON.stringify({ views: [] }), { status: 200 }));
      }
      if (url.includes("/api/v1/thread-bindings")) {
        return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    client.calendar.listSubscriptions = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.savedViews.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.calendar.getScheduleOverview = () => Promise.resolve({ events: [], tasks: [] });
    client.tasks.listPage = (params: ListTasksParams = {}) => {
      const rules = decodeFilterRulesFromParam(params.filterRules);
      const statusRule = rules.find((rule) => rule.dimId === "status");
      const matched = tasks.filter((task) => {
        if (!statusRule) return true;
        const status = isTaskCompleted(task) ? "completed" : "open";
        const hit = statusRule.values.includes(status);
        return statusRule.operator === "is_not" ? !hit : hit;
      });
      return Promise.resolve({
        tasks: matched,
        total: matched.length,
        hasMore: false,
        nextCursor: null,
      });
    };

    usePreferencesStore.getState().updatePreferences({
      tasks: { viewMode: "agenda", groupFilter: "all", statusFilter: "open" },
      agenda: { defaultView: "timeGridWeek", sidebarCollapsed: false, showCompleted: false },
    });

    rendered = await renderWithApp(
      <TasksView urlState={{ view: "agenda", group: "all", status: "open" }} />,
      { client, queryClient: createTestQueryClient(), container: h.container },
    );

    await waitForCondition(
      () =>
        h.container.querySelector('[data-testid="tasks-agenda-view"]') !== null &&
        eventTexts(h.container).includes("Open agenda item"),
      { label: "agenda renders open item while hiding completed under showCompleted=false" },
    );
    expect(eventTexts(h.container)).not.toContain("Completed agenda target");

    // Explicitly select status = completed from top-bar UnifiedFilterTrigger.
    click(h.container.querySelector<HTMLButtonElement>('[data-testid="tasks-filter-trigger"]'));
    await waitForCondition(
      () => h.document.body.querySelector('[data-filter-dimension="status"]') !== null,
      { label: "status dimension renders" },
    );
    click(h.document.body.querySelector('[data-filter-dimension="status"]'));
    await waitForCondition(
      () => h.document.body.querySelector('[data-filter-value="completed"]') !== null,
      { label: "completed status option renders" },
    );
    click(h.document.body.querySelector('[data-filter-value="completed"]'));

    await waitForCondition(
      () => eventTexts(h.container).includes("Completed agenda target"),
      { label: "explicit status=completed overrides showCompleted=false in agenda grid" },
    );
    expect(eventTexts(h.container)).not.toContain("Open agenda item");
  });
});
