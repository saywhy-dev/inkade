import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

/**
 * Node-level table geometry: the row/cell coordinate math shared by every row and column
 * action. Kept free of any UI concern so the menu layer only decides *what* to change.
 */

/** True when the table's first row is a `tableHeader` row (it never moves or sorts). */
export function hasHeaderRow(tableNode: PMNode): boolean {
  if (tableNode.childCount === 0) return false;
  const firstRow = tableNode.child(0);
  return firstRow.childCount > 0 && firstRow.child(0).type.name === "tableHeader";
}

export function collectRows(tableNode: PMNode): PMNode[] {
  const rows: PMNode[] = [];
  tableNode.forEach((row) => {
    rows.push(row);
  });
  return rows;
}

export function getRowCellPos(
  tableNode: PMNode,
  tablePos: number,
  targetRow: number,
  targetCol: number,
): { readonly pos: number; readonly node: PMNode } | null {
  let rowPos = tablePos + 1;
  for (let r = 0; r < tableNode.childCount; r += 1) {
    const rowNode = tableNode.child(r);
    if (r === targetRow) {
      let cellPos = rowPos + 1;
      for (let c = 0; c < rowNode.childCount; c += 1) {
        const cellNode = rowNode.child(c);
        if (c === targetCol) {
          return { pos: cellPos, node: cellNode };
        }
        cellPos += cellNode.nodeSize;
      }
      return null;
    }
    rowPos += rowNode.nodeSize;
  }
  return null;
}

/** Swaps the table node for rebuilt rows and restores the caret to `targetRow`/`targetCol`. */
export function replaceTableRows(
  editor: Editor,
  tableNode: PMNode,
  tablePos: number,
  rows: readonly PMNode[],
  targetRow: number,
  targetCol: number,
): boolean {
  const nextTable = tableNode.type.create(tableNode.attrs, rows);
  let tr = editor.state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable);
  const targetCell = getRowCellPos(nextTable, tablePos, targetRow, targetCol);
  if (targetCell) {
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(targetCell.pos + 1)));
  }
  editor.view.dispatch(tr);
  return true;
}
