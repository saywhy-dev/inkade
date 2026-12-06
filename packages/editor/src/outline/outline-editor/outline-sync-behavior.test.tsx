import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type OutlineBatchOperation,
  type OutlineNode,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";

function makeNode(
  id: string,
  contentMarkdown: string,
  orderKey: string,
  parentNodeId: string | null = null,
  checked: boolean | null = null,
): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_sync_behavior"),
    parentNodeId: parentNodeId ? asOutlineNodeId(parentNodeId) : null,
    orderKey,
    contentMarkdown,
    noteMarkdown: "",
    contentText: contentMarkdown,
    checked,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-06T00:00:00.000Z",
    updatedAt: "2026-12-06T00:00:00.000Z",
  };
}

describe("Outline sync coordinator regressions", () => {
  let restoreDom: (() => void) | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    initInkadeI18n("en-US");
    const dom = new JSDOM("<!doctype html><html><body><div id='sync-root'></div></body></html>", {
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
      CSS: globalThis.CSS,
      getComputedStyle: globalThis.getComputedStyle,
      matchMedia: globalThis.matchMedia,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };
    const emptyRect: DOMRect = { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => ({}) };
    const emptyRectList: DOMRectList = Object.assign([emptyRect], { item: (i: number) => (i === 0 ? emptyRect : null) });
    const matchMediaStub = (query: string) => ({
      matches: false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    });
    Object.assign(win, { matchMedia: matchMediaStub });
    Object.assign(win.Range.prototype, { getClientRects: () => emptyRectList, getBoundingClientRect: () => emptyRect });
    Object.assign(win.HTMLElement.prototype, { getClientRects: () => emptyRectList, getBoundingClientRect: () => emptyRect });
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
      CSS: { escape: (v: string) => v },
      getComputedStyle: win.getComputedStyle.bind(win),
      matchMedia: matchMediaStub,
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
    restoreDom = () => {
      Object.assign(globalThis, prev);
      win.close();
    };
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
  });

  it("drains dirty current-scope ops serially before switching doc when external initialFocusRootId changes", async () => {
    const initialNodes = [
      makeNode("n1", "Parent One", "a0", null, false),
      makeNode("n2", "Parent Two", "a1"),
      makeNode("n2_child", "Inside Two", "a0", "n2"),
    ];
    let resolveFlush!: (v: BatchOutlineNodesResult) => void;
    const batchCalls: OutlineBatchOperation[][] = [];
    const onBatchMutate = async (ops: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult> => {
      batchCalls.push([...ops]);
      return new Promise<BatchOutlineNodesResult>((resolve) => {
        resolveFlush = resolve;
      });
    };

    const mountNode = document.getElementById("sync-root")!;
    root = createRoot(mountNode);
    act(() => {
      root!.render(
        <ProseMirrorOutlineEditor
          documentId={asDocumentId("doc_sync_behavior")}
          initialFocusRootId={null}
          nodes={initialNodes}
          onBatchMutate={onBatchMutate}
        />,
      );
    });

    const checkbox = mountNode.querySelector('[data-outline-item][data-node-id="n1"] [role="checkbox"]');
    expect(checkbox).not.toBeNull();
    act(() => {
      checkbox!.dispatchEvent(
        new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
    });

    act(() => {
      root!.render(
        <ProseMirrorOutlineEditor
          documentId={asDocumentId("doc_sync_behavior")}
          initialFocusRootId={asOutlineNodeId("n2")}
          nodes={initialNodes}
          onBatchMutate={onBatchMutate}
        />,
      );
    });

    expect(batchCalls.length).toBe(1);
    expect(batchCalls[0]!.some((op) => op.op === "update" && op.nodeId === "n1" && op.checked === true)).toBe(true);
    // Still displaying root scope (n1 remains mounted) until the current-scope drain settles
    expect(mountNode.querySelector('[data-outline-item][data-node-id="n1"]')).not.toBeNull();

    await act(async () => {
      resolveFlush({
        documentId: asDocumentId("doc_sync_behavior"),
        tempIdMap: {},
        created: [],
        updated: [{ ...initialNodes[0]!, checked: true }],
        moved: [],
        deletedIds: [],
        nodes: [{ ...initialNodes[0]!, checked: true }, initialNodes[1]!, initialNodes[2]!],
      });
      await Promise.resolve();
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(mountNode.querySelector('[data-outline-item][data-node-id="n1"]')).toBeNull();
    expect(mountNode.querySelector('[data-outline-item][data-node-id="n2_child"]')).not.toBeNull();
  });

  it("scrolls highlightedNodeId once without re-scrolling when SSE updates nodes", () => {
    const scrolledNodeIds: Array<string | null> = [];
    Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolledNodeIds.push(this.getAttribute("data-node-id"));
      },
    });

    const baseNodes = [makeNode("n1", "Item 1", "a0"), makeNode("n2", "Item 2", "a1")];
    const mountNode = document.getElementById("sync-root")!;
    root = createRoot(mountNode);

    act(() => {
      root!.render(
        <ProseMirrorOutlineEditor
          documentId={asDocumentId("doc_sync_behavior")}
          highlightedNodeId={asOutlineNodeId("n1")}
          nodes={baseNodes}
        />,
      );
    });
    expect(scrolledNodeIds).toEqual(["n1"]);

    act(() => {
      root!.render(
        <ProseMirrorOutlineEditor
          documentId={asDocumentId("doc_sync_behavior")}
          highlightedNodeId={asOutlineNodeId("n1")}
          nodes={[baseNodes[0]!, { ...baseNodes[1]!, contentMarkdown: "Item 2 SSE", contentText: "Item 2 SSE" }]}
        />,
      );
    });
    expect(scrolledNodeIds).toEqual(["n1"]);

    act(() => {
      root!.render(
        <ProseMirrorOutlineEditor
          documentId={asDocumentId("doc_sync_behavior")}
          highlightedNodeId={asOutlineNodeId("n2")}
          nodes={baseNodes}
        />,
      );
    });
    expect(scrolledNodeIds).toEqual(["n1", "n2"]);
  });
});
