import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, createElement } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  createAppHistoryService,
  type AppHistoryRouter,
  type HistoryLocationLike,
} from "./app-history.ts";

function createTestRouter(initialEntries: string[] = ["/daily"]) {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const children = [
    "/daily",
    "/library",
    "/tasks",
    "/projects/$projectId",
    "/docs/$docId",
    "/spaces/$spaceId",
    "/settings/$section",
  ].map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }));
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries }),
  });
}

describe("AppHistoryService", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("derives canGoBack and canGoForward strictly from __TSR_index and truncates forward stack on push", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.scrollTo = () => {};
    initInkadeI18n("en-US");

    const router = createTestRouter(["/daily"]);
    const handle = await renderWithApp(createElement(RouterProvider, { router } as never), {
      container: harness.container,
    });
    const service = createAppHistoryService(router);

    try {
      await waitForCondition(() => (router.state.location.pathname === "/daily" ? true : null), {
        label: "initial router mounted",
      });
      expect(service.getSnapshot().canGoBack).toBe(false);
      expect(service.getSnapshot().canGoForward).toBe(false);
      expect(service.getSnapshot().currentIndex).toBe(0);

      await act(async () => {
        await router.navigate({ to: "/library" });
        await router.navigate({ to: "/docs/$docId", params: { docId: "doc_one" } });
      });
      service.setCurrentLabel("Architecture Spec");

      expect(service.getSnapshot().currentIndex).toBe(2);
      expect(service.getSnapshot().canGoBack).toBe(true);
      expect(service.getSnapshot().canGoForward).toBe(false);
      expect(service.getSnapshot().backLabel).toBe("Library");

      act(() => {
        expect(service.goBack()).toBe(true);
      });
      await waitForCondition(() => (router.state.location.pathname === "/library" ? true : null), {
        label: "went back to /library",
      });

      expect(service.getSnapshot().currentIndex).toBe(1);
      expect(service.getSnapshot().canGoBack).toBe(true);
      expect(service.getSnapshot().canGoForward).toBe(true);
      expect(service.getSnapshot().backLabel).toBe("Today");
      expect(service.getSnapshot().forwardLabel).toBe("Architecture Spec");
      expect(service.getSnapshot().isHistoryTraversal).toBe(true);

      // Replacing current entry keeps forward stack intact.
      await act(async () => {
        await router.navigate({ to: "/tasks", replace: true });
      });
      expect(service.getSnapshot().currentIndex).toBe(1);
      expect(service.getSnapshot().canGoForward).toBe(true);
      expect(service.getSnapshot().isHistoryTraversal).toBe(false);

      // Pushing from mid-history truncates invalidated forward entries.
      await act(async () => {
        await router.navigate({ to: "/projects/$projectId", params: { projectId: "prj_new" } });
      });
      expect(service.getSnapshot().currentIndex).toBe(2);
      expect(service.getSnapshot().canGoForward).toBe(false);
      expect(service.getSnapshot().forwardLabel).toBeNull();
    } finally {
      service.destroy();
      await handle.unmount();
    }
  });

  it("evicts LRU entries beyond 50 __TSR_key tooltip entries while retaining recent labels", () => {
    initInkadeI18n("en-US");
    const listenerRef: {
      current:
        | ((opts: { readonly location: HistoryLocationLike; readonly action: { readonly type: string } }) => void)
        | null;
    } = { current: null };
    const entries = [{ pathname: "/daily", state: { __TSR_index: 0, __TSR_key: "k_0" } }];
    let idx = 0;

    const mockRouter: AppHistoryRouter = {
      get state() {
        return { location: entries[idx]! };
      },
      history: {
        get location() {
          return entries[idx]!;
        },
        back: () => {
          if (idx > 0) {
            idx -= 1;
            listenerRef.current?.({ location: entries[idx]!, action: { type: "BACK" } });
          }
        },
        forward: () => {
          if (idx < entries.length - 1) {
            idx += 1;
            listenerRef.current?.({ location: entries[idx]!, action: { type: "FORWARD" } });
          }
        },
        subscribe: (cb) => {
          listenerRef.current = cb;
          return () => {
            listenerRef.current = null;
          };
        },
      },
    };
    const service = createAppHistoryService(mockRouter);

    try {
      for (let i = 1; i <= 55; i += 1) {
        entries.length = idx + 1;
        idx += 1;
        entries[idx] = {
          pathname: `/docs/doc_${i}`,
          state: { __TSR_index: idx, __TSR_key: `k_${i}` },
        };
        listenerRef.current?.({ location: entries[idx]!, action: { type: "PUSH" } });
        service.setCurrentLabel(`Doc ${i}`);
      }

      expect(service.getSnapshot().currentIndex).toBe(55);
      expect(service.getSnapshot().backLabel).toBe("Doc 54");

      expect(service.goBack()).toBe(true);
      expect(service.getSnapshot().forwardLabel).toBe("Doc 55");
      expect(service.getSnapshot().backLabel).toBe("Doc 53");

      for (let i = 54; i > 1; i -= 1) {
        service.goBack();
      }
      expect(service.getSnapshot().currentIndex).toBe(1);
      // Key k_0 was evicted when 56 distinct keys exceeded the 50-entry LRU limit.
      expect(service.getSnapshot().backLabel).toBeNull();
    } finally {
      service.destroy();
    }
  });

  it("records settingsReturnTarget across Settings replace navigation and returns in 1 step", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.scrollTo = () => {};
    initInkadeI18n("en-US");

    const router = createTestRouter(["/projects/prj_alpha"]);
    const handle = await renderWithApp(createElement(RouterProvider, { router } as never), {
      container: harness.container,
    });
    const service = createAppHistoryService(router);

    try {
      await waitForCondition(() => (router.state.location.pathname === "/projects/prj_alpha" ? true : null), {
        label: "initial project route loaded",
      });
      await act(async () => {
        await router.navigate({ to: "/settings/$section", params: { section: "general" } });
      });
      expect(service.getSnapshot().settingsReturnTarget).toBe("/projects/prj_alpha");

      await act(async () => {
        await router.navigate({
          to: "/settings/$section",
          params: { section: "sync" },
          replace: true,
        });
        await router.navigate({
          to: "/settings/$section",
          params: { section: "ai" },
          replace: true,
        });
      });
      expect(service.getSnapshot().settingsReturnTarget).toBe("/projects/prj_alpha");
      expect(service.getSnapshot().currentIndex).toBe(1);

      let fallbackCalls = 0;
      act(() => {
        service.exitSettings(() => {
          fallbackCalls += 1;
        });
      });
      await waitForCondition(() => (router.state.location.pathname === "/projects/prj_alpha" ? true : null), {
        label: "returned in 1 step to /projects/prj_alpha",
      });

      expect(fallbackCalls).toBe(0);
      expect(service.getSnapshot().settingsReturnTarget).toBeNull();
    } finally {
      service.destroy();
      await handle.unmount();
    }
  });

  it("falls back cleanly when exiting Settings cold-started at index 0", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.scrollTo = () => {};
    initInkadeI18n("en-US");

    const router = createTestRouter(["/settings/sync"]);
    const handle = await renderWithApp(createElement(RouterProvider, { router } as never), {
      container: harness.container,
    });
    const service = createAppHistoryService(router);

    try {
      await waitForCondition(() => (router.state.location.pathname === "/settings/sync" ? true : null), {
        label: "cold settings route loaded",
      });
      let fallbackCalls = 0;
      const redirected: string[] = [];
      service.exitSettings(
        () => {
          fallbackCalls += 1;
        },
        (target) => {
          redirected.push(target);
        },
      );
      expect(fallbackCalls).toBe(1);
      expect(redirected).toEqual([]);
    } finally {
      service.destroy();
      await handle.unmount();
    }
  });

  it("ignores no-op popstate notifications fired when navigation is blocked", () => {
    initInkadeI18n("en-US");
    const subscriberRef: {
      current:
        | ((opts: { readonly location: HistoryLocationLike; readonly action: { readonly type: string } }) => void)
        | null;
    } = { current: null };
    const currentLocation = {
      href: "/docs/doc_dirty",
      pathname: "/docs/doc_dirty",
      searchStr: "",
      state: { __TSR_index: 1, __TSR_key: "key_dirty" },
    };
    const mockRouter: AppHistoryRouter = {
      state: { location: currentLocation },
      history: {
        location: currentLocation,
        back: () => {},
        forward: () => {},
        subscribe: (cb) => {
          subscriberRef.current = cb;
          return () => {
            subscriberRef.current = null;
          };
        },
      },
    };
    const service = createAppHistoryService(mockRouter);

    try {
      expect(service.getSnapshot().isHistoryTraversal).toBe(false);
      subscriberRef.current?.({ location: currentLocation, action: { type: "BACK" } });
      expect(service.getSnapshot().isHistoryTraversal).toBe(false);
      expect(service.getSnapshot().currentIndex).toBe(1);
    } finally {
      service.destroy();
    }
  });
});
