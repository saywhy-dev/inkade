import { initInkadeI18n } from "@inkade/i18n";
import { toastManager } from "@inkade/ui";
import { JSDOM } from "jsdom";
import { resetPreferencesStoreForTests } from "../features/shell/preferences-store.test-support.ts";
import { createRoot, flushBootstrapDom } from "./bootstrap-dom.ts";
import {
  createTrackedTimers,
  NoopResizeObserver,
  patchJsdomWindow,
  REAL_DATE_NOW,
  REAL_SET_TIMEOUT,
  WEB_DOM_GLOBAL_KEYS,
  type ResizeObserverCtor,
} from "./dom-harness-helpers.ts";

export { createRoot };

export interface WebDomHarness {
  readonly dom: JSDOM;
  readonly window: JSDOM["window"];
  readonly document: Document;
  readonly container: HTMLDivElement;
  reset(): HTMLDivElement;
  cleanup(): void;
}

/**
 * Installs an isolated JSDOM environment for `apps/web` component & hook tests,
 * including ProseMirror, Base UI, minimal 2D Canvas stubs (for GraphPage CSS color probes),
 * tracked timer/rAF cancellation, and full global + `initInkadeI18n` + `toastManager` +
 * `Date.now` + process-global preferences store restoration on `install()`/`reset()`/`cleanup()`.
 */
export function installWebDomHarness(options?: {
  readonly url?: string | undefined;
  readonly locale?: "zh-CN" | "en-US" | undefined;
  readonly pretendToBeVisual?: boolean | undefined;
  readonly resizeObserver?: ResizeObserverCtor | undefined;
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
  resetPreferencesStoreForTests();
  win.localStorage.clear();
  win.sessionStorage.clear();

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
      timers.cancelAllPendingTimers();
      resetPreferencesStoreForTests();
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
      timers.cancelAllPendingTimers();
      resetPreferencesStoreForTests();
      try {
        win.localStorage.clear();
        win.sessionStorage.clear();
      } catch {
        // ignore
      }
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
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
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
