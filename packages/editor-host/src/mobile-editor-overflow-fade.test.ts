import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { observeMobileOverflowFade } from "./mobile-editor-overflow-fade.ts";

let harness: EditorHostDomHarness | null = null;

afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function setMetrics(
  el: HTMLElement,
  metrics: { readonly scrollWidth: number; readonly clientWidth: number; readonly scrollLeft?: number },
): void {
  Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => metrics.scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, get: () => metrics.clientWidth });
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    writable: true,
    value: metrics.scrollLeft ?? 0,
  });
}

describe("mobile editor conditional overflow fade", () => {
  test("marks only scrolling pre/table blocks that overflow and clears them at the trailing edge", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const container = harness.container;
    container.innerHTML = `
      <div class="inkade-prose">
        <pre id="code">long code line</pre>
        <div class="inkade-table-wrap" id="table"></div>
        <div class="not-typeset"><pre id="excluded">excluded</pre></div>
      </div>
    `;
    const code = container.querySelector<HTMLElement>("#code")!;
    const table = container.querySelector<HTMLElement>("#table")!;
    const excluded = container.querySelector<HTMLElement>("#excluded")!;
    setMetrics(code, { scrollWidth: 320, clientWidth: 320 });
    setMetrics(table, { scrollWidth: 300, clientWidth: 300 });
    setMetrics(excluded, { scrollWidth: 900, clientWidth: 100 });

    const stop = observeMobileOverflowFade(container);
    try {
      expect(code.getAttribute("data-scroll-fade-x")).toBeNull();
      expect(table.getAttribute("data-scroll-fade-x")).toBeNull();
      expect(excluded.getAttribute("data-scroll-fade-x")).toBeNull();

      setMetrics(code, { scrollWidth: 520, clientWidth: 320 });
      code.dispatchEvent(new Event("scroll", { bubbles: true }));
      expect(code.getAttribute("data-scroll-fade-x")).toBe("right");

      code.scrollLeft = 200;
      code.dispatchEvent(new Event("scroll", { bubbles: true }));
      expect(code.getAttribute("data-scroll-fade-x")).toBeNull();

      setMetrics(table, { scrollWidth: 640, clientWidth: 300 });
      const inserted = harness.document.createElement("div");
      inserted.className = "tableWrapper";
      setMetrics(inserted, { scrollWidth: 500, clientWidth: 260 });
      container.querySelector(".inkade-prose")!.appendChild(inserted);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(inserted.getAttribute("data-scroll-fade-x")).toBe("right");

      table.dispatchEvent(new Event("scroll", { bubbles: true }));
      expect(table.getAttribute("data-scroll-fade-x")).toBe("right");

      // Re-evaluates overflow fade when lazy syntax highlighting replaces children inside an already-tracked <pre>.
      setMetrics(code, { scrollWidth: 320, clientWidth: 320, scrollLeft: 0 });
      code.appendChild(harness.document.createElement("span"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(code.getAttribute("data-scroll-fade-x")).toBeNull();

      setMetrics(code, { scrollWidth: 680, clientWidth: 320, scrollLeft: 0 });
      code.appendChild(harness.document.createElement("code"));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(code.getAttribute("data-scroll-fade-x")).toBe("right");
    } finally {
      stop();
    }
    expect(excluded.getAttribute("data-scroll-fade-x")).toBeNull();
  });
});
