import { createRequire } from "node:module";
import { resolve } from "node:path";
import type React from "react";
import { act } from "react";

export interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: Element) => MinimalRoot;

export interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: Document;
  readonly HTMLInputElement: typeof HTMLInputElement;
  readonly HTMLTextAreaElement: typeof HTMLTextAreaElement;
  readonly Event: typeof Event;
  close(): void;
}

interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../../packages/ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };

/**
 * `react-dom` probes `document`/`Event` support once at module evaluation time
 * (`canUseDOM` + `isInputEventSupported`). Requiring it while the jsdom globals are installed
 * keeps its ChangeEvent plugin on the real `input` event path; requiring it earlier (before
 * `installMobileJsdomSession`) silently degrades every typing interaction to the legacy
 * `attachEvent` polyfill, so `changeText` never reaches `onChangeText`.
 */
let createRootImpl: CreateRootFn | null = null;
function resolveCreateRoot(): CreateRootFn {
  if (!createRootImpl) {
    createRootImpl = (
      uiRequire(["react-dom", "client"].join("/")) as { readonly createRoot: CreateRootFn }
    ).createRoot;
  }
  return createRootImpl;
}

export function createRoot(container: Element): MinimalRoot {
  return resolveCreateRoot()(container);
}

const DOM_GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

export interface MountedJsdomSession {
  readonly win: JsdomWindowLike;
  readonly container: HTMLElement;
  restore(): void;
}

export function installMobileJsdomSession(): MountedJsdomSession {
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBAL_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://mock.inkade.test/",
  });
  const win = dom.window;
  const rafTimers = new Map<number, ReturnType<typeof setTimeout>>();
  let nextRafId = 1;
  const raf = (cb: (ts: number) => void): number => {
    const id = nextRafId++;
    const handle = setTimeout(() => {
      rafTimers.delete(id);
      cb(Date.now());
    }, 0);
    rafTimers.set(id, handle);
    return id;
  };
  const cancelRaf = (id: number): void => {
    const handle = rafTimers.get(id);
    if (handle !== undefined) {
      clearTimeout(handle);
      rafTimers.delete(id);
    }
  };
  for (const key of DOM_GLOBAL_KEYS) {
    let value: unknown = win[key];
    if (key === "window") value = win;
    else if (key === "requestAnimationFrame") value = raf;
    else if (key === "cancelAnimationFrame") value = cancelRaf;
    else if (key === "IS_REACT_ACT_ENVIRONMENT") value = true;
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const container = win.document.getElementById("root") as HTMLElement;
  return {
    win,
    container,
    restore() {
      for (const handle of rafTimers.values()) clearTimeout(handle);
      rafTimers.clear();
      win.close();
      for (const key of DOM_GLOBAL_KEYS) {
        const desc = savedDescriptors.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

function matchesText(value: string, matcher: string | RegExp): boolean {
  if (typeof matcher === "string") return value.includes(matcher);
  return matcher.test(value);
}

function findElementsByText(root: HTMLElement, matcher: string | RegExp): HTMLElement[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>("*"));
  const matched: HTMLElement[] = [];
  for (const el of all) {
    const text = (el.textContent ?? "").trim();
    if (!text || !matchesText(text, matcher)) continue;
    const childMatches = Array.from(el.children).some((child) =>
      matchesText((child.textContent ?? "").trim(), matcher),
    );
    if (!childMatches) matched.push(el);
  }
  return matched;
}

function setReactInputValue(
  win: JsdomWindowLike,
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const proto =
    input.tagName === "TEXTAREA" ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, "value") as
    | { readonly set?: ((this: unknown, next: string) => void) | undefined }
    | undefined;
  if (typeof desc?.set === "function") {
    Reflect.apply(desc.set, input, [value]);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

export async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
  });
}

export function createScreenQueryHelpers(container: HTMLElement, win: JsdomWindowLike) {
  const queryByTestId = (testId: string): HTMLElement | null =>
    container.querySelector(`[data-testid="${testId}"]`);

  const getByTestId = (testId: string): HTMLElement => {
    const found = queryByTestId(testId);
    if (!found) throw new Error(`Unable to find element with testID="${testId}"`);
    return found;
  };

  const getAllByTestId = (testId: string): readonly HTMLElement[] =>
    Array.from(container.querySelectorAll(`[data-testid="${testId}"]`));

  const queryByText = (matcher: string | RegExp): HTMLElement | null =>
    findElementsByText(container, matcher)[0] ?? null;

  const getByText = (matcher: string | RegExp): HTMLElement => {
    const found = queryByText(matcher);
    if (!found) throw new Error(`Unable to find element matching text: ${String(matcher)}`);
    return found;
  };

  const getAllByText = (matcher: string | RegExp): readonly HTMLElement[] =>
    findElementsByText(container, matcher);

  const getByPlaceholder = (matcher: string | RegExp): HTMLInputElement | HTMLTextAreaElement => {
    const inputs = Array.from(
      container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
    );
    const found = inputs.find((el) => matchesText(el.placeholder ?? "", matcher));
    if (!found) throw new Error(`Unable to find input matching placeholder: ${String(matcher)}`);
    return found;
  };

  const getByAriaLabel = (matcher: string | RegExp): HTMLElement => {
    const els = Array.from(container.querySelectorAll<HTMLElement>("[aria-label]"));
    const found = els.find((el) => matchesText(el.getAttribute("aria-label") ?? "", matcher));
    if (!found) throw new Error(`Unable to find element matching aria-label: ${String(matcher)}`);
    return found;
  };

  const press = async (element: Element): Promise<void> => {
    await act(async () => {
      element.dispatchEvent(new win.Event("click", { bubbles: true, cancelable: true }));
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
  };

  const longPress = async (element: Element): Promise<void> => {
    await act(async () => {
      element.dispatchEvent(new win.Event("dblclick", { bubbles: true, cancelable: true }));
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
  };

  const changeText = async (
    element: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ): Promise<void> => {
    await act(async () => {
      setReactInputValue(win, element, value);
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
  };

  const toggleSwitch = async (element: HTMLInputElement): Promise<void> => {
    await act(async () => {
      element.click();
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });
  };

  return {
    getByTestId,
    queryByTestId,
    getAllByTestId,
    getByText,
    queryByText,
    getAllByText,
    getByPlaceholder,
    getByAriaLabel,
    press,
    longPress,
    changeText,
    toggleSwitch,
  };
}
