import { afterEach, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { ColorSwatchPicker, type ColorSwatchOption } from "./color-swatch-picker.tsx";

const OPTIONS: readonly ColorSwatchOption[] = [
  { value: "indigo", label: "Indigo", swatchClassName: "bg-indigo-500" },
  { value: "emerald", label: "Emerald", swatchClassName: "bg-emerald-500" },
  { value: "rose", label: "Rose", swatchClassName: "bg-rose-500" },
];

describe("ColorSwatchPicker", () => {
  let activeDom: JSDOM | null = null;
  let activeRoot: Root | null = null;
  const prevGlobals = new Map<string, PropertyDescriptor | undefined>();

  afterEach(async () => {
    if (activeRoot) {
      await act(async () => {
        activeRoot?.unmount();
        await Promise.resolve();
      });
      activeRoot = null;
    }
    activeDom?.window.close();
    activeDom = null;
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    prevGlobals.clear();
  });

  it("uses radiogroup/radio ARIA semantics and omits expanding ring-offset selection halos", () => {
    const html = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        ariaLabel: "Project color",
        onChange: () => {},
        options: OPTIONS,
        size: "md",
        testId: "swatch-picker",
        value: "emerald",
      }),
    );

    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Project color"');
    expect(html).toContain('data-testid="swatch-picker"');
    expect(html).toContain('data-size="md"');
    expect(html).toContain('role="radio"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('title="Emerald"');
    expect(html).not.toContain("ring-2");
    expect(html).not.toContain("ring-offset-2");
    expect(html).not.toContain("outline-offset-2");
    expect(html).toContain("focus-visible:outline-[var(--border-focus)]");
    // Only the selected swatch renders a centered CheckIcon SVG
    expect((html.match(/<svg\b/g) ?? []).length).toBe(1);
    expect(html).toContain('tabindex="0"');
  });

  it("supports sm size, disabled state, and roving fallback when value is unknown", () => {
    const smHtml = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        disabled: true,
        onChange: () => {},
        options: OPTIONS,
        size: "sm",
        value: "unknown",
      }),
    );

    expect(smHtml).toContain('data-size="sm"');
    expect(smHtml).toContain("size-4");
    expect(smHtml).toContain("gap-1.5");
    expect(smHtml).toContain('aria-disabled="true"');
    expect((smHtml.match(/<svg\b/g) ?? []).length).toBe(0);

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        onChange: () => {},
        options: OPTIONS,
        value: "unknown",
      }),
    );
    expect(fallbackHtml).toContain('tabindex="0"');
  });

  it("supports labeled layout, item test ids, deselect, and pointer-down guards", () => {
    const html = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        allowDeselect: true,
        ariaLabel: "Highlight color",
        itemTestIdPrefix: "swatch-",
        layout: "labeled",
        onChange: () => {},
        onDeselect: () => {},
        options: OPTIONS,
        value: "emerald",
      }),
    );
    expect(html).toContain('data-layout="labeled"');
    expect(html).toContain('data-testid="swatch-emerald"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("Emerald");
    expect(html).toContain("grid-cols-3");

    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    activeDom = dom;
    const entries: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      MouseEvent: dom.window.MouseEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(entries)) {
      prevGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
    const root = createRoot(dom.window.document.getElementById("root")!);
    activeRoot = root;
    let deselected = 0;
    let mouseDownPrevented = false;
    act(() => {
      root.render(
        React.createElement(ColorSwatchPicker, {
          allowDeselect: true,
          onChange: () => {},
          onDeselect: () => {
            deselected += 1;
          },
          onItemMouseDown: (event) => {
            mouseDownPrevented = event.defaultPrevented;
          },
          options: OPTIONS,
          preventFocusOnPointerDown: true,
          value: "emerald",
        }),
      );
    });
    const selected = dom.window.document.querySelector<HTMLButtonElement>(
      '[role="radio"][aria-checked="true"]',
    )!;
    act(() => {
      selected.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      selected.click();
    });
    expect(mouseDownPrevented).toBe(true);
    expect(deselected).toBe(1);
  });

  it("tracks roving tabindex with focusedIndex when keyboard selection is disabled or value is null", () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    activeDom = dom;
    const entries: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      KeyboardEvent: dom.window.KeyboardEvent,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(entries)) {
      prevGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
    const root = createRoot(dom.window.document.getElementById("root")!);
    activeRoot = root;
    const changes: string[] = [];
    act(() => {
      root.render(
        React.createElement(ColorSwatchPicker, {
          onChange: (next: string) => changes.push(next),
          options: OPTIONS,
          selectOnKeyboardNav: false,
          value: "indigo",
        }),
      );
    });
    const getRadios = () =>
      Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    act(() => {
      getRadios()[0]?.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(changes).toEqual([]);
    expect(getRadios()[1]?.tabIndex).toBe(0);
    expect(getRadios()[0]?.tabIndex).toBe(-1);
    act(() => {
      getRadios()[1]?.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(getRadios()[2]?.tabIndex).toBe(0);
    expect(getRadios()[1]?.tabIndex).toBe(-1);

    act(() => {
      root.render(
        React.createElement(ColorSwatchPicker, {
          onChange: (next: string) => changes.push(next),
          options: OPTIONS,
          value: null,
        }),
      );
    });
    act(() => {
      getRadios()[0]?.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(changes.at(-1)).toBe("emerald");
    expect(getRadios()[1]?.tabIndex).toBe(0);
    expect(getRadios()[0]?.tabIndex).toBe(-1);
  });

  it("renders toggle and action selection modes with group semantics", () => {
    const toggleHtml = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        allowDeselect: true,
        onChange: () => {},
        onDeselect: () => {},
        options: OPTIONS,
        selectionMode: "toggle",
        value: "emerald",
      }),
    );
    expect(toggleHtml).toContain('role="group"');
    expect(toggleHtml).toContain('aria-pressed="true"');
    expect(toggleHtml).toContain('aria-pressed="false"');
    expect(toggleHtml).not.toContain('role="radio"');
    expect(toggleHtml).not.toContain("aria-checked");

    const actionHtml = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        onChange: () => {},
        options: OPTIONS,
        selectionMode: "action",
        value: null,
      }),
    );
    expect(actionHtml).toContain('role="group"');
    expect(actionHtml).not.toContain('role="radio"');
    expect(actionHtml).not.toContain("aria-pressed");
    expect(actionHtml).not.toContain("aria-checked");
    expect(actionHtml).toContain('data-color="indigo"');
    expect(actionHtml).toContain('data-slot="color-swatch-item"');
    // C-P2-12: non-radio button modes keep all enabled swatches focusable via Tab.
    expect(toggleHtml).not.toContain('tabindex="-1"');
    expect(actionHtml).not.toContain('tabindex="-1"');

    // C-P2-04: 400-tier light swatches render dark high-contrast checkmarks.
    const lightHtml = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        onChange: () => {},
        options: [{ value: "amber", label: "Amber", swatchClassName: "bg-amber-400" }],
        value: "amber",
      }),
    );
    expect(lightHtml).toContain("text-black/85");
    expect(lightHtml).not.toContain("text-white");

    // Do not misclassify 500-tier light swatches as light just because of dark:bg-*-400.
    const darkVariantHtml = renderToStaticMarkup(
      React.createElement(ColorSwatchPicker, {
        onChange: () => {},
        options: [
          {
            value: "indigo",
            label: "Indigo",
            swatchClassName: "bg-indigo-500 dark:bg-indigo-400",
          },
        ],
        value: "indigo",
      }),
    );
    expect(darkVariantHtml).toContain("text-white");
    expect(darkVariantHtml).not.toContain("text-black/85");
  });

  it("navigates and selects options via Arrow keys, Home, and End", () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    activeDom = dom;
    const entries: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      KeyboardEvent: dom.window.KeyboardEvent,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(entries)) {
      prevGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }

    const root = createRoot(dom.window.document.getElementById("root")!);
    activeRoot = root;
    const changes: string[] = [];

    function Harness() {
      const [val, setVal] = React.useState("indigo");
      return React.createElement(ColorSwatchPicker, {
        ariaLabel: "Color",
        onChange: (next: string) => {
          changes.push(next);
          setVal(next);
        },
        options: OPTIONS,
        value: val,
      });
    }

    act(() => {
      root.render(React.createElement(Harness));
    });

    const getRadios = () =>
      Array.from(dom.window.document.querySelectorAll<HTMLButtonElement>('[role="radio"]'));

    act(() => {
      getRadios()[0]?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(changes.at(-1)).toBe("emerald");
    expect(dom.window.document.activeElement).toBe(getRadios()[1] ?? null);

    act(() => {
      getRadios()[1]?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(changes.at(-1)).toBe("rose");
    expect(dom.window.document.activeElement).toBe(getRadios()[2] ?? null);

    act(() => {
      getRadios()[2]?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(changes.at(-1)).toBe("indigo");
    expect(dom.window.document.activeElement).toBe(getRadios()[0] ?? null);

    act(() => {
      getRadios()[0]?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(changes.at(-1)).toBe("rose");
    act(() => {
      getRadios()[2]?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(changes.at(-1)).toBe("indigo");
  });
});
