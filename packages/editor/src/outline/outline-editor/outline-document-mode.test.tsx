import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type OutlineNode,
} from "@inkade/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type ReactNamespace from "react";
import {
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";
import { outlineSchema } from "../outline-schema.ts";
import { createOutlineKeymapPlugin } from "./outline-commands.ts";
import { serializeDocumentModeOutlineSelection } from "./outline-copy.ts";
import { findItemPosByNodeId } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";

let activeEnv: EditorDomEnv | null = null;

function setupDom(): EditorDomEnv {
  activeEnv = installEditorDomEnv({
    html: "<!doctype html><html><body><div id='doc-mode-root'></div></body></html>",
    locale: "en-US",
  });
  return activeEnv;
}

afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

function makeNode(id: string, text: string, parentNodeId: OutlineNode["parentNodeId"] = null): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_doc_mode"),
    parentNodeId,
    orderKey: id,
    contentMarkdown: text,
    noteMarkdown: "",
    contentText: text,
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

function makeItem(nodeId: string, text: string, children: readonly ReturnType<typeof outlineSchema.nodes.outlineItem.create>[] = []) {
  return outlineSchema.nodes.outlineItem.create(
    {
      nodeId,
      checked: null,
      collapsed: false,
      authorType: "human",
      sourceBindingId: null,
      mirrorOfNodeId: null,
      rolledOverToDocId: null,
    },
    [
      outlineSchema.nodes.outlineParagraph.create(
        null,
        text ? [outlineSchema.text(text)] : [],
      ),
      ...children,
    ],
  );
}

describe("Outline document-flow behaviour preset", () => {
  it("marks top-level nodes as paragraph-like while retaining nested nodeIds", async () => {
    const env = setupDom();
    const container = env.document.getElementById("doc-mode-root")!;
    const root = createRoot(container);
    const nodes = [
      makeNode("nod_doc_root_1", "First paragraph"),
      makeNode("nod_doc_root_2", "Second paragraph"),
      makeNode("nod_doc_child", "Nested detail", asOutlineNodeId("nod_doc_root_2")),
    ];

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_doc_mode")}
            nodes={nodes}
            viewMode="document"
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });
      await waitForCondition(
        () => container.querySelectorAll('[data-outline-item][data-node-id]').length === 3,
        { label: "document-mode node views" },
      );

      const host = container.querySelector<HTMLElement>(".inkade-pm-outliner")!;
      expect(host.getAttribute("data-outline-view-mode")).toBe("document");
      const topLevel = container.querySelectorAll('[data-outline-item][data-document-top-level="true"]');
      expect(topLevel.length).toBe(2);
      expect(Array.from(topLevel).map((node) => node.getAttribute("data-node-id"))).toEqual([
        "nod_doc_root_1",
        "nod_doc_root_2",
      ]);
      const nested = container.querySelector<HTMLElement>('[data-node-id="nod_doc_child"]')!;
      expect(nested.getAttribute("data-document-top-level")).toBe("false");
      expect(nested.hasAttribute("data-outline-view-mode")).toBe(false);
      expect(container.querySelectorAll('[data-outline-view-mode="document"]')).toHaveLength(1);
    } finally {
      await act(async () => {
        await Promise.resolve();
        root.unmount();
      });
    }
  });

  it("keeps the default outline mode DOM contract unchanged", async () => {
    const env = setupDom();
    const container = env.document.getElementById("doc-mode-root")!;
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_doc_mode")}
            nodes={[makeNode("nod_outline_default", "Default mode")]}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });
      await waitForCondition(
        () => container.querySelector('[data-node-id="nod_outline_default"]') !== null,
        { label: "outline-mode node view" },
      );

      expect(
        container.querySelector<HTMLElement>(".inkade-pm-outliner")!.getAttribute("data-outline-view-mode"),
      ).toBe("outline");
      expect(
        container
          .querySelector<HTMLElement>('[data-node-id="nod_outline_default"]')!
          .getAttribute("data-document-top-level"),
      ).toBe("false");
    } finally {
      await act(async () => {
        await Promise.resolve();
        root.unmount();
      });
    }
  });

  it("guards top-level Tab in document mode but keeps outline-mode indent", () => {
    setupDom();
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const latestRef: ReactNamespace.RefObject<OutlineLatestState> = {
      current: {
        documentId: asDocumentId("doc_doc_mode"),
        nodes: [],
        activeNodes: [],
        activeById: new Map(),
        bindingsByNode: new Map(),
        bindingsCountByNode: new Map(),
        focusRootId: null,
        readOnly: false,
        viewMode: "document",
        highlightedNodeId: null,
        onBatchMutate: undefined,
        onDeferNode: undefined,
        onDispatchToAde: undefined,
        onPromoteToArticle: undefined,
        onOpenDocument: undefined,
        onClickTag: undefined,
        setFocusRootId: () => {},
        emptyLineHint: "",
      },
    };
    const plugin = createOutlineKeymapPlugin({
      latestRef,
      undoHandler: () => false,
      redoHandler: () => false,
      executeToggleTodo: () => {},
      executeDeferNode: () => Promise.resolve(),
      executeToggleCollapse: () => {},
      executeAddOrFocusNote: () => {},
      executeProtectedDelete: () => {},
      setDeleteGuard: () => {},
    });
    const doc = outlineSchema.topNodeType.create(null, [
      makeItem("nod_tab_1", "Top level"),
      makeItem("nod_tab_2", "Second level"),
    ]);
    const view = new EditorView(mount, {
      state: EditorState.create({ doc, schema: outlineSchema, plugins: [plugin] }),
    });
    const pressTab = (): void => {
      const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
      view.someProp("handleKeyDown", (fn) => fn(view, event));
    };
    try {
      const pos = findItemPosByNodeId(view.state.doc, "nod_tab_2")!;
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + 2)),
      );
      const before = JSON.stringify(view.state.doc.toJSON());
      pressTab();
      expect(JSON.stringify(view.state.doc.toJSON())).toBe(before);

      latestRef.current = { ...latestRef.current, viewMode: "outline" };
      pressTab();
      expect(JSON.stringify(view.state.doc.toJSON())).not.toBe(before);
    } finally {
      view.destroy();
      mount.remove();
    }
  });

  it("merges an empty top-level paragraph back into its previous paragraph on Backspace", () => {
    setupDom();
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const latestRef: ReactNamespace.RefObject<OutlineLatestState> = {
      current: {
        documentId: asDocumentId("doc_doc_mode"),
        nodes: [],
        activeNodes: [],
        activeById: new Map(),
        bindingsByNode: new Map(),
        bindingsCountByNode: new Map(),
        focusRootId: null,
        readOnly: false,
        viewMode: "document",
        highlightedNodeId: null,
        onBatchMutate: undefined,
        onDeferNode: undefined,
        onDispatchToAde: undefined,
        onPromoteToArticle: undefined,
        onOpenDocument: undefined,
        onClickTag: undefined,
        setFocusRootId: () => {},
        emptyLineHint: "",
      },
    };
    const plugin = createOutlineKeymapPlugin({
      latestRef,
      undoHandler: () => false,
      redoHandler: () => false,
      executeToggleTodo: () => {},
      executeDeferNode: () => Promise.resolve(),
      executeToggleCollapse: () => {},
      executeAddOrFocusNote: () => {},
      executeProtectedDelete: () => {},
      setDeleteGuard: () => {},
    });
    const doc = outlineSchema.topNodeType.create(null, [
      makeItem("nod_bs_1", "First paragraph"),
      makeItem("nod_bs_2", ""),
    ]);
    const view = new EditorView(mount, {
      state: EditorState.create({ doc, schema: outlineSchema, plugins: [plugin] }),
    });
    try {
      const emptyPos = findItemPosByNodeId(view.state.doc, "nod_bs_2")!;
      view.dispatch(
        view.state.tr.setSelection(TextSelection.create(view.state.doc, emptyPos + 2)),
      );
      const event = new KeyboardEvent("keydown", {
        key: "Backspace",
        bubbles: true,
        cancelable: true,
      });
      view.someProp("handleKeyDown", (fn) => fn(view, event));
      expect(view.state.doc.childCount).toBe(1);
      expect(view.state.doc.child(0).textContent).toBe("First paragraph");
    } finally {
      view.destroy();
      mount.remove();
    }
  });

  it("creates a sibling paragraph on Enter at the end of a top-level paragraph with children", () => {
    setupDom();
    const mount = document.createElement("div");
    document.body.appendChild(mount);
    const latestRef: ReactNamespace.RefObject<OutlineLatestState> = {
      current: {
        documentId: asDocumentId("doc_doc_mode"),
        nodes: [],
        activeNodes: [],
        activeById: new Map(),
        bindingsByNode: new Map(),
        bindingsCountByNode: new Map(),
        focusRootId: null,
        readOnly: false,
        viewMode: "document",
        highlightedNodeId: null,
        onBatchMutate: undefined,
        onDeferNode: undefined,
        onDispatchToAde: undefined,
        onPromoteToArticle: undefined,
        onOpenDocument: undefined,
        onClickTag: undefined,
        setFocusRootId: () => {},
        emptyLineHint: "",
      },
    };
    const plugin = createOutlineKeymapPlugin({
      latestRef,
      undoHandler: () => false,
      redoHandler: () => false,
      executeToggleTodo: () => {},
      executeDeferNode: () => Promise.resolve(),
      executeToggleCollapse: () => {},
      executeAddOrFocusNote: () => {},
      executeProtectedDelete: () => {},
      setDeleteGuard: () => {},
    });
    const doc = outlineSchema.topNodeType.create(null, [
      makeItem("nod_enter_1", "Parent paragraph", [makeItem("nod_enter_child", "Nested child")]),
    ]);
    const view = new EditorView(mount, {
      state: EditorState.create({ doc, schema: outlineSchema, plugins: [plugin] }),
    });
    try {
      const parentPos = findItemPosByNodeId(view.state.doc, "nod_enter_1")!;
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(view.state.doc, parentPos + 2 + "Parent paragraph".length),
        ),
      );
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      view.someProp("handleKeyDown", (fn) => fn(view, event));
      expect(view.state.doc.childCount).toBe(2);
      expect(view.state.doc.child(0).textContent).toContain("Nested child");
    } finally {
      view.destroy();
      mount.remove();
    }
  });

  it("serializes cross-node document copies as clean paragraphs with nested list indent", () => {
    setupDom();
    const child = makeItem("nod_copy_child", "Nested detail");
    const doc = outlineSchema.topNodeType.create(null, [
      makeItem("nod_copy_1", "First paragraph"),
      makeItem("nod_copy_2", "Second paragraph", [child]),
    ]);
    const selection = TextSelection.between(doc.resolve(2), doc.resolve(doc.content.size - 2));

    expect(serializeDocumentModeOutlineSelection(doc, selection)).toBe(
      "First paragraph\n\nSecond paragraph\n- Nested detail",
    );
    expect(serializeDocumentModeOutlineSelection(doc, selection)).not.toContain("- First paragraph");
  });
});
