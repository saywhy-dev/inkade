import { initInkadeI18n } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import { JSDOM } from "jsdom";
import { createRoot, flushBootstrapDom } from "./bootstrap-dom.ts";
import {
  createTrackedTimers,
  EDITOR_HOST_DOM_GLOBAL_KEYS,
  NoopResizeObserver,
  patchJsdomWindow,
  type ResizeObserverCtor,
} from "./dom-harness-helpers.ts";

export { createRoot };

export interface EditorHostDomHarness {
  readonly dom: JSDOM;
  readonly window: JSDOM["window"];
  readonly document: Document;
  readonly container: HTMLDivElement;
  reset(): HTMLDivElement;
  cleanup(): void;
}

function resolveRootContainer(win: JSDOM["window"]): HTMLDivElement {
  const existing = win.document.getElementById("root");
  if (existing) return existing as HTMLDivElement;
  const created = win.document.createElement("div");
  created.id = "root";
  win.document.body.appendChild(created);
  return created;
}

/**
 * Installs an isolated JSDOM environment for `packages/editor-host` tests with zero SDK or
 * QueryClient dependency: ProseMirror/Base UI runtime stubs, tracked timers/rAF, and clean
 * restoration of every global + i18n + toast state on `cleanup()`.
 */
export function installEditorHostDomHarness(options?: {
  readonly url?: string | undefined;
  readonly locale?: "zh-CN" | "en-US" | undefined;
  readonly pretendToBeVisual?: boolean | undefined;
  readonly resizeObserver?: ResizeObserverCtor | undefined;
}): EditorHostDomHarness {
  flushBootstrapDom();

  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of EDITOR_HOST_DOM_GLOBAL_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const origDateNow = Date.now;
  const origToastAdd = toastManager.add;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const timers = createTrackedTimers();
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: options?.url ?? "http://localhost/",
    ...(options?.pretendToBeVisual ? { pretendToBeVisual: true } : {}),
  });
  const win = dom.window;
  const assignments = patchJsdomWindow(win, options?.resizeObserver ?? NoopResizeObserver, timers);

  globalThis.setTimeout = timers.trackedSetTimeout;
  globalThis.clearTimeout = timers.trackedClearTimeout;
  globalThis.setInterval = timers.trackedSetInterval;
  globalThis.clearInterval = timers.trackedClearInterval;

  for (const [key, value] of Object.entries(assignments)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }

  initInkadeI18n(options?.locale ?? "zh-CN");

  let container = resolveRootContainer(win);
  let cleaned = false;
  return {
    dom,
    window: win,
    document: win.document,
    get container(): HTMLDivElement {
      return container;
    },
    reset(): HTMLDivElement {
      timers.cancelAllPendingTimers();
      win.document.body.innerHTML = "<div id='root'></div>";
      win.localStorage.clear();
      win.sessionStorage.clear();
      Date.now = origDateNow;
      toastManager.add = origToastAdd;
      container = resolveRootContainer(win);
      return container;
    },
    cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      timers.cancelAllPendingTimers();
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
        // intentional-fallback: closing an already-closed JSDOM window is non-fatal.
      }
      for (const key of EDITOR_HOST_DOM_GLOBAL_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

