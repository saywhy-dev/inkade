import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  type AdeThreadBinding,
  type EntityCommentListItem,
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
    openCommentCount: 5,
    pinnedDocuments: [],
  };
}

describe("SpaceHub V2: single header, locked scope, collab parity & 404", () => {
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

  it("renders ViewLoadErrorCard not-found state without header for nonexistent spaceId", async () => {
    harness = installSpaceDomHarness();
    const realSpace = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const missingId = asSpaceId("spc_nonexistent");

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify({ spaces: [realSpace] }), { status: 200 }));
      }
      if (url.includes("/api/v1/projects")) {
        return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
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

    clickElement(harness.container.querySelector('[data-testid="space-hub-not-found-back"]'));
    await waitForCondition(
      () => router.state.location.pathname === "/library",
      { label: "navigate back to library" },
    );
  });

  it("suppresses inner duplicate header, defaults to list+split preview, and locks spaceId filter scope", async () => {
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
      if (url.includes("/api/v1/projects")) {
        return Promise.resolve(new Response(JSON.stringify({ projects: [] }), { status: 200 }));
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
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({}), []);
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

    const h1s = harness.container.querySelectorAll("h1");
    expect(h1s.length).toBe(1);
    expect(h1s[0]?.textContent).toBe("Research");

    expect(harness.container.querySelector('[data-testid="library-full-width-list"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="library-active-filter-chips"]')).toBeNull();
    expect(harness.container.textContent).not.toContain("Personal Journal");
    const paginatedLibraryUrls = seenDocUrls.filter((u) => u.includes("limit=100"));
    expect(paginatedLibraryUrls.length).toBeGreaterThan(0);
    expect(paginatedLibraryUrls.every((u) => u.includes(`spaceId=${researchSpace.id}`))).toBe(true);
  });

  it("unifies overview/header Collaboration total, cross-layer settings arrow, and SpaceCollaborationTab error state", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const summary = makeSpaceSummary(space.id);
    let failCollabFetch = true;

    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/comments") && failCollabFetch) {
        return Promise.resolve(new Response("Upstream error", { status: 500 }));
      }
      if (url.includes("/api/v1/comments")) {
        const cmt: EntityCommentListItem = {
          ...makeTestComment({
            id: asEntityCommentId("cmt_1"),
            workspaceId: space.workspaceId,
            spaceId: space.id,
            targetType: "document",
            targetId: asDocumentId("doc_1"),
            anchorKind: "text_quote",
            anchor: { quote: "Synced quote", anchorStatus: "anchored" },
            bodyMarkdown: "",
            status: "open",
            createdAt: WEB_TEST_ISO,
            updatedAt: WEB_TEST_ISO,
          }),
          targetTitle: "Doc One",
          targetTags: [],
        };
        return Promise.resolve(
          new Response(JSON.stringify({ comments: [cmt], total: 1, hasMore: false }), { status: 200 }),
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
      harness.container.querySelector('[data-testid="space-hub-collab-link"]')?.textContent,
    ).toContain("7");

    const errorCard = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-collab-error"]'),
      { label: "space collaboration error card" },
    );
    expect(errorCard.textContent).toContain("Unable to load space");
    failCollabFetch = false;
  });

  it("M4 P0-7 regression: shows matching tab/drawer count and live session capsules without empty state when openCommentCount === 0 and activeThreadCount > 0", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const doc1 = makeTestDoc({ id: asDocumentId("doc_sp_1"), spaceId: space.id, title: "Architecture Notes" });
    const binding1: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_sp_1"),
      spaceId: space.id,
      target: { entityType: "document", entityId: doc1.id },
      targetTitle: doc1.title,
      title: "Codex Security Audit",
      status: "running",
    });
    const binding2: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_sp_2"),
      spaceId: space.id,
      target: { entityType: "document", entityId: doc1.id },
      targetTitle: doc1.title,
      title: "Claude Schema Check",
      status: "waiting_input",
    });
    const threadOnlySummary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 1,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 1,
      waitingThreadCount: 1,
      openCommentCount: 0,
      pinnedDocuments: [],
    };

    const ownerWhoami = {
      principalKind: "user",
      userId: asUserId("usr_sp_owner"),
      workspaceId: asWorkspaceId("ws_default"),
      workspaceRole: "owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    };
    let activeWhoami: Record<string, unknown> = ownerWhoami;
    const canceledUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(JSON.stringify(activeWhoami), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/cancel")) {
        canceledUrls.push(url);
        return Promise.resolve(
          new Response(JSON.stringify({ binding: { ...binding1, status: "canceled" } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(JSON.stringify({ comments: [], total: 0, hasMore: false }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/thread-bindings")) {
        return Promise.resolve(
          new Response(JSON.stringify({ bindings: [binding1, binding2] }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: [doc1], total: 1, hasMore: false }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), ownerWhoami);

    const router = mountWithSpaceRouter(
      <div>
        <SpaceHubHeader
          activeTab="collab"
          onOpenOverview={() => undefined}
          onTabChange={() => undefined}
          space={space}
          summary={threadOnlySummary}
        />
        <SpaceOverviewDrawer
          isReadOnly={false}
          onOpenChange={() => undefined}
          onOpenSchemaDialog={() => undefined}
          onSelectTab={() => undefined}
          open
          space={space}
          summary={threadOnlySummary}
        />
        <SpaceCollaborationTab pinnedDocuments={[]} spaceId={space.id} />
      </div>,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    await waitForCondition(
      () => harness!.container.querySelectorAll('[data-slot="live-session-capsule"]').length === 2,
      { label: "2 active thread capsules rendered in SpaceCollaborationTab" },
    );

    expect(harness.container.querySelector('[data-testid="space-collab-empty"]')).toBeNull();
    expect(harness.container.textContent).not.toContain("Open in Threads");
    expect(harness.container.querySelector('[data-testid="space-hub-collab-link"]')?.textContent).toContain("2");
    expect(harness.document.body.querySelector('[data-testid="space-overview-stat-collab-total"]')?.textContent).toBe("2");

    // Stop action fires cancel mutation
    const stopBtn = harness.container.querySelector<HTMLButtonElement>(
      `[data-testid="thread-capsule-stop-${binding1.id}"]`,
    );
    expect(stopBtn).not.toBeNull();
    await act(async () => {
      stopBtn?.click();
      await Promise.resolve();
    });
    await waitForCondition(() => canceledUrls.some((u) => u.includes(binding1.id)), {
      label: "SpaceCollaborationTab capsule stop dispatched",
    });

    // Viewer read-only enforcement
    const viewerWhoami = {
      principalKind: "token",
      userId: null,
      tokenId: asApiTokenId("tok_sp_viewer"),
      workspaceId: asWorkspaceId("ws_default"),
      scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    };
    activeWhoami = viewerWhoami;
    act(() => {
      queryClient.setQueryData(inkadeQueryKeys.whoami(), viewerWhoami);
    });
    await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="thread-capsule-stop-${binding1.id}"]`) === null,
      { label: "SpaceCollaborationTab read-only hides mutation controls" },
    );
  });

  it("M4 P0-7 waiting-only regression: counts waitingThreadCount when activeThreadCount === 0 and openCommentCount === 0", async () => {
    harness = installSpaceDomHarness();
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const doc1 = makeTestDoc({ id: asDocumentId("doc_wait_1"), spaceId: space.id, title: "Waiting Doc" });
    const waitingBinding: AdeThreadBinding = makeTestBinding({
      id: asThreadBindingId("bnd_wait_only"),
      spaceId: space.id,
      target: { entityType: "document", entityId: doc1.id },
      targetTitle: doc1.title,
      title: "Waiting Input Session",
      status: "waiting_input",
    });
    const waitingOnlySummary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 1,
      openTaskCount: 0,
      completedTaskCount: 0,
      activeThreadCount: 0,
      waitingThreadCount: 1,
      openCommentCount: 0,
      pinnedDocuments: [],
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/comments")) {
        return Promise.resolve(
          new Response(JSON.stringify({ comments: [], total: 0, hasMore: false }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/thread-bindings")) {
        return Promise.resolve(
          new Response(JSON.stringify({ bindings: [waitingBinding] }), { status: 200 }),
        );
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: [doc1], total: 1, hasMore: false }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_sp_owner"),
      workspaceId: asWorkspaceId("ws_default"),
      workspaceRole: "owner",
      scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    });

    const router = mountWithSpaceRouter(
      <div>
        <SpaceHubHeader
          activeTab="collab"
          onOpenOverview={() => undefined}
          onTabChange={() => undefined}
          space={space}
          summary={waitingOnlySummary}
        />
        <SpaceOverviewDrawer
          isReadOnly={false}
          onOpenChange={() => undefined}
          onOpenSchemaDialog={() => undefined}
          onSelectTab={() => undefined}
          open
          space={space}
          summary={waitingOnlySummary}
        />
        <SpaceCollaborationTab pinnedDocuments={[]} spaceId={space.id} />
      </div>,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });

    await waitForCondition(
      () => harness!.container.querySelectorAll('[data-slot="live-session-capsule"]').length === 1,
      { label: "1 waiting_input live session capsule rendered in SpaceCollaborationTab" },
    );

    expect(harness.container.querySelector('[data-testid="space-collab-empty"]')).toBeNull();
    expect(harness.container.querySelector('[data-testid="space-hub-collab-link"]')?.textContent).toContain("1");
    expect(harness.document.body.querySelector('[data-testid="space-overview-stat-collab-total"]')?.textContent).toBe("1");
    expect(harness.document.body.querySelector('[data-testid="space-overview-stat-threads"]')?.textContent).toContain("1");
  });

  it("renders clickable nested parent-space ancestor chain in SpaceHubHeader and routes on click", async () => {
    harness = installWebDomHarness({ url: "http://localhost/spaces/spc_leaf", locale: "en-US" });
    const rootSpace = makeTestSpace({ id: asSpaceId("spc_root"), name: "Company" });
    const midSpace = makeTestSpace({
      id: asSpaceId("spc_mid"),
      name: "Engineering",
      parentId: rootSpace.id,
    });
    const leafSpace = makeTestSpace({
      id: asSpaceId("spc_leaf"),
      name: "Sync Core",
      parentId: midSpace.id,
    });
    const allSpaces = [rootSpace, midSpace, leafSpace];
    const client = createTestInkadeClient();
    const router = mountWithSpaceRouter(
      <SpaceHubHeader
        activeTab="docs"
        onOpenOverview={() => {}}
        onTabChange={() => {}}
        space={leafSpace}
        spaces={allSpaces}
        summary={makeSpaceSummary(leafSpace.id)}
      />,
      `/spaces/${leafSpace.id}`,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const chain = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="space-hub-parent-chain"]'),
      { label: "space hub parent chain rendered" },
    );
    const rootBtn = chain.querySelector<HTMLButtonElement>(`[data-testid="space-hub-ancestor-${rootSpace.id}"]`);
    const midBtn = chain.querySelector<HTMLButtonElement>(`[data-testid="space-hub-ancestor-${midSpace.id}"]`);
    expect(rootBtn?.textContent).toContain("Company");
    expect(midBtn?.textContent).toContain("Engineering");
    expect(chain.querySelector(`[data-testid="space-hub-ancestor-${leafSpace.id}"]`)).toBeNull();

    clickElement(midBtn);
    await waitForCondition(
      () => router.state.location.pathname === `/spaces/${midSpace.id}`,
      { label: "navigated to clicked parent space" },
    );

    const selectedCalls: string[] = [];
    await rendered.unmount();
    const callbackRouter = mountWithSpaceRouter(
      <SpaceHubHeader
        activeTab="docs"
        onOpenOverview={() => {}}
        onSelectSpace={(sid) => selectedCalls.push(sid)}
        onTabChange={() => {}}
        space={leafSpace}
        spaces={allSpaces}
        summary={makeSpaceSummary(leafSpace.id)}
      />,
      `/spaces/${leafSpace.id}`,
    );
    rendered = await renderWithApp(<RouterProvider router={callbackRouter} />, {
      container: harness.container,
      client,
    });
    const cbRootBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="space-hub-ancestor-${rootSpace.id}"]`),
      { label: "root space ancestor button" },
    );
    clickElement(cbRootBtn);
    expect(selectedCalls).toEqual([rootSpace.id]);
  });
});
