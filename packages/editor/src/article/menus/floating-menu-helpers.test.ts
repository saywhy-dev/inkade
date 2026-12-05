import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import Image from "@tiptap/extension-image";
import NodeRange, { NodeRangeSelection } from "@tiptap/extension-node-range";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { Editor, Node, type Extensions } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { JSDOM } from "jsdom";
import {
  BUBBLE_MENU_PLUGIN_KEYS,
  hideAllEditorBubbleMenus,
  isEditorDragging,
  resolveEditorScrollTarget,
  shouldHideDragHandleForSelection,
  shouldShowSelectionBubble,
} from "./floating-menu-helpers.ts";

const StubMathBlock = Node.create({
  name: "inkadeMathBlock",
  group: "block",
  atom: true,
  selectable: true,
  parseHTML() {
    return [{ tag: 'div[data-type="inkade-math-block"]' }];
  },
  renderHTML() {
    return ["div", { "data-type": "inkade-math-block" }];
  },
});

function createTestExtensions(): Extensions {
  return [
    StarterKit,
    Image,
    StubMathBlock,
    NodeRange.configure({ key: "Mod" }),
  ];
}

function withDomEditor(
  content: string,
  run: (editor: Editor, dom: JSDOM) => void,
  setupHtml?: (dom: JSDOM) => HTMLElement,
): void {
  const dom = new JSDOM("<!doctype html><body><div id='mount'></div></body>");
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    DOMParser: globalThis.DOMParser,
    MutationObserver: globalThis.MutationObserver,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    DOMParser: dom.window.DOMParser,
    MutationObserver: dom.window.MutationObserver,
  });

  try {
    const defaultMount = dom.window.document.getElementById("mount");
    if (!defaultMount) throw new Error("Missing #mount element");
    const mount = setupHtml ? setupHtml(dom) : defaultMount;
    const editor = new Editor({
      element: mount,
      extensions: createTestExtensions(),
      content,
    });
    try {
      run(editor, dom);
    } finally {
      editor.destroy();
    }
  } finally {
    Object.assign(globalThis, prevGlobals);
    dom.window.close();
  }
}

describe("floating-menu-helpers", () => {
  it("hides drag handle only for non-empty TextSelection, preserving NodeSelection and NodeRangeSelection", () => {
    withDomEditor("<p>First block</p><p>Second block</p>", (editor) => {
      const { doc } = editor.state;

      const emptyText = TextSelection.create(doc, 2, 2);
      expect(shouldHideDragHandleForSelection(emptyText)).toBe(false);

      const nonEmptyText = TextSelection.create(doc, 2, 6);
      expect(shouldHideDragHandleForSelection(nonEmptyText)).toBe(true);

      const firstBlockPos = 0;
      const firstNode = doc.child(0);
      const nodeSel = NodeSelection.create(doc, firstBlockPos);
      expect(shouldHideDragHandleForSelection(nodeSel)).toBe(false);

      const rangeSel = NodeRangeSelection.create(doc, 0, firstNode.nodeSize + 2, 0);
      expect(shouldHideDragHandleForSelection(rangeSel)).toBe(false);
    });
  });

  it("uses shouldShowSelectionBubble as the single source of truth across selection types and guards", () => {
    withDomEditor(
      [
        "<p>Hello world</p>",
        "<p>   </p>",
        "<pre><code>const x = 1;</code></pre>",
        '<img src="https://example.com/a.png" />',
        '<div data-type="inkade-math-block"></div>',
        "<p>Second paragraph</p>",
      ].join(""),
      (editor) => {
        // Non-empty TextSelection shows bubble unless disabled or dragging
        editor.commands.setTextSelection({ from: 2, to: 6 });
        expect(shouldShowSelectionBubble(editor, false)).toBe(true);
        expect(shouldShowSelectionBubble(editor, true)).toBe(false);

        editor.view.dragging = { slice: editor.state.selection.content(), move: true };
        expect(isEditorDragging(editor)).toBe(true);
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);
        editor.view.dragging = null;

        // Empty selection hides bubble
        editor.commands.setTextSelection(2);
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);

        // NodeSelection on a paragraph (post block-drop) must NEVER show BubbleMenu
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 0)),
        );
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);

        // Multi-block marquee NodeRangeSelection with text shows BubbleMenu
        const { doc } = editor.state;
        const firstEnd = doc.child(0).nodeSize;
        const lastEnd = doc.content.size;
        editor.view.dispatch(
          editor.state.tr.setSelection(NodeRangeSelection.create(doc, 0, lastEnd - 1, 0)),
        );
        expect(shouldShowSelectionBubble(editor, false)).toBe(true);

        // Whitespace-only paragraph hides bubble
        const wsStart = firstEnd + 1;
        editor.commands.setTextSelection({ from: wsStart, to: wsStart + 2 });
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);

        // Code block text hides bubble
        let codeTextFrom = -1;
        let mathBlockPos = -1;
        let imagePos = -1;
        doc.descendants((node, pos) => {
          if (node.type.name === "codeBlock" && codeTextFrom === -1) {
            codeTextFrom = pos + 1;
          }
          if (node.type.name === "image" && imagePos === -1) {
            imagePos = pos;
          }
          if (node.type.name === "inkadeMathBlock" && mathBlockPos === -1) {
            mathBlockPos = pos;
          }
        });
        expect(codeTextFrom).toBeGreaterThan(0);
        editor.commands.setTextSelection({ from: codeTextFrom, to: codeTextFrom + 4 });
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);

        // Image and math block selections hide bubble
        editor.commands.setNodeSelection(imagePos);
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);

        editor.commands.setNodeSelection(mathBlockPos);
        expect(shouldShowSelectionBubble(editor, false)).toBe(false);
      },
    );
  });

  it("hides all bubble menus in one non-history transaction", () => {
    withDomEditor("<p>Alpha beta</p>", (editor) => {
      const seenMeta: Array<Record<string, unknown>> = [];
      editor.on("transaction", ({ transaction }) => {
        seenMeta.push({
          selection: transaction.getMeta(BUBBLE_MENU_PLUGIN_KEYS.selection),
          link: transaction.getMeta(BUBBLE_MENU_PLUGIN_KEYS.link),
          table: transaction.getMeta(BUBBLE_MENU_PLUGIN_KEYS.table),
          addToHistory: transaction.getMeta("addToHistory"),
        });
      });

      hideAllEditorBubbleMenus(editor);

      expect(seenMeta).toHaveLength(1);
      expect(seenMeta[0]).toEqual({
        selection: "hide",
        link: "hide",
        table: "hide",
        addToHistory: false,
      });
    });
  });

  it("resolves ScrollArea viewport first, then scrollable ancestor, then window", () => {
    withDomEditor(
      "<p>Inside scroll area</p>",
      (editor, dom) => {
        const expected = dom.window.document.getElementById("viewport");
        if (!expected) throw new Error("Missing #viewport");
        expect(resolveEditorScrollTarget(editor)).toBe(expected);
      },
      (dom) => {
        const outer = dom.window.document.createElement("div");
        outer.style.overflowY = "scroll";
        const viewport = dom.window.document.createElement("div");
        viewport.id = "viewport";
        viewport.setAttribute("data-slot", "viewport");
        viewport.setAttribute("data-control-ui", "scroll-area");
        const inner = dom.window.document.createElement("div");
        viewport.appendChild(inner);
        outer.appendChild(viewport);
        dom.window.document.body.appendChild(outer);
        return inner;
      },
    );

    withDomEditor(
      "<p>Inside scrollable div</p>",
      (editor, dom) => {
        const expected = dom.window.document.getElementById("scroller");
        if (!expected) throw new Error("Missing #scroller");
        expect(resolveEditorScrollTarget(editor)).toBe(expected);
      },
      (dom) => {
        const scroller = dom.window.document.createElement("div");
        scroller.id = "scroller";
        scroller.style.overflowY = "auto";
        const inner = dom.window.document.createElement("div");
        scroller.appendChild(inner);
        dom.window.document.body.appendChild(scroller);
        return inner;
      },
    );

    withDomEditor("<p>Plain root</p>", (editor, dom) => {
      expect(resolveEditorScrollTarget(editor)).toBe(dom.window as unknown as Window);
    });
  });

  it("wires instant rAF scroll tracking and resizeDelay={0} across all 3 TipTap BubbleMenus", () => {
    for (const file of [
      "TableFloatingToolbar.tsx",
      "EditorBubbleMenu.tsx",
      "LinkBubblePopover.tsx",
    ]) {
      const src = readFileSync(path.resolve(import.meta.dir, file), "utf8");
      expect(src).toContain("useInstantBubbleScrollSync");
      expect(src).toContain("resizeDelay={0}");
    }
  });
});
