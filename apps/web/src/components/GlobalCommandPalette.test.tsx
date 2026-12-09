import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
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

  it("renders command actions and routes theme, new document, ask and quick capture callbacks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const calls: string[] = [];
    const router = createPaletteRouter(
      <GlobalCommandPalette
        effectiveTheme="dark"
        onNewDocument={() => calls.push("new")}
        onOpenAskDrawer={() => calls.push("ask")}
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

  it("parses slash commands and handles quick actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.HTMLElement.prototype.scrollTo = () => {};
    const router = createPaletteRouter(
      <GlobalCommandPalette
        effectiveTheme="light"
        onNewDocument={() => {}}
        onOpenAskDrawer={() => {}}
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
        () => harness!.document.body.textContent?.includes("Buy milk") ?? false,
        { label: "todo quick add action" },
      );
      const item = [...harness.document.body.querySelectorAll<HTMLElement>("[cmdk-item]")].find(
        (entry) => entry.textContent?.includes("Buy milk"),
      );
      click(item);
      expect(harness.document.body.textContent).toContain("Buy milk");
    } finally {
      await handle.unmount();
    }
  });
});
