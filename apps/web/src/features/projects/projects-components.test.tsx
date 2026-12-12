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
import { CreateProjectDialog } from "./CreateProjectDialog.tsx";
import { ProjectGuidancePanel } from "./ProjectGuidancePanel.tsx";
import { ProjectMilestonesSection } from "./ProjectMilestonesSection.tsx";
import { ProjectTasksSection } from "./ProjectTasksSection.tsx";
import { computeProjectTaskStats, deriveProjectKeyPrefix } from "./project-presenters.ts";

function installDom(): WebDomHarness {
  const domHarness = installWebDomHarness({ locale: "en-US" });
  domHarness.window.scrollTo = () => {};
  (globalThis as Record<string, unknown>).scrollTo = () => {};
  domHarness.window.HTMLElement.prototype.scrollTo = () => {};
  return domHarness;
}

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    if (el instanceof HTMLElement) {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    }
  });
}

function setInputVal(input: HTMLInputElement | null, value: string): void {
  if (!input) throw new Error("Expected input");
  const proto = Object.getPrototypeOf(input) as object;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  act(() => {
    descriptor?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function mountRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = ["/projects", "/projects/$projectId", "/tasks", "/spaces/$spaceId", "/docs/$docId"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/projects/prj_1"] }),
  });
}

describe("Projects V2 presenters and components", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("derives valid keyPrefix and computes project task progress accurately", () => {
    expect(deriveProjectKeyPrefix("Enterprise Kernel V2")).toBe("ENTE");
    expect(deriveProjectKeyPrefix("99")).toBe("PRJ");
    const stats = computeProjectTaskStats([
      makeTestTask({ id: asTaskId("tsk_1"), completedAt: WEB_TEST_ISO }),
      makeTestTask({ id: asTaskId("tsk_2"), completedAt: null }),
      makeTestTask({ id: asTaskId("tsk_3"), trashedAt: WEB_TEST_ISO }),
    ]);
    expect(stats).toEqual({ open: 1, completed: 1, total: 2, progressPercent: 50 });
  });

  it("creates a project via CreateProjectDialog and handles GUIDANCE_UNATTESTED + owner re-attestation + milestones", async () => {
    harness = installDom();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const guidanceDoc = makeTestDoc({
      id: asDocumentId("doc_guide_1"),
      spaceId: space.id,
      title: "Engineering Rules",
      contentMarkdown: "# Rule 1",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedHash: null,
      version: 2,
    });
    const project = makeTestProject({
      id: asProjectId("prj_1"),
      spaceId: space.id,
      guidanceDocId: guidanceDoc.id,
      taskStats: { totalTaskCount: 1, completedTaskCount: 0 },
    });
    const milestone: ProjectMilestoneRecord = {
      id: asProjectMilestoneId("mls_1"),
      workspaceId: project.workspaceId,
      projectId: project.id,
      name: "M6 Alpha",
      description: "",
      targetDate: "2026-12-22",
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo" });
    const task = makeTestTask({ id: asTaskId("tsk_1"), projectId: project.id, statusId: wf.id, title: "Verify attest" });

    let attestedCalls = 0;
    let attested = false;
    let createdProjectName: string | null = null;
    let createdMilestoneName: string | null = null;

    const client = createTestInkadeClient();
    client.projects.create = (input) => {
      createdProjectName = input.name;
      return Promise.resolve({ ...project, name: input.name });
    };
    client.projects.listMilestones = () => Promise.resolve([milestone]);
    client.projects.createMilestone = (_pid, input) => {
      createdMilestoneName = input.name;
      return Promise.resolve({ ...milestone, id: asProjectMilestoneId("mls_2"), name: input.name });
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
                  contentHash: "b".repeat(64),
                  tokens: 10,
                  truncated: false,
                  precedence: 1,
                  depth: 0,
                },
              ],
              rejections: [],
              dropped: [],
              totalTokens: 10,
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
                  reason: "hash_mismatch",
                },
              ],
              dropped: [],
              totalTokens: 0,
              maxTokensPerLayer: 1500,
              maxTotalTokens: 6000,
              renderedMarkdown: "",
            },
      );
    client.documents.get = () =>
      Promise.resolve(
        attested
          ? { ...guidanceDoc, ownerAttestedAt: WEB_TEST_ISO, ownerAttestedHash: "b".repeat(64) }
          : guidanceDoc,
      );
    client.documents.attestOwner = () => {
      attestedCalls += 1;
      attested = true;
      return Promise.resolve({
        ...guidanceDoc,
        ownerAttestedAt: WEB_TEST_ISO,
        ownerAttestedHash: "b".repeat(64),
      });
    };
    client.tasks.list = () => Promise.resolve([task]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [task], total: 1, hasMore: false });
    client.workflows.listStates = () => Promise.resolve([wf]);

    const router = mountRouter(
      <div>
        <CreateProjectDialog onOpenChange={() => undefined} open spaces={[space]} />
        <ProjectGuidancePanel project={project} readonly={false} spaceArticles={[guidanceDoc]} />
        <ProjectMilestonesSection projectId={project.id} readonly={false} />
        <ProjectTasksSection project={project} readonly={false} />
      </div>,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="project-guidance-unattested-badge"]') !== null,
      { label: "GUIDANCE_UNATTESTED badge rendered" },
    );

    clickEl(harness.container.querySelector('[data-testid="project-guidance-attest-btn"]'));
    await waitForCondition(() => attestedCalls === 1, { label: "owner attest called" });

    setInputVal(harness.container.querySelector<HTMLInputElement>('[data-testid="project-milestone-input"]'), "M6 Beta");
    clickEl(harness.container.querySelector('[data-testid="project-milestone-add-btn"]'));
    await waitForCondition(() => createdMilestoneName === "M6 Beta", { label: "milestone added" });

    setInputVal(harness.document.body.querySelector<HTMLInputElement>('[data-testid="create-project-name"]'), "Kernel V3");
    clickEl(harness.document.body.querySelector('[data-testid="create-project-submit"]'));
    await waitForCondition(() => createdProjectName === "Kernel V3", { label: "project created" });
  });
});
