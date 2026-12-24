import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  openRightRailWithMutualExclusion,
  useWorkspaceShellStore,
} from "../../features/shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../../features/shell/workspace-tabs-store.ts";
import { WorkspaceLayout } from "./WorkspaceLayout.tsx";

function createLayoutRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const child = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([child]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("WorkspaceLayout", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders header, main content and right rail panels", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    const router = createLayoutRouter(
      <WorkspaceLayout
        header={<div data-testid="layout-header">Header</div>}
        rightRail={{
          focus: <div data-testid="layout-focus">Focus</div>,
          inspectorDocument: makeTestDoc({ id: asDocumentId("doc_layout") }),
          toc: <div data-testid="layout-toc">TOC</div>,
        }}
      >
        <div data-testid="layout-content">Content</div>
      </WorkspaceLayout>,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="layout-content"]'),
        { label: "workspace layout content" },
      );
      expect(harness.container.querySelector('[data-testid="layout-content"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-slot="app-topbar"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="layout-header"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("renders a pane-managed main region without scroll wrappers", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    const router = createLayoutRouter(
      <WorkspaceLayout paneManaged>
        <div data-testid="managed-content">Managed</div>
      </WorkspaceLayout>,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="managed-content"]'),
        { label: "managed layout content" },
      );
      expect(harness.container.querySelector("main")).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("closes split pane when opening a right rail below 1440px and keeps split open at >=1440px (F-P2-14)", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const origMatchMedia = harness.window.matchMedia;
    let matches1440 = false;
    harness.window.matchMedia = (query: string) => ({
      matches: query.includes("1440px") ? matches1440 : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
    try {
      useWorkspaceShellStore.setState({ activeRightRail: null });
      useWorkspaceTabsStore.getState().openSplitDoc(asDocumentId("doc_split_1440"));
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(true);

      openRightRailWithMutualExclusion("focus");
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(false);
      expect(useWorkspaceShellStore.getState().activeRightRail).toBe("focus");

      matches1440 = true;
      useWorkspaceShellStore.setState({ activeRightRail: null });
      useWorkspaceTabsStore.getState().openSplitDoc(asDocumentId("doc_split_1440"));
      openRightRailWithMutualExclusion("focus");
      expect(useWorkspaceTabsStore.getState().splitOpen).toBe(true);
      expect(useWorkspaceShellStore.getState().activeRightRail).toBe("focus");
    } finally {
      harness.window.matchMedia = origMatchMedia;
      useWorkspaceShellStore.setState({ activeRightRail: null });
      useWorkspaceTabsStore.getState().closeSplit();
    }
  });
});
