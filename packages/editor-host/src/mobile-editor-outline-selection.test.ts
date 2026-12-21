import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import {
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import {
  detectOutlineTriggerFromDom,
  findFocusedOutlineItemEl,
  insertTextAtOutlineTrigger,
  readOutlineSelectionState,
} from "./mobile-editor-outline-selection.ts";

let harness: EditorHostDomHarness | null = null;

afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function setCollapsedCaret(node: Node, offset: number): void {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset);
  const sel = window.getSelection();
  if (!sel) throw new Error("Expected DOM Selection");
  sel.removeAllRanges();
  sel.addRange(range);
}

function makeOutlineNode(id: string, content: string, parentId: string | null = null): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_sel_1"),
    parentNodeId: parentId ? asOutlineNodeId(parentId) : null,
    orderKey: id,
    contentMarkdown: content,
    noteMarkdown: "",
    contentText: content,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    noteText: "",
    mirrorCount: null,
    embeddedEntity: null,
  };
}

describe("mobile-editor-outline-selection", () => {
  test("findFocusedOutlineItemEl prefers data-focused attribute and falls back to DOM selection", () => {
    harness = installEditorHostDomHarness();
    expect(findFocusedOutlineItemEl(null)).toBeNull();

    const container = document.createElement("div");
    container.innerHTML = `
      <div class="ProseMirror">
        <div data-outline-item="true" id="item-a"><p data-outline-paragraph="true">Alpha</p></div>
        <div data-outline-item="true" data-focused="true" id="item-b"><p data-outline-paragraph="true">Beta</p></div>
      </div>
    `;
    document.body.appendChild(container);
    expect(findFocusedOutlineItemEl(container)?.id).toBe("item-b");

    const itemB = container.querySelector("#item-b")!;
    itemB.removeAttribute("data-focused");
    const textNode = container.querySelector("#item-a p")!.firstChild!;
    setCollapsedCaret(textNode, 2);
    expect(findFocusedOutlineItemEl(container)?.id).toBe("item-a");

    // Selection on an Element node inside item-b resolves via closest()
    const paraB = container.querySelector("#item-b p")!;
    setCollapsedCaret(paraB, 0);
    expect(findFocusedOutlineItemEl(container)?.id).toBe("item-b");

    // Selection outside container returns null
    const outside = document.createElement("p");
    outside.textContent = "outside";
    document.body.appendChild(outside);
    setCollapsedCaret(outside.firstChild!, 1);
    expect(findFocusedOutlineItemEl(container)).toBeNull();
  });

  test("insertTextAtOutlineTrigger selects multi-node trigger range and invokes execCommand", () => {
    harness = installEditorHostDomHarness();
    expect(insertTextAtOutlineTrigger(null, { text: "x" })).toBe(false);

    const noPm = document.createElement("div");
    expect(insertTextAtOutlineTrigger(noPm, { text: "x" })).toBe(false);

    const container = document.createElement("div");
    container.innerHTML = `
      <div class="ProseMirror" tabindex="0">
        <div data-outline-item="true" data-focused="true">
          <p data-outline-paragraph="true"><span>Hello </span><span>[[wik</span></p>
        </div>
      </div>
    `;
    document.body.appendChild(container);

    const calls: Array<{ cmd: string; value: string }> = [];
    const origExec = (document as unknown as { execCommand?: unknown }).execCommand;
    (document as unknown as { execCommand: (cmd: string, showUi: boolean, val: string) => boolean }).execCommand = (
      cmd,
      _showUi,
      value,
    ) => {
      calls.push({ cmd, value });
      return true;
    };

    try {
      const inserted = insertTextAtOutlineTrigger(container, {
        text: "[[WikiTarget]]",
        activeTrigger: { kind: "wikilink", query: "wik", from: 6, to: 11 },
      });
      expect(inserted).toBe(true);
      expect(calls).toEqual([{ cmd: "insertText", value: "[[WikiTarget]]" }]);
      expect(window.getSelection()?.toString()).toBe("[[wik");

      // Out-of-bounds range falls through gracefully without throwing
      const insertedFallback = insertTextAtOutlineTrigger(container, {
        text: "tail",
        replaceFrom: 50,
        replaceTo: 60,
      });
      expect(insertedFallback).toBe(true);

      // Missing execCommand returns false cleanly
      (document as unknown as { execCommand?: unknown }).execCommand = undefined;
      expect(insertTextAtOutlineTrigger(container, { text: "noop" })).toBe(false);
    } finally {
      (document as unknown as { execCommand?: unknown }).execCommand = origExec;
    }
  });

  test("detectOutlineTriggerFromDom detects core triggers, #tag triggers, and ignores non-triggers", () => {
    harness = installEditorHostDomHarness();
    expect(detectOutlineTriggerFromDom(null)).toBeNull();

    const container = document.createElement("div");
    container.innerHTML = `
      <div class="ProseMirror">
        <div data-outline-item="true"><p data-outline-paragraph="true">See [[arch</p></div>
        <div data-outline-item="true"><p data-outline-paragraph="true">Topic #design</p></div>
        <div data-outline-item="true"><p data-outline-paragraph="true">Plain sentence</p></div>
        <div id="non-para">no paragraph attr</div>
      </div>
    `;
    document.body.appendChild(container);
    const paras = container.querySelectorAll<HTMLElement>("[data-outline-paragraph]");

    // Core wikilink trigger
    setCollapsedCaret(paras[0]!.firstChild!, 10);
    expect(detectOutlineTriggerFromDom(container)).toEqual({
      kind: "wikilink",
      query: "arch",
      from: 4,
      to: 10,
    });

    // Tag trigger
    setCollapsedCaret(paras[1]!.firstChild!, 13);
    expect(detectOutlineTriggerFromDom(container)).toEqual({
      kind: "tag",
      query: "design",
      from: 6,
      to: 13,
    });

    // Plain text has no trigger
    setCollapsedCaret(paras[2]!.firstChild!, 14);
    expect(detectOutlineTriggerFromDom(container)).toBeNull();

    // Caret outside [data-outline-paragraph] returns null
    setCollapsedCaret(container.querySelector("#non-para")!.firstChild!, 2);
    expect(detectOutlineTriggerFromDom(container)).toBeNull();

    // Non-collapsed selection returns null
    const range = document.createRange();
    range.setStart(paras[0]!.firstChild!, 0);
    range.setEnd(paras[0]!.firstChild!, 4);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    expect(detectOutlineTriggerFromDom(container)).toBeNull();
  });

  test("readOutlineSelectionState computes sibling navigation, nesting, taskList block, and zoom breadcrumbs", () => {
    harness = installEditorHostDomHarness();
    const rootNode = makeOutlineNode("nod_root", "Root Section");
    const childNode = makeOutlineNode("nod_child", "Child Task", "nod_root");

    const container = document.createElement("div");
    container.innerHTML = `
      <div class="ProseMirror">
        <div data-outline-item="true" id="s1"><p data-outline-paragraph="true">First</p></div>
        <div data-outline-item="true" id="s2" data-focused="true">
          <p data-outline-paragraph="true">Second</p>
          <div class="children">
            <div data-outline-item="true" id="nested-task" data-checked="false">
              <p data-outline-paragraph="true">Nested task</p>
            </div>
          </div>
        </div>
        <div data-outline-item="true" id="s3"><p data-outline-paragraph="true">Third</p></div>
      </div>
    `;
    document.body.appendChild(container);

    const middleState = readOutlineSelectionState({
      container,
      outlineNodes: [rootNode, childNode],
      focusRootId: childNode.id,
      rootTitle: "Doc Title",
      untitledLabel: "Untitled",
      historyState: { canUndo: true, canRedo: false },
      isDirty: true,
    });
    expect(middleState).toEqual({
      activeMarks: [],
      activeBlock: "outlineItem",
      isOutline: true,
      canIndent: true,
      canOutdent: false,
      canMoveUp: true,
      canMoveDown: true,
      canUndo: true,
      canRedo: false,
      zoomBreadcrumb: [
        { id: "__root__", label: "Doc Title" },
        { id: rootNode.id, label: "Root Section" },
        { id: childNode.id, label: "Child Task" },
      ],
      isDirty: true,
    });

    // Focus nested task item
    container.querySelector("#s2")!.removeAttribute("data-focused");
    container.querySelector("#nested-task")!.setAttribute("data-focused", "true");
    const nestedState = readOutlineSelectionState({
      container,
      outlineNodes: [rootNode, childNode],
      focusRootId: null,
      rootTitle: "Doc Title",
      untitledLabel: "Untitled",
      historyState: { canUndo: false, canRedo: true },
      isDirty: false,
    });
    expect(nestedState.activeBlock).toBe("taskList");
    expect(nestedState.canIndent).toBe(false);
    expect(nestedState.canOutdent).toBe(true);
    expect(nestedState.canMoveUp).toBe(false);
    expect(nestedState.canMoveDown).toBe(false);
    expect(nestedState.canRedo).toBe(true);
  });
});
