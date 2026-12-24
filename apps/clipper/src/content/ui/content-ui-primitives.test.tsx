import { afterEach, describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { InkButton } from "./InkButton.tsx";
import { InkTag } from "./InkTag.tsx";
import { InkTextarea } from "./InkTextarea.tsx";
import { InkToast } from "./InkToast.tsx";

describe("@inkade/clipper Shadow DOM UI primitives", () => {
  let root: Root | null = null;
  let dom: JSDOM | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    dom?.window.close();
    dom = null;
  });

  test("InkButton, InkTag, and InkToast map onto PAGE_UI_TOKENS classes without external UI dependencies", () => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    const savedWindow = globalThis.window;
    const savedDocument = globalThis.document;
    const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
      .IS_REACT_ACT_ENVIRONMENT;

    (globalThis as unknown as { window: unknown }).window = dom.window;
    (globalThis as unknown as { document: unknown }).document = dom.window.document;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
      true;

    const container = dom.window.document.getElementById("root")!;
    if (!dom.window.requestAnimationFrame) {
      dom.window.requestAnimationFrame = () => 1;
      dom.window.cancelAnimationFrame = () => undefined;
    }
    root = createRoot(container);
    let actionTriggered = false;
    const dismissedIds: number[] = [];

    try {
      act(() => {
        root?.render(
          <div>
            <InkButton active variant="primary">
              Clip
            </InkButton>
            <InkButton variant="icon">X</InkButton>
            <InkTag dot variant="locked">
              Locked
            </InkTag>
            <InkTag variant="kbd">Z</InkTag>
            <InkToast
              closeLabel="Close"
              item={{
                id: 7,
                kind: "success",
                text: "Clipped!",
                actionLabel: "Undo",
                onAction: () => {
                  actionTriggered = true;
                },
                durationMs: 3000,
              }}
              onDismiss={(id) => {
                dismissedIds.push(id);
              }}
              openLabel="Open"
            />
          </div>,
        );
      });

      const primaryBtn = container.querySelector("button.ink-btn-sm.primary");
      expect(primaryBtn?.textContent).toBe("Clip");
      expect(container.querySelector("button.ink-icon-btn")).toBeTruthy();
      expect(container.querySelector("span.ink-locked-pill .ink-region-tag-dot")).toBeTruthy();
      expect(container.querySelector("kbd.ink-kbd")?.textContent).toBe("Z");

      const actionBtn = container.querySelector<HTMLButtonElement>("button.ink-toast-link");
      expect(actionBtn).toBeTruthy();
      act(() => {
        actionBtn?.click();
      });
      expect(actionTriggered).toBe(true);
      expect(dismissedIds).toEqual([7]);
    } finally {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
    }
  });

  test("InkTextarea keeps the shadow textarea class and IME-safe Escape / Mod+Enter handling", () => {
    dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>");
    const savedWindow = globalThis.window;
    const savedDocument = globalThis.document;
    const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
      .IS_REACT_ACT_ENVIRONMENT;
    (globalThis as unknown as { window: unknown }).window = dom.window;
    (globalThis as unknown as { document: unknown }).document = dom.window.document;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
      true;

    const container = dom.window.document.getElementById("root")!;
    root = createRoot(container);
    let submitted = 0;
    let cancelled = 0;
    const textareaRef = createRef<HTMLTextAreaElement>();
    try {
      act(() => {
        root?.render(
          <InkTextarea
            onCancel={() => {
              cancelled += 1;
            }}
            onSubmit={() => {
              submitted += 1;
            }}
            placeholder="Note"
            ref={textareaRef}
            value="draft"
          />,
        );
      });
      const textarea = container.querySelector<HTMLTextAreaElement>("textarea.ink-popover-textarea");
      expect(textarea).toBeTruthy();
      expect(textareaRef.current).toBe(textarea);
      act(() => {
        textarea?.dispatchEvent(
          new dom!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(cancelled).toBe(1);
      act(() => {
        textarea?.dispatchEvent(
          new dom!.window.KeyboardEvent("keydown", {
            key: "Enter",
            metaKey: true,
            bubbles: true,
          }),
        );
      });
      expect(submitted).toBe(1);
    } finally {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
    }
  });
});
