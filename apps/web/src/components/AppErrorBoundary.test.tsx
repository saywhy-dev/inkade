import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act, useState } from "react";
import { clearClientErrors, getRecentClientErrors } from "../lib/error-telemetry.ts";
import { NotFoundPage } from "../pages/NotFoundPage.tsx";
import { formatAppDocumentTitle } from "../router/useDocumentTitleSync.ts";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { AppErrorBoundary } from "./AppErrorBoundary.tsx";

describe("AppErrorBoundary, NotFoundPage & document title helper", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearClientErrors();
    harness?.cleanup();
    harness = null;
  });

  it("catches top-level crashes, records redacted telemetry, and recovers on Retry", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const prevError = console.error;
    console.error = () => {};

    let shouldThrow = true;
    let reloadCount = 0;

    function FlakyChild(): React.ReactElement {
      if (shouldThrow) {
        throw new Error("Fatal boom Bearer secret_abc_999");
      }
      return <div data-testid="app-recovered">Recovered!</div>;
    }

    function Wrapper(): React.ReactElement {
      const [, setTick] = useState(0);
      return (
        <AppErrorBoundary
          onReload={() => {
            reloadCount += 1;
            setTick((n) => n + 1);
          }}
        >
          <FlakyChild />
        </AppErrorBoundary>
      );
    }

    let handle: Awaited<ReturnType<typeof renderWithApp>> | null = null;
    try {
      handle = await renderWithApp(<Wrapper />, { container: harness.container });
      const fallback = harness.container.querySelector('[data-testid="app-error-boundary-fallback"]');
      expect(fallback).not.toBeNull();
      expect(fallback?.textContent).toContain("Application encountered an error");
      expect(fallback?.textContent).not.toContain("secret_abc_999");
      expect(fallback?.textContent).toContain("Bearer [REDACTED]");

      const recent = getRecentClientErrors();
      expect(recent.some((entry) => entry.kind === "react-boundary")).toBe(true);
      expect(recent[recent.length - 1]?.message).not.toContain("secret_abc_999");

      const reloadBtn = Array.from(fallback!.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Reload page"),
      );
      act(() => {
        reloadBtn?.click();
      });
      expect(reloadCount).toBe(1);

      shouldThrow = false;
      const retryBtn = Array.from(fallback!.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Retry"),
      );
      act(() => {
        retryBtn?.click();
      });

      expect(harness.container.querySelector('[data-testid="app-recovered"]')?.textContent).toBe(
        "Recovered!",
      );
    } finally {
      console.error = prevError;
      await handle?.unmount();
    }
  });

  it("renders bilingual NotFoundPage with Back to Today and Go to Library actions", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    const actions: string[] = [];

    const rootRoute = createRootRoute({
      component: () => (
        <NotFoundPage
          onGoLibrary={() => actions.push("library")}
          onGoToday={() => actions.push("today")}
        />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/does-not-exist"] }),
    });

    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const page = harness.container.querySelector('[data-testid="not-found-page"]');
      expect(page).not.toBeNull();
      expect(page?.textContent).toContain("404");
      expect(page?.textContent).toContain("页面未找到");

      const buttons = Array.from(page!.querySelectorAll("button"));
      act(() => {
        buttons[0]?.click();
        buttons[1]?.click();
      });
      expect(actions).toEqual(["today", "library"]);
    } finally {
      await handle.unmount();
    }
  });

  it("formats document titles cleanly without duplicate app suffix", () => {
    expect(formatAppDocumentTitle("Architecture Spec", "Inkade")).toBe("Architecture Spec · Inkade");
    expect(formatAppDocumentTitle("Inkade", "Inkade")).toBe("Inkade");
    expect(formatAppDocumentTitle("  ", "Inkade")).toBe("Inkade");
  });
});
