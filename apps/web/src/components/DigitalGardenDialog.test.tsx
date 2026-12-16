/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asPublicSiteId, asWorkspaceId, type PublicSite } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { DigitalGardenDialog } from "./DigitalGardenDialog.tsx";

const SITE: PublicSite = {
  id: asPublicSiteId("site_dialog"),
  workspaceId: asWorkspaceId("ws_default"),
  slug: "dialog-garden",
  title: "Dialog Garden",
  subtitle: "Existing site",
  sourceType: "space",
  sourceId: "spc_one",
  exposedFields: [],
  enableRss: true,
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function setInputValue(input: HTMLInputElement, value: string): void {
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}


function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function requestBody(body: BodyInit | null | undefined): string {
  return typeof body === "string" ? body : "{}";
}

describe("DigitalGardenDialog", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders an existing site with status banner and updates it on submit", async () => {
    harness = installWebDomHarness({ locale: "en-US", url: "https://inkade.example" });
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (init?.method && init.method !== "GET") {
        requests.push({
          url,
          method: init.method,
          body: JSON.parse(requestBody(init.body)) as Record<string, unknown>,
        });
      }
      if (url.includes("/public-sites")) {
        return Promise.resolve(
          new Response(JSON.stringify({ sites: [SITE], site: SITE }), {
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
    const changes: boolean[] = [];
    const handle = await renderWithApp(
      <DigitalGardenDialog initialSite={SITE} onOpenChange={(open) => changes.push(open)} open />,
      { container: harness!.container, client },
    );
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector("form"),
        { label: "garden dialog form" },
      );
      expect(harness!.document.body.textContent).toContain("/site/dialog-garden");

      const title = harness!.document.body.querySelector<HTMLInputElement>("#garden-title");
      expect(title?.value).toBe("Dialog Garden");
      setInputValue(title!, "Updated Garden");

      const submit = [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Save & Publish",
      );
      act(() => {
        submit?.click();
      });
      await waitForCondition(() => requests.length > 0, { label: "garden update request" });
      expect(requests[0]!.method).toBe("PATCH");
      expect(requests[0]!.body.title).toBe("Updated Garden");
    } finally {
      await handle.unmount();
    }
  });

  it("renders the create form with preset source and allows dismissing", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const changes: boolean[] = [];
    const client = createTestInkadeClient((input) => {
      const url = requestUrl(input);
      if (url.includes("/public-sites")) {
        return Promise.resolve(
          new Response(JSON.stringify({ sites: [] }), {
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
    const handle = await renderWithApp(
      <DigitalGardenDialog
        onOpenChange={(open) => changes.push(open)}
        open
        presetSource={{ sourceType: "space", sourceId: "spc_preset", suggestedTitle: "Preset Garden" }}
      />,
      { container: harness!.container, client },
    );
    try {
      await waitForCondition(
        () => harness!.document.body.querySelector("#garden-title"),
        { label: "garden create form" },
      );
      expect(harness!.document.body.querySelector<HTMLInputElement>("#garden-title")?.value).toBe(
        "Preset Garden",
      );
      const cancel = [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Cancel",
      );
      act(() => {
        cancel?.click();
      });
      expect(changes).toContain(false);
    } finally {
      await handle.unmount();
    }
  });
});
