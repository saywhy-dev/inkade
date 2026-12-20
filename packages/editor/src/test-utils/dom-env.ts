import { mock } from "bun:test";
import { ignoreExpectedError } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import * as React from "react";

let baseUiIsoPatched = false;

function parentDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : ".";
}

/**
 * `@base-ui/utils/useIsoLayoutEffect` snapshots `typeof document !== "undefined"` once at module
 * load time. If an SSR test (`renderToStaticMarkup`) runs earlier in the same Bun process before
 * JSDOM is installed, `useIsoLayoutEffect` gets stuck as a no-op and Base UI portals/dialogs fail
 * to mount in subsequent DOM tests. Patching the resolved module(s) to check `typeof document` at
 * call time preserves SSR no-op safety while allowing in-process DOM tests without child processes.
 */
function ensureDynamicBaseUiIsoLayoutEffect(): void {
  if (baseUiIsoPatched || typeof Bun === "undefined" || typeof Bun.resolveSync !== "function") {
    return;
  }
  baseUiIsoPatched = true;
  const dynamicIsoLayoutEffect: typeof React.useLayoutEffect = (effect, deps) => {
    if (typeof document !== "undefined") {
      // eslint-disable-next-line react-hooks/rules-of-hooks -- mirrors @base-ui/utils/useIsoLayoutEffect runtime gate
      return React.useLayoutEffect(effect, deps);
    }
    return undefined;
  };
  const resolvedPaths = new Set<string>();
  const uiSpec = "@inkade/ui";
  const ctrlSpec = "@ctrl-ui/react";
  const baseUiSpec = "@base-ui/react";
  const isoSpec = "@base-ui/utils/useIsoLayoutEffect";

  const tryResolveIsoFrom = (fromDir: string): void => {
    try {
      const baseUiEntry = Bun.resolveSync(baseUiSpec, fromDir);
      const isoEntry = Bun.resolveSync(isoSpec, parentDir(baseUiEntry));
      resolvedPaths.add(isoEntry);
    } catch (err) {
      ignoreExpectedError(err, "not_found");
    }
  };

  try {
    const uiEntry = Bun.resolveSync(uiSpec, import.meta.dir);
    const uiDir = parentDir(uiEntry);
    tryResolveIsoFrom(uiDir);
    try {
      const ctrlEntry = Bun.resolveSync(ctrlSpec, uiDir);
      tryResolveIsoFrom(parentDir(ctrlEntry));
    } catch (err) {
      ignoreExpectedError(err, "not_found");
    }
  } catch (err) {
    ignoreExpectedError(err, "not_found");
  }

  for (const isoPath of resolvedPaths) {
    void mock.module(isoPath, () => ({ useIsoLayoutEffect: dynamicIsoLayoutEffect }));
  }
}

const DOM_GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Node",
  "NodeFilter",
  "Text",
  "File",
  "Element",
  "HTMLElement",
  "HTMLIFrameElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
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
  "MutationObserver",
  "ResizeObserver",
  "DOMRect",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "localStorage",
  "sessionStorage",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

export interface EditorDomEnv {
  readonly dom: JSDOM;
  readonly window: JSDOM["window"];
  readonly document: Document;
  readonly container: HTMLDivElement;
  resetBody(): HTMLDivElement;
  cleanup(): void;
}

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class MockDomRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;

  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
    this.left = x;
    this.top = y;
    this.right = x + width;
    this.bottom = y + height;
  }

  toJSON(): Record<string, number> {
    return {
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      top: this.top,
      right: this.right,
      bottom: this.bottom,
      left: this.left,
    };
  }
}

function createDefaultDomRect(): DOMRect {
  return new MockDomRect(0, 0, 100, 20);
}

function createDefaultDomRectList(): DOMRectList {
  const rect = createDefaultDomRect();
  return Object.assign([rect], {
    item: (index: number) => (index === 0 ? rect : null),
  });
}

/**
 * Drains queued MessageChannel/setImmediate/0ms macrotasks (such as React 19's scheduler
 * `performWorkUntilDeadline`) before tearing down JSDOM globals so no dangling callback
 * executes after `globalThis.window` is deleted.
 */
export async function flushEditorTasks(): Promise<void> {
  await new Promise<void>((resolve) => {
    if (typeof MessageChannel !== "undefined") {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(null);
    } else {
      setTimeout(resolve, 0);
    }
  });
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/**
 * Polls a predicate until truthy or timeout. Replaces fixed `setTimeout(r, N)` sleeps in editor tests.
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
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${options.label ?? "condition"}`);
}

/**
 * Installs an isolated JSDOM environment with ProseMirror/TipTap/React 19 polyfills
 * (`Range.getBoundingClientRect`, `ResizeObserver`, `matchMedia`, `rAF`, `IS_REACT_ACT_ENVIRONMENT`)
 * and guarantees full `globalThis` + i18n locale restoration on `cleanup()`.
 */
export function installEditorDomEnv(options?: {
  readonly url?: string | undefined;
  readonly html?: string | undefined;
  readonly locale?: "zh-CN" | "en-US" | undefined;
}): EditorDomEnv {
  ensureDynamicBaseUiIsoLayoutEffect();
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBAL_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const dom = new JSDOM(
    options?.html ?? "<!doctype html><html><body><div id='root'></div></body></html>",
    { url: options?.url ?? "http://localhost/", pretendToBeVisual: true },
  );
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
  Object.defineProperty(win, "DOMRect", {
    configurable: true,
    writable: true,
    value: MockDomRect,
  });

  if (typeof win.Range !== "undefined") {
    win.Range.prototype.getBoundingClientRect = createDefaultDomRect;
    win.Range.prototype.getClientRects = createDefaultDomRectList;
  }
  win.HTMLElement.prototype.getBoundingClientRect = createDefaultDomRect;
  win.HTMLElement.prototype.getClientRects = createDefaultDomRectList;
  if (!win.HTMLElement.prototype.getAnimations) {
    win.HTMLElement.prototype.getAnimations = () => [];
  }
  if (!win.Element.prototype.scrollIntoView) {
    win.Element.prototype.scrollIntoView = () => {};
  }
  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }

  let nextRafId = 1;
  const pendingRafTimers = new Map<number, ReturnType<typeof setTimeout>>();
  const raf = (cb: FrameRequestCallback): number => {
    const id = nextRafId;
    nextRafId += 1;
    const timer = setTimeout(() => {
      pendingRafTimers.delete(id);
      cb(Date.now());
    }, 0);
    pendingRafTimers.set(id, timer);
    return id;
  };
  const caf = (id: number): void => {
    const timer = pendingRafTimers.get(id);
    if (timer !== undefined) {
      pendingRafTimers.delete(id);
      clearTimeout(timer);
    }
  };

  const assignments: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    NodeFilter: win.NodeFilter,
    Text: win.Text,
    File: win.File,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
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
    MutationObserver: win.MutationObserver,
    ResizeObserver: NoopResizeObserver,
    DOMRect: MockDomRect,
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

  if (options?.locale) {
    initInkadeI18n(options.locale);
  }

  let activeContainer: HTMLDivElement;
  const existingRoot = win.document.getElementById("root") as HTMLDivElement | null;
  if (existingRoot) {
    activeContainer = existingRoot;
  } else {
    activeContainer = win.document.createElement("div");
    activeContainer.id = "root";
    win.document.body.appendChild(activeContainer);
  }

  let cleaned = false;
  return {
    dom,
    window: win,
    document: win.document,
    get container(): HTMLDivElement {
      return activeContainer;
    },
    resetBody(): HTMLDivElement {
      win.document.body.innerHTML = "<div id='root'></div>";
      win.localStorage.clear();
      win.sessionStorage.clear();
      const nextRoot = win.document.getElementById("root") as HTMLDivElement | null;
      if (nextRoot) {
        activeContainer = nextRoot;
      } else {
        activeContainer = win.document.createElement("div");
        activeContainer.id = "root";
        win.document.body.appendChild(activeContainer);
      }
      return activeContainer;
    },
    cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      for (const timer of pendingRafTimers.values()) {
        clearTimeout(timer);
      }
      pendingRafTimers.clear();
      try {
        dom.window.close();
      } catch (err) {
        ignoreExpectedError(err, "cleanup_best_effort");
      }
      for (const key of DOM_GLOBAL_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
      initInkadeI18n("zh-CN");
    },
  };
}
