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
  const children = ["/docs/$docId", "/docs/new", "/daily", "/inbox", "/library", "/tasks"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

describe("QuickCapture selection toolbar clearance", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("reserves top padding in the scrolling panel so the composer selection toolbar is not clipped", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const origScrollTo = globalThis.scrollTo;
    globalThis.scrollTo = () => {};
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => undefined}
        open
        spaces={[makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" })]}
      />,
    );
    const app = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const body = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-composer-body"]'),
        { label: "quick capture composer body" },
      );
      const panel = body.parentElement;
      expect(panel?.className).not.toContain("pt-9");
      expect(panel?.className).toContain("overflow-y-auto");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await app.unmount();
    }
  });
});
