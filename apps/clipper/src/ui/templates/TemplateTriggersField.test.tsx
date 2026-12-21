import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { ClipperTemplateTrigger } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TemplateTriggersField } from "./TemplateTriggersField.tsx";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Text",
  "Element",
  "HTMLElement",
  "SVGElement",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "DocumentFragment",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "PointerEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const g = globalThis as Record<string, unknown>;
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const win = dom.window as unknown as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.window.document;
  g.navigator = dom.window.navigator;
  g.Node = dom.window.Node;
  g.Text = dom.window.Text;
  g.Element = dom.window.Element;
  g.HTMLElement = dom.window.HTMLElement;
  g.SVGElement = dom.window.SVGElement;
  g.HTMLButtonElement = dom.window.HTMLButtonElement;
  g.HTMLDivElement = dom.window.HTMLDivElement;
  g.HTMLInputElement = dom.window.HTMLInputElement;
  g.HTMLSelectElement = dom.window.HTMLSelectElement;
  g.DocumentFragment = dom.window.DocumentFragment;
  g.Event = dom.window.Event;
  g.CustomEvent = dom.window.CustomEvent;
  g.KeyboardEvent = dom.window.KeyboardEvent;
  g.MouseEvent = dom.window.MouseEvent;
  g.FocusEvent = dom.window.FocusEvent;
  g.PointerEvent = win.PointerEvent ?? dom.window.MouseEvent;
  g.MutationObserver = dom.window.MutationObserver;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  g.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0);
  g.cancelAnimationFrame = (id: number) => clearTimeout(id);
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    dom,
    rootEl: dom.window.document.getElementById("root")!,
    cleanup: () => {
      for (const [key, desc] of saved.entries()) {
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          Reflect.deleteProperty(globalThis, key);
        }
      }
      dom.window.close();
    },
  };
}

let activeCleanup: (() => void) | null = null;
let activeRoot: Root | null = null;

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  activeCleanup?.();
  activeCleanup = null;
});

describe("TemplateTriggersField stable row keys", () => {
  test("preserves input DOM identity across keystrokes and add/remove after external trigger growth", () => {
    const env = installDom();
    activeCleanup = env.cleanup;
    activeRoot = createRoot(env.rootEl);

    let setExternalTriggers: ((next: ClipperTemplateTrigger[]) => void) | null = null;
    function Harness() {
      const [triggers, setTriggers] = useState<ClipperTemplateTrigger[]>([]);
      setExternalTriggers = setTriggers;
      return (
        <TemplateTriggersField
          onChangeTriggers={setTriggers}
          triggers={triggers}
        />
      );
    }

    const getPatternInputs = () =>
      Array.from(env.rootEl.querySelectorAll<HTMLInputElement>("input[placeholder]"));

    act(() => {
      activeRoot!.render(<Harness />);
    });
    expect(getPatternInputs().length).toBe(0);

    // Simulate switching from a 0-trigger template to a multi-trigger template externally.
    act(() => {
      setExternalTriggers?.([
        { type: "url-prefix", pattern: "https://arxiv.org/abs/" },
        { type: "glob", pattern: "https://openreview.net/*" },
      ]);
    });

    const inputsBefore = getPatternInputs();
    expect(inputsBefore).toHaveLength(2);
    const firstInputBefore = inputsBefore[0]!;
    const secondInputBefore = inputsBefore[1]!;

    // Edit pattern on row 0: the exact <input> DOM node must NOT unmount/remount.
    const valueDesc = Object.getOwnPropertyDescriptor(
      env.dom.window.HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      valueDesc?.set?.call(firstInputBefore, "https://arxiv.org/abs/2501");
      firstInputBefore.dispatchEvent(new env.dom.window.Event("input", { bubbles: true }));
    });

    const inputsAfterEdit = getPatternInputs();
    expect(inputsAfterEdit[0]).toBe(firstInputBefore);
    expect(inputsAfterEdit[1]).toBe(secondInputBefore);
    expect(inputsAfterEdit[0]!.value).toBe("https://arxiv.org/abs/2501");

    // Removing row 0 must preserve row 1's exact DOM identity rather than shifting keys.
    const removeButtons = Array.from(
      env.rootEl.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove"]'),
    );
    expect(removeButtons).toHaveLength(2);
    act(() => {
      removeButtons[0]!.click();
    });

    const inputsAfterRemove = getPatternInputs();
    expect(inputsAfterRemove).toHaveLength(1);
    expect(inputsAfterRemove[0]).toBe(secondInputBefore);
    expect(inputsAfterRemove[0]!.value).toBe("https://openreview.net/*");
  });
});
