import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityPropertySchemaId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  type EntityPropertySchema,
  type ProjectMilestoneRecord,
  type ProjectWithTaskStats,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  buildReplicaEntityRecord,
  SyncEngineProvider,
  type SyncEngineContextValue,
} from "@inkade/client-runtime";
import { MemoryReplicaStore } from "@inkade/sync-engine";
import { toastManager } from "@inkade/ui";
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
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { CreateProjectDialog } from "./CreateProjectDialog.tsx";
import { ProjectDetailView } from "./ProjectDetailView.tsx";
import { ProjectSettingsDrawer } from "./ProjectSettingsDrawer.tsx";
import { ProjectsView } from "./ProjectsView.tsx";
import {
  clearRouteContextSnapshots,
  peekRouteContextSnapshot,
  recordRouteContextSnapshot,
} from "../shell/useWorkspaceListReturnRestore.ts";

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
      keyPrefix: "SYNX",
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
    const statusBadge = Array.from(card.querySelectorAll('[data-control-ui="badge"]')).find((el) =>
      el.textContent?.includes("In Progress"),
    );
    expect(statusBadge).toBeDefined();
    expect(statusBadge?.getAttribute("data-variant")).toBe("outline");
    expect(statusBadge?.getAttribute("data-color")).not.toBe("primary");

    clickEl(harness.container.querySelector('[data-testid="projects-create-btn"]'));
    const nameInput = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="create-project-name"]'),
      { label: "create project name input" },
    );
    setInputValue(nameInput, "Sync Engine");
    clickEl(harness.document.body.querySelector('[data-testid="create-project-advanced-toggle"]'));
    const prefixInput = harness.document.body.querySelector<HTMLInputElement>(
      '[data-testid="create-project-prefix"]',
    );
    setInputValue(prefixInput, "SYNX");

    clickEl(harness.document.body.querySelector('[data-testid="create-project-submit"]'));
    await waitForCondition(() => createPayload !== null, { label: "project create payload sent" });
    expect(createPayload).toMatchObject({
      spaceId: space.id,
      name: "Sync Engine",
      keyPrefix: "SYNX",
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
      () => harness!.container.querySelector('[data-testid="project-settings-btn"]'),
      { label: "project settings trigger rendered" },
    );
    await waitForCondition(
      () => harness!.container.textContent?.includes("Ship Projects UI") ?? false,
      { label: "embedded tasks rendered in default tab" },
    );
    clickEl(harness.container.querySelector('[data-testid="project-detail-tab-overview"]'));
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-milestones-section"]') !== null,
      { label: "overview tab milestones rendered" },
    );

    clickEl(harness.container.querySelector('[data-testid="project-settings-btn"]'));
    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="project-guidance-unattested-badge"]') !== null,
      { label: "GUIDANCE_UNATTESTED badge displayed" },
    );

    expect(harness.container.textContent).toContain("Milestone M6");
    expect(harness.container.querySelector('[data-testid="project-main-document-section"]')).not.toBeNull();
    expect(
      harness.container.querySelector('[data-testid="project-detail-authoritative-count"]')?.textContent,
    ).toContain("0/1 tasks");
    const detailHeader = harness.container.querySelector('[data-testid="project-detail-header"]');
    const detailBadges = Array.from(
      detailHeader?.querySelectorAll('[data-control-ui="badge"]') ?? [],
    );
    expect(detailBadges.length).toBeGreaterThanOrEqual(2);
    for (const badge of detailBadges) {
      expect(badge.getAttribute("data-color")).not.toBe("primary");
    }
    const detailStatusBadge = detailBadges.find((badge) => badge.textContent?.trim() !== project.keyPrefix);
    expect(detailStatusBadge).toBeDefined();
    expect(detailStatusBadge?.getAttribute("data-variant")).toBe("outline");

    clickEl(harness.document.body.querySelector('[data-testid="project-guidance-attest-btn"]'));
    await waitForCondition(() => attestedDocCalls === 1, { label: "attestOwner invoked" });

    const msInput = harness.container.querySelector<HTMLInputElement>('[data-testid="project-milestone-input"]');
    setInputValue(msInput, "Milestone M7");
    clickEl(harness.container.querySelector('[data-testid="project-milestone-add-btn"]'));
    await waitForCondition(() => createdMilestoneName === "Milestone M7", {
      label: "milestone created",
    });
  });

  it("opens the campaign tasks tab by default and switches to the unboxed overview canvas", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_tabs"), name: "Tabs" });
    const project = makeTestProject({
      id: asProjectId("prj_tabs"),
      spaceId: space.id,
      name: "Tabs Project",
      keyPrefix: "TAB",
    });
    const workflow = makeTestWorkflowState({ id: asWorkflowStateId("wfs_tab_todo"), name: "Todo" });
    const task = makeTestTask({
      id: asTaskId("tsk_tab_1"),
      spaceId: space.id,
      projectId: project.id,
      title: "Default tab task",
      statusId: workflow.id,
    });

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.get = () => Promise.resolve(project);
    client.projects.listMilestones = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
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

    const tasksTab = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-detail-tab-tasks"]'),
      { label: "tasks tab rendered" },
    );
    expect(tasksTab.getAttribute("aria-pressed")).toBe("true");
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-embedded-tasks"]') !== null,
      { label: "tasks tab panel rendered" },
    );
    await waitForCondition(
      () => harness!.container.textContent?.includes("Default tab task") ?? false,
      { label: "embedded tasks rendered in default tab" },
    );
    expect(harness.container.querySelector('[data-testid="project-main-document-section"]')).toBeNull();

    clickEl(harness.container.querySelector('[data-testid="project-detail-tab-overview"]'));
    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-main-document-section"]') !== null,
      { label: "overview tab panel rendered" },
    );
    expect(
      harness.container.querySelector('[data-testid="project-detail-tab-overview"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(harness.container.querySelector('[data-testid="project-embedded-tasks"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="project-milestones-section"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-testid="project-properties-section"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="project-comments-section"]')).toBeNull();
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

  it("opens unified right-click EntityContextMenu on project cards to open, archive with undo, or delete", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_ctx"),
      spaceId: space.id,
      name: "Context Project",
      keyPrefix: "CTX",
      status: "in_progress",
    });
    let archivedCalls = 0;
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([project]);
    client.projects.update = (_id, input) => {
      if (input.archived === true) archivedCalls += 1;
      return Promise.resolve({
        ...project,
        archivedAt: input.archived ? WEB_TEST_ISO : null,
      });
    };

    const router = mountProjectsRouter(<ProjectsView />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "project card rendered for context menu" },
    );
    act(() => {
      card.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }));
    });
    const menu = await waitForCondition(
      () => harness!.document.querySelector('[role="menu"]'),
      { label: "project context menu opened" },
    );
    expect(menu.querySelector('[data-tone="danger"]')?.textContent).toContain("Delete");

    const archiveItem = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Archive"),
    );
    expect(archiveItem).toBeDefined();
    act(() => {
      archiveItem?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await waitForCondition(() => (archivedCalls > 0 ? true : null), { label: "project archived via context menu" });
  });

  it("CreateProjectDialog renders discard confirmation on Cancel/Esc, keeps editing, and discards without draftKept toast", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_proj_draft"), name: "Product" });
    const toastTitles: string[] = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      if (typeof opts.title === "string") toastTitles.push(opts.title);
      return origAdd(opts);
    }) as typeof toastManager.add;

    const changes: boolean[] = [];
    rendered = await renderWithApp(
      <CreateProjectDialog
        onOpenChange={(next) => changes.push(next)}
        open
        spaces={[space]}
      />,
      { container: harness.container },
    );

    const nameInput = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="create-project-name"]'),
      { label: "create project input" },
    );
    setInputValue(nameInput, "Temp Project");

    const dialog = harness.document.body.querySelector('[data-testid="create-project-dialog"]')!;
    const cancelBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    clickEl(cancelBtn);

    const callout = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="create-project-discard-callout"]'),
      { label: "create project discard callout" },
    );
    expect(changes).toEqual([]);

    clickEl(callout.querySelector('[data-testid="create-project-discard-callout-continue"]'));
    expect(harness.document.body.querySelector('[data-testid="create-project-discard-callout"]')).toBeNull();
    expect(nameInput.value).toBe("Temp Project");

    clickEl(cancelBtn);
    const discardBtn = await waitForCondition(
      () =>
        harness!.document.body.querySelector<HTMLButtonElement>(
          '[data-testid="create-project-discard-callout-discard"]',
        ),
      { label: "create project discard confirm button" },
    );
    clickEl(discardBtn);
    expect(changes).toEqual([false]);
    expect(nameInput.value).toBe("");
    expect(toastTitles.some((title) => title.toLowerCase().includes("draft kept"))).toBe(false);
  });

  it("rethrows patchProject failure in ProjectDetailView so ProjectSettingsDrawer custom properties roll back and mark aria-invalid", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_prop_fail"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_prop_fail"),
      spaceId: space.id,
      name: "Strict Schema Project",
      keyPrefix: "STR",
      properties: { client: "Acme" },
    });
    const schema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_prj_fail"),
      workspaceId: project.workspaceId,
      spaceId: space.id,
      entityType: "project",
      scopeType: "project",
      scopeId: project.id,
      fields: [
        {
          key: "client",
          label: "Client",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
      schemaVersion: 1,
      updatedAt: WEB_TEST_ISO,
    };

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "project" }), [schema]);
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.get = () => Promise.resolve(project);
    client.projects.listMilestones = () => Promise.resolve([]);
    client.projects.getGuidance = () =>
      Promise.resolve({
        layers: [],
        rejections: [],
        dropped: [],
        totalTokens: 0,
        maxTokensPerLayer: 1500,
        maxTotalTokens: 6000,
        renderedMarkdown: "",
      });
    client.documents.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [], total: 0, hasMore: false });
    client.workflows.listStates = () => Promise.resolve([]);
    client.propertySchemas.list = () => Promise.resolve([schema]);
    client.comments.list = () => Promise.resolve([]);
    client.projects.update = () => Promise.reject(new Error("Validation failed"));

    const router = mountProjectsRouter(
      <ProjectDetailView
        projectId={project.id}
        taskUrlState={{}}
        onTaskUrlStateChange={() => {}}
      />,
      `/projects/${project.id}`,
    );
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    const settingsBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="project-settings-btn"]'),
      { label: "project settings button" },
    );
    clickEl(settingsBtn);

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="project-settings-drawer"]'),
      { label: "project settings drawer opened" },
    );
    const propInput = await waitForCondition(
      () => drawer.querySelector<HTMLInputElement>('input[type="text"]'),
      { label: "project custom property text input in drawer" },
    );
    setInputValue(propInput, "BadDraft");
    act(() => {
      propInput.focus();
      propInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    await waitForCondition(
      () => (propInput.getAttribute("aria-invalid") === "true" ? true : null),
      { label: "aria-invalid=true set after live ProjectDetailView patch rejection" },
    );
    expect(propInput.value).toBe("Acme");
  });

  it("uses fresh updated version or omits stale baseVersion on archive Undo in ProjectsView and ProjectSettingsDrawer", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_undo"), name: "Undo Space" });
    const project = makeTestProject({
      id: asProjectId("prj_undo_v1"),
      spaceId: space.id,
      name: "Versioned Project",
      keyPrefix: "VER",
      version: 3,
    });

    const toasts: Array<Parameters<typeof toastManager.add>[0]> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toasts.push(opts);
      return origAdd(opts);
    }) as typeof toastManager.add;

    // 1. ProjectSettingsDrawer: returned version (4) flows into Undo, while undefined omits stale version
    const patchCalls: Array<{
      patch: Record<string, unknown>;
      options?: { readonly baseVersion?: number | undefined } | undefined;
    }> = [];
    const hDrawer = await renderWithApp(
      <ProjectSettingsDrawer
        onDeleted={() => {}}
        onOpenChange={() => {}}
        onOpenSchemaDialog={() => {}}
        onPatchProject={(patch, options) => {
          patchCalls.push({ patch, options });
          return Promise.resolve({ project: { ...project, version: 4, archivedAt: WEB_TEST_ISO } });
        }}
        open
        project={project}
        readonly={false}
        space={undefined}
        spaceArticles={[]}
      />,
      { container: harness.container },
    );

    const doc = harness.document;
    try {
      const archiveBtn = await waitForCondition(
        () =>
          Array.from(doc.body.querySelectorAll("button")).find((b) =>
            b.textContent?.includes("Archive"),
          ),
        { label: "drawer archive button" },
      );
      clickEl(archiveBtn);
      await waitForCondition(() => toasts.length >= 1, { label: "drawer undo toast emitted" });
      await act(async () => {
        const handleUndo = toasts[0]?.actionProps?.onClick as (() => void) | undefined;
        handleUndo?.();
        await Promise.resolve();
      });
      expect(patchCalls[1]).toEqual({ patch: { archived: false }, options: { baseVersion: 4 } });
    } finally {
      await hDrawer.unmount();
    }

    // 2. ProjectsView under SyncEngineProvider: when replica version advances after archive, Undo omits stale baseVersion and reads latest replica version (4)
    toasts.length = 0;
    const queuedOps: Array<{
      readonly op: string;
      readonly entityType?: string | undefined;
      readonly expectedVersion?: number | undefined;
    }> = [];
    const replicaStore = new MemoryReplicaStore("test-projects");
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", space.id, space, { version: 1, updatedAt: WEB_TEST_ISO }),
      buildReplicaEntityRecord("project", project.id, project, {
        spaceId: space.id,
        scopeRootType: "space",
        scopeRootId: space.id,
        version: 3,
        updatedAt: WEB_TEST_ISO,
      }),
    ]);
    const recordQueuedOp = async (op: {
      readonly op: string;
      readonly entityType?: string | undefined;
      readonly expectedVersion?: number | undefined;
    }) => {
      queuedOps.push(op);
      if (
        op.op === "object.patch" &&
        op.entityType === "project" &&
        queuedOps.length === 1
      ) {
        await replicaStore.applyEntriesMonotonic([
          buildReplicaEntityRecord("project", project.id, { ...project, version: 4, archivedAt: WEB_TEST_ISO }, {
            spaceId: space.id,
            scopeRootType: "space",
            scopeRootId: space.id,
            version: 4,
            updatedAt: WEB_TEST_ISO,
          }),
        ]);
      }
      return { mutationId: `mut_${queuedOps.length}` };
    };
    const fakeEngine = {
      enqueueMutation: recordQueuedOp,
      enqueueMutationWithProjection: async (input: {
        readonly op: {
          readonly op: string;
          readonly entityType?: string | undefined;
          readonly expectedVersion?: number | undefined;
        };
      }) => {
        const record = await recordQueuedOp(input.op);
        return { record, appliedEntities: [], deletedEntities: [] };
      },
      getState: () => ({ online: true, pendingCount: 0, inFlightCount: 0 }),
      subscribe: () => () => {},
    } as unknown as NonNullable<SyncEngineContextValue["engine"]>;

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([{ ...project, taskStats: { totalTaskCount: 0, completedTaskCount: 0 } }]);

    const syncQueryClient = createTestQueryClient();
    const router = mountProjectsRouter(<ProjectsView />);
    rendered = await renderWithApp(
      <SyncEngineProvider engine={fakeEngine} queryClient={syncQueryClient} replicaStore={replicaStore}>
        <RouterProvider router={router} />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient: syncQueryClient },
    );

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "projects view versioned card" },
    );
    act(() => {
      card.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }),
      );
    });
    const menu = await waitForCondition(
      () => harness!.document.querySelector('[role="menu"]'),
      { label: "projects context menu" },
    );
    const archiveMenuItem = Array.from(menu.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Archive"),
    );
    clickEl(archiveMenuItem);
    await waitForCondition(() => toasts.length >= 1, { label: "projects archive undo toast" });
    await act(async () => {
      toasts[0]?.actionProps?.onClick?.({} as never);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(queuedOps.map((op) => op.expectedVersion)).toEqual([3, 4]);
  });

  it("syncs ProjectDetailView ?tab=overview, restores Overview scroll snapshot, and captures ProjectsView snapshot on CreateProjectDialog create", async () => {
    harness = installProjectsHarness();
    harness.window.history.replaceState(null, "", `/projects/prj_p_w2`);
    clearRouteContextSnapshots();
    const space = makeTestSpace({ id: asSpaceId("spc_p_w2"), name: "Platform" });
    const existing = makeTestProject({
      id: asProjectId("prj_p_w2"),
      spaceId: space.id,
      name: "Core Platform",
      keyPrefix: "PLT",
    });
    const createdProject = makeTestProject({
      id: asProjectId("prj_p_w2_new"),
      spaceId: space.id,
      name: "Next Project",
      keyPrefix: "NXT",
    });

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.get = () => Promise.resolve(existing);
    client.projects.list = () => Promise.resolve([existing]);
    client.projects.create = () => Promise.resolve(createdProject);
    client.tasks.list = () => Promise.resolve([]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [], total: 0, hasMore: false });
    client.workflows.listStates = () => Promise.resolve([]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);

    const tabsSeen: string[] = [];
    const detailRouter = mountProjectsRouter(
      <ProjectDetailView
        projectId={existing.id}
        tab="tasks"
        onTabChange={(nextTab) => tabsSeen.push(nextTab)}
        taskUrlState={{}}
        onTaskUrlStateChange={() => {}}
      />,
      `/projects/${existing.id}`,
    );
    rendered = await renderWithApp(<RouterProvider router={detailRouter} />, {
      container: harness.container,
      client,
    });

    const overviewTab = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-detail-tab-overview"]'),
      { label: "project overview tab trigger" },
    );
    clickEl(overviewTab);
    expect(tabsSeen).toEqual(["overview"]);

    // When rendered in overview tab with a saved snapshot on /projects/$projectId?tab=overview, scroll viewport restores.
    harness.window.history.replaceState(null, "", `/projects/${existing.id}?tab=overview`);
    recordRouteContextSnapshot(`/projects/${existing.id}?tab=overview`, {
      kind: "list",
      scrollTop: 185,
      anchorId: null,
    });
    const overviewRouter = mountProjectsRouter(
      <ProjectDetailView
        projectId={existing.id}
        tab="overview"
        onTabChange={() => {}}
        taskUrlState={{}}
        onTaskUrlStateChange={() => {}}
      />,
      `/projects/${existing.id}?tab=overview`,
    );
    await rendered.unmount();
    rendered = await renderWithApp(<RouterProvider router={overviewRouter} />, {
      container: harness.container,
      client,
    });
    await waitForCondition(
      () => {
        const detailRoot = harness!.container.querySelector('[data-testid="project-detail-view"]');
        return Array.from(detailRoot?.querySelectorAll("div") ?? []).some((div) => div.scrollTop === 185)
          ? true
          : null;
      },
      { label: "project overview scroll snapshot restored" },
    );

    // Creating a project from ProjectsView records a /projects list snapshot before opening the created project.
    harness.window.history.replaceState(null, "", "/projects");
    clearRouteContextSnapshots();
    const projectsRouter = mountProjectsRouter(<ProjectsView />, "/projects");
    await rendered.unmount();
    rendered = await renderWithApp(<RouterProvider router={projectsRouter} />, {
      container: harness.container,
      client,
    });
    const createBtn = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="projects-create-btn"]'),
      { label: "projects create button" },
    );
    clickEl(createBtn);
    const nameInput = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLInputElement>('[data-testid="create-project-name"]'),
      { label: "create project dialog input" },
    );
    setInputValue(nameInput, "Next Project");
    clickEl(harness.document.body.querySelector('[data-testid="create-project-submit"]'));

    await waitForCondition(
      () => projectsRouter.state.location.pathname === `/projects/${createdProject.id}`,
      { label: "navigated to newly created project" },
    );
    expect(peekRouteContextSnapshot("/projects")).toMatchObject({
      kind: "list",
      anchorId: createdProject.id,
    });
    clearRouteContextSnapshots();
  });

  it("distinguishes filter-empty from no-projects empty, shows read-only keyPrefix + destructive-outline delete in settings, and offers New task CTA in empty project guide", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_w503"), name: "Workspace" });
    const emptyProject = makeTestProject({
      id: asProjectId("prj_w503_empty"),
      spaceId: space.id,
      name: "Fresh Project",
      keyPrefix: "FRSH",
      descriptionDocId: null,
      taskStats: { totalTaskCount: 0, completedTaskCount: 0 },
    });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([emptyProject]);
    client.projects.get = () => Promise.resolve(emptyProject);
    client.projects.listMilestones = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [], total: 0, hasMore: false });
    client.workflows.listStates = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);

    const filteredRouter = mountProjectsRouter(
      <ProjectsView urlState={{ q: "nonexistent-needle" }} />,
      "/projects",
    );
    rendered = await renderWithApp(<RouterProvider router={filteredRouter} />, {
      container: harness.container,
      client,
    });
    const filterEmpty = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="projects-empty"]'),
      { label: "projects filter empty rendered" },
    );
    expect(filterEmpty.textContent).toContain("No matching projects");
    expect(filterEmpty.querySelector('[data-testid="projects-clear-filters-btn"]')).not.toBeNull();
    expect(filterEmpty.textContent).not.toContain("New Project");

    await rendered.unmount();
    const detailRouter = mountProjectsRouter(
      <ProjectDetailView projectId={emptyProject.id} />,
      `/projects/${emptyProject.id}`,
    );
    rendered = await renderWithApp(<RouterProvider router={detailRouter} />, {
      container: harness.container,
      client,
    });
    const newTaskGuideBtn = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-empty-guide-new-task"]'),
      { label: "project empty guide new task button" },
    );
    expect(newTaskGuideBtn.textContent).toContain("New task");

    clickEl(harness.container.querySelector('[data-testid="project-settings-btn"]'));
    const prefixDisplay = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="project-settings-key-prefix"]'),
      { label: "read-only key prefix display" },
    );
    expect(prefixDisplay.tagName).not.toBe("INPUT");
    expect(prefixDisplay.textContent).toBe("FRSH");
    const deleteBtn = harness.document.body.querySelector('[data-testid="project-delete-btn"]');
    expect(deleteBtn?.getAttribute("data-inkade-variant")).toBe("destructive-outline");
  });

  it("C-P1-43: embedded project tasks stay in list view even when global tasks.viewMode is agenda", async () => {
    harness = installProjectsHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_llp"), name: "LLP Space" });
    const project = makeTestProject({
      id: asProjectId("prj_llp"),
      spaceId: space.id,
      name: "List Lock Project",
      keyPrefix: "LLP",
      taskStats: { totalTaskCount: 1, completedTaskCount: 0 },
    });
    const unscheduledTask = makeTestTask({
      id: asTaskId("tsk_unscheduled_llp"),
      projectId: project.id,
      spaceId: project.spaceId,
      title: "Unscheduled project task",
      scheduledDate: null,
    });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.projects.list = () => Promise.resolve([project]);
    client.projects.get = () => Promise.resolve(project);
    client.projects.listMilestones = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([unscheduledTask]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [unscheduledTask], total: 1, hasMore: false, nextCursor: null });
    client.workflows.listStates = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);
    const prevMode = usePreferencesStore.getState().preferences.tasks.viewMode;
    usePreferencesStore.getState().updatePreferences({ tasks: { viewMode: "agenda" } });
    try {
      const router = mountProjectsRouter(
        <ProjectDetailView projectId={project.id} />,
        `/projects/${project.id}`,
      );
      rendered = await renderWithApp(<RouterProvider router={router} />, {
        container: harness.container,
        client,
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="tasks-virtual-list"]') !== null,
        { label: "embedded tasks renders list view despite global agenda preference" },
      );
      expect(harness.container.querySelector('[data-testid="tasks-agenda-view"]')).toBeNull();
      expect(harness.container.textContent).toContain("Unscheduled project task");
    } finally {
      usePreferencesStore.getState().updatePreferences({ tasks: { viewMode: prevMode } });
    }
  });
});
