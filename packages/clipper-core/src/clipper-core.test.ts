import { describe, expect, test } from "bun:test";
import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import { parseHTML } from "linkedom";
import {
  applyFilterPipeline,
  BUILTIN_CLIPPER_TEMPLATES,
  CLIPPER_ROOT_ELEMENT_ID,
  CLIPPER_UI_CHROME_ATTR,
  cloneDocumentWithFlattenedShadowDom,
  extractArticleFromDocument,
  extractArticleFromDocumentAsync,
  extractRegionFromElement,
  extractSelectionHighlightAnchor,
  formatMarkdownBlockquote,
  htmlToInkadeMarkdown,
  inferClipImageFilename,
  matchTemplateForPage,
  pickBestSrcsetCandidate,
  renderClipTemplate,
  renderTemplateVariables,
  safeDomain,
  safeParseUrl,
} from "./index.ts";

function buildTestDocument(html: string): Document {
  return parseHTML(html).document;
}

describe("@inkade/clipper-core extraction & markdown", () => {
  test("exports shared DOM constants, URL helpers, MIME inference, and blockquote formatting", () => {
    expect(CLIPPER_ROOT_ELEMENT_ID).toBe("inkade-clipper-root");
    expect(CLIPPER_UI_CHROME_ATTR).toBe("data-inkade-ui-chrome");
    expect(safeParseUrl("https://docs.inkade.dev/guide")?.hostname).toBe("docs.inkade.dev");
    expect(safeParseUrl("not a url")).toBeNull();
    expect(safeDomain("https://docs.inkade.dev/guide")).toBe("docs.inkade.dev");
    expect(safeDomain("not a url")).toBe("");
    expect(formatMarkdownBlockquote("First\n\nSecond")).toBe("> First\n>\n> Second");
    expect(inferClipImageFilename("https://cdn.example.com/photo", "image/webp", 0)).toBe(
      "clip-image-1.webp",
    );
    expect(inferClipImageFilename("bad url", "image/svg+xml", 2)).toBe("clip-image-3.svg");
  });

  test("extracts article metadata, favicon, og:image, schema.org, and clean markdown", () => {
    const doc = buildTestDocument(`<!doctype html>
<html>
  <head>
    <title>Test Article Title</title>
    <link rel="icon" href="/assets/favicon.png" />
    <meta property="og:image" content="/assets/cover.webp" />
    <meta name="description" content="A concise summary of the article." />
    <meta name="author" content="Ada Lovelace" />
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Article","headline":"Analytical Engine Notes"}
    </script>
  </head>
  <body>
    <article>
      <h1>Analytical Engine Notes</h1>
      <p class="kicker">Computing History</p>
      <p>The Analytical Engine weaves algebraic patterns just as the Jacquard loom weaves flowers and leaves.</p>
      <p>It supports conditional branching, loops, and symbolic manipulation across extensive memory tables.</p>
    </article>
  </body>
</html>`);

    const article = extractArticleFromDocument(doc, "https://example.com/posts/engine");
    expect(article.title).toContain("Analytical Engine");
    expect(article.meta.domain).toBe("example.com");
    expect(article.meta.favicon).toBe("https://example.com/assets/favicon.png");
    expect(article.meta.image).toBe("https://example.com/assets/cover.webp");
    expect(article.meta.schemaTypes).toContain("Article");
    expect(article.markdown).toContain("Jacquard loom");
  });

  test("flattens open shadow roots when cloning and strips #inkade-clipper-root", () => {
    const doc = buildTestDocument(`<!doctype html><html><body>
      <main id="host">Light fallback</main>
      <div id="inkade-clipper-root">Clipper UI chrome</div>
    </body></html>`);

    const host = doc.querySelector("#host") as Element & { shadowRoot?: ShadowRoot | null };
    const shadowFrag = doc.createDocumentFragment();
    const shadowP = doc.createElement("p");
    shadowP.textContent = "Inside Shadow DOM paragraph";
    shadowFrag.appendChild(shadowP);
    Object.defineProperty(host, "shadowRoot", {
      value: shadowFrag,
      configurable: true,
    });

    const cloned = cloneDocumentWithFlattenedShadowDom(doc);
    expect(cloned.body.textContent).toContain("Inside Shadow DOM paragraph");
    expect(cloned.body.textContent).not.toContain("Clipper UI chrome");
  });

  test("converts tables, code blocks, math, images, checkboxes, and strikethrough to clean GFM", () => {
    expect(pickBestSrcsetCandidate("/small.jpg 320w, /large.jpg 1280w")).toBe("/large.jpg");

    const md = htmlToInkadeMarkdown(`
      <h1>Heading</h1>
      <pre data-lang="ts"><code>const x = 1 + 2;</code></pre>
      <table>
        <tr><th>Name</th><th>Role</th></tr>
        <tr><td>Ada</td><td>Mathematician | Pioneer</td></tr>
      </table>
      <span class="katex"><annotation encoding="application/x-tex">E = mc^2</annotation></span>
      <p><del>old</del></p>
      <ul><li><input type="checkbox" checked /> Done task</li></ul>
      <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" alt="spacer" />
      <img srcset="/img-400.png 400w, /img-1200.png 1200w" alt="Diagram [v1]" />
    `);

    expect(md).toContain("```ts\nconst x = 1 + 2;\n```");
    expect(md).toContain("| Name | Role |");
    expect(md).toContain("Mathematician \\| Pioneer");
    expect(md).toContain("$E = mc^2$");
    expect(md).toContain("~~old~~");
    expect(md).toContain("[x]");
    expect(md).not.toContain("spacer");
    expect(md).toContain("![Diagram \\[v1\\]](/img-1200.png)");
  });

  test("supports region extraction, async adapter override, and highlight anchor context", async () => {
    const doc = buildTestDocument(`<!doctype html><html><body>
      <section id="target"><h2>Region Title</h2><p>Intro before. First important sentence. Trailing context after.</p></section>
    </body></html>`);
    const target = doc.querySelector("#target")!;
    const region = extractRegionFromElement(target, "https://example.com/page");
    expect(region.extractor).toBe("region-picker");
    expect(region.markdown).toContain("Region Title");

    const asyncRes = await extractArticleFromDocumentAsync(doc, "https://example.com/custom", {
      adapterOverride: () =>
        Promise.resolve({
          id: "custom-test",
          title: "Adapter Title",
          markdown: "Adapter body text",
          author: "Grace Hopper",
        }),
    });
    expect(asyncRes.extractor).toBe("adapter:custom-test");
    expect(asyncRes.title).toBe("Adapter Title");
    expect(asyncRes.meta.author).toBe("Grace Hopper");

    const mockSelection = {
      rangeCount: 0,
      toString: () => "First important sentence.",
    } as unknown as Selection;
    const anchor = extractSelectionHighlightAnchor(doc, {
      pageUrl: "https://example.com/page",
      title: "Page Title",
      selection: mockSelection,
    });
    expect(anchor?.quote).toBe("First important sentence.");
    expect(anchor?.prefixContext).toContain("Intro before.");
    expect(anchor?.suffixContext).toContain("Trailing context");
  });
});

describe("@inkade/clipper-core LiquidJS template engine & filters", () => {
  test("evaluates colon and Liquid filters accurately", () => {
    expect(applyFilterPipeline("  hello world  ", ["trim", "title", 'replace:" ":""'])).toBe(
      "HelloWorld",
    );
    expect(applyFilterPipeline("Line 1\nLine 2", ['callout:"tip"'])).toBe("> [!TIP]\n> Line 1\n> Line 2");
    expect(applyFilterPipeline("Inkade Note", ["wikilink"])).toBe("[[Inkade Note]]");
    expect(applyFilterPipeline("a, b, a, c", ["split:','", "unique", "join:' | '"])).toBe("a | b | c");
    expect(applyFilterPipeline("2026-05-09T14:05:06Z", ['date:"YYYY-MM-DD"'])).toBe("2026-05-09");
    expect(applyFilterPipeline("Hello World!", ["slug"])).toBe("hello-world");
    expect(applyFilterPipeline("", ['default:"Fallback"'])).toBe("Fallback");
  });

  test("renders variables, dynamic selectors, control flow, and conditional AI prompts via LiquidJS", () => {
    const doc = buildTestDocument(`<!doctype html>
<html>
  <head>
    <meta name="description" content="Dynamic meta desc" />
    <script type="application/ld+json">
      {"@type":"TechArticle","headline":"Liquid Engine Design"}
    </script>
  </head>
  <body>
    <span class="kicker">Architecture</span>
    <div class="box"><strong>Bold</strong> detail</div>
  </body>
</html>`);

    const article = extractArticleFromDocument(doc, "https://docs.inkade.dev/guide");
    const template: ClipperTemplate = clipperTemplateSchema.parse({
      id: "tpl-custom",
      name: "Custom Liquid Template",
      description: "Liquid test template",
      enabled: true,
      priority: 10,
      triggers: [],
      behavior: "create",
      titleTemplate: "{{ title }} — {{ domain }}",
      contentTemplate: [
        "Kicker: {{ selector:.kicker }}",
        "Meta: {{ meta:description }}",
        "Schema: {{ schema:@TechArticle.headline }}",
        "Box: {{ selectorHtml:.box | markdown }}",
        '{% if !author %}No Author Prompt: {{"Extract implicit author"}}{% endif %}',
        '{% if highlightList %}{% for h in highlightList %}- {{ h }}\n{% endfor %}{% endif %}',
        '{% unless selection %}Full capture: {{"Summarize key takeaways"}}{% endunless %}',
        "ProtoCheck: {{ article.constructor.name }}",
      ].join("\n"),
      tagsTemplate: "{{ selector:.kicker | lower }}, tech",
      properties: [
        { key: "wordCount", type: "number", valueTemplate: "420" },
        { key: "reviewed", type: "boolean", valueTemplate: "true" },
        { key: "topics", type: "list", valueTemplate: "liquid, clipper" },
      ],
      appendToDaily: true,
      dailyLineTemplate: "- [{{ title }}]({{ url }})",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });

    const plan = renderClipTemplate(template, {
      article: {
        ...article,
        title: "LiquidJS Upgrade",
        meta: { ...article.meta, author: "" },
      },
      doc,
      highlights: [{ quote: "Highlight One", color: "yellow" }],
      now: new Date("2026-11-25T10:30:00.000Z"),
    });

    expect(plan.title).toBe("LiquidJS Upgrade — docs.inkade.dev");
    expect(plan.contentMarkdown).toContain("Kicker: Architecture");
    expect(plan.contentMarkdown).toContain("Meta: Dynamic meta desc");
    expect(plan.contentMarkdown).toContain("Schema: Liquid Engine Design");
    expect(plan.contentMarkdown).toContain("Box: **Bold** detail");
    expect(plan.contentMarkdown).toContain("- Highlight One");
    expect(plan.contentMarkdown).toContain("ProtoCheck:");
    expect(plan.contentMarkdown).not.toContain("Function");
    expect(plan.pendingPrompts).toHaveLength(2);
    expect(plan.pendingPrompts[0]?.prompt).toBe("Extract implicit author");
    expect(plan.pendingPrompts[1]?.prompt).toBe("Summarize key takeaways");
    expect(plan.tags).toEqual(["architecture", "tech"]);
    expect(plan.properties).toEqual({
      wordCount: 420,
      reviewed: true,
      topics: ["liquid", "clipper"],
    });
    expect(plan.dailyLine).toBe("- [LiquidJS Upgrade — docs.inkade.dev](https://docs.inkade.dev/guide)");
  });

  test("renderTemplateVariables handles server daily-note variables via LiquidJS", () => {
    const out = renderTemplateVariables("# {{ date }}\n\nWelcome on {{ weekday }}!", {
      date: "2026-11-25",
      weekday: "Wednesday",
    });
    expect(out).toBe("# 2026-11-25\n\nWelcome on Wednesday!");
  });

  test("matches built-in templates and prefers higher-specificity regex/url triggers", () => {
    expect(BUILTIN_CLIPPER_TEMPLATES.length).toBeGreaterThanOrEqual(4);
    const matched = matchTemplateForPage(BUILTIN_CLIPPER_TEMPLATES, {
      url: "https://github.com/org/repo",
    });
    expect(matched.autoMatched).toBe(true);
    expect(matched.template?.id).toBe("tpl_github_repo");
  });

  test("handles dynamic selectorHtml, schema arrays, elsif/unless, for loops, and full property coercion", () => {
    const doc = buildTestDocument(`<!doctype html>
<html>
  <head>
    <script type="application/ld+json">
      [
        {"@type":"Organization","name":"Inkade Org"},
        {
          "@type":["NewsArticle","Article"],
          "headline":"Schema Array Headline",
          "authors":[{"name":"Ada"},{"name":"Grace"}]
        }
      ]
    </script>
  </head>
  <body>
    <div class="rich-card"><h3>Card Title</h3><p><em>Emphasized</em> text</p></div>
    <span class="chip">alpha</span>
    <span class="chip">beta</span>
  </body>
</html>`);

    const article = extractArticleFromDocument(doc, "https://example.com/schema-array");
    const template: ClipperTemplate = clipperTemplateSchema.parse({
      id: "tpl-branches",
      name: "Branches & Schema Array",
      enabled: true,
      priority: 5,
      triggers: [],
      behavior: "create",
      titleTemplate: "{{ schema:@Article.headline }}",
      contentTemplate: [
        "Org: {{ schema:name }}",
        "SecondAuthor: {{ schema:@Article.authors.1.name }}",
        "FirstAuthorImplicit: {{ schema:@Article.authors.name }}",
        "Card: {{ selectorHtml:.rich-card | markdown }}",
        '{% if author == "Bob" %}BranchA{% elsif domain == "example.com" %}BranchElsif{% else %}BranchElse{% endif %}',
        "{% unless selection %}NoSelectionBranch{% endunless %}",
        "{% for chip in selector:.chip %}* {{ chip }}\n{% endfor %}",
      ].join("\n"),
      tagsTemplate: "clip",
      properties: [
        { key: "countWithCommas", type: "number", valueTemplate: "1,234.5" },
        { key: "badNumber", type: "number", valueTemplate: "not-a-number" },
        { key: "boolYes", type: "boolean", valueTemplate: "yes" },
        { key: "boolOne", type: "boolean", valueTemplate: "1" },
        { key: "boolFalse", type: "boolean", valueTemplate: "no" },
        { key: "cnList", type: "list", valueTemplate: "知识库，本地优先\nMarkdown" },
        { key: "pubDate", type: "date", valueTemplate: "2026-12-01" },
        { key: "summary", type: "text", valueTemplate: "  Trimmed summary  " },
      ],
      appendToDaily: false,
      dailyLineTemplate: "",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    });

    const plan = renderClipTemplate(template, { article, doc });
    expect(plan.title).toBe("Schema Array Headline");
    expect(plan.contentMarkdown).toContain("Org: Inkade Org");
    expect(plan.contentMarkdown).toContain("SecondAuthor: Grace");
    expect(plan.contentMarkdown).toContain("FirstAuthorImplicit: Ada");
    expect(plan.contentMarkdown).toContain("### Card Title");
    expect(plan.contentMarkdown).toContain("*Emphasized* text");
    expect(plan.contentMarkdown).toContain("BranchElsif");
    expect(plan.contentMarkdown).toContain("NoSelectionBranch");
    expect(plan.contentMarkdown).toContain("* alpha");
    expect(plan.contentMarkdown).toContain("* beta");
    expect(plan.properties).toEqual({
      countWithCommas: 1234.5,
      badNumber: "not-a-number",
      boolYes: true,
      boolOne: true,
      boolFalse: false,
      cnList: ["知识库", "本地优先", "Markdown"],
      pubDate: "2026-12-01",
      summary: "Trimmed summary",
    });
  });

  test("markdown handles nested table fallback, MathJax containers, 4-backtick code fences, and 2x srcset", () => {
    expect(pickBestSrcsetCandidate("/img-1x.png 1x, /img-2x.png 2x, /img-1.5x.png 1.5x")).toBe(
      "/img-2x.png",
    );

    const md = htmlToInkadeMarkdown(`
      <article>
        <table id="outer">
          <tr>
            <td>Outer Cell</td>
            <td>
              <table id="inner">
                <tr><th>Key</th><th>Val</th></tr>
                <tr><td>A</td><td>1</td></tr>
              </table>
            </td>
          </tr>
        </table>
        <span class="mjx-container"><annotation encoding="application/x-tex">a^2 + b^2 = c^2</annotation></span>
        <script type="math/tex; mode=display">\\int_0^1 x^2 dx = \\frac{1}{3}</script>
        <pre><code class="language-markdown">\`\`\`ts\nconst nested = true;\n\`\`\`</code></pre>
        <img src="data:image/svg+xml,<svg/>" srcset="/retina-1x.webp 1x, /retina-2x.webp 2x" alt="Retina Chart" />
      </article>
    `);

    // Inner simple table becomes GFM while outer wrapper table falls back without corrupting cells
    expect(md).toContain("Outer Cell");
    expect(md).toContain("| Key | Val |");
    expect(md).toContain("| A | 1 |");
    expect(md).not.toContain("| Outer Cell |");

    // MathJax inline container and script[type=math/tex; mode=display]
    expect(md).toContain("$a^2 + b^2 = c^2$");
    expect(md).toContain("$$\n\\int_0^1 x^2 dx = \\frac{1}{3}\n$$");

    // 4-backtick fence when code body contains triple backticks
    expect(md).toContain("````markdown\n```ts\nconst nested = true;\n```\n````");

    // 2x srcset beats 1x and replaces SVG placeholder src
    expect(md).toContain("![Retina Chart](/retina-2x.webp)");
  });

  test("golden HTML corpus regression: English technical engineering essay & Chinese knowledge note", () => {
    // Golden Corpus #1: Sanitized English engineering post with nav chrome, figure, code, math, and JSON-LD
    const goldenEnDoc = buildTestDocument(`<!doctype html>
<html lang="en">
  <head>
    <title>CRDT Sync Architecture — Engineering Blog</title>
    <meta name="author" content="Linus Example" />
    <meta name="description" content="How local-first editors reconcile concurrent updates." />
    <meta property="og:site_name" content="Engineering Blog" />
    <meta property="og:image" content="/media/crdt-hero.png" />
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"TechArticle","headline":"CRDT Sync Architecture","datePublished":"2026-10-15"}
    </script>
  </head>
  <body>
    <header><nav><a href="/">Home</a><a href="/archive">Archive</a></nav></header>
    <main>
      <article>
        <h1>CRDT Sync Architecture</h1>
        <p>Local-first applications treat local SQLite and IndexedDB replicas as the primary read path so interaction stays immediate even while offline.</p>
        <figure>
          <img src="data:image/svg+xml,<svg/>" srcset="/images/topology-1x.png 1x, /images/topology-2x.png 2x" alt="Sync Topology" />
          <figcaption>Figure 1: Client-server Yjs update relay.</figcaption>
        </figure>
        <p>The merge step satisfies commutativity and idempotency: <span class="katex"><annotation encoding="application/x-tex">S_1 \\sqcup S_2 = S_2 \\sqcup S_1</annotation></span>.</p>
        <pre><code class="language-ts">export function mergeState(a: Uint8Array, b: Uint8Array): Uint8Array {\n  return mergeUpdates([a, b]);\n}</code></pre>
        <table>
          <tr><th>Layer</th><th>Storage</th></tr>
          <tr><td>Browser</td><td>IndexedDB</td></tr>
          <tr><td>Server</td><td>SQLite WAL</td></tr>
        </table>
      </article>
    </main>
    <footer><p>Subscribe to our newsletter</p></footer>
  </body>
</html>`);

    const enArticle = extractArticleFromDocument(goldenEnDoc, "https://eng.example.org/posts/crdt-sync");
    expect(enArticle.title).toContain("CRDT Sync Architecture");
    expect(enArticle.meta.author).toBe("Linus Example");
    expect(enArticle.meta.site).toBe("Engineering Blog");
    expect(enArticle.meta.image).toBe("https://eng.example.org/media/crdt-hero.png");
    expect(enArticle.meta.schemaTypes).toContain("TechArticle");
    expect(enArticle.markdown).toContain("Local-first applications treat local SQLite");
    expect(enArticle.markdown).toContain("https://eng.example.org/images/topology-2x.png");
    expect(enArticle.markdown).toContain("Figure 1: Client-server Yjs update relay.");
    expect(enArticle.markdown).toContain("$S_1 \\sqcup S_2 = S_2 \\sqcup S_1$");
    expect(enArticle.markdown).toContain("```ts");
    expect(enArticle.markdown).toContain("| Layer | Storage |");
    expect(enArticle.imageUrls).toContain("https://eng.example.org/images/topology-2x.png");

    // Golden Corpus #2: Sanitized Chinese long-form technical note with checklist, strikethrough, and fenced nested markdown
    const goldenZhDoc = buildTestDocument(`<!doctype html>
<html lang="zh-CN">
  <head>
    <title>双引擎大纲与权限边界设计笔记</title>
    <meta name="author" content="测试作者" />
    <meta property="og:description" content="记录 Inkade 大纲节点稳定 ID 与服务端权限下推的工程实践。" />
  </head>
  <body>
    <article>
      <h1>双引擎大纲与权限边界设计笔记</h1>
      <p>在大纲文档中，每一个节点都拥有稳定的 <code>nodeId</code>，用于挂载外部代理线程绑定，因此任何缩进或撤销操作都不能破坏既有标识。</p>
      <p>历史实现中的 <del>全量文本覆盖方案</del> 已经被增量批量事务替代，避免并发写入造成绑定丢失。</p>
      <ul>
        <li><input type="checkbox" checked /> 服务端 SQL 级作用域下推</li>
        <li><input type="checkbox" /> 客户端离线草稿回放保护</li>
      </ul>
      <pre data-lang="md"><code>\`\`\`json\n{"scope":"read"}\n\`\`\`</code></pre>
      <p>配套的架构图如下，演示了从浏览器剪藏到知识库同步的完整数据流向与安全校验步骤。</p>
      <img data-src="/assets/arch-flow.webp" alt="架构流向图" />
    </article>
  </body>
</html>`);

    const zhArticle = extractArticleFromDocument(goldenZhDoc, "https://kb.example.cn/notes/dual-engine");
    expect(zhArticle.title).toContain("双引擎大纲与权限边界设计笔记");
    expect(zhArticle.meta.domain).toBe("kb.example.cn");
    expect(zhArticle.markdown).toContain("稳定的");
    expect(zhArticle.markdown).toContain("~~全量文本覆盖方案~~");
    expect(zhArticle.markdown).toContain("[x]");
    expect(zhArticle.markdown).toContain("[ ]");
    expect(zhArticle.markdown).toContain("````md");
    expect(zhArticle.markdown).toContain("https://kb.example.cn/assets/arch-flow.webp");
  });
});
