import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { usePublicShareScrollTracker } from "./PublicSharePage.tsx";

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

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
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

    await rendered.unmount();
  });
});
