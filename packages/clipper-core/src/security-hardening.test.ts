import { describe, expect, test } from "bun:test";
import { clipperTemplateSchema } from "@inkade/core";
import { parseHTML } from "linkedom";
import { extractArticleFromDocument } from "./extractor.ts";
import { sanitizeMarkdownUrl } from "./html-safety.ts";
import {
  fallbackTrustedTypesHtmlToMarkdown,
  htmlToInkadeMarkdown,
  nodeToInkadeMarkdown,
} from "./markdown.ts";
import { renderClipTemplate, renderTemplateVariables } from "./templates/engine.ts";
import { BUILTIN_CLIPPER_TEMPLATES } from "./templates/presets.ts";
import { prepareLiquidTemplate } from "./templates/preprocessor.ts";
import {
  sanitizeInlineScalar,
  sanitizeLeadingFrontmatter,
  sanitizeWikilinkScalar,
} from "./templates/sanitize.ts";

/** Same predicate the external audit probe uses for "raw HTML leaked into Markdown". */
const RAW_HTML_TAG_RE = /<[a-z]/i;
const EXECUTABLE_HTML_RE = /<script|<iframe|<svg\b|onerror\s*=|onload\s*=/i;

const HOSTILE_PAGE = `<!doctype html><html><head>
<title>&lt;img src=x onerror=alert(document.cookie)&gt; Innocent Post</title>
<meta property="og:title" content="&lt;svg/onload=alert('og')&gt; [[Fake]] | x">
<meta name="description" content="line1&#10;line2&#10;&lt;script&gt;alert('meta')&lt;/script&gt;">
<meta name="author" content="&lt;iframe src=javascript:alert(1)&gt;&lt;/iframe&gt;">
<meta property="og:site_name" content="&lt;img src=x onerror=alert(9)&gt;">
</head><body><article>
<h1>Real Heading</h1>
<p>Legit body paragraph with <a href="javascript:alert('link')">a link</a>.</p>
</article></body></html>`;

describe("@inkade/clipper-core URL scheme allowlist", () => {
  test("rejects javascript/vbscript/data schemes after entity, percent, whitespace and control decoding", () => {
    const blockedLinks = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(2)",
      "  javascript:alert(3)",
      "java\tscript:alert(4)",
      "java\nscript:alert(5)",
      "java\u0000script:alert(6)",
      "&#106;avascript:alert(7)",
      "&#x6A;avascript:alert(8)",
      "javascript&#58;alert(9)",
      "%6Aavascript:alert(10)",
      "vbscript:msgbox(1)",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+",
      "data:application/pdf;base64,JVBERi0=",
      "blob:https://example.com/uuid",
      "file:///etc/passwd",
      "about:blank",
      "chrome-extension://abc/x.js",
    ];
    for (const url of blockedLinks) {
      expect(sanitizeMarkdownUrl(url, "link")).toBeNull();
    }
    expect(sanitizeMarkdownUrl("javascript:alert(1)", "image")).toBeNull();
    expect(
      sanitizeMarkdownUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", "image"),
    ).toBeNull();
  });

  test("keeps http(s), mailto, relative, fragment and protocol-relative targets", () => {
    expect(sanitizeMarkdownUrl("https://example.com/a?b=1&c=2", "link")).toBe(
      "https://example.com/a?b=1&c=2",
    );
    expect(sanitizeMarkdownUrl("http://example.com", "link")).toBe("http://example.com");
    expect(sanitizeMarkdownUrl("mailto:jane@example.com", "link")).toBe(
      "mailto:jane@example.com",
    );
    expect(sanitizeMarkdownUrl("/relative/path.png", "link")).toBe("/relative/path.png");
    expect(sanitizeMarkdownUrl("../up.png", "image")).toBe("../up.png");
    expect(sanitizeMarkdownUrl("#fragment", "link")).toBe("#fragment");
    expect(sanitizeMarkdownUrl("//cdn.example.com/x.png", "image")).toBe(
      "//cdn.example.com/x.png",
    );
    expect(sanitizeMarkdownUrl("data:image/png;base64,iVBORw0KGgo=", "image")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
  });

  test("percent-encodes characters that would break out of a Markdown destination", () => {
    expect(sanitizeMarkdownUrl("https://example.com/a_(b).png", "image")).toBe(
      "https://example.com/a_%28b%29.png",
    );
    expect(sanitizeMarkdownUrl("https://example.com/a b", "link")).toBe(
      "https://example.com/a%20b",
    );
    expect(sanitizeMarkdownUrl('https://example.com/"x"', "link")).toBe(
      "https://example.com/%22x%22",
    );
  });
});

describe("@inkade/clipper-core Markdown pipeline URL hardening", () => {
  test("bare Turndown path degrades unsafe links to text and drops unsafe images", () => {
    expect(htmlToInkadeMarkdown('<a href="javascript:alert(1)">click</a>')).toBe("click");
    expect(
      htmlToInkadeMarkdown('<a href="data:text/html;base64,PHNjcmlwdD4=">data link</a>'),
    ).toBe("data link");
    expect(htmlToInkadeMarkdown('<a href="&#106;avascript:alert(1)">entity</a>')).toBe("entity");
    expect(htmlToInkadeMarkdown('<img src="javascript:alert(1)" alt="bad">')).toBe("");
    expect(
      htmlToInkadeMarkdown('<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="svg">'),
    ).toBe("");

    const md = htmlToInkadeMarkdown(
      [
        '<p><a href="https://example.com/doc">safe</a></p>',
        '<p><a href="mailto:jane@example.com">mail</a></p>',
        '<p><a href="/relative">rel</a></p>',
        '<p><a href="#anchor">frag</a></p>',
        '<p><img src="data:image/png;base64,iVBORw0KGgo=" alt="pixel"></p>',
      ].join(""),
    );
    expect(md).toContain("[safe](https://example.com/doc)");
    expect(md).toContain("[mail](mailto:jane@example.com)");
    expect(md).toContain("[rel](/relative)");
    expect(md).toContain("[frag](#anchor)");
    expect(md).toContain("![pixel](data:image/png;base64,iVBORw0KGgo=)");
    expect(md).not.toMatch(EXECUTABLE_HTML_RE);
  });

  test("nodeToInkadeMarkdown (selection clipping path) applies the same allowlist", () => {
    const { document } = parseHTML(
      '<div><p>Body <a href="javascript:alert(1)">bad</a> <a href="https://ok.example/x">ok</a></p></div>',
    );
    const md = nodeToInkadeMarkdown(document.querySelector("div")!);
    expect(md).toContain("bad");
    expect(md).not.toContain("javascript:");
    expect(md).toContain("[ok](https://ok.example/x)");
  });

  test("Trusted-Types fallback path applies the same allowlist", () => {
    expect(
      fallbackTrustedTypesHtmlToMarkdown('<a href="javascript:alert(1)">click</a>'),
    ).toBe("click");
    expect(
      fallbackTrustedTypesHtmlToMarkdown(
        '<a href="data:text/html;base64,PHNjcmlwdD4=">data</a>',
      ),
    ).toBe("data");
    expect(fallbackTrustedTypesHtmlToMarkdown('<img src="javascript:alert(1)" alt="x">')).toBe("");
    expect(
      fallbackTrustedTypesHtmlToMarkdown(
        '<a href="https://ok.example/x">ok</a> <img src="https://ok.example/i.png" alt="i">',
      ),
    ).toBe("[ok](https://ok.example/x) ![i](https://ok.example/i.png)");
  });
});

describe("@inkade/clipper-core hostile metadata containment", () => {
  const article = extractArticleFromDocument(
    parseHTML(HOSTILE_PAGE).document,
    "https://evil.example.com/post",
  );

  test("page metadata variables are neutralized before interpolation", () => {
    for (const template of [
      "{{ title }}",
      "{{ description }}",
      "{{ author }}",
      "{{ site }}",
      "{{ excerpt }}",
    ]) {
      const rendered = renderTemplateVariables(template, {
        title: article.title,
        description: article.meta.description ?? "",
        author: article.meta.author ?? "",
        site: article.meta.site ?? "",
        excerpt: article.excerpt,
      });
      expect(rendered).not.toMatch(RAW_HTML_TAG_RE);
      expect(rendered).not.toMatch(EXECUTABLE_HTML_RE);
    }
  });

  test("all six built-in templates render hostile metadata without raw HTML or wikilink breakage", () => {
    expect(BUILTIN_CLIPPER_TEMPLATES).toHaveLength(6);
    for (const template of BUILTIN_CLIPPER_TEMPLATES) {
      const plan = renderClipTemplate(template, {
        article,
        now: new Date("2026-12-09T00:00:00.000Z"),
      });

      expect(plan.title).not.toMatch(RAW_HTML_TAG_RE);
      expect(plan.title).not.toContain("]]");
      expect(plan.contentMarkdown).not.toMatch(EXECUTABLE_HTML_RE);
      expect(plan.contentMarkdown).not.toContain("javascript:");
      expect(plan.dailyLine).not.toMatch(RAW_HTML_TAG_RE);
      // The wikilink wrapper is emitted by the `wikilink` filter, so an unsafe target
      // degrades to plain text and no `]]` can appear anywhere.
      expect(plan.dailyLine).not.toContain("]]");
      for (const value of Object.values(plan.properties)) {
        const texts = Array.isArray(value) ? value : [value];
        for (const text of texts) {
          if (typeof text === "string") {
            expect(text).not.toMatch(RAW_HTML_TAG_RE);
            expect(text).not.toMatch(EXECUTABLE_HTML_RE);
          }
        }
      }
    }
  });

  test("body content keeps its Markdown but never carries executable HTML or protocols", () => {
    expect(article.markdown).toContain("Legit body paragraph");
    expect(article.markdown).not.toContain("javascript:");
    const plan = renderClipTemplate(BUILTIN_CLIPPER_TEMPLATES[0]!, { article });
    expect(plan.contentMarkdown).toContain("## Real Heading");
    expect(plan.contentMarkdown).not.toMatch(EXECUTABLE_HTML_RE);
  });

  test("selectorHtml values stay raw by contract but are safe once rendered as Markdown", () => {
    const { document } = parseHTML(
      `<html><body><div class="box"><b>Bold</b> <a href="javascript:alert(1)">x</a></div></body></html>`,
    );
    const template = clipperTemplateSchema.parse({
      id: "tpl-selector-html",
      name: "Selector HTML",
      enabled: true,
      priority: 1,
      triggers: [],
      behavior: "create",
      titleTemplate: "{{ title }}",
      contentTemplate: "{{ selectorHtml:.box | markdown }}",
      tagsTemplate: "clip",
      properties: [],
      appendToDaily: false,
      dailyLineTemplate: "- {{ title }}",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });
    const plan = renderClipTemplate(template, { article, doc: document });
    expect(plan.contentMarkdown).toContain("**Bold** x");
    expect(plan.contentMarkdown).not.toContain("javascript:");
  });
});

describe("@inkade/clipper-core frontmatter & wikilink interpolation safety", () => {
  test("quoted frontmatter scalars cannot be broken out of or inject keys", () => {
    const rendered = renderTemplateVariables(
      '---\ntitle: "{{ title }}"\nauthor: "{{ author }}"\n---\n\nbody',
      {
        title: 'x"\nadmin: true\nfoo: "',
        author: 'Jane "JJ" <jane@example.com>',
      },
    );
    const block = rendered.split("\n---")[0]!;
    expect(block).toContain('title: "x\\" admin: true foo: \\""');
    expect(block).toContain('author: "Jane \\"JJ\\" &lt;jane@example.com>"');
    expect(block.split("\n")).toHaveLength(3);
    expect(block).not.toMatch(/^admin:/m);
    expect(rendered).not.toMatch(RAW_HTML_TAG_RE);
  });

  test("multi-line quoted scalars are folded onto one escaped line", () => {
    expect(sanitizeLeadingFrontmatter('---\ntitle: "multi\nline: injected"\n---\n\nbody')).toBe(
      '---\ntitle: "multi line: injected"\n---\n\nbody',
    );
  });

  test("blocks without a key line (horizontal rules) are left untouched", () => {
    const markdown = "---\n\njust a horizontal rule\n\n---";
    expect(sanitizeLeadingFrontmatter(markdown)).toBe(markdown);
  });

  test("wikilink interpolation stays structurally intact for normal titles", () => {
    expect(renderTemplateVariables("[[{{title}}]]", { title: "Hello World" })).toBe(
      "[[Hello World]]",
    );
    expect(renderTemplateVariables("[[{{title}}]]", { title: "中文标题 ✨ (v2)" })).toBe(
      "[[中文标题 ✨ (v2)]]",
    );
    const { source } = prepareLiquidTemplate("- Read [[{{title}}]] #research");
    expect(source).toBe("- Read {{ title | wikilink }} #research");
  });

  test("hostile titles degrade to plain text instead of breaking the wikilink", () => {
    const rendered = renderTemplateVariables("[[{{title}}]]", {
      title: "Innocent [[Fake]] Post",
    });
    expect(rendered).toBe("Innocent [Fake] Post");
    expect(rendered).not.toContain("]]");
    expect(sanitizeWikilinkScalar("Innocent [[Fake]] Post")).toBe("Innocent [Fake] Post");
    expect(renderTemplateVariables("[[{{title}}]]", { title: "a|b" })).toBe("a|b");
    expect(renderTemplateVariables("[[{{title}}]]", { title: "C# tips" })).toBe("C# tips");
  });

  test("normal prose, punctuation, emoji and body Markdown survive sanitization", () => {
    expect(sanitizeInlineScalar("Hello, 世界 — “quoted” (v2) ✨")).toBe(
      "Hello, 世界 — “quoted” (v2) ✨",
    );
    expect(sanitizeInlineScalar("C++ <vector> usage")).toBe("C++ &lt;vector> usage");
    expect(sanitizeInlineScalar("AT&T 与 R&D")).toBe("AT&T 与 R&D");
    expect(renderTemplateVariables("{{ content }}", { content: "## Heading" })).toBe(
      "## Heading",
    );
  });
});

describe("@inkade/clipper-core string-literal filter pipelines (P2-10)", () => {
  test("string literals followed by Liquid filters render instead of becoming prompt placeholders", () => {
    expect(renderTemplateVariables("{{ 'hello' | append: ' world' }}", {})).toBe("hello world");
    expect(renderTemplateVariables("{{ 'a' | upcase }}", {})).toBe("A");
    expect(renderTemplateVariables('{{ "MiXeD" | downcase }}', {})).toBe("mixed");
    expect(renderTemplateVariables("{{ 'a-b-c' | replace: '-', '+' }}", {})).toBe("a+b+c");
    expect(renderTemplateVariables("{{ 'x' | append: 'y' | upcase }}", {})).toBe("XY");
    const { source } = prepareLiquidTemplate("{{ 'hello' | append: ' world' }}");
    expect(source).toBe("{{ 'hello' | append: ' world' }}");
    expect(source).not.toContain("inkade_prompt");
  });

  test("bare string literals remain deferred AI prompts (including quoted pipes)", () => {
    const bare = prepareLiquidTemplate("{{ 'plain literal' }}");
    expect(bare.source).toBe("{% inkade_prompt 'plain literal' %}");
    const piped = prepareLiquidTemplate('{{ "a | b" }}');
    expect(piped.source).toBe('{% inkade_prompt "a | b" %}');
  });

  test("wikilink-wrapped expressions use the wikilink filter rather than a prompt", () => {
    const { source } = prepareLiquidTemplate("[[{{ title | upcase }}]]");
    expect(source).toBe("{{ title | upcase | wikilink }}");
  });
});
