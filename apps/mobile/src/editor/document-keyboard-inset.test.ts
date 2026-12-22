import { describe, expect, test } from "bun:test";
import {
  resolveEffectiveCanvasKeyboardInsetPx,
  type EffectiveCanvasKeyboardInsetInput,
} from "./document-keyboard-inset.ts";

/**
 * Hand-computed literals (never derived from the helper):
 * - keyboard toolbar `minHeight` = 54 (`MobileEditorKeyboardToolbar` styles)
 * - Bear format matrix deck height = 260, docked beneath the 54 toolbar when the IME is closed
 * - Bridge v2 `set_keyboard_inset` schema bounds the inset to `0..1200`
 */
const TOOLBAR = 54;
const MATRIX_WITH_TOOLBAR = 54 + 260;

function inset(input: EffectiveCanvasKeyboardInsetInput): number {
  return resolveEffectiveCanvasKeyboardInsetPx(input);
}

describe("resolveEffectiveCanvasKeyboardInsetPx", () => {
  test("read mode always reports zero inset, even with a live keyboard or open matrix", () => {
    expect(inset({ mode: "read", keyboardHeight: 0, formatMatrixOpen: false })).toBe(0);
    expect(inset({ mode: "read", keyboardHeight: 336, formatMatrixOpen: false })).toBe(0);
    expect(inset({ mode: "read", keyboardHeight: 336, formatMatrixOpen: true })).toBe(0);
    expect(inset({ mode: "read", keyboardHeight: 0, formatMatrixOpen: true })).toBe(0);
  });

  test("edit mode with the IME closed and matrix shut occludes exactly the keyboard toolbar", () => {
    expect(inset({ mode: "edit", keyboardHeight: 0, formatMatrixOpen: false })).toBe(TOOLBAR);
  });

  test("edit mode docks the matrix deck plus toolbar once the IME is closed", () => {
    expect(inset({ mode: "edit", keyboardHeight: 0, formatMatrixOpen: true })).toBe(
      MATRIX_WITH_TOOLBAR,
    );
  });

  test("open IME occludes keyboard height plus the toolbar and ignores the matrix deck", () => {
    expect(inset({ mode: "edit", keyboardHeight: 336, formatMatrixOpen: false })).toBe(
      336 + TOOLBAR,
    );
    expect(inset({ mode: "edit", keyboardHeight: 336, formatMatrixOpen: true })).toBe(
      336 + TOOLBAR,
    );
  });

  test("preserves fractional keyboard heights instead of rounding the occlusion", () => {
    expect(inset({ mode: "edit", keyboardHeight: 250.5, formatMatrixOpen: false })).toBe(304.5);
  });

  test("treats negative or non-finite keyboard heights as a closed IME", () => {
    expect(inset({ mode: "edit", keyboardHeight: -120, formatMatrixOpen: false })).toBe(TOOLBAR);
    expect(inset({ mode: "edit", keyboardHeight: Number.NaN, formatMatrixOpen: false })).toBe(
      TOOLBAR,
    );
    expect(inset({ mode: "edit", keyboardHeight: Number.POSITIVE_INFINITY, formatMatrixOpen: true }))
      .toBe(MATRIX_WITH_TOOLBAR);
  });

  test("clamps the inset to the Bridge v2 1200px ceiling", () => {
    expect(inset({ mode: "edit", keyboardHeight: 1_146, formatMatrixOpen: false })).toBe(1_200);
    expect(inset({ mode: "edit", keyboardHeight: 2_000, formatMatrixOpen: false })).toBe(1_200);
    expect(inset({ mode: "edit", keyboardHeight: 1_145, formatMatrixOpen: false })).toBe(1_199);
  });

  test("tracks a mode/keyboard/matrix transition sequence and resets to zero on read mode", () => {
    const sequence: readonly EffectiveCanvasKeyboardInsetInput[] = [
      { mode: "read", keyboardHeight: 0, formatMatrixOpen: false },
      { mode: "edit", keyboardHeight: 0, formatMatrixOpen: false },
      { mode: "edit", keyboardHeight: 336, formatMatrixOpen: false },
      { mode: "edit", keyboardHeight: 0, formatMatrixOpen: false },
      { mode: "edit", keyboardHeight: 0, formatMatrixOpen: true },
      { mode: "read", keyboardHeight: 0, formatMatrixOpen: true },
    ];
    expect(sequence.map(inset)).toEqual([
      0,
      TOOLBAR,
      336 + TOOLBAR,
      TOOLBAR,
      MATRIX_WITH_TOOLBAR,
      0,
    ]);
  });

  test("adds bottom safe-area inset when IME is closed and avoids double-counting while IME is open", () => {
    expect(
      inset({ mode: "edit", keyboardHeight: 0, formatMatrixOpen: false, insetBottom: 34 }),
    ).toBe(TOOLBAR + 34);
    expect(
      inset({ mode: "edit", keyboardHeight: 0, formatMatrixOpen: true, insetBottom: 34 }),
    ).toBe(MATRIX_WITH_TOOLBAR + 34);
    expect(
      inset({ mode: "edit", keyboardHeight: 336, formatMatrixOpen: false, insetBottom: 34 }),
    ).toBe(336 + TOOLBAR);
    expect(
      inset({ mode: "read", keyboardHeight: 0, formatMatrixOpen: false, insetBottom: 34 }),
    ).toBe(0);
  });
});
