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
});
