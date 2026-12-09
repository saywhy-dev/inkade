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
import { RightRailManager, type RightRailManagerProps } from "./RightRailManager.tsx";

function createRailRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const child = createRoute({
    getParentRoute: () => rootRoute,
    path: "/$",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([child]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function baseProps(overrides: Partial<RightRailManagerProps> = {}): RightRailManagerProps {
  return {
    activeRightRail: null,
    hideInspector: false,
    isDesktop: true,
    isSettingsRoute: false,
    onCloseRightRail: () => {},
    onMobileOpenChange: () => {},
    onResetWidth: () => {},
    onResizeDelta: () => {},
    onResizeEnd: () => {},
    onResizeStart: () => {},
    railWidth: 320,
    ...overrides,
  };
}

describe("RightRailManager", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders focus and toc rails with close actions", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let closed = 0;
    const router = createRailRouter(
      <div>
        <RightRailManager
          {...baseProps({
            activeRightRail: "focus",
            focusPanel: <div data-testid="focus-panel">Focus body</div>,
            onCloseRightRail: () => { closed += 1; },
          })}
        />
        <RightRailManager
          {...baseProps({
            activeRightRail: "toc",
            tocPanel: <div data-testid="toc-panel">TOC body</div>,
          })}
        />
      </div>,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.container.querySelector('[data-testid="focus-panel"]')).not.toBeNull();
      expect(harness.container.querySelector('[data-testid="toc-panel"]')).not.toBeNull();
      expect(harness.container.querySelectorAll('[data-slot="app-right-rail"]').length).toBe(2);
      const close = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close right panel"]',
      );
      act(() => {
        close?.click();
      });
      expect(closed).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("renders a mobile drawer and hides on settings/readonly routes", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createRailRouter(
      <div>
        <RightRailManager
          {...baseProps({
            activeRightRail: "focus",
            focusPanel: <div>Mobile focus</div>,
            isDesktop: false,
          })}
        />
        <RightRailManager {...baseProps({ activeRightRail: "focus", isSettingsRoute: true })} />
        <RightRailManager {...baseProps({ activeRightRail: "focus", hideInspector: true })} />
      </div>,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      expect(harness.document.body.textContent).toContain("Mobile focus");
      expect(harness.container.querySelectorAll('[data-slot="app-right-rail"]').length).toBe(0);
    } finally {
      await handle.unmount();
    }
  });
});
