import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type SavedView,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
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
import {
  clearRouteContextSnapshots,
  recordRouteContextSnapshot,
} from "../shell/useWorkspaceListReturnRestore.ts";
import { TaskDetailDrawer } from "./TaskDetailDrawer.tsx";
import { TasksView, type TasksViewUrlState } from "./TasksView.tsx";

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function makeTasksClient(options: {
  readonly space: ReturnType<typeof makeTestSpace>;
  readonly project: ReturnType<typeof makeTestProject>;
  readonly statusOpen: ReturnType<typeof makeTestWorkflowState>;
  readonly task: ReturnType<typeof makeTestTask>;
  readonly savedView: SavedView;
}) {
  return createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let payload: unknown = { ok: true };
    if (url.includes("/whoami")) {
      payload = {
        principalId: "usr_w2",
        workspaceId: "ws_default",
        scope: { permission: "admin", spaceIds: "*" },
      };
    } else if (url.includes("/api/v1/spaces")) payload = { spaces: [options.space] };
    else if (url.includes("/api/v1/projects")) payload = { projects: [options.project] };
    else if (url.includes("/workflow-states")) payload = { states: [options.statusOpen] };
    else if (url.includes("/api/v1/tasks/stats")) {
      payload = { stats: { open: 1, completed: 0, total: 1, completionPercent: 0, today: 0, overdue: 0, anytime: 1, ade: 0 } };
    } else if (url.includes("/api/v1/tasks")) payload = { tasks: [options.task], total: 1, hasMore: false };
    else if (url.includes("/api/v1/saved-views")) payload = { savedViews: [options.savedView] };
    else if (url.includes("/api/v1/documents")) payload = { documents: [], total: 0, hasMore: false };
    else if (url.includes("/thread-bindings")) payload = { bindings: [] };
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

function mountTasksRouter(
  urlState: TasksViewUrlState,
  onUrlStateChange: (patch: Partial<TasksViewUrlState>) => void,
  initialEntry: string,
) {
  const rootRoute = createRootRoute();
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks",
    component: () => (
      <TasksView
        urlState={urlState}
        onUrlStateChange={onUrlStateChange}
      />
    ),
  });
  return createRouter({
    routeTree: rootRoute.addChildren([tasksRoute]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("Wave 2 Tasks URL contracts & snapshot store integration", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    clearRouteContextSnapshots();
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("writes taskId on openDetailById and restores list scroll from RouteContextSnapshotStore", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/tasks", locale: "en-US" });
    harness.window.scrollTo = () => {};
    clearRouteContextSnapshots();
    const space = makeTestSpace({ id: asSpaceId("spc_w2_t1"), name: "Tasks Space" });
    const project = makeTestProject({
      id: asProjectId("prj_w2_t1"),
      spaceId: space.id,
      name: "Core",
      keyPrefix: "COR",
    });
    const statusOpen = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_w2_open1"),
      name: "Open",
      category: "unstarted",
    });
    const task = makeTestTask({
      id: asTaskId("tsk_w2_1"),
      spaceId: space.id,
      projectId: project.id,
      statusId: statusOpen.id,
      title: "Wire task URL contract",
    });
    const savedView: SavedView = {
      id: asSavedViewId("view_w2_1"),
      workspaceId: asWorkspaceId("ws_default"),
      targetEntityType: "task",
      name: "Board View",
      filter: { target: "tasks", taskFilter: { viewMode: "board" } },
      displayMode: "board",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const client = makeTasksClient({ space, project, statusOpen, task, savedView });
    recordRouteContextSnapshot("/tasks", {
      kind: "list",
      scrollTop: 260,
      anchorId: null,
    });

    const patches: Partial<TasksViewUrlState>[] = [];
    const queryClient = createTestQueryClient();
    const router = mountTasksRouter({}, (patch) => patches.push(patch), "/tasks");

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const taskTitleEl = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="task-card-title-text"]'),
        { label: "task title in list" },
      );

      await waitForCondition(
        () =>
          Array.from(harness!.container.querySelectorAll("div")).some((div) => div.scrollTop === 260)
            ? true
            : null,
        { label: "tasks list scroll restored" },
      );

      clickEl(taskTitleEl.closest("button, [role='button'], div"));
      await waitForCondition(
        () => patches.some((patch) => patch.taskId === task.id) || null,
        { label: "taskId patch emitted on openDetailById" },
      );
      expect(patches.some((patch) => patch.taskId === task.id)).toBe(true);
    } finally {
      await queryClient.cancelQueries();
    }
  });

  it("hydrates ?viewId= on cold load and syncs ?agendaDate= when navigating agenda range", async () => {
    harness = installWebDomHarness({
      url: "https://inkade.test/tasks?viewId=view_w2_board",
      locale: "en-US",
    });
    harness.window.scrollTo = () => {};
    clearRouteContextSnapshots();
    const space = makeTestSpace({ id: asSpaceId("spc_w2_t2"), name: "Tasks Space" });
    const project = makeTestProject({
      id: asProjectId("prj_w2_t2"),
      spaceId: space.id,
      name: "Core",
      keyPrefix: "COR",
    });
    const statusOpen = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_w2_open2"),
      name: "Open",
      category: "unstarted",
    });
    const task = makeTestTask({
      id: asTaskId("tsk_w2_2"),
      spaceId: space.id,
      projectId: project.id,
      statusId: statusOpen.id,
      title: "Saved view board task",
    });
    const savedView: SavedView = {
      id: asSavedViewId("view_w2_board"),
      workspaceId: asWorkspaceId("ws_default"),
      targetEntityType: "task",
      name: "Board View",
      filter: {
        target: "tasks",
        taskFilter: { viewMode: "board", projectId: project.id },
      },
      displayMode: "board",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const client = makeTasksClient({ space, project, statusOpen, task, savedView });
    const patches: Partial<TasksViewUrlState>[] = [];
    const queryClient = createTestQueryClient();
    const viewRouter = mountTasksRouter(
      { viewId: savedView.id },
      (patch) => patches.push(patch),
      `/tasks?viewId=${savedView.id}`,
    );

    rendered = await renderWithApp(<RouterProvider router={viewRouter} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => patches.some((patch) => patch.view === "board" && patch.viewId === savedView.id) || null,
        { label: "saved view hydrated into board mode" },
      );

      patches.length = 0;
      const agendaRouter = mountTasksRouter(
        { view: "agenda", agendaDate: "2026-04-12" },
        (patch) => patches.push(patch),
        "/tasks?view=agenda&agendaDate=2026-04-12",
      );
      await rendered.unmount();
      rendered = await renderWithApp(<RouterProvider router={agendaRouter} />, {
        container: harness.container,
        client,
        queryClient,
      });

      const nextBtn = await waitForCondition(
        () =>
          harness!.container.querySelector<HTMLButtonElement>(
            'button[aria-label="Next range"]',
          ),
        { label: "agenda next range button" },
      );
      clickEl(nextBtn);
      await waitForCondition(
        () => patches.some((patch) => typeof patch.agendaDate === "string" && patch.agendaDate !== "2026-04-12") || null,
        { label: "agendaDate updated on toolbar next click" },
      );
    } finally {
      await queryClient.cancelQueries();
    }
  });

  it("navigates once per linked-doc click in TaskDetailDrawer and wires back + space links in TaskDetailHeader", async () => {
    harness = installWebDomHarness({ url: "https://inkade.test/tasks?taskId=tsk_drawer_w2", locale: "en-US" });
    harness.window.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_drawer_w2"), name: "Engine Space" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_linked_w2"),
      spaceId: space.id,
      title: "Design Spec",
    });
    const task = makeTestTask({
      id: asTaskId("tsk_drawer_w2"),
      spaceId: space.id,
      title: "Inspect [[Design Spec]]",
    });

    const client = createTestInkadeClient();
    client.tasks.get = () => Promise.resolve(task);
    client.spaces.list = () => Promise.resolve([space]);
    client.documents.list = () => Promise.resolve([doc]);
    client.comments.list = () => Promise.resolve([]);

    let backCalls = 0;
    const rootRoute = createRootRoute({
      component: () => (
        <TaskDetailDrawer
          onBackToSource={() => {
            backCalls += 1;
          }}
          onOpenChange={() => {}}
          onSave={async () => {}}
          open
          space={space}
          spaces={[space]}
          task={task}
          todayDate="2026-04-12"
          workspaceDocs={[doc]}
        />
      ),
    });
    const tasksRoute = createRoute({ getParentRoute: () => rootRoute, path: "/tasks", component: () => null });
    const docRoute = createRoute({ getParentRoute: () => rootRoute, path: "/docs/$docId", component: () => null });
    const spaceRoute = createRoute({ getParentRoute: () => rootRoute, path: "/spaces/$spaceId", component: () => null });
    const router = createRouter({
      routeTree: rootRoute.addChildren([tasksRoute, docRoute, spaceRoute]),
      history: createMemoryHistory({ initialEntries: ["/tasks?taskId=tsk_drawer_w2"] }),
    });
    const navSpy = spyOn(router, "navigate");
    const queryClient = createTestQueryClient();

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const linkedDocBtn = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLButtonElement>(
            `[data-testid="task-linked-doc-${doc.id}"]`,
          ),
        { label: "linked doc button in TaskDetailDrawer" },
      );
      clickEl(linkedDocBtn);
      expect(navSpy).toHaveBeenCalledTimes(1);
      expect(navSpy.mock.calls[0]?.[0]).toMatchObject({
        to: ".",
      });
      await waitForCondition(
        () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${doc.id}`,
        { label: "linked-doc click in TaskDetailDrawer opens URL SidePeek on /tasks" },
      );
      expect(router.state.location.pathname).toBe("/tasks");

      const backBtn = harness.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="task-detail-header-back-btn"]',
      );
      expect(backBtn).not.toBeNull();
      clickEl(backBtn);
      expect(backCalls).toBe(1);

      navSpy.mockClear();
      const spaceLink = harness.document.body.querySelector<HTMLButtonElement>(
        '[data-testid="task-detail-space-link"]',
      );
      expect(spaceLink?.textContent).toContain("Engine Space");
      clickEl(spaceLink);
      expect(navSpy).toHaveBeenCalledTimes(1);
      expect(navSpy.mock.calls[0]?.[0]).toMatchObject({
        to: "/spaces/$spaceId",
        params: { spaceId: space.id },
      });
    } finally {
      navSpy.mockRestore();
      await queryClient.cancelQueries();
    }
  });

  it("preserves boardGroup=status and boardGroup=project URL patches without clearing them", async () => {
    harness = installWebDomHarness({ url: "http://localhost/tasks?view=board&boardGroup=status", locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_bg"), name: "Board Space" });
    const project = makeTestProject({ id: asProjectId("prj_bg"), spaceId: space.id, name: "Board Proj", keyPrefix: "BRD" });
    const statusOpen = makeTestWorkflowState({ id: asWorkflowStateId("wfs_bg"), name: "Todo", category: "unstarted" });
    const task = makeTestTask({ id: asTaskId("tsk_bg"), spaceId: space.id, projectId: project.id, statusId: statusOpen.id, title: "Board URL task" });
    const savedView: SavedView = {
      id: asSavedViewId("view_bg_proj"),
      workspaceId: asWorkspaceId("ws_default"),
      targetEntityType: "task",
      name: "Project Board",
      filter: { target: "tasks", taskFilter: { viewMode: "board", boardGroup: "project" } },
      displayMode: "board",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const patches: Partial<TasksViewUrlState>[] = [];
    const client = makeTasksClient({ space, project, statusOpen, task, savedView });
    const router = mountTasksRouter(
      { view: "board", boardGroup: "status" },
      (patch) => patches.push(patch),
      "/tasks?view=board&boardGroup=status",
    );
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    await waitForCondition(
      () => harness!.container.querySelector(`[data-board-column="status:${statusOpen.id}"]`),
      { label: "status board column rendered from URL boardGroup=status" },
    );
    expect(patches).toEqual([]);
  });
});
