import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asPublicSiteId,
  asShareLinkId,
  asWorkspaceId,
  type PublicSite,
  type ShareLink,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../../test-utils/factories.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { ShareLinksSettings } from "../ShareLinksSettings.tsx";

function wrapRouter(node: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => node });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  return <RouterProvider router={router} />;
}

describe("ShareLinksSettings & PublicSitesSection (S09)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("sorts active share links and live sites first, shows status counts, and hides copy action on expired/revoked links", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example" });
    const revokedLink: ShareLink = {
      id: asShareLinkId("shr_revoked"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_revoked"),
      token: "tok_revoked",
      expiresAt: null,
      revokedAt: "2026-12-02T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const expiredLink: ShareLink = {
      id: asShareLinkId("shr_expired"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_expired"),
      token: "tok_expired",
      expiresAt: "2020-01-01T00:00:00.000Z",
      revokedAt: null,
      createdAt: "2019-12-01T00:00:00.000Z",
    };
    const activeLink: ShareLink = {
      id: asShareLinkId("shr_active"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_active"),
      token: "tok_active",
      expiresAt: null,
      revokedAt: null,
      createdAt: "2026-12-03T00:00:00.000Z",
    };

    const pausedSite: PublicSite = {
      id: asPublicSiteId("site_paused"),
      workspaceId: asWorkspaceId("ws_default"),
      slug: "paused-garden",
      title: "Paused Archive Site",
      subtitle: "",
      sourceType: "space",
      sourceId: "spc_1",
      exposedFields: [],
      enableRss: false,
      enabled: false,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const liveSite: PublicSite = {
      ...pausedSite,
      id: asPublicSiteId("site_live"),
      slug: "live-garden",
      title: "Live Research Site",
      enabled: true,
    };

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalKind: "user",
              userId: "usr_owner",
              workspaceId: "ws_default",
              workspaceRole: "owner",
              scope: {
                permission: "admin",
                spaceIds: "*",
                includeDescendants: true,
                denyHardDelete: false,
                allowGovernanceMutation: true,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/share-links")) {
        return Promise.resolve(
          new Response(JSON.stringify({ shareLinks: [revokedLink, expiredLink, activeLink] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              documents: [
                { id: "doc_revoked", title: "Revoked Doc" },
                { id: "doc_expired", title: "Expired Doc" },
                { id: "doc_active", title: "Active Doc" },
              ],
              total: 3,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/v1/public-sites")) {
        return Promise.resolve(
          new Response(JSON.stringify({ sites: [pausedSite, liveSite] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const handle = await renderWithApp(wrapRouter(<ShareLinksSettings />), {
      container: harness.container,
      client,
    });
    try {
      await waitForCondition(
        () => (harness!.container.textContent ?? "").includes("Live Research Site"),
        { label: "share links settings loaded" },
      );

      const text = harness.container.textContent ?? "";
      expect(text).toContain("1 active");
      expect(text).toContain("2 inactive");
      expect(text).toContain("1 live · 1 paused");
      expect(text).toContain("This link is no longer valid");
      expect(text).toContain("This link has expired");

      // Active link appears before expired and revoked links
      const activeIdx = text.indexOf("Active Doc");
      const expiredIdx = text.indexOf("Expired Doc");
      const revokedIdx = text.indexOf("Revoked Doc");
      expect(activeIdx).toBeGreaterThan(-1);
      expect(activeIdx).toBeLessThan(expiredIdx);
      expect(expiredIdx).toBeLessThan(revokedIdx);

      // Only 1 copy link button inside share links section (for the active link)
      const copyButtons = [...harness.container.querySelectorAll("button")].filter(
        (btn) => btn.textContent?.trim() === "Copy Link",
      );
      expect(copyButtons).toHaveLength(1);

      // Live site appears before paused site
      expect(text.indexOf("Live Research Site")).toBeLessThan(text.indexOf("Paused Archive Site"));
    } finally {
      await handle.unmount();
    }
  });
});
