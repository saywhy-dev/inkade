import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { UniversalDropzoneProvider } from "./UniversalDropzoneProvider.tsx";

function dispatchDrag(type: string, files: File[], target?: EventTarget): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: ["Files"],
      files,
    },
  });
  act(() => {
    (target ?? document.body).dispatchEvent(event);
  });
}

describe("UniversalDropzoneProvider", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("shows the drag overlay and clears it after leaving", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <UniversalDropzoneProvider onOpenDocument={() => {}} spaces={[makeTestSpace()]}>
        <div data-testid="dropzone-child">Child</div>
      </UniversalDropzoneProvider>,
      { container: harness.container },
    );
    try {
      expect(harness.container.querySelector('[data-testid="dropzone-child"]')).not.toBeNull();
      dispatchDrag("dragenter", [new File(["x"], "note.txt", { type: "text/plain" })]);
      expect(
        await waitForCondition(
          () => harness!.container.querySelector('[data-testid="universal-dropzone-overlay"]'),
          { label: "dropzone overlay" },
        ),
      ).not.toBeNull();
      dispatchDrag("dragleave", [new File(["x"], "note.txt", { type: "text/plain" })]);
      expect(
        harness.container.querySelector('[data-testid="universal-dropzone-overlay"]'),
      ).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("ingests a dropped file and reports progress, or shows a retryable error", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const opened: string[] = [];
    const handle = await renderWithApp(
      <UniversalDropzoneProvider
        onOpenDocument={(docId) => opened.push(docId)}
        spaces={[makeTestSpace()]}
      >
        <div>Child</div>
      </UniversalDropzoneProvider>,
      { container: harness.container },
    );
    try {
      dispatchDrag("drop", [new File(["not supported"], "note.txt", { type: "text/plain" })]);
      const toast = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="universal-dropzone-progress"]'),
        { label: "dropzone progress toast" },
      );
      expect(toast).not.toBeNull();
      const retry = [...toast.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent?.trim() === "Retry",
      );
      act(() => {
        retry?.click();
      });
      expect(opened).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });

  it("does not listen for drops while disabled", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <UniversalDropzoneProvider disabled onOpenDocument={() => {}} spaces={[]}>
        <div>Child</div>
      </UniversalDropzoneProvider>,
      { container: harness.container },
    );
    try {
      dispatchDrag("dragenter", [new File(["x"], "note.txt", { type: "text/plain" })]);
      expect(
        harness.container.querySelector('[data-testid="universal-dropzone-overlay"]'),
      ).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("cancels every drop that lands on a dialog without its own drop handling", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <UniversalDropzoneProvider onOpenDocument={() => {}} spaces={[makeTestSpace()]}>
        <div>Child</div>
      </UniversalDropzoneProvider>,
      { container: harness.container },
    );
    try {
      const dialog = harness.window.document.createElement("div");
      dialog.setAttribute("role", "dialog");
      harness.window.document.body.appendChild(dialog);

      const enter = new Event("dragenter", { bubbles: true, cancelable: true });
      Object.defineProperty(enter, "dataTransfer", { value: { types: ["Files"], files: [] } });
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", {
        value: { types: ["Files"], files: [new File(["x"], "image.png")] },
      });
      act(() => {
        dialog.dispatchEvent(enter);
        dialog.dispatchEvent(drop);
      });

      // Without preventDefault the browser navigates the whole SPA to `file:///…`.
      expect(enter.defaultPrevented).toBe(true);
      expect(drop.defaultPrevented).toBe(true);
      // Dialogs without drop handling must not ingest the file either, nor show the overlay.
      expect(harness.container.querySelector('[data-testid="universal-dropzone-progress"]')).toBeNull();
      expect(harness.container.querySelector('[data-testid="universal-dropzone-overlay"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("lets an explicitly owned drop surface handle its own drop", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <UniversalDropzoneProvider onOpenDocument={() => {}} spaces={[makeTestSpace()]}>
        <div>Child</div>
      </UniversalDropzoneProvider>,
      { container: harness.container },
    );
    try {
      const owned = harness.window.document.createElement("div");
      owned.setAttribute("data-dropzone-owned", "true");
      harness.window.document.body.appendChild(owned);

      const enter = new Event("dragenter", { bubbles: true, cancelable: true });
      Object.defineProperty(enter, "dataTransfer", { value: { types: ["Files"], files: [] } });
      act(() => {
        owned.dispatchEvent(enter);
      });

      expect(enter.defaultPrevented).toBe(false);
      expect(harness.container.querySelector('[data-testid="universal-dropzone-overlay"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
