import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asShareLinkId,
  type PublicSharedDocument,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
import { PublicSharePage, usePublicShareScrollTracker } from "./PublicSharePage.tsx";

function setViewportMetrics(scrollHeight: number, innerHeight: number): void {
  Object.defineProperty(globalThis.document.documentElement, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(globalThis.window, "innerHeight", {
    configurable: true,
    value: innerHeight,
  });
}

function setScrollY(value: number): void {
  Object.defineProperty(globalThis.window, "scrollY", {
    configurable: true,
    value,
  });
}

describe("usePublicShareScrollTracker", () => {
  let harness: WebDomHarness;
  const prevScrollToDescriptor = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");

  beforeEach(() => {
    harness = installWebDomHarness();
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
  });

  afterEach(() => {
    harness.cleanup();
    if (prevScrollToDescriptor) {
      Object.defineProperty(globalThis, "scrollTo", prevScrollToDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>)["scrollTo"];
    }
  });

  test("scroll events inside one whole percent do not re-render the article", async () => {
    setViewportMetrics(2000, 1000);
    setScrollY(510);

    let renders = 0;
    function Probe(): null {
      renders += 1;
      usePublicShareScrollTracker("doc_share", "# Body", []);
      return null;
    }
    const rendered = await renderWithApp(<Probe />);
    try {
      const baseline = renders;

      setScrollY(511);
      await act(async () => {
        globalThis.window.dispatchEvent(new Event("scroll"));
        await Promise.resolve();
      });
      setScrollY(512);
      await act(async () => {
        globalThis.window.dispatchEvent(new Event("scroll"));
        await Promise.resolve();
      });

      // Still 51% — the state identity is unchanged, so React never re-renders the page.
      expect(renders).toBe(baseline);

      setScrollY(600);
      await act(async () => {
        globalThis.window.dispatchEvent(new Event("scroll"));
        await Promise.resolve();
      });
      expect(renders).toBeGreaterThan(baseline);
    } finally {
      await rendered.unmount();
    }
  });

  test("renders article and outline shared pages inside DocumentCanvasFrame without max-w-5xl cap", async () => {
    const renderSharePage = async (token: string, payload: PublicSharedDocument) => {
      const client = createTestInkadeClient(() =>
        Promise.resolve(
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
      const queryClient = createTestQueryClient();
      queryClient.setQueryData(inkadeQueryKeys.publicShare(token), payload);
      const rootRoute = createRootRoute({ component: () => <Outlet /> });
      const shareRoute = createRoute({
        getParentRoute: () => rootRoute,
        path: "/share/$token",
        component: () => <PublicSharePage token={token} />,
      });
      const router = createRouter({
        routeTree: rootRoute.addChildren([shareRoute]),
        history: createMemoryHistory({ initialEntries: [`/share/${token}`] }),
      });
      const handle = await renderWithApp(<RouterProvider router={router} />, { client, queryClient });
      await waitForCondition(() => handle.container.querySelector("main") !== null);
      return handle;
    };

    const now = "2026-12-10T00:00:00.000Z";
    const articleHandle = await renderSharePage("tok_art", {
      document: {
        id: asDocumentId("doc_share_art"),
        kind: "article",
        title: "Shared Article",
        slug: "shared-article",
        dailyDate: null,
        contentMarkdown: "# Shared Article\n\nBody paragraph.",
        excerpt: "Body paragraph.",
        tags: [],
        createdAt: now,
        updatedAt: now,
      },
      shareLink: { id: asShareLinkId("shr_1"), expiresAt: null, createdAt: now },
    });
    try {
      const main = articleHandle.container.querySelector("main");
      expect(main).not.toBeNull();
      expect(main?.className).not.toContain("max-w-5xl");
      expect(main?.querySelector('[data-slot="document-canvas"]')).not.toBeNull();
    } finally {
      await articleHandle.unmount();
    }

    const outlineHandle = await renderSharePage("tok_out", {
      document: {
        id: asDocumentId("doc_share_out"),
        kind: "outline",
        title: "Shared Outline",
        slug: "shared-outline",
        dailyDate: null,
        contentMarkdown: "",
        excerpt: "Outline node",
        tags: [],
        createdAt: now,
        updatedAt: now,
      },
      nodes: [
        {
          id: asOutlineNodeId("node_1"),
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Root item",
          contentText: "Root item",
          noteMarkdown: "",
          noteText: "",
          checked: false,
          collapsed: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
      shareLink: { id: asShareLinkId("shr_2"), expiresAt: null, createdAt: now },
    });
    try {
      const main = outlineHandle.container.querySelector("main");
      expect(main).not.toBeNull();
      expect(main?.className).not.toContain("max-w-5xl");
      const canvas = main?.querySelector('[data-slot="document-canvas"]');
      expect(canvas).not.toBeNull();
      expect(canvas?.getAttribute("data-has-margin-rail")).toBe("false");
    } finally {
      await outlineHandle.unmount();
    }
  });
});
