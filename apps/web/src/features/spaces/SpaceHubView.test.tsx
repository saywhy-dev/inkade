import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type EntityCommentListItem,
  type ProjectWithTaskStats,
  type SpaceSummaryResponse,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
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
  makeTestBinding,
  makeTestComment,
  makeTestDoc,
  makeTestProject,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { TasksViewUrlState } from "../tasks/types.ts";
import { spaceSearchSchema } from "./space-search.ts";
import { SpaceHubView } from "./SpaceHubView.tsx";
import type { SpaceHubTab } from "./types.ts";

function installSpaceDomHarness(): WebDomHarness {
  const domHarness = installWebDomHarness({ locale: "en-US" });
  domHarness.window.scrollTo = () => {};
  domHarness.window.HTMLElement.prototype.scrollTo = () => {};
  return domHarness;
}

function clickElement(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/** Hand-held promise so a test can prove the in-flight state before the response lands. */
function createDeferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function tabText(harness: WebDomHarness, tab: string): string {
  return (
    harness.container
      .querySelector(`[data-testid="space-hub-tab-${tab}"]`)
      ?.textContent?.replace(/\s+/g, "") ?? ""
  );
}

function makeEmptySummary(spaceId: ReturnType<typeof asSpaceId>): SpaceSummaryResponse {
  return {
    spaceId,
    documentCount: 1,
    openTaskCount: 0,
    completedTaskCount: 0,
    activeThreadCount: 0,
    waitingThreadCount: 0,
    openCommentCount: 0,
    pinnedDocuments: [],
  };
}

function makeCommentItem(
  overrides: Partial<EntityCommentListItem> = {},
): EntityCommentListItem {
  return {
    ...makeTestComment({
      id: asEntityCommentId("cmt_space_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_research"),
      targetType: "document",
      targetId: asDocumentId("doc_space_1"),
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Architecture invariant quote", anchorStatus: "anchored" },
      bodyMarkdown: "Needs follow-up review",
      status: "open",
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    }),
    targetTitle: "Architecture Notes",
    targetTags: ["arch"],
    ...overrides,
  };
}

function mountWithSpaceRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = [
    "/docs/$docId",
    "/settings/$section",
    "/spaces/$spaceId",
    "/library",
    "/projects",
    "/projects/$projectId",
    "/tasks",
  ].map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }));
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/spaces/spc_research"] }),
  });
}

describe("SpaceHubView", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.setState({
      quickCaptureOpen: false,
      quickCapturePrefill: null,
      spaceDialog: { open: false },
    });
    useWorkspaceShellStore.getState().clearPeekStack();
  });

  it("renders Space Hub header, summary counts, projects tab, and overview drawer with Space guidance attestation", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({
      id: asSpaceId("spc_research"),
      name: "Research Hub",
      guidanceDocId: asDocumentId("doc_pinned_1"),
    });
    const pinnedDoc = makeTestDoc({
      id: asDocumentId("doc_pinned_1"),
      spaceId: space.id,
      title: "Core Spec",
      pinned: true,
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedHash: null,
    });
    const project = makeTestProject({
      id: asProjectId("prj_space_1"),
      spaceId: space.id,
      name: "Kernel V2",
      keyPrefix: "KRN",
    });
    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 7,
      openTaskCount: 3,
      completedTaskCount: 2,
      activeThreadCount: 2,
      waitingThreadCount: 1,
      openCommentCount: 4,
      pinnedDocuments: [pinnedDoc],
    };

    let attestedCalled = false;
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.projects.list = () => Promise.resolve([project]);
    client.documents.list = () => Promise.resolve([pinnedDoc]);
    client.documents.get = () => Promise.resolve(pinnedDoc);
    client.guidance.resolve = () =>
      Promise.resolve({
        layers: [],
        rejections: [
          {
            code: "GUIDANCE_UNATTESTED",
            docId: pinnedDoc.id,
            layerKind: "space",
            scopeId: space.id,
            reason: "missing_attestation",
          },
        ],
        dropped: [],
        totalTokens: 0,
        maxTokensPerLayer: 1500,
        maxTotalTokens: 6000,
        renderedMarkdown: "",
      });
    client.documents.attestOwner = () => {
      attestedCalled = true;
      return Promise.resolve({ ...pinnedDoc, ownerAttestedAt: WEB_TEST_ISO });
    };

    const router = mountWithSpaceRouter(
      <SpaceHubView
        renderDocsTab={() => <div data-testid="mock-docs-tab">Docs body</div>}
        spaceId={space.id}
      />,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () =>
        harness!.container.textContent?.includes("Research Hub") === true &&
        tabText(harness!, "docs") === "Documents7" &&
        tabText(harness!, "tasks") === "Tasks3" &&
        tabText(harness!, "projects") === "Projects1" &&
        harness!.container.querySelector('[data-testid="space-hub-collab-link"]')?.textContent === "Activity7",
      { label: "space hub header and tab counters loaded" },
    );

    const docsTab = harness.container.querySelector('[data-testid="space-hub-tab-docs"]');
    const tasksTab = harness.container.querySelector('[data-testid="space-hub-tab-tasks"]');
    const projectsTab = harness.container.querySelector('[data-testid="space-hub-tab-projects"]');
    const collabTab = harness.container.querySelector('[data-testid="space-hub-tab-collab"]');
    const collabLink = harness.container.querySelector('[data-testid="space-hub-collab-link"]');

    expect(docsTab?.textContent).toContain("Documents");
    expect(docsTab?.textContent).toContain("7");
    expect(tasksTab?.textContent).toContain("Tasks");
    expect(tasksTab?.textContent).toContain("3");
    expect(projectsTab?.textContent).toContain("Projects");
    expect(projectsTab?.textContent).toContain("1");
    expect(collabTab).toBeNull();
    expect(collabLink?.getAttribute("role")).toBe("tab");
    expect(collabLink?.closest('[role="tablist"]')).not.toBeNull();
    expect(collabLink?.textContent).toContain("Activity");
    expect(collabLink?.textContent).toContain("7");

    clickElement(harness.container.querySelector('[data-testid="space-hub-overview-btn"]'));

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="space-overview-drawer"]'),
      { label: "space overview drawer" },
    );
    expect(drawer.textContent).toContain("Space overview");
    expect(drawer.textContent).toContain("Core Spec");
    expect(drawer.querySelector('[data-testid="space-overview-stat-docs"]')?.textContent).toContain("7");
    expect(drawer.querySelector('[data-testid="space-overview-stat-tasks"]')?.textContent).toContain("3");
    expect(drawer.querySelector('[data-testid="space-overview-stat-projects"]')?.textContent).toContain("1");
    expect(drawer.querySelector('[data-testid="space-overview-stat-threads"]')?.textContent).toContain("3");
    expect(drawer.querySelector('[data-testid="space-overview-stat-annotations"]')?.textContent).toContain("4");
    await waitForCondition(
      () => drawer.querySelector('[data-testid="space-guidance-unattested-badge"]'),
      { label: "space guidance unattested badge" },
    );

    const attestBtn = await waitForCondition(
      () => drawer.querySelector('[data-testid="space-guidance-attest-btn"]'),
      { label: "space guidance re-attest button" },
    );
    clickElement(attestBtn);
    await waitForCondition(() => attestedCalled, { label: "space guidance owner attest called" });

    clickElement(drawer.querySelector(`[data-testid="space-overview-side-peek-${pinnedDoc.id}"]`));
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${pinnedDoc.id}`,
      { label: "space overview peek updates URL ?peek" },
    );
  });

  it("shows calm empty tasks prompt when open + completed = 0 and opens Quick Capture for task in space", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const emptySummary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 1,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 0,
      waitingThreadCount: 0,
      openCommentCount: 0,
      pinnedDocuments: [],
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(emptySummary);
    client.projects.list = () => Promise.resolve([]);

    const router = mountWithSpaceRouter(
      <SpaceHubView spaceId={space.id} tab="tasks" />,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const cta = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-hub-empty-tasks-cta"]'),
      { label: "empty tasks CTA" },
    );
    expect(harness.container.textContent).toContain("No tasks in this Space");

    clickElement(cta);
    const storeState = useWorkspaceShellStore.getState();
    expect(storeState.quickCaptureOpen).toBe(true);
    expect(storeState.quickCapturePrefill).toEqual({
      intent: "task",
      destination: "space",
      spaceId: space.id,
    });
  });

  it("scopes Tasks tab strictly to spaceId even when task filter patch omits space", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 2,
      openTaskCount: 2,
      completedTaskCount: 0,
      activeThreadCount: 0,
      waitingThreadCount: 0,
      openCommentCount: 0,
      pinnedDocuments: [],
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.projects.list = () => Promise.resolve([]);

    const seenStates: Array<{ space?: string | undefined; group?: string | undefined }> = [];
    let capturedOnChange: ((patch: Partial<TasksViewUrlState>) => void) | null = null;

    const router = mountWithSpaceRouter(
      <SpaceHubView
        renderTasksTab={(urlState, onUrlStateChange) => {
          seenStates.push({ space: urlState.space, group: urlState.group });
          capturedOnChange = onUrlStateChange;
          return <div data-testid="scoped-tasks-tab">{urlState.space}</div>;
        }}
        spaceId={space.id}
        tab="tasks"
      />,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const scopedEl = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="scoped-tasks-tab"]'),
      { label: "scoped tasks tab" },
    );
    expect(scopedEl.textContent).toBe(space.id);

    act(() => {
      capturedOnChange?.({ group: "today" });
    });
    expect(seenStates[seenStates.length - 1]).toEqual({ space: space.id, group: "today" });
  });

  it("renders Collaboration annotations by target entity with a secondary AI ledger link", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const docInSpace = makeTestDoc({
      id: asDocumentId("doc_space_1"),
      spaceId: space.id,
      title: "Architecture Notes",
    });
    const activeBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_active_1"),
      spaceId: space.id,
      target: { entityType: "document", entityId: docInSpace.id },
      targetTitle: docInSpace.title,
      title: "Verify concurrency model",
      status: "waiting_input",
      lastSummary: "Awaiting confirmation on lock mode",
    });
    const completedBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_done_1"),
      spaceId: space.id,
      target: { entityType: "document", entityId: docInSpace.id },
      title: "Completed thread should be hidden",
      status: "completed",
    });
    const otherSpaceBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_other_1"),
      spaceId: asSpaceId("spc_other"),
      target: { entityType: "document", entityId: asDocumentId("doc_other_space") },
      title: "Other space thread should be hidden",
      status: "running",
    });
    const openComment = makeCommentItem({
      id: asEntityCommentId("cmt_open_1"),
      targetType: "document",
      targetId: docInSpace.id,
      targetTitle: docInSpace.title,
      spaceId: space.id,
    });

    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 1,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 1,
      waitingThreadCount: 1,
      openCommentCount: 1,
      pinnedDocuments: [],
    };

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.projects.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([docInSpace]);
    client.threadBindings.list = () =>
      Promise.resolve([activeBinding, completedBinding, otherSpaceBinding]);
    client.comments.list = () => Promise.resolve([openComment]);

    const tabChanges: SpaceHubTab[] = [];
    const router = mountWithSpaceRouter(
      <SpaceHubView
        onTabChange={(next) => tabChanges.push(next)}
        spaceId={space.id}
        tab="collab"
      />,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const collabCard = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="space-collab-doc-${docInSpace.id}"]`),
      { label: "grouped collaboration card" },
    );

    expect(collabCard.textContent).toContain("Architecture Notes");
    expect(collabCard.textContent).toContain("Architecture invariant quote");
    expect(harness.container.textContent).toContain("Verify concurrency model");
    expect(harness.container.textContent).not.toContain("View AI activity ledger");
    expect(harness.container.textContent).not.toContain("Completed thread should be hidden");
    expect(harness.container.textContent).not.toContain("Other space thread should be hidden");

    clickElement(collabCard.querySelector(`[data-testid="collab-side-peek-${docInSpace.id}"]`));
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === `doc:${docInSpace.id}`,
      { label: "space collab peek updates URL ?peek" },
    );

    clickElement(harness.container.querySelector('[data-testid="space-hub-tab-docs"]'));
    expect(tabChanges).toEqual(["docs"]);
  });

  it("embeds Projects toolbar directly into WorkspaceLayout header inside Space Hub without duplicate h1", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_space_embed"),
      spaceId: space.id,
      name: "Embedded Kernel Project",
      keyPrefix: "EMB",
    });
    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 1,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 0,
      waitingThreadCount: 0,
      openCommentCount: 0,
      pinnedDocuments: [],
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.projects.list = () => Promise.resolve([project]);
    client.tasks.list = () => Promise.resolve([]);

    const router = mountWithSpaceRouter(<SpaceHubView spaceId={space.id} tab="projects" />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "embedded project card rendered" },
    );
    expect(card.textContent).toContain("Embedded Kernel Project");

    const header = harness.container.querySelector('[data-testid="projects-header"]');
    expect(header?.querySelector('[data-testid="projects-search-input"]')).not.toBeNull();
    expect(header?.querySelector('[data-testid="projects-create-btn"]')).not.toBeNull();
    expect(header?.querySelector("h1")).toBeNull();
    expect(harness.container.querySelectorAll("h1").length).toBe(1);
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
  });

  it("holds the projects loading state instead of the empty state until a slow project response lands", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_deferred"),
      spaceId: space.id,
      name: "Deferred Kernel Project",
      keyPrefix: "DFR",
    });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(makeEmptySummary(space.id));
    const projectResponse = createDeferred<readonly ProjectWithTaskStats[]>();
    client.projects.list = () => projectResponse.promise;

    const queryClient = createTestQueryClient();
    const router = mountWithSpaceRouter(<SpaceHubView spaceId={space.id} tab="projects" />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-hub-tab-projects"]'),
      { label: "space hub projects tab mounted" },
    );
    expect(harness.container.querySelector('[data-testid="projects-loading"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
    expect(harness.container.textContent).not.toContain("No projects yet");

    act(() => projectResponse.resolve([project]));

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "deferred project card rendered" },
    );
    expect(card.textContent).toContain("Deferred Kernel Project");
    expect(harness.container.querySelector('[data-testid="projects-loading"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();

    const projectQueries = queryClient
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[1] === "projects");
    expect(projectQueries).toHaveLength(1);
    expect(projectQueries[0]?.queryKey).toEqual(
      inkadeQueryKeys.projects({ spaceId: space.id, includeArchived: false }),
    );
  });

  it("renders the projects empty state only after an empty project response resolves", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(makeEmptySummary(space.id));
    const projectResponse = createDeferred<readonly ProjectWithTaskStats[]>();
    client.projects.list = () => projectResponse.promise;

    const router = mountWithSpaceRouter(<SpaceHubView spaceId={space.id} tab="projects" />);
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

    act(() => projectResponse.resolve([]));

    const empty = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="projects-empty"]'),
      { label: "projects empty state" },
    );
    expect(empty.textContent).toContain("No projects yet");
    expect(harness.container.querySelector('[data-testid="projects-loading"]')).toBeNull();
    expect(harness.container.querySelectorAll('[data-testid^="project-card-"]')).toHaveLength(0);
  });

  it("shows a retryable projects error instead of the empty state and recovers on retry", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const project = makeTestProject({
      id: asProjectId("prj_recovered"),
      spaceId: space.id,
      name: "Recovered Kernel Project",
      keyPrefix: "RCV",
    });
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(makeEmptySummary(space.id));
    let attempts = 0;
    client.projects.list = () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("projects unavailable"))
        : Promise.resolve([project]);
    };

    const router = mountWithSpaceRouter(<SpaceHubView spaceId={space.id} tab="projects" />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const errorCard = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-hub-projects-error"]'),
      { label: "space hub projects error state" },
    );
    expect(errorCard.textContent).toContain("Unable to load projects");
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="projects-loading"]')).toBeNull();

    clickElement(harness.container.querySelector('[data-testid="space-hub-projects-retry"]'));

    const card = await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="project-card-${project.id}"]`),
      { label: "recovered project card rendered" },
    );
    expect(card.textContent).toContain("Recovered Kernel Project");
    expect(harness.container.querySelector('[data-testid="space-hub-projects-error"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="projects-empty"]')).toBeNull();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it("supports docs/tasks/projects/collab in spaceSearchSchema", () => {
    const legacyParsed = spaceSearchSchema.parse({
      view: "table",
      sort: "title",
      dir: "asc",
      kind: "article",
      tag: "arch",
      pinnedOnly: "true",
      unreadOnly: true,
      filter: "pinned",
      q: "convergence",
      doc: "doc_123",
      viewId: "view_456",
    });

    expect(legacyParsed.tab).toBeUndefined();
    expect(legacyParsed.view).toBe("table");
    expect(legacyParsed.doc).toBe(asDocumentId("doc_123"));
    expect(legacyParsed.viewId).toBe(asSavedViewId("view_456"));

    expect(spaceSearchSchema.parse({ tab: "projects" }).tab).toBe("projects");
    expect(spaceSearchSchema.parse({ tab: "collab", q: "agent" }).tab).toBe("collab");
    expect(spaceSearchSchema.parse({ tab: "unknown" }).tab).toBeUndefined();
  });

  it("aligns SpaceHubHeader documentCount with direct + subspace docs and labels direct vs total units (M0)", async () => {
    harness = installSpaceDomHarness();
    const parentSpace = makeTestSpace({ id: asSpaceId("spc_parent"), name: "Engineering", slug: "eng" });
    const childSpace = makeTestSpace({
      id: asSpaceId("spc_child"),
      parentId: parentSpace.id,
      name: "Frontend",
      slug: "fe",
    });
    const unrelatedSpace = makeTestSpace({ id: asSpaceId("spc_other"), name: "Other", slug: "other" });
    const docs = [
      ...Array.from({ length: 3 }, (_, idx) =>
        makeTestDoc({ id: asDocumentId(`doc_dir_${idx + 1}`), spaceId: parentSpace.id, title: `Direct ${idx + 1}` }),
      ),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeTestDoc({ id: asDocumentId(`doc_sub_${idx + 1}`), spaceId: childSpace.id, title: `Subspace ${idx + 1}` }),
      ),
      makeTestDoc({ id: asDocumentId("doc_unrelated"), spaceId: unrelatedSpace.id, title: "Unrelated" }),
    ];
    const summary: SpaceSummaryResponse = {
      spaceId: parentSpace.id,
      documentCount: 7,
      directDocumentCount: 3,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 0,
      waitingThreadCount: 0,
      openCommentCount: 0,
      pinnedDocuments: [],
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([parentSpace, childSpace, unrelatedSpace]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.projects.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);
    client.documents.listPage = () => Promise.resolve({ documents: docs, total: docs.length, hasMore: false , nextCursor: null });

    const router = mountWithSpaceRouter(
      <SpaceHubView
        renderDocsTab={() => (
          <div data-testid="space-hub-visible-docs-count">
            {docs.filter((d) => d.spaceId === parentSpace.id || d.spaceId === childSpace.id).length}
          </div>
        )}
        spaceId={parentSpace.id}
        tab="docs"
      />,
    );
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const docsTab = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="space-hub-tab-docs"]'),
      { label: "docs tab with subspace breakdown" },
    );
    await waitForCondition(() => (docsTab.textContent?.includes("7") ? true : null), {
      label: "docs tab shows 7 total docs",
    });
    expect(docsTab.getAttribute("title")).toBe("3 direct · 7 incl. subspaces");
    expect(harness.container.querySelector('[data-testid="space-hub-visible-docs-count"]')?.textContent).toBe("7");
  });
});
