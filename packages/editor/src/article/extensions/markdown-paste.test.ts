import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/react";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { createArticleEditorExtensions } from "./create-extensions.ts";
import { looksLikeBlockMarkdown } from "../../core/extensions/smart-paste.ts";

let activeEnv: EditorDomEnv | null = null;

function createTestEditor(content = ""): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  return new Editor({
    element,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "",
      focusedLinePlaceholder: "",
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
    expect(looksLikeBlockMarkdown("| a | b |\n| - | - |\n| 1 | 2 |")).toBe(true);
    expect(looksLikeBlockMarkdown("a | b\n--- | ---\n1 | 2")).toBe(true);
    expect(looksLikeBlockMarkdown("a | b\n:- | -:\n1 | 2")).toBe(true);
    expect(looksLikeBlockMarkdown("| a |\n| - |\n| 1 |")).toBe(true);
    expect(looksLikeBlockMarkdown("| A |\n| --- | --- |\n| 1 | 2 |")).toBe(true);
  });

  test("ignores plain prose and bare URLs", () => {
    expect(looksLikeBlockMarkdown("Just plain text with **bold** inline.")).toBe(false);
    expect(looksLikeBlockMarkdown("Paragraph one.\n\nParagraph two.")).toBe(false);
    expect(looksLikeBlockMarkdown("https://example.com/docs/123")).toBe(false);
    expect(looksLikeBlockMarkdown("   ")).toBe(false);
    expect(looksLikeBlockMarkdown("a | b\nnot a separator")).toBe(false);
    expect(looksLikeBlockMarkdown("foo | bar\n--")).toBe(false);
  });
});

describe("InkadeMarkdownPasteExtension", () => {
  beforeEach(() => {
    activeEnv = installEditorDomEnv();
  });

  afterEach(() => {
    activeEnv?.cleanup();
    activeEnv = null;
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

  test("pastes single-dash and outer-pipe-free GFM tables as real tables", () => {
    for (const md of [
      "| a | b |\n| - | - |\n| 1 | 2 |",
      "a | b\n--- | ---\n1 | 2",
    ]) {
      const editor = createTestEditor("");
      try {
        expect(dispatchPaste(editor, { plain: md })).toBe(true);
        expect(editor.getJSON().content?.some((n) => n.type === "table")).toBe(true);
      } finally {
        editor.destroy();
      }
    }
  });

  test("pastes ragged tables through the same inkadeRaggedTable guard without data loss", () => {
    const ragged = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |";
    const editor = createTestEditor("");
    try {
      expect(dispatchPaste(editor, { plain: ragged })).toBe(true);
      const parsed = editor.getJSON();
      expect(parsed.content?.[0]?.type).toBe("inkadeRaggedTable");
      expect(editor.getMarkdown().trimEnd()).toBe(ragged);
    } finally {
      editor.destroy();
    }
  });

  test("sanitizes pasted plain Markdown raw HTML, javascript images, and rich text/html payloads (F-P2-04)", () => {
    const editor = createTestEditor("");
    try {
      const dangerousMd =
        '# Title\n\n<img src=x onerror=window.__xss=1>\n\n![bad](javascript:window.__xss=2)\n\n```html\n<img src=x onerror=literal()>\n```';
      expect(dispatchPaste(editor, { plain: dangerousMd })).toBe(true);
      const html = editor.getHTML();
      const jsonText = JSON.stringify(editor.getJSON());
      expect(html).not.toContain("onerror=window.__xss");
      expect(html).not.toContain("javascript:");
      expect(jsonText).not.toContain("javascript:");
      expect(jsonText).toContain("onerror=literal()");

      let transformed =
        '<p>Hi</p><img src="x" onerror="window.__xss=3" /><a href="javascript:alert(4)">bad</a><script>alert(5)</script>';
      editor.view.someProp("transformPastedHTML", (fn) => {
        transformed = fn(transformed, editor.view);
        return false;
      });
      expect(transformed).toContain("Hi");
      expect(transformed).not.toContain("onerror");
      expect(transformed).not.toContain("javascript:");
      expect(transformed).not.toContain("<script");
    } finally {
      editor.destroy();
    }
  });
});
