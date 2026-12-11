import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asHighlightId,
  asSpaceId,
  type SpaceSummaryResponse,
  type WorkspaceHighlightItem,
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
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { DocumentListView } from "../library/DocumentListView.tsx";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { SpaceCollaborationTab } from "./SpaceCollaborationTab.tsx";
import { SpaceHubHeader } from "./SpaceHubHeader.tsx";
import { SpaceHubView } from "./SpaceHubView.tsx";
import { SpaceOverviewDrawer } from "./SpaceOverviewDrawer.tsx";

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

function mountWithSpaceRouter(ui: React.ReactElement, initialPath = "/spaces/spc_research") {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = ["/docs/$docId", "/settings/$section", "/spaces/$spaceId", "/library"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

function makeSpaceSummary(spaceId: ReturnType<typeof asSpaceId>): SpaceSummaryResponse {
  return {
    spaceId,
    documentCount: 3,
    openTaskCount: 1,
    completedTaskCount: 0,
    activeThreadCount: 2,
    waitingThreadCount: 0,
    openHighlightCount: 5,
    pinnedDocuments: [],
  };
}

describe("SpaceHub Wave 3.1: single header, locked scope, collab parity & 404", () => {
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

  it("renders ViewLoadErrorCard not-found state without header for nonexistent spaceId (J-02)", async () => {
    harness = installSpaceDomHarness();
    const realSpace = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const missingId = asSpaceId("spc_nonexistent");

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify({ spaces: [realSpace] }), { status: 200 }));
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [realSpace]);

    const router = mountWithSpaceRouter(
      <SpaceHubView spaceId={missingId} />,
      `/spaces/${missingId}`,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    const notFound = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-hub-not-found"]'),
      { label: "space hub 404 card" },
    );

    expect(notFound.textContent).toContain("Space not found");
    expect(notFound.textContent).toContain("spc_nonexistent");
    expect(harness.container.querySelector('[data-testid="space-hub-header"]')).toBeNull();
    expect(harness.container.textContent).not.toContain("Create article");

    clickElement(harness.container.querySelector('[data-testid="space-hub-not-found-back"]'));
    await waitForCondition(
      () => router.state.location.pathname === "/library",
      { label: "navigate back to library" },
    );
  });

  it("suppresses inner duplicate header, defaults to list+split preview, and locks spaceId filter scope (F-10 + L2-01)", async () => {
    harness = installSpaceDomHarness();
    const researchSpace = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const otherSpace = makeTestSpace({ id: asSpaceId("spc_personal"), name: "Personal" });
    const researchDoc = makeTestDoc({
      id: asDocumentId("doc_res_1"),
      spaceId: researchSpace.id,
      title: "Research Overview",
      kind: "article",
    });
    const personalDoc = makeTestDoc({
      id: asDocumentId("doc_pers_1"),
      spaceId: otherSpace.id,
      title: "Personal Journal",
      kind: "article",
    });

    const seenDocUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/spaces/spc_research/summary")) {
        return Promise.resolve(
          new Response(JSON.stringify(makeSpaceSummary(researchSpace.id)), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(
          new Response(JSON.stringify({ spaces: [researchSpace, otherSpace] }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/preferences")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              preferences: { library: { viewMode: "grid", displayOptions: { showSplitPreview: true } } },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.includes("/api/v1/documents?")) {
        seenDocUrls.push(url);
        const parsed = new URL(url, "http://localhost");
        const reqSpace = parsed.searchParams.get("spaceId");
        const docs = reqSpace === researchSpace.id ? [researchDoc] : [researchDoc, personalDoc];
        return Promise.resolve(
          new Response(JSON.stringify({ documents: docs, total: docs.length, hasMore: false }), {
            status: 200,
          }),
        );
      }
      if (url.includes("/api/v1/documents/doc_res_1")) {
        return Promise.resolve(
          new Response(JSON.stringify({ document: researchDoc, backlinks: [] }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [researchSpace, otherSpace]);
    queryClient.setQueryData(
      inkadeQueryKeys.spaceSummary(researchSpace.id),
      makeSpaceSummary(researchSpace.id),
    );
    queryClient.setQueryData(inkadeQueryKeys.spaceSchemas(), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), []);
    queryClient.setQueryData(inkadeQueryKeys.preferences(), {
      library: { viewMode: "grid", displayOptions: { showSplitPreview: true } },
    });

    const router = mountWithSpaceRouter(
      <SpaceHubView
        renderDocsTab={() => (
          <DocumentListView
            spaceId={researchSpace.id}
            urlState={{ filter: `space:${otherSpace.id}` }}
          />
        )}
        spaceId={researchSpace.id}
      />,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    await waitForCondition(
      () => (harness!.container.textContent ?? "").includes("Research Overview"),
      { label: "embedded space docs loaded" },
    );

    // F-10: only SpaceHubHeader owns <h1>SpaceName</h1>, no duplicate <h1> in toolbar
    const h1s = harness.container.querySelectorAll("h1");
    expect(h1s.length).toBe(1);
    expect(h1s[0]?.textContent).toBe("Research");

    // F-10: default Space Hub docs view uses split list preview even if global viewMode is grid
    expect(harness.container.querySelector('[data-testid="library-full-width-list"]')).toBeNull();
    const listBtn = harness.container.querySelector<HTMLButtonElement>('button[aria-label="List"]');
    expect(listBtn?.hasAttribute("data-pressed")).toBe(true);

    // L2-01: route spaceId must not leak into removable filter chips or unlock other spaces
    expect(harness.container.querySelector('[data-testid="library-active-filter-chips"]')).toBeNull();
    expect(harness.container.textContent).not.toContain("Personal Journal");
    const paginatedLibraryUrls = seenDocUrls.filter((u) => u.includes("limit=100"));
    expect(paginatedLibraryUrls.length).toBeGreaterThan(0);
    expect(paginatedLibraryUrls.every((u) => u.includes(`spaceId=${researchSpace.id}`))).toBe(true);

    // F-10 coexistence: user can switch Space Hub docs view to Table while keeping single header
    const tableBtn = harness.container.querySelector<HTMLButtonElement>('button[aria-label="Table"]');
    clickElement(tableBtn);
    await waitForCondition(
      () => harness!.container.querySelector("table") !== null,
      { label: "switched space hub docs to table" },
    );
    expect(harness.container.querySelectorAll("h1").length).toBe(1);
  });

  it("unifies overview/header Collaboration total, cross-layer settings arrow, and SpaceCollaborationTab error state (L2-13)", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const summary = makeSpaceSummary(space.id);
    let failCollabFetch = true;

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/highlights") && failCollabFetch) {
        return Promise.resolve(new Response("Upstream error", { status: 500 }));
      }
      if (url.includes("/api/v1/highlights")) {
        const hl: WorkspaceHighlightItem = {
          id: asHighlightId("hl_1"),
          workspaceId: space.workspaceId,
          documentId: asDocumentId("doc_1"),
          anchorKind: "quote",
          quote: "Synced quote",
          prefixContext: "",
          suffixContext: "",
          color: "amber",
          noteMarkdown: "",
          bindingId: null,
          status: "open",
          resolvedAt: null,
          resolvedByType: null,
          commentCount: 0,
          createdAt: WEB_TEST_ISO,
          updatedAt: WEB_TEST_ISO,
          documentTitle: "Doc One",
          documentKind: "article",
          spaceId: space.id,
          documentTags: [],
        };
        return Promise.resolve(
          new Response(JSON.stringify({ highlights: [hl], total: 1, hasMore: false }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);

    const router = mountWithSpaceRouter(
      <div>
        <SpaceHubHeader
          activeTab="docs"
          onOpenOverview={() => undefined}
          onTabChange={() => undefined}
          space={space}
          summary={summary}
        />
        <SpaceOverviewDrawer
          isReadOnly={false}
          onOpenChange={() => undefined}
          onOpenSchemaDialog={() => undefined}
          onSelectTab={() => undefined}
          open
          space={space}
          summary={summary}
        />
        <SpaceCollaborationTab pinnedDocuments={[]} spaceId={space.id} />
      </div>,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    const collabTotalBadge = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="space-overview-stat-collab-total"]'),
      { label: "overview collab total badge" },
    );
    expect(collabTotalBadge.textContent).toBe("7");
    expect(
      harness.container.querySelector('[data-testid="space-hub-tab-collab"]')?.textContent,
    ).toContain("7");

    const settingsBtn = harness.document.body.querySelector(
      '[data-testid="space-overview-settings-btn"]',
    );
    expect(settingsBtn?.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);

    const errorCard = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-collab-error"]'),
      { label: "space collaboration error card" },
    );
    expect(errorCard.textContent).toContain("Unable to load space");
    failCollabFetch = false;
  });
});
