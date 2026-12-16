import "../../test-utils/bootstrap-dom.ts";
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
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { MobileNavChrome } from "./MobileNavChrome.tsx";

function createNavRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/daily", "/inbox", "/library", "/threads", "/docs/$docId"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("MobileNavChrome", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders tab links, active docs route and quick capture action", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let opened = 0;
    const router = createNavRouter(
      <MobileNavChrome onOpenQuickCapture={() => { opened += 1; }} pathname="/docs/doc_1" />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-slot="app-mobile-nav"]')).not.toBeNull();
      const links = harness.container.querySelectorAll("a");
      expect(links.length).toBe(4);
      const quickCapture = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Quick capture"]',
      );
      act(() => {
        quickCapture?.click();
      });
      expect(opened).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("uses a four-column layout when quick capture is hidden", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createNavRouter(
      <MobileNavChrome hideQuickCapture onOpenQuickCapture={() => {}} pathname="/inbox" />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const nav = harness.container.querySelector("nav");
      expect(nav?.className).toContain("grid-cols-4");
      expect(harness.container.querySelector('button[aria-label="Quick capture"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
