import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/react";
import { JSDOM } from "jsdom";
import { createArticleEditorExtensions } from "./create-extensions.ts";
import { looksLikeBlockMarkdown } from "../../composer/InkadeSmartPasteExtension.ts";

let dom: JSDOM | null = null;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Text",
  "DocumentFragment",
  "DOMParser",
  "Range",
  "Selection",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

function installJsdom(): void {
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const win = dom.window;
  for (const key of DOM_KEYS) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const val =
      key === "window"
        ? win
        : key === "requestAnimationFrame"
          ? (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0)
          : key === "cancelAnimationFrame"
            ? (id: number) => clearTimeout(id)
            : (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: val,
    });
  }
}

function uninstallJsdom(): void {
  dom?.window.close();
  dom = null;
  for (const key of DOM_KEYS) {
    const desc = savedGlobals.get(key);
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as unknown as Record<string, unknown>)[key];
    }
  }
  savedGlobals.clear();
}

function createTestEditor(content = ""): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  return new Editor({
    element,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "",
      focusedLinePlaceholder: "",
      yjsFragment: null,
      getBindingById: () => undefined,
    }),
    content,
    contentType: "markdown",
  });
}

function dispatchPaste(editor: Editor, data: { plain?: string; html?: string }): boolean {
  let prevented = false;
  const event = {
    clipboardData: {
      files: [],
      getData: (type: string) => {
        if (type === "text/plain") return data.plain ?? "";
        if (type === "text/html") return data.html ?? "";
        return "";
      },
    },
    preventDefault: () => {
      prevented = true;
    },
  } as unknown as ClipboardEvent;

  let handled = false;
  editor.view.someProp("handlePaste", (fn) => {
    if (fn(editor.view, event, editor.state.doc.slice(0, 0))) {
      handled = true;
      return true;
    }
    return false;
  });
  return handled && prevented;
}

describe("looksLikeBlockMarkdown", () => {
  test("recognizes headings, lists, blockquotes, fences, tables, and task lists", () => {
    expect(looksLikeBlockMarkdown("# Heading One\n\n- item a\n- item b\n\n> quote")).toBe(true);
    expect(looksLikeBlockMarkdown("- [ ] Ship fix")).toBe(true);
    expect(looksLikeBlockMarkdown("1. First step")).toBe(true);
    expect(looksLikeBlockMarkdown("```ts\nconst x = 1;\n```")).toBe(true);
    expect(looksLikeBlockMarkdown("| A | B |\n| --- | --- |\n| 1 | 2 |")).toBe(true);
  });

  test("ignores plain prose and bare URLs", () => {
    expect(looksLikeBlockMarkdown("Just plain text with **bold** inline.")).toBe(false);
    expect(looksLikeBlockMarkdown("Paragraph one.\n\nParagraph two.")).toBe(false);
    expect(looksLikeBlockMarkdown("https://example.com/docs/123")).toBe(false);
    expect(looksLikeBlockMarkdown("   ")).toBe(false);
  });
});

describe("InkadeMarkdownPasteExtension", () => {
  beforeEach(() => {
    installJsdom();
  });

  afterEach(() => {
    uninstallJsdom();
  });

  test("parses pasted plain-text block Markdown into headings, bold paragraph, bullet list, and blockquote", () => {
    const editor = createTestEditor("");
    try {
      const md =
        "# Heading One\n\n## Heading Two\n\nplain paragraph with **bold**\n\n- item a\n- item b\n\n> quote line\n";
      const handled = dispatchPaste(editor, { plain: md });
      expect(handled).toBe(true);

      const json = editor.getJSON();
      const nodeTypes = (json.content ?? []).map((n) => n.type);
      expect(nodeTypes).toContain("heading");
      expect(nodeTypes).toContain("bulletList");
      expect(nodeTypes).toContain("blockquote");

      const html = editor.getHTML();
      expect(html).toContain("<h1>Heading One</h1>");
      expect(html).toContain("<h2>Heading Two</h2>");
      expect(html).toContain("<strong>bold</strong>");
      expect(html).toContain("<ul>");
      expect(html).toContain("<blockquote>");
      expect(html).not.toContain("# Heading One");
      expect(html).not.toContain("- item a");
      expect(html).not.toContain("> quote line");
    } finally {
      editor.destroy();
    }
  });

  test("does not intercept when clipboard carries rich text/html", () => {
    const editor = createTestEditor("");
    try {
      const handled = dispatchPaste(editor, {
        plain: "# Heading One",
        html: "<h1>Heading One</h1>",
      });
      expect(handled).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  test("does not intercept when selection is inside a codeBlock", () => {
    const editor = createTestEditor("```markdown\nexisting\n```");
    try {
      editor.commands.setTextSelection(2);
      const handled = dispatchPaste(editor, {
        plain: "# Literal markdown inside code",
      });
      expect(handled).toBe(false);
    } finally {
      editor.destroy();
    }
  });
});
