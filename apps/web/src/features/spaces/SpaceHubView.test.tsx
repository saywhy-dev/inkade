import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asSavedViewId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type SpaceSummaryResponse,
  type WorkspaceHighlightItem,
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
  makeTestBinding,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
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

function makeHighlight(
  overrides: Partial<WorkspaceHighlightItem> = {},
): WorkspaceHighlightItem {
  return {
    id: asHighlightId("hl_space_1"),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_space_1"),
    anchorKind: "quote",
    quote: "Architecture invariant quote",
    prefixContext: "",
    suffixContext: "",
    color: "amber",
    noteMarkdown: "Needs follow-up review",
    bindingId: null,
    status: "open",
    resolvedAt: null,
    resolvedByType: null,
    commentCount: 2,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    documentTitle: "Architecture Notes",
    documentKind: "article",
    spaceId: asSpaceId("spc_research"),
    documentTags: ["arch"],
    ...overrides,
  };
}

function mountWithSpaceRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = ["/docs/$docId", "/settings/$section", "/spaces/$spaceId", "/library"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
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
      sidePeekDocId: null,
      quickCaptureOpen: false,
      quickCapturePrefill: null,
      spaceDialog: { open: false },
    });
  });

  it("renders Space Hub header, summary counts, and overview drawer with pinned Side Peek", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research Hub" });
    const pinnedDoc = makeTestDoc({
      id: asDocumentId("doc_pinned_1"),
      spaceId: space.id,
      title: "Core Spec",
      pinned: true,
    });
    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 7,
      openTaskCount: 3,
      completedTaskCount: 2,
      activeThreadCount: 2,
      waitingThreadCount: 1,
      openHighlightCount: 4,
      pinnedDocuments: [pinnedDoc],
    };

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.documents.list = () => Promise.resolve([pinnedDoc]);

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
      () => harness!.container.textContent?.includes("Research Hub") === true,
      { label: "space hub header loaded" },
    );

    const docsTab = harness.container.querySelector('[data-testid="space-hub-tab-docs"]');
    const tasksTab = harness.container.querySelector('[data-testid="space-hub-tab-tasks"]');
    const collabTab = harness.container.querySelector('[data-testid="space-hub-tab-collab"]');

    expect(docsTab?.textContent).toContain("Documents");
    expect(docsTab?.textContent).toContain("7");
    expect(tasksTab?.textContent).toContain("Tasks");
    expect(tasksTab?.textContent).toContain("3");
    expect(collabTab?.textContent).toContain("Collaboration");
    expect(collabTab?.textContent).toContain("6");
    expect(harness.container.querySelector('[data-testid="mock-docs-tab"]')).not.toBeNull();

    clickElement(harness.container.querySelector('[data-testid="space-hub-overview-btn"]'));

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="space-overview-drawer"]'),
      { label: "space overview drawer" },
    );
    expect(drawer.textContent).toContain("Space overview");
    expect(drawer.textContent).toContain("Core Spec");
    expect(drawer.querySelector('[data-testid="space-overview-stat-docs"]')?.textContent).toContain("7");
    expect(drawer.querySelector('[data-testid="space-overview-stat-tasks"]')?.textContent).toContain("3");
    expect(drawer.querySelector('[data-testid="space-overview-stat-threads"]')?.textContent).toContain("2");
    expect(drawer.querySelector('[data-testid="space-overview-stat-annotations"]')?.textContent).toContain("4");
    expect(drawer.querySelector('[data-testid="space-overview-schema-btn"]')).not.toBeNull();

    clickElement(drawer.querySelector(`[data-testid="space-overview-side-peek-${pinnedDoc.id}"]`));
    expect(useWorkspaceShellStore.getState().sidePeekDocId).toBe(pinnedDoc.id);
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
      openHighlightCount: 0,
      pinnedDocuments: [],
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(emptySummary);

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
      target: "task",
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
      openHighlightCount: 0,
      pinnedDocuments: [],
    };
    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);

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

  it("renders Collaboration tab grouped by document, filters out other-space/completed threads, and supports Side Peek", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const docInSpace = makeTestDoc({
      id: asDocumentId("doc_space_1"),
      spaceId: space.id,
      title: "Architecture Notes",
    });
    const activeBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_active_1"),
      documentId: docInSpace.id,
      documentTitle: docInSpace.title,
      title: "Verify concurrency model",
      status: "waiting_input",
      lastSummary: "Awaiting confirmation on lock mode",
    });
    const completedBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_done_1"),
      documentId: docInSpace.id,
      title: "Completed thread should be hidden",
      status: "completed",
    });
    const otherSpaceBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_other_1"),
      documentId: asDocumentId("doc_other_space"),
      title: "Other space thread should be hidden",
      status: "running",
    });
    const openHighlight = makeHighlight({
      id: asHighlightId("hl_open_1"),
      documentId: docInSpace.id,
      documentTitle: docInSpace.title,
      spaceId: space.id,
    });

    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 1,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 1,
      waitingThreadCount: 1,
      openHighlightCount: 1,
      pinnedDocuments: [],
    };

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.spaces.getSummary = () => Promise.resolve(summary);
    client.documents.list = () => Promise.resolve([docInSpace]);
    client.threadBindings.list = () =>
      Promise.resolve([activeBinding, completedBinding, otherSpaceBinding]);
    client.highlights.listAll = () =>
      Promise.resolve({ highlights: [openHighlight], total: 1, hasMore: false });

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
    expect(collabCard.textContent).toContain("Verify concurrency model");
    expect(collabCard.textContent).toContain("Architecture invariant quote");
    expect(collabCard.textContent).not.toContain("Completed thread should be hidden");
    expect(collabCard.textContent).not.toContain("Other space thread should be hidden");

    clickElement(collabCard.querySelector(`[data-testid="collab-side-peek-${docInSpace.id}"]`));
    expect(useWorkspaceShellStore.getState().sidePeekDocId).toBe(docInSpace.id);

    clickElement(harness.container.querySelector('[data-testid="space-hub-tab-docs"]'));
    expect(tabChanges).toEqual(["docs"]);
  });

  it("preserves legacy /spaces/$spaceId query params in spaceSearchSchema while parsing tab safely", () => {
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
    expect(legacyParsed.sort).toBe("title");
    expect(legacyParsed.dir).toBe("asc");
    expect(legacyParsed.kind).toBe("article");
    expect(legacyParsed.tag).toBe("arch");
    expect(legacyParsed.pinnedOnly).toBe(true);
    expect(legacyParsed.unreadOnly).toBe(true);
    expect(legacyParsed.filter).toBe("pinned");
    expect(legacyParsed.q).toBe("convergence");
    expect(legacyParsed.doc).toBe(asDocumentId("doc_123"));
    expect(legacyParsed.viewId).toBe(asSavedViewId("view_456"));

    const collabParsed = spaceSearchSchema.parse({ tab: "collab", q: "agent" });
    expect(collabParsed.tab).toBe("collab");
    expect(collabParsed.q).toBe("agent");

    const invalidTabParsed = spaceSearchSchema.parse({ tab: "unknown" });
    expect(invalidTabParsed.tab).toBeUndefined();
  });
});
