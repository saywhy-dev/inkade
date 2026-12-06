import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { createOutlineKeymapPlugin } from "./outline-commands.tsx";
import { findItemPosByNodeId, findNoteInItem, getChildOutlineItems } from "./pm-helpers.ts";
import type { OutlineLatestState, PendingDeleteGuard } from "./types.ts";

let domEnv: EditorDomEnv | null = null;

function createItemNode(
  nodeId: string,
  text: string,
  options?: {
    readonly collapsed?: boolean | undefined;
    readonly checked?: boolean | null | undefined;
    readonly sourceBindingId?: string | null | undefined;
    readonly note?: string | undefined;
    readonly children?: readonly ReturnType<typeof outlineSchema.nodes.outlineItem.create>[] | undefined;
  },
) {
  const itemType = outlineSchema.nodes["outlineItem"];
  const paraType = outlineSchema.nodes["outlineParagraph"];
  const noteType = outlineSchema.nodes["outlineNote"];

  const content = [paraType.create(null, text ? [outlineSchema.text(text)] : [])];
  if (options?.note !== undefined) {
    content.push(noteType.create(null, options.note ? [outlineSchema.text(options.note)] : []));
  }
  if (options?.children) {
    content.push(...options.children);
  }
  return itemType.create(
    {
      nodeId,
      checked: options?.checked ?? null,
      collapsed: options?.collapsed ?? false,
      authorType: "human",
      sourceBindingId: options?.sourceBindingId ?? null,
      mirrorOfNodeId: null,
      rolledOverToDocId: null,
    },
    content,
  );
}

function createHarness(
  items: readonly ReturnType<typeof createItemNode>[],
  options?: {
    readonly readOnly?: boolean | undefined;
    readonly bindingsCountByNode?: Map<ReturnType<typeof asOutlineNodeId>, number> | undefined;
  },
) {
  const mount = document.createElement("div");
  document.body.appendChild(mount);

  const deleteGuards: Array<PendingDeleteGuard | null> = [];
  const deletedNodes: Array<{ itemPos: number; nodeId: string | null }> = [];
  const toggledTodos: Array<string | null> = [];

  const latestRef: React.RefObject<OutlineLatestState> = {
    current: {
      documentId: asDocumentId("doc_cmd_test"),
      nodes: [],
      activeNodes: [],
      activeById: new Map(),
      bindingsByNode: new Map(),
      bindingsCountByNode: options?.bindingsCountByNode ?? new Map(),
      focusRootId: null,
      readOnly: options?.readOnly ?? false,
      highlightedNodeId: null,
      onBatchMutate: undefined,
      onCreateNode: undefined,
      onUpdateNode: undefined,
      onMoveNode: undefined,
      onDeleteNode: undefined,
      onDeferNode: undefined,
      onDispatchToAde: undefined,
      onPromoteToArticle: undefined,
      onOpenDocument: undefined,
      onClickTag: undefined,
      onOpenMirrorPull: undefined,
      setFocusRootId: () => {},
      emptyLineHint: "",
    },
  };

  const keymapPlugin = createOutlineKeymapPlugin({
    latestRef,
    undoHandler: () => false,
    redoHandler: () => false,
    executeToggleTodo: (_pos, nodeId) => toggledTodos.push(nodeId ?? null),
    executeDeferNode: () => Promise.resolve(),
    executeToggleCollapse: () => {},
    executeAddOrFocusNote: () => {},
    executeProtectedDelete: (itemPos, nodeId) => {
      deletedNodes.push({ itemPos, nodeId });
    },
    setDeleteGuard: (guard) => deleteGuards.push(guard),
  });

  const doc = outlineSchema.topNodeType.create(null, items);
  const view = new EditorView(mount, {
    state: EditorState.create({
      doc,
      schema: outlineSchema,
      plugins: [keymapPlugin],
    }),
  });

  const pressKey = (
    key: string,
    modifiers?: {
      readonly shiftKey?: boolean | undefined;
      readonly altKey?: boolean | undefined;
      readonly metaKey?: boolean | undefined;
      readonly ctrlKey?: boolean | undefined;
    },
  ): boolean => {
    const event = new KeyboardEvent("keydown", {
      key,
      shiftKey: modifiers?.shiftKey ?? false,
      altKey: modifiers?.altKey ?? false,
      metaKey: modifiers?.metaKey ?? false,
      ctrlKey: modifiers?.ctrlKey ?? false,
      bubbles: true,
      cancelable: true,
    });
    let handled = false;
    view.someProp("handleKeyDown", (fn) => {
      if (fn(view, event)) {
        handled = true;
        return true;
      }
      return false;
    });
    return handled;
  };

  const setCaretInNode = (nodeId: string, offset: number, inNote = false): void => {
    const pos = findItemPosByNodeId(view.state.doc, nodeId);
    if (pos === null) throw new Error(`Node not found: ${nodeId}`);
    const item = view.state.doc.nodeAt(pos)!;
    if (inNote) {
      const note = findNoteInItem(item, pos);
      if (!note) throw new Error(`Note not found in ${nodeId}`);
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, note.pos + 1 + offset)),
      );
      return;
    }
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2 + offset)));
  };

  return {
    view,
    pressKey,
    setCaretInNode,
    deleteGuards,
    deletedNodes,
    toggledTodos,
    destroy: () => view.destroy(),
  };
}

describe("outline-commands headless ProseMirror EditorView keymap", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(() => {
    domEnv?.cleanup();
    domEnv = null;
  });

  it("indents under collapsed previous sibling (auto-expanding it) and outdents back cleanly", () => {
    const childA1 = createItemNode("a1", "Child A1");
    const itemA = createItemNode("a", "Parent A", { collapsed: true, children: [childA1] });
    const itemB = createItemNode("b", "Sibling B");
    const harness = createHarness([itemA, itemB]);

    try {
      harness.setCaretInNode("b", 3);
      expect(harness.pressKey("Tab")).toBe(true);

      // Root now has only item A; A is expanded and owns [a1, b]
      expect(harness.view.state.doc.childCount).toBe(1);
      const updatedA = harness.view.state.doc.child(0);
      expect(getOutlineItemAttrs(updatedA.attrs).collapsed).toBe(false);
      const aChildren = getChildOutlineItems(updatedA);
      expect(aChildren.map((c) => getOutlineItemAttrs(c.attrs).nodeId)).toEqual(["a1", "b"]);
      // Caret stays at relative offset 3 inside B
      expect(harness.view.state.selection.$from.parentOffset).toBe(3);

      // Outdent B back to root sibling after A
      expect(harness.pressKey("Tab", { shiftKey: true })).toBe(true);
      expect(harness.view.state.doc.childCount).toBe(2);
      expect(getOutlineItemAttrs(harness.view.state.doc.child(1).attrs).nodeId).toBe("b");
      expect(harness.view.state.selection.$from.parentOffset).toBe(3);
    } finally {
      harness.destroy();
    }
  });

  it("handles Enter at offset 0, mid-text split, end of expanded parent with children, and inside outlineNote", () => {
    const child1 = createItemNode("c1", "Existing child");
    const item1 = createItemNode("n1", "Hello world", {
      checked: false,
      note: "Subline note",
      children: [child1],
    });
    const item2 = createItemNode("n2", "Second line");
    const harness = createHarness([item1, item2]);

    try {
      // 1. Offset 0 on non-empty text inserts new empty item ABOVE
      harness.setCaretInNode("n2", 0);
      expect(harness.pressKey("Enter")).toBe(true);
      expect(harness.view.state.doc.childCount).toBe(3);
      expect(harness.view.state.doc.child(1).child(0).textContent).toBe("");
      expect(getOutlineItemAttrs(harness.view.state.doc.child(2).attrs).nodeId).toBe("n2");

      // 2. End of expanded item with children inserts new first child inheriting todo unchecked state
      harness.setCaretInNode("n1", "Hello world".length);
      expect(harness.pressKey("Enter")).toBe(true);
      const updatedN1 = harness.view.state.doc.child(0);
      const n1Children = getChildOutlineItems(updatedN1);
      expect(n1Children).toHaveLength(2);
      expect(n1Children[0]!.child(0).textContent).toBe("");
      expect(getOutlineItemAttrs(n1Children[0]!.attrs).checked).toBe(false);
      expect(getOutlineItemAttrs(n1Children[1]!.attrs).nodeId).toBe("c1");

      // 3. Enter inside outlineNote inserts sibling AFTER enclosing item (leaving note intact)
      harness.setCaretInNode("n1", 4, true);
      expect(harness.pressKey("Enter")).toBe(true);
      expect(harness.view.state.doc.childCount).toBe(4);
      expect(findNoteInItem(harness.view.state.doc.child(0), 0)?.node.textContent).toBe(
        "Subline note",
      );
      expect(harness.view.state.doc.child(1).child(0).textContent).toBe("");

      // 4. Mid-text split on n2 splits "Second line" -> "Second" + " line"
      harness.setCaretInNode("n2", 6);
      expect(harness.pressKey("Enter")).toBe(true);
      const n2Pos = findItemPosByNodeId(harness.view.state.doc, "n2")!;
      const n2Node = harness.view.state.doc.nodeAt(n2Pos)!;
      expect(n2Node.child(0).textContent).toBe("Second");
      const splitTrailing = harness.view.state.doc.nodeAt(n2Pos + n2Node.nodeSize)!;
      expect(splitTrailing.child(0).textContent).toBe(" line");
    } finally {
      harness.destroy();
    }
  });

  it("enforces Backspace merge guards for children, notes, and binding-protected nodes while merging plain siblings", () => {
    const guardedId = asOutlineNodeId("n_guarded");
    const parentWithChild = createItemNode("n_parent", "Has child", {
      children: [createItemNode("n_leaf", "Leaf")],
    });
    const plainPrev = createItemNode("n_prev", "Alpha ");
    const plainNext = createItemNode("n_next", "Beta");
    const boundNode = createItemNode("n_guarded", "Bound task", {
      sourceBindingId: "bnd_1",
    });
    const withNote = createItemNode("n_note", "Has note", { note: "" });

    const harness = createHarness([plainPrev, plainNext, parentWithChild, boundNode, withNote], {
      bindingsCountByNode: new Map([[guardedId, 2]]),
    });

    try {
      // 1. Plain sibling merges into previous paragraph at caret offset 0
      harness.setCaretInNode("n_next", 0);
      expect(harness.pressKey("Backspace")).toBe(true);
      expect(findItemPosByNodeId(harness.view.state.doc, "n_next")).toBeNull();
      const prevPos = findItemPosByNodeId(harness.view.state.doc, "n_prev")!;
      expect(harness.view.state.doc.nodeAt(prevPos)!.child(0).textContent).toBe("Alpha Beta");
      expect(harness.view.state.selection.$from.parentOffset).toBe("Alpha ".length);

      // 2. Node with children refuses merge on Backspace at offset 0
      harness.setCaretInNode("n_parent", 0);
      expect(harness.pressKey("Backspace")).toBe(true);
      expect(findItemPosByNodeId(harness.view.state.doc, "n_parent")).not.toBeNull();
      expect(findItemPosByNodeId(harness.view.state.doc, "n_leaf")).not.toBeNull();

      // 3. Binding-protected node triggers setDeleteGuard instead of merging
      harness.setCaretInNode("n_guarded", 0);
      expect(harness.pressKey("Backspace")).toBe(true);
      expect(findItemPosByNodeId(harness.view.state.doc, "n_guarded")).not.toBeNull();
      expect(harness.deleteGuards).toEqual([{ nodeId: "n_guarded", bindingCount: 2 }]);

      // 4. Empty outlineNote removes the note and moves caret to end of item paragraph
      harness.setCaretInNode("n_note", 0, true);
      expect(harness.pressKey("Backspace")).toBe(true);
      const noteItemPos = findItemPosByNodeId(harness.view.state.doc, "n_note")!;
      expect(findNoteInItem(harness.view.state.doc.nodeAt(noteItemPos)!, noteItemPos)).toBeNull();
      expect(harness.view.state.selection.$from.parentOffset).toBe("Has note".length);
    } finally {
      harness.destroy();
    }
  });

  it("swaps siblings cleanly with Alt+ArrowUp and Alt+ArrowDown while preserving cursor offset", () => {
    const harness = createHarness([
      createItemNode("first", "First item"),
      createItemNode("second", "Second item"),
      createItemNode("third", "Third item"),
    ]);

    try {
      harness.setCaretInNode("second", 4);
      expect(harness.pressKey("ArrowUp", { altKey: true })).toBe(true);
      expect(
        [0, 1, 2].map((i) => getOutlineItemAttrs(harness.view.state.doc.child(i).attrs).nodeId),
      ).toEqual(["second", "first", "third"]);
      expect(harness.view.state.selection.$from.parentOffset).toBe(4);

      // Moving up from index 0 is a safe boundary no-op
      expect(harness.pressKey("ArrowUp", { altKey: true })).toBe(true);
      expect(
        [0, 1, 2].map((i) => getOutlineItemAttrs(harness.view.state.doc.child(i).attrs).nodeId),
      ).toEqual(["second", "first", "third"]);

      // Move down twice to become last sibling
      expect(harness.pressKey("ArrowDown", { altKey: true })).toBe(true);
      expect(harness.pressKey("ArrowDown", { altKey: true })).toBe(true);
      expect(
        [0, 1, 2].map((i) => getOutlineItemAttrs(harness.view.state.doc.child(i).attrs).nodeId),
      ).toEqual(["first", "third", "second"]);
      expect(harness.view.state.selection.$from.parentOffset).toBe(4);
    } finally {
      harness.destroy();
    }
  });
});
