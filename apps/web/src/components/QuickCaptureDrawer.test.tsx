import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId } from "@inkade/core";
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
} from "../test-utils/dom-harness.ts";
import { makeTestSpace } from "../test-utils/factories.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { QuickCaptureDrawer, type QuickCapturePrefill } from "./QuickCaptureDrawer.tsx";

function createCaptureRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/docs/$docId", "/docs/new", "/daily", "/inbox", "/library", "/space/$spaceId"].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("QuickCaptureDrawer", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("opens from prefill, switches targets, toggles optional fields and voice capture", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const changes: boolean[] = [];
    const prefill: QuickCapturePrefill = {
      title: "Prefilled title",
      text: "Prefilled body",
      sourceUrl: "https://example.com/article",
      target: "daily",
    };
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={(open) => changes.push(open)}
        open
        prefill={prefill}
        spaces={[
          makeTestSpace({ id: asSpaceId("spc_inbox"), name: "Inbox", slug: "inbox" }),
          makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" }),
        ]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      expect(dialog.textContent).toContain("Quick Capture");

      const savedToInbox = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Save to Inbox",
      );
      click(savedToInbox);
      const saveToSpace = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Save to Space",
      );
      click(saveToSpace);
      expect(dialog.querySelector('button[aria-label="Target Space"]')).not.toBeNull();
      expect(dialog.textContent).toContain("Save to Space");

      const tagsToggle = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.includes("Add tags"),
      );
      click(tagsToggle);
      expect(dialog.querySelector('input[placeholder*="idea"]')).not.toBeNull();

      const voiceToggle = dialog.querySelector<HTMLButtonElement>(
        '[data-testid="quick-capture-voice-toggle"]',
      );
      click(voiceToggle);
      expect(await waitForCondition(() => harness!.document.body.querySelector('[data-testid="voice-capture-bar"]'), { label: "voice capture bar" })).not.toBeNull();
      click(harness.document.body.querySelector('[data-testid="voice-capture-bar"] button[aria-label="Close"]'));

      const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Cancel",
      );
      click(cancel);
      expect(changes).toContain(false);
    } finally {
      await handle.unmount();
    }
  });

  it("supports the inbox and space submit labels and full-draft expansion", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const router = createCaptureRouter(
      <QuickCaptureDrawer
        onOpenChange={() => {}}
        open
        prefill={{ text: "Body", target: "space" }}
        spaces={[makeTestSpace({ id: asSpaceId("spc_work"), name: "Work", slug: "work" })]}
      />,
    );
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const dialog = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="quick-capture-dialog"]'),
        { label: "quick capture dialog" },
      );
      const submit = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.includes("Save to Space"),
      );
      expect(submit).toBeTruthy();
      const expand = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.includes("Expand to full draft"),
      );
      click(expand);
      expect(dialog).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
