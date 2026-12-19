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
import { act } from "react";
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

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("QuickCapture composer controls", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("folds Dispatch to External AI inside More properties and toggles its active state", async () => {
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
      expect(harness.document.body.querySelector('[data-testid="quick-capture-ade-toggle"]')).toBeNull();
      const moreToggle = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="quick-capture-more-props-toggle"]'),
        { label: "quick capture more properties toggle" },
      );
      click(moreToggle);

      const adeBtn = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="quick-capture-ade-toggle"]'),
        { label: "dispatch to External AI toggle" },
      );
      expect(adeBtn.getAttribute("aria-pressed")).toBe("false");
      expect(adeBtn.getAttribute("data-state")).toBeNull();
      expect(adeBtn.textContent).toContain("Send to External AI");

      click(adeBtn);
      await waitForCondition(
        () => (adeBtn.getAttribute("data-state") === "active" ? true : null),
        { label: "ADE toggle active state" },
      );
      expect(adeBtn.getAttribute("aria-pressed")).toBe("true");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await handle.unmount();
    }
  });
});
