import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { ActiveAgentToolCall } from "@inkade/sdk/react";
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
});
