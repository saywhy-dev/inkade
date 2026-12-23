import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { ActiveAgentToolCall, RecentAgentToolFailure } from "@inkade/client-runtime";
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
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ActiveAgentActivityBadge } from "./ActiveAgentActivityBadge.tsx";

const TOOL: ActiveAgentToolCall = {
  invocationId: "inv_1",
  toolName: "search_documents",
  tokenName: "Inkade CLI",
  startedAtMs: 1_765_000_000_000,
};

const ERROR_FAILURE: RecentAgentToolFailure = {
  invocationId: "inv_err_1",
  toolName: "update_document",
  tokenName: "Cursor Agent",
  status: "error",
  finishedAtMs: 1_765_000_001_000,
};

const DENIED_FAILURE: RecentAgentToolFailure = {
  invocationId: "inv_denied_1",
  toolName: "delete_document",
  tokenName: null,
  status: "denied",
  finishedAtMs: 1_765_000_002_000,
};

describe("ActiveAgentActivityBadge", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders nothing when no active runs exist", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <ActiveAgentActivityBadge activeAgentTools={[]} activeRunCount={0} />,
      { container: harness.container },
    );
    try {
      expect(harness.container.querySelector('[data-slot="topbar-agent-activity"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("describes the active tool, token and run count", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <ActiveAgentActivityBadge activeAgentTools={[TOOL]} activeRunCount={3} />,
      { container: harness.container },
    );
    try {
      const badge = harness.container.querySelector<HTMLElement>(
        '[data-slot="topbar-agent-activity"]',
      );
      expect(badge?.getAttribute("title")).toContain("Inkade CLI");
      expect(badge?.getAttribute("title")).toContain("search_documents");
      expect(badge?.textContent).toContain("3");
      expect(badge?.className).toContain("inline-flex");
      expect(badge?.className).toContain("h-7");
      expect(badge?.className.split(/\s+/)).not.toContain("hidden");
    } finally {
      await handle.unmount();
    }
  });

  it("falls back to the running count when no tool metadata is available", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <ActiveAgentActivityBadge activeAgentTools={[]} activeRunCount={2} />,
      { container: harness.container },
    );
    try {
      const badge = harness.container.querySelector<HTMLElement>(
        '[data-slot="topbar-agent-activity"]',
      );
      expect(badge?.getAttribute("aria-label")).toContain("2");
      expect(badge?.getAttribute("title")).toContain("2");
    } finally {
      await handle.unmount();
    }
  });

  it("renders as an interactive button that jumps to Inbox exceptions on click", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const rootRoute = createRootRoute({
      component: () => <ActiveAgentActivityBadge activeAgentTools={[TOOL]} activeRunCount={1} />,
    });
    const inboxRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/inbox",
      validateSearch: (s: Record<string, unknown>) => ({
        tab: typeof s.tab === "string" ? s.tab : undefined,
      }),
      component: () => null,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([inboxRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const badge = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('button[data-slot="topbar-agent-activity"]'),
        { label: "clickable agent badge" },
      );
      act(() => {
        badge.click();
      });
      await waitForCondition(
        () =>
          router.state.location.pathname === "/inbox" &&
          router.state.location.search.tab === "exceptions",
        { label: "navigated to /inbox?tab=exceptions" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("surfaces dismissible recent tool failures on desktop and mobile even when activeRunCount is 0", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let dismissed = 0;
    const handle = await renderWithApp(
      <ActiveAgentActivityBadge
        activeAgentTools={[]}
        activeRunCount={0}
        onDismissFailures={() => {
          dismissed += 1;
        }}
        recentToolFailures={[ERROR_FAILURE, DENIED_FAILURE]}
      />,
      { container: harness.container },
    );
    try {
      const containerBadge = harness.container.querySelector<HTMLElement>(
        '[data-slot="topbar-agent-activity"][data-state="error"]',
      );
      expect(containerBadge).not.toBeNull();
      expect(containerBadge?.className).toContain("inline-flex");
      expect(containerBadge?.className).toContain("h-7");
      expect(containerBadge?.className.split(/\s+/)).not.toContain("hidden");
      const openBtn = containerBadge?.querySelector<HTMLButtonElement>("button:first-of-type");
      expect(openBtn?.getAttribute("title")).toContain("Cursor Agent");
      expect(openBtn?.getAttribute("title")).toContain("update_document");
      expect(openBtn?.textContent).toContain("2");

      const dismissBtn = containerBadge?.querySelector<HTMLButtonElement>(
        '[data-slot="topbar-agent-failure-dismiss"]',
      );
      expect(dismissBtn).not.toBeNull();
      act(() => {
        dismissBtn?.click();
      });
      expect(dismissed).toBe(1);
    } finally {
      await handle.unmount();
    }
  });

  it("formats denied tool failure tooltip cleanly when tokenName is null", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <ActiveAgentActivityBadge
        activeAgentTools={[]}
        activeRunCount={0}
        recentToolFailures={[DENIED_FAILURE]}
      />,
      { container: harness.container },
    );
    try {
      const openBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-slot="topbar-agent-activity"][data-state="error"] button:first-of-type',
      );
      expect(openBtn?.getAttribute("title")).toBe("delete_document denied");
      expect(openBtn?.textContent).toContain("1");
    } finally {
      await handle.unmount();
    }
  });
});
