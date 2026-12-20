import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { createArticleEditorExtensions } from "../extensions/create-extensions.ts";
import {
  getMountedEditorView,
  resolveActiveTableElement,
  selectCellInTable,
} from "./table-edge-geometry.ts";
import {
  computeActiveColumnNumericStats,
  computeActiveTableColumnStats,
  extractActiveTableMatrix,
  formatMatrixAsGfmMarkdown,
  locateActiveTableCell,
  moveActiveTableColumn,
  moveActiveTableRow,
  placeSelectionInTableCell,
  placeSelectionInTaskItem,
} from "./table-actions.ts";
import { findActiveChecklistItem } from "../../task-embed/checklist-promote.ts";

const TABLE_MARKDOWN = [
  "| Name | Qty |",
  "| --- | --- |",
  "| Apple | 2 |",
  "| Pear | 4 |",
].join("\n");

let domEnv: EditorDomEnv | null = null;
let editor: Editor | null = null;

function createTableEditor(): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  editor = new Editor({
    element,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "Write...",
      focusedLinePlaceholder: "Type / for commands",
      getBindingById: () => undefined,
    }),
    content: TABLE_MARKDOWN,
    contentType: "markdown",
  });
  return editor;
}

function createUnmountedTableEditor(): Editor {
  editor = new Editor({
    element: null,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "Write...",
      focusedLinePlaceholder: "Type / for commands",
      getBindingById: () => undefined,
    }),
    content: TABLE_MARKDOWN,
    contentType: "markdown",
  });
  return editor;
}

function findFirstTable(doc: PMNode): { readonly table: PMNode; readonly tablePos: number } | null {
  let table: PMNode | null = null;
  let tablePos = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "table") {
      table = node;
      tablePos = pos;
      return false;
    }
    return true;
  });
  return table && tablePos >= 0 ? { table, tablePos } : null;
}

function selectCell(target: Editor, rowIndex: number, colIndex: number): void {
  const located = findFirstTable(target.state.doc);
  if (!located) throw new Error("test table missing");
  let rowPos = located.tablePos + 1;
  for (let r = 0; r < located.table.childCount; r += 1) {
    const row = located.table.child(r);
    if (r === rowIndex) {
      let cellPos = rowPos + 1;
      for (let c = 0; c < row.childCount; c += 1) {
        const cell = row.child(c);
        if (c === colIndex) {
          const tr = target.state.tr.setSelection(
            TextSelection.near(target.state.doc.resolve(cellPos + 1)),
          );
          target.view.dispatch(tr);
          return;
        }
        cellPos += cell.nodeSize;
      }
    }
    rowPos += row.nodeSize;
  }
  throw new Error(`cell ${rowIndex},${colIndex} missing`);
}

describe("table-actions active column stats & safe row/column moves", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("computes non-empty and numeric stats for the active body column", () => {
    const target = createTableEditor();
    selectCell(target, 1, 1);

    expect(computeActiveTableColumnStats(target)).toEqual({
      rowCount: 2,
      filledCount: 2,
      numeric: { count: 2, sum: 6, avg: 3 },
    });
    expect(computeActiveColumnNumericStats(target)).toEqual({ count: 2, sum: 6, avg: 3 });

    selectCell(target, 1, 0);
    expect(computeActiveTableColumnStats(target)).toEqual({
      rowCount: 2,
      filledCount: 2,
      numeric: null,
    });
  });

  it("moves the active row down and up while restoring the caret to the moved row", () => {
    const target = createTableEditor();
    selectCell(target, 1, 0);

    expect(moveActiveTableRow(target, "down")).toBe(true);
    expect(extractActiveTableMatrix(target)).toEqual([
      ["Name", "Qty"],
      ["Pear", "4"],
      ["Apple", "2"],
    ]);
    expect(locateActiveTableCell(target)?.rowIndex).toBe(2);

    expect(moveActiveTableRow(target, "up")).toBe(true);
    expect(extractActiveTableMatrix(target)).toEqual([
      ["Name", "Qty"],
      ["Apple", "2"],
      ["Pear", "4"],
    ]);
    expect(locateActiveTableCell(target)?.rowIndex).toBe(1);
  });

  it("never moves a body row above the header row or past the table edge", () => {
    const target = createTableEditor();
    selectCell(target, 1, 0);
    expect(moveActiveTableRow(target, "up")).toBe(false);
    expect(extractActiveTableMatrix(target)).toEqual([
      ["Name", "Qty"],
      ["Apple", "2"],
      ["Pear", "4"],
    ]);

    selectCell(target, 2, 0);
    expect(moveActiveTableRow(target, "down")).toBe(false);
  });

  it("moves active columns left/right across every row and stops at boundaries", () => {
    const target = createTableEditor();
    selectCell(target, 0, 0);

    expect(moveActiveTableColumn(target, "right")).toBe(true);
    expect(extractActiveTableMatrix(target)).toEqual([
      ["Qty", "Name"],
      ["2", "Apple"],
      ["4", "Pear"],
    ]);
    expect(locateActiveTableCell(target)?.colIndex).toBe(1);

    expect(moveActiveTableColumn(target, "left")).toBe(true);
    expect(extractActiveTableMatrix(target)).toEqual([
      ["Name", "Qty"],
      ["Apple", "2"],
      ["Pear", "4"],
    ]);

    selectCell(target, 1, 0);
    expect(moveActiveTableColumn(target, "left")).toBe(false);
    selectCell(target, 1, 1);
    expect(moveActiveTableColumn(target, "right")).toBe(false);
  });
});

describe("table edge affordances before the editor mounts", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("never reads editor.view.dom while an unmounted editor is still pending mount", () => {
    const target = createUnmountedTableEditor();

    expect(target.isDestroyed).toBe(true);
    expect(getMountedEditorView(target)).toBeNull();
    expect(resolveActiveTableElement(target)).toBeNull();
    expect(selectCellInTable(target, document.createElement("td"))).toBe(false);
  });
});

describe("placeSelectionInTableCell", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("moves the caret into the right-clicked third-row cell", () => {
    const target = createTableEditor();
    selectCell(target, 1, 0);
    const cells = target.view.dom.querySelectorAll<HTMLElement>("td");
    const targetCell = cells[3];
    expect(targetCell).toBeTruthy();

    expect(placeSelectionInTableCell(target, targetCell!, 0, 0)).toBe(true);
    const located = locateActiveTableCell(target);
    expect(located?.rowIndex).toBe(2);
    expect(located?.colIndex).toBe(1);
  });

  it("keeps an existing text selection inside the same cell intact", () => {
    const target = createTableEditor();
    selectCell(target, 2, 1);
    let textFrom = -1;
    target.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "4") {
        textFrom = pos;
        return false;
      }
      return true;
    });
    expect(textFrom).toBeGreaterThan(0);
    target.view.dispatch(
      target.state.tr.setSelection(TextSelection.create(target.state.doc, textFrom, textFrom + 1)),
    );
    const before = target.state.selection;
    const cell = target.view.dom.querySelectorAll<HTMLElement>("td")[3];
    expect(placeSelectionInTableCell(target, cell!, 0, 0)).toBe(true);
    expect(target.state.selection.from).toBe(before.from);
    expect(target.state.selection.to).toBe(before.to);
  });
});

describe("placeSelectionInTaskItem", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("moves selection into the right-clicked checklist item even when caret was elsewhere", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    editor = new Editor({
      element,
      extensions: createArticleEditorExtensions({
        emptyDocPlaceholder: "Write...",
        focusedLinePlaceholder: "Type / for commands",
        getBindingById: () => undefined,
      }),
      content: "- [ ] First task\n- [ ] Second task\n- [ ] Third task",
      contentType: "markdown",
    });

    const taskItems = editor.view.dom.querySelectorAll<HTMLElement>('[data-type="taskItem"], li[data-checked]');
    expect(taskItems.length).toBe(3);

    // Caret starts on first task
    expect(placeSelectionInTaskItem(editor, taskItems[0]!, 0, 0)).toBe(true);
    expect(findActiveChecklistItem(editor)?.title).toBe("First task");

    // Right-clicking third task updates selection so promote targets Third task
    expect(placeSelectionInTaskItem(editor, taskItems[2]!, 0, 0)).toBe(true);
    expect(findActiveChecklistItem(editor)?.title).toBe("Third task");
  });
});

describe("formatMatrixAsGfmMarkdown R11 escaping", () => {
  it("normalizes newlines to <br> and safely escapes pipes and trailing backslashes while preserving < and &", () => {
    const md = formatMatrixAsGfmMarkdown([
      ["Expr", "Path"],
      ["a < b & c\r\nd\ne", "foo\\|bar\\"],
      ["`x | y`", "a\\\\b"],
    ]);
    expect(md).toBe(
      [
        "| Expr | Path |",
        "| --- | --- |",
        "| a < b & c<br>d<br>e | foo\\\\\\|bar\\\\ |",
        "| `x \\| y` | a\\\\\\\\b |",
      ].join("\n"),
    );
  });
});
