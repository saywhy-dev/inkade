import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useOverflowFadeX } from "./use-overflow-fade-x.ts";

describe("apps/web useOverflowFadeX", () => {
  let dom: JSDOM;
  const previousGlobals: Record<string, unknown> = {};
  let resizeObserverCtorCount = 0;
  let resizeObserverDisconnectCount = 0;
  let mutationObserverCtorCount = 0;
  let mutationObserverDisconnectCount = 0;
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
    dom.window.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "resize") resizeAddCount += 1;
      origAdd(type, listener, options);
    }) as typeof dom.window.addEventListener;
    dom.window.removeEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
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

    const NativeMutationObserver = dom.window.MutationObserver;
    class TrackingMutationObserver extends NativeMutationObserver {
      constructor(callback: MutationCallback) {
        super(callback);
        mutationObserverCtorCount += 1;
      }
      override disconnect(): void {
        mutationObserverDisconnectCount += 1;
        super.disconnect();
      }
    }

    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      MutationObserver: TrackingMutationObserver,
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

  it("keeps observers and listeners stable across re-renders, reacts to scroll/resize/children/enabled, and cleans up", async () => {
    resizeObserverCtorCount = 0;
    resizeObserverDisconnectCount = 0;
    mutationObserverCtorCount = 0;
    mutationObserverDisconnectCount = 0;
    observedElements = [];
    latestResizeCallback = null;
    resizeAddCount = 0;
    resizeRemoveCount = 0;

    let metrics = { scrollWidth: 320, clientWidth: 200, scrollLeft: 0 };
    let triggerRerender: (() => void) | null = null;
    let setEnabledExternal: ((next: boolean) => void) | null = null;

    function Probe() {
      const [tick, setTick] = useState(0);
      const [enabled, setEnabled] = useState(true);
      const ref = useRef<HTMLDivElement | null>(null);
      useOverflowFadeX(ref, enabled);
      triggerRerender = () => setTick((n) => n + 1);
      setEnabledExternal = setEnabled;
      return (
        <div>
          <span data-testid="tick">{tick}</span>
          <div
            data-testid="scroller"
            ref={(el) => {
              ref.current = el;
              if (el) {
                Object.defineProperty(el, "scrollWidth", {
                  configurable: true,
                  get: () => metrics.scrollWidth,
                });
                Object.defineProperty(el, "clientWidth", {
                  configurable: true,
                  get: () => metrics.clientWidth,
                });
                Object.defineProperty(el, "scrollLeft", {
                  configurable: true,
                  get: () => metrics.scrollLeft,
                });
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

    const scroller = container.querySelector('[data-testid="scroller"]') as HTMLDivElement;
    expect(scroller.getAttribute("data-scroll-fade-x")).toBe("right");
    expect(resizeObserverCtorCount).toBe(1);
    expect(mutationObserverCtorCount).toBe(1);
    expect(resizeAddCount).toBe(1);
    expect(resizeRemoveCount).toBe(0);
    expect(resizeObserverDisconnectCount).toBe(1);
    expect(observedElements.length).toBe(2);

    // Unrelated re-renders must NOT recreate observers or listeners.
    act(() => {
      triggerRerender?.();
    });
    act(() => {
      triggerRerender?.();
    });
    expect(container.querySelector('[data-testid="tick"]')?.textContent).toBe("2");
    expect(resizeObserverCtorCount).toBe(1);
    expect(mutationObserverCtorCount).toBe(1);
    expect(resizeAddCount).toBe(1);
    expect(resizeRemoveCount).toBe(0);
    expect(resizeObserverDisconnectCount).toBe(1);

    // Scrolling to the right edge clears data-scroll-fade-x.
    act(() => {
      metrics = { scrollWidth: 320, clientWidth: 200, scrollLeft: 120 };
      scroller.dispatchEvent(new dom.window.Event("scroll"));
    });
    expect(scroller.getAttribute("data-scroll-fade-x")).toBeNull();

    // ResizeObserver updates fade when content grows wider again.
    act(() => {
      metrics = { scrollWidth: 420, clientWidth: 200, scrollLeft: 120 };
      latestResizeCallback?.();
    });
    expect(scroller.getAttribute("data-scroll-fade-x")).toBe("right");

    // Adding a child re-observes children via MutationObserver and re-syncs.
    await act(async () => {
      metrics = { scrollWidth: 200, clientWidth: 200, scrollLeft: 0 };
      scroller.appendChild(dom.window.document.createElement("span"));
      await Promise.resolve();
    });
    expect(scroller.getAttribute("data-scroll-fade-x")).toBeNull();
    expect(resizeObserverDisconnectCount).toBe(2);
    expect(observedElements.length).toBe(5);

    // Toggling enabled off removes fade and cleans up listeners/observers.
    act(() => {
      metrics = { scrollWidth: 420, clientWidth: 200, scrollLeft: 0 };
      latestResizeCallback?.();
    });
    expect(scroller.getAttribute("data-scroll-fade-x")).toBe("right");
    act(() => {
      setEnabledExternal?.(false);
    });
    expect(scroller.getAttribute("data-scroll-fade-x")).toBeNull();
    expect(resizeRemoveCount).toBe(1);
    expect(resizeObserverDisconnectCount).toBe(3);
    expect(mutationObserverDisconnectCount).toBe(1);

    // Re-enabling attaches listeners/observers again and syncs fade.
    act(() => {
      setEnabledExternal?.(true);
    });
    expect(scroller.getAttribute("data-scroll-fade-x")).toBe("right");
    expect(resizeObserverCtorCount).toBe(2);
    expect(mutationObserverCtorCount).toBe(2);
    expect(resizeAddCount).toBe(2);

    act(() => {
      root.unmount();
    });
    expect(resizeRemoveCount).toBe(2);
    expect(resizeObserverDisconnectCount).toBe(5);
    expect(mutationObserverDisconnectCount).toBe(2);
  });
});
