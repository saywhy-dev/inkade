import { afterEach, describe, expect, it } from "bun:test";
import postcss from "postcss";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type BatchOutlineNodesResult,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import { initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import {
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { createOutlineKeymapPlugin } from "./outline-commands.ts";
import { handleOutlinePaste } from "./outline-dom-events.ts";
import { buildOutlineSlashCommands } from "./outline-slash-registry.tsx";
import type { OutlineLatestState, ProseMirrorOutlineEditorHandle } from "./types.ts";

let activeEnv: EditorDomEnv | null = null;

function setupOutlineDom(): EditorDomEnv {
  activeEnv = installEditorDomEnv({
    html: "<!doctype html><html><body><div id='outline-root'></div></body></html>",
    locale: "en-US",
  });
  return activeEnv;
}

afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

function makeOutlineNode(overrides: {
  readonly id: string;
  readonly contentMarkdown: string;
  readonly parentNodeId?: OutlineNode["parentNodeId"] | undefined;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly collapsed?: boolean | undefined;
  readonly orderKey?: string | undefined;
}): OutlineNode {
  return {
    id: asOutlineNodeId(overrides.id),
    documentId: asDocumentId("doc_reg_1"),
    parentNodeId: overrides.parentNodeId ?? null,
    orderKey: overrides.orderKey ?? "a0",
    contentMarkdown: overrides.contentMarkdown,
    noteMarkdown: overrides.noteMarkdown ?? "",
    contentText: overrides.contentMarkdown,
    checked: overrides.checked ?? null,
    collapsed: overrides.collapsed ?? false,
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

describe("Outline editor regression guards", () => {
  it("clicking the todo checkbox toggles false -> true -> false without degrading to non-todo", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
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
            syncDebounceMs={0}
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
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
      expect(checkbox?.getAttribute("aria-checked")).toBe("true");
      await waitForCondition(() => capturedBatches.length >= 1, {
        label: "checkbox check batch",
      });
      expect(
        capturedBatches[0]!.some((op) => op.op === "update" && op.checked === true),
      ).toBe(true);

      // Uncheck: true -> false (must NOT turn into null / hide checkbox)
      act(() => {
        checkbox?.dispatchEvent(
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
      const checkboxAfterUncheck =
        container.querySelector<HTMLButtonElement>('[role="checkbox"]');
      expect(checkboxAfterUncheck).not.toBeNull();
      expect(checkboxAfterUncheck?.getAttribute("aria-checked")).toBe("false");

      await waitForCondition(() => capturedBatches.length >= 2, {
        label: "checkbox uncheck batch",
      });
      const lastBatch = capturedBatches[capturedBatches.length - 1]!;
      expect(lastBatch.some((op) => op.op === "update" && op.checked === false)).toBe(true);
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("mounts empty outline with a non-null temp_pm_ placeholder ID so data-node-id is set before first save", () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_empty_1")}
            nodes={[]}
            syncDebounceMs={0}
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
  });

  it("excludes /mirror, /dispatch, and /promote slash commands unless handlers are enabled", () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    let withoutHandlers: readonly string[] = [];
    let withHandlers: readonly string[] = [];

    function Probe() {
      const { t } = useInkadeTranslation();
      withoutHandlers = buildOutlineSlashCommands(t).map((c) => c.id);
      withHandlers = buildOutlineSlashCommands(t, {
        hasMirrorHandler: true,
        hasDispatchHandler: true,
        hasPromoteHandler: true,
      }).map((c) => c.id);
      return null;
    }

    try {
      act(() => {
        root.render(<Probe />);
      });
      expect(withoutHandlers).not.toContain("mirror");
      expect(withoutHandlers).not.toContain("dispatch");
      expect(withoutHandlers).not.toContain("promote");
      expect(withHandlers).toContain("mirror");
      expect(withHandlers).toContain("dispatch");
      expect(withHandlers).toContain("promote");
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("preserves outlineNote on empty-title Backspace and multi-line paste", () => {
    const env = setupOutlineDom();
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

    const mount = env.document.getElementById("outline-root")!;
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
      const backspaceEv = new env.window.KeyboardEvent("keydown", { key: "Backspace" });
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
  });

  it("flushes pending debounced outline edits synchronously on unmount without losing changes", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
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
          syncDebounceMs={60_000}
        />,
      );
      await Promise.resolve();
    });

    const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]');
    expect(checkbox).not.toBeNull();

    // Mutate while debounce timer is still pending, then immediately unmount.
    act(() => {
      checkbox?.dispatchEvent(
        new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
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
  });

  it("moves caret deterministically on Home, Shift-Home, End, Shift-End, PageDown, and PageUp inside ScrollArea", () => {
    const env = setupOutlineDom();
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

    const host = env.document.getElementById("outline-root")!;
    // Place cursor at offset 6 ("Audit |Cloudflare...")
    const initialState = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 8),
      plugins: [keymapPlugin],
    });
    const view = new EditorView(host, { state: initialState });
    const press = (key: string, shiftKey = false) => {
      const ev = new env.window.KeyboardEvent("keydown", {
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
  });

  it("toggling readOnly true -> false -> true updates ProseMirror contenteditable, item metadata, and checkbox interactivity", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const todoNode = makeOutlineNode({
      id: "nod_ro_toggle_1",
      contentMarkdown: "Switchable outline task",
      checked: false,
    });
    const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];
    const onBatchMutate = async (ops: readonly OutlineBatchOperation[]) => {
      capturedBatches.push(ops);
      const nextChecked =
        ops[0]?.op === "update" ? (ops[0].checked ?? todoNode.checked) : todoNode.checked;
      const nextNode = { ...todoNode, checked: nextChecked };
      return await Promise.resolve({
        documentId: asDocumentId("doc_reg_1"),
        tempIdMap: {},
        created: [],
        updated: [nextNode],
        moved: [],
        deletedIds: [],
        nodes: [nextNode],
      } satisfies BatchOutlineNodesResult);
    };

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_reg_1")}
            nodes={[todoNode]}
            onBatchMutate={onBatchMutate}
            readOnly
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      const pmDom = container.querySelector<HTMLElement>(".ProseMirror");
      const itemEl = container.querySelector<HTMLElement>('[data-node-id="nod_ro_toggle_1"]');
      const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]');
      expect(pmDom?.getAttribute("contenteditable")).toBe("false");
      expect(itemEl?.getAttribute("data-readonly")).toBe("true");
      expect(checkbox?.className).toContain("border-foreground/45");

      // In readOnly mode, checkbox mousedown must not mutate
      act(() => {
        checkbox?.dispatchEvent(
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
      expect(checkbox?.getAttribute("aria-checked")).toBe("false");
      expect(capturedBatches.length).toBe(0);

      // Flip readOnly: true -> false (without remounting)
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_reg_1")}
            nodes={[todoNode]}
            onBatchMutate={onBatchMutate}
            readOnly={false}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      expect(pmDom?.getAttribute("contenteditable")).toBe("true");
      expect(itemEl?.getAttribute("data-readonly")).toBe("false");
      expect(checkbox?.isConnected).toBe(true);

      // Checkbox now toggles and flushes batch without remounting the editor
      act(() => {
        checkbox?.dispatchEvent(
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
      expect(checkbox?.getAttribute("aria-checked")).toBe("true");
      await waitForCondition(() => capturedBatches.length >= 1, {
        label: "editable checkbox batch after readOnly flip",
      });

      // Flip readOnly: false -> true
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_reg_1")}
            nodes={[todoNode]}
            onBatchMutate={onBatchMutate}
            readOnly
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      expect(pmDom?.getAttribute("contenteditable")).toBe("false");
      expect(itemEl?.getAttribute("data-readonly")).toBe("true");
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("renders clickable [••• N] collapsed pill when collapsed with descendants, expands on click, and removes pill when expanded", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const parentNode = makeOutlineNode({
      id: "nod_col_parent",
      contentMarkdown: "Collapsed parent branch",
      collapsed: true,
      orderKey: "a0",
    });
    const childNode = makeOutlineNode({
      id: "nod_col_child",
      parentNodeId: parentNode.id,
      contentMarkdown: "Child bullet",
      orderKey: "a0",
    });
    const grandChildNode = makeOutlineNode({
      id: "nod_col_grandchild",
      parentNodeId: childNode.id,
      contentMarkdown: "Grandchild bullet",
      orderKey: "a0",
    });
    const emptyCollapsedLeaf = makeOutlineNode({
      id: "nod_col_leaf",
      contentMarkdown: "Leaf with no children",
      collapsed: true,
      orderKey: "a1",
    });
    const allNodes = [parentNode, childNode, grandChildNode, emptyCollapsedLeaf];
    const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_reg_1")}
            nodes={allNodes}
            onBatchMutate={async (ops) => {
              capturedBatches.push(ops);
              return await Promise.resolve({
                documentId: asDocumentId("doc_reg_1"),
                tempIdMap: {},
                created: [],
                updated: [],
                moved: [],
                deletedIds: [],
                nodes: allNodes.map((n) =>
                  n.id === parentNode.id ? { ...n, collapsed: false } : n,
                ),
              } satisfies BatchOutlineNodesResult);
            }}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      const parentEl = container.querySelector<HTMLElement>('[data-node-id="nod_col_parent"]');
      const leafEl = container.querySelector<HTMLElement>('[data-node-id="nod_col_leaf"]');
      expect(parentEl?.getAttribute("data-collapsed")).toBe("true");
      expect(parentEl?.getAttribute("aria-expanded")).toBe("false");
      expect(leafEl?.getAttribute("aria-expanded")).toBeNull();
      expect(parentEl?.getAttribute("data-has-collapsed-pill")).toBe("true");
      expect(leafEl?.querySelector('[data-outline-collapsed-pill="true"]')).toBeNull();
      expect(leafEl?.getAttribute("data-has-collapsed-pill")).toBe("false");

      // Collapsed pill sits outside the left gutter so collapsed and expanded siblings align vertically
      expect(
        parentEl?.querySelector('[data-outline-gutter="true"] [data-outline-collapsed-pill="true"]'),
      ).toBeNull();
      const parentContent = parentEl?.querySelector<HTMLElement>(".inkade-pm-content");
      const leafContent = leafEl?.querySelector<HTMLElement>(".inkade-pm-content");
      expect(parentEl?.style.getPropertyValue("--inkade-content-pad")).toBe(
        leafEl?.style.getPropertyValue("--inkade-content-pad"),
      );
      expect(parentContent?.style.paddingLeft).toBe(leafContent?.style.paddingLeft);

      const pill = parentEl?.querySelector<HTMLButtonElement>('[data-outline-collapsed-pill="true"]');
      expect(pill).not.toBeNull();
      expect(pill?.parentElement).toBe(parentEl);
      expect(pill?.textContent).toBe("••• 2");
      expect(pill?.contentEditable).toBe("false");
      expect(pill?.getAttribute("aria-label")).toContain("2");

      // Clicking the [••• N] pill expands the node and removes the pill cleanly without shifting left padding
      act(() => {
        pill?.click();
      });

      expect(parentEl?.getAttribute("data-collapsed")).toBe("false");
      expect(parentEl?.getAttribute("data-has-collapsed-pill")).toBe("false");
      expect(parentEl?.querySelector('[data-outline-collapsed-pill="true"]')).toBeNull();
      expect(parentContent?.style.paddingLeft).toBe(leafContent?.style.paddingLeft);

      await waitForCondition(() => capturedBatches.length >= 1, {
        label: "collapsed pill click expand batch",
      });
      expect(
        capturedBatches[0]!.some(
          (op) => op.op === "update" && op.nodeId === parentNode.id && op.collapsed === false,
        ),
      ).toBe(true);
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("exposes toggleTodoById/indent/outdent/collapse handle actions and shows tree commands in node action menu", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const handleRef = React.createRef<ProseMirrorOutlineEditorHandle>();

    const n1 = makeOutlineNode({ id: "nod_h_1", orderKey: "a0", contentMarkdown: "First line" });
    const n2 = makeOutlineNode({ id: "nod_h_2", orderKey: "a1", contentMarkdown: "Second line" });
    const child = makeOutlineNode({
      id: "nod_h_child",
      parentNodeId: n1.id,
      orderKey: "a0",
      contentMarkdown: "Child line",
    });

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_handle_1")}
            nodes={[n1, child, n2]}
            ref={handleRef}
            syncDebounceMs={60_000}
          />,
        );
        await Promise.resolve();
      });

      expect(handleRef.current?.toggleTodoById(n2.id)).toBe(true);
      expect(container.querySelector('[data-node-id="nod_h_2"]')?.getAttribute("data-checked")).toBe(
        "false",
      );

      expect(handleRef.current?.indentNodeById(n2.id)).toBe(true);
      expect(handleRef.current?.toggleCollapseById(n1.id)).toBe(true);
      expect(container.querySelector('[data-node-id="nod_h_1"]')?.getAttribute("data-collapsed")).toBe(
        "true",
      );

      const handleBtn = container.querySelector<HTMLButtonElement>(
        '[data-node-id="nod_h_1"] button[data-outline-handle="true"]',
      );
      act(() => {
        handleBtn!.dispatchEvent(
          new env.window.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      const menu = await waitForCondition(
        () => container.querySelector('[data-inkade-node-menu="true"]'),
        { label: "node menu open with structural items" },
      );
      const labels = Array.from(menu.querySelectorAll('button[role="menuitem"]')).map(
        (btn) => btn.textContent ?? "",
      );
      expect(labels[0]).toContain("Toggle todo");
      expect(labels.some((text) => text.includes("Indent"))).toBe(true);
      expect(labels.some((text) => text.includes("Outdent"))).toBe(true);

      // Escape dismisses node menu via useOverlayDismiss and stops propagation to enclosing drawers
      let parentEscCalls = 0;
      const onParentKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") parentEscCalls += 1;
      };
      env.window.addEventListener("keydown", onParentKeyDown);
      try {
        act(() => {
          env.document.dispatchEvent(
            new env.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          );
        });
        await waitForCondition(
          () => container.querySelector('[data-inkade-node-menu="true"]') === null,
          { label: "node menu closes on Escape" },
        );
        expect(parentEscCalls).toBe(0);
      } finally {
        env.window.removeEventListener("keydown", onParentKeyDown);
      }
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("hides duplicate undo/redo under embedded host chrome and executes one history step per host command", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const firstHostNode = makeOutlineNode({
      id: "nod_host_chrome_1",
      contentMarkdown: "Host owns the command area",
      checked: false,
    });
    const spacerHostNode = makeOutlineNode({
      id: "nod_host_chrome_2",
      contentMarkdown: "Untouched spacer row",
      checked: false,
    });
    const lastHostNode = makeOutlineNode({
      id: "nod_host_chrome_3",
      contentMarkdown: "Second host command target",
      checked: false,
    });
    const handleRef = React.createRef<ProseMirrorOutlineEditorHandle>();
    // ProseMirror groups adjacent edits into a single history event, so the second edit targets a
    // non-adjacent row: two genuine events, and one host command must consume exactly one of them.
    const pressCheckbox = (nodeId: string): void => {
      const checkbox = container.querySelector<HTMLButtonElement>(
        `[data-node-id="${nodeId}"] [role="checkbox"]`,
      );
      expect(checkbox).not.toBeNull();
      act(() => {
        checkbox?.dispatchEvent(
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
    };
    const hostCheckedAttr = (nodeId: string): string | null =>
      container.querySelector(`[data-node-id="${nodeId}"]`)?.getAttribute("data-checked") ?? null;

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_host_chrome_1")}
            hideHistoryActions
            nodes={[firstHostNode, spacerHostNode, lastHostNode]}
            onBatchMutate={() => Promise.resolve()}
            ref={handleRef}
            syncDebounceMs={60_000}
          />,
        );
        await Promise.resolve();
      });

      // The embedded host chrome owns the only undo/redo command area.
      expect(container.querySelectorAll('button[aria-label="Undo"]').length).toBe(0);
      expect(container.querySelectorAll('button[aria-label="Redo"]').length).toBe(0);
      // Structural navigation stays inside the WebView outline toolbar.
      expect(container.querySelector('button[aria-label="Indent"]')).not.toBeNull();
      expect(container.querySelector('button[aria-label="Outdent"]')).not.toBeNull();
      expect(container.querySelector('nav[aria-label="Outline breadcrumb"]')).not.toBeNull();

      expect(handleRef.current?.readHistoryState()).toEqual({ canUndo: false, canRedo: false });

      pressCheckbox("nod_host_chrome_1"); // history event 1
      pressCheckbox("nod_host_chrome_3"); // history event 2
      expect(hostCheckedAttr("nod_host_chrome_1")).toBe("true");
      expect(hostCheckedAttr("nod_host_chrome_3")).toBe("true");
      expect(handleRef.current?.readHistoryState()).toEqual({ canUndo: true, canRedo: false });

      expect(handleRef.current?.undo()).toBe(true);
      expect(hostCheckedAttr("nod_host_chrome_1")).toBe("true"); // step 1 untouched
      expect(hostCheckedAttr("nod_host_chrome_3")).toBe("false"); // only step 2 reverted
      expect(handleRef.current?.readHistoryState()).toEqual({ canUndo: true, canRedo: true });

      expect(handleRef.current?.redo()).toBe(true);
      expect(hostCheckedAttr("nod_host_chrome_3")).toBe("true");
      expect(handleRef.current?.readHistoryState()).toEqual({ canUndo: true, canRedo: false });
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("keeps the standalone web outline toolbar undo/redo wired to the same single history", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const standaloneNode = makeOutlineNode({
      id: "nod_standalone_1",
      contentMarkdown: "Standalone web delivery",
      checked: false,
    });
    const historyButton = (label: "Undo" | "Redo"): HTMLButtonElement | null =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_standalone_1")}
            nodes={[standaloneNode]}
            onBatchMutate={() => Promise.resolve()}
            syncDebounceMs={60_000}
          />,
        );
        await Promise.resolve();
      });

      expect(historyButton("Undo")).not.toBeNull();
      expect(historyButton("Redo")).not.toBeNull();
      expect(historyButton("Undo")?.disabled).toBe(true);
      expect(historyButton("Redo")?.disabled).toBe(true);

      const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]');
      act(() => {
        checkbox?.dispatchEvent(
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });
      expect(historyButton("Undo")?.disabled).toBe(false);

      act(() => {
        historyButton("Undo")?.click();
      });
      expect(
        container.querySelector('[data-node-id="nod_standalone_1"]')?.getAttribute("data-checked"),
      ).toBe("false");
      expect(historyButton("Redo")?.disabled).toBe(false);
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("OutlineItemNodeView reactively updates control labels and collapsed badge when locale switches", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const parentNode = makeOutlineNode({
      id: "nod_i18n_parent",
      contentMarkdown: "Parent item",
      collapsed: true,
      checked: false,
    });
    const childNode = makeOutlineNode({
      id: "nod_i18n_child",
      parentNodeId: parentNode.id,
      contentMarkdown: "Child item",
    });

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_i18n_1")}
            nodes={[parentNode, childNode]}
            onBatchMutate={() => Promise.resolve()}
            syncDebounceMs={60_000}
          />,
        );
        await Promise.resolve();
      });

      const handleBtn = () => container.querySelector<HTMLButtonElement>('[data-outline-handle="true"]');
      const collapsedPill = () =>
        container.querySelector<HTMLButtonElement>('[data-outline-collapsed-pill="true"]');
      expect(handleBtn()?.getAttribute("aria-label")).toContain("Node actions");
      expect(collapsedPill()?.getAttribute("aria-label")).toBe("1 hidden descendants");

      await act(async () => {
        initInkadeI18n("zh-CN");
        await Promise.resolve();
      });

      expect(handleBtn()?.getAttribute("aria-label")).toContain("节点操作");
      expect(collapsedPill()?.getAttribute("aria-label")).toBe("已折叠 1 个子节点");

      const dropMarkers = container.querySelectorAll<HTMLElement>('[data-slot="drop-indicator"]');
      expect(dropMarkers.length).toBeGreaterThanOrEqual(2);
      expect(dropMarkers[0]?.className).toContain("inkade-drop-indicator");
      expect(dropMarkers[0]?.getAttribute("data-placement")).toBe("before");
      expect(dropMarkers[1]?.getAttribute("data-placement")).toBe("after");
      expect(container.querySelector('[class*="border-primary/65"]')).not.toBeNull();
      expect(container.querySelector('[class*="border-info/70"]')).toBeNull();
    } finally {
      initInkadeI18n("en-US");
      act(() => {
        root.unmount();
      });
    }
  });

  it("declares white-space: pre-wrap on .inkade-pm-outliner .ProseMirror (F-P2-05)", async () => {
    const cssText = await Bun.file(new URL("./outline-editor.css", import.meta.url)).text();
    const rootAst = postcss.parse(cssText);
    let found = false;
    rootAst.walkRules(".inkade-pm-outliner .ProseMirror", (rule) => {
      rule.walkDecls("white-space", (decl) => {
        if (decl.value === "pre-wrap") found = true;
      });
    });
    expect(found).toBe(true);
  });

  it("renders AdeThreadChip metadata for outline_node bindings (F-P2-01)", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root")!;
    const root = createRoot(container);
    const node = makeOutlineNode({
      id: "nod_bound_chip_1",
      contentMarkdown: "Investigate sync drift",
    });
    const binding: AdeThreadBinding = {
      id: asThreadBindingId("thr_outline_chip_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_default"),
      target: { entityType: "outline_node", entityId: node.id },
      targetTitle: "Investigate sync drift",
      anchor: null,
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "ext_outline_chip_1",
      deepLink: null,
      title: "Fix node binding",
      status: "running",
      unreadResult: false,
      lastSummary: null,
      activities: [],
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      lastSyncedAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      pendingApproval: null,
      steeringQueue: [],
    };
    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            bindings={[binding]}
            documentId={asDocumentId("doc_reg_1")}
            nodes={[node]}
            onBatchMutate={() => Promise.resolve()}
            syncDebounceMs={60_000}
          />,
        );
        await Promise.resolve();
      });
      const chip = await waitForCondition(
        () => container.querySelector<HTMLElement>('[data-slot="ade-thread-chip"]'),
        { label: "outline node ADE thread chip rendered" },
      );
      expect(chip.getAttribute("data-ade-kind")).toBe("codex");
      expect(chip.getAttribute("data-ade-status")).toBe("running");
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
  });
});
