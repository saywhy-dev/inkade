import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import {
  InkadeInlineMarkdown,
  InkadeRichText,
  isSafeInlineMarkdownHref,
  stabilizeStreamingMarkdown,
} from "./index.ts";

beforeAll(() => {
  initInkadeI18n("zh-CN");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("@inkade/editor/render", () => {
  it("preserves snake_case identifiers while formatting emphasis, code, highlights, wikilinks, and block refs", () => {
    const html = renderToStaticMarkup(
      <InkadeInlineMarkdown text="Check `user_id` and my_snake_case_var with **bold**, *italic*, ==hl==, [[Design Spec|Spec]], ((nod_abc1)), and #arch" />,
    );
    expect(html).toContain("my_snake_case_var");
    expect(html).not.toContain("<em>snake</em>");
    expect(html).toContain("<strong");
    expect(html).toContain(">bold</strong>");
    expect(html).toContain("<em");
    expect(html).toContain(">italic</em>");
    expect(html).toContain("<mark");
    expect(html).toContain('data-wikilink="Design Spec"');
    expect(html).toContain("Spec");
    expect(html).toContain('data-block-ref="nod_abc1"');
    expect(html).toContain('data-slot="tag-pill"');
    expect(html).toContain(">arch</span>");
  });

  it("omits inline tags when hideTags is true", () => {
    const html = renderToStaticMarkup(
      <InkadeInlineMarkdown hideTags text="Fix #urgent auth flow" />,
    );
    expect(html).toContain("Fix");
    expect(html).toContain("auth flow");
    expect(html).not.toContain("#urgent");
  });

  it("blocks XSS URI schemes and adds noopener noreferrer on external links", () => {
    expect(isSafeInlineMarkdownHref("https://example.com/a")).toBe(true);
    expect(isSafeInlineMarkdownHref("/docs/doc_1")).toBe(true);
    expect(isSafeInlineMarkdownHref("inkade://doc/doc_1")).toBe(true);
    expect(isSafeInlineMarkdownHref("javascript:alert(1)")).toBe(false);
    expect(isSafeInlineMarkdownHref("Java&#x3A;script:alert(1)")).toBe(false);
    expect(isSafeInlineMarkdownHref("%6aavascript:alert(1)")).toBe(false);
    expect(isSafeInlineMarkdownHref("data:image/svg+xml,<svg onload=alert(1)>")).toBe(false);
    expect(isSafeInlineMarkdownHref("//evil.example.com")).toBe(false);

    const html = renderToStaticMarkup(
      <InkadeInlineMarkdown text="[Safe](https://example.com) and [Bad](javascript:alert(1)) and [Svg](data:image/svg+xml,<svg/>)" />,
    );
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Bad");
    expect(html).toContain("Svg");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:image/svg+xml");
  });

  it("renders rich Markdown AST, callouts, streaming unclosed fences, and citation pills cleanly", () => {
    const partial = stabilizeStreamingMarkdown("Intro [1] and:\n\n```ts\nconst x = 1;");
    expect(partial).toEndWith("```\n");

    const html = renderToStaticMarkup(
      <InkadeRichText
        markdown={[
          "Grounded answer [1] referencing [[Core Plan]] and `arr[1]`.",
          "",
          "> [!NOTE] Caution Title",
          "> Safe body",
          "",
          "- [x] Done",
          "",
          "[Evil](javascript:alert(1))",
        ].join("\n")}
        renderCitation={(idx) => (
          <sup data-test-cite={idx}>[{idx}]</sup>
        )}
        streaming
      />,
    );

    expect(html).toContain('data-test-cite="1"');
    // Code span `[1]` must not become a citation pill
    expect(html).toContain("<code>arr[1]</code>");
    expect(html).toContain('data-callout="note"');
    expect(html).toContain("Caution Title");
    expect(html).toContain('data-wikilink="Core Plan"');
    expect(html).not.toContain("javascript:");
  });

  it("renders non-interactive inline spans when interactive=false so parent buttons stay valid", () => {
    const html = renderToStaticMarkup(
      <InkadeInlineMarkdown
        interactive={false}
        text="See [[Guide]] and ((nod_1)) and [Link](https://example.com) #dev"
      />,
    );
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<a ");
    expect(html).toContain("Guide");
    expect(html).toContain("((nod_1))");
    expect(html).toContain("Link");
  });

  it("keeps zero static heavy engine imports in @inkade/editor/render sources", () => {
    const renderDir = import.meta.dir;
    const files = ["InkadeInlineMarkdown.tsx", "InkadeRichText.tsx", "index.ts"];
    for (const f of files) {
      const content = readFileSync(join(renderDir, f), "utf8");
      expect(content).not.toMatch(/from\s+["'](?:mermaid|shiki|katex|rehype-katex|remark-math|@tiptap\/)/);
      expect(content).not.toContain("markdown-pipeline.ts");
    }
  });
});
