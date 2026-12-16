import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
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
} from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { SidePeekDrawer } from "./SidePeekDrawer.tsx";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";

function createTestPeekRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const docRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/docs/$docId",
    component: () => <div data-testid="full-doc-page-route" />,
  });
  const libraryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/library",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([docRoute, libraryRoute]),
    history: createMemoryHistory({ initialEntries: ["/library"] }),
  });
}

function clickElement(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("SidePeekDrawer", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
    useWorkspaceShellStore.setState({ sidePeekDocId: null });
  });

  it("opens lazily on openSidePeek, displays DocumentDetailView, navigates full page, and closes on Esc / close", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.scrollTo = () => {};
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const space = makeTestSpace({ id: asSpaceId("spc_peek_1"), name: "Peek Space" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_peek_1"),
      spaceId: space.id,
      title: "Side Peek Spec",
      contentMarkdown: "# Side Peek Spec\n\nDetailed preview body.",
      contentText: "Side Peek Spec Detailed preview body.",
    });

    const client = createTestInkadeClient();
    client.spaces.list = () => Promise.resolve([space]);
    client.propertySchemas.list = () => Promise.resolve([]);
    client.documents.list = () => Promise.resolve([doc]);
    client.documents.get = () => Promise.resolve(doc);
    client.documents.listRevisions = () => Promise.resolve([]);
    client.documents.listBacklinks = () => Promise.resolve([]);
    client.documents.unlinkedMentions = () => Promise.resolve([]);
    client.documents.related = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);
    client.attachments.list = () => Promise.resolve([]);
    client.entityAttachments.list = () => Promise.resolve([]);
    client.tags.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);

    const router = createTestPeekRouter(<SidePeekDrawer />);
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    expect(harness.document.body.querySelector('[data-testid="side-peek-drawer"]')).toBeNull();

    act(() => {
      useWorkspaceShellStore.getState().openSidePeek(doc.id);
    });

    const drawer = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-drawer"]'),
      { label: "side peek drawer open" },
    );

    await waitForCondition(
      () => drawer.textContent?.includes("Side Peek Spec") === true,
      { label: "side peek document loaded", timeoutMs: 4000 },
    );
    expect(drawer.getAttribute("data-inkade-overlay-owner")).toBe("side-peek-drawer");

    act(() => {
      harness!.window.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    await waitForCondition(
      () => drawer.querySelector('[data-testid="document-find-bar"]') !== null,
      { label: "Cmd+F opens find bar inside SidePeekDrawer via overlayOwnerId self-exclusion" },
    );

    act(() => {
      harness!.document.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    await waitForCondition(
      () => useWorkspaceShellStore.getState().sidePeekDocId === null,
      { label: "side peek closed via Escape" },
    );

    act(() => {
      useWorkspaceShellStore.getState().openSidePeek(doc.id);
    });

    const fullPageBtn = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="side-peek-full-page-btn"]'),
      { label: "full page button in side peek" },
    );
    clickElement(fullPageBtn);

    await waitForCondition(
      () => router.state.location.pathname === `/docs/${doc.id}`,
      { label: "navigated to full page document route" },
    );
    expect(useWorkspaceShellStore.getState().sidePeekDocId).toBeNull();
  });
});
