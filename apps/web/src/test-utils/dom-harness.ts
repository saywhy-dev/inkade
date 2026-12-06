import { createRoot, flushBootstrapDom } from "./bootstrap-dom.ts";
import { initInkadeI18n } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import { JSDOM } from "jsdom";

export { createRoot };

const REAL_DATE_NOW = Date.now;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;
const REAL_SET_INTERVAL = globalThis.setInterval;
const REAL_CLEAR_INTERVAL = globalThis.clearInterval;

const WEB_DOM_GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLAnchorElement",
  "HTMLIFrameElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLCanvasElement",
  "SVGElement",
  "Range",
  "Selection",
  "DocumentFragment",
  "DOMParser",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "InputEvent",
  "CompositionEvent",
  "FocusEvent",
  "CustomEvent",
  "Event",
  "MessageEvent",
  "StorageEvent",
  "MutationObserver",
  "ResizeObserver",
  "DOMRect",
  "CSS",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

export interface WebDomHarness {
  readonly dom: JSDOM;
  readonly window: JSDOM["window"];
  readonly document: Document;
  readonly container: HTMLDivElement;
  reset(): HTMLDivElement;
  cleanup(): void;
}

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function createZeroDomRect(): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 0,
    right: 0,
    width: 0,
    height: 0,
    toJSON() {
      return {};
    },
  };
}

function createCssEscapeShim(): { escape(ident: string): string } {
  return {
    escape(ident: string): string {
      return String(ident).replace(/([^\w-])/g, "\\$1");
    },
  };
}

/**
 * Installs an isolated JSDOM environment for `apps/web` component & hook tests,
 * including ProseMirror, Base UI, minimal 2D Canvas stubs (for GraphPage CSS color probes),
 * tracked timer/rAF cancellation, and full global + `initInkadeI18n` + `toastManager` +
 * `Date.now` restoration on `cleanup()`.
 */
export function installWebDomHarness(options?: {
  readonly url?: string | undefined;
  readonly locale?: "zh-CN" | "en-US" | undefined;
  readonly pretendToBeVisual?: boolean | undefined;
  readonly resizeObserver?:
    | (new () => {
        observe(target: Element): void;
        unobserve(target: Element): void;
        disconnect(): void;
      })
    | undefined;
}): WebDomHarness {
  flushBootstrapDom();

  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of WEB_DOM_GLOBAL_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const origDateNow = Date.now;
  const origToastAdd = toastManager.add;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
  const activeIntervals = new Set<ReturnType<typeof setInterval>>();

  const trackedSetTimeout = ((
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ): ReturnType<typeof setTimeout> => {
    const id = REAL_SET_TIMEOUT(
      (...cbArgs: unknown[]) => {
        activeTimeouts.delete(id);
        if (typeof handler === "function") {
          (handler as (...fnArgs: unknown[]) => void)(...cbArgs);
        }
      },
      timeout,
      ...args,
    );
    activeTimeouts.add(id);
    return id;
  }) as unknown as typeof globalThis.setTimeout;

  const trackedClearTimeout = ((id: ReturnType<typeof setTimeout> | undefined): void => {
    if (id !== undefined) {
      activeTimeouts.delete(id);
    }
    REAL_CLEAR_TIMEOUT(id);
  }) as typeof globalThis.clearTimeout;

  const trackedSetInterval = ((
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ): ReturnType<typeof setInterval> => {
    const id = REAL_SET_INTERVAL(handler as (...a: unknown[]) => void, timeout, ...args);
    activeIntervals.add(id);
    return id;
  }) as unknown as typeof globalThis.setInterval;

  const trackedClearInterval = ((id: ReturnType<typeof setInterval> | undefined): void => {
    if (id !== undefined) {
      activeIntervals.delete(id);
    }
    REAL_CLEAR_INTERVAL(id);
  }) as typeof globalThis.clearInterval;

  const cancelAllPendingTimers = (): void => {
    for (const id of activeTimeouts) {
      REAL_CLEAR_TIMEOUT(id);
    }
    activeTimeouts.clear();
    for (const id of activeIntervals) {
      REAL_CLEAR_INTERVAL(id);
    }
    activeIntervals.clear();
  };

  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: options?.url ?? "http://localhost/",
    ...(options?.pretendToBeVisual ? { pretendToBeVisual: true } : {}),
  });
  const win = dom.window;
  const ResizeObserverImpl = options?.resizeObserver ?? NoopResizeObserver;
  const cssShim = createCssEscapeShim();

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
  Object.defineProperty(win, "CSS", {
    configurable: true,
    writable: true,
    value: cssShim,
  });

  if (typeof win.Range !== "undefined") {
    if (!win.Range.prototype.getBoundingClientRect) {
      win.Range.prototype.getBoundingClientRect = createZeroDomRect;
    }
    if (!win.Range.prototype.getClientRects) {
      win.Range.prototype.getClientRects = () =>
        ({
          length: 0,
          item: () => null,
          [Symbol.iterator]: function* () {},
        }) as DOMRectList;
    }
  }
  if (!win.Element.prototype.getAnimations) {
    win.Element.prototype.getAnimations = () => [];
  }
  if (!win.HTMLElement.prototype.getAnimations) {
    win.HTMLElement.prototype.getAnimations = () => [];
  }
  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }
  Object.defineProperty(win, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: ResizeObserverImpl,
  });
  // Minimal deterministic 2D context stub for GraphPage `normalizeCssColor`
  if (typeof win.HTMLCanvasElement !== "undefined") {
    win.HTMLCanvasElement.prototype.getContext = ((contextId: string) => {
      if (contextId !== "2d") return null;
      let fillStyle = "#000000";
      return {
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(val: string) {
          fillStyle = val;
        },
        fillRect: () => {},
        clearRect: () => {},
        measureText: (text: string) => ({ width: text.length * 8 }),
      };
    }) as unknown as typeof win.HTMLCanvasElement.prototype.getContext;
  }

  const raf = (cb: FrameRequestCallback): number =>
    trackedSetTimeout(() => cb(Date.now()), 0) as unknown as number;
  const caf = (id: number): void => {
    trackedClearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  };
  Object.defineProperty(win, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: raf,
  });
  Object.defineProperty(win, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: caf,
  });

  globalThis.setTimeout = trackedSetTimeout;
  globalThis.clearTimeout = trackedClearTimeout;
  globalThis.setInterval = trackedSetInterval;
  globalThis.clearInterval = trackedClearInterval;

  const assignments: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    location: win.location,
    history: win.history,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLAnchorElement: win.HTMLAnchorElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLCanvasElement: win.HTMLCanvasElement,
    SVGElement: win.SVGElement,
    Range: win.Range,
    Selection: win.Selection,
    DocumentFragment: win.DocumentFragment,
    DOMParser: win.DOMParser,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.MouseEvent,
    InputEvent: win.Event,
    CompositionEvent: win.Event,
    FocusEvent: win.FocusEvent,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    MessageEvent: win.MessageEvent,
    StorageEvent: win.StorageEvent,
    MutationObserver: win.MutationObserver,
    ResizeObserver: ResizeObserverImpl,
    DOMRect: class MockDomRect {
      x = 0;
      y = 0;
      width = 0;
      height = 0;
      top = 0;
      left = 0;
      right = 0;
      bottom = 0;
      toJSON() {
        return {};
      }
    },
    CSS: cssShim,
    getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: matchMediaStub,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  };

  for (const [key, value] of Object.entries(assignments)) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }

  initInkadeI18n(options?.locale ?? "zh-CN");

  let container = win.document.getElementById("root") as HTMLDivElement | null;
  if (!container) {
    container = win.document.createElement("div");
    container.id = "root";
    win.document.body.appendChild(container);
  }

  let cleaned = false;
  return {
    dom,
    window: win,
    document: win.document,
    get container(): HTMLDivElement {
      return container!;
    },
    reset(): HTMLDivElement {
      cancelAllPendingTimers();
      win.document.body.innerHTML = "<div id='root'></div>";
      win.localStorage.clear();
      win.sessionStorage.clear();
      Date.now = origDateNow;
      toastManager.add = origToastAdd;
      container = win.document.getElementById("root") as HTMLDivElement;
      return container;
    },
    cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      cancelAllPendingTimers();
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
      Date.now = origDateNow;
      toastManager.add = origToastAdd;
      initInkadeI18n("zh-CN");
      try {
        dom.window.close();
      } catch {
        // ignore
      }
      for (const key of WEB_DOM_GLOBAL_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
    },
  };
}

/**
 * Deterministic async condition waiter replacing 15ms polling loops in web tests.
 */
export async function waitForCondition<T>(
  predicate: () => T | Promise<T>,
  options: {
    readonly timeoutMs?: number | undefined;
    readonly intervalMs?: number | undefined;
    readonly label?: string | undefined;
  } = {},
): Promise<NonNullable<T>> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const intervalMs = options.intervalMs ?? 5;
  const deadline = REAL_DATE_NOW() + timeoutMs;
  while (REAL_DATE_NOW() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => REAL_SET_TIMEOUT(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${options.label ?? "condition"}`);
}
