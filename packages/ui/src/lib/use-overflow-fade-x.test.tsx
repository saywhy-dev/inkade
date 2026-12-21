import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { useOverflowFadeX } from "./use-overflow-fade-x.ts";

describe("useOverflowFadeX", () => {
  let dom: JSDOM;
  const previousGlobals: Record<string, unknown> = {};
  let resizeObserverCtorCount = 0;
  let resizeObserverDisconnectCount = 0;
  let observedElements: Element[] = [];
  let latestResizeCallback: (() => void) | null = null;
  let resizeAddCount = 0;
  let resizeRemoveCount = 0;

  beforeAll(() => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });

    const origAdd = dom.window.addEventListener.bind(dom.window);
    const origRemove = dom.window.removeEventListener.bind(dom.window);
    dom.window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
      if (type === "resize") resizeAddCount += 1;
      origAdd(type, listener, options);
    }) as typeof dom.window.addEventListener;
    dom.window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
      if (type === "resize") resizeRemoveCount += 1;
      origRemove(type, listener, options);
    }) as typeof dom.window.removeEventListener;

    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeObserverCtorCount += 1;
        latestResizeCallback = () => cb([], this);
      }
      observe(target: Element): void {
        observedElements.push(target);
      }
      unobserve(): void {}
      disconnect(): void {
        resizeObserverDisconnectCount += 1;
      }
    }

    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      MutationObserver: dom.window.MutationObserver,
      ResizeObserver: FakeResizeObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  afterAll(() => {
    dom.window.close();
    for (const [key, value] of Object.entries(previousGlobals)) {
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  it("does not recreate ResizeObserver or resize listener across re-renders and tracks overflow/children", async () => {
    resizeObserverCtorCount = 0;
    resizeObserverDisconnectCount = 0;
    observedElements = [];
    latestResizeCallback = null;
    resizeAddCount = 0;
    resizeRemoveCount = 0;

    let metrics = { scrollWidth: 320, clientWidth: 200, scrollLeft: 0 };
    let triggerRerender: (() => void) | null = null;
    let triggerSync: (() => void) | null = null;

    function Probe() {
      const [tick, setTick] = useState(0);
      const fade = useOverflowFadeX<HTMLDivElement>();
      triggerRerender = () => setTick((n) => n + 1);
      triggerSync = fade.sync;
      return (
        <div>
          <span data-testid="tick">{tick}</span>
          <span data-testid="fade">{fade.canScrollRight ? "right" : "none"}</span>
          <div
            data-testid="scroller"
            ref={(el) => {
              fade.ref.current = el;
              if (el) {
                Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => metrics.scrollWidth });
                Object.defineProperty(el, "clientWidth", { configurable: true, get: () => metrics.clientWidth });
                Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => metrics.scrollLeft });
              }
            }}
          >
            <span>tab-1</span>
          </div>
        </div>
      );
    }

    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root = createRoot(container);
    act(() => {
      root.render(<Probe />);
    });

    expect(container.querySelector('[data-testid="fade"]')?.textContent).toBe("right");
    expect(resizeObserverCtorCount).toBe(1);
    expect(resizeAddCount).toBe(1);
    expect(resizeRemoveCount).toBe(0);
    expect(resizeObserverDisconnectCount).toBe(1);
    expect(observedElements.length).toBe(2);

    // Multiple unrelated re-renders must NOT tear down or recreate observers/listeners.
    act(() => {
      triggerRerender?.();
    });
    act(() => {
      triggerRerender?.();
    });
    expect(container.querySelector('[data-testid="tick"]')?.textContent).toBe("2");
    expect(resizeObserverCtorCount).toBe(1);
    expect(resizeAddCount).toBe(1);
    expect(resizeRemoveCount).toBe(0);
    expect(resizeObserverDisconnectCount).toBe(1);

    // Scrolling to the right edge turns fade off.
    act(() => {
      metrics = { scrollWidth: 320, clientWidth: 200, scrollLeft: 120 };
      triggerSync?.();
    });
    expect(container.querySelector('[data-testid="fade"]')?.textContent).toBe("none");

    // ResizeObserver callback updates state when content overflows again.
    act(() => {
      metrics = { scrollWidth: 420, clientWidth: 200, scrollLeft: 120 };
      latestResizeCallback?.();
    });
    expect(container.querySelector('[data-testid="fade"]')?.textContent).toBe("right");

    // Appending a child re-observes children and syncs overflow via MutationObserver.
    const scroller = container.querySelector('[data-testid="scroller"]') as HTMLDivElement;
    await act(async () => {
      metrics = { scrollWidth: 200, clientWidth: 200, scrollLeft: 0 };
      scroller.appendChild(dom.window.document.createElement("span"));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="fade"]')?.textContent).toBe("none");
    expect(resizeObserverDisconnectCount).toBe(2);
    expect(observedElements.length).toBe(5);

    act(() => {
      root.unmount();
    });
    expect(resizeRemoveCount).toBe(1);
    expect(resizeObserverDisconnectCount).toBe(3);
  });
});
