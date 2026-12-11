import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode, type OutlineNodeId } from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { executeOutlineCommand } from "./mobile-editor-outline-commands.ts";

function makeNode(id: string, parentNodeId: string | null = null): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_outline_cmd"),
    parentNodeId: parentNodeId ? asOutlineNodeId(parentNodeId) : null,
    orderKey: "a0",
    contentMarkdown: `Node ${id}`,
    contentText: `Node ${id}`,
    noteMarkdown: undefined,
    noteText: undefined,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  };
}

describe("executeOutlineCommand", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("handles zoomIn, zoomOut, focus, and blur with and without DOM ProseMirror", () => {
    const parent = makeNode("on_parent", null);
    const child = makeNode("on_child", "on_parent");
    const zooms: Array<OutlineNodeId | null> = [];
    let focusedHandle = false;

    expect(
      executeOutlineCommand({
        container: null,
        command: "zoomIn",
        outlineNodes: [parent, child],
        focusRootId: null,
        onZoomToNode: (id) => zooms.push(id),
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      }),
    ).toBe(false);

    expect(
      executeOutlineCommand({
        container: null,
        command: "zoomIn",
        payload: { nodeId: "on_child" },
        outlineNodes: [parent, child],
        focusRootId: null,
        onZoomToNode: (id) => zooms.push(id),
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      }),
    ).toBe(true);
    expect(zooms.at(-1)).toBe(asOutlineNodeId("on_child"));

    expect(
      executeOutlineCommand({
        container: null,
        command: "zoomOut",
        outlineNodes: [parent, child],
        focusRootId: asOutlineNodeId("on_child"),
        onZoomToNode: (id) => zooms.push(id),
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      }),
    ).toBe(true);
    expect(zooms.at(-1)).toBe(asOutlineNodeId("on_parent"));

    expect(
      executeOutlineCommand({
        container: null,
        command: "zoomOut",
        outlineNodes: [parent, child],
        focusRootId: null,
        onZoomToNode: (id) => zooms.push(id),
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      }),
    ).toBe(false);

    expect(
      executeOutlineCommand({
        container: null,
        command: "focus",
        outlineNodes: [parent],
        focusRootId: null,
        onZoomToNode: () => undefined,
        outlineHandle: {
          focusStart: () => {
            focusedHandle = true;
          },
        } as never,
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      }),
    ).toBe(true);
    expect(focusedHandle).toBe(true);

    expect(
      executeOutlineCommand({
        container: null,
        command: "blur",
        outlineNodes: [parent],
        focusRootId: null,
        onZoomToNode: () => undefined,
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      }),
    ).toBe(true);
  });

  test("dispatches keyboard navigation, undo/redo buttons, inline wrappers, links, dates, callouts, and highlights", () => {
    const container = document.createElement("div");
    const pmDom = document.createElement("div");
    pmDom.className = "ProseMirror";
    pmDom.setAttribute("tabindex", "0");
    pmDom.textContent = "hello";
    const undoBtn = document.createElement("button");
    undoBtn.setAttribute("aria-label", "Undo");
    const redoBtn = document.createElement("button");
    redoBtn.setAttribute("aria-label", "Redo");
    let undoClicks = 0;
    let redoClicks = 0;
    undoBtn.addEventListener("click", () => {
      undoClicks += 1;
    });
    redoBtn.addEventListener("click", () => {
      redoClicks += 1;
    });
    container.append(pmDom, undoBtn, redoBtn);
    document.body.appendChild(container);

    const keyEvents: string[] = [];
    pmDom.addEventListener("keydown", (e) => {
      keyEvents.push(`${e.key}:${e.shiftKey ? "S" : ""}:${e.altKey ? "A" : ""}`);
    });
    const insertedTexts: string[] = [];
    const origExec = (document as unknown as { execCommand?: unknown }).execCommand;
    (document as unknown as { execCommand: (cmd: string, ui: boolean, val?: string) => boolean }).execCommand =
      (cmd, _ui, val) => {
        if (cmd === "insertText" && typeof val === "string") {
          insertedTexts.push(val);
        }
        return true;
      };

    try {
      const sel = window.getSelection()!;
      const range = document.createRange();
      range.selectNodeContents(pmDom);
      sel.removeAllRanges();
      sel.addRange(range);

      const base = {
        container,
        outlineNodes: [],
        focusRootId: null,
        onZoomToNode: () => undefined,
        undoAriaLabel: "Undo",
        redoAriaLabel: "Redo",
      } as const;

      expect(executeOutlineCommand({ ...base, command: "focus" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "indent" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "outdent" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "moveUp" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "moveDown" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "taskList" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "insert_newline" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "backspace" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "undo" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "redo" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "undo", preserveBlur: true })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "redo", preserveBlur: true })).toBe(true);

      expect(undoClicks).toBe(1);
      expect(redoClicks).toBe(1);
      expect(keyEvents).toContain("Tab::");
      expect(keyEvents).toContain("Tab:S:");
      expect(keyEvents).toContain("ArrowUp::A");
      expect(keyEvents).toContain("ArrowDown::A");
      expect(keyEvents).toContain("Backspace::");

      expect(executeOutlineCommand({ ...base, command: "bold" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "insert_date", payload: { date: "2026-12-12", asWikilink: true } })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "toggle_highlight", payload: { color: "amber" } })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "toggle_highlight", payload: { color: "rose" } })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "insert_callout", payload: { kind: "tip" } })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "insert_table" })).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "insert_divider" })).toBe(true);
      expect(
        executeOutlineCommand({
          ...base,
          command: "edit_link",
          payload: { href: "https://inkade.app", text: "Inkade" },
        }),
      ).toBe(true);
      expect(executeOutlineCommand({ ...base, command: "edit_link", payload: { href: "javascript:alert(1)" } })).toBe(false);

      expect(insertedTexts).toContain("****");
      expect(insertedTexts).toContain("[[2026-12-12]] ");
      expect(insertedTexts).toContain("====");
      expect(insertedTexts.some((t) => t.includes('data-color="rose"'))).toBe(true);
      expect(insertedTexts).toContain("> [!TIP] ");
      expect(insertedTexts).toContain("| Col 1 | Col 2 |");
      expect(insertedTexts).toContain("---");
      expect(insertedTexts).toContain("[Inkade](https://inkade.app)");
    } finally {
      if (origExec !== undefined) {
        (document as unknown as { execCommand: unknown }).execCommand = origExec;
      }
      container.remove();
    }
  });
});
