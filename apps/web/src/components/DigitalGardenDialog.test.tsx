/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asPublicSiteId, asSpaceId, asWorkspaceId, type PublicSite } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { inkadeQueryKeys } from "@inkade/sdk";
import { createTestInkadeClient, makeTestSpace } from "../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../test-utils/render-with-app.tsx";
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
      if (init?.method && init.method !== "GET" && !url.includes("/public-sites/preview")) {
        requests.push({
          url,
          method: init.method,
          body: JSON.parse(requestBody(init.body)) as Record<string, unknown>,
        });
      }
      if (url.includes("/public-sites/preview")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              sourceType: "space",
              sourceId: "spc_one",
              isDynamicRule: true,
              documentCount: 142,
              attachmentCount: 3,
              documents: [
                {
                  id: "doc_1",
                  slug: "doc-1",
                  title: "Doc One",
                  kind: "article",
                  spaceId: "spc_one",
                  tags: [],
                  updatedAt: "2026-12-01T00:00:00.000Z",
                },
              ],
              warnings: ["dynamic_source_auto_publishes_future_matches"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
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

  it("preserves user edits when activeSpaces query refetches with a new array reference", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_refetch"), name: "Default Space", slug: "default-space" });
    const client = createTestInkadeClient((input) => {
      const url = requestUrl(input);
      if (url.includes("/api/v1/spaces")) {
        return Promise.resolve(new Response(JSON.stringify({ spaces: [space] }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/public-sites/preview")) {
        return Promise.resolve(new Response(JSON.stringify({
          sourceType: "space",
          sourceId: space.id,
          isDynamicRule: true,
          documentCount: 1,
          attachmentCount: 0,
          documents: [],
          warnings: [],
        }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      if (url.includes("/public-sites")) {
        return Promise.resolve(new Response(JSON.stringify({ sites: [] }), { status: 200, headers: { "content-type": "application/json" } }));
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    });
    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(
      <DigitalGardenDialog onOpenChange={() => {}} open />,
      { container: harness!.container, client, queryClient },
    );
    try {
      await waitForCondition(
        () => (harness!.document.body.querySelector<HTMLInputElement>("#garden-title")?.value ?? "") === "Default Space",
        { label: "garden initial form loaded from spaces query" },
      );
      const title = harness!.document.body.querySelector<HTMLInputElement>("#garden-title")!;
      setInputValue(title, "User Typed Draft");
      act(() => {
        queryClient.setQueryData(inkadeQueryKeys.spaces(false), [{ ...space, name: "Default Space" }]);
      });
      await waitForCondition(
        () => harness!.document.body.querySelector<HTMLInputElement>("#garden-title")?.value === "User Typed Draft",
        { label: "user draft preserved after spaces refetch data replacement" },
      );
      expect(harness!.document.body.querySelector<HTMLInputElement>("#garden-title")?.value).toBe("User Typed Draft");
    } finally {
      await handle.unmount();
    }
  });

  it("renders the create form with preset source and allows dismissing", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const changes: boolean[] = [];
    const previewRequests: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient((input, init) => {
      const url = requestUrl(input);
      if (url.includes("/public-sites/preview")) {
        previewRequests.push(JSON.parse(requestBody(init?.body)) as Record<string, unknown>);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              sourceType: "space",
              sourceId: "spc_preset",
              isDynamicRule: true,
              documentCount: 142,
              attachmentCount: 3,
              documents: [
                {
                  id: "doc_preset",
                  slug: "preset-doc",
                  title: "Preset Doc",
                  kind: "article",
                  spaceId: "spc_preset",
                  tags: [],
                  updatedAt: "2026-12-01T00:00:00.000Z",
                },
              ],
              warnings: ["dynamic_source_auto_publishes_future_matches"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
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
      const preview = harness!.document.body.querySelector('[data-testid="garden-scope-preview"]');
      expect(preview).not.toBeNull();
      await waitForCondition(
        () => (preview?.textContent ?? "").includes("142"),
        { label: "server preview count > 100 rendered" },
      );
      expect(previewRequests).toEqual([{ sourceType: "space", sourceId: "spc_preset" }]);
      expect(preview?.textContent).toContain("Attachments: 3");
      expect(preview?.textContent).toContain("Future documents matching this Space or Saved View");

      // Create submit stays disabled until dynamic boundary confirmation is checked
      const submitBtn = [...harness!.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Save & Publish",
      );
      expect(submitBtn?.disabled).toBe(true);

      const confirmBox = harness!.document.body.querySelector<HTMLElement>(
        '[data-testid="garden-boundary-confirm-checkbox"]',
      );
      expect(confirmBox).not.toBeNull();
      act(() => {
        confirmBox?.click();
      });
      await waitForCondition(() => submitBtn?.disabled === false, {
        label: "garden submit enabled after boundary confirm",
      });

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
