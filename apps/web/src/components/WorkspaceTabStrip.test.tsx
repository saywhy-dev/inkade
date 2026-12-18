import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import React, { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { registerSaveFlushHandler } from "@inkade/ui";
import {
  clearUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
} from "../features/shell/workspace-shell-store.ts";
import {
  useWorkspaceTabsStore,
  type WorkspaceTabItem,
} from "../features/shell/workspace-tabs-store.ts";
import { type WorkspacePathNavigationOptions } from "./shell/route-meta-resolver.ts";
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
    clearUnsavedNavigationBlocker();
    harness?.cleanup();
    harness = null;
    useWorkspaceTabsStore.getState().resetAll();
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
    // Pre-populate tab_daily / tab_doc strip against /docs/doc_strip?peek=doc:doc_side initial entry.
    await router.navigate({ to: "/docs/$docId", params: { docId: "doc_strip" }, search: { peek: "doc:doc_side" } as never });
    await act(async () => {
      await Promise.resolve();
    });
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
    // Pre-populate tab_daily / tab_doc strip against /docs/doc_strip?peek=doc:doc_side initial entry.
    await router.navigate({ to: "/docs/$docId", params: { docId: "doc_strip" }, search: { peek: "doc:doc_side" } as never });
    await act(async () => {
      await Promise.resolve();
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="workspace-tab-strip"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("auto-collapses single tab in Web browser mode while keeping single tab visible in Tauri Desktop mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    useWorkspaceTabsStore.setState({
      activeTabId: "tab_doc",
      closedTabs: [],
      tabs: [TABS[0]!],
    });

    let setTauriMode: ((next: boolean) => void) | null = null;
    function StripModeHost(): React.ReactElement {
      const [tauri, setTauri] = React.useState(false);
      setTauriMode = setTauri;
      return (
        <WorkspaceTabStrip
          enabled
          isDesktop
          isTauriDesktop={tauri}
          onNavigatePath={() => {}}
          onOpenCommandPalette={() => {}}
          pathname="/docs/doc_strip"
          searchStr=""
        />
      );
    }
    const router = createStripRouter(<StripModeHost />);
    // Pre-populate tab_daily / tab_doc strip against /docs/doc_strip?peek=doc:doc_side initial entry.
    await router.navigate({ to: "/docs/$docId", params: { docId: "doc_strip" }, search: { peek: "doc:doc_side" } as never });
    await act(async () => {
      await Promise.resolve();
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="workspace-tab-strip"]')).toBeNull();

      // Expanding to 2 tabs on Web reveals the strip
      act(() => {
        useWorkspaceTabsStore.setState({ tabs: TABS });
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="workspace-tab-strip"]'),
        { label: "web strip expands when tabs.length >= 2" },
      );

      // Single tab on Tauri Desktop stays visible
      act(() => {
        useWorkspaceTabsStore.setState({ tabs: [TABS[0]!] });
        setTauriMode?.(true);
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="workspace-tab-strip"]'),
        { label: "desktop strip visible for single tab" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("flushes active save handlers and confirms before closing a dirty active tab", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    useWorkspaceTabsStore.setState({
      activeTabId: "tab_doc",
      closedTabs: [],
      tabs: TABS,
    });

    const events: string[] = [];
    const unregisterFlush = registerSaveFlushHandler(() => {
      events.push("flush");
    });
    setUnsavedNavigationBlocker({
      shouldBlock: true,
      confirmMessage: "You have unsaved edits",
      options: {
        onSaveAndLeave: () => {
          events.push("save");
          return Promise.resolve(true);
        },
        onDiscardAndLeave: () => {
          events.push("discard");
        },
      },
    });

    const navigated: string[] = [];
    const router = createStripRouter(
      <WorkspaceTabStrip
        enabled
        isDesktop
        isTauriDesktop
        onNavigatePath={(path) => navigated.push(path)}
        onOpenCommandPalette={() => {}}
        pathname="/docs/doc_strip"
        searchStr=""
      />,
    );
    // Pre-populate tab_daily / tab_doc strip against /docs/doc_strip?peek=doc:doc_side initial entry.
    await router.navigate({ to: "/docs/$docId", params: { docId: "doc_strip" }, search: { peek: "doc:doc_side" } as never });
    await act(async () => {
      await Promise.resolve();
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const strip = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="workspace-tab-strip"]'),
        { label: "workspace tab strip mounted for dirty close" },
      );
      const closeBtn = strip.querySelector<HTMLButtonElement>('button[aria-label="Close tab"]');
      click(closeBtn);

      expect(events).toEqual(["flush"]);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);

      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="tab-close-unsaved-dialog"]'),
        { label: "tab close unsaved confirmation dialog" },
      );
      const keepBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("Keep Editing"),
      );
      click(keepBtn);
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);

      click(closeBtn);
      const dialog2 = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="tab-close-unsaved-dialog"]'),
        { label: "tab close unsaved dialog reopened" },
      );
      const saveBtn = [...dialog2.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("Save & Leave"),
      );
      await act(async () => {
        saveBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => (useWorkspaceTabsStore.getState().tabs.length === 1 ? true : null),
        { label: "tab closed after Save & Leave" },
      );
      expect(events).toEqual(["flush", "flush", "save"]);
      expect(navigated).toEqual(["/daily"]);
    } finally {
      unregisterFlush();
      await handle.unmount();
    }
  });

  it("strips ?peek= from tab paths, passes replace: true on tab switch/close, and highlights matching tab on history traversal without duplicates", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    harness.window.scrollTo = () => {};
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    useWorkspaceTabsStore.setState({
      activeTabId: "tab_doc",
      closedTabs: [],
      tabs: TABS,
    });

    const navCalls: Array<{ readonly path: string; readonly replace?: boolean | undefined }> = [];
    function ReactiveStrip(): React.ReactElement {
      const loc = useRouterState({ select: (s) => s.location });
      return (
        <WorkspaceTabStrip
          enabled
          isDesktop
          isTauriDesktop
          onNavigatePath={(path, opts?: WorkspacePathNavigationOptions) =>
            navCalls.push({ path, replace: opts?.replace })
          }
          onOpenCommandPalette={() => {}}
          pathname={loc.pathname}
          searchStr={loc.searchStr ?? ""}
        />
      );
    }
    const router = createStripRouter(<ReactiveStrip />);

    // Pre-populate tab_daily / tab_doc strip against /docs/doc_strip?peek=doc:doc_side initial entry.
    await router.navigate({ to: "/docs/$docId", params: { docId: "doc_strip" }, search: { peek: "doc:doc_side" } as never });
    await act(async () => {
      await Promise.resolve();
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const strip = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="workspace-tab-strip"]'),
        { label: "strip mounted with peek query" },
      );
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);
      expect(useWorkspaceTabsStore.getState().tabs.every((tab) => !tab.path.includes("peek="))).toBe(true);

      const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"]')];
      click(tabs[1]);
      expect(navCalls[0]).toEqual({ path: "/daily", replace: true });

      await act(async () => {
        await router.navigate({ to: "/daily" });
      });
      await waitForCondition(
        () => useWorkspaceTabsStore.getState().activeTabId === "tab_daily",
        { label: "tab_daily activated" },
      );

      // History back highlights existing tab_doc without spawning a duplicate tab.
      act(() => {
        router.history.back();
      });
      await waitForCondition(
        () =>
          router.state.location.pathname === "/docs/doc_strip" &&
          useWorkspaceTabsStore.getState().activeTabId === "tab_doc",
        { label: "history traversal highlighted tab_doc" },
      );
      expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(2);

      // Closing active tab passes replace: true to onNavigatePath.
      const closeBtn = strip.querySelector<HTMLButtonElement>('button[aria-label="Close tab"]');
      click(closeBtn);
      expect(navCalls[navCalls.length - 1]).toEqual({ path: "/daily", replace: true });
    } finally {
      await handle.unmount();
    }
  });
});
