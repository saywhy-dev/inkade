import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { outlineToProseMirrorDoc } from "../outline/outline-diff-ops.ts";
import { outlineSchema } from "../outline/outline-schema.ts";
import { installEditorDomEnv } from "../test-utils/dom-env.ts";
import { applyDomHighlights, DocumentFindBar, findTextareaMatches } from "./DocumentFindBar.tsx";
import { createProseMirrorFindEngine, createTextareaFindEngine } from "./find-engines.ts";
import {
  createSearchReplacePlugin,
  dispatchViewClearSearch,
  dispatchViewFindNextMatch,
  dispatchViewFindPreviousMatch,
  dispatchViewSetSearchTerm,
  replaceAllMatchesTransaction,
  searchReplacePluginKey,
} from "./prosemirror-search.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  return installEditorDomEnv({
    html: "<!doctype html><body><div id='pm'></div><div id='reader'></div></body>",
    locale: "en-US",
  });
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
    noteText: "",
    mirrorCount: null,
    embeddedEntity: null,
  };
}

describe("DocumentFindBar unified targets", () => {
  it("highlights and steps matches in raw ProseMirror Outline EditorView via Decorations without DOM clobber", () => {
    const env = setupDom();
    const pmHost = env.document.getElementById("pm")!;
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
      env.cleanup();
    }
  });

  it("refuses to mutate live .ProseMirror subtrees in DOM fallback while highlighting static reader DOM", () => {
    const env = setupDom();
    const readerHost = env.document.getElementById("reader")!;
    readerHost.innerHTML =
      '<div class="ProseMirror"><p>Milestone inside editor</p></div><article><p>Milestone inside reader</p></article>';

    try {
      const marks = applyDomHighlights(readerHost, "Milestone", false);
      expect(marks.length).toBe(1);
      expect(readerHost.querySelectorAll(".ProseMirror mark[data-inkade-dom-search]").length).toBe(0);
      expect(readerHost.querySelectorAll("article mark[data-inkade-dom-search]").length).toBe(1);
    } finally {
      env.cleanup();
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
      env.cleanup();
    }
  });
});

describe("Source-mode Find & Replace caret ownership", () => {
  it("keeps original-offset matches when case folding changes the text length", () => {
    // `"İ".toLowerCase()` is two code units, so lower-cased offsets used to slide by one and
    // Replace All rewrote the wrong characters.
    const text = "İstanbul ab";
    expect(findTextareaMatches(text, "nbul", false)).toEqual([{ start: 4, end: 8 }]);
    expect(findTextareaMatches(text, "İstanbul", true)).toEqual([{ start: 0, end: 8 }]);
    expect(findTextareaMatches(text, "Nbul", false)).toEqual([{ start: 4, end: 8 }]);
    expect(text.slice(4, 8)).toBe("nbul");
  });

  it("maps case-insensitive ProseMirror matches and Replace All onto the right range", () => {
    const env = setupDom();
    const pmHost = env.document.getElementById("pm")!;
    const doc = outlineToProseMirrorDoc([makeOutlineNode("n1", "İstanbul ab")]);
    const state = EditorState.create({
      doc,
      schema: outlineSchema,
      plugins: [createSearchReplacePlugin()],
    });
    const view = new EditorView(pmHost, { state });
    try {
      dispatchViewSetSearchTerm(view, "nbul", false);
      const st = searchReplacePluginKey.getState(view.state);
      expect(st?.matches).toHaveLength(1);
      const match = st!.matches[0]!;
      expect(view.state.doc.textBetween(match.from, match.to, "", "")).toBe("nbul");

      const replaceAll = replaceAllMatchesTransaction(view.state, "XYZ");
      expect(replaceAll).not.toBeNull();
      view.dispatch(replaceAll!);
      expect(view.state.doc.textContent).toContain("İstaXYZ ab");
      expect(view.state.doc.textContent).not.toContain("İstanXYZab");
    } finally {
      view.destroy();
      env.cleanup();
    }
  });

  it("highlights the original characters in DOM fallback search, not the folded offset window", () => {
    const env = setupDom();
    const readerHost = env.document.getElementById("reader")!;
    readerHost.innerHTML = "<article><p>İstanbul ab</p></article>";
    try {
      const marks = applyDomHighlights(readerHost, "nbul", false);
      expect(marks).toHaveLength(1);
      expect(marks[0]?.textContent).toBe("nbul");
      expect(readerHost.textContent).toBe("İstanbul ab");
    } finally {
      env.cleanup();
    }
  });

  it("revalidates matches without moving the caret of the textarea the user is typing in", () => {
    const env = setupDom();
    const textarea = env.document.createElement("textarea");
    env.document.body.appendChild(textarea);
    const findInput = env.document.createElement("input");
    env.document.body.appendChild(findInput);
    let text = "alpha beta alpha";
    const engine = createTextareaFindEngine({
      textareaRef: { current: textarea },
      getText: () => text,
      onTextChange: (next) => {
        text = next;
      },
      getRestoreFocusEl: () => findInput,
    });
    try {
      textarea.value = text;
      expect(engine.setQuery("alpha", false)).toEqual({ matchCount: 2, activeIndex: 0 });
      expect(env.document.activeElement).toBe(findInput);

      // The user clicks into the source textarea and types: the draft changes underneath the bar.
      textarea.focus();
      text = `${text}x`;
      textarea.value = text;
      textarea.setSelectionRange(13, 13);
      const status = engine.refreshMatches?.("alpha", false);
      expect(status).toEqual({ matchCount: 2, activeIndex: 0 });
      expect(env.document.activeElement).toBe(textarea);
      expect(textarea.selectionStart).toBe(13);
      expect(textarea.selectionEnd).toBe(13);

      // Stepping matches from the bar still drives the selection (the bar owns focus at that point).
      findInput.focus();
      expect(engine.stepNext()).toEqual({ matchCount: 2, activeIndex: 1 });
      expect(textarea.selectionStart).toBe(11);
      expect(textarea.selectionEnd).toBe(16);
      expect(env.document.activeElement).toBe(findInput);
    } finally {
      env.cleanup();
    }
  });
});

describe("DocumentFindBar source-mode typing", () => {
  it("does not eject the caret from the source textarea while a query is active", async () => {
    const env = setupDom();
    const { createRoot } = await import("react-dom/client");
    const React = await import("react");
    const { act } = React;
    const textarea = env.document.createElement("textarea");
    env.document.body.appendChild(textarea);
    const textareaRef: { current: HTMLTextAreaElement | null } = { current: textarea };
    let draft = "alpha beta alpha";
    textarea.value = draft;
    const host = env.container;
    const root = createRoot(host);

    const render = (value: string, onTextChange: (next: string) => void): void => {
      act(() => {
        root.render(
          React.createElement(DocumentFindBar, {
            canReplace: true,
            onClose: () => {},
            onTextareaValueChange: onTextChange,
            open: true,
            textareaRef,
            textareaValue: value,
          }),
        );
      });
    };

    try {
      render(draft, (next) => {
        draft = next;
      });

      const input = host.querySelector<HTMLInputElement>("input[aria-label]");
      expect(input).not.toBeNull();
      const valueDescriptor = Object.getOwnPropertyDescriptor(
        env.window.HTMLInputElement.prototype,
        "value",
      );
      act(() => {
        valueDescriptor?.set?.call(input, "alpha");
        input?.dispatchEvent(new env.window.Event("input", { bubbles: true }));
      });
      expect(host.querySelector('[data-testid="document-find-counter"]')?.textContent).toBe("1 / 2");

      // Click into the source textarea and type one character.
      act(() => {
        textarea.focus();
      });
      const typed = `${draft}x`;
      textarea.value = typed;
      textarea.setSelectionRange(13, 13);
      render(typed, (next) => {
        draft = next;
      });

      expect(env.document.activeElement).toBe(textarea);
      expect(textarea.selectionStart).toBe(13);
      expect(textarea.selectionEnd).toBe(13);
      // Revalidation only recomputes matches: it never rewrites the draft or reselects match #1.
      expect(textarea.value).toBe(typed);
      expect(draft).toBe("alpha beta alpha");
      expect(host.querySelector('[data-testid="document-find-counter"]')?.textContent).toBe("1 / 2");
    } finally {
      act(() => {
        root.unmount();
      });
      env.cleanup();
    }
  });
});

describe("DocumentFindBar hit targets", () => {
  it("uses comfortable icon-sm controls and larger glyphs for the find bar actions", async () => {
    initInkadeI18n("en-US");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const React = await import("react");
    const html = renderToStaticMarkup(
      React.createElement(DocumentFindBar, {
        canReplace: true,
        onClose: () => undefined,
        onTextareaValueChange: () => undefined,
        open: true,
        textareaRef: { current: null },
        textareaValue: "",
      }),
    );
    const buttonMatches = html.match(/<button[^>]*>/g) ?? [];
    const actionButtons = buttonMatches.filter(
      (tag) =>
        tag.includes('aria-label="Match case"') ||
        tag.includes('aria-label="Previous match"') ||
        tag.includes('aria-label="Next match"') ||
        tag.includes('aria-label="Toggle replace"'),
    );
    expect(actionButtons.length).toBe(4);
    for (const tag of actionButtons) {
      expect(tag).toContain('data-inkade-size="icon-sm"');
      expect(tag).toContain('data-icon-only="true"');
      expect(tag).not.toContain('data-inkade-size="icon-xs"');
    }
  });

  it("reveals the replace row when initialShowReplace flips true while already open", async () => {
    initInkadeI18n("en-US");
    const env = setupDom();
    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const { createRoot } = await import("react-dom/client");
    const { act } = await import("react");
    const React = await import("react");
    const root = createRoot(host);

    const renderBar = (initialShowReplace: boolean) => {
      act(() => {
        root.render(
          React.createElement(DocumentFindBar, {
            canReplace: true,
            initialShowReplace,
            onClose: () => undefined,
            onTextareaValueChange: () => undefined,
            open: true,
            textareaRef: { current: null },
            textareaValue: "alpha beta",
          }),
        );
      });
    };

    try {
      renderBar(false);
      const toggleBefore = host.querySelector('button[aria-label="Toggle replace"]');
      expect(toggleBefore?.getAttribute("aria-pressed")).toBe("false");
      expect(host.querySelectorAll("input").length).toBe(1);

      renderBar(true);
      const toggleAfter = host.querySelector('button[aria-label="Toggle replace"]');
      expect(toggleAfter?.getAttribute("aria-pressed")).toBe("true");
      expect(host.querySelectorAll("input").length).toBe(2);
    } finally {
      act(() => {
        root.unmount();
      });
      env.cleanup();
    }
  });
});
