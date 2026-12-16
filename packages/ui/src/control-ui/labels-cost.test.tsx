import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { initInkadeI18n, inkadeI18n } from "@inkade/i18n";
import type { Root } from "react-dom/client";

const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
let dom: JSDOM;
let createRoot: (container: HTMLElement) => Root;
let React: typeof import("react");
let act: typeof import("react").act;
let translateCalls = 0;

function countTranslations(): () => void {
  translateCalls = 0;
  const spy = spyOn(inkadeI18n, "t").mockImplementation(((key: string) => {
    translateCalls += 1;
    return String(key);
  }) as never);
  return () => spy.mockRestore();
}

function makeContainer(): HTMLElement {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  return container;
}

beforeAll(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const globals: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    SVGElement: dom.window.SVGElement,
    MutationObserver: dom.window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const req = createRequire(import.meta.url);
  React = req("react") as typeof import("react");
  act = (req("react") as typeof import("react")).act;
  createRoot = (req("react-dom/client") as { readonly createRoot: typeof createRoot }).createRoot;
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
  for (const [key, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  dom.window.close();
});

describe("Control UI label cost", () => {
  it("translates the 18 labels once per language instead of once per render", async () => {
    const { useControlUiLabels } = await import("./labels.ts");
    const container = makeContainer();
    const root = createRoot(container);
    const seen: unknown[] = [];
    const restore = countTranslations();

    function Probe({ tick }: { tick: number }): ReturnType<typeof React.createElement> {
      const labels = useControlUiLabels();
      seen.push(labels);
      return React.createElement("span", { "data-testid": "probe" }, `${tick}:${labels.loading}`);
    }

    try {
      act(() => {
        root.render(React.createElement(Probe, { tick: 1 }));
      });
      expect(translateCalls).toBe(18);

      act(() => {
        root.render(React.createElement(Probe, { tick: 2 }));
      });
      act(() => {
        root.render(React.createElement(Probe, { tick: 3 }));
      });
      // Memoised: re-rendering the consumer adds zero translations and reuses the same object.
      expect(translateCalls).toBe(18);
      expect(seen[1]).toBe(seen[0]);
      expect(seen[2]).toBe(seen[0]);
      expect(container.textContent).toBe("3:controlUi.loading");
    } finally {
      restore();
      act(() => {
        root.unmount();
      });
    }
  });

  it("translates a single key for the Spinner adapter", async () => {
    const { Spinner } = await import("./adapters/inkade-spinner.tsx");
    const container = makeContainer();
    const root = createRoot(container);
    const restore = countTranslations();

    try {
      act(() => {
        root.render(React.createElement(Spinner));
      });
      expect(translateCalls).toBe(1);

      act(() => {
        root.render(React.createElement(Spinner, { label: "Custom" }));
      });
      // An explicit label skips translation entirely.
      expect(translateCalls).toBe(1);
    } finally {
      restore();
      act(() => {
        root.unmount();
      });
    }
  });

  it("translates a single key for every Control UI adapter that needs one label", async () => {
    const { Spinner } = await import("./adapters/inkade-spinner.tsx");
    const container = makeContainer();
    const root = createRoot(container);
    const restore = countTranslations();
    try {
      act(() => {
        root.render(
          React.createElement(
            "div",
            null,
            React.createElement(Spinner),
            React.createElement(Spinner),
            React.createElement(Spinner),
          ),
        );
      });
      // Three loading spinners must not cost 3 × 18 translations.
      expect(translateCalls).toBe(3);
    } finally {
      restore();
      act(() => {
        root.unmount();
      });
    }
  });
});
