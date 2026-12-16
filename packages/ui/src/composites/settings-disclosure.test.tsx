import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SettingsDisclosure } from "./SettingRow.tsx";

const GLOBAL_KEYS = [
  "window",
  "document",
  "navigator",
  "Node",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "MouseEvent",
  "Event",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

describe("SettingsDisclosure DOM behavior", () => {
  let dom: JSDOM;
  let prevDescriptors = new Map<string, PropertyDescriptor | undefined>();

  beforeAll(() => {
    prevDescriptors = new Map();
    for (const key of GLOBAL_KEYS) {
      prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
      url: "http://localhost/",
    });
    const globals: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      Node: dom.window.Node,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      HTMLButtonElement: dom.window.HTMLButtonElement,
      MouseEvent: dom.window.MouseEvent,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value,
      });
    }
  });

  afterAll(() => {
    dom.window.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prevDescriptors.get(key);
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete (globalThis as Record<string, unknown>)[key];
      }
    }
  });

  it("toggles uncontrolled open state and emits onOpenChange in controlled mode", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    const root: Root = createRoot(container);
    const controlledCalls: boolean[] = [];

    act(() => {
      root.render(
        <div>
          <SettingsDisclosure defaultOpen={false} settingId="uncontrolled" title="Logs">
            <div>Log rows</div>
          </SettingsDisclosure>
          <SettingsDisclosure
            onOpenChange={(next) => controlledCalls.push(next)}
            open={false}
            settingId="controlled"
            title="Diagnostics"
          >
            <div>Diag rows</div>
          </SettingsDisclosure>
        </div>,
      );
    });

    const uncontrolled = container.querySelector<HTMLElement>('[data-setting-id="uncontrolled"]')!;
    const uncontrolledBtn = uncontrolled.querySelector<HTMLButtonElement>("button")!;
    expect(uncontrolled.getAttribute("data-open")).toBe("false");
    expect(uncontrolledBtn.getAttribute("aria-expanded")).toBe("false");

    act(() => {
      uncontrolledBtn.click();
    });
    expect(uncontrolled.getAttribute("data-open")).toBe("true");
    expect(uncontrolledBtn.getAttribute("aria-expanded")).toBe("true");

    const controlled = container.querySelector<HTMLElement>('[data-setting-id="controlled"]')!;
    const controlledBtn = controlled.querySelector<HTMLButtonElement>("button")!;
    act(() => {
      controlledBtn.click();
    });
    expect(controlledCalls).toEqual([true]);
    expect(controlled.getAttribute("data-open")).toBe("false");

    act(() => {
      root.unmount();
    });
  });
});
