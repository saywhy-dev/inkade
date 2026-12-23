import { afterEach, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInkadeClient, type InkadeClient } from "../client.ts";
import {
  InkadeSdkProvider,
  useInkadeClient,
  useInkadeSseDefaults,
  useOptionalInkadeSdkContext,
  type InkadeSdkSseDefaults,
} from "./index.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomElementLike {
  remove(): void;
}
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): JsdomElementLike;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

afterEach(async () => {
  if (activeDom) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedDescriptors.clear();
  }
});

describe("@inkade/sdk/react InkadeSdkProvider", () => {
  test("provides client and sseDefaults, returns null outside provider for optional hook, and clears QueryClient on identity change", () => {
    const dom = installDom();
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const root = createRoot(container);

    const queryClient = new QueryClient();
    const clientA = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", token: "tok_a" });
    const clientB = createInkadeClient({ baseUrl: "http://127.0.0.1:4311", token: "tok_b" });
    const observed: {
      client: InkadeClient | null;
      sseDefaults: InkadeSdkSseDefaults | undefined;
      optionalPresent: boolean;
    } = { client: null, sseDefaults: undefined, optionalPresent: false };

    function OutsideReader(): null {
      observed.optionalPresent = useOptionalInkadeSdkContext() !== null;
      return null;
    }
    function InsideReader(): null {
      observed.client = useInkadeClient();
      observed.sseDefaults = useInkadeSseDefaults();
      observed.optionalPresent = useOptionalInkadeSdkContext() !== null;
      return null;
    }

    try {
      act(() => {
        root.render(<OutsideReader />);
      });
      expect(observed.optionalPresent).toBe(false);

      queryClient.setQueryData(["probe"], "cached-value");
      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={clientA} sseConfig={{ enabled: false }}>
              <InsideReader />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
      });
      expect(observed.client).toBe(clientA);
      expect(observed.sseDefaults).toEqual({ enabled: false });
      expect(observed.optionalPresent).toBe(true);
      expect(queryClient.getQueryData(["probe"])).toBe("cached-value");

      act(() => {
        root.render(
          <QueryClientProvider client={queryClient}>
            <InkadeSdkProvider client={clientB}>
              <InsideReader />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
      });
      expect(observed.client).toBe(clientB);
      expect(queryClient.getQueryData(["probe"])).toBeUndefined();
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
      queryClient.clear();
    }
  });
});
