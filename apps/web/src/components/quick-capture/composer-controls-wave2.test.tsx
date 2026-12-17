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

  it("renders Dispatch to ADE as a plain MenuItem without a checkbox gutter and toggles its active state", async () => {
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
      const trigger = await waitForCondition(
        () => harness!.document.body.querySelector<HTMLButtonElement>('[data-testid="quick-capture-more-actions"]'),
        { label: "quick capture more actions trigger" },
      );
      click(trigger);

      const menuItem = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-ade-menu-item"]'),
        { label: "dispatch to ADE menu item" },
      );
      expect(menuItem.getAttribute("role")).toBe("menuitem");
      expect(menuItem.hasAttribute("aria-checked")).toBe(false);
      expect(menuItem.getAttribute("data-state")).toBeNull();
      expect(menuItem.textContent).toContain("Send to External AI");
      expect(harness.document.body.querySelector('[role="menuitemcheckbox"]')).toBeNull();

      click(menuItem);
      await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="quick-capture-ade-menu-item"]') === null,
        { label: "menu closes after toggling dispatch" },
      );

      click(trigger);
      const activeItem = await waitForCondition(
        () =>
          harness!.document.body.querySelector<HTMLElement>('[data-testid="quick-capture-ade-menu-item"]'),
        { label: "reopened dispatch menu item" },
      );
      expect(activeItem.getAttribute("data-state")).toBe("active");
    } finally {
      globalThis.scrollTo = origScrollTo;
      await handle.unmount();
    }
  });
});
