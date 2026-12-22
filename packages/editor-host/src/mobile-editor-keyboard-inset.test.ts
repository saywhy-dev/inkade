import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { MOBILE_KEYBOARD_INSET_CSS_VAR } from "./bridge-contract.ts";
import {
  applyKeyboardInset,
  calibrateCaretForKeyboardInset,
  CARET_KEYBOARD_CLEARANCE_PX,
  clampKeyboardInsetPx,
  clearKeyboardInset,
  computeCaretKeyboardScrollDelta,
  KEYBOARD_INSET_MAX_PX,
  resolveActiveCaretBottom,
} from "./mobile-editor-keyboard-inset.ts";

let harness: EditorHostDomHarness | null = null;

afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function makeRect(partial: Partial<DOMRect>): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    width: 0,
    height: 0,
    right: 0,
    bottom: 0,
    toJSON: () => ({}),
    ...partial,
  };
}

describe("computeCaretKeyboardScrollDelta", () => {
  test("returns 0 when the caret already clears 28px above the keyboard inset and minimal positive delta otherwise", () => {
    expect(CARET_KEYBOARD_CLEARANCE_PX).toBe(28);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 400,
        viewportHeight: 800,
        keyboardInsetPx: 300,
        clearancePx: 28,
      }),
    ).toBe(0);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 472,
        viewportHeight: 800,
        keyboardInsetPx: 300,
        clearancePx: 28,
      }),
    ).toBe(0);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 500,
        viewportHeight: 800,
        keyboardInsetPx: 300,
      }),
    ).toBe(28);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 472.2,
        viewportHeight: 800,
        keyboardInsetPx: 300,
      }),
    ).toBeCloseTo(0.2);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 500,
        viewportHeight: 800,
        keyboardInsetPx: 300,
        clearancePx: 10,
      }),
    ).toBe(10);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 780,
        viewportHeight: 800,
        keyboardInsetPx: 0,
      }),
    ).toBe(8);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 850,
        viewportHeight: 800,
        keyboardInsetPx: 0,
        clearancePx: -10,
      }),
    ).toBe(50);
  });

  test("clamps inset/clearance bounds and fails closed on non-finite or invalid viewport inputs", () => {
    expect(clampKeyboardInsetPx(-5)).toBe(0);
    expect(clampKeyboardInsetPx(300)).toBe(300);
    expect(clampKeyboardInsetPx(2000)).toBe(KEYBOARD_INSET_MAX_PX);
    expect(clampKeyboardInsetPx(Number.NaN)).toBe(0);
    expect(clampKeyboardInsetPx(Number.POSITIVE_INFINITY)).toBe(0);

    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 900,
        viewportHeight: 800,
        keyboardInsetPx: 5000,
      }),
    ).toBe(1328);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 900,
        viewportHeight: 800,
        keyboardInsetPx: -500,
      }),
    ).toBe(128);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: Number.NaN,
        viewportHeight: 800,
        keyboardInsetPx: 300,
      }),
    ).toBe(0);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 500,
        viewportHeight: 800,
        keyboardInsetPx: Number.NaN,
      }),
    ).toBe(0);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 500,
        viewportHeight: 0,
        keyboardInsetPx: 300,
      }),
    ).toBe(0);
    expect(
      computeCaretKeyboardScrollDelta({
        caretBottom: 500,
        viewportHeight: 800,
        keyboardInsetPx: 300,
        clearancePx: Number.NaN,
      }),
    ).toBe(0);
  });
});

describe("keyboard inset CSS variable helpers", () => {
  test("applyKeyboardInset writes the clamped CSS custom property and clearKeyboardInset removes it", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    expect(applyKeyboardInset(320)).toBe(320);
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("320px");

    expect(applyKeyboardInset(5000)).toBe(1200);
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("1200px");

    expect(applyKeyboardInset(-20)).toBe(0);
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("0px");

    clearKeyboardInset();
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("");

    const customRoot = document.createElement("div");
    expect(applyKeyboardInset(111, customRoot)).toBe(111);
    expect(customRoot.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR)).toBe("111px");
    clearKeyboardInset(customRoot);
    expect(customRoot.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR)).toBe("");
    expect(applyKeyboardInset(120, null)).toBe(120);
    clearKeyboardInset(null);
  });
});

describe("resolveActiveCaretBottom and calibrateCaretForKeyboardInset", () => {
  test("resolves caret bottom from range rect, container fallback, active element fallback, and null cases", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const paragraph = document.createElement("p");
    const textNode = document.createTextNode("caret target text");
    paragraph.appendChild(textNode);
    document.body.appendChild(paragraph);
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    const range = document.createRange();
    range.setStart(textNode, 2);
    range.setEnd(textNode, 5);
    selection.removeAllRanges();
    selection.addRange(range);

    range.getBoundingClientRect = () =>
      makeRect({ top: 100, bottom: 122, height: 22 });
    expect(resolveActiveCaretBottom(document)).toBe(122);

    range.getBoundingClientRect = () =>
      ({ top: 10, bottom: 20 } as unknown as DOMRect);
    expect(resolveActiveCaretBottom(document)).toBeNull();

    range.getBoundingClientRect = () => makeRect({ top: 0, bottom: 0, height: 0 });
    range.getClientRects = () =>
      [makeRect({ top: 410, bottom: 432, height: 22 })] as unknown as DOMRectList;
    expect(resolveActiveCaretBottom(document)).toBe(432);

    range.getClientRects = () => [] as unknown as DOMRectList;
    paragraph.getBoundingClientRect = () =>
      makeRect({ top: 200, bottom: 240, height: 40 });
    expect(resolveActiveCaretBottom(document)).toBe(240);

    paragraph.getBoundingClientRect = () => makeRect({});
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.getBoundingClientRect = () =>
      makeRect({ top: 300, bottom: 320, height: 20 });
    input.focus();
    expect(resolveActiveCaretBottom(document)).toBe(320);

    input.getBoundingClientRect = () => makeRect({});
    expect(resolveActiveCaretBottom(document)).toBeNull();

    selection.removeAllRanges();
    input.getBoundingClientRect = () =>
      makeRect({ top: 400, bottom: 430, height: 30 });
    expect(resolveActiveCaretBottom(document)).toBe(430);

    expect(resolveActiveCaretBottom(null)).toBeNull();
    expect(resolveActiveCaretBottom({} as Document)).toBeNull();
  });

  test("scrolls the window by the minimal caret delta and skips scrolling when already clear or absent", () => {
    harness = installEditorHostDomHarness({ locale: "en-US" });
    const paragraph = document.createElement("p");
    const textNode = document.createTextNode("calibrate caret");
    paragraph.appendChild(textNode);
    document.body.appendChild(paragraph);
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 4);
    selection.removeAllRanges();
    selection.addRange(range);

    const scrolls: Array<{ readonly x: number; readonly y: number }> = [];
    const win = {
      innerHeight: 800,
      scrollBy: (x: number, y: number) => scrolls.push({ x, y }),
      document,
    } as unknown as Window;

    range.getBoundingClientRect = () =>
      makeRect({ top: 680, bottom: 700, height: 20 });
    expect(
      calibrateCaretForKeyboardInset({ insetPx: 300, doc: document, win }),
    ).toBe(228);
    expect(scrolls).toEqual([{ x: 0, y: 228 }]);

    range.getBoundingClientRect = () =>
      makeRect({ top: 100, bottom: 140, height: 40 });
    expect(
      calibrateCaretForKeyboardInset({
        insetPx: 300,
        clearancePx: 28,
        doc: document,
        win,
      }),
    ).toBe(0);
    expect(scrolls).toHaveLength(1);

    // A window without scrollBy still reports the delta without throwing.
    const noScrollWin = { innerHeight: 800, document } as unknown as Window;
    range.getBoundingClientRect = () =>
      makeRect({ top: 680, bottom: 700, height: 20 });
    expect(
      calibrateCaretForKeyboardInset({
        insetPx: 300,
        doc: document,
        win: noScrollWin,
      }),
    ).toBe(228);

    // No caret present short-circuits to 0.
    selection.removeAllRanges();
    document.body.focus?.();
    expect(
      calibrateCaretForKeyboardInset({ insetPx: 300, doc: document, win }),
    ).toBe(0);
    expect(calibrateCaretForKeyboardInset({ insetPx: 300, doc: null, win })).toBe(0);

    // Non-positive viewport height fails closed.
    const tinyWin = { innerHeight: 0, scrollBy: () => undefined, document } as unknown as Window;
    selection.addRange(range);
    expect(
      calibrateCaretForKeyboardInset({ insetPx: 300, doc: document, win: tinyWin }),
    ).toBe(0);
    expect(
      calibrateCaretForKeyboardInset({
        insetPx: 300,
        doc: { ...document, documentElement: { clientHeight: 0 } } as unknown as Document,
        win: null,
      }),
    ).toBe(0);

    // Default global window/document branch resolves cleanly when no caret is active.
    selection.removeAllRanges();
    expect(calibrateCaretForKeyboardInset({ insetPx: 0 })).toBe(0);
  });
});
