import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type EntityLinkRecord,
  type ProjectMilestoneRecord,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { inkadeQueryKeys } from "@inkade/sdk";
import { SEMANTIC_PALETTE } from "@inkade/ui";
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
import { flushActiveSaveHandlers } from "../../lib/shortcuts.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { CreateProjectDialog } from "./CreateProjectDialog.tsx";
import { ProjectGuidancePanel } from "./ProjectGuidancePanel.tsx";
import { ProjectMainDocumentSection } from "./ProjectMainDocumentSection.tsx";
import { ProjectMilestonesSection } from "./ProjectMilestonesSection.tsx";
import { ProjectRelatedDocumentsSection } from "./ProjectRelatedDocumentsSection.tsx";
import { ProjectTasksSection } from "./ProjectTasksSection.tsx";
import {
  computeProjectTaskStats,
  deriveProjectKeyPrefix,
  getProjectStatusStyle,
  PROJECT_STATUS_ORDER,
} from "./project-presenters.ts";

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

function setInputVal(input: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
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

  it("ProjectMainDocumentSection guards dirty draft across refetch, flushes via Cmd+S, deduplicates concurrent saves, and resets on doc switch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_main_doc"), name: "Main Doc Space" });
    const doc1 = makeTestDoc({
      id: asDocumentId("doc_main_1"),
      spaceId: space.id,
      title: "Main Spec 1",
      contentMarkdown: "Server v1 body",
      version: 1,
    });
    const doc2 = makeTestDoc({
      id: asDocumentId("doc_main_2"),
      spaceId: space.id,
      title: "Main Spec 2",
      contentMarkdown: "Doc two body",
      version: 1,
    });

    let serverDoc1 = doc1;
    let doc1FetchCount = 0;
    let resolveUpdate: ((value: typeof doc1) => void) | null = null;
    const updateCalls: Array<{ readonly id: string; readonly contentMarkdown?: string | undefined; readonly expectedVersion?: number | undefined }> = [];

    const client = createTestInkadeClient();
    client.documents.get = (id) => {
      if (id === doc1.id) {
        doc1FetchCount += 1;
        return Promise.resolve(serverDoc1);
      }
      if (id === doc2.id) {
        return Promise.resolve(doc2);
      }
      return Promise.reject(new Error(`Unexpected document get: ${id}`));
    };
    client.documents.update = (id, input) => {
      updateCalls.push({ id, contentMarkdown: input.contentMarkdown, expectedVersion: input.expectedVersion });
      serverDoc1 = {
        ...serverDoc1,
        contentMarkdown: input.contentMarkdown ?? serverDoc1.contentMarkdown,
        version: serverDoc1.version + 1,
      };
      return new Promise((resolve) => {
        resolveUpdate = resolve;
      });
    };

    const queryClient = createTestQueryClient();
    const project1 = makeTestProject({
      id: asProjectId("prj_main_doc"),
      spaceId: space.id,
      descriptionDocId: doc1.id,
    });
    const project2 = { ...project1, descriptionDocId: doc2.id };

    const app = await renderWithApp(
      <ProjectMainDocumentSection
        creating={false}
        onBindDocument={() => undefined}
        onCreateMainDocument={() => undefined}
        project={project1}
        readonly={false}
      />,
      { container: harness.container, client, queryClient },
    );

    try {
      const pm = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="project-main-document-composer"] .ProseMirror'),
        { label: "project main document composer rendered" },
      );
      await waitForCondition(
        () => (pm.textContent ?? "").includes("Server v1 body"),
        { label: "initial doc1 body hydrated" },
      );

      await act(async () => {
        const pasteEvent = new harness!.window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(pasteEvent, "clipboardData", {
          configurable: true,
          value: {
            files: [],
            getData: (type: string) => (type === "text/plain" ? " Local draft edit" : ""),
          },
        });
        pm.dispatchEvent(pasteEvent);
        await Promise.resolve();
      });
      await waitForCondition(
        () => (pm.textContent ?? "").includes("Local draft edit"),
        { label: "local draft edit reflected in ProseMirror" },
      );

      // Background refetch must not clobber dirty local draft.
      expect(updateCalls).toHaveLength(0);
      serverDoc1 = { ...doc1, contentMarkdown: "Refetched server copy", version: 2 };
      const fetchesBefore = doc1FetchCount;
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: inkadeQueryKeys.document(doc1.id) });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await waitForCondition(() => doc1FetchCount > fetchesBefore, { label: "doc1 refetched" });
      expect(queryClient.getQueryData<typeof doc1>(inkadeQueryKeys.document(doc1.id))?.version).toBe(2);
      expect(pm.textContent).toContain("Local draft edit");
      expect(pm.textContent).not.toContain("Refetched server copy");

      // Cmd+S global save flush saves dirty draft, and concurrent save calls are deduplicated while in-flight.
      await act(async () => {
        flushActiveSaveHandlers();
        await Promise.resolve();
      });
      await waitForCondition(() => updateCalls.length === 1, { label: "first Cmd+S save dispatched" });
      expect(updateCalls[0]?.contentMarkdown).toContain("Local draft edit");
      expect(updateCalls[0]?.expectedVersion).toBe(2);

      await act(async () => {
        flushActiveSaveHandlers();
        pm.dispatchEvent(new harness!.window.FocusEvent("blur", { bubbles: true }));
        await Promise.resolve();
      });
      expect(updateCalls).toHaveLength(1);

      await act(async () => {
        resolveUpdate?.(serverDoc1);
        await Promise.resolve();
      });
      await waitForCondition(
        () => !(harness!.container.textContent ?? "").includes("Saving"),
        { label: "saving indicator cleared" },
      );

      // Edits made while a save is in flight are serialized and auto-resent after it settles.
      const pasteText = async (text: string): Promise<void> => {
        await act(async () => {
          const pasteEvent = new harness!.window.Event("paste", {
            bubbles: true,
            cancelable: true,
          }) as ClipboardEvent;
          Object.defineProperty(pasteEvent, "clipboardData", {
            configurable: true,
            value: {
              files: [],
              getData: (type: string) => (type === "text/plain" ? text : ""),
            },
          });
          pm.dispatchEvent(pasteEvent);
          await Promise.resolve();
        });
      };
      await pasteText(" Follow-up edit");
      await act(async () => {
        flushActiveSaveHandlers();
        await Promise.resolve();
      });
      await waitForCondition(() => updateCalls.length === 2, { label: "second save dispatched" });
      expect(updateCalls[1]?.contentMarkdown).toContain("Follow-up edit");

      // Another edit while #2 is in flight must be queued, not dropped.
      await pasteText(" tail edit");
      await act(async () => {
        flushActiveSaveHandlers();
        pm.dispatchEvent(new harness!.window.FocusEvent("blur", { bubbles: true }));
        await Promise.resolve();
      });
      expect(updateCalls).toHaveLength(2);
      await act(async () => {
        resolveUpdate?.(serverDoc1);
        await Promise.resolve();
      });
      await waitForCondition(() => updateCalls.length === 3, {
        label: "queued edit auto-resent after in-flight save settles",
      });
      expect(updateCalls[2]?.contentMarkdown).toContain("tail edit");
      expect(updateCalls[2]?.expectedVersion).toBe(updateCalls[1]!.expectedVersion! + 1);
      await act(async () => {
        resolveUpdate?.(serverDoc1);
        await Promise.resolve();
      });
      await waitForCondition(
        () => !(harness!.container.textContent ?? "").includes("Saving"),
        { label: "queued save settled" },
      );

      // Switching doc.id clears dirty state and hydrates the new document.
      await app.rerender(
        <ProjectMainDocumentSection
          creating={false}
          onBindDocument={() => undefined}
          onCreateMainDocument={() => undefined}
          project={project2}
          readonly={false}
        />,
      );
      await waitForCondition(
        () => {
          const nextPm = harness!.container.querySelector<HTMLElement>(
            '[data-testid="project-main-document-composer"] .ProseMirror',
          );
          return Boolean(nextPm?.textContent?.includes("Doc two body"));
        },
        { label: "doc2 content hydrated on switch" },
      );
    } finally {
      await app.unmount();
    }
  });

  it("ProjectRelatedDocumentsSection lists linked docs, unlinks, and creates a linked related doc", async () => {
    harness = installDom();
    const space = makeTestSpace({ id: asSpaceId("spc_rel_docs"), name: "Related Space" });
    const project = makeTestProject({ id: asProjectId("prj_rel_docs"), spaceId: space.id, name: "Rel Proj" });
    const existingDoc = makeTestDoc({
      id: asDocumentId("doc_rel_existing"),
      spaceId: space.id,
      title: "Architecture Spec",
    });
    const newDoc = makeTestDoc({
      id: asDocumentId("doc_rel_created"),
      spaceId: space.id,
      title: "Untitled",
    });

    let links: EntityLinkRecord[] = [
      {
        id: asLinkId("lnk_rel_1"),
        workspaceId: asWorkspaceId("ws_default"),
        srcType: "project",
        srcId: project.id,
        srcSpaceId: space.id,
        dstType: "document",
        dstId: existingDoc.id,
        dstSpaceId: space.id,
        dstUnresolvedKey: null,
        relationKind: "relates_to",
        anchor: null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    let createdDocCalls = 0;
    let unlinkedId: string | null = null;

    const client = createTestInkadeClient();
    client.links.list = () => Promise.resolve(links);
    client.links.delete = (linkId) => {
      unlinkedId = linkId;
      links = links.filter((l) => l.id !== linkId);
      return Promise.resolve();
    };
    client.links.create = (input) => {
      const createdLink: EntityLinkRecord = {
        id: asLinkId("lnk_rel_2"),
        workspaceId: asWorkspaceId("ws_default"),
        srcType: input.srcType,
        srcId: input.srcId,
        srcSpaceId: space.id,
        dstType: input.dstType ?? null,
        dstId: input.dstId ?? null,
        dstSpaceId: space.id,
        dstUnresolvedKey: null,
        relationKind: input.relationKind ?? "relates_to",
        anchor: null,
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      };
      links = [...links, createdLink];
      return Promise.resolve(createdLink);
    };
    client.documents.create = () => {
      createdDocCalls += 1;
      return Promise.resolve(newDoc);
    };

    const router = mountRouter(
      <ProjectRelatedDocumentsSection
        project={project}
        readonly={false}
        spaceArticles={[existingDoc, newDoc]}
      />,
    );
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () => (harness!.container.textContent ?? "").includes("Architecture Spec"),
      { label: "linked related doc rendered" },
    );

    clickEl(harness.container.querySelector(`[data-testid="project-related-doc-unlink-${existingDoc.id}"]`));
    await waitForCondition(() => unlinkedId === "lnk_rel_1" && links.length === 0, {
      label: "related doc unlinked",
    });

    clickEl(harness.container.querySelector('[data-testid="project-related-doc-create"]'));
    await waitForCondition(() => createdDocCalls === 1 && links.some((l) => l.dstId === newDoc.id), {
      label: "related doc created and linked",
    });
  });

  it("keeps ProjectMilestonesSection heading and count left-aligned away from the filter select", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const project = makeTestProject({ id: asProjectId("prj_align_1"), name: "Align" });
    const client = createTestInkadeClient();
    client.projects.listMilestones = () => Promise.resolve([]);
    const app = await renderWithApp(
      <ProjectMilestonesSection projectId={project.id} readonly={false} />,
      { container: harness.container, client },
    );
    try {
      const section = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="project-milestones-section"]'),
        { label: "milestones section rendered" },
      );
      const headerRow = section.firstElementChild as HTMLElement;
      expect(headerRow.firstElementChild?.tagName).toBe("DIV");
      expect(headerRow.firstElementChild?.querySelector("h2")?.textContent).toBe("Milestones");
      expect(headerRow.firstElementChild?.textContent).toContain("0/0");
      expect(headerRow.querySelector('[data-testid="project-milestone-filter"]')).not.toBeNull();
    } finally {
      await app.unmount();
    }
  });

  it("keeps total milestone counts and shows reset CTA when filtered milestones are empty", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const project = makeTestProject({ id: asProjectId("prj_filter_1"), name: "Filter" });
    const m1: ProjectMilestoneRecord = {
      id: asProjectMilestoneId("mls_f_1"),
      workspaceId: project.workspaceId,
      projectId: project.id,
      name: "Open One",
      description: "",
      targetDate: null,
      sortOrder: 0,
      completedAt: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const m2: ProjectMilestoneRecord = {
      ...m1,
      id: asProjectMilestoneId("mls_f_2"),
      name: "Open Two",
      sortOrder: 1,
    };
    const client = createTestInkadeClient();
    client.projects.listMilestones = () => Promise.resolve([m1, m2]);
    const app = await renderWithApp(
      <ProjectMilestonesSection projectId={project.id} readonly={false} />,
      { container: harness.container, client },
    );
    try {
      const progress = await waitForCondition(
        () => {
          const el = harness!.container.querySelector<HTMLElement>('[data-testid="project-milestones-progress-count"]');
          return el?.textContent === "0/2" ? el : null;
        },
        { label: "milestones loaded with 0/2 progress" },
      );
      clickEl(harness.container.querySelector('[data-testid="project-milestone-filter"]'));
      const completedOption = await waitForCondition(
        () =>
          Array.from(harness!.document.body.querySelectorAll<HTMLElement>('[role="option"]')).find((el) =>
            el.textContent?.includes("Completed"),
          ) ?? null,
        { label: "Completed filter option visible" },
      );
      clickEl(completedOption);
      const filterEmpty = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="project-milestones-filter-empty"]'),
        { label: "filtered empty milestone state shown" },
      );
      expect(progress.textContent).toBe("0/2");
      expect(filterEmpty.textContent).not.toContain("No milestones yet");
      clickEl(harness.container.querySelector('[data-testid="project-milestones-reset-filter"]'));
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="project-milestones-filter-empty"]') === null,
        { label: "milestone reset restored open milestones" },
      );
    } finally {
      await app.unmount();
    }
  });

  it("pairs SEMANTIC_PALETTE border-* classes on all 6 project statuses and renders outline badges in ProjectTasksSection", async () => {
    const expectedHues = {
      backlog: "slate",
      planned: "blue",
      in_progress: "indigo",
      paused: "amber",
      completed: "emerald",
      canceled: "rose",
    } as const;

    expect(PROJECT_STATUS_ORDER).toHaveLength(6);
    for (const status of PROJECT_STATUS_ORDER) {
      const style = getProjectStatusStyle(status);
      const entry = SEMANTIC_PALETTE[expectedHues[status]];
      expect(style.badgeClass).toBe(entry.optionBadgeClass);
      expect(style.dotClass).toBe(entry.optionDotClass);
      expect(style.badgeClass).toMatch(/\bborder-[a-z]+-\d+\/\d+\b/);
    }

    harness = installDom();
    const project = makeTestProject({ id: asProjectId("prj_badge_sec"), name: "Badge Check" });
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wfs_started"), name: "In Progress", category: "started" });
    const task = makeTestTask({
      id: asTaskId("tsk_badge_1"),
      projectId: project.id,
      statusId: wf.id,
      priority: "p2",
      title: "Verify outline badges",
    });
    const client = createTestInkadeClient();
    client.tasks.list = () => Promise.resolve([task]);
    client.tasks.listPage = () => Promise.resolve({ tasks: [task], total: 1, hasMore: false });
    client.workflows.listStates = () => Promise.resolve([wf]);

    const router = mountRouter(<ProjectTasksSection project={project} readonly={false} />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    const row = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-task-${task.id}"]`),
      { label: "project task row rendered" },
    );
    const badges = Array.from(row.querySelectorAll('[data-control-ui="badge"]'));
    expect(badges.length).toBeGreaterThanOrEqual(2);
    for (const badge of badges) {
      expect(badge.getAttribute("data-variant")).toBe("outline");
      expect(badge.getAttribute("data-color")).not.toBe("primary");
    }
  });

  it("renders a single space picker in CreateProjectDialog, guards color/space changes, and omits collapsed advanced fields on submit", async () => {
    harness = installDom();
    const spaceA = makeTestSpace({ id: asSpaceId("spc_alpha"), name: "Alpha" });
    const spaceB = makeTestSpace({ id: asSpaceId("spc_beta"), name: "Beta" });
    let capturedInput: Parameters<typeof client.projects.create>[0] | null = null;
    const client = createTestInkadeClient();
    client.projects.create = (input) => {
      capturedInput = input;
      return Promise.resolve(makeTestProject({ id: asProjectId("prj_single_spc"), name: input.name, spaceId: input.spaceId }));
    };

    const changes: boolean[] = [];
    rendered = await renderWithApp(
      <CreateProjectDialog
        defaultSpaceId={spaceA.id}
        onOpenChange={(next) => changes.push(next)}
        open
        spaces={[spaceA, spaceB]}
      />,
      { container: harness.container, client },
    );

    const toggle = await waitForCondition(
      () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="create-project-advanced-toggle"]'),
      { label: "advanced toggle" },
    );
    expect(harness.document.body.querySelectorAll('[data-testid="create-project-space"]')).toHaveLength(1);
    expect(harness.document.body.querySelector('[data-testid="create-project-advanced"]')).toBeNull();

    clickEl(toggle);
    await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="create-project-advanced"]'),
      { label: "advanced panel opened" },
    );
    expect(harness.document.body.querySelectorAll('[data-testid="create-project-space"]')).toHaveLength(1);

    const roseBtn = harness.document.body.querySelector<HTMLButtonElement>('[data-color="rose"]');
    expect(roseBtn).not.toBeNull();
    clickEl(roseBtn);

    const summaryInput = harness.document.body.querySelector<HTMLTextAreaElement>('[data-testid="create-project-summary"]');
    expect(summaryInput).not.toBeNull();
    setInputVal(summaryInput, "Hidden when collapsed");

    // Color edit triggers discard guard on close
    const cancelBtn = [...harness.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    clickEl(cancelBtn);
    const discardCallout = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="create-project-discard-callout"]'),
      { label: "discard guard after color change" },
    );
    expect(changes).toEqual([]);
    clickEl(discardCallout.querySelector('[data-testid="create-project-discard-callout-continue"]'));

    // Collapse advanced fields, enter name, submit -> collapsed fields must NOT be submitted
    clickEl(toggle);
    setInputVal(harness.document.body.querySelector<HTMLInputElement>('[data-testid="create-project-name"]'), "Lean Project");
    clickEl(harness.document.body.querySelector('[data-testid="create-project-submit"]'));
    await waitForCondition(() => capturedInput !== null, { label: "lean project submitted" });
    expect(capturedInput).toMatchObject({
      spaceId: spaceA.id,
      name: "Lean Project",
      status: "planned",
      color: "indigo",
      summary: "",
      startDate: null,
      targetDate: null,
    });
  });
});
