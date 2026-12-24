import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HostKindPicker, SecretInput } from "./index.ts";

describe("SecretInput and HostKindPicker interactions", () => {
  let activeDom: JSDOM | null = null;
  let activeRoot: Root | null = null;
  const prevGlobals = new Map<string, PropertyDescriptor | undefined>();

  beforeAll(() => {
    initInkadeI18n("en-US");
  });
  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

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

  function mount(node: React.ReactElement): { dom: JSDOM; container: HTMLElement } {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    activeDom = dom;
    const entries: Record<string, unknown> = {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      HTMLInputElement: dom.window.HTMLInputElement,
      KeyboardEvent: dom.window.KeyboardEvent,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [k, v] of Object.entries(entries)) {
      prevGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    }
    const container = dom.window.document.getElementById("root")!;
    activeRoot = createRoot(container);
    act(() => {
      activeRoot?.render(node);
    });
    return { dom, container };
  }

  it("toggles SecretInput visibility and aria-pressed", () => {
    const { container } = mount(
      <SecretInput aria-label="API key" defaultValue="secret" id="secret" />,
    );
    const input = container.querySelector<HTMLInputElement>("#secret")!;
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Show or hide secret"]',
    )!;
    expect(input.type).toBe("password");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      toggle.click();
    });
    expect(input.type).toBe("text");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("prefills HostKindPicker custom input and renders active-dependent icons", () => {
    const submitted: string[] = [];
    const { container } = mount(
      <HostKindPicker
        allowCustom
        customLabel="Custom host ID"
        customPrefillValue="cursor"
        onChange={() => {}}
        onSubmitCustom={(value) => submitted.push(value)}
        options={[
          {
            value: "codex",
            label: "Codex",
            renderIcon: (active) => <span data-icon-active={active ? "on" : "off"} />,
          },
          {
            value: "cursor",
            label: "Cursor",
            renderIcon: (active) => <span data-icon-active={active ? "on" : "off"} />,
          },
        ]}
        value="codex"
        variant="chips"
      />,
    );
    const icons = [...container.querySelectorAll("[data-icon-active]")];
    expect(icons.map((icon) => icon.getAttribute("data-icon-active"))).toEqual(["on", "off"]);

    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Custom host ID"]',
    )!;
    act(() => {
      toggle.click();
    });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Custom host ID"]')!;
    expect(input.value).toBe("cursor");
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(submitted).toEqual(["cursor"]);
  });

  it("opens the HostKindPicker chips custom input and submits a trimmed value", () => {
    const submitted: string[] = [];
    const { dom, container } = mount(
      <HostKindPicker
        allowCustom
        customLabel="Custom host ID"
        onChange={() => {}}
        onSubmitCustom={(value) => submitted.push(value)}
        options={[{ value: "codex", label: "Codex" }]}
        value="codex"
        variant="chips"
      />,
    );
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Custom host ID"]',
    )!;
    act(() => {
      toggle.click();
    });
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Custom host ID"]')!;
    expect(input).toBeTruthy();
    act(() => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set?.call(
        input,
        "  my-host  ",
      );
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(submitted).toEqual(["my-host"]);
  });
});
