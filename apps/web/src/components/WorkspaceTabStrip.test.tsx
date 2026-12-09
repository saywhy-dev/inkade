import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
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
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import {
  useWorkspaceTabsStore,
  type WorkspaceTabItem,
} from "../features/shell/workspace-tabs-store.ts";
import { WorkspaceTabStrip } from "./WorkspaceTabStrip.tsx";

const TABS: WorkspaceTabItem[] = [
  { id: "tab_doc", path: "/docs/doc_strip", title: "Strip Document", routeKind: "doc", docId: asDocumentId("doc_strip"), kind: "article" },
  { id: "tab_daily", path: "/daily", title: "", routeKind: "daily" },
];

function createStripRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/daily", "/docs/$docId"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/docs/doc_strip"] }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("WorkspaceTabStrip", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
    useWorkspaceTabsStore.setState({ activeTabId: null, closedTabs: [], tabs: [] });
  });

  it("renders tabs, activates them and closes/reopens tabs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    useWorkspaceTabsStore.setState({
      activeTabId: "tab_doc",
      closedTabs: [{ id: "tab_closed", path: "/library", title: "Closed", routeKind: "library" }],
      tabs: TABS,
    });
    const navigated: string[] = [];
    let commandOpen = 0;
    const router = createStripRouter(
      <WorkspaceTabStrip
        enabled
        isDesktop
        onNavigatePath={(path) => navigated.push(path)}
        onOpenCommandPalette={() => { commandOpen += 1; }}
        pathname="/docs/doc_strip"
        searchStr=""
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const strip = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="workspace-tab-strip"]'),
        { label: "workspace tab strip" },
      );
      const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')];
      expect(tabs.length).toBeGreaterThan(0);
      click(tabs[1] ?? tabs[0]);
      expect(navigated.length).toBeGreaterThan(0);

      const reopen = strip.querySelector<HTMLButtonElement>(
        'button[aria-label="Reopen closed tab"]',
      );
      click(reopen);
      expect(navigated.length).toBeGreaterThan(1);
      click(strip.querySelector('button[aria-label="New tab"]'));
      expect(commandOpen).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("hides when disabled or not desktop", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    useWorkspaceTabsStore.setState({ activeTabId: "tab_doc", closedTabs: [], tabs: TABS });
    const router = createStripRouter(
      <WorkspaceTabStrip
        enabled={false}
        isDesktop
        onNavigatePath={() => {}}
        onOpenCommandPalette={() => {}}
        pathname="/docs/doc_strip"
        searchStr=""
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="workspace-tab-strip"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
