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
import { usePreferencesStore } from "../features/shell/preferences-store.ts";
import { LAST_HOME_VIEW_STORAGE_KEY } from "../lib/send-key.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { IndexRouteRedirect } from "../router.tsx";

function DailyStub(): React.ReactElement {
  return <div data-testid="daily-stub">daily</div>;
}

function HomeStub({ view }: { readonly view: string }): React.ReactElement {
  return <div data-testid={`${view}-stub`}>{view}</div>;
}

async function renderIndexAtRoot(expectedPath = "/daily"): Promise<{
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
  const tasksRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/tasks",
    component: () => <HomeStub view="tasks" />,
  });
  const inboxRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/inbox",
    component: () => <HomeStub view="inbox" />,
  });
  const libraryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/library",
    component: () => <HomeStub view="library" />,
  });
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, dailyRoute, tasksRoute, inboxRoute, libraryRoute]),
    history,
  });
  await router.load();
  const rendered = await renderWithApp(<RouterProvider router={router} />);
  await waitForCondition(() => router.state.location.pathname === expectedPath, {
    label: `redirect to ${expectedPath}`,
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
    usePreferencesStore.getState().updatePreferences({ layout: { defaultHomeView: "daily" } });
    window.localStorage.removeItem(LAST_HOME_VIEW_STORAGE_KEY);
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

  it("lands on the configured defaultHomeView instead of always /daily", async () => {
    usePreferencesStore.getState().updatePreferences({ layout: { defaultHomeView: "tasks" } });
    const { unmount } = await renderIndexAtRoot("/tasks");
    expect(harness.container.querySelector('[data-testid="tasks-stub"]')).not.toBeNull();
    await unmount();
  });

  it("replays the last visited main view when defaultHomeView is `last`", async () => {
    usePreferencesStore.getState().updatePreferences({ layout: { defaultHomeView: "last" } });
    window.localStorage.setItem(LAST_HOME_VIEW_STORAGE_KEY, "/inbox");
    const { unmount } = await renderIndexAtRoot("/inbox");
    expect(harness.container.querySelector('[data-testid="inbox-stub"]')).not.toBeNull();
    await unmount();
  });

  it("falls back to /daily when `last` has no recorded view yet", async () => {
    usePreferencesStore.getState().updatePreferences({ layout: { defaultHomeView: "last" } });
    window.localStorage.removeItem(LAST_HOME_VIEW_STORAGE_KEY);
    const { unmount } = await renderIndexAtRoot("/daily");
    expect(harness.container.querySelector('[data-testid="daily-stub"]')).not.toBeNull();
    await unmount();
  });
});
