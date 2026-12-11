import { findClosestScrollAreaViewport } from "@inkade/ui";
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

/** Visible wrapper and scroll-container bounds used to prevent rail overlap on narrow/overflowing tables. */
export interface TableEdgeContainerBounds {
  readonly wrapperLeft: number;
  readonly wrapperTop: number;
  readonly wrapperRight: number;
  readonly wrapperBottom: number;
  readonly containerTop: number;
  readonly containerRight: number;
  readonly hasHorizontalOverflow: boolean;
}

export interface TableEdgeMeasurement {
  readonly rect: TableViewportRect;
  readonly bounds: TableEdgeContainerBounds;
}

export interface MobileTablePillLayout {
  readonly left: number;
  readonly top: number;
  readonly maxWidth: number;
  readonly placement: "above" | "below";
}

export interface DesktopTableRailLayout {
  readonly bottomRailLeft: number;
  readonly bottomRailTop: number;
  readonly bottomRailWidth: number;
  readonly showBottomRail: boolean;
  readonly showRightRail: boolean;
  readonly rightRailLeft: number;
  readonly columnTop: number;
  readonly columnHeight: number;
  readonly topAnchorY: number;
  readonly menuTriggerLeft: number;
  readonly topDockRight: number;
}

const HANDLE_EDGE_PADDING = 8;
const DESKTOP_RIGHT_RAIL_CLEARANCE = 22;
const SCROLLBAR_CLEARANCE_PX = 14;
const TOUCH_PILL_HEIGHT = 30;
const TOUCH_PILL_GAP = 6;
const MOBILE_BOTTOM_BAR_CLEARANCE = 64;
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

function sameRect(prev: TableViewportRect | null, next: TableViewportRect): boolean {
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

export function sameTableEdgeMeasurement(
  prev: TableEdgeMeasurement | null,
  next: TableEdgeMeasurement,
): boolean {
  if (!prev || !sameRect(prev.rect, next.rect)) return false;
  return (
    prev.bounds.wrapperLeft === next.bounds.wrapperLeft &&
    prev.bounds.wrapperTop === next.bounds.wrapperTop &&
    prev.bounds.wrapperRight === next.bounds.wrapperRight &&
    prev.bounds.wrapperBottom === next.bounds.wrapperBottom &&
    prev.bounds.containerTop === next.bounds.containerTop &&
    prev.bounds.containerRight === next.bounds.containerRight &&
    prev.bounds.hasHorizontalOverflow === next.bounds.hasHorizontalOverflow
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

export function isTouchOrNarrowTableViewport(viewport?: ViewportSize): boolean {
  const width = viewport?.width ?? resolveViewportSize().width;
  if (width > 0 && width < 768) return true;
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

/** Measures the table, its `.tableWrapper` scroll frame, and the enclosing scroll viewport. */
export function measureTableEdgeGeometry(
  tableEl: HTMLTableElement,
  viewport: ViewportSize,
): TableEdgeMeasurement {
  const box = tableEl.getBoundingClientRect();
  const wrapperEl = tableEl.closest<HTMLElement>(".tableWrapper") ?? tableEl.parentElement;
  const wrapperBox = wrapperEl ? wrapperEl.getBoundingClientRect() : box;
  const scrollViewport = findClosestScrollAreaViewport(tableEl);
  const scrollBox = scrollViewport?.getBoundingClientRect();

  const containerTop = scrollBox ? Math.max(0, scrollBox.top) : 0;
  const containerRight = scrollBox
    ? Math.min(scrollBox.right - SCROLLBAR_CLEARANCE_PX, viewport.width - HANDLE_EDGE_PADDING)
    : viewport.width - SCROLLBAR_CLEARANCE_PX;
  const hasHorizontalOverflow = Boolean(
    wrapperEl &&
      (wrapperEl.scrollWidth > wrapperEl.clientWidth + 2 ||
        box.width > wrapperBox.width + 2 ||
        box.right > wrapperBox.right + 2),
  );

  return {
    rect: {
      left: box.left,
      top: box.top,
      right: box.right,
      bottom: box.bottom,
      width: box.width,
      height: box.height,
    },
    bounds: {
      wrapperLeft: wrapperBox.left,
      wrapperTop: wrapperBox.top,
      wrapperRight: wrapperBox.right,
      wrapperBottom: wrapperBox.bottom,
      containerTop,
      containerRight,
      hasHorizontalOverflow,
    },
  };
}

/**
 * Places the mobile/touch pill bar outside the table's top outer border (or below it when
 * flush with the top bar), bounded to `.tableWrapper` visible edges so it never covers cells.
 */
export function resolveMobileTablePillLayout(
  bounds: TableEdgeContainerBounds,
  viewport: ViewportSize,
): MobileTablePillLayout {
  const visibleLeft = Math.max(bounds.wrapperLeft, HANDLE_EDGE_PADDING);
  const visibleRight = Math.min(
    bounds.wrapperRight,
    bounds.containerRight,
    viewport.width - HANDLE_EDGE_PADDING,
  );
  const maxWidth = Math.max(160, visibleRight - visibleLeft);
  const minTop = Math.max(HANDLE_EDGE_PADDING, bounds.containerTop + 4);
  const aboveTop = bounds.wrapperTop - TOUCH_PILL_HEIGHT - TOUCH_PILL_GAP;

  if (aboveTop >= minTop) {
    return { left: visibleLeft, top: aboveTop, maxWidth, placement: "above" };
  }

  const belowTop = bounds.wrapperBottom + TOUCH_PILL_GAP;
  const maxTop = Math.max(minTop, viewport.height - MOBILE_BOTTOM_BAR_CLEARANCE - TOUCH_PILL_HEIGHT);
  return {
    left: visibleLeft,
    top: Math.min(belowTop, maxTop),
    maxWidth,
    placement: "below",
  };
}

/**
 * Computes desktop edge rail geometry: only renders the vertical right rail when outer whitespace
 * (`rect.right + 22 <= containerRight`) exists and the table does not overflow `.tableWrapper`;
 * otherwise docks `[ + Col ]` and `[ ... ]` cleanly above the table's top-right outer corner.
 */
export function resolveDesktopTableRailLayout(
  rect: TableViewportRect,
  bounds: TableEdgeContainerBounds,
  viewport: ViewportSize,
): DesktopTableRailLayout {
  const visibleLeft = Math.max(bounds.wrapperLeft, HANDLE_EDGE_PADDING);
  const visibleRight = Math.min(
    bounds.wrapperRight,
    bounds.containerRight,
    viewport.width - HANDLE_EDGE_PADDING,
  );
  const minTop = Math.max(HANDLE_EDGE_PADDING, bounds.containerTop + 4);

  const bottomRailTop = Math.min(bounds.wrapperBottom, rect.bottom) + 2;
  const showBottomRail = bottomRailTop + 20 <= viewport.height;
  const bottomRailWidth = Math.max(48, visibleRight - visibleLeft);

  const columnTop = Math.max(rect.top, minTop);
  const columnBottom = Math.min(rect.bottom, viewport.height - HANDLE_EDGE_PADDING);
  const columnHeight = Math.max(24, columnBottom - columnTop);
  const hasRightWhitespace =
    !bounds.hasHorizontalOverflow && rect.right + DESKTOP_RIGHT_RAIL_CLEARANCE <= bounds.containerRight;
  const showRightRail = hasRightWhitespace && columnBottom - columnTop >= 24;

  const topAnchorY =
    bounds.wrapperTop - 26 >= minTop
      ? bounds.wrapperTop - 26
      : Math.min(bounds.wrapperBottom + 4, Math.max(minTop, viewport.height - 32));
  const menuTriggerLeft = Math.max(
    visibleLeft,
    Math.min(rect.right, bounds.containerRight) - 24,
  );
  const topDockRight = Math.max(visibleLeft + 60, visibleRight);

  return {
    bottomRailLeft: visibleLeft,
    bottomRailTop,
    bottomRailWidth,
    showBottomRail,
    showRightRail,
    rightRailLeft: rect.right + 4,
    columnTop,
    columnHeight,
    topAnchorY,
    menuTriggerLeft,
    topDockRight,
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
