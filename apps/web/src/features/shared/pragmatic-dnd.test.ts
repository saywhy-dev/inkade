import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { renderAnchoredPreview } from "@inkade/ui";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createAnchoredPreviewOptions,
  createEdgeScrollController,
  resolveCardDropEdge,
  resolveEdgeScrollVelocity,
  type EdgeScrollRect,
} from "./pragmatic-dnd.ts";

function rect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({}),
  };
}

describe("pragmatic-dnd anchored physics", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("preserveOffsetOnSource keeps the exact grab offset inside a 380x220 preview", () => {
    harness = installWebDomHarness();
    const source = document.createElement("div");
    const element = document.createElement("div");
    const sourceRect = rect(100, 50, 380, 220);
    source.getBoundingClientRect = () => sourceRect;
    element.getBoundingClientRect = () => sourceRect;
    const input = { clientX: 290, clientY: 160 } as Parameters<
      typeof createAnchoredPreviewOptions
    >[0]["input"];

    const { getOffset } = createAnchoredPreviewOptions({ element, sourceElement: source, input });
    const container = document.createElement("div");
    container.getBoundingClientRect = () => rect(0, 0, 380, 220);
    expect(getOffset({ container })).toEqual({ x: 190, y: 110 });
  });

  test("clone preserves full source geometry without clamp, clipping or rotation", () => {
    harness = installWebDomHarness();
    const element = document.createElement("div");
    element.className = "rounded-xl border p-2.5";
    element.id = "source-card";
    element.innerHTML = '<span id="inner">wide card</span>';
    element.getBoundingClientRect = () => rect(24, 40, 380, 220);
    const container = document.createElement("div");

    const cleanup = renderAnchoredPreview({ container, element });
    const clone = container.firstElementChild as HTMLElement;
    expect(container.style.padding).toBe("0px");
    expect(clone.style.width).toBe("380px");
    expect(clone.style.height).toBe("220px");
    expect(clone.style.boxSizing).toBe("border-box");
    expect(clone.style.margin).toBe("0px");
    expect(clone.style.maxWidth).toBe("none");
    expect(clone.style.maxHeight).toBe("none");
    expect(clone.style.overflow).toBe("visible");
    expect(clone.style.transform).toBe("none");
    expect(clone.style.boxShadow).toContain("0px 12px 28px");
    expect(clone.style.boxShadow).toContain("color-mix(in srgb, black 22%");
    expect(clone.className).toBe("rounded-xl border p-2.5");
    expect(clone.id).toBe("");
    expect(clone.querySelector("#inner")).toBeNull();
    expect(clone.textContent).toBe("wide card");

    cleanup();
    expect(container.childElementCount).toBe(0);
  });

  test("closest edge is computed from the pointer relative to the card midpoint", () => {
    const card = { top: 100, height: 200 };
    expect(resolveCardDropEdge(101, card)).toBe("top");
    expect(resolveCardDropEdge(201, card)).toBe("bottom");
    expect(resolveCardDropEdge(200, card)).toBe("bottom");
    expect(resolveCardDropEdge(Number.NaN, card)).toBeNull();
  });

  test("edge velocity ramps proportionally and stops outside the 48px band", () => {
    const box: EdgeScrollRect = { left: 0, top: 0, right: 800, bottom: 600 };
    expect(resolveEdgeScrollVelocity({ clientX: 0, clientY: 100, rect: box, axis: "x" })).toBe(-16);
    expect(resolveEdgeScrollVelocity({ clientX: 24, clientY: 100, rect: box, axis: "x" })).toBe(-8);
    expect(resolveEdgeScrollVelocity({ clientX: 400, clientY: 100, rect: box, axis: "x" })).toBe(0);
    expect(resolveEdgeScrollVelocity({ clientX: 792, clientY: 100, rect: box, axis: "x" })).toBe(
      14,
    );
    expect(resolveEdgeScrollVelocity({ clientX: 400, clientY: 8, rect: box, axis: "y" })).toBe(-14);
    expect(resolveEdgeScrollVelocity({ clientX: -20, clientY: 8, rect: box, axis: "y" })).toBe(0);
    expect(resolveEdgeScrollVelocity({ clientX: 8, clientY: 900, rect: box, axis: "x" })).toBe(0);
  });

  test("rAF auto-scroll starts near an edge and cancels every frame on leave/stop", () => {
    harness = installWebDomHarness();
    const scroller = document.createElement("div");
    scroller.getBoundingClientRect = () => rect(0, 0, 800, 600);
    const scrolls: Array<{ left: number; top: number }> = [];
    scroller.scrollBy = ((options: { readonly left?: number; readonly top?: number }) => {
      scrolls.push({ left: options.left ?? 0, top: options.top ?? 0 });
    }) as typeof scroller.scrollBy;
    const scheduled: FrameRequestCallback[] = [];
    const cancelled: number[] = [];
    const controller = createEdgeScrollController({
      axis: "x",
      element: scroller,
      scheduleFrame: (callback) => {
        scheduled.push(callback);
        return scheduled.length;
      },
      cancelFrame: (frameId) => cancelled.push(frameId),
    });

    controller.update(8, 300);
    expect(controller.speed).toBeLessThan(0);
    expect(scheduled).toHaveLength(1);
    scheduled[0]!(0);
    expect(scrolls).toHaveLength(1);
    expect(scrolls[0]!.left).toBeLessThan(0);
    expect(scheduled).toHaveLength(2);

    controller.update(400, 300);
    expect(controller.speed).toBe(0);
    expect(cancelled).toContain(2);
    const framesAfterLeave = scheduled.length;
    controller.update(780, 300);
    expect(controller.speed).toBeGreaterThan(0);
    expect(scheduled.length).toBe(framesAfterLeave + 1);

    controller.stop();
    expect(controller.speed).toBe(0);
    expect(cancelled).toContain(scheduled.length);
    const framesAfterStop = scheduled.length;
    controller.update(400, 300);
    expect(scheduled.length).toBe(framesAfterStop);
  });
});
