import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import type React from "react";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useOverlayDismiss } from "./overlay.ts";

describe("useOverlayDismiss", () => {
  let dom: JSDOM;
  let activeRoot: Root | null = null;
  const previousGlobals: Record<string, unknown> = {};

  beforeEach(() => {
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
      KeyboardEvent: dom.window.KeyboardEvent,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      previousGlobals[key] = (globalThis as Record<string, unknown>)[key];
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  afterEach(() => {
    if (activeRoot) {
      act(() => {
        activeRoot?.unmount();
      });
      activeRoot = null;
    }
    dom.window.close();
    for (const [key, value] of Object.entries(previousGlobals)) {
      (globalThis as Record<string, unknown>)[key] = value;
    }
  });

  it("ignores clicks and Escape inside nested Base UI popups while still stopping Escape propagation when closing itself", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    let closeCount = 0;

    function Probe({ showNestedPopup }: { readonly showNestedPopup: boolean }): React.ReactElement {
      const surfaceRef = useRef<HTMLDivElement | null>(null);
      useOverlayDismiss({
        open: true,
        onClose: () => {
          closeCount += 1;
        },
        surfaceRef,
      });
      return (
        <div>
          <div data-testid="outer-surface" ref={surfaceRef}>
            Outer Overlay
          </div>
          {showNestedPopup ? (
            <div data-control-family="popup" data-testid="nested-popup" role="listbox">
              <button data-testid="nested-option" type="button">
                Nested Option
              </button>
            </div>
          ) : null}
          <div data-control-family="popup" data-slot="backdrop" data-testid="backdrop-el" />
          <div data-testid="outside-el">Outside</div>
        </div>
      );
    }

    act(() => {
      activeRoot!.render(<Probe showNestedPopup={true} />);
    });

    const nestedOption = dom.window.document.querySelector('[data-testid="nested-option"]')!;
    act(() => {
      nestedOption.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(closeCount).toBe(0);

    let outerKeydownSeen = 0;
    const onParentEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") outerKeydownSeen += 1;
    };
    dom.window.document.addEventListener("keydown", onParentEscape);

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(0);
    expect(outerKeydownSeen).toBe(1);

    act(() => {
      activeRoot!.render(<Probe showNestedPopup={false} />);
    });

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(1);
    expect(outerKeydownSeen).toBe(1);

    const backdrop = dom.window.document.querySelector('[data-testid="backdrop-el"]')!;
    act(() => {
      backdrop.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(closeCount).toBe(2);

    dom.window.document.removeEventListener("keydown", onParentEscape);
  });

  it("ignores passive toast/tooltip/hover-card/preview-card popups when deciding Escape and outside dismissal", () => {
    const container = dom.window.document.getElementById("root") as HTMLElement;
    activeRoot = createRoot(container);
    let closeCount = 0;

    function Probe(): React.ReactElement {
      const surfaceRef = useRef<HTMLDivElement | null>(null);
      useOverlayDismiss({
        open: true,
        onClose: () => {
          closeCount += 1;
        },
        surfaceRef,
      });
      return (
        <div>
          <div data-testid="outer-surface" ref={surfaceRef}>
            Outer Overlay
          </div>
          <div
            data-control-family="popup"
            data-popup-kind="tooltip"
            data-testid="passive-tooltip"
            role="dialog"
          >
            Passive Tooltip
          </div>
          <div
            data-control-family="popup"
            data-popup-kind="hover-card"
            data-testid="passive-hover-card"
            role="listbox"
          >
            Passive Hover Card
          </div>
        </div>
      );
    }

    act(() => {
      activeRoot!.render(<Probe />);
    });

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(1);

    const tooltip = dom.window.document.querySelector('[data-testid="passive-tooltip"]')!;
    act(() => {
      tooltip.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true, cancelable: true }));
    });
    expect(closeCount).toBe(2);

    act(() => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(closeCount).toBe(3);
  });
});
