import type { MobileCanvasMode } from "@inkade/core/pure";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

/** `MobileEditorKeyboardToolbar` keeps a 54dp `minHeight` dock in edit mode. */
const DOCUMENT_EDIT_TOOLBAR_HEIGHT_PX = 54;
/** Bear format matrix deck height while the IME is closed and the deck is expanded. */
const DOCUMENT_FORMAT_MATRIX_HEIGHT_PX = 260;
/** Bridge v2 bounds `set_keyboard_inset` to `0..1200`. */
const DOCUMENT_MAX_CANVAS_KEYBOARD_INSET_PX = 1200;

export interface EffectiveCanvasKeyboardInsetInput {
  readonly mode: MobileCanvasMode;
  readonly keyboardHeight: number;
  readonly formatMatrixOpen: boolean;
  /** Optional bottom safe-area inset added to the docked toolbar/matrix when the IME is closed. */
  readonly insetBottom?: number | undefined;
}

/**
 * Computes the bottom occlusion the native dock imposes on the canvas WebView so the editor can
 * extend `.inkade-mobile-canvas` padding and keep the caret above the dock.
 *
 * Read mode never occludes the canvas. In edit mode the 54dp keyboard toolbar always sits above
 * the WebView; the live IME adds its own height, while a closed IME reveals the 260dp matrix deck
 * beneath that toolbar plus the optional bottom safe-area inset. Non-finite/negative heights
 * collapse to `0`, and the result stays inside the Bridge v2 `0..1200` range.
 */
export function resolveEffectiveCanvasKeyboardInsetPx(
  input: EffectiveCanvasKeyboardInsetInput,
): number {
  if (input.mode !== MOBILE_CANVAS_MODES.byKey.Edit) return 0;
  const keyboardHeight =
    Number.isFinite(input.keyboardHeight) && input.keyboardHeight > 0
      ? input.keyboardHeight
      : 0;
  const safeBottom =
    input.insetBottom !== undefined &&
    Number.isFinite(input.insetBottom) &&
    input.insetBottom > 0
      ? input.insetBottom
      : 0;
  let dockHeight = safeBottom;
  if (keyboardHeight > 0) {
    dockHeight = keyboardHeight;
  } else if (input.formatMatrixOpen) {
    dockHeight = DOCUMENT_FORMAT_MATRIX_HEIGHT_PX + safeBottom;
  }
  return Math.min(
    DOCUMENT_MAX_CANVAS_KEYBOARD_INSET_PX,
    dockHeight + DOCUMENT_EDIT_TOOLBAR_HEIGHT_PX,
  );
}
