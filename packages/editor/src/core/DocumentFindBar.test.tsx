import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { JSDOM } from "jsdom";
import { outlineToProseMirrorDoc } from "../outline/outline-diff-ops.ts";
import { outlineSchema } from "../outline/outline-schema.ts";
import { applyDomHighlights, findTextareaMatches } from "./DocumentFindBar.tsx";
import { createProseMirrorFindEngine, createTextareaFindEngine } from "./find-engines.ts";
import {
  createSearchReplacePlugin,
  dispatchViewClearSearch,
  dispatchViewFindNextMatch,
  dispatchViewFindPreviousMatch,
  dispatchViewSetSearchTerm,
  searchReplacePluginKey,
} from "./prosemirror-search.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><body><div id='pm'></div><div id='reader'></div></body>", {
    url: "http://localhost/",
  });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    NodeFilter: globalThis.NodeFilter,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });
  if (!dom.window.Element.prototype.scrollIntoView) {
    dom.window.Element.prototype.scrollIntoView = () => {};
  }
  return {
    dom,
    restore: () => {
      Object.assign(globalThis, prev);
      dom.window.close();
    },
  };
}

function makeOutlineNode(id: string, text: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId("doc_find_test"),
    parentNodeId: null,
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
  };
}

describe("DocumentFindBar unified targets", () => {
  it("highlights and steps matches in raw ProseMirror Outline EditorView via Decorations without DOM clobber", () => {
    const env = setupDom();
    const pmHost = env.dom.window.document.getElementById("pm")!;
    const doc = outlineToProseMirrorDoc([
      makeOutlineNode("n1", "Alpha Milestone review"),
      makeOutlineNode("n2", "Second Milestone check"),
    ]);
    const state = EditorState.create({
      doc,
      schema: outlineSchema,
      plugins: [createSearchReplacePlugin()],
    });
    const view = new EditorView(pmHost, { state });

    try {
      dispatchViewSetSearchTerm(view, "Milestone", false);
      let st = searchReplacePluginKey.getState(view.state);
      expect(st?.matches.length).toBe(2);
      expect(st?.activeIndex).toBe(0);
      expect(pmHost.querySelectorAll(".inkade-search-match").length).toBe(2);
      expect(pmHost.querySelectorAll(".inkade-search-match-active").length).toBe(1);
      expect(pmHost.querySelectorAll("mark[data-inkade-dom-search]").length).toBe(0);

      expect(dispatchViewFindNextMatch(view)).toBe(true);
      st = searchReplacePluginKey.getState(view.state);
      expect(st?.activeIndex).toBe(1);

      expect(dispatchViewFindPreviousMatch(view)).toBe(true);
      st = searchReplacePluginKey.getState(view.state);
      expect(st?.activeIndex).toBe(0);

      dispatchViewClearSearch(view);
      expect(pmHost.querySelectorAll(".inkade-search-match").length).toBe(0);
    } finally {
      view.destroy();
      env.restore();
    }
  });

  it("refuses to mutate live .ProseMirror subtrees in DOM fallback while highlighting static reader DOM", () => {
    const env = setupDom();
    const readerHost = env.dom.window.document.getElementById("reader")!;
    readerHost.innerHTML =
      '<div class="ProseMirror"><p>Milestone inside editor</p></div><article><p>Milestone inside reader</p></article>';

    try {
      const marks = applyDomHighlights(readerHost, "Milestone", false);
      expect(marks.length).toBe(1);
      expect(readerHost.querySelectorAll(".ProseMirror mark[data-inkade-dom-search]").length).toBe(0);
      expect(readerHost.querySelectorAll("article mark[data-inkade-dom-search]").length).toBe(1);
    } finally {
      env.restore();
    }
  });

  it("computes accurate non-overlapping ranges for Markdown Source textarea search", () => {
    const text = "# Heading\nalpha Bravo ALPHA";
    expect(findTextareaMatches(text, "alpha", false)).toEqual([
      { start: 10, end: 15 },
      { start: 22, end: 27 },
    ]);
    expect(findTextareaMatches(text, "alpha", true)).toEqual([{ start: 10, end: 15 }]);
    expect(findTextareaMatches(text, "missing", false)).toEqual([]);
  });

  it("executes FindEngineAdapter strategy lifecycle cleanly for textarea and ProseMirror engines", () => {
    let text = "Hello world, hello Inkade";
    const textareaEngine = createTextareaFindEngine({
      textareaRef: { current: null },
      getText: () => text,
      onTextChange: (next) => {
        text = next;
      },
    });
    expect(textareaEngine.supportsReplace).toBe(true);
    expect(textareaEngine.setQuery("hello", false)).toEqual({ matchCount: 2, activeIndex: 0 });
    expect(textareaEngine.stepNext()).toEqual({ matchCount: 2, activeIndex: 1 });
    textareaEngine.replaceCurrent?.("hi");
    expect(text).toBe("Hello world, hi Inkade");

    const env = setupDom();
    const pmHost = env.dom.window.document.getElementById("pm")!;
    const doc = outlineToProseMirrorDoc([makeOutlineNode("n1", "Strategy Engine Test")]);
    const view = new EditorView(pmHost, {
      state: EditorState.create({
        doc,
        schema: outlineSchema,
        plugins: [createSearchReplacePlugin()],
      }),
    });
    try {
      const pmEngine = createProseMirrorFindEngine(view);
      expect(pmEngine.supportsReplace).toBe(false);
      expect(pmEngine.setQuery("Engine", true)).toEqual({ matchCount: 1, activeIndex: 0 });
      pmEngine.clear();
      expect(pmEngine.readStatus?.()).toEqual({ matchCount: 0, activeIndex: -1 });
    } finally {
      view.destroy();
      env.restore();
    }
  });
});
