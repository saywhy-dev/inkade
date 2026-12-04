import { describe, expect, it } from "bun:test";
import { Editor, type Extensions, type JSONContent } from "@tiptap/react";
import { JSDOM } from "jsdom";
import { createArticleEditorExtensions } from "../extensions/create-extensions.ts";
import {
  convertArticleBlockAtPos,
  isConvertibleArticleBlockType,
} from "./block-turn-into.ts";

function buildTestExtensions(): Extensions {
  return createArticleEditorExtensions({
    emptyDocPlaceholder: "",
    focusedLinePlaceholder: "",
    yjsFragment: null,
    getBindingById: () => undefined,
  });
}

function withArticleDomEditor(content: JSONContent, run: (editor: Editor) => void): void {
  const dom = new JSDOM("<!doctype html><body><div id='article-editor'></div></body>");
  const prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    DOMParser: globalThis.DOMParser,
    MutationObserver: globalThis.MutationObserver,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    DOMParser: dom.window.DOMParser,
    MutationObserver: dom.window.MutationObserver,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
  });

  try {
    const mount = dom.window.document.getElementById("article-editor");
    const editor = new Editor({
      element: mount,
      extensions: buildTestExtensions(),
      content,
    });
    try {
      run(editor);
    } finally {
      editor.destroy();
    }
  } finally {
    Object.assign(globalThis, prevGlobals);
    dom.window.close();
  }
}

describe("Article EditorDragHandle block conversion", () => {
  it("treats all 9 atom and structured blocks as non-convertible without mutating doc", () => {
    const nonConvertibleSamples: ReadonlyArray<{ readonly type: string; readonly node: JSONContent }> = [
      { type: "image", node: { type: "image", attrs: { src: "https://example.com/a.png" } } },
      { type: "inkadeMathBlock", node: { type: "inkadeMathBlock", attrs: { latex: "E=mc^2" } } },
      {
        type: "inkadeColumns",
        node: {
          type: "inkadeColumns",
          content: [{ type: "inkadeColumn", content: [{ type: "paragraph" }] }],
        },
      },
      {
        type: "table",
        node: {
          type: "table",
          content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph" }] }] }],
        },
      },
      { type: "horizontalRule", node: { type: "horizontalRule" } },
      {
        type: "inkadeArtifact",
        node: { type: "inkadeArtifact", attrs: { artifactId: "art_1", title: "Spec", format: "md" } },
      },
      {
        type: "inkadePending",
        node: { type: "inkadePending", attrs: { bindingId: "bind_1", prompt: "Waiting" } },
      },
      {
        type: "inkadeView",
        node: { type: "inkadeView", attrs: { query: "space:inbox" } },
      },
      {
        type: "inkadeSpeakerNote",
        node: { type: "inkadeSpeakerNote", attrs: { slideId: "s1", notes: "Speak slowly" } },
      },
    ];

    for (const sample of nonConvertibleSamples) {
      expect(isConvertibleArticleBlockType(sample.type)).toBe(false);
      withArticleDomEditor({ type: "doc", content: [sample.node] }, (editor) => {
        const before = editor.getJSON();
        const converted = convertArticleBlockAtPos(editor, 0, "paragraph");
        expect(converted).toBe(false);
        expect(editor.getJSON()).toEqual(before);
      });
    }
  });

  it("preserves text over 60 chars, marks, and inline wikilinks when converting paragraph to toggle or callout", () => {
    const longSuffix =
      " and here is more than sixty characters of detailed follow-up text that must never be truncated or cleared.";
    const richParagraph: JSONContent = {
      type: "paragraph",
      content: [
        { type: "text", text: "Bold intro", marks: [{ type: "bold" }] },
        { type: "text", text: " referencing " },
        {
          type: "inkadeWikilink",
          attrs: { target: "Architecture Spec" },
        },
        { type: "text", text: longSuffix },
      ],
    };

    withArticleDomEditor({ type: "doc", content: [richParagraph] }, (editor) => {
      expect(convertArticleBlockAtPos(editor, 0, "toggle")).toBe(true);
      const doc = editor.state.doc;
      const toggle = doc.firstChild;
      expect(toggle?.type.name).toBe("inkadeToggle");
      expect(toggle?.textContent).toContain("Bold intro");
      expect(toggle?.textContent).toContain(longSuffix);

      const innerPara = toggle?.firstChild;
      expect(innerPara?.type.name).toBe("paragraph");
      let sawBold = false;
      let wikilinkTarget: unknown = null;
      innerPara?.descendants((n) => {
        if (n.isText && n.marks.some((m) => m.type.name === "bold")) sawBold = true;
        if (n.type.name === "inkadeWikilink") wikilinkTarget = n.attrs.target;
      });
      expect(sawBold).toBe(true);
      expect(wikilinkTarget).toBe("Architecture Spec");
    });

    withArticleDomEditor({ type: "doc", content: [richParagraph] }, (editor) => {
      expect(convertArticleBlockAtPos(editor, 0, "callout")).toBe(true);
      const callout = editor.state.doc.firstChild;
      expect(callout?.type.name).toBe("inkadeCallout");
      expect(callout?.textContent).toContain("Bold intro");
      expect(callout?.textContent).toContain(longSuffix);
    });
  });

  it("preserves bulletList structure inside callout and unwraps multi-block wrappers without losing marks or summary", () => {
    const bulletContent: JSONContent = {
      type: "bulletList",
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Alpha" }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Beta" }] }] },
      ],
    };

    withArticleDomEditor({ type: "doc", content: [bulletContent] }, (editor) => {
      expect(convertArticleBlockAtPos(editor, 0, "callout")).toBe(true);
      const callout = editor.state.doc.firstChild;
      expect(callout?.type.name).toBe("inkadeCallout");
      expect(callout?.firstChild?.type.name).toBe("bulletList");
      expect(callout?.firstChild?.childCount).toBe(2);
    });

    const toggleDoc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "inkadeToggle",
          attrs: { summary: "FAQ Title", open: true },
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Detailed answer", marks: [{ type: "italic" }] }],
            },
          ],
        },
      ],
    };

    withArticleDomEditor(toggleDoc, (editor) => {
      expect(convertArticleBlockAtPos(editor, 0, "callout")).toBe(true);
      const callout = editor.state.doc.firstChild;
      expect(callout?.type.name).toBe("inkadeCallout");
      expect(callout?.attrs.title).toBe("FAQ Title");
      expect(callout?.textContent).toBe("Detailed answer");

      expect(convertArticleBlockAtPos(editor, 0, "toggle")).toBe(true);
      const roundTrippedToggle = editor.state.doc.firstChild;
      expect(roundTrippedToggle?.type.name).toBe("inkadeToggle");
      expect(roundTrippedToggle?.attrs.summary).toBe("FAQ Title");

      const countBeforeUnwrap = editor.state.doc.childCount;
      expect(convertArticleBlockAtPos(editor, 0, "paragraph")).toBe(true);
      expect(editor.state.doc.childCount).toBe(countBeforeUnwrap + 1);
      expect(editor.state.doc.child(0).type.name).toBe("paragraph");
      expect(editor.state.doc.child(0).textContent).toBe("FAQ Title");
      expect(editor.state.doc.child(1).type.name).toBe("paragraph");
      expect(editor.state.doc.child(1).textContent).toBe("Detailed answer");
      let sawItalic = false;
      editor.state.doc.child(1).descendants((n) => {
        if (n.isText && n.marks.some((m) => m.type.name === "italic")) sawItalic = true;
      });
      expect(sawItalic).toBe(true);
    });

    withArticleDomEditor(toggleDoc, (editor) => {
      expect(convertArticleBlockAtPos(editor, 0, "bullet")).toBe(true);
      const list = editor.state.doc.firstChild;
      expect(list?.type.name).toBe("bulletList");
      expect(list?.childCount).toBe(2);
      expect(list?.textBetween(0, list.content.size, "\n")).toContain("FAQ Title");
      expect(list?.textBetween(0, list.content.size, "\n")).toContain("Detailed answer");
    });
  });
});
