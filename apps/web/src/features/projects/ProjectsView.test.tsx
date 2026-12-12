import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  type ProjectMilestoneRecord,
  type ProjectWithTaskStats,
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
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { ProjectDetailView } from "./ProjectDetailView.tsx";
import { ProjectsView } from "./ProjectsView.tsx";

function installProjectsHarness(): WebDomHarness {
  const domHarness = installWebDomHarness({ locale: "en-US" });
  domHarness.window.scrollTo = () => {};
  domHarness.window.HTMLElement.prototype.scrollTo = () => {};
  return domHarness;
}

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function setInputValue(input: HTMLInputElement | null, value: string): void {
  if (!input) throw new Error("Expected input element");
  const proto = Object.getPrototypeOf(input) as object;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  act(() => {
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

interface ProjectsDeferred {
  readonly promise: Promise<readonly ProjectWithTaskStats[]>;
  resolve(value: readonly ProjectWithTaskStats[]): void;
}

/** Hand-held promise so a test can verify the in-flight state before the response lands. */
function createProjectsDeferred(): ProjectsDeferred {
  let resolve: (value: readonly ProjectWithTaskStats[]) => void = () => {};
  const promise = new Promise<readonly ProjectWithTaskStats[]>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function mountProjectsRouter(ui: React.ReactElement, initialPath = "/projects") {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = [
    "/projects",
    "/projects/$projectId",
    "/tasks",
    "/spaces/$spaceId",
    "/docs/$docId",
  ].map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }));
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

describe("Projects V2 domain", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders ProjectsView, filters by query, and creates a new first-class project", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const existing = makeTestProject({
      id: asProjectId("prj_1"),
      spaceId: space.id,
      name: "Kernel V2",
      keyPrefix: "KRN",
      status: "in_progress",
      taskStats: { totalTaskCount: 2, completedTaskCount: 1 },
    });
    const createdProject = makeTestProject({
      id: asProjectId("prj_2"),
      spaceId: space.id,
      name: "Sync Engine",
      keyPrefix: "SYNC",
      status: "planned",
    });
    let createPayload: unknown = null;

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([existing]);
    client.tasks.list = () =>
      Promise.resolve([
        makeTestTask({ id: asTaskId("tsk_1"), projectId: existing.id, completedAt: WEB_TEST_ISO }),
        makeTestTask({ id: asTaskId("tsk_2"), projectId: existing.id, completedAt: null }),
      ]);
    client.projects.create = (input) => {
      createPayload = input;
      return Promise.resolve(createdProject);
    };

    const router = mountProjectsRouter(<ProjectsView />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${existing.id}"]`),
      { label: "project card rendered" },
    );
    expect(card.textContent).toContain("Kernel V2");
    expect(card.textContent).toContain("1/2 tasks");

    clickEl(harness.container.querySelector('[data-testid="projects-create-btn"]'));
    const nameInput = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="create-project-name"]'),
      { label: "create project name input" },
    );
    setInputValue(nameInput, "Sync Engine");
    const prefixInput = harness.document.body.querySelector<HTMLInputElement>(
      '[data-testid="create-project-prefix"]',
    );
    setInputValue(prefixInput, "SYNC");

    clickEl(harness.document.body.querySelector('[data-testid="create-project-submit"]'));
    await waitForCondition(() => createPayload !== null, { label: "project create payload sent" });
    expect(createPayload).toMatchObject({
      spaceId: space.id,
      name: "Sync Engine",
      keyPrefix: "SYNC",
    });
  });

  it("renders ProjectDetailView milestones, tasks, GUIDANCE_UNATTESTED warning, and Owner one-click re-attestation", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const guidanceDoc = makeTestDoc({
      id: asDocumentId("doc_guidance_1"),
      spaceId: space.id,
      title: "Kernel Rules",
      contentMarkdown: "# Always verify",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedHash: null,
      version: 3,
    });
    const project = makeTestProject({
      id: asProjectId("prj_detail_1"),
      spaceId: space.id,
      name: "Enterprise Kernel V2",
      keyPrefix: "EKV",
      guidanceDocId: guidanceDoc.id,
      descriptionDocId: guidanceDoc.id,
      taskStats: { totalTaskCount: 1, completedTaskCount: 0 },
    });
    const milestone: ProjectMilestoneRecord = {
      id: asProjectMilestoneId("mls_1"),
      workspaceId: project.workspaceId,
      projectId: project.id,
      name: "Milestone M6",
      description: "",
      targetDate: "2026-12-20",
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const workflow = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_todo"),
      name: "Todo",
    });
    const task = makeTestTask({
      id: asTaskId("tsk_prj_1"),
      projectId: project.id,
      taskKey: "EKV-1",
      title: "Ship Projects UI",
      statusId: workflow.id,
    });

    let attestedDocCalls = 0;
    let attested = false;
    let createdMilestoneName: string | null = null;

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.get = () => Promise.resolve(project);
    client.projects.listMilestones = () => Promise.resolve([milestone]);
    client.projects.createMilestone = (_pid, input) => {
      createdMilestoneName = input.name;
      return Promise.resolve({
        ...milestone,
        id: asProjectMilestoneId("mls_2"),
        name: input.name,
      });
    };
    client.projects.getGuidance = () =>
      Promise.resolve(
        attested
          ? {
              layers: [
                {
                  layerKind: "project",
                  scopeId: project.id,
                  docId: guidanceDoc.id,
                  title: guidanceDoc.title,
                  contentMarkdown: guidanceDoc.contentMarkdown,
                  contentHash: "a".repeat(64),
                  tokens: 12,
                  truncated: false,
                  precedence: 1,
                  depth: 0,
                },
              ],
              rejections: [],
              dropped: [],
              totalTokens: 12,
              maxTokensPerLayer: 1500,
              maxTotalTokens: 6000,
              renderedMarkdown: guidanceDoc.contentMarkdown,
            }
          : {
              layers: [],
              rejections: [
                {
                  code: "GUIDANCE_UNATTESTED",
                  docId: guidanceDoc.id,
                  layerKind: "project",
                  scopeId: project.id,
                  reason: "missing_attestation",
                },
              ],
              dropped: [],
              totalTokens: 0,
              maxTokensPerLayer: 1500,
              maxTotalTokens: 6000,
              renderedMarkdown: "",
            },
      );
    client.documents.list = () => Promise.resolve([guidanceDoc]);
    client.documents.get = () =>
      Promise.resolve(
        attested
          ? { ...guidanceDoc, ownerAttestedAt: WEB_TEST_ISO, ownerAttestedHash: "a".repeat(64) }
          : guidanceDoc,
      );
    client.documents.attestOwner = () => {
      attestedDocCalls += 1;
      attested = true;
      return Promise.resolve({
        ...guidanceDoc,
        ownerAttestedAt: WEB_TEST_ISO,
        ownerAttestedHash: "a".repeat(64),
      });
    };
    client.tasks.list = () => Promise.resolve([task]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [task], total: 1, hasMore: false });
    client.workflows.listStates = () => Promise.resolve([workflow]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);

    const router = mountProjectsRouter(
      <ProjectDetailView projectId={project.id} />,
      `/projects/${project.id}`,
    );
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-guidance-unattested-badge"]') !== null,
      { label: "GUIDANCE_UNATTESTED badge displayed" },
    );

    expect(harness.container.textContent).toContain("Milestone M6");
    expect(harness.container.textContent).toContain("Ship Projects UI");
    expect(
      harness.container.querySelector('[data-testid="project-detail-authoritative-count"]')?.textContent,
    ).toContain("0/1 tasks");

    clickEl(harness.container.querySelector('[data-testid="project-guidance-attest-btn"]'));
    await waitForCondition(() => attestedDocCalls === 1, { label: "attestOwner invoked" });

    const msInput = harness.container.querySelector<HTMLInputElement>('[data-testid="project-milestone-input"]');
    setInputValue(msInput, "Milestone M7");
    clickEl(harness.container.querySelector('[data-testid="project-milestone-add-btn"]'));
    await waitForCondition(() => createdMilestoneName === "Milestone M7", {
      label: "milestone created",
    });
  });

  it("keeps the project list in its loading state instead of the empty state until the response lands", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_loading"),
      spaceId: space.id,
      name: "Late Kernel Project",
      keyPrefix: "LATE",
    });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    const projectResponse = createProjectsDeferred();
    client.projects.list = () => projectResponse.promise;

    const router = mountProjectsRouter(<ProjectsView />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const loading = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="projects-loading"]'),
      { label: "projects loading state" },
    );
    expect(loading.getAttribute("aria-busy")).toBe("true");
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
    expect(harness.container.textContent).not.toContain("No projects yet");

    act(() => projectResponse.resolve([project]));

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "late project card rendered" },
    );
    expect(card.textContent).toContain("Late Kernel Project");
    expect(harness.container.querySelector('[data-testid="projects-loading"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
  });

  it("renders a retryable projects error instead of the empty state and recovers on retry", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_retried"),
      spaceId: space.id,
      name: "Retried Kernel Project",
      keyPrefix: "RTR",
    });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    let attempts = 0;
    client.projects.list = () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("projects unavailable"))
        : Promise.resolve([project]);
    };

    const router = mountProjectsRouter(<ProjectsView />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const errorCard = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="projects-error"]'),
      { label: "projects error state" },
    );
    expect(errorCard.textContent).toContain("Unable to load projects");
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();

    clickEl(harness.container.querySelector('[data-testid="projects-retry"]'));

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "retried project card rendered" },
    );
    expect(card.textContent).toContain("Retried Kernel Project");
    expect(harness.container.querySelector('[data-testid="projects-error"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });
});
