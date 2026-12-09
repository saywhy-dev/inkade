import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IconPackSelectControl } from "./IconPackSelectControl.tsx";
import { SELECT_POPUP_LIST_STYLE, SkinSelectControl } from "./SkinSelectControl.tsx";

const POPUP_TEST_IDS = ["ui-skin-select-popup", "icon-pack-select-popup"] as const;

/**
 * Regression guard for DEF-10: the appearance dropdowns must delegate height to Control UI's
 * collision-aware clamp in `@layer components`
 * (`max-block-size: min(var(--cui-popup-list-max-height, 20rem), var(--available-height))` + inner scroll).
 * Shipping a `max-h-[...]` utility re-locks the list at 512px and clips the popup top on 375x667.
 */
describe("Appearance select popup sizing contract", () => {
  let dom: JSDOM;
  let root: Root;
  const pendingFrames: FrameRequestCallback[] = [];
  const previousGlobals: Record<string, unknown> = {};

  const flushFrames = (): void => {
    act(() => {
      for (const callback of pendingFrames.splice(0)) callback(0);
    });
  };

  beforeAll(async () => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
      pretendToBeVisual: true,
    });
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      MutationObserver: dom.window.MutationObserver,
      CSS: dom.window.CSS,
      ResizeObserver: dom.window.ResizeObserver,
      requestAnimationFrame: (callback: FrameRequestCallback): number => pendingFrames.push(callback),
      cancelAnimationFrame: (): void => {},
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = value;
    }

    const container = dom.window.document.getElementById("root") as HTMLElement;
    root = createRoot(container);
    await act(async () => {
      root.render(
        <div>
          <SkinSelectControl onChange={() => {}} onOpenChange={() => {}} open value="inkade" />
          <IconPackSelectControl
            onChange={() => {}}
            onOpenChange={() => {}}
            open
            recommendedPackId="solar-linear"
            value="auto"
          />
        </div>,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    flushFrames();
  });

  afterAll(async () => {
    await act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    pendingFrames.length = 0;
    dom.window.close();
    for (const [key, value] of Object.entries(previousGlobals)) {
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  it("never re-locks popup height with a utilities-layer max-h-* class", () => {
    for (const testId of POPUP_TEST_IDS) {
      const popup = dom.window.document.querySelector(`[data-testid="${testId}"]`);
      expect(popup).not.toBeNull();
      const classNames = Array.from((popup as HTMLElement).classList);
      expect(classNames.filter((name) => name.startsWith("max-h-"))).toEqual([]);
    }
  });

  it("reapplies Control UI's list-surface clamp variable so narrow screens scroll instead of clipping", () => {
    for (const testId of POPUP_TEST_IDS) {
      const popup = dom.window.document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
      expect(popup.getAttribute("data-popup-part")).toBe("list-surface");
      expect(popup.style.getPropertyValue("--cui-popup-list-max-height")).toBe("32rem");
      expect(popup.querySelector('[data-control-family="scroll-area"]')).not.toBeNull();
    }
    expect(SELECT_POPUP_LIST_STYLE["--cui-popup-list-max-height"]).toBe("32rem");
  });

  it("keeps every skin reachable with inkade as the first option inside the scrolling viewport", () => {
    const popup = dom.window.document.querySelector(
      '[data-testid="ui-skin-select-popup"]',
    ) as HTMLElement;
    const options = Array.from(popup.querySelectorAll("[data-skin-option]"));
    expect(options[0]?.getAttribute("data-skin-option")).toBe("inkade");
    expect(options.length).toBeGreaterThanOrEqual(10);
  });
});
