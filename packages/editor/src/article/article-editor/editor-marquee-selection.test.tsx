import { afterEach, describe, expect, it } from "bun:test";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { EditorMarqueeSelection } from "../EditorMarqueeSelection.tsx";
import { InkadeNodeRangeExtension } from "../extensions/node-range.ts";

let activeEnv: EditorDomEnv | null = null;

function useTestDom(): EditorDomEnv {
  activeEnv = installEditorDomEnv({ locale: "en-US" });
  return activeEnv;
}

afterEach(async () => {
  if (activeEnv) {
    await act(async () => {
      await flushEditorTasks();
    });
    activeEnv.cleanup();
    activeEnv = null;
  }
});

describe("EditorMarqueeSelection 0-reflow batching", () => {
  it("performs 300-block marquee mousemove with 0 getBoundingClientRect calls via rAF batching and cached rects", () => {
    const env = useTestDom();
    const container = env.container;
    const scrollHost = env.document.createElement("div");
    scrollHost.setAttribute("data-slot", "scroll-area-viewport");
    scrollHost.style.overflowY = "auto";
    const surfaceDiv = env.document.createElement("div");
    const editorMount = env.document.createElement("div");
    scrollHost.appendChild(surfaceDiv);
    surfaceDiv.appendChild(editorMount);
    container.appendChild(scrollHost);

    const blocksHtml = Array.from({ length: 300 }, (_, i) => `<p>Block ${i}</p>`).join("");
    const editor = new Editor({
      element: editorMount,
      extensions: [StarterKit, InkadeNodeRangeExtension.configure({ key: "Mod" })],
      content: blocksHtml,
    });

    // Mock deterministic block layout (each block 20px tall at x=100..600)
    const pmDom = editor.view.dom;
    pmDom.style.paddingLeft = "56px";
    pmDom.style.paddingRight = "56px";
    let rectCallCount = 0;
    const mockRect = (left: number, top: number, width: number, height: number): DOMRect => ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    });

    pmDom.getBoundingClientRect = () => {
      rectCallCount += 1;
      return mockRect(50, 0, 700, 6000);
    };
    const children = Array.from(pmDom.children);
    expect(children.length).toBe(300);
    children.forEach((child, idx) => {
      child.getBoundingClientRect = () => {
        rectCallCount += 1;
        return mockRect(106, idx * 20, 588, 20);
      };
    });

    // Controlled rAF queue for deterministic testing (patch both globalThis and window)
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    let cancelledCount = 0;
    const stubRaf = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    };
    const stubCancelRaf = (id: number) => {
      if (rafCallbacks.delete(id)) cancelledCount += 1;
    };
    globalThis.requestAnimationFrame = stubRaf;
    globalThis.cancelAnimationFrame = stubCancelRaf;
    (env.window as unknown as { requestAnimationFrame: typeof stubRaf }).requestAnimationFrame =
      stubRaf;
    (env.window as unknown as { cancelAnimationFrame: typeof stubCancelRaf }).cancelAnimationFrame =
      stubCancelRaf;

    const surfaceRef: React.RefObject<HTMLDivElement | null> = { current: surfaceDiv };
    const root = createRoot(container);
    try {
      act(() => {
        root.render(<EditorMarqueeSelection editor={editor} surfaceRef={surfaceRef} />);
      });

      // Mousedown in left blank margin (pmRect.left = 50, so x=10 < contentLeft-2)
      act(() => {
        surfaceDiv.dispatchEvent(
          new env.window.MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: 10,
            clientY: 15,
          }),
        );
      });

      const rectCallsAfterMouseDown = rectCallCount;
      expect(rectCallsAfterMouseDown).toBeGreaterThanOrEqual(300);

      // Reset counter before mousemove burst
      rectCallCount = 0;
      act(() => {
        for (let step = 1; step <= 20; step += 1) {
          env.window.dispatchEvent(
            new env.window.MouseEvent("mousemove", {
              buttons: 1,
              clientX: 160,
              clientY: 15 + step * 5,
            }),
          );
        }
      });

      // Coalesced into a single pending rAF and 0 getBoundingClientRect calls during mousemove
      expect(rafCallbacks.size).toBeLessThanOrEqual(1);
      expect(rectCallCount).toBe(0);

      // Flush the rAF frame
      act(() => {
        const cbs = [...rafCallbacks.values()];
        rafCallbacks.clear();
        for (const cb of cbs) cb(16);
      });

      expect(rectCallCount).toBe(0);
      expect(editor.state.selection.from).toBeLessThan(editor.state.selection.to);

      // Schedule one more move and cancel via mouseup before rAF runs
      act(() => {
        env.window.dispatchEvent(
          new env.window.MouseEvent("mousemove", {
            buttons: 1,
            clientX: 180,
            clientY: 250,
          }),
        );
        env.window.dispatchEvent(new env.window.MouseEvent("mouseup", { button: 0 }));
      });
      expect(cancelledCount).toBeGreaterThanOrEqual(1);
    } finally {
      act(() => {
        root.unmount();
      });
      editor.destroy();
    }
  });
});
