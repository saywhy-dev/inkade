import { describe, expect, test } from "bun:test";
import { clipperTemplateSchema } from "@inkade/core";
import { parseHTML } from "linkedom";
import { doubanAdapter } from "../adapters/douban.ts";
import { htmlToInkadeMarkdown, nodeToInkadeMarkdown } from "../markdown.ts";
import { resolveDynamicLookup } from "./dynamic-lookup.ts";
import { INKADE_LIQUID_FILTERS } from "./filters.ts";
import { matchTemplateForPage } from "./matcher.ts";
import { BUILTIN_CLIPPER_TEMPLATES } from "./presets.ts";
import { renderClipTemplate } from "./engine.ts";

describe("@inkade/clipper-core OSS-aligned trigger & extraction regressions", () => {
  test("BUILTIN_CLIPPER_TEMPLATES conform to clipperTemplateSchema without runtime zod parsing", () => {
    expect(BUILTIN_CLIPPER_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const preset of BUILTIN_CLIPPER_TEMPLATES) {
      expect(clipperTemplateSchema.parse(preset)).toEqual(preset);
    }
  });

  test("GitHub repo trigger matches repo URLs (including trailing slash/query) and rejects reserved paths", () => {
    const shouldMatch = [
      "https://github.com/kepano/defuddle",
      "https://github.com/kepano/defuddle/",
      "https://github.com/kepano/defuddle?tab=readme-ov-file",
      "https://github.com/org/repo-name.js",
    ];
    for (const url of shouldMatch) {
      const res = matchTemplateForPage(BUILTIN_CLIPPER_TEMPLATES, { url });
      expect(res.autoMatched).toBe(true);
      expect(res.template?.id).toBe("tpl_github_repo");
    }

    const shouldNotMatchRepo = [
      "https://github.com/settings/profile",
      "https://github.com/sponsors/kepano",
      "https://github.com/topics/javascript",
      "https://github.com/trending/python",
      "https://github.com/apps/dependabot",
      "https://github.com/orgs/obsidianmd",
      "https://github.com/marketplace/actions",
      "https://github.com/kepano/defuddle/issues/1",
    ];
    for (const url of shouldNotMatchRepo) {
      const res = matchTemplateForPage(BUILTIN_CLIPPER_TEMPLATES, { url });
      expect(res.template?.id).not.toBe("tpl_github_repo");
    }
  });

  test("specialized templates skip home, listing, and marketing pages while covering mobile & apex hosts", () => {
    const falsePositives: ReadonlyArray<readonly [string, string]> = [
      ["https://arxiv.org/", "tpl_tech_paper"],
      ["https://arxiv.org/list/cs.AI/recent", "tpl_tech_paper"],
      ["https://developer.mozilla.org/en-US/", "tpl_tech_paper"],
      ["https://chatgpt.com/pricing", "tpl_ai_chat"],
      ["https://claude.ai/pricing", "tpl_ai_chat"],
      ["https://gemini.google.com/", "tpl_ai_chat"],
    ];
    for (const [url, wrongId] of falsePositives) {
      const res = matchTemplateForPage(BUILTIN_CLIPPER_TEMPLATES, { url });
      expect(res.autoMatched && res.template?.id === wrongId).toBe(false);
    }

    const truePositives: ReadonlyArray<readonly [string, string]> = [
      ["https://arxiv.org/abs/1706.03762", "tpl_tech_paper"],
      ["https://arxiv.org/html/2401.00001", "tpl_tech_paper"],
      ["https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API", "tpl_tech_paper"],
      ["https://chatgpt.com/c/1234", "tpl_ai_chat"],
      ["https://chat.openai.com/share/abc", "tpl_ai_chat"],
      ["https://claude.ai/chat/1234", "tpl_ai_chat"],
      ["https://gemini.google.com/app/1234", "tpl_ai_chat"],
      ["https://grok.com/share/1234", "tpl_ai_chat"],
      ["https://m.youtube.com/watch?v=dQw4w9WgXcQ", "tpl_video_notes"],
      ["https://youtube.com/shorts/abc", "tpl_video_notes"],
      ["https://m.bilibili.com/video/BV1xx411c7mD/", "tpl_video_notes"],
      ["https://xiaohongshu.com/discovery/item/abc", "tpl_social_post"],
      ["https://okjike.com/originalPost/abc", "tpl_social_post"],
    ];
    for (const [url, expectedId] of truePositives) {
      const res = matchTemplateForPage(BUILTIN_CLIPPER_TEMPLATES, { url });
      expect(res.autoMatched).toBe(true);
      expect(res.template?.id).toBe(expectedId);
    }
  });

  test("date filter preserves empty values instead of fabricating today's date", () => {
    expect(INKADE_LIQUID_FILTERS.date!("", "YYYY-MM-DD")).toBe("");
    expect(INKADE_LIQUID_FILTERS.date!("   ", "YYYY-MM-DD")).toBe("");
    expect(INKADE_LIQUID_FILTERS.date!("2017-06-12T00:00:00Z", "YYYY-MM-DD")).toBe("2017-06-12");
    expect(String(INKADE_LIQUID_FILTERS.date!("now", "YYYY-MM-DD"))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("selector: and meta: resolve from article.htmlSnapshot even without an explicit Document", () => {
    const githubTpl = BUILTIN_CLIPPER_TEMPLATES.find((t) => t.id === "tpl_github_repo")!;
    const plan = renderClipTemplate(githubTpl, {
      article: {
        url: "https://github.com/kepano/defuddle",
        title: "kepano/defuddle",
        markdown: "README body",
        excerpt: "",
        cleanHtml: "<p>README body</p>",
        htmlSnapshot:
          '<html><head><meta name="description" content="Clean extractor"></head><body><a class="topic-tag">markdown</a><a class="topic-tag">web-clipper</a></body></html>',
        extractor: "defuddle-full",
        imageUrls: [],
        meta: { domain: "github.com", schemaTypes: [] },
        variables: {},
      },
    });
    expect(plan.properties.topics).toEqual(["markdown", "web-clipper"]);
  });

  test("doubanAdapter extracts movie synopsis from #link-report-intra and v:summary", async () => {
    const { document } = parseHTML(`<!doctype html><html><body>
      <div id="wrapper"><h1>The Shawshank Redemption</h1></div>
      <div id="info">导演: 弗兰克·德拉邦特</div>
      <strong class="rating_num">9.7</strong>
      <div id="link-report-intra"><span property="v:summary">希望让人自由。</span></div>
    </body></html>`);
    const out = await doubanAdapter.extract(
      document,
      "https://movie.douban.com/subject/1292052/",
      {},
    );
    expect(out?.markdown).toContain("## 简介");
    expect(out?.markdown).toContain("希望让人自由。");
  });

  test("htmlToInkadeMarkdown handles rich math, tables, tasks, fenced code, lazy images, and figures cleanly", () => {
    const html = `
      <h2>Title</h2>
      <p>Hello <strong>world</strong> <del>old</del></p>
      <ul>
        <li><input type="checkbox" checked /> Done task</li>
        <li><input type="checkbox" /> Open task</li>
      </ul>
      <script type="math/tex; mode=display">E = mc^2</script>
      <span data-tex="a^2 + b^2 = c^2">fallback</span>
      <span class="katex-display"><math><semantics><annotation encoding="application/x-tex">\\sum_{i=1}^n i</annotation></semantics></math></span>
      <math display="inline"><semantics><annotation encoding="application/x-tex">x_0</annotation></semantics></math>
      <pre><code data-lang="ts">const fence = "\`\`\`";</code></pre>
      <table><tr><th>Col A</th><th>Col | B</th></tr><tr><td>1</td></tr></table>
      <figure>
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" data-src="https://cdn.example.com/a.png" alt="Demo [img]" title='Hero "Pic"' />
        <img src="javascript:alert(1)" alt="bad" />
        <figcaption>Figure caption text</figcaption>
      </figure>
    `;
    const md = htmlToInkadeMarkdown(html);
    expect(md).toContain("## Title");
    expect(md).toContain("Hello **world** ~~old~~");
    expect(md).toMatch(/\[x\]\s+Done task/);
    expect(md).toMatch(/\[ \]\s+Open task/);
    expect(md).toContain("$$\nE = mc^2\n$$");
    expect(md).toContain("$a^2 + b^2 = c^2$");
    expect(md).toContain("\\sum_{i=1}^n i");
    expect(md).toContain("$x_0$");
    expect(md).toContain("````ts");
    expect(md).toContain("| Col A | Col \\| B |");
    expect(md).toContain('![Demo \\[img\\]](https://cdn.example.com/a.png "Hero \\"Pic\\"")');
    expect(md).not.toContain("javascript:");
    expect(md).toContain("Figure caption text");
    expect(htmlToInkadeMarkdown("   ")).toBe("");

    const { document } = parseHTML("<div><p>Node body</p></div>");
    expect(nodeToInkadeMarkdown(document.querySelector("div")!)).toBe("Node body");
  });

  test("resolveDynamicLookup resolves selector:, selectorHtml:, meta:, and schema: across Document, htmlSnapshot, and JSON-LD graphs", () => {
    const htmlSnapshot = `<!doctype html><html><head>
      <meta name="description" content="Fast &amp; clean &quot;extractor&quot; &#39;v2&#39;">
      <meta property="og:site_name" content="Inkade Docs">
    </head><body>
      <div id="hero"><em>Featured</em> &nbsp; Guide</div>
      <span class="badge">alpha</span>
      <span class="badge">beta</span>
      <p class="single">only one</p>
    </body></html>`;
    const { document } = parseHTML(htmlSnapshot);

    // Without context or unknown prefix
    expect(resolveDynamicLookup("selector:.badge")).toBe("");
    expect(resolveDynamicLookup("unknown:foo", { doc: document })).toBe("");
    expect(resolveDynamicLookup("selector:", { doc: document })).toBe("");
    expect(resolveDynamicLookup("selectorHtml:", { doc: document })).toBe("");

    // Live Document paths
    expect(resolveDynamicLookup("selector:.badge", { doc: document })).toEqual(["alpha", "beta"]);
    expect(resolveDynamicLookup("selector:.single", { doc: document })).toBe("only one");
    expect(resolveDynamicLookup("selector:.missing", { doc: document })).toBe("");
    expect(resolveDynamicLookup("selector:[invalid", { doc: document })).toBe("");
    expect(resolveDynamicLookup("selectorHtml:#hero", { doc: document })).toContain("<em>Featured</em>");
    expect(resolveDynamicLookup("selectorHtml:[invalid", { doc: document })).toBe("");
    expect(resolveDynamicLookup("meta:description", { doc: document })).toContain('Fast & clean "extractor"');
    expect(resolveDynamicLookup("meta:og:site_name", { doc: document })).toBe("Inkade Docs");
    expect(resolveDynamicLookup("meta:missing", { doc: document })).toBe("");
    expect(resolveDynamicLookup("meta:", { doc: document })).toBe("");

    // htmlSnapshot fallback paths (without Document)
    expect(resolveDynamicLookup("selector:.badge", { htmlSnapshot })).toEqual(["alpha", "beta"]);
    expect(resolveDynamicLookup("selector:span.badge", { htmlSnapshot })).toEqual(["alpha", "beta"]);
    expect(resolveDynamicLookup("selector:#hero", { htmlSnapshot })).toBe("Featured Guide");
    expect(resolveDynamicLookup("selector:div > p", { htmlSnapshot })).toBe("");
    expect(resolveDynamicLookup("selectorHtml:#hero", { htmlSnapshot })).toContain("<em>Featured</em>");
    expect(resolveDynamicLookup("selectorHtml:#missing", { htmlSnapshot })).toBe("");
    expect(resolveDynamicLookup("meta:description", { htmlSnapshot })).toBe("Fast & clean \"extractor\" 'v2'");
    expect(resolveDynamicLookup("meta:og:site_name", { htmlSnapshot })).toBe("Inkade Docs");
    expect(resolveDynamicLookup("meta:missing", { htmlSnapshot })).toBe("");
    expect(resolveDynamicLookup("selector:.badge", {})).toBe("");
    expect(resolveDynamicLookup("selectorHtml:#hero", {})).toBe("");
    expect(resolveDynamicLookup("meta:description", {})).toBe("");

    // Schema.org JSON-LD graph, typed @Type lookup, and array traversal
    const schemaOrgData = [
      {
        "@graph": [
          {
            "@type": ["NewsArticle", "Article"],
            headline: "Offline Sync",
            author: [{ name: "Alice" }, { name: "Bob" }],
          },
          {
            "@type": "Person",
            name: "Carol",
            worksFor: { name: "Inkade Labs" },
          },
        ],
      },
      null,
      "ignored",
    ];
    expect(resolveDynamicLookup("schema:@Article.headline", { schemaOrgData })).toBe("Offline Sync");
    expect(resolveDynamicLookup("schema:@Article.author.1.name", { schemaOrgData })).toBe("Bob");
    expect(resolveDynamicLookup("schema:@Article.author.name", { schemaOrgData })).toBe("Alice");
    expect(resolveDynamicLookup("schema:@Person.worksFor.name", { schemaOrgData })).toBe("Inkade Labs");
    expect(resolveDynamicLookup("schema:@Book.isbn", { schemaOrgData })).toBe("");
    expect(resolveDynamicLookup("schema:headline", { schemaOrgData })).toBe("Offline Sync");
    expect(resolveDynamicLookup("schema:headline.nested", { schemaOrgData })).toBe("");
    expect(resolveDynamicLookup("schema:missing", { schemaOrgData })).toBe("");
  });
});
