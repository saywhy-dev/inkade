import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView, type Decoration, type DecorationSet } from "@tiptap/pm/view";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { outlineSchema } from "../outline-schema.ts";
import {
  buildLivePreviewDecorations,
  createOutlineLivePreviewPlugin,
  outlineDecoPluginKey,
} from "./outline-live-preview.ts";

let domEnv: EditorDomEnv | null = null;

function makeDoc(lines: readonly string[]) {
  const itemType = outlineSchema.nodes["outlineItem"];
  const paraType = outlineSchema.nodes["outlineParagraph"];
  return outlineSchema.topNodeType.create(
    null,
    lines.map((line, index) =>
      itemType.create(
        {
          nodeId: `node_${index}`,
          checked: null,
          collapsed: false,
          authorType: "human",
          sourceBindingId: null,
          mirrorOfNodeId: null,
          rolledOverToDocId: null,
        },
        [paraType.create(null, line ? [outlineSchema.text(line)] : [])],
      ),
    ),
  );
}

interface NormalizedDeco {
  readonly from: number;
  readonly to: number;
  readonly attrs: Record<string, unknown>;
}

function serializeDecoSet(set: DecorationSet, docSize: number): NormalizedDeco[] {
  return set
    .find(0, docSize)
    .map((deco: Decoration) => {
      const raw = deco as unknown as {
        readonly from: number;
        readonly to: number;
        readonly type?: { readonly attrs?: Record<string, unknown> };
      };
      return {
        from: raw.from,
        to: raw.to,
        attrs: raw.type?.attrs ?? {},
      };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to || JSON.stringify(a.attrs).localeCompare(JSON.stringify(b.attrs)));
}

function findHiddenDelimiterRanges(set: DecorationSet, docSize: number): Array<[number, number]> {
  return serializeDecoSet(set, docSize)
    .filter((d) => typeof d.attrs.class === "string" && d.attrs.class.includes("text-[0px]"))
    .map((d) => [d.from, d.to]);
}

describe("outline-live-preview syntax hiding, cursor reveal, and incremental parity", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(() => {
    domEnv?.cleanup();
    domEnv = null;
  });

  it("hides delimiters for bold, italic, code, wikilink, and highlight when cursor is outside and reveals them when cursor enters", () => {
    const line = "See **bold** and *italic* and `code` and [[Target Doc]] and ==marked==";
    const doc = makeDoc([line, "Caret resting line"]);
    const metaSlots = new Map<string, HTMLElement>();

    // Place caret on the second item so all constructs on line 1 are outside selection
    const secondItemStart = doc.child(0).nodeSize + 2;
    const plugin = createOutlineLivePreviewPlugin({
      metaSlots,
      needsMetaSlot: () => false,
      getHighlightedNodeId: () => null,
      getEmptyLineHint: () => null,
    });

    let state = EditorState.create({
      doc,
      schema: outlineSchema,
      selection: TextSelection.create(doc, secondItemStart),
      plugins: [plugin],
    });

    const paraStart = 2;
    const decoOutside = outlineDecoPluginKey.getState(state)!.decoSet;
    const serializedOutside = serializeDecoSet(decoOutside, state.doc.content.size);
    const hiddenOutside = findHiddenDelimiterRanges(decoOutside, state.doc.content.size);

    // Expect hidden delimiters for all 5 constructs (2 delimiters each = 10 ranges)
    expect(hiddenOutside).toHaveLength(10);

    // Styled inner spans match exact semantic classes/data attributes
    const boldStart = paraStart + line.indexOf("bold");
    const italicStart = paraStart + line.indexOf("italic");
    const codeStart = paraStart + line.indexOf("code");
    const wikiStart = paraStart + line.indexOf("Target Doc");
    const markStart = paraStart + line.indexOf("marked");

    const classStr = (val: unknown): string => (typeof val === "string" ? val : "");

    expect(
      serializedOutside.some(
        (d) =>
          d.from === boldStart &&
          d.to === boldStart + 4 &&
          classStr(d.attrs.class).includes("font-semibold"),
      ),
    ).toBe(true);
    expect(
      serializedOutside.some(
        (d) =>
          d.from === italicStart &&
          d.to === italicStart + 6 &&
          classStr(d.attrs.class).includes("italic"),
      ),
    ).toBe(true);
    expect(
      serializedOutside.some(
        (d) =>
          d.from === codeStart &&
          d.to === codeStart + 4 &&
          classStr(d.attrs.class).includes("font-mono"),
      ),
    ).toBe(true);
    expect(
      serializedOutside.some(
        (d) =>
          d.from === wikiStart &&
          d.to === wikiStart + "Target Doc".length &&
          d.attrs["data-wikilink"] === "Target Doc",
      ),
    ).toBe(true);
    expect(
      serializedOutside.some(
        (d) =>
          d.from === markStart &&
          d.to === markStart + 6 &&
          classStr(d.attrs.class).includes("bg-amber-500/20"),
      ),
    ).toBe(true);

    // Moving cursor inside each construct reveals its delimiters (only 8 hidden delimiters remain)
    const probes = [
      { label: "bold", pos: boldStart + 1 },
      { label: "italic", pos: italicStart + 1 },
      { label: "code", pos: codeStart + 1 },
      { label: "wikilink", pos: wikiStart + 2 },
      { label: "highlight", pos: markStart + 1 },
    ];

    for (const probe of probes) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, probe.pos)));
      const decos = outlineDecoPluginKey.getState(state)!.decoSet;
      const hidden = findHiddenDelimiterRanges(decos, state.doc.content.size);
      expect(hidden).toHaveLength(8);
    }
  });

  it("matches full buildLivePreviewDecorations recomputation after every incremental transaction", () => {
    const doc = makeDoc([
      "First **strong** item with [[Alpha]]",
      "Second `snippet` and ==glow== item",
      "Third *slanted* item",
    ]);
    const metaSlots = new Map<string, HTMLElement>();
    const plugin = createOutlineLivePreviewPlugin({
      metaSlots,
      needsMetaSlot: () => false,
      getHighlightedNodeId: () => null,
      getEmptyLineHint: () => null,
    });

    let state = EditorState.create({
      doc,
      schema: outlineSchema,
      selection: TextSelection.create(doc, 2),
      plugins: [plugin],
    });

    const assertMatchesFull = () => {
      const incremental = outlineDecoPluginKey.getState(state)!.decoSet;
      const full = buildLivePreviewDecorations(
        state.doc,
        state.selection.from,
        state.selection.to,
        metaSlots,
        () => false,
        null,
        null,
      );
      expect(serializeDecoSet(incremental, state.doc.content.size)).toEqual(
        serializeDecoSet(full, state.doc.content.size),
      );
    };

    assertMatchesFull();

    // 1. Insert text inside item 0
    state = state.apply(state.tr.insertText(" extra", 2 + 5));
    assertMatchesFull();

    // 2. Move selection into item 1's `snippet`
    const item1Start = state.doc.child(0).nodeSize + 2;
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, item1Start + 10)));
    assertMatchesFull();

    // 3. Edit item 1 to break and restore ==glow== syntax
    const glowPos = item1Start + state.doc.child(1).child(0).textContent.indexOf("==glow==");
    state = state.apply(state.tr.delete(glowPos, glowPos + 1));
    assertMatchesFull();
    state = state.apply(state.tr.insertText("=", glowPos));
    assertMatchesFull();

    // 4. Jump cursor to item 2 inside *slanted* and append new **bold** syntax
    const item2Start = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + 2;
    let appendTr = state.tr.insertText(
      " **added**",
      item2Start + state.doc.child(2).child(0).content.size,
    );
    appendTr = appendTr.setSelection(TextSelection.create(appendTr.doc, item2Start + 8));
    state = state.apply(appendTr);
    assertMatchesFull();

    // 5. Move cursor back to item 0 inside [[Alpha]]
    const alphaPos = 2 + state.doc.child(0).child(0).textContent.indexOf("Alpha");
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, alphaPos + 1)));
    assertMatchesFull();
  });

  it("hides first-line **bold** delimiters on initial blurred mount even with selection at pos=2, reveals on focus, and re-hides on blur", () => {
    const doc = makeDoc(["**Engineering Focus & Agent Dispatches**", "Follow-up task"]);
    const metaSlots = new Map<string, HTMLElement>();
    const plugin = createOutlineLivePreviewPlugin({
      metaSlots,
      needsMetaSlot: () => false,
      getHighlightedNodeId: () => null,
      getEmptyLineHint: () => null,
      trackFocus: true,
      getIsReadOnly: () => false,
    });

    const mount = domEnv!.container;
    const state = EditorState.create({
      doc,
      schema: outlineSchema,
      plugins: [plugin],
    });
    expect(state.selection.from).toBe(2);

    const view = new EditorView(mount, { state });
    try {
      const initialDecos = outlineDecoPluginKey.getState(view.state)!.decoSet;
      expect(findHiddenDelimiterRanges(initialDecos, view.state.doc.content.size)).toEqual([
        [2, 4],
        [40, 42],
      ]);

      view.dom.dispatchEvent(new window.FocusEvent("focus"));
      const focusedDecos = outlineDecoPluginKey.getState(view.state)!.decoSet;
      expect(findHiddenDelimiterRanges(focusedDecos, view.state.doc.content.size)).toEqual([]);

      view.dom.dispatchEvent(new window.FocusEvent("blur"));
      const blurredDecos = outlineDecoPluginKey.getState(view.state)!.decoSet;
      expect(findHiddenDelimiterRanges(blurredDecos, view.state.doc.content.size)).toEqual([
        [2, 4],
        [40, 42],
      ]);
    } finally {
      view.destroy();
    }
  });
});
