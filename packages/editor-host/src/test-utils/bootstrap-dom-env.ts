import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import type { createRoot as CreateRootFn } from "react-dom/client";

const BOOTSTRAP_KEYS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "CompositionEvent",
  "InputEvent",
  "Event",
  "CSS",
] as const;

let pendingRestore: (() => void) | null = null;
let primed = false;

function createCssEscapeShim(): { escape(ident: string): string } {
  return {
    escape(ident: string): string {
      return String(ident).replace(/([^\w-])/g, "\\$1");
    },
  };
}

/**
 * Synchronously tears down the temporary bootstrap DOM if it is still active.
 */
export function flushBootstrapDom(): void {
  const restore = pendingRestore;
  if (!restore) return;
  pendingRestore = null;
  restore();
}

if (!primed && typeof globalThis.document === "undefined") {
  primed = true;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
  });
  const win = dom.window;
  const cssShim = createCssEscapeShim();
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of BOOTSTRAP_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const bindings: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    CompositionEvent: win.Event,
    InputEvent: win.Event,
    Event: win.Event,
    CSS: cssShim,
  };
  for (const [key, value] of Object.entries(bindings)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  pendingRestore = () => {
    const winAsGlobal: unknown = win;
    const isStillOwned = globalThis.window === (winAsGlobal as Window & typeof globalThis);
    try {
      win.close();
    } catch {
      // intentional-fallback: teardown close errors are non-fatal in the test harness.
    }
    if (!isStillOwned) return;
    for (const key of BOOTSTRAP_KEYS) {
      const desc = prevDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  };

  queueMicrotask(() => {
    flushBootstrapDom();
  });
}

// Load CommonJS `react-dom/client` synchronously while temporary JSDOM is active
// so Bun does not evaluate it during ESM linking before `window`/`document` exist.
const req = createRequire(import.meta.url);
const reactDomClient = req("react-dom/client") as { readonly createRoot: typeof CreateRootFn };

export const createRoot: typeof CreateRootFn = reactDomClient.createRoot;
