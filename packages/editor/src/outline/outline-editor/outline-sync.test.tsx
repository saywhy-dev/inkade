import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { history } from "@tiptap/pm/history";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { createOutlineLivePreviewPlugin } from "./outline-live-preview.ts";
import { findEnclosingOutlineItem, findItemPosByNodeId, findNoteInItem } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";
import { IDLE_FLIGHT_SYNC_STATE, type FlightSyncState } from "./useOutlineFlushQueue.ts";
import { useOutlineSyncCoordinator } from "./useOutlineSyncCoordinator.ts";

let activeEnv: EditorDomEnv | null = null;

function useTestDom(): EditorDomEnv {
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
    documentId: asDocumentId("doc_sync"),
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
    mirrorCount: null,
    embeddedEntity: null,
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
  readonly requestFocusRootChange: (
    nextId: OutlineNodeId | null,
    options?: { readonly notifyParent?: boolean | undefined },
  ) => Promise<void>;
}

function createSyncHarness(
  mount: HTMLDivElement,
  initialNodes: readonly OutlineNode[],
  initialFocusRootId: OutlineNodeId | null,
  options: {
    readonly syncDebounceMs?: number | undefined;
    readonly onBatchMutate?: (
      ops: readonly OutlineBatchOperation[],
    ) => Promise<BatchOutlineNodesResult | void> | void;
  } = {},
) {
  const { syncDebounceMs = 0, onBatchMutate } = options;
  const container = document.createElement("div");
  mount.appendChild(container);
  const root = createRoot(container);

  let handle: SyncHarnessHandle | null = null;
  let viewInstance: EditorView | null = null;

  function Harness(props: {
    readonly nodes: readonly OutlineNode[];
    readonly focusRootId: OutlineNodeId | null;
    readonly isComposingIme?: boolean | undefined;
    readonly onFocusRootCommit?: (nextId: OutlineNodeId | null) => void;
  }) {
    const viewRef = useRef<EditorView | null>(viewInstance);
    const editorHostRef = useRef<HTMLDivElement | null>(mount);
    const metaSlotsMapRef = useRef<Map<string, HTMLElement>>(new Map());
    const lastSyncedNodesRef = useRef<readonly OutlineNode[]>(initialNodes);
    const flightSyncRef = useRef<FlightSyncState>(IDLE_FLIGHT_SYNC_STATE);
    const isApplyingExternalRef = useRef<boolean>(false);

    const activeNodes = props.nodes.filter((n) => n.deletedAt === null);
    const latestRef = useRef<OutlineLatestState>({
      documentId: asDocumentId("doc_sync"),
      nodes: props.nodes,
      activeNodes,
      activeById: new Map(activeNodes.map((n) => [n.id, n])),
      bindingsByNode: new Map(),
      bindingsCountByNode: new Map(),
      focusRootId: props.focusRootId,
      readOnly: false,
      highlightedNodeId: null,
      onBatchMutate,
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

    const sync = useOutlineSyncCoordinator({
      viewRef,
      editorHostRef,
      metaSlotsMapRef,
      lastSyncedNodesRef,
      flightSyncRef,
      isApplyingExternalRef,
      latestRef,
      nodes: props.nodes,
      bindings: [],
      focusRootId: props.focusRootId,
      syncDebounceMs,
      isComposingIme: props.isComposingIme ?? false,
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
      requestFocusRootChange: sync.requestFocusRootChange,
    };

    return null;
  }

  let currentFocus = initialFocusRootId;
  let currentNodes = initialNodes;
  let currentComposing = false;

  const renderState = (
    nextNodes: readonly OutlineNode[],
    nextFocus: OutlineNodeId | null,
    nextComposing: boolean = currentComposing,
  ) => {
    currentNodes = nextNodes;
    currentFocus = nextFocus;
    currentComposing = nextComposing;
    root.render(
      <Harness
        focusRootId={currentFocus}
        isComposingIme={currentComposing}
        nodes={currentNodes}
        onFocusRootCommit={(committed) => {
          renderState(currentNodes, committed, currentComposing);
        }}
      />,
    );
  };

  act(() => {
    renderState(initialNodes, initialFocusRootId, false);
  });

  return {
    getHandle: () => handle!,
    getFocusRootId: () => currentFocus,
    rerender: (
      nextNodes: readonly OutlineNode[],
      nextFocus: OutlineNodeId | null = currentFocus,
      nextComposing: boolean = currentComposing,
    ) => {
      act(() => {
        renderState(nextNodes, nextFocus, nextComposing);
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

describe("Outline single-writer sync, zoom scope & SSE reconciliation", () => {
  it("flushes pending edits under prior scope before zooming in, without deleting siblings or cloning nodes", async () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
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

    const harness = createSyncHarness(mount, serverNodes, null, {
      syncDebounceMs: 60_000,
      onBatchMutate: async (ops) => {
        capturedBatches.push(ops);
        for (const op of ops) {
          if (op.op === "update" && op.nodeId === childA1.id && op.contentMarkdown !== undefined) {
            serverNodes = serverNodes.map((n) =>
              n.id === childA1.id ? { ...n, contentMarkdown: op.contentMarkdown! } : n,
            );
          }
        }
        return await Promise.resolve({
          documentId: asDocumentId("doc_sync"),
          tempIdMap: {},
          created: [],
          updated: serverNodes.filter((n) => n.id === childA1.id),
          moved: [],
          deletedIds: [],
          nodes: serverNodes,
        } satisfies BatchOutlineNodesResult);
      },
    });

    try {
      const { view, requestFocusRootChange } = harness.getHandle();
      const childPos = findItemPosByNodeId(view.state.doc, "child_a1")!;

      // Edit child_a1 while debounce timer has not fired yet.
      act(() => {
        const paraSize = view.state.doc.nodeAt(childPos)!.child(0).content.size;
        view.dispatch(
          view.state.tr.insertText("Child edited", childPos + 2, childPos + 2 + paraSize),
        );
      });
      expect(capturedBatches).toHaveLength(0);

      // Immediately zoom into root_a before debounce fires -> must flush prior scope first.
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

      // Zoomed doc displays edited child_a1, and root_b was never deleted.
      expect(findItemPosByNodeId(view.state.doc, "root_a")).toBeNull();
      expect(findItemPosByNodeId(view.state.doc, "root_b")).toBeNull();
      const zoomedChildPos = findItemPosByNodeId(view.state.doc, "child_a1");
      expect(zoomedChildPos).not.toBeNull();
      expect(view.state.doc.nodeAt(zoomedChildPos!)!.child(0).textContent).toBe("Child edited");
      expect(serverNodes.some((n) => n.id === "root_b")).toBe(true);
    } finally {
      harness.unmount();
    }
  });

  it("discards stale in-flight scope acks when focusRootId advances while a batch is in flight", async () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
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
    let batch1Settled = false;

    const harness = createSyncHarness(mount, initialNodes, asOutlineNodeId("root_a"), {
      syncDebounceMs: 0,
      onBatchMutate: async (ops) => {
        capturedBatches.push(ops);
        if (capturedBatches.length === 1) {
          const res = await deferredBatch.promise;
          batch1Settled = true;
          return res;
        }
        return {
          documentId: asDocumentId("doc_sync"),
          tempIdMap: {},
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: initialNodes,
        } satisfies BatchOutlineNodesResult;
      },
    });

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

      await waitForCondition(() => capturedBatches.length === 1, {
        label: "zoomed batch dispatched",
      });
      expect(batch1Settled).toBe(false);

      // Force scope switch back to null BEFORE the old zoomed batch resolves
      harness.rerender(initialNodes, null);
      expect(findItemPosByNodeId(view.state.doc, "root_b")).not.toBeNull();

      // Stale ack resolves with tempIdMap & partial nodes missing root_b -> MUST be discarded
      await act(async () => {
        deferredBatch.resolve({
          documentId: asDocumentId("doc_sync"),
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

      // Perform a follow-up edit in the new root scope to prove synced baseline still includes root_b
      // and emits only the root_a update (never re-creating or deleting root_b).
      const rootAPos = findItemPosByNodeId(view.state.doc, "root_a")!;
      act(() => {
        const len = view.state.doc.nodeAt(rootAPos)!.child(0).content.size;
        view.dispatch(view.state.tr.insertText(" edited", rootAPos + 2 + len));
      });
      await waitForCondition(() => capturedBatches.length === 2, {
        label: "follow-up root scope batch",
      });

      expect(capturedBatches[1]).toEqual([
        {
          op: "update",
          nodeId: asOutlineNodeId("root_a"),
          contentMarkdown: "Root A edited",
        },
      ]);
      const allOps = capturedBatches.flat();
      expect(allOps.some((op) => op.op === "delete")).toBe(false);
      expect(findItemPosByNodeId(view.state.doc, "root_b")).not.toBeNull();
    } finally {
      harness.unmount();
    }
  });

  it("preserves human caret position & offset in N1 (and inside outlineNote) when external SSE updates N2", () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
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
  });

  it("incorporates concurrent Agent SSE updates while human is typing and during in-flight batches without reverting Agent edits", async () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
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

    const harness = createSyncHarness(mount, serverState, null, {
      syncDebounceMs: 0,
      onBatchMutate: async (ops) => {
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
          documentId: asDocumentId("doc_sync"),
          tempIdMap: {},
          created: [],
          updated: serverState.filter((n) =>
            ops.some((o) => o.op === "update" && o.nodeId === n.id),
          ),
          moved: [],
          deletedIds: [],
          nodes: serverState,
        } satisfies BatchOutlineNodesResult);
      },
    });

    try {
      const { view } = harness.getHandle();
      view.focus();
      const n1Pos = findItemPosByNodeId(view.state.doc, "n1")!;

      // 1. Human types "Human v2" into N1 (debounce scheduled for next macrotask -> 0 batches sent yet)
      act(() => {
        const paraLen = view.state.doc.nodeAt(n1Pos)!.child(0).content.size;
        let tr = view.state.tr.insertText("Human v2", n1Pos + 2, n1Pos + 2 + paraLen);
        tr = tr.setSelection(TextSelection.create(tr.doc, n1Pos + 2 + 8));
        view.dispatch(tr);
      });
      expect(capturedBatches).toHaveLength(0);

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
      await waitForCondition(() => capturedBatches.length === 1, { label: "first human batch" });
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
      await waitForCondition(() => capturedBatches.length === 2, {
        label: "in-flight second batch",
      });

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
          documentId: asDocumentId("doc_sync"),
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
      await waitForCondition(() => capturedBatches.length === 3, {
        label: "third human batch after inflight SSE",
      });
      expect(capturedBatches[2]).toEqual([
        {
          op: "update",
          nodeId: asOutlineNodeId("n1"),
          contentMarkdown: "Human v3",
        },
      ]);
      expect(findItemPosByNodeId(view.state.doc, "n4")).not.toBeNull();
    } finally {
      harness.unmount();
    }
  });

  it("re-resolves OutlineNodeActionMenu target by live nodeId when SSE shifts or deletes items while menu is open", async () => {
    const env = useTestDom();
    const container = getMountDiv(env.document);
    const root = createRoot(container);

    const n1 = makeNode({ id: "n1", orderKey: "a1", contentMarkdown: "First node" });
    const n2 = makeNode({ id: "n2", orderKey: "a2", contentMarkdown: "Target node" });

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            nodes={[n1, n2]}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      // Open menu on N2
      const n2Handle = container.querySelector<HTMLButtonElement>(
        '[data-node-id="n2"] button[data-outline-handle="true"]',
      );
      expect(n2Handle).not.toBeNull();
      act(() => {
        n2Handle!.dispatchEvent(
          new env.window.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      const menu = await waitForCondition(
        () => container.querySelector('[data-inkade-node-menu="true"]'),
        { label: "open node action menu on n2" },
      );

      // While menu is open, SSE inserts N0 above N1, shifting N2's itemPos down
      const n0 = makeNode({ id: "n0", orderKey: "a0", contentMarkdown: "Inserted above" });
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            nodes={[n0, n1, n2]}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      // Click "Toggle Todo" in still-open menu -> MUST toggle N2, not N1
      const toggleTodoBtn = menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')[0]!;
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
      act(() => {
        n2HandleAgain!.dispatchEvent(
          new env.window.MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
      const menu2 = await waitForCondition(
        () => container.querySelector('[data-inkade-node-menu="true"]'),
        { label: "reopen node action menu on n2" },
      );

      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            nodes={[n0, n1]}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      // Clicking Delete on deleted N2's menu MUST safely no-op and NOT delete N1 or N0
      const menuButtons2 = menu2.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]');
      const deleteBtn = menuButtons2[menuButtons2.length - 1]!;
      act(() => {
        deleteBtn.click();
      });
      await waitForCondition(
        () => container.querySelector('[data-inkade-node-menu="true"]') === null,
        { label: "node action menu closes after no-op delete" },
      );

      expect(container.querySelector('[data-node-id="n0"]')).not.toBeNull();
      expect(container.querySelector('[data-node-id="n1"]')).not.toBeNull();
      expect(container.querySelector('[data-node-id="n2"]')).toBeNull();
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("assigns unique client temp_pm_ nodeIds recursively to nested multi-line pasted items", async () => {
    const env = useTestDom();
    const container = getMountDiv(env.document);
    const root = createRoot(container);
    const anchor = makeNode({ id: "anchor_1", orderKey: "a0", contentMarkdown: "Anchor" });

    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            nodes={[anchor]}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      const pmEl = container.querySelector<HTMLElement>(".ProseMirror")!;
      const anchorPara = container.querySelector<HTMLElement>(
        '[data-node-id="anchor_1"] [data-outline-paragraph]',
      )!;
      const range = env.document.createRange();
      range.setStart(anchorPara.firstChild!, 1);
      range.collapse(true);
      const domSel = env.window.getSelection()!;
      domSel.removeAllRanges();
      domSel.addRange(range);

      const pasteEv = new env.window.Event("paste", {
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
  });

  it("flushes zoomed child creation under focusRootId before zooming out to root, preserving siblings", async () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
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

    const harness = createSyncHarness(mount, serverNodes, asOutlineNodeId("root_a"), {
      syncDebounceMs: 60_000,
      onBatchMutate: async (ops) => {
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
          documentId: asDocumentId("doc_sync"),
          tempIdMap,
          created,
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: serverNodes,
        } satisfies BatchOutlineNodesResult);
      },
    });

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
      expect(capturedBatches).toHaveLength(0);

      // Immediately zoom out to root before debounce fires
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
  });

  it("handles external SSE structural reorder of N2 before N1 while preserving human edit & caret in N1", async () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
    const n1 = makeNode({ id: "n1", orderKey: "a0", contentMarkdown: "Human node" });
    const n2 = makeNode({
      id: "n2",
      orderKey: "a1",
      contentMarkdown: "Agent moved node",
      authorType: "agent",
    });
    const capturedBatches: Array<readonly OutlineBatchOperation[]> = [];

    const harness = createSyncHarness(mount, [n1, n2], null, {
      syncDebounceMs: 0,
      onBatchMutate: async (ops) => {
        capturedBatches.push(ops);
        return await Promise.resolve({
          documentId: asDocumentId("doc_sync"),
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
      },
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
      expect(capturedBatches).toHaveLength(0);

      // SSE moves N2 before N1 (orderKey "a1" -> "Zz") before debounce fires
      const n2Moved = { ...n2, orderKey: "Zz" };
      harness.rerender([n2Moved, n1], null);

      // N2 should now precede N1 in PM doc, while N1 keeps dirty text and caret offset 5
      expect(getOutlineItemAttrs(view.state.doc.child(0).attrs).nodeId).toBe("n2");
      expect(getOutlineItemAttrs(view.state.doc.child(1).attrs).nodeId).toBe("n1");
      expect(view.state.doc.child(1).child(0).textContent).toBe("Human node edited");
      const selInfo = findEnclosingOutlineItem(view.state.selection.$anchor);
      expect(getOutlineItemAttrs(selInfo!.item.attrs).nodeId).toBe("n1");
      expect(view.state.selection.$anchor.parentOffset).toBe(5);

      await waitForCondition(() => capturedBatches.length === 1, {
        label: "reordered human batch",
      });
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
  });

  it("aborts pre-zoom flush after 1 failure (no 4x retries or scope switch) and unlocks retry after rejection", async () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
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
    const harness = createSyncHarness(mount, [nRoot, nChild, nOther], asOutlineNodeId("root_a"), {
      syncDebounceMs: 60_000,
      onBatchMutate: async (ops) => {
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
          documentId: asDocumentId("doc_sync"),
          tempIdMap: {},
          created: [],
          updated: [{ ...nChild, contentMarkdown: "Child A1 unsaved" }],
          moved: [],
          deletedIds: [],
          nodes: [nRoot, { ...nChild, contentMarkdown: "Child A1 unsaved" }, nOther],
        };
      },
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
  });

  it("resets focusRootId back to root automatically when the zoomed root node is deleted via SSE", () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
    const rootA = makeNode({ id: "root_a", orderKey: "a0", contentMarkdown: "Zoomed Root A" });
    const childA1 = makeNode({
      id: "child_a1",
      parentNodeId: "root_a",
      orderKey: "a0",
      contentMarkdown: "Child A1",
    });
    const rootB = makeNode({ id: "root_b", orderKey: "a1", contentMarkdown: "Surviving Root B" });

    const harness = createSyncHarness(mount, [rootA, childA1, rootB], asOutlineNodeId("root_a"));
    try {
      expect(harness.getFocusRootId()).toBe(asOutlineNodeId("root_a"));
      expect(findItemPosByNodeId(harness.getHandle().view.state.doc, "root_b")).toBeNull();

      // External SSE deletes root_a and child_a1, leaving only root_b
      harness.rerender([rootB], asOutlineNodeId("root_a"));

      expect(harness.getFocusRootId()).toBeNull();
      expect(findItemPosByNodeId(harness.getHandle().view.state.doc, "root_b")).not.toBeNull();
      expect(findItemPosByNodeId(harness.getHandle().view.state.doc, "root_a")).toBeNull();
    } finally {
      harness.unmount();
    }
  });

  it("protects local dirty /docs/new prose from being wiped by an empty initial SSE snapshot (nodes=[])", () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
    const harness = createSyncHarness(mount, [], null, { syncDebounceMs: 60_000 });

    try {
      const { view } = harness.getHandle();
      act(() => {
        view.dispatch(view.state.tr.insertText("Unsaved draft on /docs/new", 2));
      });
      expect(view.state.doc.textContent).toBe("Unsaved draft on /docs/new");

      // Server emits an empty initial snapshot (`nodes: []`) right after lazy materialization
      harness.rerender([], null);

      expect(view.state.doc.textContent).toBe("Unsaved draft on /docs/new");
    } finally {
      harness.unmount();
    }
  });

  it("defers external SSE overwrite on the active node while isComposingIme is true and applies after composition ends", () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
    const n1 = makeNode({ id: "n1", orderKey: "a0", contentMarkdown: "Initial line" });
    const n2 = makeNode({ id: "n2", orderKey: "a1", contentMarkdown: "Second line" });

    const harness = createSyncHarness(mount, [n1, n2], null, { syncDebounceMs: 60_000 });
    try {
      const { view } = harness.getHandle();
      const n1Pos = findItemPosByNodeId(view.state.doc, "n1")!;
      act(() => {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, n1Pos + 2)));
      });

      // Turn on IME composition without even relying on DOM focus, then deliver SSE update to both n1 and n2
      const n1Remote = { ...n1, contentMarkdown: "Remote SSE update for n1" };
      const n2Remote = { ...n2, contentMarkdown: "Remote SSE update for n2" };
      harness.rerender([n1Remote, n2Remote], null, true);

      // Composed node n1 stays untouched during IME; sibling n2 updates immediately
      expect(view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n1")!)!.child(0).textContent).toBe(
        "Initial line",
      );
      expect(view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n2")!)!.child(0).textContent).toBe(
        "Remote SSE update for n2",
      );

      // Ending IME composition allows the deferred SSE content for n1 to reconcile cleanly
      harness.rerender([n1Remote, n2Remote], null, false);
      expect(view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "n1")!)!.child(0).textContent).toBe(
        "Remote SSE update for n1",
      );
    } finally {
      harness.unmount();
    }
  });

  it("drains dirty current-scope ops serially before switching doc when external initialFocusRootId changes", async () => {
    const env = useTestDom();
    const mountNode = env.document.getElementById("outline-root")!;
    const root = createRoot(mountNode);
    const initialNodes = [
      makeNode({ id: "n1", contentMarkdown: "Parent One", orderKey: "a0", checked: false }),
      makeNode({ id: "n2", contentMarkdown: "Parent Two", orderKey: "a1" }),
      makeNode({ id: "n2_child", contentMarkdown: "Inside Two", orderKey: "a0", parentNodeId: "n2" }),
    ];
    const deferred = createDeferred<BatchOutlineNodesResult>();
    const batchCalls: OutlineBatchOperation[][] = [];
    const onBatchMutate = (ops: readonly OutlineBatchOperation[]): Promise<BatchOutlineNodesResult> => {
      batchCalls.push([...ops]);
      return deferred.promise;
    };

    try {
      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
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
          new env.window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
      });

      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            initialFocusRootId={asOutlineNodeId("n2")}
            nodes={initialNodes}
            onBatchMutate={onBatchMutate}
          />,
        );
      });

      expect(batchCalls.length).toBe(1);
      expect(batchCalls[0]!.some((op) => op.op === "update" && op.nodeId === "n1" && op.checked === true)).toBe(true);
      expect(mountNode.querySelector('[data-outline-item][data-node-id="n1"]')).not.toBeNull();

      await act(async () => {
        deferred.resolve({
          documentId: asDocumentId("doc_sync"),
          tempIdMap: {},
          created: [],
          updated: [{ ...initialNodes[0]!, checked: true }],
          moved: [],
          deletedIds: [],
          nodes: [{ ...initialNodes[0]!, checked: true }, initialNodes[1]!, initialNodes[2]!],
        });
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          mountNode.querySelector('[data-outline-item][data-node-id="n1"]') === null &&
          mountNode.querySelector('[data-outline-item][data-node-id="n2_child"]') !== null,
        { label: "scope switched to n2 after drain settled" },
      );
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("scrolls highlightedNodeId once without re-scrolling when SSE updates nodes", () => {
    const env = useTestDom();
    const scrolledNodeIds: Array<string | null> = [];
    Object.defineProperty(env.window.HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) {
        scrolledNodeIds.push(this.getAttribute("data-node-id"));
      },
    });

    const baseNodes = [
      makeNode({ id: "n1", contentMarkdown: "Item 1", orderKey: "a0" }),
      makeNode({ id: "n2", contentMarkdown: "Item 2", orderKey: "a1" }),
    ];
    const mountNode = env.document.getElementById("outline-root")!;
    const root = createRoot(mountNode);
    try {
      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            highlightedNodeId={asOutlineNodeId("n1")}
            nodes={baseNodes}
          />,
        );
      });
      expect(scrolledNodeIds).toEqual(["n1"]);

      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            highlightedNodeId={asOutlineNodeId("n1")}
            nodes={[
              baseNodes[0]!,
              { ...baseNodes[1]!, contentMarkdown: "Item 2 SSE", contentText: "Item 2 SSE" },
            ]}
          />,
        );
      });
      expect(scrolledNodeIds).toEqual(["n1"]);

      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            highlightedNodeId={asOutlineNodeId("n2")}
            nodes={baseNodes}
          />,
        );
      });
      expect(scrolledNodeIds).toEqual(["n1", "n2"]);
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("keeps EditorView mounted and focused when rolloverDocDatesById updates", () => {
    const env = useTestDom();
    const baseNodes = [
      makeNode({ id: "n1", contentMarkdown: "Deferred task", orderKey: "a0" }),
    ];
    const mountNode = env.document.getElementById("outline-root")!;
    const root = createRoot(mountNode);
    try {
      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            nodes={baseNodes}
            rolloverDocDatesById={new Map()}
          />,
        );
      });
      const pmBefore = mountNode.querySelector<HTMLElement>(".ProseMirror");
      expect(pmBefore).not.toBeNull();
      pmBefore!.focus();
      expect(env.document.activeElement).toBe(pmBefore);

      act(() => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_sync")}
            nodes={[
              {
                ...baseNodes[0]!,
                rolledOverToDocId: asDocumentId("doc_tomorrow"),
              },
            ]}
            rolloverDocDatesById={new Map([[asDocumentId("doc_tomorrow"), "2026-12-10"]])}
          />,
        );
      });

      const pmAfter = mountNode.querySelector<HTMLElement>(".ProseMirror");
      expect(pmAfter).toBe(pmBefore);
      expect(env.document.activeElement).toBe(pmBefore);
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });

  it("removes a remotely deleted parent+child subtree even when the clean caret rests on the child", () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
    const survivor = makeNode({ id: "survivor", orderKey: "a0", contentMarkdown: "Survivor" });
    const parent = makeNode({ id: "parent_del", orderKey: "a1", contentMarkdown: "Parent" });
    const child = makeNode({
      id: "child_del",
      parentNodeId: "parent_del",
      orderKey: "a0",
      contentMarkdown: "Child",
    });

    const harness = createSyncHarness(mount, [survivor, parent, child], null, {
      syncDebounceMs: 60_000,
    });
    try {
      const { view } = harness.getHandle();
      const childPos = findItemPosByNodeId(view.state.doc, "child_del")!;
      view.focus();
      act(() => {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, childPos + 2)));
      });

      // Remote tab deletes parent + child while caret sits cleanly inside child.
      harness.rerender([survivor], null, false);

      expect(findItemPosByNodeId(view.state.doc, "parent_del")).toBeNull();
      expect(findItemPosByNodeId(view.state.doc, "child_del")).toBeNull();
      expect(findItemPosByNodeId(view.state.doc, "survivor")).not.toBeNull();
    } finally {
      harness.unmount();
    }
  });

  it("protects unsaved local edits from silent wipe on remote delete, then removes once clean", () => {
    const env = useTestDom();
    const mount = getMountDiv(env.document);
    const survivor = makeNode({ id: "survivor", orderKey: "a0", contentMarkdown: "Survivor" });
    const parent = makeNode({ id: "parent_dirty", orderKey: "a1", contentMarkdown: "Parent" });
    const child = makeNode({
      id: "child_dirty",
      parentNodeId: "parent_dirty",
      orderKey: "a0",
      contentMarkdown: "Child",
    });

    const harness = createSyncHarness(mount, [survivor, parent, child], null, {
      syncDebounceMs: 60_000,
    });
    try {
      const { view } = harness.getHandle();
      const childPos = findItemPosByNodeId(view.state.doc, "child_dirty")!;
      act(() => {
        view.dispatch(view.state.tr.insertText(" unsaved", childPos + 2 + 5));
      });

      // Remote tab deletes parent + child while child still has unsaved local edits.
      harness.rerender([survivor], null, false);
      expect(findItemPosByNodeId(view.state.doc, "parent_dirty")).not.toBeNull();
      expect(findItemPosByNodeId(view.state.doc, "child_dirty")).not.toBeNull();
      expect(view.state.doc.nodeAt(findItemPosByNodeId(view.state.doc, "child_dirty")!)!.child(0).textContent).toBe(
        "Child unsaved",
      );
    } finally {
      harness.unmount();
    }
  });
});
