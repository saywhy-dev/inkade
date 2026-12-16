import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { SketchStrokeRuntime } from "./sketch-stroke-runtime.tsx";

const IMAGE_PROPERTY = "--sketch-outline-image";

let dom: JSDOM;
let root: Root | null = null;
let computedStyleTargets: Element[] = [];
const previousGlobals = new Map<string, PropertyDescriptor | undefined>();

class StubResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function mountRuntime(container: HTMLElement): void {
  const req = createRequire(import.meta.url);
  const { createRoot } = req("react-dom/client") as {
    readonly createRoot: (el: HTMLElement) => Root;
  };
  // `createRoot` clears its container, so the runtime gets its own empty mount point and the
  // fixture stays untouched in `document.body`.
  const mountPoint = container.ownerDocument.createElement("div");
  mountPoint.id = "sketch-runtime-root";
  container.appendChild(mountPoint);
  root = createRoot(mountPoint);
  act(() => {
    root?.render(React.createElement(SketchStrokeRuntime));
  });
}

function unmountRuntime(): void {
  if (!root) return;
  act(() => {
    root?.unmount();
  });
  root = null;
}

async function waitForFrame(callback: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (callback()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function countPaintsOf(target: Element): number {
  return computedStyleTargets.filter((element) => element === target).length;
}

beforeAll(() => {
  dom = new JSDOM("<!doctype html><html><body></body></html>", {
    pretendToBeVisual: true,
    url: "http://localhost/",
  });
  const win = dom.window;
  // jsdom has no layout engine, so give every element a paintable 40x40 box.
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 40,
  });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get: () => 40,
  });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLButtonElement: win.HTMLButtonElement,
    MutationObserver: win.MutationObserver,
    ResizeObserver: StubResizeObserver,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
    getComputedStyle: (element: Element) => {
      computedStyleTargets.push(element);
      return win.getComputedStyle(element);
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
});

afterAll(() => {
  for (const [key, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
  dom.window.close();
});

beforeEach(() => {
  unmountRuntime();
  computedStyleTargets = [];
  dom.window.document.body.innerHTML = "";
});

function buildFixture(): {
  button: HTMLButtonElement;
  peerButton: HTMLButtonElement;
  outside: HTMLElement;
  host: HTMLElement;
} {
  const document = dom.window.document;
  const host = document.createElement("div");
  host.id = "runtime-host";
  const sketchRoot = document.createElement("div");
  sketchRoot.setAttribute("data-skin", "sketch");
  const makeButton = (): HTMLButtonElement => {
    const button = document.createElement("button");
    button.setAttribute("data-control-family", "button");
    button.setAttribute("data-slot", "root");
    button.style.border = "1px solid rgb(0, 0, 0)";
    return button;
  };
  const button = makeButton();
  const peerButton = makeButton();
  sketchRoot.append(button, peerButton);
  const outside = document.createElement("div");
  outside.id = "outside-sketch";
  outside.textContent = "unrelated";
  host.append(sketchRoot, outside);
  document.body.appendChild(host);
  mountRuntime(document.body);
  return { button, peerButton, outside, host };
}

describe("SketchStrokeRuntime scoped repaint", () => {
  it("paints sketch controls and ignores mutations outside the sketch skin subtree", async () => {
    const { button, outside } = buildFixture();
    await waitForFrame(() => button.style.getPropertyValue(IMAGE_PROPERTY) !== "", "initial outline paint");
    expect(button.style.getPropertyValue(IMAGE_PROPERTY)).toContain("data:image/svg+xml");

    const paintedBefore = countPaintsOf(button);
    expect(paintedBefore).toBeGreaterThan(0);

    // The old runtime observed `document.documentElement`, so any DOM mutation anywhere (a
    // streaming message, an unrelated list row) re-ran the full control sweep.
    outside.textContent = "unrelated change";
    outside.appendChild(dom.window.document.createElement("span"));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(countPaintsOf(button)).toBe(paintedBefore);
  });

  it("repaints on paint-affecting attributes but never re-arms itself from its own style writes", async () => {
    const { button, peerButton } = buildFixture();
    await waitForFrame(() => button.style.getPropertyValue(IMAGE_PROPERTY) !== "", "initial outline paint");

    const paintedAfterFirstPass = countPaintsOf(button);
    // Let any queued mutation batches (including the runtime's own style writes) settle.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(countPaintsOf(button)).toBe(paintedAfterFirstPass);

    // Attributes outside the paint filter must not trigger any recompute.
    button.setAttribute("aria-pressed", "true");
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(countPaintsOf(button)).toBe(paintedAfterFirstPass);

    // A real paint-affecting attribute change recomputes that control only: the sibling control in
    // the same sketch root is untouched (the old runtime re-queried and re-read every control).
    const peerPaintsBefore = countPaintsOf(peerButton);
    button.classList.add("is-active");
    await waitForFrame(() => countPaintsOf(button) > paintedAfterFirstPass, "class-driven repaint");
    expect(countPaintsOf(peerButton)).toBe(peerPaintsBefore);

    // ...and the resulting style writes must not schedule another pass.
    const paintedAfterClassChange = countPaintsOf(button);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(countPaintsOf(button)).toBe(paintedAfterClassChange);
  });

  it("skips the SVG image rebuild when a paint-affecting mutation leaves the paint signature unchanged", async () => {
    const { button, peerButton } = buildFixture();
    await waitForFrame(() => button.style.getPropertyValue(IMAGE_PROPERTY) !== "", "initial outline paint");
    const paintedImage = button.style.getPropertyValue(IMAGE_PROPERTY);

    const writes: string[] = [];
    const originalSetProperty = button.style.setProperty.bind(button.style);
    button.style.setProperty = (property: string, value: string, priority?: string) => {
      if (property === IMAGE_PROPERTY) writes.push(value);
      originalSetProperty(property, value, priority);
    };

    const peerPaintsBefore = countPaintsOf(peerButton);
    // Same geometry, same border paint: the class change restyles nothing the outline depends on.
    button.classList.add("density-cozy");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(writes).toEqual([]);
    expect(countPaintsOf(peerButton)).toBe(peerPaintsBefore);
    expect(button.style.getPropertyValue(IMAGE_PROPERTY)).toBe(paintedImage);
  });

  it("restores the original inline style when the element stops matching the outline recipe", async () => {
    const { button } = buildFixture();
    await waitForFrame(() => button.style.getPropertyValue(IMAGE_PROPERTY) !== "", "initial outline paint");

    // Removing the uniform border makes `readOutlinePaint` return null for every remaining mutation.
    button.style.border = "none";
    await waitForFrame(
      () => button.style.getPropertyValue(IMAGE_PROPERTY) === "",
      "outline restore after border removal",
    );
  });
});
