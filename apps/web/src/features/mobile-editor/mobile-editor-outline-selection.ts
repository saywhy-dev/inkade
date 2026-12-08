import {
  detectEditorTrigger,
  getOutlineBreadcrumbs,
  type MobileCanvasSelectionState,
  type MobileCanvasTrigger,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { extractTagTrigger } from "@inkade/editor/outline";

export function findFocusedOutlineItemEl(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  const focusedAttr = container.querySelector<HTMLElement>(
    '[data-outline-item="true"][data-focused="true"]',
  );
  if (focusedAttr) return focusedAttr;

  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  const anchorNode = sel?.anchorNode ?? null;
  if (anchorNode && container.contains(anchorNode)) {
    const el = anchorNode instanceof Element ? anchorNode : anchorNode.parentElement;
    return el?.closest<HTMLElement>('[data-outline-item="true"]') ?? null;
  }
  return null;
}

export function findOutlineToolbarButton(
  container: HTMLElement | null,
  ariaLabel: string,
): HTMLButtonElement | null {
  if (!container || !ariaLabel) return null;
  const buttons = container.querySelectorAll<HTMLButtonElement>("button[aria-label]");
  for (const btn of buttons) {
    if (btn.getAttribute("aria-label") === ariaLabel) {
      return btn;
    }
  }
  return null;
}

function computeParagraphCaretOffset(paragraphEl: HTMLElement, range: Range): number | null {
  if (!paragraphEl.contains(range.endContainer)) return null;
  const prefixRange = document.createRange();
  prefixRange.selectNodeContents(paragraphEl);
  prefixRange.setEnd(range.endContainer, range.endOffset);
  return prefixRange.toString().length;
}

function selectTextRangeInsideElement(
  element: HTMLElement,
  startOffset: number,
  endOffset: number,
): boolean {
  if (typeof document === "undefined" || typeof window === "undefined") return false;
  const showTextMask = window.NodeFilter?.SHOW_TEXT ?? 4;
  const walker = document.createTreeWalker(element, showTextMask);
  let consumed = 0;
  let startNode: Node | null = null;
  let startLocal = 0;
  let endNode: Node | null = null;
  let endLocal = 0;

  let current = walker.nextNode();
  while (current) {
    const len = current.textContent?.length ?? 0;
    if (!startNode && consumed + len >= startOffset) {
      startNode = current;
      startLocal = Math.max(0, startOffset - consumed);
    }
    if (!endNode && consumed + len >= endOffset) {
      endNode = current;
      endLocal = Math.max(0, endOffset - consumed);
      break;
    }
    consumed += len;
    current = walker.nextNode();
  }

  if (!startNode || !endNode) return false;
  const range = document.createRange();
  range.setStart(startNode, startLocal);
  range.setEnd(endNode, endLocal);
  const sel = window.getSelection();
  if (!sel) return false;
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

export function insertTextAtOutlineTrigger(
  container: HTMLElement | null,
  input: {
    readonly text: string;
    readonly replaceFrom?: number | undefined;
    readonly replaceTo?: number | undefined;
    readonly activeTrigger?: MobileCanvasTrigger | null | undefined;
  },
): boolean {
  if (!container || typeof window === "undefined" || typeof document === "undefined") return false;
  const pmDom = container.querySelector<HTMLElement>(".ProseMirror");
  if (!pmDom) return false;

  const focusedItem = findFocusedOutlineItemEl(container);
  const paragraphEl = focusedItem?.querySelector<HTMLElement>("[data-outline-paragraph]") ?? null;
  const from = input.replaceFrom ?? input.activeTrigger?.from;
  const to = input.replaceTo ?? input.activeTrigger?.to;

  pmDom.focus();
  if (paragraphEl && typeof from === "number" && typeof to === "number" && to >= from) {
    selectTextRangeInsideElement(paragraphEl, from, to);
  }
  if (typeof document.execCommand === "function") {
    return document.execCommand("insertText", false, input.text);
  }
  return false;
}

export function detectOutlineTriggerFromDom(
  container: HTMLElement | null,
): MobileCanvasTrigger | null {
  if (!container || typeof window === "undefined" || typeof document === "undefined") return null;
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!container.contains(range.endContainer)) return null;

  const anchorEl =
    range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
  const paragraphEl = anchorEl?.closest<HTMLElement>("[data-outline-paragraph]");
  if (!paragraphEl) return null;

  const caretOffset = computeParagraphCaretOffset(paragraphEl, range);
  if (caretOffset === null) return null;

  const fullText = paragraphEl.textContent ?? "";
  const textBefore = fullText.slice(0, caretOffset);
  const coreTrigger = detectEditorTrigger(textBefore, caretOffset);
  if (coreTrigger) {
    return {
      kind: coreTrigger.kind,
      query: coreTrigger.query,
      from: coreTrigger.rangeFrom,
      to: coreTrigger.rangeTo,
    };
  }

  const tagTrigger = extractTagTrigger(textBefore, caretOffset);
  if (tagTrigger) {
    return {
      kind: "tag",
      query: tagTrigger.query,
      from: tagTrigger.startIndex,
      to: caretOffset,
    };
  }

  return null;
}

export function readOutlineSelectionState(params: {
  readonly container: HTMLElement | null;
  readonly outlineNodes: readonly OutlineNode[];
  readonly focusRootId: OutlineNodeId | null;
  readonly rootTitle: string;
  readonly untitledLabel: string;
  readonly undoAriaLabel: string;
  readonly redoAriaLabel: string;
  readonly isDirty: boolean;
}): MobileCanvasSelectionState {
  const {
    container,
    outlineNodes,
    focusRootId,
    rootTitle,
    untitledLabel,
    undoAriaLabel,
    redoAriaLabel,
    isDirty,
  } = params;

  const focusedEl = findFocusedOutlineItemEl(container);
  let siblingIndex = -1;
  let siblingCount = 0;
  let isNested = false;
  let activeBlock: string | null = "outlineItem";

  if (focusedEl && focusedEl.parentElement) {
    const siblings = Array.from(focusedEl.parentElement.children).filter(
      (child) => child.getAttribute("data-outline-item") === "true",
    );
    siblingCount = siblings.length;
    siblingIndex = siblings.indexOf(focusedEl);
    isNested = Boolean(focusedEl.parentElement.closest('[data-outline-item="true"]'));
    const checkedAttr = focusedEl.getAttribute("data-checked");
    if (checkedAttr === "true" || checkedAttr === "false") {
      activeBlock = "taskList";
    }
  }

  const undoBtn = findOutlineToolbarButton(container, undoAriaLabel);
  const redoBtn = findOutlineToolbarButton(container, redoAriaLabel);
  const zoomBreadcrumb = getOutlineBreadcrumbs(
    outlineNodes,
    focusRootId,
    rootTitle,
    untitledLabel,
  ).map((crumb) => ({
    id: crumb.id,
    label: crumb.label,
  }));

  return {
    activeMarks: [],
    activeBlock,
    isOutline: true,
    canIndent: siblingIndex > 0,
    canOutdent: isNested,
    canMoveUp: siblingIndex > 0,
    canMoveDown: siblingIndex >= 0 && siblingIndex < siblingCount - 1,
    canUndo: Boolean(undoBtn && !undoBtn.disabled),
    canRedo: Boolean(redoBtn && !redoBtn.disabled),
    zoomBreadcrumb,
    isDirty,
  };
}
