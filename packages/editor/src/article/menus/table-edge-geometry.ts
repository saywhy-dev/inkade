import type { EditorView } from "@tiptap/pm/view";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

/** Viewport-space rectangle of the table currently owning the edge affordances. */
export interface TableViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export const HANDLE_EDGE_PADDING = 8;
const EDGE_CELL_SELECTOR = "td, th";

/**
 * The mounted ProseMirror view, or `null` while the editor exists but is not attached to the DOM.
 * Tiptap v3 reports `isDestroyed` as `editorView?.isDestroyed ?? true`, so an unmounted editor
 * counts as destroyed; reading `editor.view.dom` before the `mount` event throws instead of
 * returning `undefined`.
 */
export function getMountedEditorView(editor: Editor): EditorView | null {
  if (editor.isDestroyed) return null;
  return editor.view;
}

/** Table surrounding the current selection, or `null` when the caret is outside a table. */
export function resolveActiveTableElement(editor: Editor): HTMLTableElement | null {
  const view = getMountedEditorView(editor);
  if (!view || !editor.isActive("table")) return null;
  try {
    const domNode = view.domAtPos(editor.state.selection.from).node;
    const element = domNode instanceof Element ? domNode : domNode.parentElement;
    return element?.closest<HTMLTableElement>("table") ?? null;
  } catch {
    // intentional-fallback: virtual/detached table DOM cannot be resolved; hide the handles
    return null;
  }
}

function resolveCellDepth(editor: Editor, pos: number): number {
  const $pos = editor.state.doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 0; depth -= 1) {
    const name = $pos.node(depth).type.name;
    if (name === "tableCell" || name === "tableHeader") return depth;
  }
  return -1;
}

export function selectCellInTable(editor: Editor, cell: Element): boolean {
  const view = getMountedEditorView(editor);
  if (!view) return false;
  try {
    const pos = view.posAtDOM(cell, 0);
    const depth = resolveCellDepth(editor, pos);
    if (depth < 0) return false;
    const $pos = editor.state.doc.resolve(pos);
    view.dispatch(
      editor.state.tr.setSelection(TextSelection.near($pos, 1)).scrollIntoView(),
    );
    return true;
  } catch {
    // intentional-fallback: cell DOM no longer maps onto the document; caller aborts the action
    return false;
  }
}

/** First cell of the last row (bottom rail) or last cell of the first row (right rail). */
export function findEdgeCell(
  table: HTMLTableElement,
  edge: "bottom" | "right",
): Element | null {
  const rows = table.querySelectorAll("tr");
  if (rows.length === 0) return null;
  if (edge === "bottom") {
    const lastRow = rows[rows.length - 1];
    const cells = lastRow?.querySelectorAll(EDGE_CELL_SELECTOR);
    return cells && cells.length > 0 ? (cells[0] ?? null) : null;
  }
  const firstRow = rows[0];
  const cells = firstRow?.querySelectorAll(EDGE_CELL_SELECTOR);
  return cells && cells.length > 0 ? (cells[cells.length - 1] ?? null) : null;
}

/** Ensures ProseMirror's selection lives inside `table` before a table command runs. */
export function ensureSelectionInTable(editor: Editor, table: HTMLTableElement): boolean {
  const activeTable = resolveActiveTableElement(editor);
  if (activeTable === table) return true;
  const firstCell = table.querySelector(EDGE_CELL_SELECTOR);
  return firstCell ? selectCellInTable(editor, firstCell) : false;
}

export function sameRect(prev: TableViewportRect | null, next: TableViewportRect): boolean {
  if (!prev) return false;
  return (
    prev.left === next.left &&
    prev.top === next.top &&
    prev.right === next.right &&
    prev.bottom === next.bottom &&
    prev.width === next.width &&
    prev.height === next.height
  );
}

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

export function resolveViewportSize(): ViewportSize {
  if (typeof window === "undefined") return { width: 0, height: 0 };
  return {
    width: window.visualViewport?.width ?? window.innerWidth,
    height: window.visualViewport?.height ?? window.innerHeight,
  };
}

/** Keeps rails hidden while the table is fully scrolled out of the visible viewport. */
export function isTableRectVisible(
  rect: TableViewportRect | null,
  viewport: ViewportSize,
): boolean {
  return (
    rect !== null &&
    viewport.width > 0 &&
    viewport.height > 0 &&
    rect.bottom > 0 &&
    rect.top < viewport.height &&
    rect.right > 0 &&
    rect.left < viewport.width
  );
}
