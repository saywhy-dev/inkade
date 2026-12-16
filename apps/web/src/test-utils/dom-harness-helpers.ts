import type { JSDOM } from "jsdom";

export const REAL_DATE_NOW = Date.now;
export const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;
const REAL_SET_INTERVAL = globalThis.setInterval;
const REAL_CLEAR_INTERVAL = globalThis.clearInterval;

export const WEB_DOM_GLOBAL_KEYS = [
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
  "AbortController",
  "AbortSignal",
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

export type ResizeObserverCtor = new () => {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
};

export class NoopResizeObserver {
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

export interface TrackedTimerController {
  readonly trackedSetTimeout: typeof globalThis.setTimeout;
  readonly trackedClearTimeout: typeof globalThis.clearTimeout;
  readonly trackedSetInterval: typeof globalThis.setInterval;
  readonly trackedClearInterval: typeof globalThis.clearInterval;
  readonly cancelAllPendingTimers: () => void;
}

export function createTrackedTimers(): TrackedTimerController {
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
    if (id !== undefined) activeTimeouts.delete(id);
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
    if (id !== undefined) activeIntervals.delete(id);
    REAL_CLEAR_INTERVAL(id);
  }) as typeof globalThis.clearInterval;

  const cancelAllPendingTimers = (): void => {
    for (const id of activeTimeouts) REAL_CLEAR_TIMEOUT(id);
    activeTimeouts.clear();
    for (const id of activeIntervals) REAL_CLEAR_INTERVAL(id);
    activeIntervals.clear();
  };

  return {
    trackedSetTimeout,
    trackedClearTimeout,
    trackedSetInterval,
    trackedClearInterval,
    cancelAllPendingTimers,
  };
}

export function patchJsdomWindow(
  win: JSDOM["window"],
  ResizeObserverImpl: ResizeObserverCtor,
  timers: TrackedTimerController,
): Record<string, unknown> {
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

  Object.defineProperty(win, "matchMedia", { configurable: true, writable: true, value: matchMediaStub });
  Object.defineProperty(win, "CSS", { configurable: true, writable: true, value: cssShim });

  if (typeof win.Range !== "undefined") {
    if (!win.Range.prototype.getBoundingClientRect) {
      win.Range.prototype.getBoundingClientRect = createZeroDomRect;
    }
    if (!win.Range.prototype.getClientRects) {
      win.Range.prototype.getClientRects = () =>
        ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as DOMRectList;
    }
  }
  if (!win.Element.prototype.getAnimations) win.Element.prototype.getAnimations = () => [];
  if (!win.HTMLElement.prototype.getAnimations) win.HTMLElement.prototype.getAnimations = () => [];
  if (!win.HTMLElement.prototype.scrollIntoView) win.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(win, "ResizeObserver", { configurable: true, writable: true, value: ResizeObserverImpl });

  if (typeof win.HTMLCanvasElement !== "undefined") {
    win.HTMLCanvasElement.prototype.getContext = ((contextId: string) => {
      if (contextId !== "2d") return null;
      let fillStyle = "#000000";
      return {
        get fillStyle() { return fillStyle; },
        set fillStyle(val: string) { fillStyle = val; },
        fillRect: () => {},
        clearRect: () => {},
        measureText: (text: string) => ({ width: text.length * 8 }),
      };
    }) as unknown as typeof win.HTMLCanvasElement.prototype.getContext;
  }

  const raf = (cb: FrameRequestCallback): number =>
    timers.trackedSetTimeout(() => cb(Date.now()), 0) as unknown as number;
  const caf = (id: number): void => {
    timers.trackedClearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  };
  Object.defineProperty(win, "requestAnimationFrame", { configurable: true, writable: true, value: raf });
  Object.defineProperty(win, "cancelAnimationFrame", { configurable: true, writable: true, value: caf });

  return {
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
    ...(typeof win.AbortController === "function" ? { AbortController: win.AbortController } : {}),
    ...(typeof win.AbortSignal === "function" ? { AbortSignal: win.AbortSignal } : {}),
    DOMRect: class MockDomRect {
      x: number;
      y: number;
      width: number;
      height: number;
      top: number;
      left: number;
      right: number;
      bottom: number;
      constructor(x = 0, y = 0, width = 0, height = 0) {
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
        this.top = y;
        this.left = x;
        this.right = x + width;
        this.bottom = y + height;
      }
      static fromRect(rect?: { x?: number; y?: number; width?: number; height?: number }): MockDomRect {
        return new MockDomRect(rect?.x ?? 0, rect?.y ?? 0, rect?.width ?? 0, rect?.height ?? 0);
      }
      toJSON() {
        return { x: this.x, y: this.y, width: this.width, height: this.height, top: this.top, left: this.left, right: this.right, bottom: this.bottom };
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
}
