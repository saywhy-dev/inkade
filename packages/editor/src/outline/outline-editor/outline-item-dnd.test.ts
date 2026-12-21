import { afterEach, describe, expect, test } from "bun:test";
import { renderAnchoredPreview } from "@inkade/ui";
import {
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import {
  resolveOutlineDropPosition,
  setupOutlineItemDnd,
} from "./outline-item-dnd.ts";

describe("outline node drag physics", () => {
  let env: EditorDomEnv | null = null;

  afterEach(() => {
    env?.cleanup();
    env = null;
  });

  test("preview clone keeps original width/height with no clamp or rotation", () => {
    env = installEditorDomEnv();
    const element = document.createElement("div");
    element.className = "outline-node";
    element.innerHTML = '<span id="inner">node</span>';
    element.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        width: 360,
        height: 96,
        top: 0,
        left: 0,
        right: 360,
        bottom: 96,
      }) as DOMRect;
    const container = document.createElement("div");

    const cleanup = renderAnchoredPreview({ container, element });
    const clone = container.firstElementChild as HTMLElement;
    expect(clone.style.width).toBe("360px");
    expect(clone.style.height).toBe("96px");
    expect(clone.style.maxHeight).toBe("none");
    expect(clone.style.transform).toBe("none");
    expect(clone.style.boxShadow).toContain("0px 12px 28px");
    expect(clone.className).toBe("outline-node");
    expect(clone.querySelector("#inner")).toBeNull();
    cleanup();
    expect(container.childElementCount).toBe(0);
  });

  test("three-way drop position remains threshold based", () => {
    const rect = { top: 100, height: 100 };
    expect(resolveOutlineDropPosition(110, rect)).toBe("above");
    expect(resolveOutlineDropPosition(150, rect)).toBe("child");
    expect(resolveOutlineDropPosition(190, rect)).toBe("below");
  });

  test("read-only outline rows do not register drag handlers", () => {
    env = installEditorDomEnv();
    const dom = document.createElement("div");
    const gripBtn = document.createElement("button");
    const dropTop = document.createElement("span");
    const dropBottom = document.createElement("span");
    const dropChild = document.createElement("span");
    const cleanup = setupOutlineItemDnd({
      dom,
      gripBtn,
      dropTop,
      dropBottom,
      dropChild,
      nodeId: "nod_1",
      bridge: {
        readOnly: () => true,
        onDropMove: () => undefined,
      } as never,
      setDidDrag: () => undefined,
    });
    expect(cleanup).toBeNull();
    expect(dom.getAttribute("draggable")).toBeNull();
  });
});
