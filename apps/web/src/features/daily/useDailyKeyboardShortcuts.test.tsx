import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useDailyKeyboardShortcuts } from "./useDailyEffectsAndNav.ts";

function dispatchKey(
  target: EventTarget,
  key: string,
  options: { readonly metaKey?: boolean; readonly shiftKey?: boolean } = {},
): KeyboardEvent {
  const event = new Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    key: { value: key },
    metaKey: { value: options.metaKey ?? false },
    ctrlKey: { value: false },
    altKey: { value: false },
    shiftKey: { value: options.shiftKey ?? false },
    isComposing: { value: false },
    keyCode: { value: key.toUpperCase().charCodeAt(0) },
  });
  target.dispatchEvent(event);
  event.preventDefault();
  return event as unknown as KeyboardEvent;
}

describe("useDailyKeyboardShortcuts", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  async function renderShortcuts(calls: {
    focusRail: number;
    dateShift: number;
  }): Promise<{ unmount: () => Promise<void> }> {
    function Probe(): null {
      useDailyKeyboardShortcuts({
        activeDate: "2026-12-10",
        goDate: () => {
          calls.dateShift += 1;
        },
        setFocusRailOpen: () => {
          calls.focusRail += 1;
        },
      });
      return null;
    }
    const rendered = await renderWithApp(<Probe />, {
      hotkeyScopes: ["shell", "workspace", "view:daily"],
    });
    return { unmount: () => rendered.unmount() };
  }

  test("Mod+Shift+B stays inert while a form field has focus", async () => {
    const calls = { focusRail: 0, dateShift: 0 };
    const { unmount } = await renderShortcuts(calls);

    const input = harness.window.document.createElement("input");
    harness.window.document.body.appendChild(input);

    await act(async () => {
      dispatchKey(input, "b", { metaKey: true, shiftKey: true });
      await Promise.resolve();
    });

    expect(calls.focusRail).toBe(0);

    await unmount();
  });

  test("Mod+Shift+B toggles the focus rail outside editable targets and Mod+B never switches views", async () => {
    const calls = { focusRail: 0, dateShift: 0 };
    const { unmount } = await renderShortcuts(calls);

    await act(async () => {
      dispatchKey(harness.window.document.body, "b", { metaKey: true, shiftKey: true });
      dispatchKey(harness.window.document.body, "b", { metaKey: true });
      await Promise.resolve();
    });

    expect(calls.focusRail).toBe(1);
    expect(calls.dateShift).toBe(0);

    await unmount();
  });

  test("bare [ and ] shift the active Daily date without any modifier", async () => {
    const calls = { focusRail: 0, dateShift: 0 };
    const { unmount } = await renderShortcuts(calls);

    await act(async () => {
      dispatchKey(harness.window.document.body, "[");
      dispatchKey(harness.window.document.body, "]");
      await Promise.resolve();
    });

    expect(calls.dateShift).toBe(2);

    await unmount();
  });
});
