import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asTaskId,
  type ProjectId,
  type ProjectRecord,
  type TaskRecord,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import type React from "react";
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
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { useInkadeProject } from "@inkade/client-runtime";
import { ProjectTasksSection } from "./ProjectTasksSection.tsx";
import { ProjectsView } from "./ProjectsView.tsx";

interface ProjectTaskStatsFixture {
  readonly totalTaskCount: number;
  readonly completedTaskCount: number;
}

type ProjectWithStatsFixture = ProjectRecord & { readonly taskStats: ProjectTaskStatsFixture };

function withStats(project: ProjectRecord, stats: ProjectTaskStatsFixture): ProjectWithStatsFixture {
  return { ...project, taskStats: stats };
}

function installHarness(): WebDomHarness {
  const harness = installWebDomHarness({ locale: "en-US" });
  (globalThis as Record<string, unknown>).scrollTo = () => {};
  harness.window.scrollTo = () => {};
  harness.window.HTMLElement.prototype.scrollTo = () => {};
  return harness;
}

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function mountRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = ["/projects", "/projects/$projectId", "/tasks", "/spaces/$spaceId", "/docs/$docId"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/projects"] }),
  });
}

function makeTasks(projectId: ProjectId, total: number, completedCount: number): TaskRecord[] {
  return Array.from({ length: total }, (_, index) => {
    const position = index + 1;
    return makeTestTask({
      id: asTaskId(`tsk_p1_11_${String(position).padStart(3, "0")}`),
      projectId,
      title: `P1-11 task ${position}`,
      completedAt: position > total - completedCount ? WEB_TEST_ISO : null,
    });
  });
}

function pageTasks(
  all: readonly TaskRecord[],
  params: { readonly limit?: number | undefined; readonly cursor?: string | undefined } = {},
) {
  const limit = params.limit ?? 100;
  const start = params.cursor ? Number.parseInt(params.cursor.replace(/^cur_/, ""), 10) || 0 : 0;
  const tasks = all.slice(start, start + limit);
  const next = start + tasks.length;
  const hasMore = next < all.length;
  return {
    tasks,
    total: all.length,
    hasMore,
    nextCursor: hasMore ? `cur_${next}` : null,
  };
}

describe("P1-11 project task stats in the Web UI", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders the authoritative aggregated card count instead of the global 200-task sample", async () => {
    harness = installHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_p1_11"), name: "P1-11" });
    const project = withStats(
      makeTestProject({
        id: asProjectId("prj_p1_11_card"),
        spaceId: space.id,
        name: "P1-11 Card",
        keyPrefix: "P11",
      }),
      { totalTaskCount: 207, completedTaskCount: 7 },
    );
    const tasks = makeTasks(project.id, 207, 7);
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([project]);
    client.tasks.list = () => Promise.resolve(tasks.slice(0, 200));
    client.tasks.listPage = (params) => Promise.resolve(pageTasks(tasks, params));

    rendered = await renderWithApp(<RouterProvider router={mountRouter(<ProjectsView />)} />, {
      container: harness.container,
      client,
    });
    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "project card rendered" },
    );
    expect(card.textContent).toContain("7/207 tasks");
    expect(card.textContent).not.toContain("0/200 tasks");
  });

  it("paginates project tasks past the old 100-task hard limit to the final 207th task", async () => {
    harness = installHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_p1_11"), name: "P1-11" });
    const project = withStats(
      makeTestProject({
        id: asProjectId("prj_p1_11_detail"),
        spaceId: space.id,
        name: "P1-11 Detail",
        keyPrefix: "P11",
      }),
      { totalTaskCount: 207, completedTaskCount: 7 },
    );
    const tasks = makeTasks(project.id, 207, 7);
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve(tasks.slice(0, 100));
    client.tasks.listPage = (params) => Promise.resolve(pageTasks(tasks, params));
    client.workflows.listStates = () => Promise.resolve([]);

    rendered = await renderWithApp(
      <RouterProvider router={mountRouter(<ProjectTasksSection project={project} readonly={false} />)} />,
      { container: harness.container, client },
    );

    await waitForCondition(
      () => harness!.container.textContent?.includes("Loaded 100 of 207 tasks") ?? false,
      { label: "first 100 tasks loaded" },
    );
    expect(harness.container.textContent).toContain("7/207 tasks");
    expect(harness.container.textContent).toContain("Loaded 100 of 207 tasks");
    expect(harness.container.querySelector('[data-testid="project-task-tsk_p1_11_207"]')).toBeNull();

    clickEl(harness.container.querySelector('[data-testid="project-tasks-load-more"]'));
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-task-tsk_p1_11_200"]') !== null,
      { label: "second page loaded" },
    );
    expect(harness.container.textContent).toContain("Loaded 200 of 207 tasks");

    clickEl(harness.container.querySelector('[data-testid="project-tasks-load-more"]'));
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-task-tsk_p1_11_207"]') !== null,
      { label: "final 207th task loaded" },
    );
    expect(harness.container.textContent).toContain("Loaded 207 of 207 tasks");
    expect(harness.container.querySelector('[data-testid="project-tasks-load-more"]')).toBeNull();
  });

  it("keeps the project card and detail stats in sync after completing a task in the detail", async () => {
    harness = installHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_p1_11"), name: "P1-11" });
    const project = makeTestProject({
      id: asProjectId("prj_p1_11_sync"),
      spaceId: space.id,
      name: "P1-11 Sync",
      keyPrefix: "P11",
      taskStats: { totalTaskCount: 2, completedTaskCount: 0 },
    });
    let tasks = makeTasks(project.id, 2, 0);
    let projectStats = { totalTaskCount: 2, completedTaskCount: 0 };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([{ ...project, taskStats: projectStats }]);
    client.projects.get = () => Promise.resolve({ ...project, taskStats: projectStats });
    client.tasks.listPage = (params) => Promise.resolve(pageTasks(tasks, params));
    client.workflows.listStates = () => Promise.resolve([]);
    client.tasks.complete = (taskId) => {
      tasks = tasks.map((task) =>
        task.id === taskId ? { ...task, completedAt: WEB_TEST_ISO } : task,
      );
      projectStats = { totalTaskCount: 2, completedTaskCount: 1 };
      return Promise.resolve(tasks.find((task) => task.id === taskId)!);
    };

    function DetailStatsHarness(): React.ReactElement | null {
      const projectQuery = useInkadeProject(project.id);
      if (!projectQuery.data) return null;
      return <ProjectTasksSection project={projectQuery.data} readonly={false} />;
    }

    rendered = await renderWithApp(
      <RouterProvider
        router={mountRouter(
          <div>
            <ProjectsView />
            <DetailStatsHarness />
          </div>,
        )}
      />,
      { container: harness.container, client },
    );

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "card rendered" },
    );
    expect(card.textContent).toContain("0/2 tasks");
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-tasks-loaded-count"]')?.textContent?.includes("Loaded 2 of 2 tasks") ?? false,
      { label: "detail tasks loaded" },
    );

    clickEl(harness.container.querySelector('[data-testid="project-task-tsk_p1_11_001"] [role="checkbox"]'));
    await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`)?.textContent?.includes("1/2 tasks") ?? false,
      { label: "card stats refreshed after completion" },
    );
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-tasks-authoritative-count"]')?.textContent?.includes("1/2 tasks") ?? false,
      { label: "detail stats refreshed after completion" },
    );
  });
});
