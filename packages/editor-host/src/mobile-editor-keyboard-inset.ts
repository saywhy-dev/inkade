import { MOBILE_KEYBOARD_INSET_CSS_VAR } from "./bridge-contract.ts";

export const CARET_KEYBOARD_CLEARANCE_PX = 28;
const KEYBOARD_INSET_MIN_PX = 0;
export const KEYBOARD_INSET_MAX_PX = 1200;

export interface ComputeCaretKeyboardScrollDeltaInput {
  readonly caretBottom: number;
  readonly viewportHeight: number;
  readonly keyboardInsetPx: number;
  readonly clearancePx?: number;
}

export function clampKeyboardInsetPx(insetPx: number): number {
  if (!Number.isFinite(insetPx)) return KEYBOARD_INSET_MIN_PX;
  return Math.min(KEYBOARD_INSET_MAX_PX, Math.max(KEYBOARD_INSET_MIN_PX, insetPx));
}

export function computeCaretKeyboardScrollDelta(
  input: ComputeCaretKeyboardScrollDeltaInput,
): number {
  const clearancePx = input.clearancePx ?? CARET_KEYBOARD_CLEARANCE_PX;
  if (
    !Number.isFinite(input.caretBottom) ||
    !Number.isFinite(input.viewportHeight) ||
    !Number.isFinite(input.keyboardInsetPx) ||
    !Number.isFinite(clearancePx)
  ) {
    return 0;
  }
  if (input.viewportHeight <= 0) return 0;
  const insetPx = clampKeyboardInsetPx(input.keyboardInsetPx);
  const safeClearancePx = Math.max(0, clearancePx);
  const visibleBottom = input.viewportHeight - insetPx - safeClearancePx;
  const rawDelta = input.caretBottom - visibleBottom;
  if (rawDelta <= 0) return 0;
  return rawDelta;
}

function resolveDocumentRoot(root?: HTMLElement | null): HTMLElement | null {
  if (root !== undefined) return root;
  if (typeof document !== "undefined") return document.documentElement;
  return null;
}

export function applyKeyboardInset(
  insetPx: number,
  root?: HTMLElement | null,
): number {
  const clamped = clampKeyboardInsetPx(insetPx);
  resolveDocumentRoot(root)?.style?.setProperty?.(
    MOBILE_KEYBOARD_INSET_CSS_VAR,
    `${clamped}px`,
  );
  return clamped;
}

export function clearKeyboardInset(root?: HTMLElement | null): void {
  resolveDocumentRoot(root)?.style?.removeProperty?.(MOBILE_KEYBOARD_INSET_CSS_VAR);
}

function elementFromNode(node: Node | null): Element | null {
  if (!node) return null;
  if (node.nodeType === 1) return node as Element;
  return node.parentElement;
}

function isUsableCaretRect(rect: {
  readonly top?: number;
  readonly bottom?: number;
  readonly height?: number;
} | null | undefined): boolean {
  if (!rect) return false;
  const { top, bottom, height } = rect;
  if (
    typeof top !== "number" ||
    typeof bottom !== "number" ||
    typeof height !== "number"
  ) {
    return false;
  }
  if (![top, bottom, height].every(Number.isFinite)) return false;
  return top !== 0 || bottom !== 0 || height !== 0;
}

export function resolveActiveCaretBottom(doc?: Document | null): number | null {
  let targetDoc: Document | null = null;
  if (doc !== undefined) {
    targetDoc = doc;
  } else if (typeof document !== "undefined") {
    targetDoc = document;
  }
  if (!targetDoc) return null;

  let selection: Selection | null = null;
  if (typeof targetDoc.getSelection === "function") {
    selection = targetDoc.getSelection();
  }
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(selection.rangeCount - 1);
    let rangeRect: DOMRect | null = null;
    if (typeof range.getBoundingClientRect === "function") {
      rangeRect = range.getBoundingClientRect();
    }
    if (isUsableCaretRect(rangeRect) && rangeRect) return rangeRect.bottom;
    if (typeof range.getClientRects === "function") {
      const clientRects = range.getClientRects();
      for (let i = clientRects.length - 1; i >= 0; i -= 1) {
        const candidate = clientRects[i];
        if (isUsableCaretRect(candidate) && candidate) return candidate.bottom;
      }
    }
    const containerElement = elementFromNode(range.endContainer);
    if (
      containerElement &&
      typeof containerElement.getBoundingClientRect === "function"
    ) {
      const elementRect = containerElement.getBoundingClientRect();
      if (isUsableCaretRect(elementRect)) return elementRect.bottom;
    }
  }

  const activeElement = targetDoc.activeElement;
  if (
    activeElement &&
    typeof activeElement.getBoundingClientRect === "function"
  ) {
    const activeRect = activeElement.getBoundingClientRect();
    if (isUsableCaretRect(activeRect)) return activeRect.bottom;
  }
  return null;
}

export interface CalibrateCaretKeyboardScrollOptions {
  readonly insetPx: number;
  readonly clearancePx?: number;
  readonly doc?: Document | null;
  readonly win?: Window | null;
}

export function calibrateCaretForKeyboardInset(
  options: CalibrateCaretKeyboardScrollOptions,
): number {
  let win: Window | null = null;
  if (options.win !== undefined) {
    win = options.win;
  } else if (typeof window !== "undefined") {
    win = window;
  }
  let doc: Document | null = null;
  if (options.doc !== undefined) {
    doc = options.doc;
  } else if (win?.document) {
    doc = win.document;
  } else if (typeof document !== "undefined") {
    doc = document;
  }
  if (!doc) return 0;

  const caretBottom = resolveActiveCaretBottom(doc);
  if (caretBottom === null) return 0;
  const viewportHeight =
    win && Number.isFinite(win.innerHeight) && win.innerHeight > 0
      ? win.innerHeight
      : doc.documentElement?.clientHeight ?? 0;
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return 0;

  const delta = computeCaretKeyboardScrollDelta({
    caretBottom,
    viewportHeight,
    keyboardInsetPx: options.insetPx,
    ...(options.clearancePx !== undefined
      ? { clearancePx: options.clearancePx }
      : {}),
  });
  if (delta > 0 && win && typeof win.scrollBy === "function") {
    win.scrollBy(0, delta);
  }
  return delta;
}
