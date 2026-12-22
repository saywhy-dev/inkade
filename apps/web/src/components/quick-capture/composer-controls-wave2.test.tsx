import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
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
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { QuickCaptureDrawer } from "../QuickCaptureDrawer.tsx";

function createCaptureRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/docs/$docId", "/docs/new", "/daily", "/inbox", "/library", "/tasks"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("QuickCapture composer controls", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("removes standalone External AI dispatch toggle and keeps high-frequency chips visible on the outer bar", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const origScrollTo = globalThis.scrollTo;
    globalThis.scrollTo = () => {};
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]'),
        { label: "quick capture composer body" },
      );
      expect(harness.document.body.querySelector('[data-testid="quick-capture-ade-toggle"]')).toBeNull();
      expect(harness.document.body.querySelector('[data-testid="quick-capture-more-props-toggle"]')).toBeNull();
      expect(harness.document.body.textContent).toContain("Add tags");
      expect(harness.document.body.textContent).toContain("Add URL");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await handle.unmount();
    }
  });
});
