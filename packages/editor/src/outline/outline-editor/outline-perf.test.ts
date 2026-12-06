import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { JSDOM } from "jsdom";
import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { outlineSchema } from "../outline-schema.ts";
import * as livePreview from "./outline-live-preview.ts";
import type { OutlineLatestState } from "./types.ts";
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
    ...overrides,
  };
}

function installDomEnv() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const prev = {
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  return {
    dom,
    restore: () => {
      Object.assign(globalThis, prev);
      win.close();
    },
  };
}

beforeAll(() => {
  initInkadeI18n("en-US");
});
afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("Outline 300-node incremental decoration perf & delta meta slots", () => {
  it("updates decorations on a 300-node outline in < 12ms per keystroke via incremental plugin/cache", () => {
    const nodes = Array.from({ length: 300 }, (_, i) => makeNode(i));
    const initialDoc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
    const metaSlots = new Map<string, HTMLElement>();

    const createPlugin = (
      livePreview as unknown as {
        createOutlineLivePreviewPlugin?: (opts: {
          metaSlots: Map<string, HTMLElement>;
          needsMetaSlot: (attrs: ReturnType<typeof import("../outline-schema.ts").getOutlineItemAttrs>) => boolean;
          getHighlightedNodeId: () => string | null | undefined;
          getEmptyLineHint: () => string | null;
        }) => import("@tiptap/pm/state").Plugin;
      }
    ).createOutlineLivePreviewPlugin;

    expect(typeof createPlugin).toBe("function");

    const plugin = createPlugin!({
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
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      const tr = state.tr.insertText("a", targetPos + i);
      state = state.apply(tr);
      const decoSet = plugin.props.decorations?.call(plugin, state);
      const dt = performance.now() - t0;
      samples.push(dt);
      expect(decoSet).toBeDefined();
    }

    const avgMs = samples.reduce((a, b) => a + b, 0) / samples.length;
    const maxMs = Math.max(...samples);
    console.log(
      `[outline-perf] 300-node keystroke decoration avg=${avgMs.toFixed(3)}ms max=${maxMs.toFixed(3)}ms`,
    );
    expect(avgMs).toBeLessThan(12);
    expect(maxMs).toBeLessThan(12);
  });

  it("skips setState in syncMetaSlotsState when meta-annotated nodes and attributes have not changed", () => {
    const env = installDomEnv();
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const root = createRoot(container);
      const nodes = [
        makeNode(0, { authorType: "agent" }),
        makeNode(1, { authorType: "human" }),
        makeNode(2, { authorType: "human" }),
      ];
      const doc = outlineToProseMirrorDoc(nodes, null, outlineSchema);
      let state = EditorState.create({ doc, schema: outlineSchema });

      const slotEl = env.dom.window.document.createElement("div");
      env.dom.window.document.body.appendChild(slotEl);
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
          onCreateNode: undefined,
          onUpdateNode: undefined,
          onMoveNode: undefined,
          onDeleteNode: undefined,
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
          syncFragmentName: "outline",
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
      env.restore();
    }
  });
});
