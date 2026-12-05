import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { ViewErrorBoundary } from "./shell/ViewErrorBoundary.tsx";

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
  const win = dom.window;
  const matchMediaStub = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  Object.defineProperty(win, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMediaStub,
  });
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "KeyboardEvent",
    "MouseEvent",
    "Event",
    "MutationObserver",
    "matchMedia",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) {
    prev[k] = (globalThis as Record<string, unknown>)[k];
  }
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    Event: win.Event,
    MutationObserver: win.MutationObserver,
    matchMedia: matchMediaStub,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    getComputedStyle: win.getComputedStyle.bind(win),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    dom,
    cleanup: () => {
      for (const k of keys) {
        (globalThis as Record<string, unknown>)[k] = prev[k];
      }
      dom.window.close();
    },
  };
}

describe("ViewErrorBoundary searchStr reset & fatal SSE indicator", () => {
  it("resets ViewErrorBoundary when query string changes on the same pathname", () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    const prevError = console.error;
    console.error = () => {};

    try {
      let setSearch!: (next: string) => void;

      function QueryCrashProbe({ search }: { readonly search: string }) {
        if (search === "?docId=broken") {
          throw new Error("Broken query doc");
        }
        return <div data-testid="recovered-query">OK:{search}</div>;
      }

      function Harness() {
        const [searchStr, setSearchStr] = useState("?docId=broken");
        setSearch = setSearchStr;
        const pathname = "/library";
        return (
          <ViewErrorBoundary resetKey={`${pathname}${searchStr}`}>
            <QueryCrashProbe search={searchStr} />
          </ViewErrorBoundary>
        );
      }

      act(() => {
        root.render(
          <InkadeI18nProvider>
            <Harness />
          </InkadeI18nProvider>,
        );
      });

      expect(
        container.querySelector('[data-testid="view-error-boundary-fallback"]')?.textContent,
      ).toContain("Broken query doc");

      act(() => {
        setSearch("?docId=healthy");
      });

      expect(container.querySelector('[data-testid="view-error-boundary-fallback"]')).toBeNull();
      expect(container.querySelector('[data-testid="recovered-query"]')?.textContent).toBe(
        "OK:?docId=healthy",
      );
    } finally {
      console.error = prevError;
      act(() => {
        root.unmount();
      });
      cleanup();
    }
  });

  it("renders destructive non-pulsing indicator for fatal realtimeState in MobileViewSwitcherSheet", () => {
    const webPkgDir = resolve(import.meta.dir, "../..");
    const script = `
      import { JSDOM } from "jsdom";
      const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/" });
      const matchMediaStub = (q) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false });
      Object.defineProperty(dom.window, "matchMedia", { configurable: true, writable: true, value: matchMediaStub });
      Object.assign(globalThis, {
        window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
        Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
        MutationObserver: dom.window.MutationObserver, getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
        matchMedia: matchMediaStub,
        requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
        IS_REACT_ACT_ENVIRONMENT: true,
      });
      const React = await import("react");
      const { act } = React;
      const { createRoot } = await import("react-dom/client");
      const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
      const { initInkadeI18n, InkadeI18nProvider } = await import("@inkade/i18n");
      const { createInkadeClient } = await import("@inkade/sdk");
      const { InkadeSdkProvider } = await import("@inkade/sdk/react");
      initInkadeI18n("en-US");
      const { MobileViewSwitcherSheet } = await import("./src/components/top-header/MobileViewSwitcherSheet.tsx");
      const client = createInkadeClient({ baseUrl: "http://127.0.0.1:0", fetch: () => Promise.resolve(new Response("{}", { status: 200 })) });
      const queryClient = new QueryClient();
      const root = createRoot(dom.window.document.getElementById("root"));
      await act(async () => {
        root.render(React.createElement(InkadeI18nProvider, null,
          React.createElement(QueryClientProvider, { client: queryClient },
            React.createElement(InkadeSdkProvider, { client },
              React.createElement(MobileViewSwitcherSheet, {
                open: true,
                pathname: "/daily",
                isSettingsRoute: false,
                hideQuickCapture: false,
                realtimeState: "fatal",
                realtimeStatusText: "Live sync disconnected (auth failed)",
                exceptionsCount: 0,
                recentBatchesCount: 0,
                activeAgentTools: [],
                onOpenChange: () => {},
                onOpenQuickCapture: () => {},
              })
            )
          )
        ));
      });
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      const sheet = dom.window.document.body.querySelector('[data-testid="mobile-view-switcher-sheet"]');
      if (!sheet) throw new Error("Missing MobileViewSwitcherSheet portal");
      if (!sheet.textContent?.includes("Live sync disconnected (auth failed)")) throw new Error("Missing fatal status text");
      const dot = sheet.querySelector("span.bg-destructive");
      if (!dot) throw new Error("Missing bg-destructive dot");
      if (dot.className.includes("animate-pulse")) throw new Error("Fatal dot must not animate-pulse");
      if (dot.getAttribute("data-motion-essential") !== null) throw new Error("Fatal dot must not have data-motion-essential");
      await act(async () => { root.unmount(); });
      console.log("FATAL_SHEET_OK");
    `;
    const res = Bun.spawnSync(["bun", "-e", script], {
      cwd: webPkgDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout.toString()).toContain("FATAL_SHEET_OK");
  });
});
