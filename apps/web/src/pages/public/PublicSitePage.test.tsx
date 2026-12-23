import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asPublicSiteId, asSpaceId, type PublicSitePayload } from "@inkade/core";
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
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { PublicSitePage } from "../PublicSitePage.tsx";

function setInputValue(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("PublicSitePage (W13-W15)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders friendly empty-search message when filter matches no public notes and not-found view on 404", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example/site/demo" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(harness.window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    const now = "2026-12-10T00:00:00.000Z";
    const payload: PublicSitePayload = {
      site: {
        id: asPublicSiteId("site_demo"),
        slug: "demo",
        title: "Demo Garden",
        subtitle: "Public essays",
        sourceType: "space",
        sourceId: "spc_pub",
        exposedFields: [],
        enableRss: false,
        createdAt: now,
        updatedAt: now,
      },
      spaces: [{ id: asSpaceId("spc_pub"), parentId: null, name: "Public", slug: "public" }],
      schemaFields: [],
      documents: [
        {
          id: asDocumentId("doc_pub_1"),
          spaceId: asSpaceId("spc_pub"),
          kind: "article",
          slug: "welcome",
          title: "Welcome Essay",
          tags: ["guide"],
          excerpt: "Hello world",
          properties: {},
          createdAt: now,
          updatedAt: now,
        },
      ],
      activeDocument: {
        id: asDocumentId("doc_pub_1"),
        spaceId: asSpaceId("spc_pub"),
        kind: "article",
        slug: "welcome",
        title: "Welcome Essay",
        tags: ["guide"],
        excerpt: "Hello world",
        properties: {},
        createdAt: now,
        updatedAt: now,
        contentMarkdown: "Hello public reader.",
        backlinks: [],
      },
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/public/sites/missing")) {
        return Promise.resolve(
          new Response(JSON.stringify({ code: "NOT_FOUND", message: "Not found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.publicSite("demo"), payload);

    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const siteRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/site/$slug",
      component: () => <PublicSitePage slug="demo" />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([siteRoute]),
      history: createMemoryHistory({ initialEntries: ["/site/demo"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      const searchInput = await waitForCondition(
        () => harness!.container.querySelector<HTMLInputElement>('input[placeholder="Filter notes…"]'),
        { label: "public site search input" },
      );
      setInputValue(searchInput, "zzz-no-match");
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="public-site-search-empty"]'),
        { label: "public site search empty state" },
      );
      expect(harness.container.textContent).toContain("No matching public notes found.");

      // Public garden uses svh units, removes desktop dead-focus toggle, and aligns header affordances.
      const pageHtml = harness.container.innerHTML;
      expect(pageHtml).toContain("min-h-svh");
      expect(pageHtml).not.toContain("min-h-screen");
      expect(pageHtml).toContain("100svh");
      expect(pageHtml).not.toContain("100vh");
      expect(pageHtml).not.toContain("md:pointer-events-none");
      expect(pageHtml).not.toContain("text-amber-600");
      const paperBtn = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Reading Surface (Warm Paper / Sepia)"]',
      );
      expect(paperBtn?.getAttribute("aria-pressed")).toBe("false");
    } finally {
      await handle.unmount();
    }

    // Now verify 404/revoked site shows friendly not-found view without stack traces
    const missingQc = createTestQueryClient();
    missingQc.setDefaultOptions({ queries: { retry: false } });
    const missingRoot = createRootRoute({ component: () => <Outlet /> });
    const missingRoute = createRoute({
      getParentRoute: () => missingRoot,
      path: "/site/$slug",
      component: () => <PublicSitePage slug="missing" />,
    });
    const missingRouter = createRouter({
      routeTree: missingRoot.addChildren([missingRoute]),
      history: createMemoryHistory({ initialEntries: ["/site/missing"] }),
    });
    const missingHandle = await renderWithApp(<RouterProvider router={missingRouter} />, {
      container: harness.container,
      client,
      queryClient: missingQc,
    });
    try {
      const notFound = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="public-site-not-found"]'),
        { label: "public site not found state" },
      );
      expect(notFound.textContent).toContain("Digital Garden Not Found");
      expect(notFound.textContent).not.toContain("Error:");
    } finally {
      await missingHandle.unmount();
    }
  });
});
