import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { history } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { JSDOM } from "jsdom";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { createOutlineLivePreviewPlugin } from "./outline-live-preview.ts";
import { findEnclosingOutlineItem, findItemPosByNodeId, findNoteInItem } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";
import { useOutlineSync } from "./use-outline-sync.ts";

class DomRectPolyfill {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  constructor(x = 0, y = 0, width = 0, height = 0) {
    this.x = x;
    this.y = y;
    this.width = width;
    this.height = height;
    this.left = x;
    this.top = y;
    this.right = x + width;
    this.bottom = y + height;
  }
  toJSON() {
    return {
      x: this.x,
      y: this.y,
      width: this.width,
      height: this.height,
      top: this.top,
      right: this.right,
      bottom: this.bottom,
      left: this.left,
    };
  }
}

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
    DOMRect: (globalThis as Record<string, unknown>)["DOMRect"],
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
  const emptyRect = new DomRectPolyfill(0, 0, 100, 20) as unknown as DOMRect;
  const emptyRectList: DOMRectList = Object.assign([emptyRect], {
    item: (index: number) => (index === 0 ? emptyRect : null),
  });
  Object.assign(win, { matchMedia: matchMediaStub, DOMRect: DomRectPolyfill });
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
    DOMRect: DomRectPolyfill,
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

function makeNode(overrides: {
  readonly id: string;
  readonly parentNodeId?: string | null | undefined;
  readonly orderKey?: string | undefined;
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly authorType?: "human" | "agent" | undefined;
}): OutlineNode {
  return {
    id: asOutlineNodeId(overrides.id),
    documentId: asDocumentId("doc_pr10"),
    parentNodeId: overrides.parentNodeId ? asOutlineNodeId(overrides.parentNodeId) : null,
    orderKey: overrides.orderKey ?? "a0",
    contentMarkdown: overrides.contentMarkdown,
    noteMarkdown: overrides.noteMarkdown ?? "",
    contentText: overrides.contentMarkdown,
    noteText: overrides.noteMarkdown ?? "",
    checked: overrides.checked ?? null,
    collapsed: false,
    authorType: overrides.authorType ?? "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface SyncHarnessHandle {
  readonly view: EditorView;
  readonly pendingFlushRef: React.RefObject<boolean>;
  readonly inFlightBatchRef: React.RefObject<boolean>;
  readonly lastSyncedNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly requestFocusRootChange: (
    nextId: OutlineNodeId | null,
    options?: { readonly notifyParent?: boolean | undefined },
  ) => Promise<void>;
}

function createSyncHarness(
  mount: HTMLDivElement,
  initialNodes: readonly OutlineNode[],
  initialFocusRootId: OutlineNodeId | null,
  onBatchMutate?: (
    ops: readonly OutlineBatchOperation[],
  ) => Promise<BatchOutlineNodesResult | void> | void,
) {
  const container = document.createElement("div");
  mount.appendChild(container);
  const root = createRoot(container);

  let handle: SyncHarnessHandle | null = null;
  let viewInstance: EditorView | null = null;

  function Harness(props: {
    readonly nodes: readonly OutlineNode[];
    readonly focusRootId: OutlineNodeId | null;
    readonly onFocusRootCommit?: (nextId: OutlineNodeId | null) => void;
  }) {
    const viewRef = useRef<EditorView | null>(viewInstance);
    const editorHostRef = useRef<HTMLDivElement | null>(mount);
    const metaSlotsMapRef = useRef<Map<string, HTMLElement>>(new Map());
    const lastSyncedNodesRef = useRef<readonly OutlineNode[]>(initialNodes);
    const pendingFlushRef = useRef<boolean>(false);
    const inFlightBatchRef = useRef<boolean>(false);
    const inFlightPromiseRef = useRef<Promise<BatchOutlineNodesResult | null> | null>(null);
    const isApplyingExternalRef = useRef<boolean>(false);

    const activeNodes = props.nodes.filter((n) => n.deletedAt === null);
    const latestRef = useRef<OutlineLatestState>({
      documentId: asDocumentId("doc_pr10"),
      nodes: props.nodes,
      activeNodes,
      activeById: new Map(activeNodes.map((n) => [n.id, n])),
      bindingsByNode: new Map(),
      bindingsCountByNode: new Map(),
      focusRootId: props.focusRootId,
      readOnly: false,
      highlightedNodeId: null,
      onBatchMutate,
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
    });
    latestRef.current = {
      ...latestRef.current,
      nodes: props.nodes,
      activeNodes,
      activeById: new Map(activeNodes.map((n) => [n.id, n])),
      focusRootId: props.focusRootId,
      onBatchMutate,
    };

    const sync = useOutlineSync({
      viewRef,
      editorHostRef,
      metaSlotsMapRef,
      lastSyncedNodesRef,
      pendingFlushRef,
      inFlightBatchRef,
      inFlightPromiseRef,
      isApplyingExternalRef,
      latestRef,
      nodes: props.nodes,
      bindings: [],
      focusRootId: props.focusRootId,
      syncFragmentName: "outline",
      onCommitFocusRootId: (nextId) => {
        props.onFocusRootCommit?.(nextId);
      },
    });

    if (!viewInstance) {
      const initialDoc = outlineToProseMirrorDoc(initialNodes, initialFocusRootId, outlineSchema);
      const state = EditorState.create({
        doc: initialDoc,
        schema: outlineSchema,
        plugins: [
          history(),
          createOutlineLivePreviewPlugin({
            metaSlots: metaSlotsMapRef.current,
            needsMetaSlot: () => false,
            getHighlightedNodeId: () => null,
            getEmptyLineHint: () => null,
          }),
        ],
      });
      viewInstance = new EditorView(mount, {
        state,
        dispatchTransaction: (tr) => {
          const nextState = viewInstance!.state.apply(tr);
          viewInstance!.updateState(nextState);
          if (!isApplyingExternalRef.current && tr.docChanged) {
            sync.scheduleFlush(false);
          }
        },
      });
      viewRef.current = viewInstance;
    }

    handle = {
      view: viewInstance,
      pendingFlushRef,
      inFlightBatchRef,
      lastSyncedNodesRef,
      requestFocusRootChange: sync.requestFocusRootChange,
    };

    return null;
  }

  let currentFocus = initialFocusRootId;
  let currentNodes = initialNodes;

  const renderState = (nextNodes: readonly OutlineNode[], nextFocus: OutlineNodeId | null) => {
    currentNodes = nextNodes;
    currentFocus = nextFocus;
    root.render(
      <Harness
        focusRootId={currentFocus}
        nodes={currentNodes}
        onFocusRootCommit={(committed) => {
          renderState(currentNodes, committed);
        }}
      />,
    );
  };

  act(() => {
    renderState(initialNodes, initialFocusRootId);
  });

  return {
    getHandle: () => handle!,
    getFocusRootId: () => currentFocus,
    rerender: (nextNodes: readonly OutlineNode[], nextFocus: OutlineNodeId | null = currentFocus) => {
      act(() => {
        renderState(nextNodes, nextFocus);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      viewInstance?.destroy();
    },
  };
}

function getMountDiv(doc: Document): HTMLDivElement {
  return doc.getElementById("outline-root") as HTMLDivElement;
}

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("PR-10 Outline single-writer sync fixes", () => {
  it("flushes pending edits under prior scope before zooming in, without deleting siblings or cloning nodes", async () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const rootA = makeNode({ id: "root_a", orderKey: "a0", contentMarkdown: "Root A" });
      const childA1 = makeNode({
        id: "child_a1",
        parentNodeId: "root_a",
        orderKey: "a0",
        contentMarkdown: "Child initial",
      });
      const rootB = makeNode({ id: "root_b", orderKey: "a1", contentMarkdown: "Root B" });

      let serverNodes: OutlineNode[] = [rootA, childA1, rootB];
      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

      const harness = createSyncHarness(mount, serverNodes, null, async (ops) => {
        capturedBatches.push(ops);
        for (const op of ops) {
          if (op.op === "update" && op.nodeId === childA1.id && op.contentMarkdown !== undefined) {
            serverNodes = serverNodes.map((n) =>
              n.id === childA1.id ? { ...n, contentMarkdown: op.contentMarkdown! } : n,
            );
          }
        }
        return await Promise.resolve({
          documentId: asDocumentId("doc_pr10"),
          tempIdMap: {},
          created: [],
          updated: serverNodes.filter((n) => n.id === childA1.id),
          moved: [],
          deletedIds: [],
          nodes: serverNodes,
        } satisfies BatchOutlineNodesResult);
      });

      try {
        const { view, requestFocusRootChange } = harness.getHandle();
        const childPos = findItemPosByNodeId(view.state.doc, "child_a1")!;

        // Edit child_a1 -> pendingFlush is true while 280ms debounce is pending
        act(() => {
          const paraSize = view.state.doc.nodeAt(childPos)!.child(0).content.size;
          view.dispatch(view.state.tr.insertText("Child edited", childPos + 2, childPos + 2 + paraSize));
        });
        expect(harness.getHandle().pendingFlushRef.current).toBe(true);

        // Immediately zoom into root_a before debounce fires
        await act(async () => {
          await requestFocusRootChange(asOutlineNodeId("root_a"));
          await Promise.resolve();
        });

        expect(capturedBatches).toHaveLength(1);
        expect(capturedBatches[0]).toEqual([
          {
            op: "update",
            nodeId: asOutlineNodeId("child_a1"),
            contentMarkdown: "Child edited",
          },
        ]);

        // Zoomed doc displays edited child_a1, and root_b was never deleted
        expect(findItemPosByNodeId(view.state.doc, "root_a")).toBeNull();
        expect(findItemPosByNodeId(view.state.doc, "root_b")).toBeNull();
        const zoomedChildPos = findItemPosByNodeId(view.state.doc, "child_a1");
        expect(zoomedChildPos).not.toBeNull();
        expect(view.state.doc.nodeAt(zoomedChildPos!)!.child(0).textContent).toBe("Child edited");
        expect(serverNodes.some((n) => n.id === "root_b")).toBe(true);
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });

  it("discards stale in-flight scope acks when focusRootId advances while a batch is in flight", async () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const rootA = makeNode({ id: "root_a", orderKey: "a0", contentMarkdown: "Root A" });
      const childA1 = makeNode({
        id: "child_a1",
        parentNodeId: "root_a",
        orderKey: "a0",
        contentMarkdown: "Child A1",
      });
      const rootB = makeNode({ id: "root_b", orderKey: "a1", contentMarkdown: "Root B" });
      const initialNodes = [rootA, childA1, rootB];

      const deferredBatch = createDeferred<BatchOutlineNodesResult>();
      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

      const harness = createSyncHarness(
        mount,
        initialNodes,
        asOutlineNodeId("root_a"),
        async (ops) => {
          capturedBatches.push(ops);
          return deferredBatch.promise;
        },
      );

      try {
        const { view } = harness.getHandle();
        const childPos = findItemPosByNodeId(view.state.doc, "child_a1")!;

        // Add unsaved child under zoomed root_a
        act(() => {
          const itemType = outlineSchema.nodes["outlineItem"];
          const paraType = outlineSchema.nodes["outlineParagraph"];
          const newItem = itemType.create(
            {
              nodeId: "temp_zoom_child",
              checked: null,
              collapsed: false,
              authorType: "human",
              sourceBindingId: null,
              mirrorOfNodeId: null,
              rolledOverToDocId: null,
            },
            [paraType.create(null, [outlineSchema.text("Temp zoomed")])],
          );
          view.dispatch(
            view.state.tr.insert(childPos + view.state.doc.nodeAt(childPos)!.nodeSize, newItem),
          );
        });

        // Trigger debounce so batch is in-flight
        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches).toHaveLength(1);
        expect(harness.getHandle().inFlightBatchRef.current).toBe(true);

        // Force scope switch back to null BEFORE the old zoomed batch resolves
        harness.rerender(initialNodes, null);
        expect(findItemPosByNodeId(view.state.doc, "root_b")).not.toBeNull();

        // Stale ack resolves with tempIdMap & partial nodes missing root_b -> MUST be discarded
        await act(async () => {
          deferredBatch.resolve({
            documentId: asDocumentId("doc_pr10"),
            tempIdMap: { temp_zoom_child: asOutlineNodeId("nod_stale") },
            created: [],
            updated: [],
            moved: [],
            deletedIds: [],
            nodes: [rootA, childA1],
          });
          await Promise.resolve();
          await Promise.resolve();
        });

        // lastSyncedNodesRef must still contain root_b and never trigger root_b deletes
        expect(
          harness.getHandle().lastSyncedNodesRef.current.some((n) => n.id === "root_b"),
        ).toBe(true);
        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        const allOps = capturedBatches.flat();
        expect(allOps.some((op) => op.op === "delete")).toBe(false);
        expect(findItemPosByNodeId(view.state.doc, "root_b")).not.toBeNull();
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });

  it("preserves human caret position & offset in N1 (and inside outlineNote) when external SSE updates N2", () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const n1 = makeNode({
        id: "n1",
        orderKey: "a0",
        contentMarkdown: "Alpha beta",
        noteMarkdown: "Note hello",
      });
      const n2 = makeNode({
        id: "n2",
        orderKey: "a1",
        contentMarkdown: "Agent old",
        authorType: "agent",
      });

      const harness = createSyncHarness(mount, [n1, n2], null);
      try {
        const { view } = harness.getHandle();
        view.focus();
        const n1Pos = findItemPosByNodeId(view.state.doc, "n1")!;
        act(() => {
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, n1Pos + 2 + 5)));
        });

        // SSE updates N2 and inserts N3 above N2
        const n2Updated = { ...n2, contentMarkdown: "Agent updated" };
        const n3 = makeNode({
          id: "n3",
          orderKey: "a0V",
          contentMarkdown: "Agent inserted",
          authorType: "agent",
        });
        harness.rerender([n1, n3, n2Updated], null);

        const selInfo = findEnclosingOutlineItem(view.state.selection.$anchor);
        expect(selInfo).not.toBeNull();
        expect(getOutlineItemAttrs(selInfo!.item.attrs).nodeId).toBe("n1");
        expect(selInfo!.isNote).toBe(false);
        expect(view.state.selection.$anchor.parentOffset).toBe(5);
        expect(
          view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n2")!)!.child(0).textContent,
        ).toBe("Agent updated");
        expect(
          view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n3")!)!.child(0).textContent,
        ).toBe("Agent inserted");

        // Now place caret inside N1's outlineNote at offset 4
        const n1PosAfter = findItemPosByNodeId(view.state.doc, "n1")!;
        const noteInfo = findNoteInItem(view.state.doc.nodeAt(n1PosAfter)!, n1PosAfter)!;
        act(() => {
          view.dispatch(
            view.state.tr.setSelection(TextSelection.create(view.state.doc, noteInfo.pos + 1 + 4)),
          );
        });

        harness.rerender([n1, n3, { ...n2Updated, contentMarkdown: "Agent updated twice" }], null);

        const noteSel = findEnclosingOutlineItem(view.state.selection.$anchor);
        expect(noteSel).not.toBeNull();
        expect(getOutlineItemAttrs(noteSel!.item.attrs).nodeId).toBe("n1");
        expect(noteSel!.isNote).toBe(true);
        expect(view.state.selection.$anchor.parentOffset).toBe(4);
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });

  it("incorporates concurrent Agent SSE updates while human is typing (pendingFlush & inFlightBatch) without reverting Agent edits", async () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const n1 = makeNode({ id: "n1", orderKey: "a0", contentMarkdown: "Human v1" });
      const n2 = makeNode({
        id: "n2",
        orderKey: "a1",
        contentMarkdown: "Agent v1",
        authorType: "agent",
      });

      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];
      let currentDeferred: ReturnType<typeof createDeferred<BatchOutlineNodesResult>> | null = null;
      let serverState: OutlineNode[] = [n1, n2];

      const harness = createSyncHarness(mount, serverState, null, async (ops) => {
        capturedBatches.push(ops);
        if (currentDeferred) {
          return currentDeferred.promise;
        }
        for (const op of ops) {
          if (op.op === "update" && op.contentMarkdown !== undefined) {
            serverState = serverState.map((n) =>
              n.id === op.nodeId ? { ...n, contentMarkdown: op.contentMarkdown! } : n,
            );
          }
        }
        return await Promise.resolve({
          documentId: asDocumentId("doc_pr10"),
          tempIdMap: {},
          created: [],
          updated: serverState.filter((n) => ops.some((o) => o.op === "update" && o.nodeId === n.id)),
          moved: [],
          deletedIds: [],
          nodes: serverState,
        } satisfies BatchOutlineNodesResult);
      });

      try {
        const { view } = harness.getHandle();
        view.focus();
        const n1Pos = findItemPosByNodeId(view.state.doc, "n1")!;

        // 1. Human types "Human v2" into N1 (pendingFlush = true)
        act(() => {
          const paraLen = view.state.doc.nodeAt(n1Pos)!.child(0).content.size;
          let tr = view.state.tr.insertText("Human v2", n1Pos + 2, n1Pos + 2 + paraLen);
          tr = tr.setSelection(TextSelection.create(tr.doc, n1Pos + 2 + 8));
          view.dispatch(tr);
        });
        expect(harness.getHandle().pendingFlushRef.current).toBe(true);

        // 2. BEFORE debounce fires, SSE updates N2 and inserts N3
        const n2AgentV2 = { ...n2, contentMarkdown: "Agent v2" };
        const n3AgentNew = makeNode({
          id: "n3",
          orderKey: "a2",
          contentMarkdown: "Agent created",
          authorType: "agent",
        });
        serverState = [n1, n2AgentV2, n3AgentNew];
        harness.rerender(serverState, null);

        // Human's N1 and caret stay intact while N2 & N3 update immediately
        expect(
          view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n1")!)!.child(0).textContent,
        ).toBe("Human v2");
        expect(view.state.selection.$anchor.parentOffset).toBe(8);
        expect(
          view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n2")!)!.child(0).textContent,
        ).toBe("Agent v2");
        expect(
          view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n3")!)!.child(0).textContent,
        ).toBe("Agent created");

        // 3. Debounce fires -> must ONLY send update N1, never delete N3 or revert N2
        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches).toHaveLength(1);
        expect(capturedBatches[0]).toEqual([
          {
            op: "update",
            nodeId: asOutlineNodeId("n1"),
            contentMarkdown: "Human v2",
          },
        ]);

        // 4. In-flight batch race: N1 flush hangs while SSE inserts N4, then stale result.nodes resolves
        currentDeferred = createDeferred<BatchOutlineNodesResult>();
        act(() => {
          const p1 = findItemPosByNodeId(view.state.doc, "n1")!;
          const len1 = view.state.doc.nodeAt(p1)!.child(0).content.size;
          view.dispatch(view.state.tr.insertText("Human v2b", p1 + 2, p1 + 2 + len1));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches).toHaveLength(2);
        expect(harness.getHandle().inFlightBatchRef.current).toBe(true);

        const n4Agent = makeNode({
          id: "n4",
          orderKey: "a3",
          contentMarkdown: "Agent during inflight",
          authorType: "agent",
        });
        harness.rerender([n1, n2AgentV2, n3AgentNew, n4Agent], null);
        expect(findItemPosByNodeId(view.state.doc, "n4")).not.toBeNull();

        const n1UpdatedV2b = { ...n1, contentMarkdown: "Human v2b" };
        await act(async () => {
          const d = currentDeferred!;
          currentDeferred = null;
          d.resolve({
            documentId: asDocumentId("doc_pr10"),
            tempIdMap: {},
            created: [],
            updated: [n1UpdatedV2b],
            moved: [],
            deletedIds: [],
            nodes: [n1UpdatedV2b, n2AgentV2, n3AgentNew],
          });
          await Promise.resolve();
          await Promise.resolve();
        });

        // Next edit flushes ONLY N1, without creating duplicate or deleting N4
        act(() => {
          const p1 = findItemPosByNodeId(view.state.doc, "n1")!;
          const len1 = view.state.doc.nodeAt(p1)!.child(0).content.size;
          view.dispatch(view.state.tr.insertText("Human v3", p1 + 2, p1 + 2 + len1));
        });
        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches).toHaveLength(3);
        expect(capturedBatches[2]).toEqual([
          {
            op: "update",
            nodeId: asOutlineNodeId("n1"),
            contentMarkdown: "Human v3",
          },
        ]);
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });

  it("re-resolves OutlineNodeActionMenu target by live nodeId when SSE shifts or deletes items while menu is open", async () => {
    const env = setupDomGlobals();
    try {
      const container = env.dom.window.document.getElementById("outline-root")!;
      const root = createRoot(container);

      const n1 = makeNode({ id: "n1", orderKey: "a1", contentMarkdown: "First node" });
      const n2 = makeNode({ id: "n2", orderKey: "a2", contentMarkdown: "Target node" });

      try {
        await act(async () => {
          root.render(
            <ProseMirrorOutlineEditor
              documentId={asDocumentId("doc_pr10")}
              nodes={[n1, n2]}
            />,
          );
          await Promise.resolve();
        });

        // Open menu on N2
        const n2Handle = container.querySelector<HTMLButtonElement>(
          '[data-node-id="n2"] button[data-outline-handle="true"]',
        );
        expect(n2Handle).not.toBeNull();
        await act(async () => {
          n2Handle!.dispatchEvent(
            new env.dom.window.MouseEvent("click", { bubbles: true, cancelable: true }),
          );
          await new Promise((r) => setTimeout(r, 20));
        });

        const menu = container.querySelector('[data-inkade-node-menu="true"]');
        expect(menu).not.toBeNull();

        // While menu is open, SSE inserts N0 above N1, shifting N2's itemPos down
        const n0 = makeNode({ id: "n0", orderKey: "a0", contentMarkdown: "Inserted above" });
        await act(async () => {
          root.render(
            <ProseMirrorOutlineEditor
              documentId={asDocumentId("doc_pr10")}
              nodes={[n0, n1, n2]}
            />,
          );
          await Promise.resolve();
        });

        // Click "Toggle Todo" in still-open menu -> MUST toggle N2, not N1
        const toggleTodoBtn = menu!.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')[0]!;
        await act(async () => {
          toggleTodoBtn.click();
          await Promise.resolve();
        });

        expect(container.querySelector('[data-node-id="n0"]')?.getAttribute("data-checked")).toBe(
          "null",
        );
        expect(container.querySelector('[data-node-id="n1"]')?.getAttribute("data-checked")).toBe(
          "null",
        );
        expect(container.querySelector('[data-node-id="n2"]')?.getAttribute("data-checked")).toBe(
          "false",
        );

        // Open menu on N2 again, then SSE DELETES N2 while menu is open
        const n2HandleAgain = container.querySelector<HTMLButtonElement>(
          '[data-node-id="n2"] button[data-outline-handle="true"]',
        );
        await act(async () => {
          n2HandleAgain!.dispatchEvent(
            new env.dom.window.MouseEvent("click", { bubbles: true, cancelable: true }),
          );
          await new Promise((r) => setTimeout(r, 20));
        });
        const menu2 = container.querySelector('[data-inkade-node-menu="true"]')!;
        expect(menu2).not.toBeNull();

        await act(async () => {
          root.render(
            <ProseMirrorOutlineEditor
              documentId={asDocumentId("doc_pr10")}
              nodes={[n0, n1]}
            />,
          );
          await Promise.resolve();
        });

        // Clicking Delete on deleted N2's menu MUST safely no-op and NOT delete N1 or N0
        const menuButtons2 = menu2.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]');
        const deleteBtn = menuButtons2[menuButtons2.length - 1]!;
        await act(async () => {
          deleteBtn.click();
          await new Promise((r) => setTimeout(r, 20));
        });

        expect(container.querySelector('[data-node-id="n0"]')).not.toBeNull();
        expect(container.querySelector('[data-node-id="n1"]')).not.toBeNull();
        expect(container.querySelector('[data-node-id="n2"]')).toBeNull();
      } finally {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 20));
          root.unmount();
        });
      }
    } finally {
      env.restore();
    }
  });

  it("assigns unique client temp_pm_ nodeIds recursively to nested multi-line pasted items", async () => {
    const env = setupDomGlobals();
    try {
      const container = env.dom.window.document.getElementById("outline-root")!;
      const root = createRoot(container);
      const anchor = makeNode({ id: "anchor_1", orderKey: "a0", contentMarkdown: "Anchor" });

      try {
        await act(async () => {
          root.render(
            <ProseMirrorOutlineEditor
              documentId={asDocumentId("doc_pr10")}
              nodes={[anchor]}
            />,
          );
          await Promise.resolve();
        });

        const pmEl = container.querySelector<HTMLElement>(".ProseMirror")!;
        const anchorPara = container.querySelector<HTMLElement>(
          '[data-node-id="anchor_1"] [data-outline-paragraph]',
        )!;
        const range = env.dom.window.document.createRange();
        range.setStart(anchorPara.firstChild!, 1);
        range.collapse(true);
        const domSel = env.dom.window.getSelection()!;
        domSel.removeAllRanges();
        domSel.addRange(range);

        const pasteEv = new env.dom.window.Event("paste", {
          bubbles: true,
          cancelable: true,
        }) as unknown as ClipboardEvent;
        Object.defineProperty(pasteEv, "clipboardData", {
          value: {
            getData: (type: string) =>
              type === "text/plain"
                ? "- Parent paste\n  - Child paste\n    - Grandchild paste"
                : "",
          },
        });

        await act(async () => {
          pmEl.dispatchEvent(pasteEv);
          await Promise.resolve();
        });

        const itemElements = Array.from(container.querySelectorAll(".inkade-pm-item"));
        expect(itemElements.length).toBe(4);
        const ids = itemElements.map((el) => el.getAttribute("data-node-id"));
        expect(ids[0]).toBe("anchor_1");
        for (const childId of ids.slice(1)) {
          expect(childId).toBeTruthy();
          expect(childId?.startsWith("temp_pm_")).toBe(true);
        }
        expect(new Set(ids).size).toBe(4);
      } finally {
        act(() => {
          root.unmount();
        });
      }
    } finally {
      env.restore();
    }
  });

  it("flushes zoomed child creation under focusRootId before zooming out to root, preserving siblings", async () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const rootA = makeNode({ id: "root_a", orderKey: "a0", contentMarkdown: "Root A" });
      const childA1 = makeNode({
        id: "child_a1",
        parentNodeId: "root_a",
        orderKey: "a0",
        contentMarkdown: "Child A1",
      });
      const rootB = makeNode({ id: "root_b", orderKey: "a1", contentMarkdown: "Root B" });

      let serverNodes: OutlineNode[] = [rootA, childA1, rootB];
      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

      const harness = createSyncHarness(
        mount,
        serverNodes,
        asOutlineNodeId("root_a"),
        async (ops) => {
          capturedBatches.push(ops);
          const created: OutlineNode[] = [];
          const tempIdMap: Record<string, OutlineNodeId> = {};
          for (const op of ops) {
            if (op.op === "create") {
              const realId = asOutlineNodeId("child_a2");
              if (op.tempId) tempIdMap[op.tempId] = realId;
              const createdNode = makeNode({
                id: realId,
                parentNodeId: op.parentNodeId,
                orderKey: op.orderKey ?? "a1",
                contentMarkdown: op.contentMarkdown,
              });
              created.push(createdNode);
              serverNodes = [...serverNodes, createdNode];
            }
          }
          return await Promise.resolve({
            documentId: asDocumentId("doc_pr10"),
            tempIdMap,
            created,
            updated: [],
            moved: [],
            deletedIds: [],
            nodes: serverNodes,
          } satisfies BatchOutlineNodesResult);
        },
      );

      try {
        const { view, requestFocusRootChange } = harness.getHandle();
        const childPos = findItemPosByNodeId(view.state.doc, "child_a1")!;

        // Create a new child inside zoomed root_a
        act(() => {
          const itemType = outlineSchema.nodes["outlineItem"];
          const paraType = outlineSchema.nodes["outlineParagraph"];
          const newItem = itemType.create(
            {
              nodeId: "temp_pm_new_child",
              checked: null,
              collapsed: false,
              authorType: "human",
              sourceBindingId: null,
              mirrorOfNodeId: null,
              rolledOverToDocId: null,
            },
            [paraType.create(null, [outlineSchema.text("Zoomed new child")])],
          );
          view.dispatch(
            view.state.tr.insert(childPos + view.state.doc.nodeAt(childPos)!.nodeSize, newItem),
          );
        });

        // Immediately zoom out to root before 280ms debounce fires
        await act(async () => {
          await requestFocusRootChange(null);
          await Promise.resolve();
        });

        expect(capturedBatches).toHaveLength(1);
        expect(capturedBatches[0]).toHaveLength(1);
        expect(capturedBatches[0]![0]).toMatchObject({
          op: "create",
          parentNodeId: "root_a",
          contentMarkdown: "Zoomed new child",
        });

        // Root view must show root_a, child_a2 nested under root_a, and untouched root_b
        expect(findItemPosByNodeId(view.state.doc, "root_a")).not.toBeNull();
        expect(findItemPosByNodeId(view.state.doc, "child_a2")).not.toBeNull();
        expect(findItemPosByNodeId(view.state.doc, "root_b")).not.toBeNull();
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });

  it("handles external SSE structural reorder of N2 before N1 while preserving human edit & caret in N1", async () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const n1 = makeNode({ id: "n1", orderKey: "a0", contentMarkdown: "Human node" });
      const n2 = makeNode({
        id: "n2",
        orderKey: "a1",
        contentMarkdown: "Agent moved node",
        authorType: "agent",
      });
      const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

      const harness = createSyncHarness(mount, [n1, n2], null, async (ops) => {
        capturedBatches.push(ops);
        return await Promise.resolve({
          documentId: asDocumentId("doc_pr10"),
          tempIdMap: {},
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [
            { ...n2, orderKey: "Zz" },
            { ...n1, contentMarkdown: "Human node edited" },
          ],
        } satisfies BatchOutlineNodesResult);
      });

      try {
        const { view } = harness.getHandle();
        view.focus();
        const n1Pos = findItemPosByNodeId(view.state.doc, "n1")!;

        act(() => {
          const len = view.state.doc.nodeAt(n1Pos)!.child(0).content.size;
          let tr = view.state.tr.insertText(" edited", n1Pos + 2 + len);
          tr = tr.setSelection(TextSelection.create(tr.doc, n1Pos + 2 + 5));
          view.dispatch(tr);
        });

        // SSE moves N2 before N1 (orderKey "a1" -> "Zz")
        const n2Moved = { ...n2, orderKey: "Zz" };
        harness.rerender([n2Moved, n1], null);

        // N2 should now precede N1 in PM doc, while N1 keeps dirty text and caret offset 5
        expect(getOutlineItemAttrs(view.state.doc.child(0).attrs).nodeId).toBe("n2");
        expect(getOutlineItemAttrs(view.state.doc.child(1).attrs).nodeId).toBe("n1");
        expect(view.state.doc.child(1).child(0).textContent).toBe("Human node edited");
        const selInfo = findEnclosingOutlineItem(view.state.selection.$anchor);
        expect(getOutlineItemAttrs(selInfo!.item.attrs).nodeId).toBe("n1");
        expect(view.state.selection.$anchor.parentOffset).toBe(5);

        await act(async () => {
          await new Promise((r) => setTimeout(r, 320));
        });
        expect(capturedBatches).toHaveLength(1);
        expect(capturedBatches[0]).toEqual([
          {
            op: "update",
            nodeId: asOutlineNodeId("n1"),
            contentMarkdown: "Human node edited",
          },
        ]);
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });

  it("aborts pre-zoom flush after 1 failure (no 4x retries or scope switch) and unlocks retry after rejection", async () => {
    const env = setupDomGlobals();
    try {
      const mount = getMountDiv(env.dom.window.document);
      const nRoot = makeNode({ id: "root_a", orderKey: "a0", contentMarkdown: "Root A" });
      const nChild = makeNode({
        id: "child_a1",
        parentNodeId: "root_a",
        orderKey: "a1",
        contentMarkdown: "Child A1",
      });
      const nOther = makeNode({ id: "root_b", orderKey: "a2", contentMarkdown: "Root B" });

      let batchMode: "return-undefined" | "reject" | "succeed" = "return-undefined";
      let callCount = 0;
      const harness = createSyncHarness(mount, [nRoot, nChild, nOther], asOutlineNodeId("root_a"), async (ops) => {
        callCount += 1;
        await Promise.resolve();
        if (batchMode === "return-undefined") {
          return undefined;
        }
        if (batchMode === "reject") {
          throw new Error("Simulated batch failure");
        }
        expect(ops).toHaveLength(1);
        return {
          documentId: asDocumentId("doc_pr10"),
          tempIdMap: {},
          created: [],
          updated: [{ ...nChild, contentMarkdown: "Child A1 unsaved" }],
          moved: [],
          deletedIds: [],
          nodes: [nRoot, { ...nChild, contentMarkdown: "Child A1 unsaved" }, nOther],
        };
      });

      try {
        const { view, requestFocusRootChange } = harness.getHandle();
        const childPos = findItemPosByNodeId(view.state.doc, "child_a1")!;
        act(() => {
          const len = view.state.doc.nodeAt(childPos)!.child(0).content.size;
          view.dispatch(view.state.tr.insertText(" unsaved", childPos + 2 + len));
        });

        // 1. Recovery handler returns undefined on batch failure -> MUST call once (not 4x) & keep root_a + edits
        await act(async () => {
          await requestFocusRootChange(null);
        });
        expect(callCount).toBe(1);
        expect(harness.getFocusRootId()).toBe(asOutlineNodeId("root_a"));
        const retainedPos = findItemPosByNodeId(harness.getHandle().view.state.doc, "child_a1")!;
        expect(harness.getHandle().view.state.doc.nodeAt(retainedPos)!.child(0).textContent).toBe(
          "Child A1 unsaved",
        );

        // 2. Rejecting onBatchMutate must NOT throw or permanently lock pendingTargetFocusRootRef to `null`
        batchMode = "reject";
        await act(async () => {
          await requestFocusRootChange(null);
        });
        expect(callCount).toBe(2);
        expect(harness.getFocusRootId()).toBe(asOutlineNodeId("root_a"));

        // 3. Recovery: retrying exact same focus target `null` succeeds cleanly and switches to root
        batchMode = "succeed";
        await act(async () => {
          await requestFocusRootChange(null);
        });
        expect(callCount).toBe(3);
        expect(harness.getFocusRootId()).toBeNull();
        expect(findItemPosByNodeId(harness.getHandle().view.state.doc, "root_b")).not.toBeNull();
      } finally {
        harness.unmount();
      }
    } finally {
      env.restore();
    }
  });
});
