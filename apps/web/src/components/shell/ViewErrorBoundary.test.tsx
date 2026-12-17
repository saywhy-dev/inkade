import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type React from "react";
import { act, Suspense, useState } from "react";
import {
  checkForWaitingSwUpdate,
  resetPwaUpdateStateForTesting,
  type ServiceWorkerContainerLike,
} from "../../lib/pwa-update.ts";
import { isStaleChunkError, lazyNamed, StaleChunkLoadError } from "../../router/lazy-named.ts";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { MobileViewSwitcherDrawer } from "../top-header/MobileViewSwitcherDrawer.tsx";
import { ViewErrorBoundary } from "./ViewErrorBoundary.tsx";

describe("ViewErrorBoundary & realtime status indicators", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    resetPwaUpdateStateForTesting();
    harness?.cleanup();
    harness = null;
  });

  it("isolates view crashes without unmounting sibling sidebar and auto-resets on pathname change", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevError = console.error;
    console.error = () => {};

    let setPath!: (next: string) => void;

    function ThrowingRoute(): React.ReactElement {
      throw new Error("Boom route crash");
    }

    function ShellProbe() {
      const [pathname, setPathname] = useState("/broken");
      const [draft, setDraft] = useState("keep-unsaved-shell-state");
      setPath = setPathname;

      return (
        <div>
          <aside data-testid="sidebar-shell" onClick={() => setDraft("still-alive")}>
            {draft}
          </aside>
          <ViewErrorBoundary onGoToday={() => setPathname("/daily")} resetKey={pathname}>
            {pathname === "/broken" ? (
              <ThrowingRoute />
            ) : (
              <main data-testid="healthy-route">Route:{pathname}</main>
            )}
          </ViewErrorBoundary>
        </div>
      );
    }

    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      handle = await renderWithApp(<ShellProbe />, { container: harness.container });

      expect(harness.container.querySelector('[data-testid="sidebar-shell"]')?.textContent).toBe(
        "keep-unsaved-shell-state",
      );
      expect(
        harness.container.querySelector('[data-testid="view-error-boundary-fallback"]')
          ?.textContent,
      ).toContain("Boom route crash");

      // Changing pathname automatically resets error state
      act(() => {
        setPath("/daily");
      });

      expect(
        harness.container.querySelector('[data-testid="view-error-boundary-fallback"]'),
      ).toBeNull();
      expect(harness.container.querySelector('[data-testid="healthy-route"]')?.textContent).toBe(
        "Route:/daily",
      );
      expect(harness.container.querySelector('[data-testid="sidebar-shell"]')?.textContent).toBe(
        "keep-unsaved-shell-state",
      );
    } finally {
      console.error = prevError;
      await handle?.unmount();
    }
  });

  it("resets ViewErrorBoundary when query string changes on the same pathname", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevError = console.error;
    console.error = () => {};

    let setSearch!: (next: string) => void;

    function QueryCrashProbe({ search }: { readonly search: string }) {
      if (search === "?docId=broken") {
        throw new Error("Broken query doc");
      }
      return <div data-testid="recovered-query">OK:{search}</div>;
    }

    function Harness() {
      const [searchStr, setSearchStr] = useState("?docId=broken");
      setSearch = setSearchStr;
      const pathname = "/library";
      return (
        <ViewErrorBoundary resetKey={`${pathname}${searchStr}`}>
          <QueryCrashProbe search={searchStr} />
        </ViewErrorBoundary>
      );
    }

    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      handle = await renderWithApp(<Harness />, { container: harness.container });

      expect(
        harness.container.querySelector('[data-testid="view-error-boundary-fallback"]')
          ?.textContent,
      ).toContain("Broken query doc");

      act(() => {
        setSearch("?docId=healthy");
      });

      expect(
        harness.container.querySelector('[data-testid="view-error-boundary-fallback"]'),
      ).toBeNull();
      expect(
        harness.container.querySelector('[data-testid="recovered-query"]')?.textContent,
      ).toBe("OK:?docId=healthy");
    } finally {
      console.error = prevError;
      await handle?.unmount();
    }
  });

  it("renders non-pulsing fatal status and pulsing reconnecting indicator in MobileViewSwitcherDrawer", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <MobileViewSwitcherDrawer
        activeAgentTools={[]}
        exceptionsCount={0}
        isSettingsRoute={false}
        onOpenChange={() => {}}
        open
        pathname="/daily"
        realtimeState="fatal"
        realtimeStatusText="Live sync disconnected (auth failed)"
        recentBatchesCount={0}
      />,
      { container: harness.container },
    );

    try {
      const sheet = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="mobile-view-switcher-drawer"]'),
        { label: "MobileViewSwitcherDrawer portal" },
      );
      expect(sheet.textContent).toContain("Live sync disconnected (auth failed)");
      const statusLabelSpan = Array.from(sheet.querySelectorAll("span")).find(
        (el) => el.children.length === 0 && el.textContent === "Live sync disconnected (auth failed)",
      );
      const indicatorDot = statusLabelSpan?.previousElementSibling;
      expect(indicatorDot).not.toBeNull();
      expect(indicatorDot?.getAttribute("data-motion-essential")).toBeNull();

      await handle.rerender(
        <MobileViewSwitcherDrawer
          activeAgentTools={[]}
          exceptionsCount={2}
          isSettingsRoute={false}
          onOpenChange={() => {}}
          open
          pathname="/daily"
          realtimeState="reconnecting"
          realtimeStatusText="Reconnecting live sync…"
          recentBatchesCount={0}
        />,
      );

      const reconnectingLabel = await waitForCondition(
        () =>
          Array.from(
            harness!.document.body.querySelectorAll(
              '[data-testid="mobile-view-switcher-drawer"] span',
            ),
          ).find((el) => el.children.length === 0 && el.textContent === "Reconnecting live sync…"),
        { label: "reconnecting status text" },
      );
      expect(reconnectingLabel.previousElementSibling?.getAttribute("data-motion-essential")).toBe(
        "pulse",
      );
    } finally {
      await handle.unmount();
    }
  });

  it("converts undefined Vite preload results into StaleChunkLoadError and triggers safe reload in ViewErrorBoundary", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevError = console.error;
    console.error = () => {};

    // Simulate Vite __vitePreload resolving to `undefined` after a `vite:preloadError`
    // listener calls `event.preventDefault()`.
    const LazyStaleLibrary = lazyNamed(
      () => Promise.resolve(undefined as unknown as { DocumentListView: React.ComponentType }),
      "DocumentListView",
    );

    let reloadCalls = 0;
    const handle = await renderWithApp(
      <ViewErrorBoundary
        onReloadApp={() => {
          reloadCalls += 1;
        }}
        resetKey="/library"
      >
        <Suspense fallback={<div>Loading…</div>}>
          <LazyStaleLibrary />
        </Suspense>
      </ViewErrorBoundary>,
      { container: harness.container },
    );

    try {
      const fallback = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="view-error-boundary-fallback"]'),
        { label: "stale chunk fallback UI" },
      );
      expect(fallback.getAttribute("data-stale-chunk")).toBe("true");
      expect(fallback.textContent).toContain("App update available");
      expect(fallback.textContent).not.toContain("Cannot read properties of undefined");
      expect(fallback.querySelector("pre")).toBeNull();

      const reloadBtn = Array.from(fallback.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Reload safely"),
      );
      expect(reloadBtn).not.toBeUndefined();
      act(() => {
        reloadBtn?.click();
      });
      expect(reloadCalls).toBe(1);
    } finally {
      console.error = prevError;
      await handle.unmount();
    }
  });

  it("classifies dynamic import fetch failures as stale chunk errors", () => {
    expect(isStaleChunkError(new StaleChunkLoadError("DocumentListView"))).toBe(true);
    expect(
      isStaleChunkError(
        new TypeError("Failed to fetch dynamically imported module: http://127.0.0.1/assets/DocumentListView-OLD.js"),
      ),
    ).toBe(true);
    expect(isStaleChunkError(new Error("Unrelated runtime bug"))).toBe(false);
  });

  it("offers one-click SW update activation on runtime crashes when a waiting update is ready", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    const prevError = console.error;
    console.error = () => {};

    const waitingSw: ServiceWorkerContainerLike = {
      controller: { postMessage: () => {} },
      register: () => Promise.reject(new Error("unused")),
      getRegistration: () =>
        Promise.resolve({
          waiting: { postMessage: () => {} },
          installing: null,
          update: () => Promise.resolve(),
          addEventListener: () => {},
        }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    expect(await checkForWaitingSwUpdate(waitingSw)).toBe(true);

    function StaleRuntimeCrash(): React.ReactElement {
      throw new TypeError("Cannot read properties of undefined (reading 'checked')");
    }

    let reloadCalls = 0;
    const handle = await renderWithApp(
      <ViewErrorBoundary
        onGoToday={() => {}}
        onReloadApp={() => {
          reloadCalls += 1;
        }}
        resetKey="/daily"
      >
        <StaleRuntimeCrash />
      </ViewErrorBoundary>,
      { container: harness.container },
    );

    try {
      const fallback = harness.container.querySelector('[data-testid="view-error-boundary-fallback"]');
      expect(fallback).not.toBeNull();
      expect(fallback?.textContent).toContain("检测到新版本已就绪");
      expect(fallback?.textContent).toContain("Cannot read properties of undefined (reading 'checked')");

      const updateBtn = fallback?.querySelector<HTMLButtonElement>(
        '[data-testid="view-error-activate-update"]',
      );
      expect(updateBtn).not.toBeNull();
      expect(updateBtn?.textContent).toContain("更新到最新版本");

      act(() => {
        updateBtn?.click();
      });
      expect(reloadCalls).toBe(1);
    } finally {
      console.error = prevError;
      await handle.unmount();
    }
  });
});
