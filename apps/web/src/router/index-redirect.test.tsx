import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { IndexRouteRedirect } from "../router.tsx";

function DailyStub(): React.ReactElement {
  return <div data-testid="daily-stub">daily</div>;
}

async function renderIndexAtRoot(): Promise<{
  readonly history: ReturnType<typeof createMemoryHistory>;
  readonly unmount: () => Promise<void>;
}> {
  const rootRoute = createRootRoute();
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: IndexRouteRedirect,
  });
  const dailyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/daily",
    component: DailyStub,
  });
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, dailyRoute]),
    history,
  });
  await router.load();
  const rendered = await renderWithApp(<RouterProvider router={router} />);
  await waitForCondition(() => router.state.location.pathname === "/daily", {
    label: "redirect to /daily",
  });
  return { history, unmount: () => rendered.unmount() };
}

describe("index route redirect", () => {
  let harness: WebDomHarness;

  let previousScrollTo: PropertyDescriptor | undefined;

  beforeEach(() => {
    harness = installWebDomHarness();
    // jsdom has no scroll-restoration plumbing; restore the descriptor so later suites can still
    // assign `globalThis.scrollTo` themselves.
    previousScrollTo = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
    Object.defineProperty(globalThis, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => undefined,
    });
  });

  afterEach(() => {
    if (previousScrollTo) Object.defineProperty(globalThis, "scrollTo", previousScrollTo);
    else Reflect.deleteProperty(globalThis, "scrollTo");
    harness.cleanup();
  });

  it("replaces `/` in the history stack so Back does not bounce back", async () => {
    const { history, unmount } = await renderIndexAtRoot();

    // A push would leave ["/", "/daily"]; a replace keeps a single entry.
    expect(history.length).toBe(1);
    act(() => {
      history.back();
    });
    expect(history.location.pathname).not.toBe("/");

    await unmount();
  });
});
