import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { StreamText } from "../primitives/stream-text.tsx";
import { useReducedMotion } from "./use-reduced-motion.ts";

describe("useReducedMotion", () => {
  let dom: JSDOM;
  const previousGlobals: Record<string, unknown> = {};
  let mediaMatches = false;
  const mediaListeners = new Set<() => void>();

  beforeAll(() => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    const fakeMatchMedia = (query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? mediaMatches : false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: () => void) => {
        mediaListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: () => void) => {
        mediaListeners.delete(cb);
      },
      addListener: (cb: () => void) => {
        mediaListeners.add(cb);
      },
      removeListener: (cb: () => void) => {
        mediaListeners.delete(cb);
      },
      dispatchEvent: () => true,
    });
    (dom.window as unknown as { matchMedia: typeof fakeMatchMedia }).matchMedia = fakeMatchMedia;

    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      MutationObserver: dom.window.MutationObserver,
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

  it("reacts to both <html data-motion='reduced-pulse'> mutations and matchMedia changes", async () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root = createRoot(container);

    function Probe() {
      const reduced = useReducedMotion();
      return (
        <div>
          <span data-testid="motion-state">{reduced ? "reduced" : "normal"}</span>
          <StreamText streaming text="Hello streaming world" />
        </div>
      );
    }

    act(() => {
      root.render(<Probe />);
    });

    expect(container.querySelector('[data-testid="motion-state"]')?.textContent).toBe("normal");
    expect(container.querySelector('[data-slot="stream-text"]')?.getAttribute("data-streaming")).toBe("true");

    await act(async () => {
      dom.window.document.documentElement.dataset.motion = "reduced-pulse";
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="motion-state"]')?.textContent).toBe("reduced");
    expect(container.querySelector('[data-slot="stream-text"]')?.getAttribute("data-streaming")).toBe("false");

    await act(async () => {
      delete dom.window.document.documentElement.dataset.motion;
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="motion-state"]')?.textContent).toBe("normal");

    act(() => {
      mediaMatches = true;
      for (const listener of mediaListeners) {
        listener();
      }
    });
    expect(container.querySelector('[data-testid="motion-state"]')?.textContent).toBe("reduced");

    act(() => {
      mediaMatches = false;
      for (const listener of mediaListeners) {
        listener();
      }
    });
    expect(container.querySelector('[data-testid="motion-state"]')?.textContent).toBe("normal");

    act(() => {
      root.unmount();
    });
  });
});
