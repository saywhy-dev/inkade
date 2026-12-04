import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { ViewErrorBoundary } from "./ViewErrorBoundary.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) prev[k] = (globalThis as Record<string, unknown>)[k];
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    dom,
    cleanup: () => {
      for (const k of keys) (globalThis as Record<string, unknown>)[k] = prev[k];
      dom.window.close();
    },
  };
}

describe("ViewErrorBoundary", () => {
  it("isolates view crashes without unmounting sibling sidebar and auto-resets on pathname change", () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const prevError = console.error;
    console.error = () => {};

    try {
      let setPath!: (next: string) => void;

      function ThrowingRoute(): React.ReactElement {
        throw new Error("Boom route crash");
      }

      function ShellProbe() {
        const [pathname, setPathname] = useState("/broken");
        const [draft, setDraft] = useState("keep-unsaved-shell-state");
        setPath = setPathname;

        return (
          <div>
            <aside data-testid="sidebar-shell" onClick={() => setDraft("still-alive")}>
              {draft}
            </aside>
            <ViewErrorBoundary onGoToday={() => setPathname("/daily")} resetKey={pathname}>
              {pathname === "/broken" ? (
                <ThrowingRoute />
              ) : (
                <main data-testid="healthy-route">Route:{pathname}</main>
              )}
            </ViewErrorBoundary>
          </div>
        );
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <ShellProbe />
          </InkadeI18nProvider>,
        );
      });

      expect(container.querySelector('[data-testid="sidebar-shell"]')?.textContent).toBe(
        "keep-unsaved-shell-state",
      );
      expect(
        container.querySelector('[data-testid="view-error-boundary-fallback"]')?.textContent,
      ).toContain("Boom route crash");

      // Changing pathname automatically resets error state
      act(() => {
        setPath("/daily");
      });

      expect(container.querySelector('[data-testid="view-error-boundary-fallback"]')).toBeNull();
      expect(container.querySelector('[data-testid="healthy-route"]')?.textContent).toBe(
        "Route:/daily",
      );
      expect(container.querySelector('[data-testid="sidebar-shell"]')?.textContent).toBe(
        "keep-unsaved-shell-state",
      );
    } finally {
      console.error = prevError;
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });
});
