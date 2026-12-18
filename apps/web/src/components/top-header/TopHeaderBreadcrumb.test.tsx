import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { t } from "@inkade/i18n";
import { asDocumentId, asSpaceId, type DocumentRecord, type DocumentSummary, type Space } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { getAppHistoryService } from "../../features/shell/app-history.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { TopHeaderBar } from "../TopHeaderBar.tsx";
import { resolveMobileRouteMeta, TopHeaderBreadcrumb } from "./TopHeaderBreadcrumb.tsx";

const spaces = [
  {
    id: "spc_work",
    name: "Work Space",
    slug: "work",
    parentId: null,
    icon: null,
    color: null,
    defaultKind: "article",
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
] as unknown as readonly Space[];

const docs = [
  {
    id: "doc_alpha",
    title: "Alpha Note",
    kind: "article",
    spaceId: "spc_work",
    visibility: "user",
    dailyDate: null,
    pinned: false,
    tags: [],
    properties: {},
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    trashedAt: null,
  },
] as unknown as readonly DocumentSummary[];

const inspectorDoc = {
  ...docs[0]!,
  contentMarkdown: "# Alpha",
  contentText: "Alpha",
} as unknown as DocumentRecord;

function meta(pathname: string, searchStr = "", isSettingsRoute = false) {
  return resolveMobileRouteMeta({
    pathname,
    searchStr,
    isSettingsRoute,
    spaces,
    docs,
    inspectorDoc: null,
    t,
  });
}

describe("resolveMobileRouteMeta", () => {
  it("falls back to the app name for unknown routes", () => {
    expect(meta("/unknown")).toEqual({
      icon: null,
      label: t("common.appName"),
      meta: null,
    });
  });

  it("uses the explicit daily date from the path for the daily badge", () => {
    const withDate = meta("/daily/2026-03-08");
    expect(withDate.label).toBe(t("nav.tabToday"));
    expect(withDate.meta).toBeTruthy();
    expect(withDate.meta).not.toBe(meta("/daily").meta === null ? null : "");
  });

  it("surfaces the library tag filter when present", () => {
    expect(meta("/library").meta).toBeNull();
    expect(meta("/library", "?tag=work").meta).toBe("#work");
  });

  it("resolves space names from the loaded space list", () => {
    expect(meta("/spaces/spc_work").label).toBe("Work Space");
    expect(meta("/spaces/spc_missing").label).toBe(t("nav.spaces"));
  });

  it("prefers the inspector document for the active doc route", () => {
    const withInspector = resolveMobileRouteMeta({
      pathname: "/docs/doc_alpha",
      searchStr: "",
      isSettingsRoute: false,
      spaces,
      docs,
      inspectorDoc,
      t,
    });
    expect(withInspector.label).toBe("Alpha Note");
    expect(withInspector.icon).not.toBeNull();
  });

  it("falls back to a loading label for an unresolved doc id", () => {
    expect(meta("/docs/doc_missing").label).toBe(t("common.loading"));
  });

  it("keeps nav labels for the remaining shortcut routes", () => {
    for (const [path, expected] of [
      ["/tasks", t("nav.tasks")],
      ["/inbox", t("nav.inbox")],
      ["/settings", t("common.settings")],
    ] as const) {
      expect(meta(path).label).toBe(expected);
    }
  });
});

describe("TopHeaderBar & TopHeaderBreadcrumb", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders nested parent-Space breadcrumb chains for spaces and documents", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.scrollTo = () => {};
    const rootSpace = { ...spaces[0]!, id: asSpaceId("spc_root"), name: "Root", parentId: null };
    const subSpace = { ...spaces[0]!, id: asSpaceId("spc_sub"), name: "Engineering", parentId: rootSpace.id };
    const doc = { ...docs[0]!, id: asDocumentId("doc_chain"), title: "System Spec", spaceId: subSpace.id };

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const spaceRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/spaces/$spaceId",
      component: () => (
        <TopHeaderBreadcrumb
          docs={[doc]}
          inspectorDoc={null}
          isSettingsRoute={false}
          pathname={`/spaces/${subSpace.id}`}
          searchStr=""
          spaces={[rootSpace, subSpace]}
        />
      ),
    });
    const docRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/docs/$docId",
      component: () => (
        <TopHeaderBreadcrumb
          docs={[doc]}
          inspectorDoc={null}
          isSettingsRoute={false}
          pathname={`/docs/${doc.id}`}
          searchStr=""
          spaces={[rootSpace, subSpace]}
        />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([spaceRoute, docRoute]),
      history: createMemoryHistory({ initialEntries: [`/spaces/${subSpace.id}`] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      await waitForCondition(() => harness!.container.textContent?.includes("Engineering"), {
        label: "space breadcrumb rendered",
      });
      const rootLink = harness.container.querySelector(`a[href="/spaces/${rootSpace.id}"]`);
      expect(rootLink?.textContent).toContain("Root");
      expect(harness.container.textContent).toContain("Engineering");

      await act(async () => {
        await router.navigate({ to: "/docs/$docId", params: { docId: doc.id } });
      });
      await waitForCondition(() => harness!.container.textContent?.includes("System Spec"), {
        label: "doc nested breadcrumb rendered",
      });
      expect(harness.container.querySelector(`a[href="/spaces/${rootSpace.id}"]`)).not.toBeNull();
      expect(harness.container.querySelector(`a[href="/spaces/${subSpace.id}"]`)).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("renders Back/Forward controls with tooltips and drives history traversal", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    harness.window.scrollTo = () => {};
    const rootRoute = createRootRoute({
      component: () => (
        <TopHeaderBar
          inspectorDoc={null}
          inspectorOpen={false}
          isSettingsRoute={false}
          onBackToWorkspace={() => {}}
          onExpandSidebar={() => {}}
          onOpenCommandPalette={() => {}}
          onOpenMobileNav={() => {}}
          onOpenQuickCapture={() => {}}
          onToggleInspector={() => {}}
          pathname={router.state.location.pathname}
          realtimeState="connected"
          reconnectAttempt={0}
          searchStr=""
          sidebarCollapsed={false}
        />
      ),
    });
    const dailyRoute = createRoute({ getParentRoute: () => rootRoute, path: "/daily", component: () => null });
    const libraryRoute = createRoute({ getParentRoute: () => rootRoute, path: "/library", component: () => null });
    const router = createRouter({
      routeTree: rootRoute.addChildren([dailyRoute, libraryRoute]),
      history: createMemoryHistory({ initialEntries: ["/daily"] }),
    });
    getAppHistoryService(router);
    const client = createTestInkadeClient();

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });
    try {
      const backBtn = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="topbar-history-back"]'),
        { label: "history back button" },
      );
      const forwardBtn = harness.container.querySelector<HTMLButtonElement>('[data-testid="topbar-history-forward"]')!;
      expect(backBtn.disabled).toBe(true);
      expect(forwardBtn.disabled).toBe(true);

      await act(async () => {
        await router.navigate({ to: "/library" });
      });
      await waitForCondition(() => (!backBtn.disabled ? true : null), { label: "back button enabled" });
      expect(backBtn.getAttribute("aria-label")).toContain(t("nav.tabToday"));

      act(() => {
        backBtn.click();
      });
      await waitForCondition(() => (router.state.location.pathname === "/daily" ? true : null), {
        label: "top bar Back moved to /daily",
      });
      await waitForCondition(() => (!forwardBtn.disabled ? true : null), { label: "forward enabled" });
      expect(forwardBtn.getAttribute("aria-label")).toContain(t("nav.library"));

      act(() => {
        forwardBtn.click();
      });
      await waitForCondition(() => (router.state.location.pathname === "/library" ? true : null), {
        label: "top bar Forward moved to /library",
      });
    } finally {
      await handle.unmount();
    }
  });
});
