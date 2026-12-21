import { describe, expect, it, spyOn } from "bun:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { InkadeCodeBlockExtension, inkadeShikiHighlightKey } from "../article/extensions/code-block.ts";
import {
  ensureCodeTokens,
  getCachedShikiHtml,
  getShikiHighlighter,
  highlightCodeToHtml,
  resolveShikiLanguage,
  SHIKI_SUPPORTED_LANGUAGES,
  tokenizeCodeSync,
} from "./shiki-highlighter.ts";

describe("Lazy Shiki highlighter & codeBlock extension", () => {
  it("resolves language aliases and falls back safely for unknown languages", () => {
    expect(resolveShikiLanguage("ts")).toBe("typescript");
    expect(resolveShikiLanguage("PY")).toBe("python");
    expect(resolveShikiLanguage("sh")).toBe("bash");
    expect(resolveShikiLanguage("mermaid")).toBe("mermaid");
    expect(resolveShikiLanguage("unknown-custom-lang")).toBe("plaintext");
    // Prototype keys are not own registrations: `in` used to resolve them to Object.prototype members.
    expect(resolveShikiLanguage("constructor")).toBe("plaintext");
    expect(resolveShikiLanguage("toString")).toBe("plaintext");
    expect(resolveShikiLanguage("hasOwnProperty")).toBe("plaintext");
    expect(SHIKI_SUPPORTED_LANGUAGES).toContain("typescript");
    expect(SHIKI_SUPPORTED_LANGUAGES).toContain("mermaid");
  });

  it("lazily highlights code to HTML and populates the HTML cache", async () => {
    const code = "const greeting: string = 'hello';";
    const html = await highlightCodeToHtml(code, "ts", "light");
    expect(html).not.toBeNull();
    expect(html).toContain("<pre");
    expect(html).toContain("greeting");
    expect(getCachedShikiHtml(code, "typescript", "light")).toBe(html);

    const fallbackHtml = await highlightCodeToHtml("plain text sample", "nonexistent-lang", "dark");
    expect(fallbackHtml).not.toBeNull();
    expect(fallbackHtml).toContain("plain text sample");
  });

  it("tokenizes dual-theme Shiki tokens and decorates ProseMirror codeBlock nodes", async () => {
    const code = "function add(a: number, b: number) {\n  return a + b;\n}";
    const ready = await ensureCodeTokens(code, "ts");
    expect(ready).toBe(true);

    const tokens = tokenizeCodeSync(code, "typescript");
    expect(tokens).not.toBeNull();
    expect(tokens?.length).toBe(3);

    const testSchema = new Schema({
      nodes: {
        doc: { content: "block+" },
        paragraph: { group: "block", content: "text*" },
        codeBlock: {
          group: "block",
          content: "text*",
          marks: "",
          code: true,
          attrs: { language: { default: "plaintext" } },
        },
        text: { group: "inline" },
      },
    });

    const doc = testSchema.node("doc", null, [
      testSchema.node("codeBlock", { language: "ts" }, [testSchema.text(code)]),
    ]);

    const rawPlugins = InkadeCodeBlockExtension.config.addProseMirrorPlugins?.call({
      name: "codeBlock",
      options: InkadeCodeBlockExtension.options,
      storage: {},
      editor: {} as never,
      type: testSchema.nodes["codeBlock"],
      parent: () => [],
    }) ?? [];

    const state = EditorState.create({
      doc,
      schema: testSchema,
      plugins: rawPlugins,
    });

    const decos = inkadeShikiHighlightKey.getState(state);
    expect(decos).toBeDefined();
    const found = decos?.find(0, doc.content.size) ?? [];
    expect(found.length).toBeGreaterThan(0);
    const firstDecoHtml = JSON.stringify(found[0]);
    expect(firstDecoHtml).toContain("inkade-shiki-token");
    expect(firstDecoHtml).toContain("--shiki-light");
    expect(firstDecoHtml).toContain("--shiki-dark");
  });

  it("evicts oldest Shiki HTML and token cache entries when total weight exceeds budget", async () => {
    // Each snippet is ~18k chars of TypeScript -> HTML/token weight far exceeds 100k each,
    // so 16 unique snippets stay well below the 200-entry cap yet exceed the 1M weight budget.
    const makeSnippet = (id: number) =>
      `const marker_${id} = ${id};\n` + "const v = 1 + 2;\n".repeat(1000);

    const htmlFirst = makeSnippet(0);
    await highlightCodeToHtml(htmlFirst, "ts", "light");
    expect(getCachedShikiHtml(htmlFirst, "ts", "light")).not.toBeNull();

    for (let i = 1; i <= 16; i += 1) {
      await highlightCodeToHtml(makeSnippet(i), "ts", "light");
    }
    expect(getCachedShikiHtml(htmlFirst, "ts", "light")).toBeNull();
    expect(getCachedShikiHtml(makeSnippet(16), "ts", "light")).not.toBeNull();

    const tokFirst = makeSnippet(100);
    expect(await ensureCodeTokens(tokFirst, "ts")).toBe(true);
    const hl = await getShikiHighlighter();
    const tokSpy = spyOn(hl, "codeToTokens");
    try {
      // Still cached immediately after insert: zero re-tokenization.
      expect(tokenizeCodeSync(tokFirst, "ts")).not.toBeNull();
      expect(tokSpy).toHaveBeenCalledTimes(0);

      for (let i = 101; i <= 116; i += 1) {
        expect(await ensureCodeTokens(makeSnippet(i), "ts")).toBe(true);
      }
      const callsBeforeLookup = tokSpy.mock.calls.length;

      // Oldest entry must have been evicted by total weight budget -> re-tokenizes on lookup.
      expect(tokenizeCodeSync(tokFirst, "ts")).not.toBeNull();
      expect(tokSpy.mock.calls.length).toBe(callsBeforeLookup + 1);
    } finally {
      tokSpy.mockRestore();
    }
  });
});
