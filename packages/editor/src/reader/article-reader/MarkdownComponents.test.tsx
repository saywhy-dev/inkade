import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoizedMarkdownProse } from "./MarkdownComponents.tsx";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("MarkdownComponents safe URI decoding", () => {
  it("renders malformed percent escapes in wikilink: and ade-thread: hrefs without throwing URIError", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          renderedMarkdown={"See [broken](wikilink:%) and [thread](ade-thread:%E0%A4%A)"}
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain("broken");
    expect(html).toContain("thread");
  });

  it("renders balanced <details>/<summary> toggles and <!-- inkade:columns --> containers safely without enabling raw XSS", () => {
    const md = [
      '<details open onclick="alert(1)">',
      '<summary><img src=x onerror=alert(2)>Architecture Notes</summary>',
      "",
      "Inside toggle with ==key point==.",
      "",
      "</details>",
      "",
      '<details data-open="false">',
      "<summary>Collapsed By Default</summary>",
      "Compact inner line.",
      "</details>",
      "",
      "<!-- inkade:columns -->",
      "",
      "Left column content.",
      "",
      "<!-- inkade:col -->",
      "",
      "Right column <script>alert(3)</script> content.",
      "",
      "<!-- /inkade:columns -->",
    ].join("\n");

    const html = renderToStaticMarkup(
      <InkadeI18nProvider>
        <MemoizedMarkdownProse
          bindings={[]}
          docsByKey={new Map()}
          renderedMarkdown={md}
          spaceById={new Map()}
          theme="light"
        />
      </InkadeI18nProvider>,
    );

    expect(html).toContain('data-type="inkade-toggle"');
    expect(html).toContain("inkade-toggle");
    expect(html).toContain("<summary");
    expect(html).toContain("Architecture Notes");
    expect(html).toContain("Collapsed By Default");
    expect(html).toContain("Compact inner line.");
    expect(html).toContain('data-type="inkade-columns"');
    expect(html).toContain('data-type="inkade-column"');
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("Left column content.");
    expect(html).toContain("Right column");

    expect(html).not.toContain("onclick=");
    expect(html).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('node="[object Object]"');
  });
});
