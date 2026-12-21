import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import Papa from "papaparse";
import { parseTableCellNumber } from "../../core/editor-formatters.ts";
import {
  collectRows,
  getRowCellPos,
  hasHeaderRow,
  replaceTableRows,
} from "./table-node-geometry.ts";
import { SORT_DIRECTIONS } from "@inkade/core/pure";

const DEFAULT_ROW_HIGHLIGHT_TOKEN = "color-mix(in srgb, var(--primary) 12%, transparent)";

export interface TableSelectionLocation {
  readonly tableNode: PMNode;
  readonly tablePos: number;
  readonly rowIndex: number;
  readonly colIndex: number;
}

export interface TableNumericStats {
  readonly count: number;
  readonly sum: number;
  readonly avg: number;
}

export interface ActiveTableColumnStats {
  readonly rowCount: number;
  readonly filledCount: number;
  readonly numeric: TableNumericStats | null;
}

/**
 * Moves the selection into a specific ProseMirror container node (`tableCell`, `tableHeader`,
 * `taskItem`) before a context menu opens. Prefers `posAtCoords` and falls back to `posAtDOM`
 * for virtual/zero-layout hosts while preserving any existing selection already inside that node.
 */
function placeSelectionInNodeContainer(
  editor: Editor,
  containerEl: HTMLElement,
  nodeTypeNames: ReadonlySet<string>,
  clientX: number,
  clientY: number,
): boolean {
  const { view, state } = editor;
  const resolveContainerDepth = (pos: number): number => {
    const $pos = state.doc.resolve(pos);
    for (let depth = $pos.depth; depth >= 0; depth -= 1) {
      if (nodeTypeNames.has($pos.node(depth).type.name)) return depth;
    }
    return -1;
  };

  let pos: number | null = null;
  try {
    pos = view.posAtCoords({ left: clientX, top: clientY })?.pos ?? null;
  } catch {
    // intentional-fallback: pointer coordinates can miss virtual DOM; try posAtDOM below
    pos = null;
  }
  let containerDepth = pos === null ? -1 : resolveContainerDepth(pos);
  if (containerDepth < 0) {
    try {
      pos = view.posAtDOM(containerEl, 0);
      containerDepth = resolveContainerDepth(pos);
      if (containerDepth < 0 && pos + 1 <= state.doc.content.size) {
        const directNode = state.doc.nodeAt(pos);
        if (directNode && nodeTypeNames.has(directNode.type.name)) {
          pos += 1;
          containerDepth = resolveContainerDepth(pos);
        }
      }
    } catch {
      // intentional-fallback: detached or virtual container DOM; leaving selection untouched is safe
      return false;
    }
  }
  if (pos === null || containerDepth < 0) return false;

  const $pos = state.doc.resolve(pos);
  const start = $pos.before(containerDepth);
  const end = start + $pos.node(containerDepth).nodeSize;
  if (state.selection.from >= start && state.selection.to <= end) return true;

  view.dispatch(state.tr.setSelection(TextSelection.near($pos, 1)));
  return true;
}

const TABLE_CELL_NODE_NAMES = new Set(["tableCell", "tableHeader"]);
const TASK_ITEM_NODE_NAMES = new Set(["taskItem"]);

export function placeSelectionInTableCell(
  editor: Editor,
  cellEl: HTMLElement,
  clientX: number,
  clientY: number,
): boolean {
  return placeSelectionInNodeContainer(editor, cellEl, TABLE_CELL_NODE_NAMES, clientX, clientY);
}

/**
 * Moves the selection into the right-clicked checklist `taskItem` before the context menu opens
 * so checklist promotion targets the clicked item instead of a stale prior caret position.
 */
export function placeSelectionInTaskItem(
  editor: Editor,
  taskItemEl: HTMLElement,
  clientX: number,
  clientY: number,
): boolean {
  return placeSelectionInNodeContainer(editor, taskItemEl, TASK_ITEM_NODE_NAMES, clientX, clientY);
}

export function locateActiveTableCell(editor: Editor): TableSelectionLocation | null {
  const { $from } = editor.state.selection;
  let tableDepth = -1;
  let rowDepth = -1;
  let cellDepth = -1;

  for (let d = $from.depth; d >= 0; d -= 1) {
    const node = $from.node(d);
    const name = node.type.name;
    if (cellDepth === -1 && (name === "tableCell" || name === "tableHeader")) {
      cellDepth = d;
    } else if (rowDepth === -1 && name === "tableRow") {
      rowDepth = d;
    } else if (name === "table") {
      tableDepth = d;
      break;
    }
  }

  if (tableDepth < 0 || rowDepth < 0 || cellDepth < 0) return null;
  const tableNode = $from.node(tableDepth);
  const tablePos = $from.before(tableDepth);
  const rowIndex = $from.index(tableDepth);
  const colIndex = $from.index(rowDepth);
  return { tableNode, tablePos, rowIndex, colIndex };
}

export function sortTableByActiveColumn(editor: Editor, dir: "asc" | "desc"): boolean {
  const loc = locateActiveTableCell(editor);
  if (!loc) return false;
  const { tableNode, tablePos, colIndex } = loc;
  if (tableNode.childCount < 2) return false;

  const headerRows: PMNode[] = [];
  const bodyRows: PMNode[] = [];
  for (let r = 0; r < tableNode.childCount; r += 1) {
    const row = tableNode.child(r);
    const isHeaderRow =
      r === 0 &&
      row.childCount > 0 &&
      row.child(0).type.name === "tableHeader";
    if (isHeaderRow && bodyRows.length === 0) {
      headerRows.push(row);
    } else {
      bodyRows.push(row);
    }
  }

  if (bodyRows.length < 2) return false;
  const mult = dir === SORT_DIRECTIONS.byKey.Asc ? 1 : -1;
  const sortedBody = [...bodyRows].sort((rowA, rowB) => {
    const textA = (colIndex < rowA.childCount ? rowA.child(colIndex).textContent : "").trim();
    const textB = (colIndex < rowB.childCount ? rowB.child(colIndex).textContent : "").trim();
    const numA = parseTableCellNumber(textA);
    const numB = parseTableCellNumber(textB);
    if (numA !== null && numB !== null) {
      return (numA - numB) * mult;
    }
    return textA.localeCompare(textB, undefined, { numeric: true, sensitivity: "base" }) * mult;
  });

  const nextTable = tableNode.type.create(tableNode.attrs, [...headerRows, ...sortedBody]);
  let tr = editor.state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable);
  const clampedRow = Math.min(loc.rowIndex, Math.max(0, nextTable.childCount - 1));
  const targetCell = getRowCellPos(nextTable, tablePos, clampedRow, colIndex);
  if (targetCell) {
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(targetCell.pos + 1)));
  }
  editor.view.dispatch(tr);
  return true;
}

export function alignActiveTableColumn(
  editor: Editor,
  align: "left" | "center" | "right",
): boolean {
  const loc = locateActiveTableCell(editor);
  if (!loc) return false;
  const { tableNode, tablePos, colIndex } = loc;
  let tr = editor.state.tr;
  let modified = false;
  for (let r = 0; r < tableNode.childCount; r += 1) {
    const cell = getRowCellPos(tableNode, tablePos, r, colIndex);
    if (!cell) continue;
    tr = tr.setNodeMarkup(cell.pos, undefined, { ...cell.node.attrs, align });
    modified = true;
  }
  if (!modified) return false;
  editor.view.dispatch(tr);
  return true;
}

export function toggleActiveRowHighlight(editor: Editor): boolean {
  const loc = locateActiveTableCell(editor);
  if (!loc) return false;
  const { tableNode, tablePos, rowIndex } = loc;
  const row = tableNode.child(rowIndex);
  if (!row) return false;

  const firstCell = row.childCount > 0 ? row.child(0) : null;
  const currentHighlight =
    firstCell && typeof firstCell.attrs.highlightColor === "string"
      ? firstCell.attrs.highlightColor
      : null;
  const nextHighlight = currentHighlight ? null : DEFAULT_ROW_HIGHLIGHT_TOKEN;

  let tr = editor.state.tr;
  for (let c = 0; c < row.childCount; c += 1) {
    const cell = getRowCellPos(tableNode, tablePos, rowIndex, c);
    if (!cell) continue;
    tr = tr.setNodeMarkup(cell.pos, undefined, {
      ...cell.node.attrs,
      highlightColor: nextHighlight,
    });
  }
  editor.view.dispatch(tr);
  return true;
}

export function extractActiveTableMatrix(editor: Editor): readonly (readonly string[])[] {
  const loc = locateActiveTableCell(editor);
  if (!loc) return [];
  const rows: string[][] = [];
  for (let r = 0; r < loc.tableNode.childCount; r += 1) {
    const row = loc.tableNode.child(r);
    const cols: string[] = [];
    for (let c = 0; c < row.childCount; c += 1) {
      cols.push(row.child(c).textContent.replace(/\s+/g, " ").trim());
    }
    rows.push(cols);
  }
  return rows;
}

export function formatMatrixAsGfmMarkdown(matrix: readonly (readonly string[])[]): string {
  if (matrix.length === 0) return "";
  const colCount = Math.max(...matrix.map((r) => r.length));
  if (colCount === 0) return "";
  const escapeCell = (s: string) =>
    s
      .replace(/\r\n?/g, "\n")
      .replace(/\n/g, "<br>")
      .replace(/\\/g, "\\\\")
      .replace(/\|/g, "\\|");
  const normalizeRow = (r: readonly string[]) =>
    Array.from({ length: colCount }, (_, idx) => escapeCell(r[idx] ?? ""));

  const header = normalizeRow(matrix[0] ?? []);
  const divider = Array.from({ length: colCount }, () => "---");
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${divider.join(" | ")} |`,
    ...matrix.slice(1).map((r) => `| ${normalizeRow(r).join(" | ")} |`),
  ];
  return lines.join("\n");
}

export function formatMatrixAsCsv(matrix: readonly (readonly string[])[]): string {
  if (matrix.length === 0) return "";
  return Papa.unparse(matrix.map((r) => [...r]));
}

export function computeActiveColumnNumericStats(editor: Editor): TableNumericStats | null {
  const loc = locateActiveTableCell(editor);
  if (!loc) return null;
  const { tableNode, colIndex } = loc;
  const headerRow = hasHeaderRow(tableNode);
  let count = 0;
  let sum = 0;

  for (let r = 0; r < tableNode.childCount; r += 1) {
    const row = tableNode.child(r);
    if (colIndex >= row.childCount) continue;
    const cell = row.child(colIndex);
    if (headerRow && r === 0) continue;
    const num = parseTableCellNumber(cell.textContent);
    if (num !== null) {
      count += 1;
      sum += num;
    }
  }

  if (count === 0) return null;
  return {
    count,
    sum: Number(sum.toFixed(2)),
    avg: Number((sum / count).toFixed(2)),
  };
}

/**
 * Non-empty + numeric summary for the active table column, used by the lightweight
 * table context menu so users can read a column's shape without leaving the editor.
 */
export function computeActiveTableColumnStats(editor: Editor): ActiveTableColumnStats | null {
  const loc = locateActiveTableCell(editor);
  if (!loc) return null;
  const { tableNode, colIndex } = loc;
  const headerRow = hasHeaderRow(tableNode);
  let rowCount = 0;
  let filledCount = 0;
  let numericCount = 0;
  let sum = 0;

  for (let r = 0; r < tableNode.childCount; r += 1) {
    const row = tableNode.child(r);
    if (colIndex >= row.childCount) continue;
    if (headerRow && r === 0) continue;
    rowCount += 1;
    const text = row.child(colIndex).textContent.trim();
    if (!text) continue;
    filledCount += 1;
    const numeric = parseTableCellNumber(text);
    if (numeric !== null) {
      numericCount += 1;
      sum += numeric;
    }
  }

  return {
    rowCount,
    filledCount,
    numeric:
      numericCount > 0
        ? {
            count: numericCount,
            sum: Number(sum.toFixed(2)),
            avg: Number((sum / numericCount).toFixed(2)),
          }
        : null,
  };
}

function isSingleCell(row: PMNode, colIndex: number): boolean {
  if (colIndex >= row.childCount) return false;
  const cell = row.child(colIndex);
  const colspan = typeof cell.attrs.colspan === "number" ? cell.attrs.colspan : 1;
  const rowspan = typeof cell.attrs.rowspan === "number" ? cell.attrs.rowspan : 1;
  return colspan === 1 && rowspan === 1;
}

/** Moves the active row one slot up/down without ever crossing the header row. */
export function moveActiveTableRow(editor: Editor, direction: "up" | "down"): boolean {
  const loc = locateActiveTableCell(editor);
  if (!loc) return false;
  const { tableNode, tablePos, rowIndex, colIndex } = loc;
  const targetRow = rowIndex + (direction === "up" ? -1 : 1);
  if (targetRow < 0 || targetRow >= tableNode.childCount) return false;

  const headerRow = hasHeaderRow(tableNode);
  const firstMovableRow = headerRow ? 1 : 0;
  if (rowIndex < firstMovableRow || targetRow < firstMovableRow) return false;

  const rows = collectRows(tableNode);
  const moved = rows[rowIndex];
  if (!moved) return false;
  rows.splice(rowIndex, 1);
  rows.splice(targetRow, 0, moved);
  return replaceTableRows(editor, tableNode, tablePos, rows, targetRow, colIndex);
}

/** Moves the active column one slot left/right across every row in order. */
export function moveActiveTableColumn(editor: Editor, direction: "left" | "right"): boolean {
  const loc = locateActiveTableCell(editor);
  if (!loc) return false;
  const { tableNode, tablePos, rowIndex, colIndex } = loc;
  const rows = collectRows(tableNode);
  if (rows.length === 0) return false;
  const columnCount = rows[0]?.childCount ?? 0;
  const targetCol = colIndex + (direction === "left" ? -1 : 1);
  if (targetCol < 0 || targetCol >= columnCount) return false;
  if (rows.some((row) => row.childCount !== columnCount)) return false;
  if (rows.some((row) => !isSingleCell(row, colIndex) || !isSingleCell(row, targetCol))) {
    return false;
  }

  const nextRows = rows.map((row) => {
    const cells: PMNode[] = [];
    row.forEach((cell) => {
      cells.push(cell);
    });
    const moved = cells[colIndex];
    if (!moved) return row;
    cells.splice(colIndex, 1);
    cells.splice(targetCol, 0, moved);
    return row.type.create(row.attrs, cells);
  });

  return replaceTableRows(editor, tableNode, tablePos, nextRows, rowIndex, targetCol);
}
