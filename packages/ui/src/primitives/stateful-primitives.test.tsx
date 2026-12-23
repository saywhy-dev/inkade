import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { createRequire } from "node:module";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import * as React from "react";
import { act, useState } from "react";
import type { createRoot as CreateRootFn, Root } from "react-dom/client";

const req = createRequire(import.meta.url);
let createRootImpl: typeof CreateRootFn | null = null;

function getCreateRoot(): typeof CreateRootFn {
  if (!createRootImpl) {
    // Load CJS react-dom/client only after JSDOM globals exist so ChangeEventPlugin detects `oninput`.
    const mod = req("react-dom/client") as { readonly createRoot: typeof CreateRootFn };
    createRootImpl = mod.createRoot;
  }
  return createRootImpl;
}

let baseUiIsoPatched = false;

function parentDir(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return idx > 0 ? filePath.slice(0, idx) : ".";
}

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
  const tryResolveFrom = (dir: string) => {
    try {
      const baseUiEntry = Bun.resolveSync("@base-ui/react", dir);
      resolvedPaths.add(Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", parentDir(baseUiEntry)));
    } catch {
      // ignore
    }
  };
  tryResolveFrom(import.meta.dir);
  try {
    const ctrlEntry = Bun.resolveSync("@ctrl-ui/react", import.meta.dir);
    tryResolveFrom(parentDir(ctrlEntry));
  } catch {
    // ignore
  }
  for (const isoPath of resolvedPaths) {
    void mock.module(isoPath, () => ({ useIsoLayoutEffect: dynamicIsoLayoutEffect }));
  }
}

const GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "SVGElement",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "Event",
  "FocusEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
let activeDom: JSDOM | null = null;
let activeRoot: Root | null = null;
let rafCallbacks = new Map<number, FrameRequestCallback>();
let nextRafId = 1;

function stepRaf(timestampMs: number): void {
  const pending = [...rafCallbacks.entries()];
  rafCallbacks.clear();
  for (const [, cb] of pending) {
    cb(timestampMs);
  }
}

function setNativeInputValue(input: HTMLInputElement, nextValue: string): void {
  const win = input.ownerDocument.defaultView ?? window;
  const descriptor = Object.getOwnPropertyDescriptor(
    win.HTMLInputElement.prototype,
    "value",
  );
  descriptor?.set?.call(input, nextValue);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

describe("@inkade/ui stateful primitives & composites DOM behavior", () => {
  beforeEach(() => {
    ensureDynamicBaseUiIsoLayoutEffect();
    rafCallbacks = new Map();
    nextRafId = 1;
    prevDescriptors = new Map();
    for (const key of GLOBAL_KEYS) {
      prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
      pretendToBeVisual: true,
    });
    activeDom = dom;
    const win = dom.window;
    if (!win.HTMLElement.prototype.getAnimations) {
      win.HTMLElement.prototype.getAnimations = () => [];
    }
    if (!win.HTMLElement.prototype.setPointerCapture) {
      win.HTMLElement.prototype.setPointerCapture = () => {};
    }
    if (!win.HTMLElement.prototype.releasePointerCapture) {
      win.HTMLElement.prototype.releasePointerCapture = () => {};
    }
    if (!win.HTMLElement.prototype.hasPointerCapture) {
      win.HTMLElement.prototype.hasPointerCapture = () => false;
    }

    const globals: Record<string, unknown> = {
      window: win,
      document: win.document,
      navigator: win.navigator,
      Node: win.Node,
      Element: win.Element,
      HTMLElement: win.HTMLElement,
      HTMLButtonElement: win.HTMLButtonElement,
      HTMLInputElement: win.HTMLInputElement,
      SVGElement: win.SVGElement,
      KeyboardEvent: win.KeyboardEvent,
      MouseEvent: win.MouseEvent,
      PointerEvent: win.MouseEvent,
      Event: win.Event,
      FocusEvent: win.FocusEvent,
      MutationObserver: win.MutationObserver,
      ResizeObserver: NoopResizeObserver,
      getComputedStyle: win.getComputedStyle.bind(win),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafCallbacks.delete(id);
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    };

    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
    initInkadeI18n("en-US");
  });

  afterEach(async () => {
    if (activeRoot) {
      await act(async () => {
        await Promise.resolve();
        activeRoot!.unmount();
        await Promise.resolve();
      });
      activeRoot = null;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    rafCallbacks.clear();
    activeDom?.window.close();
    activeDom = null;
    for (const key of GLOBAL_KEYS) {
      const desc = prevDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
    initInkadeI18n("zh-CN");
  });

  it("HoldConfirmButton confirms after full hold, cancels on early release, and ignores input when disabled", async () => {
    const { HoldConfirmButton } = await import("./hold-confirm-button.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let confirmed = 0;
    let canceled = 0;

    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <HoldConfirmButton
            holdDurationMs={500}
            onCancel={() => {
              canceled += 1;
            }}
            onConfirm={() => {
              confirmed += 1;
            }}
          >
            Purge Trash
          </HoldConfirmButton>
        </InkadeI18nProvider>,
      );
    });

    const btn = document.querySelector<HTMLButtonElement>('[data-slot="hold-confirm-button"]')!;
    expect(btn).not.toBeNull();

    // 1. Early release after 250ms triggers onCancel and never onConfirm
    act(() => {
      btn.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    expect(btn.getAttribute("data-holding")).toBe("true");
    act(() => {
      stepRaf(1000);
      stepRaf(1250);
    });
    act(() => {
      btn.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
    });
    expect(confirmed).toBe(0);
    expect(canceled).toBe(1);
    expect(btn.getAttribute("data-holding")).toBeNull();

    // Drain progress back to 0
    act(() => {
      stepRaf(1300);
      stepRaf(2000);
    });

    // 2. Full hold >= 500ms triggers onConfirm once
    act(() => {
      btn.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    act(() => {
      stepRaf(3000);
      stepRaf(3550);
    });
    expect(confirmed).toBe(1);
    expect(btn.getAttribute("data-holding")).toBeNull();

    // 3. Disabled button never enters holding state or confirms
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <HoldConfirmButton
            disabled
            holdDurationMs={500}
            onConfirm={() => {
              confirmed += 1;
            }}
          >
            Purge Trash
          </HoldConfirmButton>
        </InkadeI18nProvider>,
      );
    });
    act(() => {
      btn.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      btn.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      stepRaf(4000);
      stepRaf(5000);
    });
    expect(confirmed).toBe(1);
  });

  it("ResizeHandle steps on arrow keys and triggers onReset on double-click", async () => {
    const { ResizeHandle } = await import("./resize-handle.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    const deltas: number[] = [];
    let resets = 0;

    act(() => {
      root.render(
        <div>
          <ResizeHandle
            ariaLabel="Vertical Split"
            onReset={() => {
              resets += 1;
            }}
            onResizeDelta={(d) => deltas.push(d)}
            orientation="vertical"
          />
          <ResizeHandle
            ariaLabel="Horizontal Split"
            onResizeDelta={(d) => deltas.push(d)}
            orientation="horizontal"
          />
        </div>,
      );
    });

    const [vertical, horizontal] = Array.from(
      document.querySelectorAll<HTMLElement>('[role="separator"]'),
    );
    expect(vertical).toBeDefined();
    expect(horizontal).toBeDefined();

    act(() => {
      vertical!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
      vertical!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowLeft" }));
      horizontal!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" }));
      horizontal!.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
      vertical!.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    });

    expect(deltas).toEqual([8, -8, 8, -8]);
    expect(resets).toBe(1);

    // Pointer hover updates the cursor-following sheen offset relative to handle center; focus re-centers it.
    vertical!.getBoundingClientRect = () => ({
      top: 100,
      height: 400,
      left: 0,
      width: 1,
      bottom: 500,
      right: 1,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    });
    act(() => {
      vertical!.dispatchEvent(new window.MouseEvent("pointermove", { bubbles: true, clientY: 240 }));
    });
    expect(vertical!.style.getPropertyValue("--inkade-resize-offset")).toBe("-60px");
    act(() => {
      vertical!.focus();
    });
    expect(vertical!.style.getPropertyValue("--inkade-resize-offset")).toBe("");
  });

  it("ScrubInput clamps keyboard steps (including Shift x10) and direct input values", async () => {
    const { ScrubInput } = await import("./scrub-input.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    const values: number[] = [];
    function Wrapper() {
      const [val, setVal] = useState(50);
      return (
        <ScrubInput
          label="W"
          max={100}
          min={10}
          onChange={(next) => {
            values.push(next);
            setVal(next);
          }}
          step={2}
          value={val}
        />
      );
    }

    act(() => {
      root.render(<Wrapper />);
    });

    const slider = document.querySelector<HTMLElement>('[role="slider"]')!;
    const input = document.querySelector<HTMLInputElement>("input")!;

    act(() => {
      slider.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }));
    });
    expect(values.at(-1)).toBe(52);

    act(() => {
      slider.dispatchEvent(
        new window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight", shiftKey: true }),
      );
    });
    expect(values.at(-1)).toBe(72);

    act(() => {
      setNativeInputValue(input, "2");
    });
    expect(input.value).toBe("2");
    act(() => {
      setNativeInputValue(input, "20");
    });
    expect(input.value).toBe("20");
    act(() => {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(values.at(-1)).toBe(20);

    act(() => {
      input.focus();
      setNativeInputValue(input, "999");
      input.blur();
    });
    expect(values.at(-1)).toBe(100);

    act(() => {
      setNativeInputValue(input, "-5");
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(values.at(-1)).toBe(10);

    // Negative values type cleanly when min allows negatives
    function NegativeWrapper() {
      const [val, setVal] = useState(0);
      return (
        <ScrubInput
          label="X"
          max={20}
          min={-20}
          onChange={(next) => {
            values.push(next);
            setVal(next);
          }}
          step={1}
          value={val}
        />
      );
    }
    act(() => {
      root.render(<NegativeWrapper />);
    });
    const negInput = document.querySelector<HTMLInputElement>("input")!;
    act(() => {
      setNativeInputValue(negInput, "-");
    });
    expect(negInput.value).toBe("-");
    act(() => {
      setNativeInputValue(negInput, "-5");
      negInput.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(values.at(-1)).toBe(-5);
  });

  it("TagChipsInput commits on Enter/comma, deduplicates case-insensitively, and pops last tag on Backspace", async () => {
    const { TagChipsInput } = await import("../composites/TagChipsInput.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let latestTags: string[] = ["alpha"];
    function Wrapper() {
      const [tags, setTags] = useState<string[]>(["alpha"]);
      return (
        <InkadeI18nProvider locale="en-US">
          <TagChipsInput
            onChange={(next) => {
              latestTags = next;
              setTags(next);
            }}
            placeholder="Add tag"
            tags={tags}
          />
        </InkadeI18nProvider>
      );
    }

    act(() => {
      root.render(<Wrapper />);
    });

    const input = document.querySelector<HTMLInputElement>("input")!;

    // Enter commits stripped `#beta`
    act(() => {
      setNativeInputValue(input, "#beta");
    });
    act(() => {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(latestTags).toEqual(["alpha", "beta"]);

    // Comma splits multiple tokens and deduplicates existing tags case-insensitively
    act(() => {
      setNativeInputValue(input, "ALPHA, gamma, Gamma,");
    });
    expect(latestTags).toEqual(["alpha", "beta", "gamma"]);

    // Backspace on empty input removes last tag
    act(() => {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Backspace" }));
    });
    expect(latestTags).toEqual(["alpha", "beta"]);
  });

  it("ConfirmActionDialog renders when open, invokes onConfirm, and locks confirm button while pending", async () => {
    const { ConfirmActionDialog } = await import("../composites/ConfirmActionDialog.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let confirms = 0;
    const openChanges: boolean[] = [];

    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <ConfirmActionDialog
            confirmLabel="Delete Forever"
            description="This action cannot be undone."
            destructive
            onConfirm={() => {
              confirms += 1;
            }}
            onOpenChange={(next) => openChanges.push(next)}
            open={true}
            pending={false}
            testId="confirm-dialog"
            title="Confirm Delete"
          />
        </InkadeI18nProvider>,
      );
    });

    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Confirm Delete");
    expect(dialog?.textContent).toContain("This action cannot be undone.");

    const confirmBtn = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("Delete Forever"),
    )!;
    expect(confirmBtn).toBeDefined();
    expect(confirmBtn.disabled).toBe(false);

    act(() => {
      confirmBtn.click();
    });
    expect(confirms).toBe(1);

    // pending={true} disables confirm + cancel and locks dialog dismissal
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <ConfirmActionDialog
            confirmLabel="Delete Forever"
            destructive
            onConfirm={() => {
              confirms += 1;
            }}
            onOpenChange={(next) => openChanges.push(next)}
            open={true}
            pending={true}
            testId="confirm-dialog"
            title="Confirm Delete"
          />
        </InkadeI18nProvider>,
      );
    });

    const lockedBtn = Array.from(
      document.querySelector('[data-testid="confirm-dialog"]')!.querySelectorAll<HTMLButtonElement>(
        "button",
      ),
    ).find((b) => b.textContent?.includes("Delete Forever"))!;
    expect(lockedBtn.disabled).toBe(true);
    act(() => {
      lockedBtn.click();
    });
    expect(confirms).toBe(1);
    const cancelBtn = Array.from(
      document.querySelector('[data-testid="confirm-dialog"]')!.querySelectorAll<HTMLButtonElement>(
        "button",
      ),
    ).find((b) => b.textContent?.includes("Cancel"))!;
    expect(cancelBtn.disabled).toBe(true);
    act(() => {
      cancelBtn.click();
      document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(openChanges).not.toContain(false);
    expect(document.querySelector('[data-testid="confirm-dialog"]')).not.toBeNull();
  });

  it("ConfirmActionDialog gates high-risk confirmation behind an exact confirmTextMatch", async () => {
    const { ConfirmActionDialog } = await import("../composites/ConfirmActionDialog.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let confirms = 0;
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <ConfirmActionDialog
            confirmLabel="Delete workspace"
            confirmTextMatch="Studio A"
            destructive
            onConfirm={() => {
              confirms += 1;
            }}
            onOpenChange={() => {}}
            open={true}
            testId="typed-confirm"
            title="Delete workspace?"
          />
        </InkadeI18nProvider>,
      );
    });

    const dialog = document.querySelector('[data-testid="typed-confirm"]')!;
    const getConfirmButton = (): HTMLButtonElement =>
      Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
        b.textContent?.includes("Delete workspace"),
      )!;
    const typedInput = dialog.querySelector<HTMLInputElement>(
      '[data-testid="typed-confirm-confirm-text"]',
    )!;
    expect(typedInput.closest('[data-slot="body"]')).not.toBeNull();
    const typedLabel = dialog.querySelector<HTMLLabelElement>("label");
    expect(typedLabel?.getAttribute("for")).toBe(typedInput.id);

    expect(dialog.textContent).toContain("Type Studio A to confirm");
    expect(getConfirmButton().disabled).toBe(true);

    act(() => {
      setNativeInputValue(typedInput, "Studio");
    });
    expect(getConfirmButton().disabled).toBe(true);
    act(() => {
      getConfirmButton().click();
    });
    expect(confirms).toBe(0);

    act(() => {
      setNativeInputValue(typedInput, "Studio A");
    });
    expect(getConfirmButton().disabled).toBe(false);
    act(() => {
      getConfirmButton().click();
    });
    expect(confirms).toBe(1);

    // Even without testId, label htmlFor matches input id via useId()
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <ConfirmActionDialog
            confirmLabel="Delete workspace"
            confirmTextMatch="Studio B"
            destructive
            onConfirm={() => {}}
            onOpenChange={() => {}}
            open={true}
            title="Delete workspace?"
          />
        </InkadeI18nProvider>,
      );
    });
    const autoLabel = document.querySelector<HTMLLabelElement>('[data-slot="body"] label');
    const autoInput = document.querySelector<HTMLInputElement>('[data-slot="body"] input');
    expect(autoLabel?.htmlFor.length).toBeGreaterThan(0);
    expect(autoLabel?.htmlFor).toBe(autoInput?.id);
  });

  it("ConfirmActionDialog trims leading/trailing whitespace in confirmTextMatch", async () => {
    const { ConfirmActionDialog } = await import("../composites/ConfirmActionDialog.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let confirms = 0;
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <ConfirmActionDialog
            confirmLabel="Delete"
            confirmTextMatch="  Studio A  "
            destructive
            onConfirm={() => {
              confirms += 1;
            }}
            onOpenChange={() => {}}
            open={true}
            testId="trimmed-confirm"
            title="Delete workspace?"
          />
        </InkadeI18nProvider>,
      );
    });

    const dialog = document.querySelector('[data-testid="trimmed-confirm"]')!;
    expect(dialog.textContent).toContain("Type Studio A to confirm");
    const typedInput = dialog.querySelector<HTMLInputElement>(
      '[data-testid="trimmed-confirm-confirm-text"]',
    )!;
    const confirmButton = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent?.includes("Delete"),
    )!;
    act(() => {
      setNativeInputValue(typedInput, "  Studio A");
    });
    expect(confirmButton.disabled).toBe(false);
    act(() => {
      confirmButton.click();
    });
    expect(confirms).toBe(1);
  });

  it("SelectPopoverList handles built-in ArrowUp/ArrowDown/Enter navigation, skips disabled rows, scrolls active option into view, and sets createOption role='option'", async () => {
    const { SelectPopoverList } = await import("../composites/SelectPopoverList.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    const selectedValues: string[] = [];
    const scrolledValues: string[] = [];
    const options = [
      { value: "alpha", label: "Alpha", testId: "opt-alpha" },
      { value: "beta", label: "Beta (disabled)", disabled: true, testId: "opt-beta" },
      { value: "gamma", label: "Gamma", testId: "opt-gamma" },
    ];

    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <SelectPopoverList
            createOption={{ label: "Create item", onSelect: () => {}, testId: "opt-create" }}
            onSelect={(opt) => selectedValues.push(opt.value)}
            options={options}
            scrollable={false}
            tabIndex={0}
            testId="navigable-select-list"
          />
        </InkadeI18nProvider>,
      );
    });

    const listbox = document.querySelector<HTMLDivElement>('[data-testid="navigable-select-list"]')!;
    const optionButtons = listbox.querySelectorAll<HTMLElement>('[data-slot="select-popover-option"]');
    for (const btn of optionButtons) {
      btn.scrollIntoView = (arg?: boolean | ScrollIntoViewOptions) => {
        expect(arg).toEqual({ block: "nearest" });
        scrolledValues.push(btn.getAttribute("data-testid") ?? "");
      };
    }

    const createBtn = document.querySelector<HTMLButtonElement>('[data-testid="opt-create"]')!;
    expect(createBtn.getAttribute("role")).toBe("option");
    expect(createBtn.getAttribute("aria-selected")).toBe("false");

    // ArrowDown -> alpha (0), ArrowDown -> skips disabled beta (1) and lands on gamma (2)
    act(() => {
      listbox.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    act(() => {
      listbox.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    act(() => {
      listbox.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    expect(selectedValues).toEqual(["gamma"]);
    expect(scrolledValues).toEqual(["opt-alpha", "opt-gamma"]);

    // ArrowUp from gamma wraps/steps skipping disabled beta -> alpha
    act(() => {
      listbox.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    });
    act(() => {
      listbox.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(selectedValues).toEqual(["gamma", "alpha"]);
  });

  it("SelectPopoverList selects the Tab-focused option on Enter even after hover set another activeIndex", async () => {
    const { SelectPopoverList } = await import("../composites/SelectPopoverList.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;
    const selected: string[] = [];
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <SelectPopoverList
            onSelect={(opt) => selected.push(opt.value)}
            options={[
              { value: "alpha", label: "Alpha", testId: "focus-opt-alpha" },
              { value: "beta", label: "Beta", testId: "focus-opt-beta" },
              { value: "gamma", label: "Gamma", testId: "focus-opt-gamma" },
            ]}
            scrollable={false}
            tabIndex={0}
            testId="focus-select-list"
          />
        </InkadeI18nProvider>,
      );
    });
    const alpha = document.querySelector<HTMLButtonElement>('[data-testid="focus-opt-alpha"]')!;
    const beta = document.querySelector<HTMLButtonElement>('[data-testid="focus-opt-beta"]')!;
    act(() => {
      alpha.dispatchEvent(new window.MouseEvent("mouseenter", { bubbles: true }));
    });
    act(() => {
      beta.focus();
      beta.dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(selected).toEqual(["beta"]);
  });

  it("TagChipsInput guards IME composition, navigates suggestions via ArrowDown+Enter, and flushes pending tags", async () => {
    const { TagChipsInput } = await import("../composites/TagChipsInput.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let latestTags: string[] = [];
    const handleRef: { current: { flushPending: () => string[]; focus: () => void } | null } = {
      current: null,
    };
    function Wrapper() {
      const [tags, setTags] = useState<string[]>([]);
      return (
        <InkadeI18nProvider locale="en-US">
          <TagChipsInput
            onChange={(next) => {
              latestTags = next;
              setTags(next);
            }}
            ref={handleRef}
            suggestions={[
              { tag: "#research", count: 12 },
              { tag: "reading", count: 4 },
            ]}
            tags={tags}
          />
        </InkadeI18nProvider>
      );
    }

    act(() => {
      root.render(<Wrapper />);
    });

    const input = document.querySelector<HTMLInputElement>("input")!;
    act(() => {
      input.focus();
    });

    // Simulate IME composition: Enter while composing must NOT commit partial text
    act(() => {
      setNativeInputValue(input, "zhongwen");
    });
    act(() => {
      input.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          bubbles: true,
          key: "Enter",
          isComposing: true,
          keyCode: 229,
        }),
      );
    });
    expect(latestTags).toEqual([]);
    act(() => {
      setNativeInputValue(input, "re");
    });

    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.textContent).not.toContain("##research");
    expect(document.body.textContent).toContain("#research");
    // Keyboard suggestion pick: ArrowDown highlights first suggestion, Enter selects "research"
    const downEvent = new window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "ArrowDown",
    });
    act(() => {
      input.dispatchEvent(downEvent);
    });
    expect(downEvent.defaultPrevented).toBe(true);
    expect(input.outerHTML).toContain("-opt-0");
    act(() => {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(latestTags).toEqual(["research"]);

    // Uncommitted draft is synchronously flushed before Cmd+Enter submit
    act(() => {
      setNativeInputValue(input, "pending-tag");
    });
    let flushed: string[] = [];
    act(() => {
      flushed = handleRef.current!.flushPending();
    });
    expect(flushed).toEqual(["research", "pending-tag"]);
    expect(latestTags).toEqual(["research", "pending-tag"]);

    // Blur defers draft commit past mousedown->blur->mouseup so clicking a submit button below never layout-shifts mid-click
    act(() => {
      input.focus();
      setNativeInputValue(input, "deferred-blur-tag");
    });
    act(() => {
      input.blur();
    });
    expect(latestTags).toEqual(["research", "pending-tag"]);
    // Calling flushPending() right after blur (e.g. button onClick) commits synchronously
    act(() => {
      flushed = handleRef.current!.flushPending();
    });
    expect(flushed).toEqual(["research", "pending-tag", "deferred-blur-tag"]);
    expect(latestTags).toEqual(["research", "pending-tag", "deferred-blur-tag"]);
  });

  it("TagChipsInput splits /[,，\\n\\s]+/ and # prefixes, portals suggestions via InkadePortal, and keeps focus when moving into overlay", async () => {
    const { TagChipsInput } = await import("../composites/TagChipsInput.tsx");
    const { InkadePaperScopeProvider, isInsideInkadeOverlay } = await import("../lib/overlay.ts");
    const { createInkadeSkin } = await import("../control-ui/skin.tsx");
    const { IconPackProvider, loadIconPack } = await import("../icons/packs.tsx");
    const { SkinProvider } = await import("@ctrl-ui/react/skin-provider");
    await loadIconPack("lucide");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let latestTags: string[] = [];
    function Wrapper() {
      const [tags, setTags] = useState<string[]>([]);
      return (
        <InkadeI18nProvider locale="en-US">
          <IconPackProvider packId="lucide">
            <SkinProvider skin={createInkadeSkin({ id: "linear" })}>
              <InkadePaperScopeProvider>
                <TagChipsInput
                  onChange={(next) => {
                    latestTags = next;
                    setTags(next);
                  }}
                  suggestions={[{ tag: "design" }, { tag: "backlog", count: 3 }]}
                  tags={tags}
                />
              </InkadePaperScopeProvider>
            </SkinProvider>
          </IconPackProvider>
        </InkadeI18nProvider>
      );
    }

    act(() => {
      root.render(<Wrapper />);
    });

    const input = document.querySelector<HTMLInputElement>("input")!;
    act(() => {
      input.focus();
    });

    // Suggestions portal outside the component root into document.body with full skin scope
    const rootContainer = document.getElementById("root")!;
    expect(rootContainer.querySelector('[role="listbox"]')).toBeNull();
    const portaledListbox = document.body.querySelector('[role="listbox"]');
    expect(portaledListbox).not.toBeNull();
    const portalSurface = portaledListbox?.closest<HTMLElement>('[data-inkade-portal="true"]');
    expect(portalSurface?.getAttribute("data-skin")).toBe("linear");
    expect(portalSurface?.getAttribute("data-fixed-light")).toBeNull();
    expect(portalSurface?.getAttribute("data-icon-pack")).toBe("lucide");
    expect(portalSurface?.getAttribute("data-inkade-ui-overlay")).toBe("true");
    expect(portalSurface?.classList.contains("inkade-paper-sepia")).toBe(true);

    // Moving focus (relatedTarget) into the portaled listbox passes isInsideInkadeOverlay without closing
    const optionEl = portaledListbox?.querySelector<HTMLElement>('[role="option"]') ?? portaledListbox!;
    expect(isInsideInkadeOverlay(optionEl)).toBe(true);
    act(() => {
      input.dispatchEvent(
        new window.FocusEvent("blur", { bubbles: true, relatedTarget: optionEl }),
      );
    });
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();

    // Multi-tag paste / delimiter change splits `#design, #ux system` on /[,，\n\s]+/
    act(() => {
      setNativeInputValue(input, "#design, #ux system");
    });
    expect(latestTags).toEqual(["design", "ux", "system"]);

    // Clicking TagPill remove button removes the tag
    const removeButtons = document.querySelectorAll<HTMLButtonElement>('[data-slot="tag-pill-remove"]');
    expect(removeButtons.length).toBe(3);
    act(() => {
      removeButtons[1]!.click();
    });
    expect(latestTags).toEqual(["design", "system"]);
  });

  it("StepperNumberInput allows typing multi-digit numbers without mid-keystroke clamping and clamps on blur", async () => {
    const { StepperNumberInput } = await import("../composites/StepperNumberInput.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let committed = 16;
    function Wrapper() {
      const [val, setVal] = useState(16);
      return (
        <StepperNumberInput
          ariaLabel="Font size"
          max={24}
          min={13}
          onChange={(next) => {
            committed = next;
            setVal(next);
          }}
          unit="px"
          value={val}
        />
      );
    }

    act(() => {
      root.render(<Wrapper />);
    });

    const input = document.querySelector<HTMLInputElement>("input")!;
    act(() => {
      input.focus();
      setNativeInputValue(input, "2");
    });
    // Mid-keystroke "2" must stay "2" and not snap to 13
    expect(input.value).toBe("2");
    expect(committed).toBe(16);

    act(() => {
      setNativeInputValue(input, "20");
    });
    act(() => {
      input.blur();
    });
    expect(committed).toBe(20);
    expect(input.value).toBe("20");

    // Out-of-range value clamps on Enter
    act(() => {
      input.focus();
      setNativeInputValue(input, "99");
    });
    act(() => {
      input.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    });
    expect(committed).toBe(24);
    expect(input.value).toBe("24");
  });

  it("TimePicker includes early-morning 00:00-05:45 slots and uses stable scrollbar gutter", async () => {
    const { TimePicker } = await import("../control-ui/adapters/inkade-calendar.tsx");
    const root = getCreateRoot()(document.getElementById("root")!);
    activeRoot = root;

    let selected = "";
    act(() => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <TimePicker
            onChange={(next) => {
              selected = next;
            }}
            stepMinutes={15}
            testId="tp-early"
            value=""
          />
        </InkadeI18nProvider>,
      );
    });

    const trigger = document.querySelector<HTMLButtonElement>('[data-testid="tp-early"]')!;
    act(() => {
      trigger.click();
    });

    const popup = document.body.querySelector('[data-slot="inkade-time-picker-popup"]')!;
    expect(popup).not.toBeNull();
    const slotTexts = Array.from(popup.querySelectorAll("button")).map((b) => b.textContent);
    expect(slotTexts).toContain("00:00");
    expect(slotTexts).toContain("00:15");
    expect(slotTexts).toContain("05:45");
    expect(slotTexts).toContain("06:00");
    expect(slotTexts).toContain("23:45");
    expect(popup.querySelector('[data-scrollbar-gutter="stable"]')).not.toBeNull();

    const earlyBtn = Array.from(popup.querySelectorAll("button")).find(
      (b) => b.textContent === "02:30",
    )!;
    act(() => {
      earlyBtn.click();
    });
    expect(selected).toBe("02:30");
  });
});
