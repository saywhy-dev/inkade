import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type React from "react";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { MobileViewSwitcherSheet } from "../top-header/MobileViewSwitcherSheet.tsx";
import { ViewErrorBoundary } from "./ViewErrorBoundary.tsx";

describe("ViewErrorBoundary & realtime status indicators", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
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

  it("renders non-pulsing fatal status and pulsing reconnecting indicator in MobileViewSwitcherSheet", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <MobileViewSwitcherSheet
        activeAgentTools={[]}
        exceptionsCount={0}
        hideQuickCapture={false}
        isSettingsRoute={false}
        onOpenChange={() => {}}
        onOpenQuickCapture={() => {}}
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
        () => harness!.document.body.querySelector('[data-testid="mobile-view-switcher-sheet"]'),
        { label: "MobileViewSwitcherSheet portal" },
      );
      expect(sheet.textContent).toContain("Live sync disconnected (auth failed)");
      const statusLabelSpan = Array.from(sheet.querySelectorAll("span")).find(
        (el) => el.children.length === 0 && el.textContent === "Live sync disconnected (auth failed)",
      );
      const indicatorDot = statusLabelSpan?.previousElementSibling;
      expect(indicatorDot).not.toBeNull();
      expect(indicatorDot?.getAttribute("data-motion-essential")).toBeNull();

      await handle.rerender(
        <MobileViewSwitcherSheet
          activeAgentTools={[]}
          exceptionsCount={2}
          hideQuickCapture={false}
          isSettingsRoute={false}
          onOpenChange={() => {}}
          onOpenQuickCapture={() => {}}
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
              '[data-testid="mobile-view-switcher-sheet"] span',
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
});
