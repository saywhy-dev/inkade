import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import { initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { createOutlineKeymapPlugin } from "./outline-commands.ts";
import { handleOutlinePaste } from "./outline-dom-events.ts";
import { buildOutlineSlashCommands } from "./outline-slash-registry.tsx";
import type { OutlineLatestState } from "./types.ts";

function setupDomGlobals() {
  const dom = new JSDOM("<!doctype html><html><body><div id='outline-root'></div></body></html>", {
    url: "http://localhost/",
  });
  const win = dom.window;
  const prev = {
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>)["IS_REACT_ACT_ENVIRONMENT"],
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    HTMLIFrameElement: globalThis.HTMLIFrameElement,
    SVGElement: globalThis.SVGElement,
    KeyboardEvent: globalThis.KeyboardEvent,
    MouseEvent: globalThis.MouseEvent,
    MutationObserver: globalThis.MutationObserver,
    getComputedStyle: globalThis.getComputedStyle,
    matchMedia: globalThis.matchMedia,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  const matchMediaStub = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  const emptyRect: DOMRect = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    toJSON: () => ({}),
  };
  const emptyRectList: DOMRectList = Object.assign([emptyRect], {
    item: (index: number) => (index === 0 ? emptyRect : null),
  });
  Object.assign(win, { matchMedia: matchMediaStub });
  Object.assign(win.Range.prototype, {
    getClientRects: () => emptyRectList,
    getBoundingClientRect: () => emptyRect,
  });
  Object.assign(win.HTMLElement.prototype, {
    getClientRects: () => emptyRectList,
    getBoundingClientRect: () => emptyRect,
  });
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    HTMLIFrameElement: win.HTMLIFrameElement,
    SVGElement: win.SVGElement,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    MutationObserver: win.MutationObserver,
    getComputedStyle: win.getComputedStyle.bind(win),
    matchMedia: matchMediaStub,
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  return {
    dom,
    restore: () => {
      Object.assign(globalThis, prev);
      win.close();
    },
  };
}

function makeOutlineNode(overrides: {
  readonly id: string;
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly orderKey?: string | undefined;
}): OutlineNode {
  return {
    id: asOutlineNodeId(overrides.id),
    documentId: asDocumentId("doc_reg_1"),
    parentNodeId: null,
    orderKey: overrides.orderKey ?? "a0",
    contentMarkdown: overrides.contentMarkdown,
    noteMarkdown: overrides.noteMarkdown ?? "",
    contentText: overrides.contentMarkdown,
    checked: overrides.checked ?? null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("Outline editor regression guards", () => {
  it("clicking the todo checkbox toggles false -> true -> false without degrading to non-todo", async () => {
    const env = setupDomGlobals();
    try {
      const container = env.dom.window.document.getElementById("outline-root")!;
      const root = createRoot(container);
      const todoNode = makeOutlineNode({
        id: "node_todo_1",
        contentMarkdown: "Buy milk",
        checked: false,
      });
      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

      try {
        await act(async () => {
          root.render(
            <ProseMirrorOutlineEditor
              documentId={asDocumentId("doc_reg_1")}
              nodes={[todoNode]}
              onBatchMutate={async (ops) => {
                capturedBatches.push(ops);
                return await Promise.resolve({
                  documentId: asDocumentId("doc_reg_1"),
                  tempIdMap: {},
                  created: [],
                  updated: [
                    {
                      ...todoNode,
                      checked:
                        ops[0]?.op === "update"
                          ? (ops[0].checked ?? todoNode.checked)
                          : todoNode.checked,
                    },
                  ],
                  moved: [],
                  deletedIds: [],
                  nodes: [
                    {
                      ...todoNode,
                      checked:
                        ops[0]?.op === "update"
                          ? (ops[0].checked ?? todoNode.checked)
                          : todoNode.checked,
                    },
                  ],
                } satisfies BatchOutlineNodesResult);
              }}
            />,
          );
          await Promise.resolve();
        });

        const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]');
        expect(checkbox).not.toBeNull();
        expect(checkbox?.getAttribute("aria-checked")).toBe("false");

        // Check: false -> true via mousedown (what OutlineItemNodeView attaches)
        act(() => {
          checkbox?.dispatchEvent(
            new env.dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
          );
        });
        expect(checkbox?.getAttribute("aria-checked")).toBe("true");
        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches.length).toBeGreaterThanOrEqual(1);
        expect(
          capturedBatches[0]!.some((op) => op.op === "update" && op.checked === true),
        ).toBe(true);

        // Uncheck: true -> false (must NOT turn into null / hide checkbox)
        act(() => {
          checkbox?.dispatchEvent(
            new env.dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
          );
        });
        const checkboxAfterUncheck =
          container.querySelector<HTMLButtonElement>('[role="checkbox"]');
        expect(checkboxAfterUncheck).not.toBeNull();
        expect(checkboxAfterUncheck?.getAttribute("aria-checked")).toBe("false");

        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches.length).toBeGreaterThanOrEqual(2);
        const lastBatch = capturedBatches[capturedBatches.length - 1]!;
        expect(lastBatch.some((op) => op.op === "update" && op.checked === false)).toBe(true);
      } finally {
        act(() => {
          root.unmount();
        });
      }
    } finally {
      env.restore();
    }
  });

  it("mounts empty outline with a non-null temp_pm_ placeholder ID so data-node-id is set before first save", () => {
    const env = setupDomGlobals();
    try {
      const container = env.dom.window.document.getElementById("outline-root")!;
      const root = createRoot(container);

      try {
        act(() => {
          root.render(
            <ProseMirrorOutlineEditor
              documentId={asDocumentId("doc_empty_1")}
              nodes={[]}
            />,
          );
        });

        const firstItem = container.querySelector(".inkade-pm-item");
        expect(firstItem).not.toBeNull();
        const nodeIdAttr = firstItem?.getAttribute("data-node-id");
        expect(nodeIdAttr).toBeTruthy();
        expect(nodeIdAttr?.startsWith("temp_pm_")).toBe(true);
      } finally {
        act(() => {
          root.unmount();
        });
      }
    } finally {
      env.restore();
    }
  });

  it("excludes /mirror slash command unless hasMirrorHandler is enabled", () => {
    const env = setupDomGlobals();
    try {
      const container = env.dom.window.document.getElementById("outline-root")!;
      const root = createRoot(container);
      let withoutMirror: readonly string[] = [];
      let withMirror: readonly string[] = [];

      function Probe() {
        const { t } = useInkadeTranslation();
        withoutMirror = buildOutlineSlashCommands(t).map((c) => c.id);
        withMirror = buildOutlineSlashCommands(t, { hasMirrorHandler: true }).map((c) => c.id);
        return null;
      }

      act(() => {
        root.render(<Probe />);
      });

      expect(withoutMirror).not.toContain("mirror");
      expect(withMirror).toContain("mirror");

      act(() => {
        root.unmount();
      });
    } finally {
      env.restore();
    }
  });

  it("preserves outlineNote on empty-title Backspace and multi-line paste", () => {
    const env = setupDomGlobals();
    try {
      const nodeWithNote = makeOutlineNode({
        id: "node_with_note",
        contentMarkdown: "",
        noteMarkdown: "Important note body",
        orderKey: "a0",
      });
      const secondNode = makeOutlineNode({
        id: "node_second",
        contentMarkdown: "Sibling",
        orderKey: "a1",
      });
      const doc = outlineToProseMirrorDoc([nodeWithNote, secondNode]);
      const protectedDeletes: string[] = [];
      const latestRef: React.RefObject<OutlineLatestState> = {
        current: {
          readOnly: false,
          documentId: asDocumentId("doc_reg_1"),
          nodes: [nodeWithNote, secondNode],
          activeNodes: [nodeWithNote, secondNode],
          activeById: new Map([
            [nodeWithNote.id, nodeWithNote],
            [secondNode.id, secondNode],
          ]),
          bindingsByNode: new Map(),
          bindingsCountByNode: new Map(),
          focusRootId: null,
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
          setFocusRootId: () => {},
          emptyLineHint: "",
        },
      };

      const keymapPlugin = createOutlineKeymapPlugin({
        latestRef,
        undoHandler: () => false,
        redoHandler: () => false,
        executeToggleTodo: () => {},
        executeDeferNode: async () => {},
        executeToggleCollapse: () => {},
        executeAddOrFocusNote: () => {},
        executeProtectedDelete: (_itemPos, id) => {
          protectedDeletes.push(id ?? "null");
        },
        setDeleteGuard: () => {},
      });

      const mount = env.dom.window.document.getElementById("outline-root")!;
      // Place cursor inside first item's empty outlineParagraph (pos = 2)
      const initialState = EditorState.create({
        doc,
        selection: TextSelection.create(doc, 2),
        plugins: [keymapPlugin],
      });
      const view = new EditorView(mount, { state: initialState });

      try {
        const keyHandler = keymapPlugin.props.handleKeyDown;
        expect(keyHandler).toBeDefined();
        const backspaceEv = new env.dom.window.KeyboardEvent("keydown", { key: "Backspace" });
        const handled = keyHandler!.call(keymapPlugin, view, backspaceEv);
        expect(handled).toBe(true);
        expect(protectedDeletes).toEqual([]);
        expect(view.state.doc.child(0).textContent).toContain("Important note body");

        // Multi-line paste onto empty paragraph must NOT erase its existing outlineNote
        const pasteEvent = {
          clipboardData: {
            getData: () => "- Child A\n- Child B",
          },
          preventDefault: () => {},
        } as unknown as ClipboardEvent;
        const pasted = handleOutlinePaste(view, pasteEvent, latestRef, () => {});
        expect(pasted).toBe(true);
        expect(view.state.doc.child(0).textContent).toContain("Important note body");
        expect(view.state.doc.textContent).toContain("Child A");
      } finally {
        view.destroy();
      }
    } finally {
      env.restore();
    }
  });

  it("flushes pending debounced outline edits synchronously on unmount without losing changes", async () => {
    const env = setupDomGlobals();
    try {
      const container = env.dom.window.document.getElementById("outline-root")!;
      const root = createRoot(container);
      const docId = asDocumentId("doc_unmount_flush");
      const todoNode = makeOutlineNode({
        id: "nod_unmount_1",
        contentMarkdown: "Initial task",
        checked: false,
      });

      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={docId}
            nodes={[todoNode]}
            onBatchMutate={(ops) => {
              capturedBatches.push(ops);
              return Promise.resolve({
                documentId: docId,
                tempIdMap: {},
                created: [],
                updated: [],
                moved: [],
                deletedIds: [],
                nodes: [todoNode],
              } satisfies BatchOutlineNodesResult);
            }}
          />,
        );
        await Promise.resolve();
      });

      const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]');
      expect(checkbox).not.toBeNull();

      // Mutate without waiting for the 280ms debounce timer, then immediately unmount
      act(() => {
        checkbox?.dispatchEvent(
          new env.dom.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
      expect(capturedBatches.length).toBe(0);

      act(() => {
        root.unmount();
      });

      expect(capturedBatches.length).toBe(1);
      expect(
        capturedBatches[0]!.some((op) => op.op === "update" && op.checked === true),
      ).toBe(true);
    } finally {
      env.restore();
    }
  });

  it("moves caret deterministically on Home, Shift-Home, End, Shift-End, PageDown, and PageUp inside ScrollArea", () => {
    const env = setupDomGlobals();
    try {
      const first = makeOutlineNode({
        id: "node_nav_1",
        contentMarkdown: "Audit Cloudflare Worker routes",
        orderKey: "a0",
      });
      const second = makeOutlineNode({
        id: "node_nav_2",
        contentMarkdown: "Second outline item for page navigation",
        orderKey: "a1",
      });
      const doc = outlineToProseMirrorDoc([first, second]);
      const latestRef: React.RefObject<OutlineLatestState> = {
        current: {
          readOnly: false,
          documentId: asDocumentId("doc_nav_1"),
          nodes: [first, second],
          activeNodes: [first, second],
          activeById: new Map([
            [first.id, first],
            [second.id, second],
          ]),
          bindingsByNode: new Map(),
          bindingsCountByNode: new Map(),
          focusRootId: null,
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
          setFocusRootId: () => {},
          emptyLineHint: "",
        },
      };

      const keymapPlugin = createOutlineKeymapPlugin({
        latestRef,
        undoHandler: () => false,
        redoHandler: () => false,
        executeToggleTodo: () => {},
        executeDeferNode: async () => {},
        executeToggleCollapse: () => {},
        executeAddOrFocusNote: () => {},
        executeProtectedDelete: () => {},
        setDeleteGuard: () => {},
      });

      const host = env.dom.window.document.getElementById("outline-root")!;
      // Place cursor at offset 6 ("Audit |Cloudflare...")
      const initialState = EditorState.create({
        doc,
        selection: TextSelection.create(doc, 8),
        plugins: [keymapPlugin],
      });
      const view = new EditorView(host, { state: initialState });
      const press = (key: string, shiftKey = false) => {
        const ev = new env.dom.window.KeyboardEvent("keydown", {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
        });
        view.someProp("handleKeyDown", (fn) => fn(view, ev));
      };

      try {
        expect(view.state.selection.$head.parentOffset).toBe(6);

        press("End");
        expect(view.state.selection.$head.parentOffset).toBe(first.contentMarkdown.length);

        press("Home");
        expect(view.state.selection.$head.parentOffset).toBe(0);

        press("End", true);
        expect(view.state.selection.from).toBe(2);
        expect(view.state.selection.to).toBe(2 + first.contentMarkdown.length);

        press("PageDown");
        expect(view.state.selection.$head.parent.textContent).toBe(second.contentMarkdown);

        press("PageUp");
        expect(view.state.selection.$head.parent.textContent).toBe(first.contentMarkdown);
      } finally {
        view.destroy();
      }
    } finally {
      env.restore();
    }
  });
});
