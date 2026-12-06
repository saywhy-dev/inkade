import { describe, expect, test } from "bun:test";
import { parseHTML } from "linkedom";
import { doubanAdapter } from "../adapters/douban.ts";
import { htmlToInkadeMarkdown } from "../markdown.ts";
import { INKADE_LIQUID_FILTERS } from "./filters.ts";
import { matchTemplateForPage } from "./matcher.ts";
import { BUILTIN_CLIPPER_TEMPLATES } from "./presets.ts";
import { renderClipTemplate } from "./engine.ts";

describe("@inkade/clipper-core OSS-aligned trigger & extraction regressions", () => {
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

  test("htmlToInkadeMarkdown handles basic HTML cleanly", () => {
    expect(htmlToInkadeMarkdown("<h2>Title</h2><p>Hello <strong>world</strong></p>")).toContain(
      "Hello **world**",
    );
  });
});
