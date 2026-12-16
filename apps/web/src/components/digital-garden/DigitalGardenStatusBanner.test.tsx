import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asPublicSiteId, asWorkspaceId, type PublicSite } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  buildGardenPublicUrl,
  buildGardenRssUrl,
  DigitalGardenStatusBanner,
} from "./DigitalGardenStatusBanner.tsx";

const SITE: PublicSite = {
  id: asPublicSiteId("site_garden_1"),
  workspaceId: asWorkspaceId("ws_default"),
  slug: "digital garden",
  title: "Digital Garden",
  subtitle: "Notes",
  sourceType: "space",
  sourceId: "spc_research",
  exposedFields: [],
  enableRss: true,
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function click(element: Element | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}


function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

describe("DigitalGardenStatusBanner", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("builds encoded public and RSS URLs from the browser origin and API base", () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example/base" });
    expect(buildGardenPublicUrl(SITE.slug)).toBe("https://inkade.example/site/digital%20garden");
    expect(buildGardenRssUrl(SITE.slug)).toContain("/site/digital%20garden/feed.xml");
  });

  it("copies public/RSS urls, exports the zip and opens the public site", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example" });
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: (text: string) => { copied.push(text); return Promise.resolve(); } },
    });
    const opened: string[] = [];
    harness.window.open = (url: string | URL | undefined) => {
      opened.push(url?.toString() ?? "");
      return null;
    };
    const fetched: string[] = [];
    const client = createTestInkadeClient((input) => {
      fetched.push(requestUrl(input));
      return Promise.resolve(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "application/zip" },
        }),
      );
    });
    const handle = await renderWithApp(<DigitalGardenStatusBanner site={SITE} />, {
      container: harness.container,
      client,
    });
    try {
      const buttons = [...harness.container.querySelectorAll<HTMLButtonElement>("button")];
      const copyUrl = buttons.find((button) => button.textContent?.includes("Copy URL"));
      const copyRss = buttons.find((button) => button.textContent?.includes("Copy RSS"));
      const exportZip = buttons.find((button) => button.textContent?.includes("Export Static ZIP"));
      const openSite = buttons.find((button) => button.textContent?.includes("Open Site"));
      click(copyUrl);
      click(copyRss);
      click(exportZip);
      click(openSite);
      await Promise.resolve();
      await Promise.resolve();
      expect(copied[0]).toBe("https://inkade.example/site/digital%20garden");
      expect(copied[1]).toContain("/site/digital%20garden/feed.xml");
      expect(fetched.some((url) => url.includes("/export.zip"))).toBe(true);
      expect(opened).toEqual(["https://inkade.example/site/digital%20garden"]);
    } finally {
      await handle.unmount();
    }
  });

  it("renders paused status without RSS action when disabled", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <DigitalGardenStatusBanner site={{ ...SITE, enabled: false, enableRss: false }} />,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Paused");
      const rss = [...harness.container.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Copy RSS"),
      );
      expect(rss).toBeUndefined();
    } finally {
      await handle.unmount();
    }
  });
});
