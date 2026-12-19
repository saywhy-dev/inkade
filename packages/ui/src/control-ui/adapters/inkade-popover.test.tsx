import { afterEach, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import type React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Popover, PopoverPopup } from "./inkade-popover.tsx";

describe("PopoverPopup single-channel density", () => {
  let dom: JSDOM | null = null;
  let root: Root | null = null;
  const prevGlobals: Record<string, unknown> = {};
  const pendingRafTimers = new Set<number>();

  function mount(element: React.ReactElement): Document {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    if (!("getAnimations" in dom.window.Element.prototype)) {
      Object.defineProperty(dom.window.Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      });
    }
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      SVGElement: dom.window.SVGElement,
      DOMRect: class MockDomRect {
        x = 0;
        y = 0;
        width = 0;
        height = 0;
        top = 0;
        left = 0;
        right = 0;
        bottom = 0;
        static fromRect() {
          return new MockDomRect();
        }
        toJSON() {
          return {};
        }
      },
      ResizeObserver: class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        const id = dom!.window.setTimeout(() => {
          pendingRafTimers.delete(id);
          cb(Date.now());
        }, 0);
        pendingRafTimers.add(id);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        pendingRafTimers.delete(id);
        dom!.window.clearTimeout(id);
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(globals)) {
      prevGlobals[k] = (globalThis as Record<string, unknown>)[k];
      (globalThis as Record<string, unknown>)[k] = v;
    }
    const container = dom.window.document.getElementById("root") as HTMLElement;
    root = createRoot(container);
    act(() => {
      root!.render(element);
    });
    return dom.window.document;
  }

  afterEach(async () => {
    for (const id of pendingRafTimers) {
      dom?.window.clearTimeout(id);
    }
    pendingRafTimers.clear();
    if (root) {
      await act(async () => {
        root?.unmount();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      root = null;
    }
    dom?.window.close();
    dom = null;
    for (const [k, v] of Object.entries(prevGlobals)) {
      (globalThis as Record<string, unknown>)[k] = v;
    }
  });

  it("maps single-channel density presets and prevents dual padding collision on explicit className overrides", () => {
    const doc = mount(
      <div>
        <Popover open>
          <PopoverPopup data-testid="pop-default">Default</PopoverPopup>
        </Popover>
        <Popover open>
          <PopoverPopup data-testid="pop-compact" density="compact">Compact</PopoverPopup>
        </Popover>
        <Popover open>
          <PopoverPopup data-testid="pop-flush" density="flush">Flush</PopoverPopup>
        </Popover>
        <Popover open>
          <PopoverPopup className="p-3" data-testid="pop-custom-pad">Custom Pad</PopoverPopup>
        </Popover>
        <Popover open>
          <PopoverPopup className="p-3" data-testid="pop-flush-pad" density="flush">Flush Pad</PopoverPopup>
        </Popover>
      </div>,
    );
    const rejectedTypeCheck = (): React.ReactElement => (
      <Popover open>
        {/* @ts-expect-error viewportClassName was removed in favor of density + className */}
        <PopoverPopup viewportClassName="p-3">Rejected</PopoverPopup>
      </Popover>
    );
    void rejectedTypeCheck;

    expect(doc.querySelector('[data-testid="pop-default"]')?.getAttribute("data-padding")).toBe("default");
    expect(doc.querySelector('[data-testid="pop-compact"]')?.getAttribute("data-padding")).toBe("sm");
    expect(doc.querySelector('[data-testid="pop-flush"]')?.getAttribute("data-padding")).toBe("none");
    expect(doc.querySelector('[data-testid="pop-custom-pad"]')?.getAttribute("data-padding")).toBe("none");
    expect(doc.querySelector('[data-testid="pop-custom-pad"]')?.className).toContain("p-3");
    expect(doc.querySelector('[data-testid="pop-flush-pad"]')?.getAttribute("data-padding")).toBe("none");
    expect(doc.querySelector('[data-testid="pop-flush-pad"]')?.className).toContain("p-3");
  });
});
