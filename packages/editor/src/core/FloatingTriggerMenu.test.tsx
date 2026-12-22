import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../test-utils/dom-env.ts";
import { FloatingTriggerMenu } from "./FloatingTriggerMenu.tsx";

let domEnv: EditorDomEnv | null = null;
let root: Root | null = null;

function createAnchorRect(): DOMRect {
  return new DOMRect(120, 120, 4, 18);
}

describe("FloatingTriggerMenu scroll stability", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "zh-CN" });
  });

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("preserves scrollTop across re-renders when scrollResetKey and selectedIndex stay unchanged, and resets only when scrollResetKey changes", async () => {
    root = createRoot(domEnv!.container);
    const anchorRect = createAnchorRect();

    const renderMenu = async (scrollResetKey: string, selectedIndex: number, tick: number) => {
      await act(async () => {
        root!.render(
          <FloatingTriggerMenu
            anchorRect={anchorRect}
            autoScrollActive={true}
            open
            scrollResetKey={scrollResetKey}
            selectedIndex={selectedIndex}
            testId="test-floating-menu"
          >
            <div data-tick={tick}>
              {Array.from({ length: 18 }, (_, i) => (
                <button data-active={i === selectedIndex ? "true" : undefined} key={i} type="button">
                  Item {i}
                </button>
              ))}
            </div>
          </FloatingTriggerMenu>,
        );
        await Promise.resolve();
      });
    };

    await renderMenu("slash::a,b,c", 0, 1);
    const scrollEl = domEnv!.container.querySelector<HTMLElement>(
      '[data-slot="floating-trigger-scroll"] [data-scroll-area-viewport]',
    )!;
    expect(scrollEl).toBeTruthy();

    scrollEl.scrollTop = 240;
    await renderMenu("slash::a,b,c", 0, 2);
    expect(scrollEl.scrollTop).toBe(240);

    await renderMenu("slash:table:table", 0, 3);
    expect(scrollEl.scrollTop).toBe(0);
  });

  it("keeps the same scroll container mounted when preview toggles and skips scrollIntoView when autoScrollActive is false", async () => {
    root = createRoot(domEnv!.container);
    const anchorRect = createAnchorRect();
    let scrollIntoViewCalls = 0;
    domEnv!.window.HTMLElement.prototype.scrollIntoView = () => {
      scrollIntoViewCalls += 1;
    };

    await act(async () => {
      root!.render(
        <FloatingTriggerMenu
          anchorRect={anchorRect}
          autoScrollActive={false}
          open
          preview={undefined}
          scrollResetKey="mention:x:1,2"
          selectedIndex={0}
        >
          <button data-active="true" type="button">One</button>
          <button type="button">Two</button>
        </FloatingTriggerMenu>,
      );
      await Promise.resolve();
    });

    const scrollEl = domEnv!.container.querySelector<HTMLElement>(
      '[data-slot="floating-trigger-scroll"] [data-scroll-area-viewport]',
    )!;
    scrollEl.scrollTop = 120;

    await act(async () => {
      root!.render(
        <FloatingTriggerMenu
          anchorRect={anchorRect}
          autoScrollActive={false}
          open
          preview={<div>Preview Card</div>}
          scrollResetKey="mention:x:1,2"
          selectedIndex={1}
        >
          <button type="button">One</button>
          <button data-active="true" type="button">Two</button>
        </FloatingTriggerMenu>,
      );
      await Promise.resolve();
    });

    const scrollElAfter = domEnv!.container.querySelector<HTMLElement>(
      '[data-slot="floating-trigger-scroll"] [data-scroll-area-viewport]',
    )!;
    expect(scrollElAfter).toBe(scrollEl);
    expect(scrollElAfter.scrollTop).toBe(120);
    expect(scrollIntoViewCalls).toBe(0);

    await act(async () => {
      root!.render(
        <FloatingTriggerMenu
          anchorRect={anchorRect}
          autoScrollActive={true}
          open
          preview={<div>Preview Card</div>}
          scrollResetKey="mention:x:1,2"
          selectedIndex={0}
        >
          <button data-active="true" type="button">One</button>
          <button type="button">Two</button>
        </FloatingTriggerMenu>,
      );
      await Promise.resolve();
    });
    expect(scrollIntoViewCalls).toBe(1);
  });

  it("stops propagation for CJK IME composing Enter, digit, and pause-mark keys", async () => {
    root = createRoot(domEnv!.container);
    const anchorRect = createAnchorRect();
    const leakedKeys: string[] = [];
    const onParentKeyDown = (e: KeyboardEvent) => {
      leakedKeys.push(e.key);
    };
    domEnv!.container.addEventListener("keydown", onParentKeyDown);

    await act(async () => {
      root!.render(
        <FloatingTriggerMenu
          anchorRect={anchorRect}
          open
          selectedIndex={0}
          testId="ime-guard-menu"
        >
          <button data-active="true" type="button">Item</button>
        </FloatingTriggerMenu>,
      );
      await Promise.resolve();
    });

    const target = domEnv!.container.querySelector<HTMLButtonElement>("button")!;
    for (const key of ["Enter", "1", "、"]) {
      const imeEv = new domEnv!.window.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(imeEv, "isComposing", { value: true });
      target.dispatchEvent(imeEv);
    }
    expect(leakedKeys).toEqual([]);

    const keyCode229 = new domEnv!.window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(keyCode229, "keyCode", { value: 229 });
    target.dispatchEvent(keyCode229);
    expect(leakedKeys).toEqual([]);

    const normalEnter = new domEnv!.window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(normalEnter);
    expect(leakedKeys).toEqual(["Enter"]);

    domEnv!.container.removeEventListener("keydown", onParentKeyDown);
  });
});
