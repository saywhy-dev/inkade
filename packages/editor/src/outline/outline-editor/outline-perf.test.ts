import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { initInkadeI18n, inkadeI18n } from "@inkade/i18n";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { DecorationSet, EditorView, type Decoration } from "@tiptap/pm/view";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { outlineSchema } from "../outline-schema.ts";
import { OutlineItemNodeView } from "./OutlineItemNodeView.ts";
import { createOutlineLivePreviewPlugin } from "./outline-live-preview.ts";
import type { NodeViewActionBridge, OutlineLatestState } from "./types.ts";
import {
  IDLE_FLIGHT_SYNC_STATE,
  type FlightSyncState,
} from "./useOutlineFlushQueue.ts";
import { useOutlineSyncCoordinator } from "./useOutlineSyncCoordinator.ts";

function makeNode(index: number, overrides?: Partial<OutlineNode>): OutlineNode {
  return {
    id: asOutlineNodeId(`nod_${index}`),
    documentId: asDocumentId("doc_perf"),
    parentNodeId: null,
    orderKey: `a${String(index).padStart(4, "0")}`,
    contentMarkdown: `Node ${index} with **bold** *italic* \`code\` [[Target ${index}]] [link](https://example.com/${index}) #tag${index % 7}`,
    contentText: `Node ${index}`,
    noteMarkdown: index % 5 === 0 ? `Note for **item ${index}**` : "",
    noteText: "",
    checked: index % 3 === 0 ? false : null,
    collapsed: false,
    authorType: index === 0 ? "agent" : "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    deletedAt: null,
    mirrorCount: null,
    embeddedEntity: null,
    ...overrides,
  };
}

function readDecorationAttrs(deco: Decoration): Record<string, string> | undefined {
  return (deco as unknown as { readonly type?: { readonly attrs?: Record<string, string> } }).type
    ?.attrs;
}

beforeAll(() => {
  initInkadeI18n("en-US");
});
afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("Outline 300-node incremental decoration perf & delta meta slots", () => {
  it("updates decorations on a 300-node outline in < 12ms per keystroke while preserving inline decoration semantics", () => {
    const nodes = Array.from({ length: 300 }, (_, i) => makeNode(i));
    const initialDoc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
    const metaSlots = new Map<string, HTMLElement>();

    const plugin = createOutlineLivePreviewPlugin({
      metaSlots,
      needsMetaSlot: (attrs) => attrs.authorType === "agent",
      getHighlightedNodeId: () => null,
      getEmptyLineHint: () => "Type here",
    });

    let state = EditorState.create({
      doc: initialDoc,
      schema: outlineSchema,
      plugins: [plugin],
    });

    // Place cursor inside node 150
    let targetPos = 2;
    let count = 0;
    state.doc.descendants((node, pos) => {
      if (node.type.name === "outlineParagraph") {
        if (count === 150) {
          targetPos = pos + 2;
          return false;
        }
        count += 1;
      }
      return true;
    });
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, targetPos)));

    // Warm up once, then measure 25 keystrokes
    const warmTr = state.tr.insertText("x", targetPos);
    state = state.apply(warmTr);
    targetPos += 1;

    const samples: number[] = [];
    let finalDecoSet: DecorationSet | null = null;
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      const tr = state.tr.insertText("a", targetPos + i);
      state = state.apply(tr);
      const decoSet = plugin.props.decorations?.call(plugin, state) as DecorationSet | undefined;
      const dt = performance.now() - t0;
      samples.push(dt);
      expect(decoSet).toBeInstanceOf(DecorationSet);
      finalDecoSet = decoSet!;
    }

    expect(finalDecoSet).toBeInstanceOf(DecorationSet);
    const paragraphRanges: Array<{ readonly from: number; readonly to: number }> = [];
    state.doc.descendants((node, pos) => {
      if (node.type.name === "outlineParagraph") {
        paragraphRanges.push({ from: pos + 1, to: pos + node.nodeSize - 1 });
      }
      return true;
    });
    expect(paragraphRanges).toHaveLength(300);

    // Verify inactive node 0 retains exact wikilink, external link, tag, and hidden-delimiter decorations
    const node0Range = paragraphRanges[0]!;
    const node0Decos = finalDecoSet!.find(node0Range.from, node0Range.to);
    const node0Wiki = node0Decos.find((d) => readDecorationAttrs(d)?.["data-wikilink"] === "Target 0");
    const node0Link = node0Decos.find(
      (d) => readDecorationAttrs(d)?.["data-external-url"] === "https://example.com/0",
    );
    const node0Tag = node0Decos.find((d) => readDecorationAttrs(d)?.["data-outline-tag"] === "tag0");
    const node0HiddenDelims = node0Decos.filter((d) =>
      (readDecorationAttrs(d)?.class ?? "").includes("text-[0px]"),
    );
    expect(node0Wiki).toBeDefined();
    expect(state.doc.textBetween(node0Wiki!.from, node0Wiki!.to)).toBe("Target 0");
    expect(node0Link).toBeDefined();
    expect(state.doc.textBetween(node0Link!.from, node0Link!.to)).toBe("link");
    expect(node0Tag).toBeDefined();
    expect(state.doc.textBetween(node0Tag!.from, node0Tag!.to)).toBe("#tag0");
    expect(node0HiddenDelims.length).toBeGreaterThanOrEqual(8);

    // Verify edited active node 150 kept decorations aligned after 26 inserted characters (no offset drift)
    const node150Range = paragraphRanges[150]!;
    const node150Decos = finalDecoSet!.find(node150Range.from, node150Range.to);
    const node150Wiki = node150Decos.find(
      (d) => readDecorationAttrs(d)?.["data-wikilink"] === "Target 150",
    );
    const node150Link = node150Decos.find(
      (d) => readDecorationAttrs(d)?.["data-external-url"] === "https://example.com/150",
    );
    const node150Tag = node150Decos.find(
      (d) => readDecorationAttrs(d)?.["data-outline-tag"] === `tag${150 % 7}`,
    );
    expect(node150Wiki).toBeDefined();
    expect(state.doc.textBetween(node150Wiki!.from, node150Wiki!.to)).toBe("Target 150");
    expect(node150Link).toBeDefined();
    expect(state.doc.textBetween(node150Link!.from, node150Link!.to)).toBe("link");
    expect(node150Tag).toBeDefined();
    expect(state.doc.textBetween(node150Tag!.from, node150Tag!.to)).toBe(`#tag${150 % 7}`);

    const avgMs = samples.reduce((a, b) => a + b, 0) / samples.length;
    const maxMs = Math.max(...samples);
    console.log(
      `[outline-perf] 300-node keystroke decoration avg=${avgMs.toFixed(3)}ms max=${maxMs.toFixed(3)}ms`,
    );
    expect(avgMs).toBeLessThan(12);
    expect(maxMs).toBeLessThan(12);
  });

  it("skips setState in syncMetaSlotsState when meta-annotated nodes and attributes have not changed", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    try {
      const container = env.container;
      const root = createRoot(container);
      const nodes = [
        makeNode(0, { authorType: "agent" }),
        makeNode(1, { authorType: "human" }),
        makeNode(2, { authorType: "human" }),
      ];
      const doc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
      let state = EditorState.create({ doc, schema: outlineSchema });

      const slotEl = env.document.createElement("div");
      env.document.body.appendChild(slotEl);
      const metaSlotsMap = new Map<string, HTMLElement>([["nod_0", slotEl]]);
      const viewRef: React.RefObject<EditorView | null> = {
        current: {
          get state() {
            return state;
          },
          composing: false,
          dispatch: () => {},
        } as unknown as EditorView,
      };

      let renderCount = 0;
      let syncFn: (() => void) | null = null;
      let latestMetaEntries: ReadonlyArray<{ readonly nodeId: string; readonly el: HTMLElement }> = [];

      function Harness() {
        renderCount += 1;
        const editorHostRef = useRef<HTMLDivElement | null>(null);
        const metaSlotsMapRef = useRef(metaSlotsMap);
        const lastSyncedNodesRef = useRef<readonly OutlineNode[]>(nodes);
        const flightSyncRef = useRef<FlightSyncState>(IDLE_FLIGHT_SYNC_STATE);
        const isApplyingExternalRef = useRef(false);
        const latestRef = useRef<OutlineLatestState>({
          documentId: asDocumentId("doc_perf"),
          nodes,
          activeNodes: nodes,
          activeById: new Map(nodes.map((n) => [n.id, n])),
          bindingsByNode: new Map(),
          bindingsCountByNode: new Map(),
          focusRootId: null,
          readOnly: false,
          highlightedNodeId: null,
          onBatchMutate: undefined,
          onDeferNode: undefined,
          onDispatchToAde: undefined,
          onPromoteToArticle: undefined,
          onOpenDocument: undefined,
          onClickTag: undefined,
          onOpenMirrorPull: () => {},
          setFocusRootId: () => {},
          emptyLineHint: "",
        });

        const res = useOutlineSyncCoordinator({
          viewRef,
          editorHostRef,
          metaSlotsMapRef,
          lastSyncedNodesRef,
          flightSyncRef,
          isApplyingExternalRef,
          latestRef,
          nodes,
          bindings: [],
          focusRootId: null,
        });

        syncFn = res.syncMetaSlotsState;
        latestMetaEntries = res.metaSlotEntries;
        return React.createElement("div", { ref: editorHostRef });
      }

      act(() => {
        root.render(React.createElement(Harness));
      });
      const initialRenders = renderCount;

      // First sync populates metaSlotEntries
      act(() => {
        syncFn?.();
      });
      expect(latestMetaEntries).toHaveLength(1);
      const rendersAfterFirstSync = renderCount;
      expect(rendersAfterFirstSync).toBe(initialRenders + 1);

      // Simulate typing inside non-meta node 1 -> doc changes, meta nodes unchanged
      const para2Pos = doc.child(0).nodeSize + 2;
      state = state.apply(state.tr.insertText("hello", para2Pos));

      act(() => {
        syncFn?.();
      });

      // Must skip setState -> zero additional React renders
      expect(renderCount).toBe(rendersAfterFirstSync);

      act(() => {
        root.unmount();
      });
    } finally {
      env.cleanup();
    }
  });

  it("batch-collapses and expands a 300-node nested outline within budget without leaking nodeView listeners", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    const onSpy = spyOn(inkadeI18n, "on");
    const offSpy = spyOn(inkadeI18n, "off");
    let view: EditorView | null = null;
    try {
      // 30 parent sections * (1 parent + 9 children) = 300 nodes
      const nodes: OutlineNode[] = [];
      for (let group = 0; group < 30; group += 1) {
        const parentId = asOutlineNodeId(`nod_parent_${group}`);
        nodes.push(
          makeNode(group * 10, {
            id: parentId,
            parentNodeId: null,
            orderKey: `a${String(group).padStart(4, "0")}`,
          }),
        );
        for (let child = 0; child < 9; child += 1) {
          nodes.push(
            makeNode(group * 10 + child + 1, {
              id: asOutlineNodeId(`nod_child_${group}_${child}`),
              parentNodeId: parentId,
              orderKey: `b${String(child).padStart(4, "0")}`,
            }),
          );
        }
      }
      expect(nodes).toHaveLength(300);

      const activeNodeViews = new Set<OutlineItemNodeView>();
      const bridge: NodeViewActionBridge = {
        readOnly: () => false,
        getViewMode: () => "outline",
        onZoomIn: () => {},
        onToggleTodo: () => {},
        onToggleCollapse: () => {},
        onAddNote: () => {},
        onOpenNodeMenu: () => {},
        onDropMove: () => {},
      };

      const doc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
      const state = EditorState.create({ doc, schema: outlineSchema });
      view = new EditorView(env.container, {
        state,
        nodeViews: {
          outlineItem: (node, v, getPos) => {
            const itemView = new OutlineItemNodeView(node, v, getPos, bridge, () => {
              activeNodeViews.delete(itemView);
            });
            activeNodeViews.add(itemView);
            return itemView;
          },
        },
      });
      expect(activeNodeViews.size).toBe(300);

      const buildBatchCollapseTr = (collapsed: boolean) => {
        const tr = view!.state.tr;
        view!.state.doc.descendants((node, pos) => {
          if (node.type.name === "outlineItem") {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, collapsed });
            return false;
          }
          return true;
        });
        return tr;
      };

      // Measure batch collapse of all 30 parents (hiding 270 children).
      const tCollapse0 = performance.now();
      view.dispatch(buildBatchCollapseTr(true));
      const collapseMs = performance.now() - tCollapse0;

      const collapsedParents = env.container.querySelectorAll(
        '[data-outline-item="true"][data-collapsed="true"]',
      );
      expect(collapsedParents.length).toBe(30);
      const pills = env.container.querySelectorAll('[data-outline-collapsed-pill="true"]');
      expect(pills.length).toBe(30);
      expect(pills[0]?.getAttribute("data-hidden-count")).toBe("9");

      // Measure batch expand of all 30 parents.
      const tExpand0 = performance.now();
      view.dispatch(buildBatchCollapseTr(false));
      const expandMs = performance.now() - tExpand0;

      expect(
        env.container.querySelectorAll('[data-outline-item="true"][data-collapsed="true"]').length,
      ).toBe(0);
      expect(env.container.querySelectorAll('[data-outline-collapsed-pill="true"]').length).toBe(0);

      // Repeat 3 more cycles to ensure no nodeView churn or quadratic slowdown.
      let maxCycleMs = 0;
      for (let cycle = 0; cycle < 3; cycle += 1) {
        const tc = performance.now();
        view.dispatch(buildBatchCollapseTr(true));
        view.dispatch(buildBatchCollapseTr(false));
        maxCycleMs = Math.max(maxCycleMs, performance.now() - tc);
      }

      console.log(
        `[outline-perf] 300-node batch collapse=${collapseMs.toFixed(2)}ms expand=${expandMs.toFixed(2)}ms maxCycle=${maxCycleMs.toFixed(2)}ms`,
      );
      expect(collapseMs).toBeLessThan(150);
      expect(expandMs).toBeLessThan(150);
      expect(maxCycleMs).toBeLessThan(250);

      const registeredLangListeners = onSpy.mock.calls.filter(
        ([event]) => event === "languageChanged",
      ).length;
      view.destroy();
      view = null;
      const removedLangListeners = offSpy.mock.calls.filter(
        ([event]) => event === "languageChanged",
      ).length;

      expect(activeNodeViews.size).toBe(0);
      expect(registeredLangListeners).toBe(300);
      expect(removedLangListeners).toBe(registeredLangListeners);
    } finally {
      view?.destroy();
      onSpy.mockRestore();
      offSpy.mockRestore();
      env.cleanup();
    }
  });

  it("cancels pending meta-slot requestAnimationFrame callbacks on unmount", () => {
    const env = installEditorDomEnv({ locale: "en-US" });
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const queued = new Map<number, FrameRequestCallback>();
    const cancelledIds: number[] = [];
    let nextId = 1;
    let stateCallsAfterUnmount = 0;

    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextId++;
      queued.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number) => {
      cancelledIds.push(id);
      queued.delete(id);
    };

    const nodes = [makeNode(0, { authorType: "agent" })];
    const doc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
    const editorHost = env.document.createElement("div");
    env.document.body.appendChild(editorHost);
    let view: EditorView | null = new EditorView(editorHost, {
      state: EditorState.create({ doc, schema: outlineSchema }),
    });
    const root = createRoot(env.container);

    try {
      const slotEl = env.document.createElement("div");
      env.document.body.appendChild(slotEl);
      const metaSlotsMap = new Map<string, HTMLElement>([["nod_0", slotEl]]);
      const viewRef: React.RefObject<EditorView | null> = { current: view };

      function Harness({ currentNodes }: { readonly currentNodes: readonly OutlineNode[] }) {
        const editorHostRef = useRef<HTMLDivElement | null>(editorHost);
        const metaSlotsMapRef = useRef(metaSlotsMap);
        const lastSyncedNodesRef = useRef<readonly OutlineNode[]>(nodes);
        const flightSyncRef = useRef<FlightSyncState>(IDLE_FLIGHT_SYNC_STATE);
        const isApplyingExternalRef = useRef(false);
        const latestRef = useRef<OutlineLatestState>({
          documentId: asDocumentId("doc_perf"),
          nodes: currentNodes,
          activeNodes: currentNodes,
          activeById: new Map(currentNodes.map((n) => [n.id, n])),
          bindingsByNode: new Map(),
          bindingsCountByNode: new Map(),
          focusRootId: null,
          readOnly: false,
          highlightedNodeId: null,
          onBatchMutate: undefined,
          onDeferNode: undefined,
          onDispatchToAde: undefined,
          onPromoteToArticle: undefined,
          onOpenDocument: undefined,
          onClickTag: undefined,
          onOpenMirrorPull: () => {},
          setFocusRootId: () => {},
          emptyLineHint: "",
        });

        useOutlineSyncCoordinator({
          viewRef,
          editorHostRef,
          metaSlotsMapRef,
          lastSyncedNodesRef,
          flightSyncRef,
          isApplyingExternalRef,
          latestRef,
          nodes: currentNodes,
          bindings: [],
          focusRootId: null,
        });
        return null;
      }

      act(() => {
        root.render(React.createElement(Harness, { currentNodes: nodes }));
      });
      // Re-render with a fresh nodes array reference so useOutlineSyncCoordinator's effect
      // also schedules its own meta-slot rAF alongside useOutlineMetaSlots.
      act(() => {
        root.render(React.createElement(Harness, { currentNodes: [...nodes] }));
      });
      const scheduledIds = [...queued.keys()];
      const staleCallbacks = [...queued.values()];
      expect(scheduledIds.length).toBeGreaterThanOrEqual(2);

      // Wrap doc.descendants to confirm stale callbacks never touch the view after unmount.
      const origDescendants = view.state.doc.descendants.bind(view.state.doc);
      view.state.doc.descendants = (fn) => {
        stateCallsAfterUnmount += 1;
        return origDescendants(fn);
      };

      act(() => {
        root.unmount();
      });

      for (const id of scheduledIds) {
        expect(cancelledIds).toContain(id);
      }
      expect(queued.size).toBe(0);

      // Even if a host already dispatched the captured callback before cancellation took effect,
      // the cancelled guard keeps it from touching view/state.
      for (const cb of staleCallbacks) {
        cb(0);
      }
      expect(stateCallsAfterUnmount).toBe(0);
    } finally {
      view?.destroy();
      view = null;
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      env.cleanup();
    }
  });
});
