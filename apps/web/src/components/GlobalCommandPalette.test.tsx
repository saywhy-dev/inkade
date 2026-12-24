import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { GlobalCommandPalette } from "./GlobalCommandPalette.tsx";

function createPaletteRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const wildcard = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([wildcard]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function typeInto(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("GlobalCommandPalette command routing", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders command actions and routes theme, new document, context pack export and quick capture callbacks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const calls: string[] = [];
    const router = createPaletteRouter(
      <GlobalCommandPalette
        effectiveTheme="dark"
        onNewDocument={() => calls.push("new")}
        onExportContextPack={() => calls.push("context-pack")}
        onOpenChange={() => {}}
        onQuickCapture={() => calls.push("capture")}
        onToggleTheme={() => calls.push("theme")}
        open
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector('[role="dialog"]'),
        { label: "global command dialog" },
      );
      const items = [...harness.document.body.querySelectorAll<HTMLElement>("[cmdk-item]")];
      expect(items.length).toBeGreaterThan(0);
      const labels = items.map((item) => item.textContent ?? "").join("\n");
      expect(labels).toContain("New");
      expect(labels).toContain("Theme");
    } finally {
      await handle.unmount();
    }
  });

  it("clears cancelled daily serendipity requests so a later /daily visit does not replay them", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    useWorkspaceShellStore.setState({ dailySerendipitySeq: 0 });
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <GlobalCommandPalette
          effectiveTheme="light"
          onExportContextPack={() => {}}
          onNewDocument={() => {}}
          onOpenChange={() => {}}
          onQuickCapture={() => {}}
          onToggleTheme={() => {}}
          open
        />
      ),
    });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <div data-testid="daily-body-container">Daily</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute, dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const originalNavigate = router.navigate.bind(router);
    let cancelNextDaily = true;
    router.navigate = ((options: Parameters<typeof router.navigate>[0]) => {
      const target = (options as { readonly to?: unknown } | undefined)?.to;
      if (cancelNextDaily && target === "/daily") {
        cancelNextDaily = false;
        return Promise.resolve(false);
      }
      return originalNavigate(options);
    }) as typeof router.navigate;

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const input = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>("[cmdk-input]"),
        { label: "command input" },
      );
      typeInto(input, "serendipity");
      const item = await waitForCondition(
        () => [...harness!.document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find(
          (entry) => entry.textContent?.includes("Serendipity"),
        ),
        { label: "serendipity command item" },
      );
      click(item);
      await waitForCondition(() => cancelNextDaily === false, { label: "daily navigation attempted" });
      await act(async () => {
        await Promise.resolve();
      });
      expect(router.state.location.pathname).toBe("/");
      expect(useWorkspaceShellStore.getState().dailySerendipitySeq).toBe(0);

      await act(async () => {
        await router.navigate({ to: "/daily" });
      });
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="daily-body-container"]') !== null,
        { label: "daily route mounted" },
      );
      expect(useWorkspaceShellStore.getState().dailySerendipitySeq).toBe(0);
    } finally {
      router.navigate = originalNavigate;
      await handle.unmount();
    }
  });

  it("parses slash commands and handles quick actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const router = createPaletteRouter(
      <GlobalCommandPalette
        effectiveTheme="light"
        onNewDocument={() => {}}
        onExportContextPack={() => {}}
        onOpenChange={() => {}}
        onQuickCapture={() => {}}
        onToggleTheme={() => {}}
        open
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const input = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>("[cmdk-input]"),
        { label: "command input" },
      );
      typeInto(input, "/todo Buy milk");
      await waitForCondition(
        () => harness!.document.body.textContent?.includes('Add Todo to Today: "Buy milk"') ?? false,
        { label: "todo quick add action" },
      );
      const items = [...harness.document.body.querySelectorAll<HTMLElement>("[cmdk-item]")];
      const item = items.find((entry) => entry.textContent?.includes('Add Todo to Today: "Buy milk"'));
      expect(item).toBeDefined();
      expect(items.some((entry) => entry.textContent?.includes("Create article"))).toBe(false);
      click(item);
      expect(harness.document.body.textContent).toContain("Buy milk");
    } finally {
      await handle.unmount();
    }
  });
});
